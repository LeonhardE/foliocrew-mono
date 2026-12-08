"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@/components/AuthProvider";
import type { HoldingsWorkspace } from "@/components/useHoldingsWorkspace";
import type { SnapshotResponse, Source } from "@/lib/encrypted-types";
import type { SavedHoldings } from "@/lib/holdings-facts";
import {
  buildHoldingsHistoryEntry,
  CONTRACT,
  HOLDINGS_HISTORY_DEFAULT_LIMIT,
  HOLDINGS_HISTORY_MAX_LIMIT,
  holdingsHistoryPath,
  mapConcurrent,
  parseHoldingsHistoryPage,
  type HoldingsHistoryEntry,
  type HoldingsHistoryReceiptItem,
} from "@/lib/holdings-history";

type CachedSnapshot = {
  snapshot: SavedHoldings | null;
  errorCode: string | null;
};

type State = {
  scope: string | null;
  currentRevision: number | null;
  items: HoldingsHistoryReceiptItem[];
  baselineMeta: HoldingsHistoryReceiptItem | null;
  hasMore: boolean;
  nextBeforeRevision: number | null;
  loading: boolean;
  loadingMore: boolean;
  decrypting: boolean;
  error: string;
};

const emptyState: State = {
  scope: null,
  currentRevision: null,
  items: [],
  baselineMeta: null,
  hasMore: false,
  nextBeforeRevision: null,
  loading: false,
  loadingMore: false,
  decrypting: false,
  error: "",
};

const DECRYPT_CONCURRENCY = 4;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sameSourceRef(left: unknown, right: Source["resourceRef"]) {
  return (
    isRecord(left) &&
    left.kind === right.kind &&
    left.sourceService === right.sourceService &&
    left.resourceId === right.resourceId &&
    left.incarnation === right.incarnation
  );
}

function extractErrorCode(error: unknown): string {
  if (isRecord(error) && typeof error.code === "string" && /^[a-z_]{1,80}$/.test(error.code)) {
    return error.code;
  }
  if (error instanceof Error && /^[a-z_]{1,80}$/.test(error.message) && error.message !== "Error") {
    return error.message;
  }
  return "request_failed";
}

async function readErrorCode(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as unknown;
    if (
      isRecord(body) &&
      isRecord(body.error) &&
      typeof body.error.code === "string" &&
      /^[a-z_]{1,80}$/.test(body.error.code)
    ) {
      return body.error.code;
    }
  } catch {
    // Fall through to status mapping when body is absent or non-JSON.
  }
  if (response.status === 404) return "not_found";
  if (response.status === 403) return "insufficient_scope";
  return "request_failed";
}

function cacheKey(
  scope: string,
  item: Pick<HoldingsHistoryReceiptItem, "snapshotId" | "envelopeFingerprint">,
) {
  return `${scope}:${item.snapshotId}:${item.envelopeFingerprint}`;
}

