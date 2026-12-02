const WORKSPACE_DISPLAY_FRESH_MS = 30 * 60 * 1000;

/** Display reuse only. Mutations still read and verify their current authority. */
export function hasFreshWorkspaceDisplay(checkedAt: number | null | undefined, now: number) {
  const age = checkedAt ? now - checkedAt : Infinity;
  return age >= 0 && age < WORKSPACE_DISPLAY_FRESH_MS;
}

/** Settle even when a transport/SDK ignores cancellation. No operation is replayed. */
export function untilSignal<T>(
  promise: Promise<T>,
  signal?: AbortSignal,
  failure: () => Error = () => Error("cancelled"),
): Promise<T> {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener("abort", abort);
      reject(failure());
    };
    signal.addEventListener("abort", abort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", abort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      },
    );
    if (signal.aborted) abort();
  });
}

/** Bound actual UTF-8 bytes before allocation, including a stalled response body. */
export async function boundedJson(
  response: Response,
  limit: number,
  signal: AbortSignal,
  cancelled: () => Error = () => Error("cancelled"),
): Promise<any> {
  const length = response.headers.get("content-length");
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > limit)) {
    void response.body?.cancel().catch(() => {});
    throw Error("invalid_response");
  }
  const reader = response.body?.getReader();
  if (!reader) throw Error("invalid_response");
  const cancel = () => void reader.cancel().catch(() => {});
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let size = 0,
      text = "";
    for (;;) {
      if (signal.aborted) throw cancelled();
      const part = await untilSignal(reader.read(), signal, cancelled);
      if (signal.aborted) throw cancelled();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > limit) throw Error("invalid_response");
      text += decoder.decode(part.value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
    // A non-cooperative reader can still have an outstanding read on cancellation.
    try {
      reader.releaseLock();
    } catch {
      /* The cancelled read owns its lock. */
    }
  }
}

