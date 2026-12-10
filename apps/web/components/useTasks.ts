"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@/components/AuthProvider";
import type { HoldingsWorkspace } from "@/components/useHoldingsWorkspace";
import type {
  EncryptedTask,
  PendingTask,
  ResourceBindingMetadata,
  TaskContent,
  TaskMetadata,
} from "@/lib/encrypted-types";
import type { readTaskDetail, TaskDetailRead } from "@/lib/task-detail-read";
import { TASK_OVERVIEW_TIMEOUT_MS } from "@/lib/task-overview-request";
import { TaskOverviewRead } from "@/lib/task-overview";
import { DisplayLru, hasFreshWorkspaceDisplay, untilSignal } from "@/lib/workspace-cache";
import { defaultTask, legacyTaskInputPolicy, reviewTask, type TaskPreview } from "@/lib/task-forms";
import {
  bindingsKey,
  encryptedTask,
  identifier,
  taskCatalogue,
  taskError,
  taskPage,
  taskPacketPage,
  sameTaskMetadata,
  TASK_PACKET_QUERY,
  TaskError,
  TASK_CONTRACT,
  type TaskResourceOption,
} from "@/lib/task-types";

export type SelectedTaskDetail = {
  metadata: TaskMetadata;
  scope: string;
  vaultVersion: number;
  createdAt: number;
  signal: AbortSignal;
  read: () => Promise<TaskDetailRead>;
  cancel: () => void;
  current: () => boolean;
};

