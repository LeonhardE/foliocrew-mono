"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "./AuthProvider";
import { hasFreshWorkspaceDisplay } from "@/lib/workspace-cache";
import type { HoldingsWorkspace } from "./useHoldingsWorkspace";
import {
  connectionSummary,
  connectionDisplay,
  type ConnectionDisplay,
  type ExecutionRoute,
  type GeminiTrialQuota,
  type ProviderId,
  type WorkEventsSummary,
} from "@/lib/connection-summary";
import {
  clearPersistedMcpV4Request,
  parseMcpV4HandoffFromLocation,
  persistPendingMcpV4Request,
  readMcpV4CompleteReceipt,
  readMcpV4PendingState,
  readPersistedMcpV4Request,
  stripMcpV4HandoffFromUrl,
  type McpV4PendingState,
} from "@/lib/mcp-v4-handoff";
import {
  PersistentExperienceController,
  PersistentExperienceError,
  PERSISTENT_CONTRACT,
  type BatchTaskActivationInput,
  type PersistentConnection,
  type PersistentConnectionView,
  type PersistentTask,
} from "@/lib/persistent-experience-controller";
// Only the first-party proxy can mark rejection before forwarding. Upstream
// headers are stripped; generic failures and unknown commits never get retried.
function admissionWait(response: Response) {
  const delay = response.headers.get("retry-after");
  return response.status === 503 &&
    response.headers.get("x-folioview-admission-retry") === "safe" &&
    delay !== null &&
    /^(?:[1-9]|[1-5][0-9]|60)$/.test(delay)
    ? Number(delay)
    : null;
}
function waitForAdmission(seconds: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(new PersistentExperienceError("cancelled"));
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
    };
    const cancel = () => {
      finish();
      reject(new PersistentExperienceError("cancelled"));
    };
    const timer = setTimeout(() => {
      finish();
      resolve();
    }, seconds * 1000);
    signal.addEventListener("abort", cancel, { once: true });
  });
}
type State = {
  owner: string | null;
  enabled: boolean;
  executionEnabled: boolean;
  views: PersistentConnectionView[];
  tasks: PersistentTask[];
  providerStates: Record<string, Record<string, any>>;
  workEvents: WorkEventsSummary | null;
  geminiTrial: GeminiTrialQuota | null;
  mcpV4Pending: McpV4PendingState | null;
  mcpV4Busy: boolean;
  mcpV4Error: string;
  hasQueuedMcpV4: boolean;
  revision: number;
  busy: boolean;
  loading: boolean;
  loaded: boolean;
  loadError: boolean;
  loadScope: string | null;
  waitingForService: boolean;
  error: string;
  scope: string | null;
  hubOrigin: string | null;
};
const initial: State = {
  owner: null,
  enabled: false,
  executionEnabled: false,
  views: [],
  tasks: [],
  providerStates: {},
  workEvents: null,
  geminiTrial: null,
  mcpV4Pending: null,
  mcpV4Busy: false,
  mcpV4Error: "",
  hasQueuedMcpV4: false,
  revision: 0,
  busy: false,
  loading: false,
  loaded: false,
  loadError: false,
  loadScope: null,
  waitingForService: false,
  error: "",
  scope: null,
  hubOrigin: null,
};
export function usePersistentWorkspace(
  workspace: HoldingsWorkspace,
  hubOrigin: string | null,
  active = true,
  brandOrigin: string | null = null,
  originPending = false,
) {
  const auth = useAuth(),
    owner = auth.status === "authenticated" ? auth.sessionKey : null;
  const [visible, setVisible] = useState(
    () => typeof document === "undefined" || document.visibilityState !== "hidden",
  );
  const sessionScope =
    owner && workspace.owner === owner && workspace.phase === "unlocked"
      ? `${owner}:${workspace.vault?.vaultId ?? "unavailable"}:${workspace.vaultGeneration}`
      : null;
  const scope = visible ? sessionScope : null;
  const vaultId = workspace.vault?.vaultId ?? null;
  const [state, setState] = useState<State>(initial);
  const live = useRef({
    auth,
    workspace,
    owner,
    scope,
    visible,
    hubOrigin,
    active,
    brandOrigin,
    originPending,
  });
  live.current = {
    auth,
    workspace,
    owner,
    scope,
    visible,
    hubOrigin,
    active,
    brandOrigin,
    originPending,
  };
  const job = useRef<AbortController | null>(null);
  const displayJob = useRef<AbortController | null>(null);
  const fresh = useRef(0);
  const providerReturn = useRef(false);
  const expectProviderReturn = useCallback(() => {
    if (live.current.scope && live.current.active) providerReturn.current = true;
  }, []);
  const read = useRef<symbol | null>(null);
  const originWaiters = useRef<Set<() => void>>(new Set());
  useEffect(() => {
    if (hubOrigin !== null || !originPending) {
      for (const notify of originWaiters.current) notify();
      originWaiters.current.clear();
    }
  }, [hubOrigin, originPending]);
  const waitForHubOrigin = useCallback((signal: AbortSignal, check: () => void) => {
    check();
    if (live.current.hubOrigin !== null) return Promise.resolve();
    if (!live.current.originPending)
      return Promise.reject(new PersistentExperienceError("verification_failed"));
    return new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        originWaiters.current.delete(onOrigin);
        signal.removeEventListener("abort", onAbort);
      };
      const onAbort = () => {
        cleanup();
        reject(new PersistentExperienceError("cancelled"));
      };
      const onOrigin = () => {
        try {
          check();
        } catch (error) {
          cleanup();
          reject(error);
          return;
        }
        if (live.current.hubOrigin !== null) {
          cleanup();
          resolve();
        } else if (!live.current.originPending) {
          cleanup();
          reject(new PersistentExperienceError("verification_failed"));
        }
      };
      signal.addEventListener("abort", onAbort, { once: true });
      originWaiters.current.add(onOrigin);
    });
  }, []);
  const execute = useCallback(
    async <T>(
      action: (
        controller: PersistentExperienceController,
        api: (path: string, options?: any) => Promise<any>,
        assert: () => void,
        refresh?: () => Promise<any>,
        waitForOrigin?: () => Promise<void>,
      ) => Promise<T>,
      privateRead: boolean | "authorization" | "parallel" = true,
      display = false,
      prepareDisplay?: (
        api: (path: string, options?: any) => Promise<any>,
        assert: () => void,
      ) => Promise<(() => Promise<Response>) | undefined>,
      reuseOwnerResume = false,
      actionTimeoutMs = 120000,
      quietError = false,
      keepLoading = false,
    ): Promise<T | null> => {
      if (job.current) return null;
      if (display && (!live.current.active || displayJob.current)) return null;
      const start = live.current;
      if (
        !start.owner ||
        !start.auth.agentHubConfigured ||
        !start.visible ||
        (privateRead && !start.scope)
      )
        return null;
      if (!display) {
        displayJob.current?.abort();
        displayJob.current = null;
        read.current = null;
      }
      const abort = new AbortController();
      const lane = display ? displayJob : job;
      lane.current = abort;
      let timedOut = false;
      const timer = setTimeout(
        () => {
          timedOut = true;
          abort.abort();
        },
        display ? 14000 : actionTimeoutMs,
      );
      let cancel = () => {};
      const cancelled = new Promise<never>((_, reject) => {
        cancel = () => reject(new PersistentExperienceError(timedOut ? "timeout" : "cancelled"));
        abort.signal.addEventListener("abort", cancel, { once: true });
      });
      let lockedHubOrigin = start.hubOrigin;
      const assert = () => {
        const n = live.current;
        if (
          abort.signal.aborted ||
          lane.current !== abort ||
          (display && !n.active) ||
          n.owner !== start.owner ||
          !n.visible ||
          !n.auth.agentHubConfigured ||
          n.scope !== start.scope
        )
          throw new PersistentExperienceError("cancelled");
        if (n.hubOrigin !== null) {
          if (lockedHubOrigin === null) lockedHubOrigin = n.hubOrigin;
          else if (n.hubOrigin !== lockedHubOrigin)
            throw new PersistentExperienceError("cancelled");
        } else if (lockedHubOrigin !== null) {
          throw new PersistentExperienceError("cancelled");
        }
      };
      const request = async (
        service: "agent-hub" | "portfolio" | "user",
        path: string,
        options: any = {},
      ) => {
        assert();
        const suppliedHeaders = new Headers(options.headers),
          operation = suppliedHeaders.get("idempotency-key"),
          method = options.method ?? "GET",
          safeRetry =
            method === "GET" ||
            (["POST", "PUT", "PATCH"].includes(method) &&
              operation !== null &&
              /^[A-Za-z0-9_-]{22,128}$/.test(operation));
        if (display && method !== "GET")
          throw new PersistentExperienceError("invalid_display_request");
        const requestHeaders = new Headers(
          service === "user" ? undefined : { "X-FolioView-Contract": PERSISTENT_CONTRACT },
        );
        suppliedHeaders.forEach((value, key) => requestHeaders.set(key, value));
        // Snapshot the sealed original once so a delayed retry cannot adopt edits.
        const requestOptions = {
          ...options,
          ...(options.json === undefined ? {} : { json: JSON.parse(JSON.stringify(options.json)) }),
          signal: abort.signal,
          headers: Object.fromEntries(requestHeaders),
        };
        let r: Response;
        for (let attempt = 0; ; attempt++) {
          r = await start.auth.requestPrivate(service, path, start.owner!, requestOptions);
          assert();
          const delay = admissionWait(r);
          if (attempt !== 0 || !safeRetry || delay === null) break;
          void r.body?.cancel().catch(() => {});
          setState((s) => ({ ...s, waitingForService: true }));
          try {
            await waitForAdmission(delay, abort.signal);
            assert();
          } finally {
            setState((s) => (s.owner === start.owner ? { ...s, waitingForService: false } : s));
          }
        }
        return r;
      };
      const api = async (
        service: "agent-hub" | "portfolio" | "user",
        path: string,
        options: any = {},
      ) => {
        const r = await request(service, path, options);
        if (!r.ok)
          throw new PersistentExperienceError(
            r.status === 404
              ? "not_found"
              : r.status === 409
                ? "version_conflict"
                : "request_failed",
          );
        if (!r.body) throw new PersistentExperienceError("invalid_response");
        const reader = r.body.getReader();
        const chunks: Uint8Array[] = [];
        let size = 0;
        const cancel = () => {
          void reader.cancel().catch(() => {});
        };
        abort.signal.addEventListener("abort", cancel, { once: true });
        try {
          for (;;) {
            const p = await reader.read();
            assert();
            if (p.done) break;
            size += p.value.length;
            const maximum =
              /^\/api\/v3\/provider-connections\/[^/]+\/display(?:\?version=2)?$/.test(path)
                ? 1048576
                : 4194304;
            if (size > maximum) throw new PersistentExperienceError("invalid_response");
            chunks.push(p.value);
          }
          const bytes = new Uint8Array(size);
          let offset = 0;
          for (const p of chunks) {
            bytes.set(p, offset);
            offset += p.length;
          }
          const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
          assert();
          return value;
        } finally {
          abort.signal.removeEventListener("abort", cancel);
          cancel();
          reader.releaseLock();
        }
      };
      const refreshVault = (
        signal: AbortSignal,
        forState = false,
        readCurrent?: () => Promise<Response>,
        reuseResume = false,
      ) =>
        live.current.workspace.refreshVault(
          signal,
          forState,
          readCurrent ?? (() => request("agent-hub", "/api/v2/vaults/current")),
          reuseResume,
        );
      const hub = (path: string, options: any = {}) => api("agent-hub", path, options);
      if (!display)
        setState((s) =>
          s.owner === start.owner &&
          (s.hubOrigin === start.hubOrigin || s.hubOrigin === null || start.hubOrigin === null)
            ? {
                ...s,
                busy: true,
                loading: false,
                waitingForService: false,
                error: "",
                ...(privateRead === "authorization" ? {} : { tasks: [] }),
              }
            : { ...initial, owner: start.owner, hubOrigin: start.hubOrigin, busy: true },
        );
      try {
        assert();
        const result = await Promise.race([
          (async () => {
            if (privateRead === true) {
              const readCurrent =
                display && prepareDisplay ? await prepareDisplay(hub, assert) : undefined;
              assert();
              await refreshVault(abort.signal, false, readCurrent, reuseOwnerResume);
              assert();
            }
            return action(
              new PersistentExperienceController(
                api,
                () => ({ ...live.current.workspace, refreshVault }),
                assert,
                abort.signal,
                () => live.current.hubOrigin ?? "",
                () => live.current.brandOrigin,
              ),
              hub,
              assert,
              () => refreshVault(abort.signal, false, undefined, reuseOwnerResume),
              () => waitForHubOrigin(abort.signal, assert),
            );
          })(),
          cancelled,
        ]);
        assert();
        return result;
      } catch (error) {
        if (
          (!abort.signal.aborted || timedOut) &&
          lane.current === abort &&
          live.current.owner === start.owner &&
          live.current.scope === start.scope
        ) {
          const code = (error as { code?: string })?.code;
          if (!display && !quietError)
            setState((s) => ({
              ...s,
              error: [
                "invitation_expired",
                "review_changed",
                "select_task",
                "select_resource",
                "replacement_review_required",
                "resource_not_approved",
                "persistent_operation_pending",
                "version_conflict",
                "source_unavailable",
              ].includes(code ?? "")
                ? code!
                : "request_failed",
            }));
        }
        return null;
      } finally {
        clearTimeout(timer);
        abort.abort();
        abort.signal.removeEventListener("abort", cancel);
        if (lane.current === abort) {
          lane.current = null;
          if (!display)
            setState((s) =>
              s.owner === live.current.owner
                ? {
                    ...s,
                    busy: false,
                    waitingForService: false,
                    ...(keepLoading && live.current.active && live.current.scope === start.scope
                      ? { loading: true, loadError: false, loadScope: start.scope }
                      : {}),
                  }
                : initial,
            );
        }
      }
    },
    [],
  );
  const reload = useCallback(
    async (force = true) => {
      const start = live.current;
      if (
        job.current ||
        displayJob.current ||
        !start.scope ||
        (!start.hubOrigin && !start.originPending) ||
        !start.active ||
        !start.auth.agentHubConfigured ||
        (!force && hasFreshWorkspaceDisplay(fresh.current, Date.now()))
      )
        return null;
      const token = Symbol();
      const transferred = Boolean(start.workspace.vault?.userAuthority);
      read.current = token;
      setState((s) => ({
        ...(s.owner === start.owner ? s : { ...initial, owner: start.owner }),
        loading: true,
        loadError: false,
        loadScope: start.scope,
        hubOrigin: start.hubOrigin ?? s.hubOrigin,
      }));
      let prepared: ConnectionDisplay | null = null;
      const result = await execute(
        async (c, api, assert, refreshParallel, waitForOrigin) => {
          // One snapshot pairs verified credentials and provider slots. No task,
          // resource policy or native-plan scan is needed to show a connection.
          const vaultId = start.workspace.vault!.vaultId;
          const summaryPath = `/api/v3/provider-connections/${vaultId}/summary`;
          const readVersioned = async (basePath: string) => {
            try {
              return await api(`${basePath}?version=2`, { coalesceDisplay: true });
            } catch (error) {
              if (
                error instanceof PersistentExperienceError &&
                ["not_found", "request_failed"].includes(error.code)
              ) {
                return api(basePath, { coalesceDisplay: true });
              }
              throw error;
            }
          };
          let summary: any;
          let caps: any;
          let native: any;
          let credentials: any;
          if (prepared?.mode === "complete") {
            caps = prepared.capabilities.agents;
            native = prepared.capabilities.account;
            credentials = prepared.capabilities.credentials;
            summary = prepared.summary;
          } else {
            const [, loadedSummary] = transferred
              ? await Promise.all([refreshParallel!(), readVersioned(summaryPath)])
              : [null, await readVersioned(summaryPath)];
            assert();
            summary = loadedSummary;
            if (!connectionSummary(summary, vaultId))
              throw new PersistentExperienceError("invalid_response");
            if (summary.capabilities) {
              caps = summary.capabilities.agents;
              native = summary.capabilities.account;
              credentials = summary.capabilities.credentials;
            } else {
              [caps, native, credentials] = await Promise.all(
                [
                  "/api/v2/persistent-agents/capabilities",
                  "/api/v2/persistent-account-authorizations/capabilities",
                  "/api/v3/agent-credentials/capabilities",
                ].map((path) => api(path, { coalesceDisplay: true })),
              );
            }
          }
          if (!connectionSummary(summary, vaultId))
            throw new PersistentExperienceError("invalid_response");
          await waitForOrigin?.();
          assert();
          const providerStates = summary.providers as Record<string, Record<string, any>>;
          const states = new Map(
            summary.credentials.map((item) => [item.connectionId, item.state]),
          );
          const views: PersistentConnectionView[] = summary.connections.map(
            (connection: PersistentConnection) => ({
              connection,
              identity: null,
              credential: null,
              policy: null,
              tasks: [],
              pending: false,
              error: "",
            }),
          );
          let cursor = 0;
          const work = async () => {
            while (cursor < views.length) {
              const view = views[cursor++],
                connection = view.connection;
              assert();
              if (
                connection.status !== "active" ||
                connection.vaultId !== start.workspace.vault!.vaultId
              )
                continue;
              // Transport or verification failure makes the snapshot unavailable.
              // Never turn an unread credential into reauthorization/disconnection.
              const slot = providerStates[connection.provider]?.slot,
                ref = slot?.currentCredential;
              // With a provider slot, only its exact current connection needs
              // credential verification. Legacy ambiguous inventories
              // still verify all candidates instead of inventing a current one.
              if (
                !slot ||
                (ref?.connectionId === connection.connectionId &&
                  ref.clientId === connection.clientId)
              ) {
                const credential = await c.inspectCredential(
                  connection,
                  states.get(connection.connectionId)!,
                );
                assert();
                view.credential = {
                  ...credential.verified,
                  reference: credential.state.lease
                    ? {
                        connectionId: connection.connectionId,
                        clientId: connection.clientId,
                        credentialGeneration: credential.state.lease.generation,
                        credentialFingerprint: credential.state.lease.credentialFingerprint,
                      }
                    : null,
                };
                view.identity = credential.state.identity;
              }
              const pending = await live.current.workspace.loadPersistentPending({
                connectionId: connection.connectionId,
                clientId: connection.clientId,
              });
              view.pending = Boolean(pending);
              view.pendingKind = pending?.kind;
              assert();
            }
          };
          await Promise.all(Array.from({ length: Math.min(2, views.length) }, work));
          assert();
          fresh.current = Date.now();
          setState((s) => ({
            ...s,
            owner: start.owner,
            enabled:
              !!native.accountLinkEnabled && !!credentials.enabled && !!caps.resourceConsentEnabled,
            executionEnabled: !!caps.executionEnabled,
            views,
            providerStates,
            workEvents: summary.workEvents ?? null,
            geminiTrial: summary.geminiTrial ?? null,
            tasks: [],
            busy: false,
            loaded: true,
            loadError: false,
            loadScope: start.scope,
            scope: start.scope,
            hubOrigin: live.current.hubOrigin ?? start.hubOrigin,
            revision: s.revision + 1,
          }));
          return true;
        },
        transferred ? "parallel" : true,
        true,
        // Hub display returns only a separate-read hint for a transferred vault.
        transferred
          ? undefined
          : async (api, assert) => {
              const vaultId = start.workspace.vault!.vaultId;
              const baseDisplayPath = `/api/v3/provider-connections/${vaultId}/display`;
              let value: any;
              try {
                value = await api(`${baseDisplayPath}?version=2`, { coalesceDisplay: true });
              } catch (error) {
                if (
                  error instanceof PersistentExperienceError &&
                  ["not_found", "request_failed"].includes(error.code)
                ) {
                  value = await api(baseDisplayPath, { coalesceDisplay: true });
                } else {
                  throw error;
                }
              }
              assert();
              if (!connectionDisplay(value, vaultId))
                throw new PersistentExperienceError("invalid_response");
              prepared = value;
              return value.mode === "complete"
                ? async () =>
                    Response.json(value.vaultResponse, { headers: { "Cache-Control": "no-store" } })
                : undefined;
            },
        transferred && !force,
      );
      if (read.current === token && live.current.scope === start.scope && live.current.active) {
        setState((s) => ({ ...s, loading: false, loadError: result !== true }));
        read.current = null;
      }
      return result;
    },
    [execute],
  );
  // Only an explicitly viewed legacy task needs its content/authority. Current
  // task-center records already own their assignments and execution history.
  const loadTask = useCallback(
    async (metadata: Record<string, any>) => {
      if (job.current || !live.current.scope || !live.current.active) return false;
      displayJob.current?.abort();
      displayJob.current = null;
      read.current = null;
      const result = await execute(
        async (c, _api, assert) => {
          const task = await c.task(metadata);
          assert();
          setState((s) => ({
            ...s,
            loading: false,
            tasks: [task],
            views: s.views.map((v) => ({
              ...v,
              tasks:
                task.authority.authority?.context.connectionId === v.connection.connectionId ||
                task.authority.taskCenter?.assignments?.some(
                  (r: Record<string, any>) =>
                    r.assignment.credential.connectionId === v.connection.connectionId &&
                    r.plan?.currentAssignment,
                )
                  ? [task]
                  : [],
            })),
          }));
          return true;
        },
        true,
        true,
      );
      return result === true;
    },
    [execute],
  );
  useEffect(() => {
    job.current?.abort();
    job.current = null;
    displayJob.current?.abort();
    displayJob.current = null;
    read.current = null;
    fresh.current = 0;
    providerReturn.current = false;
    setState({ ...initial, owner, hubOrigin: live.current.hubOrigin });
    return () => {
      job.current?.abort();
      job.current = null;
      displayJob.current?.abort();
      displayJob.current = null;
      read.current = null;
    };
  }, [owner, sessionScope]);
  const prevHubOrigin = useRef(hubOrigin);
  useEffect(() => {
    const prev = prevHubOrigin.current;
    prevHubOrigin.current = hubOrigin;
    if (prev === hubOrigin) return;
    if (prev === null && hubOrigin !== null) {
      setState((s) => (s.owner === owner ? { ...s, hubOrigin } : s));
      return;
    }
    job.current?.abort();
    job.current = null;
    displayJob.current?.abort();
    displayJob.current = null;
    read.current = null;
    fresh.current = 0;
    providerReturn.current = false;
    setState({ ...initial, owner, hubOrigin });
  }, [hubOrigin, owner]);
  useEffect(() => {
    if (active && scope) {
      const returning = providerReturn.current;
      providerReturn.current = false;
      void reload(returning);
    } else {
      if (!visible && job.current) {
        job.current.abort();
        job.current = null;
        fresh.current = 0;
      }
      displayJob.current?.abort();
      displayJob.current = null;
      read.current = null;
      setState((s) => ({
        ...s,
        loading: false,
        ...(!visible && { busy: false, waitingForService: false }),
      }));
    }
  }, [active, scope, hubOrigin, reload, visible]);
  useEffect(() => {
    const change = () => setVisible(document.visibilityState !== "hidden");
    change();
    document.addEventListener("visibilitychange", change);
    return () => document.removeEventListener("visibilitychange", change);
  }, []);
  useEffect(() => {
    if (!active) return;
    const onFocus = () => {
      if (!providerReturn.current || !live.current.scope || document.visibilityState === "hidden")
        return;
      providerReturn.current = false;
      void reload();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [active, reload]);
  const perform = useCallback(
    async (action: (c: PersistentExperienceController) => Promise<unknown>) => {
      const result = await execute(
        (c) => action(c),
        true,
        false,
        undefined,
        false,
        120000,
        false,
        true,
      );
      await reload();
      return result !== null;
    },
    [execute, reload],
  );
  const mcpV4FetchedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!active || typeof window === "undefined") return;
    const fromUrl = parseMcpV4HandoffFromLocation();
    if (fromUrl) {
      persistPendingMcpV4Request(fromUrl);
      stripMcpV4HandoffFromUrl();
      setState((s) => ({ ...s, hasQueuedMcpV4: true }));
      return;
    }
    const persisted = readPersistedMcpV4Request();
    if (persisted) {
      setState((s) => (s.hasQueuedMcpV4 ? s : { ...s, hasQueuedMcpV4: true }));
    }
  }, [active]);
  const { agentHubConfigured, requestMcpV4Authorization } = auth;
  useEffect(() => {
    if (!active || !scope || !vaultId || !owner || !agentHubConfigured) return;
    const persisted = readPersistedMcpV4Request();
    if (!persisted || mcpV4FetchedRef.current === persisted.requestId) return;
    mcpV4FetchedRef.current = persisted.requestId;
    const controller = new AbortController();
    let settled = false;
    setState((s) => ({ ...s, mcpV4Busy: true, mcpV4Error: "" }));
    void requestMcpV4Authorization("pending", persisted.requestId, {}, owner, {
      signal: controller.signal,
    })
      .then((raw) => {
        const pending = readMcpV4PendingState(raw);
        const currentVaultId = live.current.workspace.vault?.vaultId ?? null;
        if (pending.vaultId && pending.vaultId !== currentVaultId) {
          throw new Error("vault_mismatch");
        }
        settled = true;
        setState((s) => ({
          ...s,
          mcpV4Pending: pending,
          mcpV4Busy: false,
          mcpV4Error: "",
          hasQueuedMcpV4: true,
        }));
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        settled = true;
        const message = error instanceof Error ? error.message : "request_failed";
        if (["not_found", "expired", "already_completed", "vault_mismatch"].includes(message)) {
          clearPersistedMcpV4Request();
        }
        setState((s) => ({
          ...s,
          mcpV4Pending: null,
          mcpV4Busy: false,
          mcpV4Error: message,
          hasQueuedMcpV4: false,
        }));
      });
    return () => {
      controller.abort();
      if (!settled && mcpV4FetchedRef.current === persisted.requestId) {
        mcpV4FetchedRef.current = null;
      }
    };
  }, [active, agentHubConfigured, owner, requestMcpV4Authorization, scope, vaultId]);
  const approveMcpV4Authorization = useCallback(
    async (includeHoldings = false) => {
      const pending = live.current.owner ? state.mcpV4Pending : null;
      if (!pending || !owner) return null;
      setState((s) => ({ ...s, mcpV4Busy: true, mcpV4Error: "" }));
      try {
        const receipt = await execute(
          async (c) => {
            const prepared = await c.prepareMcpV4Completion(pending, includeHoldings);
            const raw = await auth.requestMcpV4Authorization(
              "complete",
              pending.requestId,
              { payload: prepared.payload },
              owner,
              { idempotencyKey: prepared.operationId },
            );
            return readMcpV4CompleteReceipt(raw);
          },
          true,
          false,
          undefined,
          false,
          120000,
          false,
          true,
        );
        if (!receipt) return null;
        clearPersistedMcpV4Request();
        mcpV4FetchedRef.current = null;
        setState((s) => ({
          ...s,
          mcpV4Pending: null,
          mcpV4Busy: false,
          mcpV4Error: "",
          hasQueuedMcpV4: false,
        }));
        if (typeof window !== "undefined") {
          window.location.assign(receipt.redirectTo);
        }
        return receipt;
      } catch (error) {
        const message = error instanceof Error ? error.message : "request_failed";
        setState((s) => ({ ...s, mcpV4Busy: false, mcpV4Error: message }));
        return null;
      }
    },
    [auth, execute, owner, state.mcpV4Pending],
  );
  const dismissMcpV4Authorization = useCallback(() => {
    clearPersistedMcpV4Request();
    mcpV4FetchedRef.current = null;
    setState((s) => ({
      ...s,
      mcpV4Pending: null,
      mcpV4Busy: false,
      mcpV4Error: "",
      hasQueuedMcpV4: false,
    }));
  }, []);
  const visibleState =
    state.owner === owner &&
    (state.hubOrigin === hubOrigin || state.hubOrigin === null || hubOrigin === null)
      ? state
      : initial;
  const displayState: "locked" | "loading" | "error" | "ready" =
    !scope || !active
      ? "locked"
      : visibleState.loadError || visibleState.error
        ? "error"
        : visibleState.loading ||
            visibleState.busy ||
            visibleState.scope !== scope ||
            !visibleState.loaded ||
            !hasFreshWorkspaceDisplay(fresh.current, Date.now())
          ? "loading"
          : "ready";
  return {
    isBusy: () => job.current !== null,
    ...visibleState,
    displayState,
    loaded: Boolean(scope && visibleState.scope === scope && visibleState.loaded),
    loading: Boolean(owner && visibleState.loadScope === scope && visibleState.loading),
    loadError: Boolean(owner && visibleState.loadScope === scope && visibleState.loadError),
    tasks: scope !== null && visibleState.scope === scope ? visibleState.tasks : [],
    views: scope !== null && visibleState.scope === scope ? visibleState.views : [],
    providerStates:
      scope !== null && visibleState.scope === scope ? visibleState.providerStates : {},
    workEvents: scope !== null && visibleState.scope === scope ? visibleState.workEvents : null,
    geminiTrial: scope !== null && visibleState.scope === scope ? visibleState.geminiTrial : null,
    mcpV4Pending: visibleState.mcpV4Pending,
    mcpV4Busy: visibleState.mcpV4Busy,
    mcpV4Error: visibleState.mcpV4Error,
    hasQueuedMcpV4: visibleState.hasQueuedMcpV4,
    unlocked: !!scope,
    owner,
    reload,
    expectProviderReturn,
    approveMcpV4Authorization,
    dismissMcpV4Authorization,
    connectByokDirect: (provider: ProviderId, apiKey: string, defaultModelId?: string | null) =>
      perform(async (c) => {
        const slot = live.current.owner ? visibleState.providerStates[provider]?.slot : null;
        if (!slot) {
          await c.directEnrollProvider(provider);
        }
        await c.saveByok(provider, apiKey, defaultModelId);
      }),
    saveByok: (provider: ProviderId, apiKey: string, defaultModelId?: string | null) =>
      perform((c) => c.saveByok(provider, apiKey, defaultModelId)),
    deleteByok: (provider: ProviderId) => perform((c) => c.deleteByok(provider)),
    refreshByokModels: (provider: ProviderId) => perform((c) => c.refreshByokModels(provider)),
    setByokDefaultModel: (provider: ProviderId, modelId: string | null) =>
      perform((c) => c.setByokDefaultModel(provider, modelId)),
    setRoutePreference: (provider: ProviderId, preferredRoute: ExecutionRoute) =>
      perform((c) => c.setRoutePreference(provider, preferredRoute)),
    saveClaudeRoutineTrigger: (input: { curlCommand?: string; url?: string; token?: string }) =>
      perform((c) => c.saveClaudeRoutineTrigger(input)),
    deleteClaudeRoutineTrigger: () => perform((c) => c.deleteClaudeRoutineTrigger()),
    enableGeminiTrial: () =>
      perform(async (c) => {
        const slot = visibleState.providerStates.gemini?.slot;
        if (!slot) {
          await c.directEnrollProvider("gemini");
        }
        await c.setRoutePreference("gemini", "platform_trial");
      }),
    refreshGeminiTrialQuota: () => perform((c) => c.readGeminiTrialQuota()),
    readTaskPlaintextInputs: (
      bindings: Parameters<PersistentExperienceController["readPlaintextInputs"]>[0],
    ) => execute((c) => c.readPlaintextInputs(bindings), true, false),
    uploadServerSealedKeys: (
      provider: ProviderId,
      slot?: Record<string, any>,
      allowReenroll = false,
    ) =>
      execute(
        (c) => c.uploadServerSealedKeys(provider, slot, allowReenroll),
        "authorization",
        false,
      ),
    deleteServerSealedKeys: (provider: ProviderId) =>
      execute((c) => c.deleteServerSealedKeys(provider), "authorization", false),
    loadTask,
    invalidateTask: (taskId: string) => {
      displayJob.current?.abort();
      displayJob.current = null;
      read.current = null;
      setState((s) => ({
        ...s,
        loading: false,
        tasks: s.tasks.filter((t) => t.taskId !== taskId),
        views: s.views.map((v) => ({ ...v, tasks: v.tasks.filter((t) => t.taskId !== taskId) })),
      }));
    },
    execute,
    canSyncHoldings: Boolean(scope && hubOrigin && auth.agentHubConfigured),
    executeTaskActivation: <T>(action: Parameters<typeof execute<T>>[0]) =>
      execute(action, "authorization", false, undefined, false, 180000),
    activateTaskBatch: (args: BatchTaskActivationInput) =>
      execute(
        (c) =>
          c.activateTaskBatch(args).catch((err) => ({
            fallback: null,
            error:
              err instanceof PersistentExperienceError
                ? err.code
                : err instanceof Error
                  ? err.message
                  : "request_failed",
          })),
        "authorization",
        false,
        undefined,
        false,
        120000,
        true,
      ),
    review: (connection: PersistentConnection) => execute((c) => c.review(connection)),
    approve: (
      connection: PersistentConnection,
      tasks: PersistentTask[],
      review: Record<string, any>,
      allowReassign: boolean,
    ) => perform((c) => c.approve(connection, tasks, review, allowReassign)),
    withdraw: (connection: PersistentConnection, ids: string[]) =>
      perform((c) => c.revoke(connection, ids)),
    continueOperation: (connection: PersistentConnection) => perform((c) => c.resume(connection)),
    resume: (connection: PersistentConnection) => perform((c) => c.restore(connection)),
    synchronize: (connection: PersistentConnection) => perform((c) => c.synchronize(connection)),
    disconnect: async (connection: PersistentConnection) => {
      const isDirect = connection.clientId.startsWith("direct_");
      const keepByok =
        !isDirect && Boolean(visibleState.providerStates[connection.provider]?.apiKey?.configured);
      const revoked = await execute(
        async (_c, api) =>
          api(`/api/v2/persistent-connections/${connection.connectionId}/revocations`, {
            method: "POST",
            json: { contractVersion: PERSISTENT_CONTRACT },
          }),
        false,
        false,
        undefined,
        false,
        120000,
        false,
        true,
      );
      if (revoked !== null && keepByok) {
        await execute(
          async (c) => c.directEnrollProvider(connection.provider),
          false,
          false,
          undefined,
          false,
          120000,
          false,
          true,
        );
      }
      await reload();
      return revoked !== null;
    },
  };
}
export type PersistentWorkspaceModel = ReturnType<typeof usePersistentWorkspace>;
