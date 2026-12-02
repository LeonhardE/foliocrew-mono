import {
  chunks,
  fxBatch,
  fxLegs,
  instruments,
  instrumentKey,
  missingFx,
  missingQuotes,
  quoteBatch,
  readPublicValuation,
  type Batch,
  type Currency,
  type FxItem,
  type HoldingsFacts,
  type Instrument,
  type PriceSet,
  type QuoteItem,
} from "./holdings-valuation";

export type PriceProgress = { phase: "cache" | "refresh"; done: number; total: number };
type Fetch = (input: string, init: RequestInit) => Promise<Response>;
const timestamp = (value: string | null) => (value ? Date.parse(value) : 0);
// Keep this in step with the quote producer's positive-cache lifetime.
const QUOTE_CACHE_MS = 15 * 60 * 1000;
const FOREGROUND_RECHECK_MS = 60 * 60 * 1000;
const QUOTE_REFRESH_BATCH_SIZE = 12;

export function quoteCheckDue(prices: PriceSet | undefined, now = Date.now()) {
  const readAt = prices?.readAt ?? 0;
  return readAt <= 0 || readAt > now || now - readAt >= FOREGROUND_RECHECK_MS;
}
function needsQuoteRefresh(quote: QuoteItem, now: number) {
  if (quote.status === "missing") return true;
  if (quote.status !== "stale") return false;
  const age = now - timestamp(quote.fetchedAt);
  // The latest close may be marked stale by observation age while its cache is fresh.
  return !quote.price || !(age >= 0 && age < QUOTE_CACHE_MS);
}
function retainQuote(before: QuoteItem | undefined, next: QuoteItem): QuoteItem {
  if (!before?.price) return next;
  if (
    !next.price ||
    timestamp(next.sourceAsOf) < timestamp(before.sourceAsOf) ||
    (next.sourceAsOf === before.sourceAsOf &&
      timestamp(next.fetchedAt) < timestamp(before.fetchedAt))
  )
    return { ...before, status: "stale" };
  return next;
}
function replaceQuotes(prices: PriceSet, next: Batch<QuoteItem>) {
  const entries = new Map(next.items.map((i) => [instrumentKey(i.instrument), i]));
  prices.quotes = prices.quotes.map((batch) => {
    if (!batch.items.some((i) => entries.has(instrumentKey(i.instrument)))) return batch;
    const items = batch.items.map((old) =>
        entries.has(instrumentKey(old.instrument))
          ? retainQuote(old, entries.get(instrumentKey(old.instrument))!)
          : old,
      ),
      fetchedAt = [next.fetchedAt, batch.fetchedAt, ...items.map((i) => i.fetchedAt)]
        .sort()
        .at(-1)!;
    return quoteBatch({
      ...batch,
      snapshotId: `view_${next.snapshotId}`.slice(0, 128),
      fetchedAt,
      items,
    });
  });
}
async function pool<T>(values: T[], run: (value: T) => Promise<void>, signal: AbortSignal) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(2, values.length) }, async () => {
      while (next < values.length && !signal.aborted) await run(values[next++]);
    }),
  );
}