type Confirmation = "rules" | "resource_scope" | "key_epoch" | "recipients";
type DraftSummary = { slot: string; revision: number; baseVersion: number; taskId: string };
type PendingSummary = {
  taskId: string;
  operationId: string;
  mode: "create" | "update" | "transition";
  keyEpoch: number;
  expectedVersion: number;
};
type Context = { signal: AbortSignal; assert: () => void };
const TASK_LIST_TIMEOUT_MS = 15_000;
type ReadRegion = "tasks" | "catalogue";
export type OrchestratedTaskRecord = {
  taskId: string;
  vaultId: string;
  taskVersion: number;
  executionEpoch: number;
  status: string;
  resourceBindings: ResourceBindingMetadata[];
  envelopeFingerprint: string;
  pendingConsentAssignments: Record<string, any>;
  carrier: Record<string, any>;
  ownerTaskExists: boolean;
  createdAt: string;
  updatedAt: string;
};
function orchestratedToMetadata(item: OrchestratedTaskRecord, keyEpoch: number): TaskMetadata {
  return {
    contractVersion: TASK_CONTRACT,
    vaultId: item.vaultId,
    taskId: item.taskId,
    taskVersion: item.taskVersion,
    executionEpoch: item.executionEpoch,
    status: item.status === "active" ? "active" : "archived",
    resourceBindings: item.resourceBindings,
    objectRevision: item.taskVersion,
    deliveryRevision: 1,
    envelopeFingerprint: item.envelopeFingerprint,
    keyEpoch,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
}
type Editor = {
  scope: string;
  slot: string;
  revision: number;
  baseVersion: number;
  taskId: string;
  packet: EncryptedTask | null;
  savedForm?: TaskContent;
  savedBindings?: ResourceBindingMetadata[];
};
function isEditorDirty(current: Editor, form: TaskContent, bindings: ResourceBindingMetadata[]) {
  const savedBindings = current.savedBindings ?? current.packet?.metadata.resourceBindings;
  if (!savedBindings || !current.savedForm) return true;
  return (
    JSON.stringify(form) !== JSON.stringify(current.savedForm) ||
    bindingsKey(bindings) !== bindingsKey(savedBindings)
  );
}
type State = {
  owner: string | null;
  privateScope: string | null;
  loading: boolean;
  catalogueLoading: boolean;
  listError: string;
  catalogueError: string;
  busy: boolean;
  error: string;
  notice: string;
  items: TaskMetadata[];
  orchestratedById: Record<string, OrchestratedTaskRecord>;
  catalogue: TaskResourceOption[];
  opening: TaskMetadata | null;
  selected: TaskMetadata | null;
  form: TaskContent | null;
  bindings: ResourceBindingMetadata[];
  dirty: boolean;
  preview: TaskPreview | null;
  confirmation: Confirmation | null;
  confirmationReasons: Confirmation[];
  pending: PendingTask | null;
  pendingOperations: PendingSummary[];
  drafts: DraftSummary[];
  history: TaskMetadata[];
  historical: boolean;
  conflictCurrent: TaskMetadata | null;
};
const initial: State = {
  owner: null,
  privateScope: null,
  loading: false,
  catalogueLoading: false,
  listError: "",
  catalogueError: "",
  busy: false,
  error: "",
  notice: "",
  items: [],
  orchestratedById: {},
  catalogue: [],
  opening: null,
  selected: null,
  form: null,
  bindings: [],
  dirty: false,
  preview: null,
  confirmation: null,
  confirmationReasons: [],
  pending: null,
  pendingOperations: [],
  drafts: [],
  history: [],
  historical: false,
  conflictCurrent: null,
};
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const newId = () => `task_${globalThis.crypto.randomUUID().replaceAll("-", "")}`;

export function useTasks(
  workspace: HoldingsWorkspace,
  {
    active,
    catalogueOnDemand = false,
    catalogueRequested = false,
    overview: overviewEnabled = false,
    orchestratedTasks = false,
    preferredTaskId,
    readDetail,
  }: {
    active: boolean;
    catalogueOnDemand?: boolean;
    catalogueRequested?: boolean;
    overview?: boolean;
    orchestratedTasks?: boolean;
    preferredTaskId?: string;
    readDetail?: typeof readTaskDetail;
  },
) {
  const auth = useAuth();
  const owner = auth.status === "authenticated" && auth.profile ? auth.sessionKey : null;
  const configured = auth.agentHubConfigured && workspace.vaultConfigured;
  const unlocked = Boolean(
    owner &&
    configured &&
    workspace.owner === owner &&
    workspace.phase === "unlocked" &&
    !workspace.needsDeviceApproval,
  );
  const scope = unlocked
    ? `${owner}:${workspace.vault?.vaultId ?? "unavailable"}:${workspace.vaultGeneration}`
    : null;
  const [visible, setVisible] = useState(
    () => typeof document === "undefined" || document.visibilityState !== "hidden",
  );
  const [state, setState] = useState<State>(initial);
  const stateRef = useRef(state);
  stateRef.current = state;
  const catalogueNeeded =
    !catalogueOnDemand ||
    catalogueRequested ||
    Boolean(
      state.owner === owner &&
      state.privateScope === scope &&
      (state.dirty || (state.form && !state.selected)),
    );
  const live = useRef({ owner, configured, scope, visible, active, workspace, catalogueNeeded });
  live.current = { owner, configured, scope, visible, active, workspace, catalogueNeeded };
  const hiddenTaskIds = useRef(new Set<string>());
  const names = useRef(workspace.displayCache?.taskNames ?? new DisplayLru<string>(32, 128 * 1024));
  const nameKey = (item: TaskMetadata) =>
    JSON.stringify([
      scope,
      item.vaultId,
      item.taskId,
      item.taskVersion,
      item.deliveryRevision,
      item.envelopeFingerprint,
      item.keyEpoch,
    ]);
  // Only explicitly opened current details enter this bounded, page-memory display cache.
  const details = useRef(
    new DisplayLru<{ at: number; packet: EncryptedTask; form: TaskContent }>(8, 4 * 1024 * 1024),
  );
  const inlinePackets = useRef(new Map<string, any>());
  const orchestratedRef = useRef<{
    scope: string | null;
    byId: Map<string, OrchestratedTaskRecord>;
  }>({
    scope: null,
    byId: new Map(),
  });
  const selectedDetail = useRef<SelectedTaskDetail | null>(null);
  const linkedFallback = useRef<AbortController | null>(null);
  const clearSelectedDetail = useCallback(() => {
    linkedFallback.current?.abort();
    linkedFallback.current = null;
    selectedDetail.current?.cancel();
    selectedDetail.current = null;
  }, []);
  const invalidateSelectedDetail = useCallback(
    (taskId?: string) => {
      if (!taskId || selectedDetail.current?.metadata.taskId === taskId) clearSelectedDetail();
    },
    [clearSelectedDetail],
  );
  const overview = useRef<TaskOverviewRead | null>(null);
  overview.current ??= new TaskOverviewRead(() => setState((s) => ({ ...s })));
  overview.current.configure({
    scope: overviewEnabled && scope ? `${scope}:${workspace.vault?.version}` : null,
    vault: workspace.vault?.vaultId ?? null,
    active,
    visible,
    preferredTaskId,
    known: () => {
      const seen = new Set<string>();
      const current = stateRef.current.items.flatMap((item) => {
        if (!names.current.get(nameKey(item)) || seen.has(item.taskId)) return [];
        seen.add(item.taskId);
        return [
          {
            taskId: item.taskId,
            taskVersion: item.taskVersion,
            envelopeFingerprint: item.envelopeFingerprint,
          },
        ];
      });
      return [
        ...current,
        ...[...names.current.keys()].reverse().flatMap((key) => {
          const [cachedScope, vaultId, taskId, taskVersion, , envelopeFingerprint] =
            JSON.parse(key);
          if (cachedScope !== scope || vaultId !== workspace.vault?.vaultId || seen.has(taskId))
            return [];
          seen.add(taskId);
          return [{ taskId, taskVersion, envelopeFingerprint }];
        }),
      ].slice(0, 32);
    },
    send: (path, options) => auth.requestPrivate("agent-hub", path, owner!, options),
  });
  useEffect(() => () => overview.current?.invalidate(), []);
  const nameFailures = useRef(new Map<string, string>()),
    namePending = useRef(new Set<string>());
  const nameLoader = useRef<{
    scope: string | null;
    queue: TaskMetadata[];
    running: number;
    active: boolean;
  }>({
    scope: null,
    queue: [],
    running: 0,
    active: false,
  });
  const [nameRetry, setNameRetry] = useState(0);
  const freshReads = useRef<Partial<Record<ReadRegion, { scope: string; at: number }>>>({});
  const tabReturn = useRef(false);
  const freshRead = (at: number) =>
    tabReturn.current ? hasFreshWorkspaceDisplay(at, Date.now()) : Date.now() - at < 30_000;
  const jobs = useRef(new Set<AbortController>()),
    generation = useRef(0),
    selection = useRef(0),
    readSerial = useRef({ tasks: 0, catalogue: 0 }),
    readJobs = useRef<Partial<Record<ReadRegion, AbortController>>>({});
  const navigationDrafts = useRef(new Set<AbortController>());
  const editor = useRef<Editor | null>(null),
    writeJob = useRef<object | null>(null);
  const reviewed = useRef<{
    fingerprint: string;
    action: "save" | "pause" | "resume" | "archive";
  } | null>(null);
  const draftQueue = useRef<{
    saving: boolean;
    queued: boolean;
    waiters: (() => void)[];
    failure: unknown;
  }>({ saving: false, queued: false, waiters: [], failure: null });

  const operation = useCallback(
    async <T>(
      privateRead: boolean,
      action: (context: Context) => Promise<T>,
      {
        region,
        retainNavigation = false,
        timeoutMs = 60_000,
        controller = new AbortController(),
      }: {
        region?: ReadRegion;
        retainNavigation?: boolean;
        timeoutMs?: number;
        controller?: AbortController;
      } = {},
    ): Promise<T> => {
      const start = live.current,
        epoch = generation.current;
      if (region) {
        readJobs.current[region]?.abort();
        readJobs.current[region] = controller;
      }
      jobs.current.add(controller);
      if (retainNavigation) navigationDrafts.current.add(controller);
      let timedOut = false;
      const timeout = window.setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);
      const assert = () => {
        const now = live.current;
        if (
          controller.signal.aborted ||
          !start.owner ||
          now.owner !== start.owner ||
          !now.configured ||
          (!now.active && !retainNavigation) ||
          !now.visible ||
          (privateRead &&
            (!start.scope || now.scope !== start.scope || generation.current !== epoch))
        )
          throw new TaskError(timedOut ? "request_timeout" : "cancelled");
      };
      let cancel: (() => void) | undefined;
      const cancellation = new Promise<never>((_resolve, reject) => {
        cancel = () => reject(new TaskError(timedOut ? "request_timeout" : "cancelled"));
        controller.signal.addEventListener("abort", cancel, { once: true });
      });
      try {
        assert();
        return await Promise.race([action({ signal: controller.signal, assert }), cancellation]);
      } finally {
        if (cancel) controller.signal.removeEventListener("abort", cancel);
        controller.abort();
        window.clearTimeout(timeout);
        jobs.current.delete(controller);
        navigationDrafts.current.delete(controller);
        if (region && readJobs.current[region] === controller) delete readJobs.current[region];
      }
    },
    [],
  );
  const api = useCallback(
    async (
      path: string,
      context: Context,
      options: {
        method?: "GET" | "POST" | "PUT";
        json?: unknown;
        headers?: Record<string, string>;
        retryAdmission?: boolean;
      } = {},
    ) => {
      context.assert();
      if (options.method && options.method !== "GET" && path !== TASK_PACKET_QUERY) {
        details.current.clear();
        overview.current!.invalidate();
        inlinePackets.current.clear();
      }
      const { retryAdmission, ...request } = options;
      const send = async () => {
        try {
          const response = await auth.requestPrivate("agent-hub", path, owner!, {
            ...request,
            coalesceDisplay: retryAdmission === true,
            signal: context.signal,
            headers: { "X-FolioView-Contract": TASK_CONTRACT, ...request.headers },
          });
          try {
            context.assert();
          } catch (error) {
            void response.body?.cancel().catch(() => {});
            throw error;
          }
          return response;
        } catch (error) {
          context.assert();
          throw new TaskError(
            error !== null &&
              typeof error === "object" &&
              "name" in error &&
              error.name === "SessionChangedError"
              ? "session_expired"
              : "network_unavailable",
          );
        }
      };
      let response = await send();
      context.assert();
      // Only retry a safe GET rejected before forwarding, once and inside the same deadline.
      const retrySeconds = response.headers.get("Retry-After");
      if (
        retryAdmission &&
        (!request.method || request.method === "GET") &&
        response.status === 503 &&
        response.headers.get("X-FolioView-Admission-Retry") === "safe" &&
        retrySeconds === "1"
      ) {
        void response.body?.cancel().catch(() => {});
        await new Promise<void>((resolve, reject) => {
          const cancel = () => {
            window.clearTimeout(timer);
            context.signal.removeEventListener("abort", cancel);
            reject(new TaskError("cancelled"));
          };
          const timer = window.setTimeout(() => {
            context.signal.removeEventListener("abort", cancel);
            resolve();
          }, 1000);
          context.signal.addEventListener("abort", cancel, { once: true });
          if (context.signal.aborted) cancel();
        });
        context.assert();
        response = await send();
      }
      context.assert();
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        throw new TaskError(
          response.status === 409
            ? "version_conflict"
            : response.status === 401
              ? "session_expired"
              : response.status === 403
                ? "insufficient_scope"
                : response.status === 404
                  ? "not_found"
                  : response.headers.get("X-FolioView-Read-Failure") === "deadline" ||
                      response.status === 504
                    ? "request_timeout"
                    : response.status === 503 &&
                        response.headers.get("X-FolioView-Admission-Retry") === "safe"
                      ? "service_busy"
                      : response.status >= 500
                        ? "source_unavailable"
                        : "request_failed",
        );
      }
      if (
        !response.body ||
        response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !==
          "application/json"
      )
        throw new TaskError("invalid_response");
      const reader = response.body.getReader(),
        parts: Uint8Array[] = [];
      let length = 0;
      const cancel = () => {
        void reader.cancel().catch(() => {});
      };
      context.signal.addEventListener("abort", cancel, { once: true });
      try {
        for (;;) {
          const part = await untilSignal(
            reader.read(),
            context.signal,
            () => new TaskError("cancelled"),
          );
          context.assert();
          if (part.done) break;
          length += part.value.length;
          if (length > 1048576) throw new TaskError("invalid_response");
          parts.push(part.value);
        }
        const bytes = new Uint8Array(length);
        let offset = 0;
        for (const part of parts) {
          bytes.set(part, offset);
          offset += part.length;
        }
        context.assert();
        return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
      } catch (error) {
        if (error instanceof TaskError) throw error;
        throw new TaskError("invalid_response");
      } finally {
        context.signal.removeEventListener("abort", cancel);
        void reader.cancel().catch(() => {});
        try {
          reader.releaseLock();
        } catch {
          /* Cancelled reader may still be pending. */
        }
      }
    },
    [auth.requestPrivate, owner],
  );
  const updatePrivate = useCallback((apply: (previous: State) => State) => {
    const now = live.current;
    if (now.owner && now.scope && now.visible && now.active)
      setState((previous) =>
        previous.owner === now.owner && previous.privateScope === now.scope
          ? apply(previous)
          : previous,
      );
  }, []);
  const fail = useCallback(
    (error: unknown) => {
      if (taskError(error) !== "cancelled")
        updatePrivate((previous) => ({ ...previous, error: taskError(error) }));
    },
    [updatePrivate],
  );

  const summaries = useCallback(
    async (context: Context) => {
      const [drafts, pendingOperations] = await Promise.all([
        live.current.workspace.listTaskDrafts(),
        live.current.workspace.listTaskOutbox(),
      ]);
      context.assert();
      updatePrivate((previous) => ({
        ...previous,
        drafts: drafts.filter((d) => !hiddenTaskIds.current.has(d.taskId)),
        pendingOperations: pendingOperations.filter((d) => !hiddenTaskIds.current.has(d.taskId)),
      }));
    },
    [updatePrivate],
  );
  const fetchOrchestratedTasks = useCallback(
    async (context: Context): Promise<Map<string, OrchestratedTaskRecord>> => {
      const vaultId = live.current.workspace.vault?.vaultId;
      if (
        !orchestratedTasks ||
        typeof live.current.workspace.openOrchestratedTask !== "function" ||
        !vaultId ||
        !scope
      )
        return new Map();
      try {
        const response = (await api(`/api/v3/task-center/${vaultId}/orchestrated-tasks`, context, {
          retryAdmission: true,
        })) as { items?: OrchestratedTaskRecord[] };
        context.assert();
        const map = new Map<string, OrchestratedTaskRecord>();
        if (Array.isArray(response?.items)) {
          for (const item of response.items) {
            if (item && typeof item.taskId === "string") map.set(item.taskId, item);
          }
        }
        if (live.current.scope === scope) {
          orchestratedRef.current = { scope, byId: map };
          const byIdObj = Object.fromEntries(map.entries());
          setState((previous) =>
            previous.owner === owner ? { ...previous, orchestratedById: byIdObj } : previous,
          );
        }
        return map;
      } catch (error) {
        if (taskError(error) === "cancelled") throw error;
        return orchestratedRef.current.scope === scope ? orchestratedRef.current.byId : new Map();
      }
    },
    [api, orchestratedTasks, owner, scope],
  );
  const loadRead = useCallback(
    async (region: ReadRegion, force = false) => {
      if (
        !owner ||
        !scope ||
        live.current.scope !== scope ||
        !live.current.active ||
        !live.current.visible
      )
        return;
      const readScope = `${owner}:${scope}`;
      const fresh = freshReads.current[region];
      if (!force && fresh?.scope === readScope && freshRead(fresh.at)) return;
      // A new metadata read owns name backfill until its validated receipt commits.
      if (region === "tasks") delete freshReads.current.tasks;
      const withOverview = region === "tasks" && !force && overviewEnabled;
      const serial = ++readSerial.current[region];
      const loading = region === "tasks" ? "loading" : "catalogueLoading";
      const failure = region === "tasks" ? "listError" : "catalogueError";
      setState((previous) => {
        const keepWarmTasks =
          !force &&
          region === "tasks" &&
          previous.owner === owner &&
          previous.privateScope === scope &&
          previous.items.length > 0;
        return {
          ...(previous.owner === owner ? previous : initial),
          owner,
          [loading]: !keepWarmTasks,
          [failure]: "",
          notice: "",
        };
      });
      try {
        await operation(
          true,
          async (context) => {
            if (region === "tasks" && force) {
              details.current.clear();
              overview.current!.invalidate(false);
              inlinePackets.current.clear();
            }
            const [snapshot, orchestrated] = await Promise.all([
              withOverview
                ? overview.current!.acquireWithFallback(context.signal)
                : Promise.resolve(null),
              region === "tasks" && orchestratedTasks
                ? fetchOrchestratedTasks(context)
                : Promise.resolve(null),
            ]);
            const body =
              snapshot?.data.tasks ??
              (await api(
                region === "tasks" ? "/api/v2/tasks?limit=32" : "/api/v2/resources/catalogue",
                context,
                { retryAdmission: true },
              ));
            const data =
              region === "tasks"
                ? {
                    items: (() => {
                      const ownerItems = taskPage(body);
                      if (!orchestrated?.size) return ownerItems;
                      const ownerIds = new Set(ownerItems.map((item) => item.taskId));
                      const extra: TaskMetadata[] = [];
                      for (const row of orchestrated.values()) {
                        if (!row.ownerTaskExists && !ownerIds.has(row.taskId))
                          extra.push(orchestratedToMetadata(row, 1));
                      }
                      return extra.length ? [...ownerItems, ...extra] : ownerItems;
                    })(),
                    orchestratedById: Object.fromEntries((orchestrated ?? new Map()).entries()),
                  }
                : { catalogue: taskCatalogue(body) };
            context.assert();
            if (serial !== readSerial.current[region]) return;
            if (snapshot) {
              inlinePackets.current.clear();
              for (const row of snapshot.data.packets?.items ?? [])
                inlinePackets.current.set(row.taskId, row);
            }
            freshReads.current[region] = { scope: readScope, at: snapshot?.at ?? Date.now() };
            if (data.items) {
              const selected = stateRef.current.selected;
              const next = selected && data.items.find((item) => item.taskId === selected.taskId);
              if (
                selected &&
                next &&
                (selected.taskVersion !== next.taskVersion ||
                  selected.envelopeFingerprint !== next.envelopeFingerprint)
              )
                updatePrivate((previous) => ({
                  ...previous,
                  historical: true,
                  conflictCurrent: next,
                }));
            }
            setState((previous) =>
              previous.owner === owner ? { ...previous, ...data } : previous,
            );
          },
          {
            region,
            // A real overview 503 can still be followed by the original list read.
            timeoutMs:
              region === "tasks"
                ? TASK_LIST_TIMEOUT_MS + (withOverview ? TASK_OVERVIEW_TIMEOUT_MS : 0)
                : 11_500,
          },
        );
      } catch (error) {
        if (
          live.current.owner === owner &&
          serial === readSerial.current[region] &&
          taskError(error) !== "cancelled"
        )
          setState((previous) => ({ ...previous, [failure]: taskError(error) }));
      } finally {
        if (live.current.owner === owner && serial === readSerial.current[region])
          setState((previous) => ({ ...previous, [loading]: false }));
      }
    },
    [
      api,
      fetchOrchestratedTasks,
      operation,
      orchestratedTasks,
      owner,
      scope,
      updatePrivate,
      overviewEnabled,
    ],
  );
  const reloadTasks = useCallback(() => loadRead("tasks", true), [loadRead]);
  const reloadOrchestratedTasks = useCallback(async () => {
    if (!scope || live.current.scope !== scope || !live.current.active || !live.current.visible)
      return;
    await operation(true, async (context) => {
      await fetchOrchestratedTasks(context);
    });
  }, [fetchOrchestratedTasks, operation, scope]);
  const reloadCatalogue = useCallback(() => loadRead("catalogue", true), [loadRead]);
  const reload = useCallback(
    async (force = true) => {
      if (!scope || live.current.scope !== scope || !live.current.active || !live.current.visible)
        return;
      setState((previous) => ({ ...previous, error: "", notice: "" }));
      await Promise.all([
        loadRead("tasks", force),
        ...(live.current.catalogueNeeded ? [loadRead("catalogue", force)] : []),
      ]);
    },
    [scope, loadRead],
  );

  const persistDraft = useCallback(async () => {
    const queue = draftQueue.current;
    queue.queued = true;
    if (queue.saving) {
      await new Promise<void>((resolve) => queue.waiters.push(resolve));
      if (queue.failure) throw queue.failure;
      return;
    }
    queue.saving = true;
    queue.failure = null;
    try {
      while (queue.queued && queue === draftQueue.current) {
        queue.queued = false;
        const current = editor.current,
          snapshot = stateRef.current;
        if (
          !current ||
          current.scope !== live.current.scope ||
          !snapshot.form ||
          snapshot.privateScope !== current.scope ||
          !snapshot.dirty
        )
          break;
        await operation(
          true,
          async (context) => {
            const saved = await live.current.workspace.saveTaskDraft({
              slot: current.slot,
              expectedRevision: current.revision,
              baseVersion: current.baseVersion,
              taskId: current.taskId,
              draft: clone({ content: snapshot.form!, resourceBindings: snapshot.bindings }),
            });
            context.assert();
            if (editor.current !== current) return;
            current.revision = saved.revision;
            updatePrivate((previous) => ({
              ...previous,
              drafts: [...previous.drafts.filter((row) => row.slot !== saved.slot), saved],
              notice: "draft_saved",
            }));
          },
          { retainNavigation: true },
        );
      }
    } catch (error) {
      queue.queued = false;
      queue.failure = error;
      fail(error);
    } finally {
      queue.saving = false;
      for (const resolve of queue.waiters.splice(0)) resolve();
    }
    if (queue.failure) throw queue.failure;
  }, [fail, operation, updatePrivate]);

  const editable = useCallback(() => {
    if (
      !owner ||
      live.current.owner !== owner ||
      !scope ||
      live.current.scope !== scope ||
      !live.current.visible ||
      !live.current.active ||
      stateRef.current.historical ||
      writeJob.current ||
      stateRef.current.pending
    )
      return false;
    return true;
  }, [owner, scope]);
  const startNew = useCallback(
    (seed?: ResourceBindingMetadata, initialContent?: TaskContent) => {
      if (!editable()) return;
      if (
        (stateRef.current.form && (stateRef.current.dirty || !stateRef.current.selected)) ||
        stateRef.current.drafts.some((row) => row.slot === "new")
      ) {
        updatePrivate((previous) => ({ ...previous, error: "unsaved_draft" }));
        return;
      }
      if (stateRef.current.items.length >= 32) {
        updatePrivate((previous) => ({ ...previous, error: "task_limit" }));
        return;
      }
      if (
        seed &&
        (stateRef.current.catalogueLoading ||
          stateRef.current.catalogueError ||
          !stateRef.current.catalogue.some(
            (row) =>
              row.selectable && row.binding && bindingsKey([row.binding]) === bindingsKey([seed]),
          ))
      ) {
        updatePrivate((previous) => ({ ...previous, error: "source_unavailable" }));
        return;
      }
      ++selection.current;
      clearSelectedDetail();
      editor.current = {
        scope: scope!,
        slot: "new",
        revision: 0,
        baseVersion: 0,
        taskId: newId(),
        packet: null,
      };
      reviewed.current = null;
      const form = clone(initialContent ?? defaultTask());
      setState((previous) => ({
        ...previous,
        privateScope: scope,
        opening: null,
        selected: null,
        form,
        bindings: seed ? [clone(seed)] : [],
        dirty: true,
        preview: null,
        confirmation: null,
        confirmationReasons: [],
        history: [],
        historical: false,
        conflictCurrent: null,
        error: "",
        notice: "",
      }));
      // The effect below seals every changed form, including incomplete drafts.
    },
    [editable, scope, updatePrivate],
  );
  const setForm = useCallback(
    (form: TaskContent) => {
      if (!editable() || !editor.current || !stateRef.current.form) return;
      if (
        !stateRef.current.dirty &&
        stateRef.current.drafts.some((row) => row.slot === editor.current!.slot)
      ) {
        fail(new TaskError("unsaved_draft"));
        return;
      }
      const nextForm = clone(form);
      reviewed.current = null;
      updatePrivate((previous) => ({
        ...previous,
        form: nextForm,
        dirty: isEditorDirty(editor.current!, nextForm, previous.bindings),
        preview: null,
        confirmation: null,
        confirmationReasons: [],
        error: "",
        notice: "",
      }));
    },
    [editable, fail, updatePrivate],
  );
  const setBindings = useCallback(
    (bindings: ResourceBindingMetadata[]) => {
      if (!editable() || !editor.current || !stateRef.current.form || bindings.length > 10) return;
      if (stateRef.current.catalogueLoading || stateRef.current.catalogueError) {
        fail(new TaskError("source_unavailable"));
        return;
      }
      if (
        !stateRef.current.dirty &&
        stateRef.current.drafts.some((row) => row.slot === editor.current!.slot)
      ) {
        fail(new TaskError("unsaved_draft"));
        return;
      }
      const nextBindings = clone(bindings);
      reviewed.current = null;
      updatePrivate((previous) => ({
        ...previous,
        bindings: nextBindings,
        dirty: previous.form ? isEditorDirty(editor.current!, previous.form, nextBindings) : true,
        preview: null,
        confirmation: null,
        confirmationReasons: [],
        error: "",
        notice: "",
      }));
    },
    [editable, fail, updatePrivate],
  );
  const review = useCallback(() => {
    if (!editable() || !stateRef.current.form) return;
    updatePrivate((previous) => ({
      ...previous,
      preview: reviewTask(previous.form!, previous.bindings),
      confirmation: null,
      error: "",
    }));
  }, [editable, updatePrivate]);

  const openTask = useCallback(
    async (taskId: string, version?: number, fromLink = false) => {
      if (
        !owner ||
        live.current.owner !== owner ||
        !scope ||
        live.current.scope !== scope ||
        writeJob.current ||
        !live.current.visible ||
        !live.current.active ||
        !identifier(taskId) ||
        (version !== undefined && (!Number.isSafeInteger(version) || version < 1 || version > 50))
      )
        return;
      if (stateRef.current.dirty || stateRef.current.pending) {
        fail(new TaskError("unsaved_draft"));
        return;
      }
      const serial = ++selection.current;
      const listItem =
        !fromLink || freshReads.current.tasks?.scope === `${owner}:${scope}`
          ? stateRef.current.items.find((item) => item.taskId === taskId)
          : undefined;
      const vaultVersion = live.current.workspace.vault?.version;
      const rootKeyId = live.current.workspace.vault?.rootKeyId;
      const key = JSON.stringify([scope, rootKeyId, vaultVersion, taskId]);
      const previousRead = version === undefined && listItem ? details.current.get(key) : undefined;
      const age = previousRead ? Date.now() - previousRead.at : Infinity;
      const matchingRead =
        previousRead &&
        age >= 0 &&
        listItem &&
        sameTaskMetadata(previousRead.packet.metadata, listItem)
          ? previousRead
          : undefined;
      const cached = age < 30_000 ? matchingRead : undefined;
      clearSelectedDetail();
      const linkedOverview =
        fromLink && version === undefined && overview.current!.prefersTask(taskId);
      const listedHead = version === undefined && !linkedOverview ? listItem : undefined;
      const packetHead =
        listedHead ??
        (fromLink && version === undefined
          ? overview.current!.receipt?.data.tasks.items.find(
              (item: TaskMetadata) => item.taskId === taskId,
            )
          : undefined);
      const knownPacket = !cached && packetHead && overview.current!.currentTaskPacket(packetHead);
      const localPacket = knownPacket ? knownPacket.packet : matchingRead?.packet;
      let detail: SelectedTaskDetail | null = null;
      let verifiedReceiptAt: number | undefined;
      const listedOrchestrated =
        listedHead && orchestratedRef.current.scope === scope
          ? orchestratedRef.current.byId.get(listedHead.taskId)
          : undefined;
      if (
        readDetail &&
        listedHead &&
        vaultVersion !== undefined &&
        !(listedOrchestrated && !listedOrchestrated.ownerTaskExists)
      ) {
        const controller = new AbortController();
        const includePacket = !cached && !localPacket;
        let pending: Promise<TaskDetailRead> | undefined;
        let cancelled = false;
        const current = () =>
          !cancelled &&
          serial === selection.current &&
          scope === live.current.scope &&
          live.current.active &&
          live.current.visible &&
          live.current.workspace.vault?.rootKeyId === rootKeyId &&
          live.current.workspace.vault?.version === vaultVersion;
        detail = {
          metadata: listedHead,
          scope,
          vaultVersion,
          createdAt: Date.now(),
          signal: controller.signal,
          current,
          cancel: () => {
            cancelled = true;
            controller.abort();
            pending = undefined;
          },
          read: () => {
            if (!current()) return Promise.reject(new TaskError("cancelled"));
            if (!pending) {
              let timedOut = false;
              const timer = window.setTimeout(() => {
                timedOut = true;
                controller.abort();
              }, 14000);
              // User vaults have their own signed authority endpoint. Start that independent
              // display verification alongside the Hub read instead of after it.
              const authorityStartedAt = Date.now();
              const userVault =
                !cached && auth.ownerCapabilities?.userVault
                  ? live.current.workspace.refreshVault(controller.signal)
                  : undefined;
              const result = readDetail(
                (path, options) => auth.requestPrivate("agent-hub", path, owner, options),
                listedHead.vaultId,
                taskId,
                includePacket,
                true,
                controller.signal,
                !cached,
              );
              pending = Promise.all([result, userVault])
                .then(async ([value, userAuthority]) => {
                  const receivedAt = Date.now();
                  if (!current()) throw new TaskError("cancelled");
                  if (
                    value.state.taskId !== taskId ||
                    value.state.taskVersion !== listedHead.taskVersion ||
                    value.state.executionEpoch !== listedHead.executionEpoch
                  )
                    throw new TaskError("version_conflict");
                  if (!cached) {
                    if (!value.taskMetadata || !value.vaultResponse)
                      throw new TaskError("invalid_response");
                    if (!sameTaskMetadata(value.taskMetadata, listedHead))
                      throw new TaskError("version_conflict");
                    const bundledVault = value.vaultResponse;
                    const verified =
                      userAuthority ??
                      (await live.current.workspace.refreshVault(
                        controller.signal,
                        false,
                        bundledVault.status === "ready"
                          ? async () => Response.json(bundledVault.data)
                          : undefined,
                      ));
                    if (!current()) throw new TaskError("cancelled");
                    if (
                      verified.vaultId !== listedHead.vaultId ||
                      verified.version !== vaultVersion ||
                      verified.rootKeyId !== rootKeyId
                    )
                      throw new TaskError("version_conflict");
                    if (userAuthority || bundledVault.status === "ready")
                      verifiedReceiptAt = userAuthority ? authorityStartedAt : receivedAt;
                  }
                  return value;
                })
                .catch((error) => {
                  if (timedOut && current()) throw new TaskError("request_timeout");
                  throw error;
                })
                .finally(() => window.clearTimeout(timer));
            }
            return pending;
          },
        };
        selectedDetail.current = detail;
      }
      updatePrivate((previous) => ({
        ...previous,
        busy: true,
        error: "",
        opening: version === undefined ? (listItem ?? null) : null,
        ...(cached && previous.selected?.taskId === taskId ? {} : { form: null, selected: null }),
        preview: null,
        confirmation: null,
      }));
      try {
        await operation(true, async (context) => {
          if (version === undefined && orchestratedTasks) {
            let orch =
              orchestratedRef.current.scope === scope
                ? orchestratedRef.current.byId.get(taskId)
                : undefined;
            if (!orch && !detail && orchestratedRef.current.scope !== scope) {
              const map = await fetchOrchestratedTasks(context);
              context.assert();
              if (serial !== selection.current) return;
              orch = map.get(taskId);
            }
            if (orch && !orch.ownerTaskExists) {
              const meta = orchestratedToMetadata(orch, 1);
              const decrypted = await live.current.workspace.openOrchestratedTask(orch);
              context.assert();
              if (serial !== selection.current) return;
              names.current.set(nameKey(meta), decrypted.name);
              const existingDrafts = await live.current.workspace.listTaskDrafts();
              context.assert();
              if (serial !== selection.current) return;
              const draft = existingDrafts.find((row) => row.slot === taskId);
              editor.current = {
                scope: live.current.scope!,
                slot: taskId,
                taskId,
                revision: draft?.revision ?? 0,
                baseVersion: meta.taskVersion,
                packet: null,
                savedForm: clone(decrypted),
                savedBindings: clone(meta.resourceBindings),
              };
              reviewed.current = null;
              updatePrivate((previous) => ({
                ...previous,
                opening: null,
                selected: meta,
                form: decrypted,
                bindings: meta.resourceBindings,
                dirty: false,
                historical: false,
                conflictCurrent: null,
                history: [meta],
                drafts: existingDrafts,
                confirmation: null,
                confirmationReasons: [],
                notice: "",
              }));
              return;
            }
          }
          let head: EncryptedTask, packet: EncryptedTask, form: TaskContent;
          let inlineAt: number | undefined;
          if (cached) {
            ({ packet, form } = structuredClone(cached));
            head = packet;
          } else {
            const readHead = async (readContext = context) =>
              encryptedTask(
                await api(`/api/v2/tasks/${taskId}`, readContext, { retryAdmission: true }),
              );
            if (detail) {
              const combined = await detail.read();
              context.assert();
              if (!detail.current()) throw new TaskError("cancelled");
              const section = combined.packet;
              // Reopen local ciphertext only after this selection verifies its full head and vault.
              if (localPacket && verifiedReceiptAt !== undefined) {
                head = localPacket;
              } else if (localPacket) {
                const included = overview.current!.currentTaskPacket(detail.metadata);
                inlineAt = included?.at;
                head = included?.packet ?? (await readHead());
              } else if (section?.status === "ready") {
                head = section.data;
              } else if (section?.status === "unavailable") {
                head = await readHead();
              } else {
                throw new TaskError("invalid_response");
              }
              if (!sameTaskMetadata(head.metadata, detail.metadata))
                throw new TaskError("version_conflict");
            } else {
              const readPacket = async () => {
                if (knownPacket) return knownPacket;
                if (!linkedOverview) return { packet: await readHead(), at: undefined };
                return overview.current!.linkedTaskPacket(taskId, context.signal, async () => {
                  context.assert();
                  if (serial !== selection.current) throw new TaskError("cancelled");
                  // Let a late fallback finish if the list wins, but revoke it on a real
                  // navigation, owner, vault, or visibility change.
                  const controller = new AbortController();
                  linkedFallback.current = controller;
                  try {
                    return await operation(true, readHead, { controller, timeoutMs: 14_000 });
                  } finally {
                    if (linkedFallback.current === controller) linkedFallback.current = null;
                  }
                });
              };
              const [verifiedVault, carrier] = await Promise.all([
                live.current.workspace.refreshVault(
                  context.signal,
                  false,
                  undefined,
                  fromLink && version === undefined,
                ),
                readPacket(),
              ]);
              context.assert();
              if (serial !== selection.current) throw new TaskError("cancelled");
              if (carrier.at === undefined) {
                head = carrier.packet;
              } else {
                const included =
                  vaultVersion === verifiedVault.version && rootKeyId === verifiedVault.rootKeyId
                    ? overview.current!.currentTaskPacket(carrier.packet.metadata)
                    : null;
                inlineAt = included?.at;
                head = included?.packet ?? (await readHead());
              }
            }
            context.assert();
            packet =
              version === undefined || version === head.metadata.taskVersion
                ? head
                : encryptedTask(await api(`/api/v2/tasks/${taskId}/versions/${version}`, context));
            if (
              head.metadata.taskId !== taskId ||
              packet.metadata.taskId !== taskId ||
              (version !== undefined && packet.metadata.taskVersion !== version)
            )
              throw new TaskError("invalid_response");
            form = await live.current.workspace.openTask(packet);
            context.assert();
            if (serial !== selection.current || (detail && !detail.current())) return;
            if (version === undefined && vaultVersion === live.current.workspace.vault?.version) {
              details.current.set(
                key,
                structuredClone({ at: verifiedReceiptAt ?? inlineAt ?? Date.now(), packet, form }),
              );
            }
          }
          context.assert();
          if (serial !== selection.current || (detail && !detail.current())) return;
          const existingDrafts = await live.current.workspace.listTaskDrafts();
          context.assert();
          if (serial !== selection.current || (detail && !detail.current())) return;
          const draft = existingDrafts.find((row) => row.slot === taskId);
          editor.current = {
            scope: live.current.scope!,
            slot: taskId,
            taskId,
            revision: draft?.revision ?? 0,
            baseVersion: packet.metadata.taskVersion,
            packet,
            savedForm: clone(form),
          };
          reviewed.current = null;
          updatePrivate((previous) => ({
            ...previous,
            opening: null,
            selected: packet.metadata,
            form,
            bindings: packet.metadata.resourceBindings,
            dirty: false,
            historical: packet.metadata.taskVersion !== head.metadata.taskVersion,
            conflictCurrent: null,
            history: [head.metadata],
            drafts: existingDrafts,
            confirmation: null,
            confirmationReasons: [],
            notice: "",
          }));
        });
      } catch (error) {
        if (serial === selection.current) {
          clearSelectedDetail();
          fail(error);
        }
      } finally {
        if (serial === selection.current)
          updatePrivate((previous) => ({ ...previous, opening: null, busy: false }));
      }
    },
    [
      api,
      auth.ownerCapabilities?.userVault,
      auth.requestPrivate,
      clearSelectedDetail,
      fail,
      fetchOrchestratedTasks,
      operation,
      owner,
      readDetail,
      scope,
      updatePrivate,
    ],
  );

  const openLinkedTask = useCallback(
    (taskId: string) => openTask(taskId, undefined, true),
    [openTask],
  );

  const restoreDraft = useCallback(
    async (slot: string) => {
      if (
        !owner ||
        live.current.owner !== owner ||
        !scope ||
        live.current.scope !== scope ||
        writeJob.current ||
        stateRef.current.dirty ||
        stateRef.current.pending
      )
        return;
      const serial = ++selection.current;
      clearSelectedDetail();
      updatePrivate((previous) => ({ ...previous, opening: null, busy: true, error: "" }));
      try {
        await operation(true, async (context) => {
          const restored = await live.current.workspace.loadTaskDraft(slot);
          context.assert();
          if (!restored) throw new TaskError("not_found");
          let packet: EncryptedTask | null = null,
            head: EncryptedTask | null = null,
            savedForm: TaskContent | undefined;
          if (restored.baseVersion > 0) {
            await live.current.workspace.refreshVault(context.signal);
            context.assert();
            head = encryptedTask(await api(`/api/v2/tasks/${restored.taskId}`, context));
            packet =
              head.metadata.taskVersion === restored.baseVersion
                ? head
                : encryptedTask(
                    await api(
                      `/api/v2/tasks/${restored.taskId}/versions/${restored.baseVersion}`,
                      context,
                    ),
                  );
            if (
              head.metadata.taskId !== restored.taskId ||
              packet.metadata.taskId !== restored.taskId ||
              packet.metadata.taskVersion !== restored.baseVersion
            )
              throw new TaskError("invalid_response");
            savedForm = clone(await live.current.workspace.openTask(packet));
            context.assert();
          }
          context.assert();
          if (serial !== selection.current) return;
          editor.current = {
            scope: live.current.scope!,
            slot,
            revision: restored.revision,
            baseVersion: restored.baseVersion,
            taskId: restored.taskId,
            packet,
            savedForm,
          };
          reviewed.current = null;
          updatePrivate((previous) => ({
            ...previous,
            selected: packet?.metadata ?? null,
            form: restored.draft.content,
            bindings: restored.draft.resourceBindings,
            dirty: true,
            historical: false,
            preview: null,
            confirmation: null,
            confirmationReasons: [],
            conflictCurrent:
              head && head.metadata.taskVersion !== restored.baseVersion ? head.metadata : null,
            notice: "draft_restored",
            error:
              head && head.metadata.taskVersion !== restored.baseVersion ? "version_conflict" : "",
          }));
        });
      } catch (error) {
        fail(error);
      } finally {
        if (serial === selection.current)
          updatePrivate((previous) => ({ ...previous, busy: false }));
      }
    },
    [api, fail, operation, owner, scope, updatePrivate],
  );

  const freshWrite = useCallback(
    async (
      context: Context,
      current: Editor,
      action: "save" | "pause" | "resume" | "archive",
      confirmNewTask: boolean,
    ) => {
      if (!live.current.workspace.canWriteState) throw new TaskError("unlock_required");
      // The review already read the catalogue. Creation validates bindings again on the server.
      const [, headValue, catalogueValue] = await Promise.all([
        live.current.workspace.refreshVault(context.signal, true),
        current.baseVersion > 0 ? api(`/api/v2/tasks/${current.taskId}`, context) : null,
        confirmNewTask ? null : api("/api/v2/resources/catalogue", context),
      ]);
      context.assert();
      let head: EncryptedTask | null = null;
      if (current.baseVersion > 0) {
        head = encryptedTask(headValue);
        context.assert();
        if (head.metadata.taskId !== current.taskId) throw new TaskError("invalid_response");
        if (
          head.metadata.taskVersion !== current.baseVersion ||
          head.metadata.envelopeFingerprint !== current.packet?.metadata.envelopeFingerprint
        ) {
          updatePrivate((previous) => ({ ...previous, conflictCurrent: head!.metadata }));
          throw new TaskError("version_conflict");
        }
        if (head.metadata.status === "archived") throw new TaskError("historical_read_only");
        if (head.metadata.taskVersion >= 50) throw new TaskError("version_limit");
      }
      const catalogue = confirmNewTask ? null : taskCatalogue(catalogueValue);
      if (catalogue) updatePrivate((previous) => ({ ...previous, catalogue }));
      const snapshot = stateRef.current;
      // Pausing/archiving never expands a source and must remain available during an upstream outage.
      if (
        catalogue &&
        action !== "pause" &&
        action !== "archive" &&
        snapshot.bindings.some(
          (binding) =>
            !catalogue.some(
              (option) =>
                option.selectable &&
                option.binding &&
                bindingsKey([binding]) === bindingsKey([option.binding]),
            ),
        )
      )
        throw new TaskError("source_unavailable");
      const authority = await live.current.workspace.taskAuthority(head);
      context.assert();
      return { head, authority };
    },
    [api, updatePrivate],
  );

  const transmit = useCallback(
    async (
      packet: PendingTask,
      context: Context,
      consumedDraft?: { slot: string; revision: number; taskId: string },
    ) => {
      const route =
        packet.mode === "create"
          ? "/api/v2/tasks"
          : `/api/v2/tasks/${packet.taskId}${packet.mode === "transition" ? "/transitions" : ""}`;
      const saved = encryptedTask(
        await api(route, context, {
          method: packet.mode === "update" ? "PUT" : "POST",
          json: packet.body,
          headers: {
            "Idempotency-Key": packet.operationId,
            "X-FolioView-Author-Key": packet.authorKeyId,
          },
        }),
      );
      context.assert();
      if (
        saved.metadata.taskId !== packet.taskId ||
        saved.metadata.envelopeFingerprint !== packet.envelopeFingerprint ||
        saved.metadata.taskVersion !== packet.body.expectedVersion + 1
      )
        throw new TaskError("invalid_response");
      // Start the read now, but keep the saved packet's verification failure first.
      const headRead = api(`/api/v2/tasks/${packet.taskId}`, context).then(
        (value) => ({ ok: true as const, value }),
        (error: unknown) => ({ ok: false as const, error }),
      );
      // Verify the complete authenticated task before accepting success or clearing the exact retry packet.
      const savedForm = await live.current.workspace.openTask(saved);
      context.assert();
      const read = await headRead;
      if (!read.ok) throw read.error;
      const head = encryptedTask(read.value);
      context.assert();
      if (
        head.metadata.taskId !== packet.taskId ||
        head.metadata.taskVersion < saved.metadata.taskVersion ||
        (head.metadata.taskVersion === saved.metadata.taskVersion &&
          head.metadata.envelopeFingerprint !== saved.metadata.envelopeFingerprint)
      )
        throw new TaskError("invalid_response");
      const form =
        head.metadata.taskVersion === saved.metadata.taskVersion &&
        head.metadata.envelopeFingerprint === saved.metadata.envelopeFingerprint &&
        JSON.stringify(head) === JSON.stringify(saved)
          ? savedForm
          : await live.current.workspace.openTask(head);
      context.assert();
      const storedDrafts = await live.current.workspace.listTaskDrafts();
      context.assert();
      let retainedDraft = storedDrafts.some((draft) => draft.taskId === packet.taskId);
      // Only the current explicit save can prove which reviewed draft produced
      // this packet. Recovered packets retain all drafts, including other tabs' edits.
      if (consumedDraft) {
        if (consumedDraft.taskId !== packet.taskId) throw new TaskError("invalid_response");
        try {
          await live.current.workspace.clearTaskDraft(consumedDraft.slot, consumedDraft.revision);
          context.assert();
          retainedDraft = storedDrafts.some(
            (draft) => draft.taskId === packet.taskId && draft.slot !== consumedDraft.slot,
          );
        } catch (error) {
          context.assert();
          if (taskError(error) !== "draft_conflict") throw error;
          retainedDraft = true;
        }
      }
      await live.current.workspace.clearTaskOutbox(packet.taskId, packet.operationId);
      context.assert();
      editor.current = {
        scope: live.current.scope!,
        slot: packet.taskId,
        revision: 0,
        taskId: packet.taskId,
        baseVersion: head.metadata.taskVersion,
        packet: head,
        savedForm: clone(form),
      };
      reviewed.current = null;
      updatePrivate((previous) => ({
        ...previous,
        selected: head.metadata,
        form,
        bindings: head.metadata.resourceBindings,
        dirty: false,
        pending: null,
        confirmation: null,
        confirmationReasons: [],
        preview: null,
        historical: false,
        conflictCurrent: null,
        error: "",
        notice: retainedDraft ? "saved_draft_retained" : "saved",
        items: [
          ...previous.items.filter((row) => row.taskId !== head.metadata.taskId),
          head.metadata,
        ],
      }));
      await summaries(context);
    },
    [api, summaries, updatePrivate],
  );

  const write = useCallback(
    async (action: "save" | "pause" | "resume" | "archive", confirmed = false) => {
      if (
        !owner ||
        live.current.owner !== owner ||
        !editable() ||
        !editor.current ||
        !stateRef.current.form
      )
        return;
      const current = editor.current,
        snapshot = stateRef.current;
      const hasUnreviewedDraft =
        !snapshot.dirty && snapshot.drafts.some((row) => row.slot === current.slot);
      if (action !== "save" && (snapshot.dirty || !current.packet || hasUnreviewedDraft)) {
        fail(new TaskError("unsaved_draft"));
        return;
      }
      const preview = reviewTask(snapshot.form!, snapshot.bindings);
      updatePrivate((previous) => ({ ...previous, preview }));
      if (action === "save" && !preview.valid) {
        fail(new TaskError("validation_failed"));
        return;
      }
      if (action === "save" && !snapshot.dirty) {
        fail(new TaskError("nothing_to_save"));
        return;
      }
      const job = {};
      writeJob.current = job;
      updatePrivate((previous) => ({ ...previous, busy: true, error: "" }));
      try {
        await persistDraft();
        if (
          live.current.owner !== owner ||
          live.current.scope !== scope ||
          editor.current !== current
        )
          throw new TaskError("cancelled");
        await operation(true, async (context) => {
          const outstanding = await live.current.workspace.loadTaskOutbox(current.taskId);
          context.assert();
          if (outstanding) {
            updatePrivate((previous) => ({ ...previous, pending: outstanding }));
            throw new TaskError("pending_task");
          }
          const confirmNewTask =
            confirmed && current.baseVersion === 0 && reviewed.current?.action === "save";
          const { head, authority } = await freshWrite(context, current, action, confirmNewTask);
          context.assert();
          if (
            editor.current !== current ||
            stateRef.current.form !== snapshot.form ||
            bindingsKey(stateRef.current.bindings) !== bindingsKey(snapshot.bindings)
          )
            throw new TaskError("review_required");
          const reasons: Confirmation[] = [];
          if (head && authority.keyEpoch !== head.metadata.keyEpoch) reasons.push("key_epoch");
          if (
            head &&
            JSON.stringify(authority.recipientKeyIds) !==
              JSON.stringify(authority.previousRecipientKeyIds)
          )
            reasons.push("recipients");
          if (
            head &&
            bindingsKey(snapshot.bindings) !== bindingsKey(head.metadata.resourceBindings)
          )
            reasons.push("resource_scope");
          if (!reasons.length) reasons.push("rules");
          const fingerprint = JSON.stringify({
            content: snapshot.form,
            bindings: bindingsKey(snapshot.bindings),
            version: current.baseVersion,
            taskId: current.taskId,
            authority,
            action,
          });
          if (
            !confirmed ||
            reviewed.current?.fingerprint !== fingerprint ||
            reviewed.current.action !== action
          ) {
            reviewed.current = { fingerprint, action };
            updatePrivate((previous) => ({
              ...previous,
              confirmation: reasons[0],
              confirmationReasons: reasons,
            }));
            return;
          }
          const consumedDraft =
            action === "save" && current.revision > 0
              ? { slot: current.slot, revision: current.revision, taskId: current.taskId }
              : undefined;
          const packet =
            action === "save"
              ? await live.current.workspace.sealTask({
                  content: { ...snapshot.form!, inputPolicy: legacyTaskInputPolicy() },
                  resourceBindings: snapshot.bindings,
                  current: head,
                  taskId: current.taskId,
                })
              : await live.current.workspace.transitionTask({ current: head!, action });
          context.assert();
          // Seal commits an exact ciphertext retry packet before any HTTP side effect.
          updatePrivate((previous) => ({
            ...previous,
            pending: packet,
            confirmation: null,
            confirmationReasons: [],
          }));
          await transmit(packet, context, consumedDraft);
        });
      } catch (error) {
        fail(error);
      } finally {
        if (writeJob.current === job) {
          writeJob.current = null;
          updatePrivate((previous) => ({ ...previous, busy: false }));
        }
      }
    },
    [editable, fail, freshWrite, operation, owner, scope, persistDraft, transmit, updatePrivate],
  );

  const recoverPending = useCallback(
    async (taskId?: string) => {
      if (
        !owner ||
        live.current.owner !== owner ||
        !scope ||
        live.current.scope !== scope ||
        writeJob.current
      )
        return;
      updatePrivate((previous) => ({ ...previous, busy: true, error: "" }));
      try {
        await operation(true, async (context) => {
          const list = await live.current.workspace.listTaskOutbox();
          context.assert();
          const id = taskId ?? editor.current?.taskId ?? list[0]?.taskId;
          const pending = id ? await live.current.workspace.loadTaskOutbox(id) : null;
          context.assert();
          updatePrivate((previous) => ({
            ...previous,
            pending,
            pendingOperations: list,
            notice: pending ? "pending_recovered" : "no_pending",
          }));
        });
      } catch (error) {
        fail(error);
      } finally {
        updatePrivate((previous) => ({ ...previous, busy: false }));
      }
    },
    [fail, operation, owner, scope, updatePrivate],
  );
  const resendPending = useCallback(async () => {
    if (
      !owner ||
      live.current.owner !== owner ||
      !scope ||
      live.current.scope !== scope ||
      writeJob.current ||
      !stateRef.current.pending
    )
      return;
    const packet = stateRef.current.pending,
      job = {};
    writeJob.current = job;
    updatePrivate((previous) => ({ ...previous, busy: true, error: "" }));
    try {
      await operation(true, async (context) => {
        await live.current.workspace.refreshVault(context.signal, true);
        context.assert();
        await live.current.workspace.validateTaskPending(packet);
        context.assert();
        await transmit(packet, context);
      });
    } catch (error) {
      fail(error);
    } finally {
      if (writeJob.current === job) {
        writeJob.current = null;
        updatePrivate((previous) => ({ ...previous, busy: false }));
      }
    }
  }, [fail, operation, owner, scope, transmit, updatePrivate]);
  const discardPending = useCallback(
    async (taskId?: string, operationId?: string) => {
      if (
        !owner ||
        live.current.owner !== owner ||
        !scope ||
        live.current.scope !== scope ||
        writeJob.current
      )
        return;
      const packet =
        taskId && operationId
          ? stateRef.current.pendingOperations.find(
              (row) => row.taskId === taskId && row.operationId === operationId,
            )
          : stateRef.current.pending;
      if (!packet) return;
      try {
        await operation(true, async (context) => {
          await live.current.workspace.clearTaskOutbox(packet.taskId, packet.operationId);
          context.assert();
          updatePrivate((previous) => ({
            ...previous,
            pending: null,
            notice: "retry_discarded",
            error: "",
          }));
          await summaries(context);
        });
      } catch (error) {
        fail(error);
      }
    },
    [fail, operation, owner, scope, summaries, updatePrivate],
  );
  const discardDraft = useCallback(async () => {
    if (
      !owner ||
      live.current.owner !== owner ||
      !scope ||
      live.current.scope !== scope ||
      writeJob.current ||
      stateRef.current.pending
    )
      return;
    try {
      await persistDraft();
      if (live.current.owner !== owner || live.current.scope !== scope)
        throw new TaskError("cancelled");
      await operation(true, async (context) => {
        const current = editor.current;
        const revision = current
          ? current.revision ||
            stateRef.current.drafts.find((row) => row.slot === current.slot)?.revision
          : undefined;
        if (current && revision) {
          await live.current.workspace.clearTaskDraft(current.slot, revision);
          context.assert();
        }
        editor.current = null;
        reviewed.current = null;
        ++selection.current;
        updatePrivate((previous) => ({
          ...previous,
          opening: null,
          selected: null,
          form: null,
          bindings: [],
          dirty: false,
          preview: null,
          confirmation: null,
          confirmationReasons: [],
          historical: false,
          conflictCurrent: null,
          history: [],
          error: "",
          notice: "draft_discarded",
        }));
        await summaries(context);
      });
    } catch (error) {
      fail(error);
    }
  }, [fail, operation, owner, scope, persistDraft, summaries, updatePrivate]);
  const rebaseDraft = useCallback(async () => {
    if (
      !editable() ||
      !editor.current ||
      !stateRef.current.form ||
      !stateRef.current.dirty ||
      editor.current.baseVersion === 0
    )
      return;
    const current = editor.current;
    try {
      await persistDraft();
      await operation(true, async (context) => {
        if (live.current.scope !== current.scope || editor.current !== current)
          throw new TaskError("cancelled");
        await live.current.workspace.refreshVault(context.signal, true);
        context.assert();
        const head = encryptedTask(await api(`/api/v2/tasks/${current.taskId}`, context));
        context.assert();
        if (head.metadata.taskId !== current.taskId) throw new TaskError("invalid_response");
        if (head.metadata.status === "archived" || head.metadata.taskVersion >= 50)
          throw new TaskError("historical_read_only");
        // Opening latest verifies it before the explicit rebase. Draft content remains unchanged.
        await live.current.workspace.openTask(head);
        context.assert();
        const saved = await live.current.workspace.saveTaskDraft({
          slot: current.slot,
          expectedRevision: current.revision,
          baseVersion: head.metadata.taskVersion,
          taskId: current.taskId,
          draft: clone({
            content: stateRef.current.form!,
            resourceBindings: stateRef.current.bindings,
          }),
        });
        context.assert();
        current.packet = head;
        current.baseVersion = head.metadata.taskVersion;
        current.revision = saved.revision;
        reviewed.current = null;
        updatePrivate((previous) => ({
          ...previous,
          selected: head.metadata,
          conflictCurrent: null,
          confirmation: null,
          confirmationReasons: [],
          preview: null,
          error: "",
          notice: "draft_rebased",
          drafts: [...previous.drafts.filter((row) => row.slot !== saved.slot), saved],
        }));
      });
    } catch (error) {
      fail(error);
    }
  }, [api, editable, fail, operation, persistDraft, updatePrivate]);

  useEffect(() => {
    const changed = () => {
      const visible = document.visibilityState !== "hidden";
      live.current.visible = visible;
      tabReturn.current = visible && live.current.active;
      setVisible(visible);
      if (visible) {
        const at = freshReads.current.tasks?.at;
        if (tabReturn.current && at && !hasFreshWorkspaceDisplay(at, Date.now())) {
          names.current.clear();
          details.current.clear();
          nameFailures.current.clear();
          namePending.current.clear();
          inlinePackets.current.clear();
        }
        return;
      }
      reviewed.current = null;
      for (const job of jobs.current) job.abort();
      setState((previous) => ({
        ...previous,
        opening: null,
        busy: false,
        loading: false,
        catalogueLoading: false,
        confirmation: null,
        confirmationReasons: [],
      }));
    };
    document.addEventListener("visibilitychange", changed);
    return () => document.removeEventListener("visibilitychange", changed);
  }, []);
  useEffect(() => {
    ++generation.current;
    ++selection.current;
    ++readSerial.current.tasks;
    ++readSerial.current.catalogue;
    for (const job of jobs.current) job.abort();
    jobs.current.clear();
    names.current.clear();
    details.current.clear();
    hiddenTaskIds.current.clear();
    nameFailures.current.clear();
    namePending.current.clear();
    inlinePackets.current.clear();
    orchestratedRef.current = { scope: null, byId: new Map() };
    freshReads.current = {};
    tabReturn.current = false;
    editor.current = null;
    reviewed.current = null;
    writeJob.current = null;
    draftQueue.current = { saving: false, queued: false, waiters: [], failure: null };
    setState((previous) => ({
      ...(previous.owner === owner ? previous : initial),
      owner,
      privateScope: scope,
      opening: null,
      selected: null,
      form: null,
      bindings: [],
      dirty: false,
      preview: null,
      confirmation: null,
      confirmationReasons: [],
      pending: null,
      pendingOperations: [],
      drafts: [],
      history: [],
      historical: false,
      conflictCurrent: null,
      orchestratedById: {},
      busy: false,
      loading: false,
      catalogueLoading: false,
      listError: "",
      catalogueError: "",
      notice: "",
    }));
    return () => {
      ++generation.current;
      clearSelectedDetail();
      for (const job of jobs.current) job.abort();
      editor.current = null;
      reviewed.current = null;
    };
  }, [owner, scope]);
  useEffect(() => {
    if (!active) {
      tabReturn.current = false;
      clearSelectedDetail();
      details.current.clear();
      for (const job of jobs.current) if (!navigationDrafts.current.has(job)) job.abort();
      ++selection.current;
      ++readSerial.current.tasks;
      ++readSerial.current.catalogue;
      setState((previous) => ({
        ...previous,
        opening: null,
        busy: false,
        loading: false,
        catalogueLoading: false,
        confirmation: null,
      }));
    } else if (scope && visible) void operation(true, summaries).catch(fail);
  }, [active, scope, visible, operation, summaries, fail]);
  useEffect(() => {
    if (scope && active && visible) void reload(false);
  }, [scope, active, visible, catalogueNeeded, reload]);
  useEffect(() => {
    if (!scope || !visible || !active || state.privateScope !== scope) return;
    const metadataReady = () =>
      !overviewEnabled || freshReads.current.tasks?.scope === `${owner}:${scope}`;
    if (!metadataReady()) return;
    if (nameLoader.current.scope !== scope)
      nameLoader.current = { scope, queue: [], running: 0, active: true };
    const loader = nameLoader.current;
    loader.active = true;
    loader.queue = state.items.filter(
      (item) =>
        !names.current.get(nameKey(item)) &&
        !nameFailures.current.has(nameKey(item)) &&
        !namePending.current.has(nameKey(item)),
    );
    const work = async () => {
      loader.running++;
      try {
        while (
          nameLoader.current === loader &&
          loader.active &&
          loader.queue.length &&
          live.current.scope === scope &&
          live.current.active &&
          live.current.visible &&
          metadataReady()
        ) {
          const batch = loader.queue.splice(0, 4);
          const receipt = overviewEnabled ? freshReads.current.tasks : null;
          const pendingKeys = new Set(batch.map(nameKey));
          for (const key of pendingKeys) namePending.current.add(key);
          try {
            await operation(true, async (context) => {
              const assertNameRead = () => {
                context.assert();
                if (overviewEnabled && freshReads.current.tasks !== receipt)
                  throw new TaskError("cancelled");
              };
              let remaining = batch
                .filter((item) => {
                  const orch = orchestratedRef.current.byId.get(item.taskId);
                  return !(orch && !orch.ownerTaskExists);
                })
                .map((item) => item.taskId);
              for (const item of batch) {
                const orch = orchestratedRef.current.byId.get(item.taskId);
                if (!orch || orch.ownerTaskExists) continue;
                const key = nameKey(item);
                try {
                  const content = await live.current.workspace.openOrchestratedTask(orch);
                  assertNameRead();
                  if (
                    stateRef.current.items.some((current) => nameKey(current) === key) &&
                    !hiddenTaskIds.current.has(item.taskId)
                  ) {
                    names.current.set(key, content.name);
                    nameFailures.current.delete(key);
                  }
                } catch (error) {
                  assertNameRead();
                  if (!names.current.get(key)) nameFailures.current.set(key, taskError(error));
                } finally {
                  pendingKeys.delete(key);
                  if (live.current.scope === scope) {
                    namePending.current.delete(key);
                    setState((previous) => ({ ...previous }));
                  }
                }
              }
              // The exact suffix must shrink on every response; at most four
              // requests even when large encrypted packets need smaller pages.
              while (remaining.length) {
                assertNameRead();
                const included = remaining.filter((id) => inlinePackets.current.has(id));
                const page = included.length
                  ? {
                      items: included.map((id) => {
                        const row = inlinePackets.current.get(id);
                        inlinePackets.current.delete(id);
                        return row;
                      }),
                      remainingTaskIds: remaining.filter((id) => !included.includes(id)),
                    }
                  : taskPacketPage(
                      await api(TASK_PACKET_QUERY, context, {
                        method: "POST",
                        json: { contractVersion: TASK_CONTRACT, taskIds: remaining },
                        retryAdmission: true,
                      }),
                      remaining,
                    );
                assertNameRead();
                for (const row of page.items) {
                  const item = batch.find((v) => v.taskId === row.taskId)!,
                    key = nameKey(item);
                  try {
                    if (row.status !== "ready") throw new TaskError("not_found");
                    if (!sameTaskMetadata(row.packet.metadata, item))
                      throw new TaskError("version_conflict");
                    const content = await live.current.workspace.openTask(row.packet);
                    assertNameRead();
                    if (
                      stateRef.current.items.some((current) => nameKey(current) === key) &&
                      !hiddenTaskIds.current.has(item.taskId)
                    ) {
                      names.current.set(key, content.name);
                      nameFailures.current.delete(key);
                    }
                  } catch (error) {
                    assertNameRead();
                    if (!names.current.get(key)) nameFailures.current.set(key, taskError(error));
                  } finally {
                    pendingKeys.delete(key);
                    if (live.current.scope === scope) {
                      namePending.current.delete(key);
                      setState((previous) => ({ ...previous }));
                    }
                  }
                }
                remaining = page.remainingTaskIds;
              }
            });
          } catch (error) {
            if (
              live.current.scope === scope &&
              (!overviewEnabled || freshReads.current.tasks === receipt) &&
              taskError(error) !== "cancelled"
            )
              for (const item of batch)
                if (!names.current.get(nameKey(item)))
                  nameFailures.current.set(nameKey(item), taskError(error));
          } finally {
            if (live.current.scope === scope) {
              for (const key of pendingKeys) namePending.current.delete(key);
              if (
                loader.active &&
                nameLoader.current === loader &&
                stateRef.current.privateScope === scope &&
                live.current.active &&
                live.current.visible &&
                metadataReady()
              )
                loader.queue = stateRef.current.items.filter(
                  (item) =>
                    !hiddenTaskIds.current.has(item.taskId) &&
                    !names.current.get(nameKey(item)) &&
                    !nameFailures.current.has(nameKey(item)) &&
                    !namePending.current.has(nameKey(item)),
                );
              setState((previous) => ({ ...previous }));
            }
          }
        }
      } finally {
        loader.running--;
      }
    };
    while (loader.running < 2 && loader.queue.length) void work();
    // Refreshes replace the queue while existing workers finish their current
    // batch, preserving the global two-worker bound across metadata rerenders.
    return () => {
      loader.active = false;
      loader.queue = [];
    };
  }, [
    scope,
    visible,
    active,
    state.items,
    state.privateScope,
    state.loading,
    nameRetry,
    operation,
    api,
    owner,
    overviewEnabled,
  ]);
  useEffect(() => {
    if (
      scope &&
      visible &&
      state.privateScope === scope &&
      state.selected &&
      state.form &&
      !state.dirty
    ) {
      const key = nameKey(state.selected);
      if (names.current.get(key) !== state.form.name) {
        names.current.set(key, state.form.name);
        setState((previous) => ({ ...previous }));
      }
    }
  }, [scope, visible, state.privateScope, state.selected, state.form, state.dirty]);
  useEffect(() => {
    if (state.privateScope === scope && state.form && state.dirty && active && visible)
      void persistDraft().catch(fail);
  }, [
    state.form,
    state.bindings,
    state.privateScope,
    state.dirty,
    scope,
    active,
    visible,
    persistDraft,
    fail,
  ]);
  useEffect(() => {
    const notice = state.notice;
    if (
      !scope ||
      !active ||
      !visible ||
      !["draft_saved", "draft_restored", "draft_discarded", "saved", "no_pending"].includes(notice)
    )
      return;
    const timer = window.setTimeout(() => {
      updatePrivate((previous) =>
        previous.notice === notice ? { ...previous, notice: "" } : previous,
      );
    }, 4500);
    return () => window.clearTimeout(timer);
  }, [state.notice, scope, active, visible, updatePrivate]);

  const display = state.owner === owner ? state : { ...initial, owner };
  const invalidateTask = (taskId: string, restored = false) => {
    clearSelectedDetail();
    details.current.clear();
    overview.current!.invalidate();
    inlinePackets.current.clear();
    if (restored) {
      hiddenTaskIds.current.delete(taskId);
      void reloadTasks();
      return;
    }
    hiddenTaskIds.current.add(taskId);
    names.current.clear();
    generation.current++;
    selection.current++;
    for (const job of jobs.current) job.abort();
    if (stateRef.current.selected?.taskId === taskId) {
      editor.current = null;
      reviewed.current = null;
    }
    updatePrivate((previous) => ({
      ...previous,
      opening: null,
      busy: previous.opening ? false : previous.busy,
      items: previous.items.filter((row) => row.taskId !== taskId),
      drafts: previous.drafts.filter((row) => row.taskId !== taskId),
      pendingOperations: previous.pendingOperations.filter((row) => row.taskId !== taskId),
      ...(previous.selected?.taskId === taskId
        ? {
            selected: null,
            form: null,
            bindings: [],
            dirty: false,
            history: [],
            confirmation: null,
            confirmationReasons: [],
            pending: null,
            busy: false,
          }
        : {}),
    }));
  };
  const privateVisible = Boolean(scope && active && visible && display.privateScope === scope);
  const output = privateVisible
    ? display
    : {
        ...display,
        opening: null,
        form: null,
        selected: null,
        bindings: [],
        dirty: false,
        preview: null,
        confirmation: null,
        confirmationReasons: [],
        pending: null,
        pendingOperations: [],
        drafts: [],
        history: [],
        historical: false,
        conflictCurrent: null,
        busy: false,
        orchestratedById: {},
      };
  const catalogueReady = Boolean(
    scope && freshReads.current.catalogue?.scope === `${owner}:${scope}`,
  );
  return {
    ...output,
    ...(!scope && {
      items: [],
      orchestratedById: {},
      catalogue: [],
      loading: false,
      listError: "",
      catalogueError: "",
    }),
    overview: overviewEnabled ? overview.current : undefined,
    selectedPacket:
      privateVisible &&
      editor.current?.packet &&
      editor.current.packet.metadata.taskId === output.selected?.taskId &&
      editor.current.packet.metadata.taskVersion === output.selected?.taskVersion &&
      editor.current.packet.metadata.envelopeFingerprint === output.selected?.envelopeFingerprint
        ? editor.current.packet
        : null,
    selectedDetail:
      privateVisible && selectedDetail.current?.current() ? selectedDetail.current : undefined,
    listReady: Boolean(
      privateVisible &&
      freshReads.current.tasks?.scope === `${owner}:${scope}` &&
      freshRead(freshReads.current.tasks.at) &&
      !output.loading &&
      !output.listError,
    ),
    catalogueReady,
    catalogueLoading: Boolean(
      scope &&
      (output.catalogueLoading ||
        (active && catalogueNeeded && !catalogueReady && !output.catalogueError)),
    ),
    nameErrors: Object.fromEntries(
      output.items.flatMap((item) => {
        const failure = nameFailures.current.get(nameKey(item));
        return failure && privateVisible ? [[item.taskId, failure]] : [];
      }),
    ),
    retryTaskName: (taskId: string) => {
      const item = stateRef.current.items.find((i) => i.taskId === taskId);
      if (item) {
        nameFailures.current.delete(nameKey(item));
        setNameRetry((v) => v + 1);
      }
    },
    invalidateTask,
    invalidateSelectedDetail,
    taskNames: Object.fromEntries(
      output.items.flatMap((item) => {
        const name = names.current.get(nameKey(item));
        return name && scope && visible ? [[item.taskId, name]] : [];
      }),
    ),
    owner,
    configured,
    unlocked: privateVisible,
    canWrite: privateVisible && workspace.canWriteState,
    nextExpectedAt: output.form ? reviewTask(output.form, output.bindings).nextExpectedAt : null,
    reload,
    reloadTasks,
    reloadOrchestratedTasks,
    reloadCatalogue,
    startNew,
    openTask,
    openLinkedTask,
    setForm,
    setBindings,
    review,
    save: (confirmed = false) => write("save", confirmed),
    transition: (action: "pause" | "resume" | "archive", confirmed = false) =>
      write(action, confirmed),
    recoverPending,
    resendPending,
    discardPending,
    restoreDraft,
    discardDraft,
    rebaseDraft,
    cancelConfirmation: () => {
      if (editable()) {
        reviewed.current = null;
        updatePrivate((previous) => ({ ...previous, confirmation: null, confirmationReasons: [] }));
      }
    },
    loadVersion: (version: number) =>
      output.selected ? openTask(output.selected.taskId, version) : Promise.resolve(),
    copyHandoff: async () => {
      if (
        !owner ||
        live.current.owner !== owner ||
        !scope ||
        live.current.scope !== scope ||
        !live.current.visible ||
        !live.current.active ||
        stateRef.current.dirty ||
        !stateRef.current.selected
      )
        return;
      try {
        await navigator.clipboard.writeText(stateRef.current.selected.taskId);
      } catch {
        fail(new TaskError("request_failed"));
      }
    },
  };
}
export type TaskModel = ReturnType<typeof useTasks>;