export function useHoldingsHistory(
  workspace: HoldingsWorkspace,
  active: boolean,
  pageSize = HOLDINGS_HISTORY_DEFAULT_LIMIT,
) {
  const auth = useAuth();
  const normalizedPageSize = Math.max(
    1,
    Math.min(HOLDINGS_HISTORY_MAX_LIMIT, Math.floor(pageSize)),
  );
  const sources = workspace.sources ?? [];
  const source = !sources.length
    ? null
    : workspace.selectedSourceId
      ? (sources.find((item) => item.resourceRef.resourceId === workspace.selectedSourceId) ?? null)
      : (sources.at(-1) ?? null);

  const owner =
    auth.status === "authenticated" &&
    workspace.owner &&
    workspace.owner === auth.sessionKey &&
    workspace.phase === "unlocked" &&
    !workspace.needsDeviceApproval &&
    workspace.vault &&
    source
      ? workspace.owner
      : null;

  const vaultGeneration =
    "vaultGeneration" in workspace &&
    typeof (workspace as Record<string, unknown>).vaultGeneration === "number"
      ? ((workspace as Record<string, unknown>).vaultGeneration as number)
      : 0;

  const vaultId = workspace.vault?.vaultId ?? null;
  const sourceId = source?.resourceRef.resourceId ?? null;
  const scope =
    owner && workspace.vault && source
      ? `${owner}:${workspace.vault.vaultId}:${workspace.vault.rootKeyId}:${vaultGeneration}:${source.resourceRef.resourceId}:${source.resourceRef.incarnation}`
      : null;

  const [state, setState] = useState<State>(emptyState);
  const [cacheVersion, setCacheVersion] = useState(0);
  const stateRef = useRef(state);
  stateRef.current = state;
  const authRef = useRef(auth);
  authRef.current = auth;
  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;
  const sourceRef = useRef(source);
  sourceRef.current = source;
  const cacheRef = useRef(new Map<string, CachedSnapshot>());
  const generationRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const scopeRef = useRef(scope);
  scopeRef.current = scope;

  const seedFromWorkspace = useCallback(
    (items: HoldingsHistoryReceiptItem[], targetScope: string, targetSource: Source) => {
      const ws = workspaceRef.current;
      const current = ws.content;
      if (
        !current ||
        ws.newSource ||
        (ws.selectedSourceId && ws.selectedSourceId !== targetSource.resourceRef.resourceId)
      )
        return false;
      let seeded = false;
      for (const item of items) {
        if (item.snapshotId !== current.data.snapshotId) continue;
        const key = cacheKey(targetScope, item);
        if (!cacheRef.current.has(key)) {
          cacheRef.current.set(key, { snapshot: current, errorCode: null });
          seeded = true;
        }
      }
      return seeded;
    },
    [],
  );

  const decryptMissing = useCallback(
    async (
      targets: HoldingsHistoryReceiptItem[],
      targetScope: string,
      targetOwner: string,
      targetVaultId: string,
      targetSource: Source,
      generation: number,
      signal: AbortSignal,
    ) => {
      seedFromWorkspace(targets, targetScope, targetSource);
      const uncached = targets.filter((item) => !cacheRef.current.has(cacheKey(targetScope, item)));
      if (!uncached.length) return;
      setState((previous) =>
        previous.scope === targetScope ? { ...previous, decrypting: true } : previous,
      );
      await mapConcurrent(uncached, DECRYPT_CONCURRENCY, async (item) => {
        if (
          signal.aborted ||
          generationRef.current !== generation ||
          scopeRef.current !== targetScope
        )
          return;
        let entry: CachedSnapshot;
        try {
          const response = await authRef.current.requestPrivate(
            "portfolio",
            item.snapshotPath,
            targetOwner,
            { signal },
          );
          if (signal.aborted || generationRef.current !== generation) return;
          if (!response.ok) {
            entry = { snapshot: null, errorCode: await readErrorCode(response) };
          } else {
            const stored = (await response.json()) as unknown;
            if (signal.aborted || generationRef.current !== generation) return;
            const receipt = isRecord(stored) && isRecord(stored.receipt) ? stored.receipt : null;
            if (
              !isRecord(stored) ||
              stored.contractVersion !== CONTRACT ||
              !receipt ||
              receipt.snapshotId !== item.snapshotId ||
              receipt.revision !== item.revision ||
              receipt.sourceEpoch !== item.sourceEpoch ||
              receipt.envelopeFingerprint !== item.envelopeFingerprint ||
              receipt.snapshotPath !== item.snapshotPath ||
              receipt.vaultId !== targetVaultId ||
              !sameSourceRef(receipt.resourceRef, targetSource.resourceRef)
            ) {
              throw new Error("invalid_response");
            }
            const opened = await workspaceRef.current.openHoldingsSnapshot(
              stored as SnapshotResponse,
              targetSource,
            );
            if (signal.aborted || generationRef.current !== generation) return;
            entry = { snapshot: opened as SavedHoldings, errorCode: null };
          }
        } catch (error) {
          if (signal.aborted || generationRef.current !== generation) return;
          entry = { snapshot: null, errorCode: extractErrorCode(error) };
        }
        if (
          signal.aborted ||
          generationRef.current !== generation ||
          scopeRef.current !== targetScope
        )
          return;
        cacheRef.current.set(cacheKey(targetScope, item), entry);
        setCacheVersion((v) => v + 1);
      });
      if (
        !signal.aborted &&
        generationRef.current === generation &&
        scopeRef.current === targetScope
      ) {
        setState((previous) =>
          previous.scope === targetScope ? { ...previous, decrypting: false } : previous,
        );
      }
    },
    [seedFromWorkspace],
  );

  const loadPage = useCallback(
    async (beforeRevision: number | null, append: boolean) => {
      const targetSource = sourceRef.current;
      if (!active || !scope || !owner || !vaultId || !sourceId || !targetSource) return;
      const targetScope = scope;
      const targetOwner = owner;
      const targetVaultId = vaultId;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const generation = ++generationRef.current;

      setState((previous) => ({
        ...(append && previous.scope === targetScope ? previous : emptyState),
        scope: targetScope,
        loading: !append,
        loadingMore: append,
        decrypting: false,
        error: "",
      }));

      try {
        const requestLimit = Math.min(normalizedPageSize + 1, HOLDINGS_HISTORY_MAX_LIMIT);
        const response = await authRef.current.requestPrivate(
          "portfolio",
          holdingsHistoryPath(sourceId),
          targetOwner,
          {
            method: "POST",
            json: {
              contractVersion: CONTRACT,
              beforeRevision,
              limit: requestLimit,
            },
            signal: controller.signal,
          },
        );
        if (controller.signal.aborted || generationRef.current !== generation) return;
        if (!response.ok) {
          throw new Error(await readErrorCode(response));
        }
        const parsed = parseHoldingsHistoryPage(await response.json(), {
          sourceId,
          vaultId: targetVaultId,
          resourceRef: targetSource.resourceRef,
          beforeRevision,
          limit: requestLimit,
        });
        if (
          controller.signal.aborted ||
          generationRef.current !== generation ||
          scopeRef.current !== targetScope
        )
          return;

        const hasExtraBaseline = parsed.items.length > normalizedPageSize;
        const pageItems = hasExtraBaseline
          ? parsed.items.slice(0, normalizedPageSize)
          : parsed.items;
        const nextBaseline = hasExtraBaseline ? parsed.items[normalizedPageSize] : null;
        const nextHasMore = hasExtraBaseline ? true : parsed.nextBeforeRevision !== null;
        const nextCursor = hasExtraBaseline
          ? pageItems[pageItems.length - 1].revision
          : parsed.nextBeforeRevision;

        const combinedItems =
          append && stateRef.current.scope === targetScope
            ? [
                ...stateRef.current.items,
                ...pageItems.filter(
                  (item) =>
                    !stateRef.current.items.some((existing) => existing.revision === item.revision),
                ),
              ]
            : pageItems;

        seedFromWorkspace(
          nextBaseline ? [...combinedItems, nextBaseline] : combinedItems,
          targetScope,
          targetSource,
        );
        setCacheVersion((v) => v + 1);
        setState({
          scope: targetScope,
          currentRevision: parsed.currentRevision,
          items: combinedItems,
          baselineMeta: nextBaseline,
          hasMore: nextHasMore,
          nextBeforeRevision: nextCursor,
          loading: false,
          loadingMore: false,
          decrypting: false,
          error: "",
        });

        await decryptMissing(
          nextBaseline ? [...combinedItems, nextBaseline] : combinedItems,
          targetScope,
          targetOwner,
          targetVaultId,
          targetSource,
          generation,
          controller.signal,
        );
      } catch (error) {
        if (
          controller.signal.aborted ||
          generationRef.current !== generation ||
          scopeRef.current !== targetScope
        )
          return;
        setState((previous) => ({
          ...(append && previous.scope === targetScope ? previous : emptyState),
          scope: targetScope,
          loading: false,
          loadingMore: false,
          decrypting: false,
          error: extractErrorCode(error),
        }));
      }
    },
    [
      active,
      decryptMissing,
      normalizedPageSize,
      owner,
      scope,
      seedFromWorkspace,
      sourceId,
      vaultId,
    ],
  );

  useEffect(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    generationRef.current++;
    cacheRef.current.clear();
    setState(scope ? { ...emptyState, scope } : emptyState);
    setCacheVersion((v) => v + 1);
  }, [scope]);

  useEffect(() => {
    if (!active || !scope) {
      abortRef.current?.abort();
      abortRef.current = null;
      return;
    }
    void loadPage(null, false);
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, [active, scope, loadPage]);

  const entriesMemo = useRef<{
    cacheVersion: number;
    scope: string | null;
    stateScope: string | null;
    items: HoldingsHistoryReceiptItem[];
    baselineMeta: HoldingsHistoryReceiptItem | null;
    entries: HoldingsHistoryEntry[];
  } | null>(null);

  if (
    !entriesMemo.current ||
    entriesMemo.current.cacheVersion !== cacheVersion ||
    entriesMemo.current.scope !== scope ||
    entriesMemo.current.stateScope !== state.scope ||
    entriesMemo.current.items !== state.items ||
    entriesMemo.current.baselineMeta !== state.baselineMeta
  ) {
    const result: HoldingsHistoryEntry[] = [];
    if (scope && state.scope === scope && state.items.length) {
      for (let i = 0; i < state.items.length; i++) {
        const meta = state.items[i];
        const prevMeta = i + 1 < state.items.length ? state.items[i + 1] : state.baselineMeta;
        const currentCached = cacheRef.current.get(cacheKey(scope, meta));
        const prevCached = prevMeta ? cacheRef.current.get(cacheKey(scope, prevMeta)) : undefined;
        result.push(
          buildHoldingsHistoryEntry({
            meta,
            snapshot: currentCached?.snapshot ?? null,
            errorCode: currentCached?.errorCode ?? null,
            prevMeta,
            prevSnapshot: prevCached?.snapshot ?? null,
            prevErrorCode: prevCached?.errorCode ?? null,
          }),
        );
      }
    }
    entriesMemo.current = {
      cacheVersion,
      scope,
      stateScope: state.scope,
      items: state.items,
      baselineMeta: state.baselineMeta,
      entries: result,
    };
  }

  const loadMore = useCallback(() => {
    const current = stateRef.current;
    if (
      !active ||
      !scope ||
      current.scope !== scope ||
      current.loading ||
      current.loadingMore ||
      !current.hasMore ||
      current.nextBeforeRevision === null
    )
      return Promise.resolve();
    return loadPage(current.nextBeforeRevision, true);
  }, [active, loadPage, scope]);

  const reload = useCallback(() => {
    if (!active || !scope) return Promise.resolve();
    return loadPage(null, false);
  }, [active, loadPage, scope]);

  return {
    source,
    currentRevision: state.scope === scope ? state.currentRevision : null,
    entries: entriesMemo.current.entries,
    loading: state.scope === scope && state.loading,
    loadingMore: state.scope === scope && state.loadingMore,
    decrypting: state.scope === scope && state.decrypting,
    hasMore: state.scope === scope && state.hasMore,
    error: state.scope === scope ? state.error : "",
    loadMore,
    reload,
  };
}

export type HoldingsHistoryModel = ReturnType<typeof useHoldingsHistory>;