/** One bounded pass without polling. */
export async function loadHoldingsPrices(args: {
  facts: HoldingsFacts;
  currency: Currency;
  previous?: PriceSet;
  refresh: boolean;
  manualQuotes?: (instruments: Instrument[], signal: AbortSignal) => Promise<Response>;
  origin: string;
  signal: AbortSignal;
  fetch: Fetch;
  publish: (prices: PriceSet, progress: PriceProgress) => void;
  now?: () => number;
}): Promise<{ prices: PriceSet; error: boolean; updatedQuotes: number | null }> {
  const request = args.fetch,
    manual = args.refresh ? args.manualQuotes : undefined,
    now = args.now ?? Date.now,
    at = new Date(now()).toISOString(),
    all = instruments(args.facts),
    wantedFx = fxLegs(args.facts, args.currency),
    groups = chunks(all, 50),
    prices: PriceSet = args.previous
      ? structuredClone(args.previous)
      : { quotes: groups.map((g) => missingQuotes(g, at)), fx: missingFx(at), readAt: 0 };
  const priorKeys = new Set(
    prices.quotes.flatMap((b) => b.items.map((i) => instrumentKey(i.instrument))),
  );
  if (priorKeys.size !== all.length || all.some((i) => !priorKeys.has(instrumentKey(i))))
    prices.quotes = groups.map((g) => missingQuotes(g, at));
  let error = Boolean(prices.error);
  const call = async <T>(
    path: string,
    json: unknown,
    validator: (value: unknown) => T,
    onHeaders?: (headers: Headers) => void,
    send?: (signal: AbortSignal) => Promise<Response>,
  ): Promise<T> => {
    const controller = new AbortController(),
      abort = () => controller.abort();
    args.signal.addEventListener("abort", abort, { once: true });
    if (args.signal.aborted) controller.abort();
    let rejectAbort: () => void = () => {};
    const cancelled = new Promise<never>((_, reject) => {
      rejectAbort = () => reject(Error("cancelled"));
    });
    controller.signal.addEventListener("abort", rejectAbort, { once: true });
    if (controller.signal.aborted) rejectAbort();
    const timer = setTimeout(abort, 20_000);
    try {
      return await Promise.race([
        cancelled,
        (async () => {
          const response = await (send
            ? send(controller.signal)
            : request(args.origin + path, {
                method: "POST",
                credentials: "omit",
                cache: "no-store",
                signal: controller.signal,
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(json),
              }));
          if (response.status === 429) {
            void response.body?.cancel().catch(() => {});
            throw Error("refresh_limited");
          }
          const value = await readPublicValuation(response, validator, controller.signal);
          onHeaders?.(response.headers);
          return value;
        })(),
      ]);
    } finally {
      clearTimeout(timer);
      args.signal.removeEventListener("abort", abort);
      controller.signal.removeEventListener("abort", rejectAbort);
      controller.abort();
    }
  };
  const emit = (progress: PriceProgress) => {
    if (!args.signal.aborted) args.publish({ ...prices, quotes: [...prices.quotes] }, progress);
  };
  const fresh = !quoteCheckDue(prices, now());
  const fxReady = wantedFx.every((p) =>
    prices.fx.items.some((i) => i.base === p.base && i.quote === p.quote),
  );
  const cachedJobs: Array<() => Promise<void>> = [];
  if (manual ? !args.previous : !fresh || args.refresh)
    for (const group of groups)
      cachedJobs.push(async () => {
        replaceQuotes(
          prices,
          await call("/api/valuation/quotes?cached=true", { instruments: group }, (v) =>
            quoteBatch(v, group),
          ),
        );
      });
  if (wantedFx.length && (!fresh || (args.refresh && !manual) || !fxReady))
    cachedJobs.push(async () => {
      prices.fx = await call("/api/valuation/fx?cached=true", { pairs: wantedFx }, (v) =>
        fxBatch(v, wantedFx),
      );
    });
  let done = 0;
  if (cachedJobs.length || args.refresh) {
    error = false;
    delete prices.quoteLimit;
  }
  emit({ phase: "cache", done, total: cachedJobs.length });
  await pool(
    cachedJobs,
    async (run) => {
      try {
        await run();
      } catch {
        if (!args.signal.aborted) error = true;
      }
      emit({ phase: "cache", done: ++done, total: cachedJobs.length });
    },
    args.signal,
  );
  if (args.signal.aborted) throw Error("cancelled");
  if (!fresh || args.refresh || !fxReady) {
    // The producer admits twelve quote misses at a time under a per-instance lock.
    // Walk the finite instrument list once, with no overlapping quote refreshes.
    const plannedAt = now();
    const pending = (fresh && !args.refresh ? [] : prices.quotes.flatMap((b) => b.items))
      .filter((i) => (manual ? i.status !== "unsupported" : needsQuoteRefresh(i, plannedAt)))
      .sort((a, b) => Number(Boolean(a.price)) - Number(Boolean(b.price)));
    const quoteGroups = chunks(
      pending.map((i) => i.instrument),
      QUOTE_REFRESH_BATCH_SIZE,
    );
    const refreshFx = wantedFx.some(
      (p) =>
        !prices.fx.items.some(
          (i) => i.base === p.base && i.quote === p.quote && i.status === "available",
        ),
    );
    const total = quoteGroups.length + Number(refreshFx);
    done = 0;
    emit({ phase: "refresh", done, total });
    const report = () => emit({ phase: "refresh", done: ++done, total });
    const loadQuotes = async () => {
      for (const group of quoteGroups) {
        if (args.signal.aborted) break;
        try {
          const batch = await call(
            "/api/valuation/quotes",
            { instruments: group },
            (v) => quoteBatch(v, group),
            (headers) => {
              const limit = headers.get("X-Foliocrew-Quote-Limit");
              if (
                limit === "daily" ||
                limit === "minute" ||
                limit === "provider" ||
                limit === "busy"
              )
                prices.quoteLimit = limit;
              else if (limit === "unavailable" && !prices.quoteLimit) prices.quoteLimit = limit;
            },
            manual ? (signal) => manual(group, signal) : undefined,
          );
          replaceQuotes(prices, batch);
          if (batch.items.some((i) => i.reason === "budget_exhausted")) prices.quoteLimit = "daily";
          if (["daily", "minute", "provider"].some((limit) => limit === prices.quoteLimit)) break;
        } catch (failure) {
          if (args.signal.aborted) break;
          error = true;
          if (failure instanceof Error && failure.message === "refresh_limited") break;
        } finally {
          report();
        }
      }
    };
    const loadFx = async () => {
      if (!refreshFx || args.signal.aborted) return;
      try {
        prices.fx = await call("/api/valuation/fx", { pairs: wantedFx }, (v) =>
          fxBatch(v, wantedFx),
        );
      } catch {
        if (!args.signal.aborted) error = true;
      } finally {
        report();
      }
    };
    await Promise.all([loadQuotes(), loadFx()]);
  }
  if (args.signal.aborted) throw Error("cancelled");
  if (error && !manual) {
    prices.quotes = prices.quotes.map((b) => ({
      ...b,
      items: b.items.map((i) => (i.price ? { ...i, status: "stale" as const } : i)),
    }));
    prices.fx = {
      ...prices.fx,
      items: prices.fx.items.map((i) =>
        i.rate && i.source !== "identity" ? { ...i, status: "stale" as const } : i,
      ),
    };
  }
  prices.error = error;
  if (!fresh || args.refresh) prices.readAt = now();
  const failed = error || Boolean(prices.quoteLimit);
  let updatedQuotes: number | null = null;
  if (args.refresh && (manual || !failed)) {
    const previousQuotes = new Map(
      args.previous?.quotes.flatMap((batch) =>
        batch.items.map((quote) => [instrumentKey(quote.instrument), quote] as const),
      ),
    );
    updatedQuotes = prices.quotes
      .flatMap((batch) => batch.items)
      .filter((quote) => {
        if (quote.price === null) return false;
        const previous = previousQuotes.get(instrumentKey(quote.instrument));
        return (
          !previous || quote.price !== previous.price || quote.sourceAsOf !== previous.sourceAsOf
        );
      }).length;
    if (failed && updatedQuotes === 0) updatedQuotes = null;
  }
  return { prices, error: failed, updatedQuotes };
}