/** Page-memory display data only. Never used as an authority or a write precondition. */
export class DisplayLru<T> {
  private rows = new Map<string, { value: T; bytes: number }>();
  private used = 0;
  constructor(
    readonly limit: number,
    readonly maxBytes: number,
  ) {}
  get size() {
    return this.rows.size;
  }
  get bytes() {
    return this.used;
  }
  keys() {
    return this.rows.keys();
  }
  get(key: string): T | undefined {
    const row = this.rows.get(key);
    if (!row) return;
    this.rows.delete(key);
    this.rows.set(key, row);
    return row.value;
  }
  set(key: string, value: T) {
    this.delete(key);
    const text = JSON.stringify(value);
    if (typeof text !== "string") return false;
    const bytes =
      key.length * 2 +
      new TextEncoder().encode(text).byteLength +
      text.length * 2 +
      (text.match(/[\[{]/g)?.length ?? 0) * 64;
    if (bytes > this.maxBytes) return false;
    this.rows.set(key, { value, bytes });
    this.used += bytes;
    while (this.rows.size > this.limit || this.used > this.maxBytes)
      this.delete(this.rows.keys().next().value!);
    return true;
  }
  delete(key: string) {
    const row = this.rows.get(key);
    if (row) {
      this.used -= row.bytes;
      this.rows.delete(key);
    }
    return Boolean(row);
  }
  clear() {
    this.rows.clear();
    this.used = 0;
  }
}

export class WorkspaceDisplayCache {
  scope: string | null = null;
  revision = 0;
  readonly taskNames = new DisplayLru<string>(32, 128 * 1024);
  readonly reports = new DisplayLru<unknown>(10, 16 * 1024 * 1024);
  readonly holdings = new DisplayLru<unknown>(2, 32 * 1024 * 1024);
  readonly valuations = new DisplayLru<unknown>(2, 4 * 1024 * 1024);
  bind(scope: string | null) {
    if (scope !== this.scope) {
      this.clear();
      this.scope = scope;
    }
  }
  clear() {
    this.revision++;
    this.taskNames.clear();
    this.reports.clear();
    this.holdings.clear();
    this.valuations.clear();
  }
}

/** Opt-in GET coalescing and queued reads. Each subscriber owns its cancellation. */
export class DisplayReadPool {
  private rows = new Map<
    string,
    { controller: AbortController; promise: Promise<Response>; users: number; settled: boolean }
  >();
  private queued = new Set<AbortController>();
  queue(send: (signal: AbortSignal) => Promise<Response>, signal?: AbortSignal): Promise<Response> {
    if (signal?.aborted) return Promise.reject(new Error("cancelled"));
    if (this.queued.size >= 16) return Promise.reject(new Error("read_capacity"));
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    this.queued.add(controller);
    return this.schedule(() => send(controller.signal), controller.signal).finally(() => {
      signal?.removeEventListener("abort", abort);
      this.queued.delete(controller);
    });
  }
  constructor(private readonly maxConcurrent = 2) {}
  private active = 0;
  private waiting: Array<() => void> = [];
  private schedule(send: () => Promise<Response>, signal: AbortSignal): Promise<Response> {
    return new Promise((resolve, reject) => {
      let started = false,
        finished = false;
      const abort = () => {
        if (finished) return;
        finished = true;
        if (!started) this.waiting = this.waiting.filter((entry) => entry !== start);
        reject(new Error("cancelled"));
      };
      const start = () => {
        if (finished || signal.aborted) {
          abort();
          return;
        }
        started = true;
        this.active++;
        void Promise.resolve()
          .then(send)
          .then(
            (response) => {
              if (finished || signal.aborted) {
                void response.body?.cancel().catch(() => {});
                return;
              }
              finished = true;
              resolve(response);
            },
            (error) => {
              if (!finished) {
                finished = true;
                reject(error);
              }
            },
          )
          .finally(() => {
            signal.removeEventListener("abort", abort);
            // Keep the physical slot until the original transport settles.
            this.active--;
            this.waiting.shift()?.();
          });
      };
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
      else if (this.active < this.maxConcurrent) start();
      else this.waiting.push(start);
    });
  }
  run(
    key: string,
    send: (signal: AbortSignal) => Promise<Response>,
    signal?: AbortSignal,
  ): Promise<Response> {
    if (signal?.aborted) return Promise.reject(new Error("cancelled"));
    let row = this.rows.get(key);
    if (!row) {
      if (this.rows.size >= 16) return Promise.reject(new Error("read_capacity"));
      const controller = new AbortController();
      row = {
        controller,
        promise: this.schedule(() => send(controller.signal), controller.signal),
        users: 0,
        settled: false,
      };
      this.rows.set(key, row);
      const current = row;
      void row.promise
        .then((response) => {
          current.settled = true;
          void Promise.resolve().then(() => response.body?.cancel().catch(() => {}));
        })
        .catch(() => {});
      void row.promise
        .finally(() => {
          if (this.rows.get(key) === current) this.rows.delete(key);
        })
        .catch(() => {});
    }
    if (row.users >= 8) return Promise.reject(new Error("read_capacity"));
    row.users++;
    const current = row;
    return new Promise((resolve, reject) => {
      let done = false;
      const finish = () => {
        if (done) return false;
        done = true;
        signal?.removeEventListener("abort", cancel);
        current.users--;
        if (current.users === 0) {
          if (this.rows.get(key) === current) this.rows.delete(key);
          if (!current.settled) current.controller.abort();
        }
        return true;
      };
      const cancel = () => {
        if (finish()) reject(new Error("cancelled"));
      };
      signal?.addEventListener("abort", cancel, { once: true });
      current.promise.then(
        (response) => {
          if (!done) {
            try {
              const copy = response.clone();
              finish();
              resolve(copy);
            } catch (error) {
              if (finish()) reject(error);
            }
          }
        },
        (error) => {
          if (finish()) reject(error);
        },
      );
      if (signal?.aborted) cancel();
    });
  }
  clear() {
    for (const controller of this.queued) controller.abort();
    this.queued.clear();
    for (const row of this.rows.values()) row.controller.abort();
    this.rows.clear();
  }
}
