"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { SelectedTaskDetail } from "./useTasks";
import {
  EXECUTOR_READINESS_PROFILE,
  isExecutorReadinessState,
  parseTaskControls,
  TASK_CONTROLS_REQUEST,
  TASK_CONTROLS_WITH_READINESS_REQUEST,
  type TaskDetailRead,
} from "@/lib/task-detail-read";
import type { TaskOverviewRead } from "@/lib/task-overview";
import { useAuth } from "./AuthProvider";
import type { HoldingsWorkspace } from "./useHoldingsWorkspace";
import {
  BATCH_ACTIVATION_CLIENT_MS,
  BYOK_RUN_CLIENT_MS,
  isBatchActivationWrite,
  isByokRunWrite,
  isManualPreflightRead,
} from "@/lib/persistent-owner-routes";
import { boundedJson, hasFreshWorkspaceDisplay, untilSignal } from "@/lib/workspace-cache";
import type { TaskMetadata, Vault } from "@/lib/encrypted-types";
import { readReportProviders } from "@/lib/report-provider-attribution";
const CONTRACT = "folioview.agent-workspace.v2.0";
type J = Record<string, any>;
type ExecutorDisplay = { status: "ready" | "loading" | "error"; providers: string[] };
export type TaskRunView = "hidden" | "summary" | "progress";
const ready = (providers: string[] = []): ExecutorDisplay => ({ status: "ready", providers });
function isManualWaiting(items: J[] | undefined): boolean {
  const activeItem = items?.find((item) => item.aggregate?.hasActiveExecutors);
  if (!activeItem) return false;
  if (activeItem.aggregate?.state === "waiting") return true;
  const executors = activeItem.snapshot?.executors;
  return (
    Array.isArray(executors) &&
    executors.length > 0 &&
    executors.every((e: J) => e?.stage === "waiting")
  );
}
const taskHead = (meta: TaskMetadata | null) =>
  meta && [
    meta.taskId,
    meta.taskVersion,
    meta.executionEpoch,
    meta.envelopeFingerprint,
    meta.status,
  ];

// The legacy GET is Owner-authenticated display metadata. Its label cannot supply a grant.
async function legacyConnection(value: J, meta: TaskMetadata, vault: Vault, uid?: string) {
  if (value.contractVersion !== CONTRACT || value.profile !== "folioview.persistent-content.v1")
    throw Error("invalid_response");
  if (value.authority === null && value.envelope === null) return null;
  const c = value.authority?.context;
  const subject =
    vault.archive?.ownerSubject ??
    (uid &&
      Array.from(
        new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(uid))),
        (b) => b.toString(16).padStart(2, "0"),
      ).join(""));
  if (
    !subject ||
    !c ||
    !value.envelope ||
    c.ownerSubject !== subject ||
    c.vaultId !== vault.vaultId ||
    c.rootKeyId !== vault.rootKeyId ||
    c.objectType !== "task" ||
    c.taskId !== meta.taskId ||
    c.objectId !== meta.taskId ||
    !Number.isSafeInteger(c.taskVersion) ||
    c.taskVersion < 1 ||
    !Number.isSafeInteger(c.executionEpoch) ||
    c.executionEpoch < 1 ||
    c.taskVersion > meta.taskVersion ||
    c.executionEpoch > meta.executionEpoch ||
    typeof c.connectionId !== "string" ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(c.connectionId)
  )
    throw Error("invalid_response");
  if (c.taskVersion < meta.taskVersion || c.executionEpoch < meta.executionEpoch) return null;
  if (c.ownerTaskFingerprint !== meta.envelopeFingerprint) throw Error("version_conflict");
  return c.connectionId as string;
}
export function useTaskCenter(
  workspace: HoldingsWorkspace,
  active: boolean,
  selected: TaskMetadata | null,
  overview?: TaskOverviewRead,
  selectedDetail?: SelectedTaskDetail,
  bodyReady = false,
  onMutated?: (taskId: string) => void,
) {
  const auth = useAuth(),
    owner = auth.status === "authenticated" ? auth.sessionKey : null;
  const scope =
    owner &&
    workspace.owner === owner &&
    workspace.phase === "unlocked" &&
    !workspace.needsDeviceApproval
      ? `${owner}:${workspace.vault?.vaultId}:${workspace.vaultGeneration}`
      : null;
  const [state, setState] = useState<{
    scope: string | null;
    enabled: boolean;
    capabilityState: "loading" | "retrying" | "ready" | "error";
    loading: boolean;
    busy: boolean;
    error: string;
    detailFailure: string | null;
    detailLoading: string | null;
    records: Record<string, J>;
    manual: Record<string, J[]>;
    readiness: Record<string, J>;
    pending: J | null;
    trash: J[];
    trashCursor: string | null;
  }>({
    scope: null,
    enabled: false,
    capabilityState: "loading",
    loading: false,
    busy: false,
    error: "",
    detailFailure: null,
    detailLoading: null,
    records: {},
    manual: {},
    readiness: {},
    pending: null,
    trash: [],
    trashCursor: null,
  });
  const selectedKey = JSON.stringify([
    scope,
    workspace.vault?.rootKeyId,
    workspace.vault?.version,
    taskHead(selected),
  ]);
  const inputs = {
    scope,
    workspace,
    owner,
    active,
    selected,
    selectedKey,
    selectedDetail,
    bodyReady,
  };
  const live = useRef(inputs);
  live.current = inputs;
  const combinedEvidence = useRef(new WeakMap<J, Pick<TaskDetailRead, "legacy" | "attribution">>());
  const runVisit = useRef({ key: selectedKey, active });
  if (runVisit.current.key !== selectedKey || runVisit.current.active !== active)
    runVisit.current = { key: selectedKey, active };
  const visit = runVisit.current;
  const queuedHistory = useRef<{
    visit: typeof visit;
    generation: symbol;
    promise: Promise<J>;
  } | null>(null);
  const unsupportedControls = useRef<string | null>(null);
  const stateRef = useRef(state);
  stateRef.current = state;
  const tabReturnLoadRef = useRef(false);
  const tabReturnHistoryRef = useRef(false);
  useEffect(() => {
    tabReturnLoadRef.current = false;
    tabReturnHistoryRef.current = false;
    if (typeof document === "undefined") return;
    let wasHidden = document.visibilityState === "hidden";
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        wasHidden = true;
      } else if (wasHidden) {
        wasHidden = false;
        tabReturnLoadRef.current = true;
        tabReturnHistoryRef.current = true;
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [scope]);
  const failedControls = useRef<symbol | null>(null);
  const recordHeads = useRef(new Map<string, { key: string; at: number }>());
  const lastMutationAtRef = useRef(new Map<string, number>());
  const onMutatedRef = useRef(onMutated);
  onMutatedRef.current = onMutated;
  const runReceipts = useRef(new WeakMap<J, number>());
  const [runRead, setRunRead] = useState<{
    visit: typeof visit;
    record: J | undefined;
    status: "ready" | "error";
  } | null>(null);
  const [runAttempt, setRunAttempt] = useState(0);
  const runGate = useRef({ key: "", ready: false, running: false });
  const liveRecord = useRef<J | undefined>(undefined);
  const manualRefreshController = useRef<AbortController | null>(null);
  const [refreshingManualTask, setRefreshingManualTask] = useState<{
    visit: typeof visit;
    task: string;
  } | null>(null);
  const runObserver = useRef<{
    view: TaskRunView;
    waiting: boolean;
    reschedule?: () => void;
    pollNow?: () => Promise<void>;
  }>({ view: "hidden", waiting: false });
  const setRunView = useCallback((view: TaskRunView) => {
    if (runObserver.current.view === view) return;
    runObserver.current.view = view;
    runObserver.current.reschedule?.();
  }, []);
  const legacyCache = useRef(new WeakMap<J, string[]>());
  const confirmedRulesMap = useRef(new WeakMap<object, { definition: J; control: J }>());
  const [legacy, setLegacy] = useState<{
    key: string;
    record: J;
    value: ExecutorDisplay;
    refreshRecord?: boolean;
  } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const reads = useRef(
      new Map<
        string,
        {
          key: string;
          source?: SelectedTaskDetail;
          visit?: typeof visit;
          force: boolean;
          promise: Promise<J>;
        }
      >(),
    ),
    generations = useRef(new Map<string, symbol>()),
    writes = useRef(false),
    controllers = useRef(new Set<AbortController>());
  const api = useCallback(
    async (
      path: string,
      options: {
        method?: "GET" | "POST" | "DELETE";
        json?: unknown;
        operation?: string;
        signal?: AbortSignal;
        display?: boolean;
      } = {},
    ): Promise<J> => {
      const start = live.current;
      const method = options.method ?? "GET";
      const controlsRead =
        (options.json === TASK_CONTROLS_REQUEST ||
          options.json === TASK_CONTROLS_WITH_READINESS_REQUEST) &&
        method === "POST" &&
        path.endsWith("/detail/query");
      const readinessWrite = /\/readiness(?:\/[^/]+)?$/.test(path) && method !== "GET";
      if (method !== "GET" && !controlsRead && !readinessWrite) overview?.invalidate();
      if (!start.owner) throw Error("session_expired");
      const control = new AbortController();
      controllers.current.add(control);
      const abort = () => control.abort();
      if (options.signal?.aborted) abort();
      else options.signal?.addEventListener("abort", abort, { once: true });
      let timedOut = false;
      const cancelled = () => Error(timedOut ? "request_timeout" : "cancelled");
      const timer = setTimeout(
        () => {
          timedOut = true;
          control.abort();
        },
        isByokRunWrite(path, method)
          ? BYOK_RUN_CLIENT_MS
          : isBatchActivationWrite(path, method)
            ? BATCH_ACTIVATION_CLIENT_MS
            : controlsRead || isManualPreflightRead(path, method)
              ? 24_000
              : 14_000,
      );
      try {
        const response = await untilSignal(
          auth.requestPrivate("agent-hub", path, start.owner, {
            method,
            json: options.json,
            ...(options.display ? { coalesceDisplay: true } : {}),
            signal: control.signal,
            headers: {
              "X-FolioView-Contract": CONTRACT,
              ...(options.operation ? { "Idempotency-Key": options.operation } : {}),
            },
          }),
          control.signal,
          cancelled,
        );
        if (live.current.owner !== start.owner || live.current.scope !== start.scope)
          throw Error("cancelled");
        if (!response.ok) {
          if (controlsRead && [400, 413].includes(response.status)) {
            const body = await boundedJson(response, 4096, control.signal, cancelled);
            if (
              body?.contractVersion === CONTRACT &&
              response.status === 400 &&
              body.error?.code === "malformed_request"
            )
              throw Error("controls_unsupported");
            if (
              body?.contractVersion === CONTRACT &&
              response.status === 413 &&
              body.error?.code === "payload_too_large"
            )
              throw Error("controls_too_large");
            throw Error("request_failed");
          }
          void response.body?.cancel().catch(() => {});
          throw Error(
            response.status === 404
              ? "not_found"
              : response.status === 409
                ? "version_conflict"
                : response.status === 403
                  ? "authorization_changed"
                  : response.status >= 500
                    ? "service_unavailable"
                    : "request_failed",
          );
        }
        const data = await boundedJson(response, 1048576, control.signal, cancelled);
        if (!data || typeof data !== "object" || Array.isArray(data))
          throw Error("invalid_response");
        if (live.current.scope !== start.scope || live.current.owner !== start.owner)
          throw Error("cancelled");
        return data;
      } finally {
        clearTimeout(timer);
        controllers.current.delete(control);
        options.signal?.removeEventListener("abort", abort);
      }
    },
    [auth.requestPrivate, overview],
  );
  const error = (e: unknown) => (e instanceof Error ? e.message : "request_failed");
  const update = useCallback((value: Partial<typeof state>, expected = live.current.scope) => {
    if (expected && live.current.scope === expected)
      setState((s) => ({ ...s, ...value, scope: expected }));
  }, []);
  const base = useCallback(
    (task: string) => `/api/v3/task-center/${live.current.workspace.vault!.vaultId}/tasks/${task}`,
    [],
  );
  const markMutated = useCallback((taskId: string) => {
    lastMutationAtRef.current.set(taskId, Date.now());
    onMutatedRef.current?.(taskId);
  }, []);
  // Invalidate the visible receipt even when an assignment changes without a new task version.
  const invalidateDetail = useCallback((task: string) => {
    generations.current.set(task, Symbol());
    reads.current.delete(task);
    recordHeads.current.delete(task);
  }, []);
  const load = useCallback(
    async (task: string, force = false, preferCombined = false) => {
      const start = live.current;
      if (!start.scope || !start.active || start.selected?.taskId !== task) return null;
      const meta = start.selected,
        key = start.selectedKey;
      const receipt = recordHeads.current.get(task);
      const age = receipt ? Date.now() - receipt.at : Infinity;
      const isTabReturn = tabReturnLoadRef.current;
      if (isTabReturn) tabReturnLoadRef.current = false;
      if (
        !force &&
        receipt?.key === key &&
        ((age >= 0 && age < 15000) ||
          (isTabReturn && hasFreshWorkspaceDisplay(receipt.at, Date.now())))
      )
        return null;
      const lastMutationAt = lastMutationAtRef.current.get(task) ?? -1;
      const source =
        !force &&
        start.selectedDetail?.current() &&
        (start.selectedDetail.createdAt ?? 0) > lastMutationAt &&
        start.selectedDetail.scope === start.scope &&
        start.selectedDetail.vaultVersion === start.workspace.vault?.version &&
        JSON.stringify(taskHead(start.selectedDetail.metadata)) === JSON.stringify(taskHead(meta))
          ? start.selectedDetail
          : undefined;
      const openingVisit = runVisit.current;
      const combined =
        !source &&
        (!force || preferCombined) &&
        start.bodyReady &&
        unsupportedControls.current !== start.scope;
      const inFlight = reads.current.get(task);
      if (
        inFlight?.key === key &&
        inFlight.source === source &&
        (!force || inFlight.force) &&
        (!combined || inFlight.visit === openingVisit)
      )
        return inFlight.promise;
      const generation = Symbol();
      generations.current.set(task, generation);
      const sameGeneration = () =>
        live.current.scope === start.scope &&
        live.current.active &&
        generations.current.get(task) === generation;
      const original = () => {
        const stateRead = source?.read() ?? api(base(task)).then((state) => ({ state }));
        if (source || (start.bodyReady && !force)) {
          const history = api(base(task) + "/manual", { signal: source?.signal });
          void history.catch(() => {});
          queuedHistory.current = { visit: openingVisit, generation, promise: history };
        }
        return stateRead;
      };
      const read = async (): Promise<TaskDetailRead | { state: J; readiness?: J }> => {
        if (!combined) return original();
        try {
          const wire = await api(base(task) + "/detail/query", {
            method: "POST",
            json: TASK_CONTROLS_WITH_READINESS_REQUEST,
          });
          const view = parseTaskControls(
            wire,
            meta.vaultId,
            task,
            start.workspace.vault?.archive?.ownerSubject,
            { includeReadiness: true },
          );
          if (sameGeneration() && runVisit.current === openingVisit)
            queuedHistory.current = {
              visit: openingVisit,
              generation,
              promise: Promise.resolve(view.manual),
            };
          return view;
        } catch (cause) {
          if (!sameGeneration() || runVisit.current !== openingVisit) throw Error("cancelled");
          const code = error(cause);
          if (code !== "controls_unsupported" && code !== "controls_too_large") throw cause;
          if (code === "controls_unsupported") unsupportedControls.current = start.scope;
          return original();
        }
      };
      const promise = (async () => {
        const existing =
          !force && receipt?.key === key && stateRef.current.scope === start.scope
            ? stateRef.current.records[task]
            : undefined;
        const hasWarmRecord = Boolean(
          existing &&
          existing.taskId === task &&
          existing.taskVersion === meta.taskVersion &&
          existing.executionEpoch === meta.executionEpoch,
        );
        update(
          { ...(hasWarmRecord ? {} : { detailLoading: key }), detailFailure: null },
          start.scope,
        );
        try {
          const response = await read();
          const data = response.state;
          const checked = await start.workspace.verifyTaskCenterState(data);
          if (
            !sameGeneration() ||
            (source && !source.current()) ||
            (combined && runVisit.current !== openingVisit)
          )
            return {};
          if (
            checked.taskId !== task ||
            checked.taskVersion !== meta.taskVersion ||
            checked.executionEpoch !== meta.executionEpoch
          )
            throw Error("version_conflict");
          if ("legacy" in response)
            combinedEvidence.current.set(checked, {
              legacy: response.legacy,
              attribution: response.attribution,
            });
          recordHeads.current.set(task, { key, at: Date.now() });
          const nextReadiness = "readiness" in response ? response.readiness : undefined;
          const visible = live.current.selectedKey === key;
          setState((s) => ({
            ...s,
            scope: start.scope,
            records: { ...s.records, [task]: checked },
            ...(nextReadiness ? { readiness: { ...s.readiness, [task]: nextReadiness } } : {}),
            ...(visible ? { detailLoading: null, detailFailure: null } : {}),
          }));
          return data;
        } catch (e) {
          if (sameGeneration() && live.current.selectedKey === key && error(e) !== "cancelled") {
            if (combined) failedControls.current = generation;
            update({ detailFailure: key, detailLoading: null }, start.scope);
          }
          return {};
        } finally {
          if (generations.current.get(task) === generation) reads.current.delete(task);
        }
      })();
      reads.current.set(task, {
        key,
        source,
        visit: combined ? openingVisit : undefined,
        force,
        promise,
      });
      return promise;
    },
    [api, base, update],
  );
  const send = useCallback(
    async (packet: J, refreshDetail = true) => {
      const start = live.current;
      const path =
        base(packet.taskId) + (packet.action === "manual_intent" ? "/manual" : "/commands");
      const receipt = await api(path, {
        method: "POST",
        json: packet.body,
        operation: packet.operationId,
      });
      await start.workspace.finishTaskCenterPending(packet.taskId, receipt);
      if (live.current.scope !== start.scope) throw Error("cancelled");
      if (
        packet.action === "set_rules" &&
        receipt &&
        typeof receipt === "object" &&
        "definition" in receipt &&
        receipt.definition
      ) {
        confirmedRulesMap.current.set(receipt, {
          definition: receipt.definition,
          control: packet.body.command,
        });
      }
      if (packet.action === "manual_intent") {
        if (live.current.scope === start.scope) {
          const encoded = packet.body.command.payload.replaceAll("-", "+").replaceAll("_", "/");
          const p = JSON.parse(
            new TextDecoder().decode(Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0))),
          );
          const pending = {
            receipt,
            snapshot: {
              requestId: packet.operationId,
              taskId: packet.taskId,
              requestedAt: receipt.acceptedAt,
              executors: p.intent.assignments.map((a: J) => ({
                ...a,
                runId: null,
                resultId: null,
                stage: "waiting",
              })),
            },
            aggregate: {
              state: "waiting",
              hasActiveExecutors: true,
              counts: { waiting: p.intent.assignments.length },
            },
            canCancel: true,
            expiresAt: receipt.expiresAt,
          };
          if (liveRecord.current && live.current.selected?.taskId === packet.taskId)
            runReceipts.current.set(liveRecord.current, Date.now());
          setState((s) => ({
            ...s,
            pending: null,
            manual: {
              ...s.manual,
              [packet.taskId]: [
                pending,
                ...(s.manual[packet.taskId] ?? []).filter(
                  (v) => v.snapshot.requestId !== packet.operationId,
                ),
              ],
            },
          }));
        }
        return receipt;
      }
      invalidateDetail(packet.taskId);
      markMutated(packet.taskId);
      update({ pending: null }, start.scope);
      if (refreshDetail && packet.action !== "trash") await load(packet.taskId, true);
      return receipt;
    },
    [api, base, load, update, invalidateDetail, markMutated],
  );
  const command = useCallback(
    async (
      task: string,
      action: string,
      value: unknown = null,
      provided?: J,
      refreshDetail = true,
    ) => {
      const start = live.current;
      const startingVisit = runVisit.current;
      if (!start.scope || writes.current || !start.workspace.canWriteState)
        throw Error("unlock_required");
      const requireRunState = () => {
        if (action !== "manual_intent") return;
        const gate = runGate.current;
        if (
          runVisit.current !== startingVisit ||
          live.current.selected?.taskId !== task ||
          gate.key !== start.selectedKey ||
          !gate.ready
        )
          throw Error("request_failed");
        if (gate.running) throw Error("operation_pending");
      };
      let checkingManualRun = false;
      writes.current = true;
      update({ busy: true, error: "" }, start.scope);
      try {
        requireRunState();
        const existing = await start.workspace.loadTaskCenterPending(task);
        if (existing) {
          update({ pending: existing }, start.scope);
          throw Error("operation_pending");
        }
        checkingManualRun = action === "manual_intent";
        const definition = provided && action !== "manual_intent" ? provided : api(base(task));
        const [current, history] = await Promise.all([
          definition,
          action === "manual_intent" ? api(base(task) + "/manual") : null,
        ]);
        requireRunState();
        if (history) {
          if (!Array.isArray(history.items)) throw Error("invalid_response");
          const items = history.items;
          setState((s) => ({ ...s, manual: { ...s.manual, [task]: items } }));
          // Another client may have started this task since its detail was opened.
          const active = items.filter((item: J) => item.aggregate?.hasActiveExecutors);
          if (active.length) {
            const targetIds = Array.isArray(value)
              ? value.map((item: unknown) =>
                  typeof item === "string"
                    ? item
                    : item && typeof item === "object"
                      ? (item as J).assignmentId
                      : "",
                )
              : [];
            const matching = active.find(
              ({ snapshot }: J) =>
                snapshot?.taskId === task &&
                Array.isArray(value) &&
                Array.isArray(snapshot.executors) &&
                snapshot.executors.length === value.length &&
                snapshot.executors.every((entry: J) => targetIds.includes(entry.assignmentId)),
            );
            if (!matching) {
              update({ error: "manual_other_active" }, start.scope);
              return;
            }
            const requestId = matching.snapshot.requestId;
            if (typeof requestId !== "string" || !requestId) throw Error("invalid_response");
            return { taskId: task, requestId };
          }
        }
        checkingManualRun = false;
        const packet = await start.workspace.prepareTaskCenterControl({
          state: current,
          action,
          value,
        });
        update({ pending: packet }, start.scope);
        return await send(packet, refreshDetail);
      } catch (e) {
        if (action !== "manual_intent" || runVisit.current === startingVisit) {
          const code = error(e);
          const failedCheck =
            checkingManualRun &&
            !["authorization_changed", "not_found", "version_conflict", "cancelled"].includes(code);
          update({ error: failedCheck ? "manual_not_sent" : code }, start.scope);
        }
        throw e;
      } finally {
        writes.current = false;
        update({ busy: false }, start.scope);
      }
    },
    [api, base, send, update],
  );
  const recover = useCallback(
    async (task: string, replay = false, abandon = false) => {
      const start = live.current;
      if (!start.scope || writes.current) return;
      writes.current = true;
      update({ busy: true, error: "" }, start.scope);
      try {
        const packet = await start.workspace.loadTaskCenterPending(task);
        if (!packet) {
          update({ pending: null }, start.scope);
          return;
        }
        update({ pending: packet }, start.scope);
        if (abandon) {
          const bytes = new TextEncoder().encode(
            packet.body.command.protected + "." + packet.body.command.payload,
          );
          const fp = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (b) =>
            b.toString(16).padStart(2, "0"),
          ).join("");
          const outcome = await api(base(task) + `/operations/${packet.operationId}/cancel`, {
            method: "POST",
            json: { contractVersion: CONTRACT, fingerprint: fp },
          });
          await start.workspace.finishTaskCenterPending(task, outcome);
          update({ pending: null }, start.scope);
          await load(task, true);
          return;
        }
        if (replay) {
          await send(packet);
          return;
        }
        const data = await api(
          base(task) +
            (packet.action === "manual_intent"
              ? `/manual/${packet.operationId}`
              : `/operations/${packet.operationId}`),
        );
        await start.workspace.finishTaskCenterPending(
          task,
          packet.action === "manual_intent" ? data.receipt : data,
        );
        update({ pending: null }, start.scope);
        await load(task, true);
      } catch (e) {
        update({ error: error(e) }, start.scope);
      } finally {
        writes.current = false;
        update({ busy: false }, start.scope);
      }
    },
    [api, base, load, send, update],
  );
  const cancel = useCallback(
    async (task: string, intent: string) => {
      const start = live.current;
      try {
        await api(base(task) + `/manual/${intent}/cancel`, {
          method: "POST",
          json: { contractVersion: CONTRACT },
        });
        const data = await api(base(task) + "/manual");
        if (!Array.isArray(data.items)) throw Error("invalid_response");
        if (live.current.scope !== start.scope) return;
        if (liveRecord.current && live.current.selected?.taskId === task)
          runReceipts.current.set(liveRecord.current, Date.now());
        setState((s) => ({ ...s, manual: { ...s.manual, [task]: data.items } }));
      } catch (e) {
        update({ error: error(e) }, start.scope);
      }
    },
    [api, base, update],
  );
  const purgeTrashTask = useCallback(
    async (row: J, reviewedScope: string) => {
      const start = live.current;
      if (start.scope !== reviewedScope || !start.scope || !start.workspace.canWriteState)
        throw Error("unlock_required");
      if (writes.current) throw Error("operation_pending");
      writes.current = true;
      update({ busy: true, error: "" }, reviewedScope);
      const checked = () => {
        if (live.current.scope !== reviewedScope) throw Error("cancelled");
      };
      try {
        const d = row.definition,
          task = row.taskId;
        const validEnvelope =
          row.envelope?.metadata?.taskId === task &&
          row.envelope.metadata.taskVersion === d?.taskVersion;
        const validOrchestrated =
          !row.envelope &&
          row.orchestratedTask?.taskId === task &&
          row.orchestratedTask?.vaultId === start.workspace.vault!.vaultId &&
          row.orchestratedTask?.taskVersion === d?.taskVersion;
        if (
          !d ||
          !row.title ||
          !row.canRestore ||
          d.status !== "trashed" ||
          d.taskId !== task ||
          d.vaultId !== start.workspace.vault!.vaultId ||
          (!validEnvelope && !validOrchestrated)
        )
          throw Error("version_conflict");
        const path = base(task);
        const sameReview = (actual: J | null | undefined) =>
          actual?.status === "trashed" &&
          [
            "ownerSubject",
            "vaultId",
            "taskId",
            "taskVersion",
            "executionEpoch",
            "definitionVersion",
            "lifecycleEpoch",
            "deletedAt",
          ].every((key) => actual[key] === d[key]);
        let packet = await start.workspace.loadTaskCenterPending(task);
        checked();
        if (packet && (packet.action !== "purge" || !sameReview(packet.definition)))
          throw Error("operation_pending");
        if (!packet) {
          const current = await api(path);
          checked();
          if (
            current.taskId !== task ||
            !sameReview(current.rules?.definition) ||
            current.taskVersion !== d.taskVersion ||
            current.executionEpoch !== d.executionEpoch
          )
            throw Error("version_conflict");
          packet = await start.workspace.prepareTaskCenterControl({
            state: current,
            action: "purge",
            value: null,
          });
          checked();
        }
        // A lost POST can have committed already. Only a confirmed maintenance result
        // can resolve that ambiguity. An ordinary 404 neither proves nor completes erasure.
        let accepted = false;
        try {
          await send(packet, false);
          accepted = true;
        } catch (e) {
          checked();
          if (
            ![
              "not_found",
              "request_timeout",
              "service_unavailable",
              "request_failed",
              "Failed to fetch",
            ].includes(error(e))
          )
            throw e;
        }
        checked();
        try {
          let lastResult: J | null = null;
          for (let step = 0; step < 28; step++) {
            const result = await api(path + "/maintenance", {
              method: "POST",
              json: { contractVersion: CONTRACT },
            });
            if (
              result.contractVersion !== CONTRACT ||
              typeof result.complete !== "boolean" ||
              typeof result.reviewRequired !== "boolean" ||
              (result.complete && result.reviewRequired)
            )
              throw Error("invalid_response");
            if (step === 0 && !accepted) {
              await start.workspace.clearConfirmedPurge(task, packet.operationId);
            }
            checked();
            lastResult = result;
            if (result.complete || result.reviewRequired) break;
          }
          if (lastResult?.complete) {
            update(
              {
                pending: null,
                trash: stateRef.current.trash.filter((item) => item.taskId !== task),
              },
              reviewedScope,
            );
            return "purgeComplete" as const;
          }
          if (lastResult?.reviewRequired) {
            update(
              {
                pending: null,
                trash: stateRef.current.trash.map((item) =>
                  item.taskId === task ? { ...item, cleanupState: "review_required" } : item,
                ),
              },
              reviewedScope,
            );
            return "purgeReview" as const;
          }
          update({ pending: null }, reviewedScope);
          return "purgePending" as const;
        } catch (e) {
          checked();
          if (
            accepted &&
            ["request_timeout", "service_unavailable", "not_found"].includes(error(e))
          )
            return "purgePending" as const;
          if (error(e) === "not_found") throw Error("purge_unconfirmed");
          throw e;
        }
      } catch (e) {
        update({ error: error(e) }, reviewedScope);
        throw e;
      } finally {
        writes.current = false;
        update({ busy: false }, reviewedScope);
      }
    },
    [api, base, send, update],
  );
  const trashList = useCallback(
    async (more = false) => {
      const start = live.current;
      if (!start.scope) return;
      update({ loading: true, error: "" });
      try {
        const root = `/api/v3/task-center/${start.workspace.vault!.vaultId}/trash`;
        const page = await api(root + "/query", {
          method: "POST",
          json: {
            contractVersion: CONTRACT,
            cursor: more && state.scope === start.scope ? state.trashCursor : null,
          },
        });
        // Opportunistic bounded retirement, only after the service reports expiry or immediate purge.
        // Never schedule work, retire a recoverable row, or loop past review-required data.
        const completedIds = new Set<string>();
        const reviewRequiredIds = new Set<string>();
        for (const row of page.items) {
          if (
            !row.canRestore &&
            row.cleanupState === "pending" &&
            (row.definition?.status === "purged" || row.definition?.purgeAfter * 1000 <= Date.now())
          ) {
            for (let step = 0; step < 8; step++) {
              const result = await api(base(row.taskId) + "/maintenance", {
                method: "POST",
                json: { contractVersion: CONTRACT },
              });
              if (
                result.contractVersion !== CONTRACT ||
                typeof result.complete !== "boolean" ||
                typeof result.reviewRequired !== "boolean" ||
                (result.complete && result.reviewRequired)
              )
                throw Error("invalid_response");
              if (result.complete) {
                completedIds.add(row.taskId);
                break;
              }
              if (result.reviewRequired) {
                reviewRequiredIds.add(row.taskId);
                break;
              }
            }
          }
        }
        const visibleItems = page.items.filter((row: J) => !completedIds.has(row.taskId));
        const rows = await Promise.all(
          visibleItems.map(async (row: J) => {
            if (
              row.envelope &&
              (row.envelope.metadata?.taskId !== row.taskId ||
                row.envelope.metadata?.vaultId !== start.workspace.vault!.vaultId ||
                row.envelope.metadata?.taskVersion !== row.definition?.taskVersion)
            )
              throw Error("invalid_response");
            if (
              !row.envelope &&
              row.orchestratedTask &&
              (row.orchestratedTask.taskId !== row.taskId ||
                row.orchestratedTask.vaultId !== start.workspace.vault!.vaultId ||
                row.orchestratedTask.taskVersion !== row.definition?.taskVersion)
            )
              throw Error("invalid_response");
            let title: string | null = null;
            if (row.envelope) {
              title = (await start.workspace.openTask(row.envelope)).name;
            } else if (
              row.orchestratedTask &&
              typeof start.workspace.openOrchestratedTask === "function"
            ) {
              title = (await start.workspace.openOrchestratedTask(row.orchestratedTask)).name;
            }
            return {
              ...row,
              ...(reviewRequiredIds.has(row.taskId) ? { cleanupState: "review_required" } : {}),
              title,
            };
          }),
        );
        update(
          {
            trash: more ? [...state.trash, ...rows] : rows,
            trashCursor: page.nextCursor,
            loading: false,
          },
          start.scope,
        );
      } catch (e) {
        update({ loading: false, error: error(e) }, start.scope);
      }
    },
    [api, base, update, state.scope, state.trash, state.trashCursor],
  );
  useEffect(() => {
    for (const c of controllers.current) c.abort();
    manualRefreshController.current?.abort();
    manualRefreshController.current = null;
    setRefreshingManualTask(null);
    reads.current.clear();
    generations.current.clear();
    runReceipts.current = new WeakMap();
    setRunRead(null);
    legacyCache.current = new WeakMap();
    confirmedRulesMap.current = new WeakMap();
    combinedEvidence.current = new WeakMap();
    queuedHistory.current = null;
    failedControls.current = null;
    unsupportedControls.current = null;
    recordHeads.current.clear();
    lastMutationAtRef.current.clear();
    setLegacy(null);
    setState({
      scope,
      enabled: false,
      capabilityState: "loading",
      loading: false,
      busy: false,
      error: "",
      detailFailure: null,
      detailLoading: null,
      records: {},
      manual: {},
      readiness: {},
      pending: null,
      trash: [],
      trashCursor: null,
    });
    return () => {
      for (const c of controllers.current) c.abort();
    };
  }, [scope, api, update, overview]);
  const capabilityState = state.scope === scope ? state.capabilityState : "loading";
  useEffect(() => {
    if (!scope || !active || capabilityState === "ready" || capabilityState === "error") return;
    const control = new AbortController();
    const loadCapabilities = async () => {
      const snapshot =
        capabilityState === "retrying" ? null : await overview?.acquireWithFallback(control.signal);
      if (
        control.signal.aborted ||
        live.current.scope !== scope ||
        (overview && (!live.current.active || document.visibilityState === "hidden"))
      )
        return;
      const v =
        snapshot?.data.capabilities ??
        (await api("/api/v3/task-center/capabilities", { signal: control.signal }));
      if (!control.signal.aborted)
        update({ enabled: v.enabled === true, capabilityState: "ready" }, scope);
    };
    void loadCapabilities().catch(() => {
      if (!control.signal.aborted) update({ capabilityState: "error" }, scope);
    });
    return () => control.abort();
  }, [scope, active, capabilityState, api, update, overview]);
  const overviewReceipt = overview?.receipt;
  useEffect(() => {
    if (overviewReceipt && scope)
      update(
        { enabled: overviewReceipt.data.capabilities.enabled === true, capabilityState: "ready" },
        scope,
      );
  }, [scope, overviewReceipt, update]);
  useEffect(() => {
    if (scope && active && selected) void load(selected.taskId);
  }, [scope, active, selectedKey, selectedDetail, load]);
  const current = scope && state.scope === scope ? state : null;
  const task = selected?.taskId;
  const record =
    task &&
    current?.detailLoading !== selectedKey &&
    current?.detailFailure !== selectedKey &&
    recordHeads.current.get(task)?.key === selectedKey
      ? current?.records[task]
      : undefined;
  liveRecord.current = record;
  const needsLegacy = Boolean(
    active &&
    selected?.status === "active" &&
    selected.resourceBindings.length &&
    record &&
    !record.rules,
  );
  useEffect(() => {
    const vault = workspace.vault;
    if (!needsLegacy || !record || !selected || !vault || !scope) return;
    const previous = legacyCache.current.get(record);
    if (previous) {
      setLegacy({ key: selectedKey, record, value: ready(previous) });
      return;
    }
    const control = new AbortController();
    const current = () =>
      !control.signal.aborted && live.current.active && live.current.selectedKey === selectedKey;
    const options = { signal: control.signal, display: true };
    setLegacy({ key: selectedKey, record, value: { status: "loading", providers: [] } });
    async function read(meta: TaskMetadata, v: Vault, verified: J) {
      try {
        const combined = combinedEvidence.current.get(verified);
        if (combined && !combined.legacy) throw Error("invalid_response");
        const authority =
          combined?.legacy?.status === "ready"
            ? combined.legacy.data
            : await api(
                `/api/v2/persistent-content/${v.vaultId}/tasks/${meta.taskId}/authority`,
                options,
              );
        const id = await legacyConnection(authority, meta, v, auth.profile?.uid);
        if (!current()) return;
        const providers: string[] = [];
        if (id) {
          const receipt = overview?.receipt;
          const age = receipt ? Date.now() - receipt.at : Infinity;
          const cached =
            receipt &&
            receipt.scope === `${scope}:${v.version}` &&
            receipt.data.vaultId === v.vaultId &&
            age >= 0 &&
            age < 30000
              ? readReportProviders(receipt.data.connections, v.vaultId)[id]
              : undefined;
          const bundled = combined?.attribution;
          if (combined?.legacy?.status === "ready" && !bundled) throw Error("invalid_response");
          const provider =
            bundled?.status === "ready"
              ? readReportProviders(bundled.data, v.vaultId)[id]
              : (cached ??
                readReportProviders(
                  await api("/api/v2/persistent-connections", options),
                  v.vaultId,
                )[id]);
          if (!provider) throw Error("authorization_changed");
          providers.push(provider);
        }
        if (!current()) return;
        legacyCache.current.set(verified, providers);
        setLegacy({ key: selectedKey, record: verified, value: ready(providers) });
      } catch (e) {
        if (current())
          setLegacy({
            key: selectedKey,
            record: verified,
            value: { status: "error", providers: [] },
            refreshRecord: error(e) === "version_conflict",
          });
      }
    }
    void read(selected, vault, record);
    return () => control.abort();
  }, [scope, selectedKey, needsLegacy, record, attempt, api, overview, auth.profile?.uid]);
  // Dispatch the primary state and, when necessary, its original authority first.
  // Run history and the encrypted outbox govern actions, not executor presentation.
  const recordFailed = current?.detailFailure === selectedKey;
  useEffect(() => {
    if (!active || !scope || !task || (!record && !recordFailed)) return;
    // A returning visit can still see the old record in the render that starts its refresh.
    if (reads.current.has(task)) return;
    const control = new AbortController();
    const generation = generations.current.get(task);
    if (recordFailed && generation && failedControls.current === generation) {
      setRunRead({ visit, record, status: "error" });
      return;
    }
    const valid = () =>
      !control.signal.aborted &&
      runVisit.current === visit &&
      generations.current.get(task) === generation;
    setRunRead(null);
    const readHistory = async () => {
      const at = record && runReceipts.current.get(record);
      const age = at === undefined ? Infinity : Date.now() - at;
      const isTabReturn = tabReturnHistoryRef.current;
      if (isTabReturn) tabReturnHistoryRef.current = false;
      const activeInState = Boolean(
        stateRef.current.scope === scope &&
        stateRef.current.manual[task]?.some((item) => item.aggregate?.hasActiveExecutors),
      );
      if (
        (age >= 0 && age < 15000) ||
        (isTabReturn &&
          !activeInState &&
          at !== undefined &&
          hasFreshWorkspaceDisplay(at, Date.now()))
      )
        return;
      const early = queuedHistory.current;
      const queued =
        early?.visit === visit && early.generation === generation ? early.promise : undefined;
      const data = await (queued ?? api(base(task) + "/manual", { signal: control.signal }));
      if (!Array.isArray(data.items)) throw Error("invalid_response");
      if (!valid()) return;
      if (queued && queuedHistory.current === early) queuedHistory.current = null;
      if (record) runReceipts.current.set(record, Date.now());
      setState((s) => ({ ...s, manual: { ...s.manual, [task]: data.items } }));
      return data.items as J[];
    };
    const selectedWorkspace = live.current.workspace;
    const readPending = async () => {
      const packet = await selectedWorkspace.loadTaskCenterPending(task);
      if (valid() && !writes.current) update({ pending: packet }, scope);
      return packet;
    };
    const checkControls = async () => {
      const [items, packet] = await Promise.all([readHistory(), readPending()]);
      if (!valid() || writes.current || packet?.action !== "manual_intent") return;
      // Recover a lost response only when this exact request is already in the owner's history.
      if (
        !items?.some(
          ({ snapshot }) => snapshot?.taskId === task && snapshot.requestId === packet.operationId,
        )
      )
        return;
      const data = await api(base(task) + `/manual/${packet.operationId}`, {
        signal: control.signal,
      });
      if (!valid() || writes.current) return;
      await selectedWorkspace.finishTaskCenterPending(task, data.receipt);
      if (valid() && !writes.current) update({ pending: null }, scope);
    };
    void checkControls().then(
      () => {
        if (valid()) setRunRead({ visit, record, status: "ready" });
      },
      () => {
        if (valid()) setRunRead({ visit, record, status: "error" });
      },
    );
    return () => control.abort();
  }, [active, scope, visit, task, record, recordFailed, runAttempt, api, base, update]);
  const runState =
    active && runRead?.visit === visit && runRead.record === record ? runRead.status : "loading";
  const running = Boolean(
    task && current?.manual[task]?.some((item) => item.aggregate?.hasActiveExecutors),
  );
  runGate.current = { key: selectedKey, ready: runState === "ready" && Boolean(record), running };
  runObserver.current.waiting = isManualWaiting(task ? current?.manual[task] : undefined);
  useEffect(
    () => () => {
      manualRefreshController.current?.abort();
      manualRefreshController.current = null;
      setRefreshingManualTask(null);
    },
    [scope, task],
  );
  useEffect(() => {
    if (!task || runState !== "ready" || !running) {
      delete runObserver.current.pollNow;
      return;
    }
    const taskId = task;
    const generation = generations.current.get(taskId);
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pending: AbortController | undefined;
    let inFlight: Promise<void> | undefined;
    const currentVisit = () =>
      !stopped && runVisit.current === visit && generations.current.get(taskId) === generation;
    const schedule = () => {
      const view = runObserver.current.view;
      if (
        view !== "hidden" &&
        currentVisit() &&
        document.visibilityState !== "hidden" &&
        !pending &&
        !timer
      )
        timer = setTimeout(
          poll,
          view === "progress" ? (runObserver.current.waiting ? 20_000 : 10_000) : 60_000,
        );
    };
    async function poll() {
      if (inFlight) return inFlight;
      clearTimeout(timer);
      timer = undefined;
      if (
        !currentVisit() ||
        document.visibilityState === "hidden" ||
        runObserver.current.view === "hidden"
      )
        return;
      const control = new AbortController();
      pending = control;
      inFlight = (async () => {
        try {
          const data = await api(base(taskId) + "/manual", { signal: control.signal });
          if (!Array.isArray(data.items)) throw Error("invalid_response");
          if (!currentVisit() || control.signal.aborted) return;
          stopped = !data.items.some((item: J) => item.aggregate?.hasActiveExecutors);
          runObserver.current.waiting = isManualWaiting(data.items);
          setState((s) => ({ ...s, manual: { ...s.manual, [taskId]: data.items } }));
        } catch {
          if (currentVisit() && !control.signal.aborted) {
            stopped = true;
            setRunRead((previous) =>
              previous?.visit === visit ? { ...previous, status: "error" } : previous,
            );
          }
        } finally {
          pending = undefined;
          inFlight = undefined;
          schedule();
        }
      })();
      return inFlight;
    }
    const pause = () => {
      clearTimeout(timer);
      timer = undefined;
      pending?.abort();
    };
    const visibilityChanged = () => {
      if (document.visibilityState === "hidden") pause();
      else if (runObserver.current.view !== "hidden" && currentVisit() && !pending) void poll();
      else schedule();
    };
    // Switching between progress, results and editing may reuse an in-flight
    // history read. Cancel it only when the document, task or owner changes.
    const reschedule = () => {
      clearTimeout(timer);
      timer = undefined;
      schedule();
    };
    runObserver.current.reschedule = reschedule;
    runObserver.current.pollNow = poll;
    schedule();
    document.addEventListener("visibilitychange", visibilityChanged);
    return () => {
      stopped = true;
      delete runObserver.current.reschedule;
      delete runObserver.current.pollNow;
      pause();
      document.removeEventListener("visibilitychange", visibilityChanged);
    };
  }, [task, runState, running, visit, api, base]);
  const refreshManual = useCallback(
    async (taskId: string) => {
      const start = live.current;
      if (!start.scope || !taskId || start.selected?.taskId !== taskId) return;
      const startVisit = runVisit.current;
      setRefreshingManualTask({ visit: startVisit, task: taskId });
      try {
        if (
          runObserver.current.pollNow &&
          taskId === start.selected?.taskId &&
          runObserver.current.view !== "hidden" &&
          document.visibilityState !== "hidden"
        ) {
          await runObserver.current.pollNow();
          return;
        }
        if (manualRefreshController.current) return;
        const control = new AbortController();
        manualRefreshController.current = control;
        try {
          const data = await api(base(taskId) + "/manual", { signal: control.signal });
          if (!Array.isArray(data.items)) throw Error("invalid_response");
          if (live.current.scope !== start.scope || control.signal.aborted) return;
          if (liveRecord.current && live.current.selected?.taskId === taskId)
            runReceipts.current.set(liveRecord.current, Date.now());
          runObserver.current.waiting = isManualWaiting(data.items);
          setState((s) => ({ ...s, manual: { ...s.manual, [taskId]: data.items } }));
        } catch {
          if (live.current.scope === start.scope && !control.signal.aborted) {
            setRunRead((previous) =>
              previous?.visit === startVisit ? { ...previous, status: "error" } : previous,
            );
          }
        } finally {
          if (manualRefreshController.current === control) manualRefreshController.current = null;
        }
      } finally {
        setRefreshingManualTask((currentRefresh) =>
          currentRefresh?.visit === startVisit && currentRefresh.task === taskId
            ? null
            : currentRefresh,
        );
      }
    },
    [api, base],
  );
  const refreshingManual = Boolean(
    task && refreshingManualTask?.visit === visit && refreshingManualTask.task === task,
  );
  const currentAssignments: J[] =
    selected?.status === "active" &&
    record?.rules?.definition.taskVersion === selected.taskVersion &&
    record.rules.definition.executionEpoch === selected.executionEpoch
      ? record.assignments.filter(
          (row: J) => row.assignment.status === "active" && row.plan?.currentAssignment,
        )
      : [];
  const activeAssignedProviders = new Set(
    currentAssignments.map((row: J) => row.assignment.provider),
  );
  const supersededByProvider = new Map<string, J>();
  if (
    selected?.status === "active" &&
    record?.rules?.definition.taskVersion === selected.taskVersion &&
    record.rules.definition.executionEpoch === selected.executionEpoch
  ) {
    for (const row of record.assignments) {
      const provider = row?.assignment?.provider;
      if (
        row?.assignment?.status === "active" &&
        row.plan?.currentAssignment === false &&
        provider &&
        !activeAssignedProviders.has(provider)
      ) {
        const existing = supersededByProvider.get(provider);
        if (
          !existing ||
          Number(row.assignment.assignmentVersion ?? 0) >
            Number(existing.assignment.assignmentVersion ?? 0)
        ) {
          supersededByProvider.set(provider, row);
        }
      }
    }
  }
  const supersededAssignments: J[] = [...supersededByProvider.values()];
  let executors: ExecutorDisplay = { status: "loading", providers: [] };
  if (current?.detailFailure === selectedKey) executors = { status: "error", providers: [] };
  else if (record && selected && current?.detailLoading !== selectedKey) {
    if (record.rules) executors = ready(currentAssignments.map((row) => row.assignment.provider));
    else if (!needsLegacy) executors = ready();
    else if (legacy?.key === selectedKey && legacy.record === record) executors = legacy.value;
  }
  const manualByokRun = useCallback(
    async (args: {
      taskId: string;
      provider: string;
      executionRoute: "api_key" | "platform_trial";
      modelId?: string | null;
      taskPlaintext: Record<string, any>;
      inputs?: unknown[];
      locale?: string;
    }) => {
      const start = live.current;
      if (!start.scope || !start.workspace.canWriteState) throw Error("unlock_required");
      const vaultId = start.workspace.vault!.vaultId;
      const operationId = `byok_${crypto.randomUUID().replaceAll("-", "")}`;
      update({ error: "" }, start.scope);
      const receipt = await api(base(args.taskId) + "/byok-run", {
        method: "POST",
        json: {
          contractVersion: CONTRACT,
          provider: args.provider,
          taskPlaintext: args.taskPlaintext,
          executionRoute: args.executionRoute,
          ...(args.modelId ? { modelId: args.modelId } : {}),
          ...(args.locale ? { locale: args.locale } : {}),
          ...(args.inputs?.length ? { inputs: args.inputs } : {}),
        },
        operation: operationId,
      });
      if (live.current.scope === start.scope && typeof window !== "undefined") {
        window.dispatchEvent(
          new CustomEvent("folioview-task-results-created", {
            detail: {
              vaultId,
              taskId: args.taskId,
              receipt,
              row: {
                kind: "byok",
                triggerKind: "manual",
                provider: receipt.provider,
                executionRoute: receipt.executionRoute,
                modelId: receipt.modelId,
                metadata: {
                  resultId: receipt.resultId,
                  taskId: receipt.taskId,
                  runId: null,
                  connectionId: null,
                  provider: receipt.provider,
                  executionRoute: receipt.executionRoute,
                  modelId: receipt.modelId,
                  triggerKind: "manual",
                  receivedAt: receipt.receivedAt,
                  stateVersion: 0,
                  read: false,
                  starred: false,
                  archived: false,
                },
              },
            },
          }),
        );
      }
      return receipt;
    },
    [api, base, update],
  );
  const importLocalReport = useCallback(
    async (args: { task: TaskMetadata; title: string; markdown: string }) => {
      const start = live.current;
      if (!start.scope || !start.workspace.canWriteState) throw Error("unlock_required");
      const vaultId = start.workspace.vault!.vaultId;
      update({ busy: true, error: "" }, start.scope);
      try {
        const packet = await start.workspace.prepareLocalReportImport(args);
        if (live.current.scope !== start.scope) throw Error("cancelled");
        const receipt = await api(base(args.task.taskId) + "/local-report-import", {
          method: "POST",
          json: packet.body,
          operation: packet.operationId,
        });
        if (live.current.scope === start.scope && typeof window !== "undefined") {
          window.dispatchEvent(
            new CustomEvent("folioview-task-results-created", {
              detail: {
                vaultId,
                taskId: args.task.taskId,
                receipt,
                row: {
                  kind: "local_import",
                  triggerKind: "manual_local_import",
                  provider: "chatgpt",
                  metadata: {
                    resultId: receipt.resultId,
                    taskId: receipt.taskId,
                    runId: null,
                    connectionId: null,
                    provider: "chatgpt",
                    triggerKind: "manual_local_import",
                    receivedAt: receipt.receivedAt,
                    stateVersion: 0,
                    read: false,
                    starred: false,
                    archived: false,
                  },
                },
              },
            }),
          );
        }
        return receipt;
      } finally {
        update({ busy: false }, start.scope);
      }
    },
    [api, base, update],
  );
  const hydrateBatchDetail = useCallback(
    async (taskId: string, detail: { state: J; manual: { items: J[] }; readiness: J }) => {
      const start = live.current;
      if (!start.scope) throw Error("unlock_required");
      const checked = await start.workspace.verifyTaskCenterState(detail.state);
      if (live.current.scope !== start.scope) throw Error("cancelled");
      if (checked.taskId !== taskId) throw Error("version_conflict");
      const vaultId = start.workspace.vault?.vaultId;
      if (!isExecutorReadinessState(detail.readiness, taskId, vaultId))
        throw Error("invalid_response");
      const targetKey =
        live.current.selected?.taskId === taskId ? live.current.selectedKey : start.selectedKey;
      const nextGeneration = Symbol();
      generations.current.set(taskId, nextGeneration);
      reads.current.delete(taskId);
      failedControls.current = null;
      queuedHistory.current = null;
      recordHeads.current.set(taskId, { key: targetKey, at: Date.now() });
      runReceipts.current.set(checked, Date.now());
      markMutated(taskId);
      setState((s) => {
        if (s.scope !== null && s.scope !== start.scope) return s;
        return {
          ...s,
          scope: start.scope,
          records: { ...s.records, [taskId]: checked },
          manual: { ...s.manual, [taskId]: detail.manual.items },
          readiness: { ...s.readiness, [taskId]: detail.readiness },
          ...(live.current.selectedKey === targetKey
            ? { detailLoading: null, detailFailure: null, error: "" }
            : {}),
        };
      });
      return checked;
    },
    [markMutated],
  );
  const ackReadiness = useCallback(
    async (
      taskId: string,
      payload: {
        assignmentId: string;
        provider: string;
        confirmedTaskVersion: number;
        confirmedExecutionEpoch: number;
        confirmedRuleVersion: number;
        confirmedAssignmentVersion: number;
        confirmedRoute: string;
        confirmedConnectionId: string;
        confirmationKind: "external_schedule" | "conversational_pickup";
      },
    ) => {
      const start = live.current;
      if (!start.scope || !start.workspace.canWriteState) throw Error("unlock_required");
      const vaultId = start.workspace.vault!.vaultId;
      const body = await api(base(taskId) + "/readiness", {
        method: "POST",
        json: {
          contractVersion: CONTRACT,
          profile: EXECUTOR_READINESS_PROFILE,
          ...payload,
        },
      });
      if (!isExecutorReadinessState(body, taskId, vaultId)) throw Error("invalid_response");
      if (live.current.scope !== start.scope) throw Error("cancelled");
      markMutated(taskId);
      setState((s) =>
        s.scope === start.scope || s.scope === null
          ? { ...s, scope: start.scope, readiness: { ...s.readiness, [taskId]: body } }
          : s,
      );
      return body;
    },
    [api, base, markMutated],
  );
  const revokeReadiness = useCallback(
    async (taskId: string, assignmentId: string) => {
      const start = live.current;
      if (!start.scope || !start.workspace.canWriteState) throw Error("unlock_required");
      const vaultId = start.workspace.vault!.vaultId;
      const body = await api(base(taskId) + `/readiness/${assignmentId}`, {
        method: "DELETE",
      });
      if (!isExecutorReadinessState(body, taskId, vaultId)) throw Error("invalid_response");
      if (live.current.scope !== start.scope) throw Error("cancelled");
      markMutated(taskId);
      setState((s) =>
        s.scope === start.scope || s.scope === null
          ? { ...s, scope: start.scope, readiness: { ...s.readiness, [taskId]: body } }
          : s,
      );
      return body;
    },
    [api, base, markMutated],
  );
  const retryExecutors = () => {
    if (!active || !task) return;
    if (
      !record ||
      current?.detailFailure === selectedKey ||
      (legacy?.key === selectedKey && legacy.record === record && legacy.refreshRecord)
    )
      void load(task, true);
    else if (needsLegacy) setAttempt((previous) => previous + 1);
  };
  return {
    scope,
    enabled: current?.enabled ?? false,
    capabilityState: capabilityState === "retrying" ? "loading" : capabilityState,
    retryCapabilities: () => {
      if (scope && active && capabilityState === "error")
        update({ capabilityState: "retrying" }, scope);
    },
    loading: Boolean(current?.loading || (task && current?.detailLoading === selectedKey)),
    busy: current?.busy ?? false,
    error: current?.error ?? "",
    records: current?.records ?? {},
    selectedRecord: record,
    readiness: (task ? current?.readiness[task] : undefined) ?? null,
    currentAssignments,
    supersededAssignments,
    hydrateBatchDetail,
    ackReadiness,
    revokeReadiness,
    executors,
    retryExecutors,
    runState,
    setRunView,
    retryRunState: () => {
      if (task && recordFailed && failedControls.current === generations.current.get(task)) {
        recordHeads.current.delete(task);
        void load(task);
        return;
      }
      queuedHistory.current = null;
      if (record) runReceipts.current.delete(record);
      setRunAttempt((n) => n + 1);
    },
    manual: current?.manual ?? {},
    refreshManual,
    refreshingManual,
    pending:
      current?.pending && (!task || current.pending.taskId === task) ? current.pending : null,
    trash: current?.trash ?? [],
    trashCursor: current?.trashCursor ?? null,
    load,
    command,
    confirmedRules: (receipt: unknown) =>
      receipt && typeof receipt === "object"
        ? (confirmedRulesMap.current.get(receipt) ?? null)
        : null,
    recover,
    cancel,
    trashList,
    purgeTrashTask,
    manualByokRun,
    importLocalReport,
    api,
    base,
  };
}
export type TaskCenterModel = ReturnType<typeof useTaskCenter>;
