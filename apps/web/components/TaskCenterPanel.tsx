"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { HoldingsWorkspace } from "./useHoldingsWorkspace";
import type { TaskModel } from "./useTasks";
import type { TaskCenterModel, TaskRunView } from "./useTaskCenter";
import type { PersistentWorkspaceModel } from "./usePersistentWorkspace";
import type { TaskRequest } from "./TasksPanel";
import { defaultTask } from "@/lib/task-forms";
import { nextCenterOccurrence } from "@/lib/task-center-schedule";
import { bindingKey } from "@/lib/task-types";
import { useWorkSubscription } from "./useWorkSubscription";
import { ReportDialog } from "./ReportDialog";
import { InlineError, LoadingIndicator } from "./WorkspaceFeedback";
import styles from "./TaskCenterPanel.module.css";
type J = Record<string, any>;
type Schedule = {
  frequency: "daily" | "weekly";
  days: number[];
  localTime: string;
  timeZone: string;
};
function taskSchedule(
  rules: { schedule: Schedule | null } | undefined,
  expectation: NonNullable<TaskModel["form"]>["deliveryExpectation"] | undefined,
): Schedule | null {
  if (rules) {
    if (!rules.schedule) return null;
    // Persisted rules also carry activation and DST metadata supplied by the signer.
    const { frequency, days, localTime, timeZone } = rules.schedule;
    return { frequency, days, localTime, timeZone };
  }
  if (!expectation) return null;
  const { cadence, weekday, localTime, timeZone } = expectation;
  const days =
    cadence === "weekdays" ? [1, 2, 3, 4, 5] : cadence === "weekly" ? [weekday || 7] : [];
  return { frequency: cadence === "daily" ? "daily" : "weekly", days, localTime, timeZone };
}
const providerName = (p: string) => (p === "muse" ? "Muse" : p === "chatgpt" ? "ChatGPT" : "Agent");
function MusePrompt({ label, text }: { label: string; text: string }) {
  const t = useTranslations("taskCenter");
  const field = useRef<HTMLTextAreaElement>(null);
  const [feedback, setFeedback] = useState<"copied" | "selectToCopy" | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setFeedback("copied");
    } catch {
      field.current?.focus();
      field.current?.select();
      setFeedback("selectToCopy");
    }
  };
  return (
    <div className={styles.musePrompt}>
      <label>
        <strong>{label}</strong>
        <textarea ref={field} value={text} readOnly rows={3} />
      </label>
      <div className={styles.actions}>
        <button type="button" onClick={() => void copy()}>
          {t("copyPrompt")}
        </button>
        <small role="status">{feedback && t(feedback)}</small>
      </div>
    </div>
  );
}
export function TaskRunningMark({ label }: { label: string }) {
  return <span className={styles.spinner} role="img" aria-label={label} />;
}
export function TaskCenterView({
  workspace,
  model,
  center,
  persistent,
  request,
  onRequestConsumed,
  onNavigate,
  results,
  unreadCounts = {},
  unreadPartial = false,
  resultsFocusKey,
  resultState,
  navigating = false,
  active = true,
  onEditingChange,
  onRunViewChange,
}: {
  workspace: HoldingsWorkspace;
  model: TaskModel;
  center: TaskCenterModel;
  persistent?: PersistentWorkspaceModel;
  request?: TaskRequest | null;
  onRequestConsumed?: () => void;
  onNavigate?: (view: "agents" | "inbox") => void;
  results?: ReactNode;
  unreadCounts?: Record<string, number>;
  unreadPartial?: boolean;
  resultsFocusKey?: string;
  resultState?: {
    scope: string | null;
    ready: boolean;
    complete: boolean;
    loading: boolean;
    error: string;
    reload: () => Promise<unknown>;
    retiredReportLink?: boolean;
    partial: boolean;
    busy: boolean;
  };
  navigating?: boolean;
  active?: boolean;
  onEditingChange?: (editing: boolean) => void;
  onRunViewChange?: (view: TaskRunView) => void;
}) {
  const t = useTranslations("taskCenter"),
    locale = useLocale();
  const [choosingRun, setChoosingRun] = useState(false),
    [runAgents, setRunAgents] = useState<string[]>([]);
  const [mode, setMode] = useState<"browse" | "edit" | "trash">("browse"),
    [tab, setTab] = useState<"overview" | "results">("overview"),
    [step, setStep] = useState(1),
    [providers, setProviders] = useState<string[]>([]),
    [scheduled, setScheduled] = useState(false),
    [schedule, setSchedule] = useState<Schedule>({
      frequency: "daily",
      days: [],
      localTime: "",
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    }),
    [progress, setProgress] = useState<{ scope: string; task: string; requestId: string } | null>(
      null,
    ),
    [deleting, setDeleting] = useState(false),
    [purgeReview, setPurgeReview] = useState<{ scope: string; row: J } | null>(null),
    [purgeNotice, setPurgeNotice] = useState<{
      scope: string;
      message: "purgePending" | "purgeComplete" | "purgeReview";
    } | null>(null),
    [localBusy, setLocalBusy] = useState(false),
    [localError, setLocalError] = useState(""),
    [activation, setActivation] = useState<"schedule" | "prepare" | null>(null);
  const finishing = useRef(false),
    creatingNew = useRef(false),
    openedRecord = useRef<TaskCenterModel["selectedRecord"]>(undefined),
    removals = useRef(new Map<string, number>()),
    reopen = useRef<string | null>(null),
    live = useRef({ scope: center.scope, task: model.selected?.taskId });
  live.current = { scope: center.scope, task: model.selected?.taskId };
  const selected = model.selected,
    form = model.form,
    task = selected?.taskId,
    record = center.selectedRecord;
  const assignments: J[] = record?.assignments ?? [];
  const currentAssignments = center.currentAssignments;
  const chatgpt = currentAssignments.find(
    ({ assignment }) => assignment.provider === "chatgpt",
  )?.assignment;
  const work = useWorkSubscription(
    active ? center.scope : null,
    workspace.vault?.vaultId,
    chatgpt?.credential?.connectionId,
    (path, signal) => center.api(path, { signal }),
  );
  const directRun = currentAssignments.filter(
    ({ assignment }) => assignment.provider === "chatgpt" && work.state === "ready",
  );
  const expectation = form?.deliveryExpectation;
  const savedRules = record?.rules?.definition;
  const savedSchedule = taskSchedule(savedRules, expectation);
  const hasReportedPlan = currentAssignments.some(({ plan }) => plan?.status === "enabled");
  const requests = task ? (center.manual[task] ?? []) : [],
    currentRequest = requests.find((r) => r.aggregate?.hasActiveExecutors) ?? requests.at(-1),
    running = Boolean(currentRequest?.aggregate?.hasActiveExecutors),
    progressRequest =
      progress && progress.scope === center.scope && progress.task === task
        ? requests.find((r) => r.snapshot?.requestId === progress.requestId)
        : null;
  const showProgress = (requestId?: string) => {
    if (
      requestId &&
      task &&
      center.scope &&
      live.current.task === task &&
      live.current.scope === center.scope
    )
      setProgress({ scope: center.scope, task, requestId });
  };
  const runView: TaskRunView =
    !active || !task || !form || mode !== "browse"
      ? "hidden"
      : progressRequest?.aggregate?.hasActiveExecutors
        ? "progress"
        : "summary";
  useEffect(() => {
    onRunViewChange?.(runView);
    return () => onRunViewChange?.("hidden");
  }, [runView, onRunViewChange]);
  useEffect(() => {
    if (resultsFocusKey) {
      setTab("results");
      setMode("browse");
      setProgress(null);
    }
  }, [resultsFocusKey]);
  const busy = model.busy || center.busy || localBusy,
    writable = model.canWrite && !model.historical && selected?.status !== "archived";
  const recoveryOperations = model.pendingOperations.filter(
    (operation) => !model.busy || operation.operationId !== model.pending?.operationId,
  );
  const canStartRun = Boolean(
    center.runState === "ready" &&
    record &&
    record.taskId === task &&
    record.taskVersion === selected?.taskVersion &&
    record.executionEpoch === selected?.executionEpoch &&
    center.enabled &&
    writable &&
    selected?.status === "active" &&
    !running &&
    !center.pending &&
    currentAssignments.length,
  );
  const chosenAgentsCurrent =
    runAgents.length > 0 &&
    runAgents.every((id) => directRun.some((row) => row.assignment.assignmentId === id));
  useEffect(() => {
    setChoosingRun(false);
    setProgress((current) =>
      current && current.scope === center.scope && (!task || current.task === task)
        ? current
        : null,
    );
  }, [center.scope, task]);
  useEffect(() => {
    onEditingChange?.(mode === "edit");
    return () => onEditingChange?.(false);
  }, [mode, onEditingChange]);
  const available = ["muse", "chatgpt"].flatMap((provider) => {
    const rows =
      persistent?.views.filter(
        (v) =>
          v.connection.provider === provider &&
          v.connection.status === "active" &&
          ["active", "expiring"].includes(v.credential?.status ?? ""),
      ) ?? [];
    return rows.length === 1 ? rows : [];
  });
  useEffect(() => {
    setPurgeReview(null);
    setPurgeNotice(null);
    if (!center.scope) {
      removals.current.clear();
      setMode("browse");
      setDeleting(false);
      setProviders([]);
      setLocalError("");
      setLocalBusy(false);
      setActivation(null);
      finishing.current = false;
      creatingNew.current = false;
    }
  }, [center.scope]);
  useEffect(() => {
    if (mode !== "browse" || !selected) return;
    const rule = taskSchedule(savedRules, expectation);
    setScheduled(Boolean(rule));
    if (rule) setSchedule(rule);
  }, [mode, selected?.taskId, savedRules, expectation]);
  useEffect(() => {
    if (reopen.current && !model.form && !model.dirty && !model.busy) {
      const id = reopen.current;
      reopen.current = null;
      void model.openTask(id);
    }
  }, [model.form, model.dirty, model.busy, model.openTask]);
  const start = (seed?: TaskRequest["binding"]) => {
    openedRecord.current = undefined;
    const content = defaultTask(seed ? "brief" : "custom");
    content.name = "";
    content.goal = "";
    content.outputSpec.label = t("report");
    content.outputSpec.language = locale.startsWith("zh") ? "zh" : "en";
    model.startNew(seed, content);
    removals.current.clear();
    setProviders([]);
    setScheduled(false);
    setSchedule((s) => ({ ...s, localTime: "", days: [], frequency: "daily" }));
    setStep(1);
    setMode("edit");
    setLocalError("");
  };
  useEffect(() => {
    if (
      request?.owner === workspace.owner &&
      request &&
      model.canWrite &&
      model.catalogueReady &&
      !model.catalogueLoading &&
      !model.catalogueError &&
      !model.form &&
      !model.busy
    ) {
      start(request.binding);
      onRequestConsumed?.();
    }
  }, [
    request?.nonce,
    model.canWrite,
    model.busy,
    model.catalogueReady,
    model.catalogueLoading,
    model.catalogueError,
  ]);
  const configure = async () => {
    const snapshot = live.current.scope;
    const isNewTask = creatingNew.current;
    creatingNew.current = false;
    if (!selected || !snapshot || localBusy) return;
    const assertScope = () => {
      if (live.current.scope !== snapshot || live.current.task !== selected.taskId)
        throw Error("cancelled");
    };
    setLocalBusy(true);
    setActivation("schedule");
    setLocalError("");
    try {
      if (center.enabled) {
        const desired = scheduled ? schedule : null;
        const matchesSchedule = (definition: J | undefined) =>
          desired === null
            ? definition?.schedule === null
            : definition?.schedule &&
              ["frequency", "days", "localTime", "timeZone"].every(
                (k) => JSON.stringify(definition.schedule[k]) === JSON.stringify((desired as J)[k]),
              );
        // A changed schedule is signed against the version the user reviewed.
        // The Hub rejects it if another tab has already changed that definition.
        const hasRecord = Boolean(
          record?.taskId === selected.taskId &&
          record.taskVersion === selected.taskVersion &&
          record.executionEpoch === selected.executionEpoch &&
          record.rules,
        );
        const skipLegacyAuthority = isNewTask && selected.taskVersion === 1;
        let previous = persistent?.tasks.find((v) => v.taskId === selected.taskId)?.authority;
        const authorityPromise =
          !hasRecord && !skipLegacyAuthority && providers.length
            ? center
                .api(
                  `/api/v2/persistent-content/${selected.vaultId}/tasks/${selected.taskId}/authority`,
                )
                .then(
                  (value) => ({ ok: true as const, value }),
                  (error) => ({ ok: false as const, error }),
                )
            : null;
        let [state, prefetchedAuth] = await Promise.all([
          hasRecord ? Promise.resolve(record!) : center.api(center.base(selected.taskId)),
          authorityPromise,
        ]);
        assertScope();
        const d = state.rules?.definition;
        if (!d && providers.length) {
          if (skipLegacyAuthority) {
            previous = {
              contractVersion: "folioview.agent-workspace.v2.0",
              profile: "folioview.persistent-content.v1",
              authority: null,
              envelope: null,
            };
          } else if (prefetchedAuth) {
            if (!prefetchedAuth.ok) throw prefetchedAuth.error;
            previous = prefetchedAuth.value;
          } else {
            previous = await center.api(
              `/api/v2/persistent-content/${selected.vaultId}/tasks/${selected.taskId}/authority`,
            );
          }
        }
        if (
          !d ||
          d.taskVersion !== selected.taskVersion ||
          d.executionEpoch !== selected.executionEpoch ||
          !matchesSchedule(d)
        ) {
          assertScope();
          const receipt = await center.command(selected.taskId, "set_rules", desired, state, false);
          const confirmed = center.confirmedRules?.(receipt);
          state = confirmed
            ? { ...state, rules: confirmed }
            : await center.api(center.base(selected.taskId));
          assertScope();
        }
        for (const row of state.assignments) {
          const reviewedVersion = removals.current.get(row.assignment.assignmentId);
          if (row.assignment.status === "active" && reviewedVersion !== undefined) {
            if (row.assignment.assignmentVersion !== reviewedVersion)
              throw Error("version_conflict");
            assertScope();
            await center.command(
              selected.taskId,
              "remove_assignment",
              row.assignment.assignmentId,
              state,
              false,
            );
          }
        }
        for (const provider of providers) {
          assertScope();
          const view = available.find((v) => v.connection.provider === provider);
          if (!view || !persistent) throw Error("connection_unavailable");
          const reviewed = state.assignments.find(
            (row: J) => row.assignment.provider === provider,
          )?.assignment;
          setActivation("prepare");
          const result = await persistent.executeTaskActivation(async (controller, api, assert) => {
            const slotPromise = api(
              `/api/v3/provider-connections/${selected.vaultId}/${provider}`,
            ).then(
              (value) => ({ ok: true as const, value }),
              (error) => ({ ok: false as const, error }),
            );
            await controller.approveTask(view.connection, selected, {
              state,
              previous,
              packet: model.selectedPacket ?? undefined,
              beforePublish: async (packet, context, reviewedAuthority) => {
                assert();
                assertScope();
                const loadSlot = async () => {
                  const prefetched = await slotPromise;
                  if (!prefetched.ok) throw prefetched.error;
                  return prefetched.value;
                };
                const willAssign =
                  packet.kind !== "no_change" ||
                  !reviewed ||
                  reviewed.status !== "active" ||
                  reviewed.credential.connectionId !== view.connection.connectionId ||
                  reviewed.ruleVersion !== state.rules?.definition.ruleVersion;
                const [current, prefetchedSlot] = await Promise.all([
                  center.api(center.base(selected.taskId)),
                  willAssign ? loadSlot() : null,
                ]);
                const verified = await workspace.verifyTaskCenterState(current);
                assert();
                assertScope();
                const assigned = verified.assignments.find(
                  ({ assignment }: J) => assignment.provider === provider,
                );
                if (
                  state.taskVersion !== verified.taskVersion ||
                  state.executionEpoch !== verified.executionEpoch ||
                  state.rules?.definition.definitionVersion !==
                    verified.rules?.definition.definitionVersion ||
                  reviewed?.assignmentId !== assigned?.assignment.assignmentId ||
                  reviewed?.assignmentVersion !== assigned?.assignment.assignmentVersion ||
                  (assigned?.assignment.credential.connectionId === view.connection.connectionId &&
                    (assigned.authority?.fingerprint ?? null) !==
                      (reviewedAuthority?.fingerprint ?? null))
                )
                  throw Error("version_conflict");
                const fingerprint =
                  packet.kind === "no_change" ? packet.authority.fingerprint : packet.fingerprint;
                if (packet.kind === "no_change") {
                  const credential = view.credential?.reference;
                  if (
                    credential &&
                    verified.assignments.some(
                      ({ assignment, plan }: J) =>
                        plan?.currentAssignment === true &&
                        assignment.status === "active" &&
                        assignment.provider === provider &&
                        ["taskVersion", "executionEpoch", "ruleVersion", "lifecycleEpoch"].every(
                          (key) => assignment[key] === verified.rules.definition[key],
                        ) &&
                        assignment.authorityFingerprint === fingerprint &&
                        Object.keys(credential).every(
                          (key) => credential[key] === assignment.credential[key],
                        ),
                    )
                  )
                    return;
                }
                const slot = prefetchedSlot ?? (await loadSlot());
                assert();
                assertScope();
                if (
                  !slot.slot?.currentCredential ||
                  slot.slot.currentCredential.connectionId !== view.connection.connectionId
                )
                  throw Error("connection_unavailable");
                await center.command(
                  selected.taskId,
                  "set_assignment",
                  {
                    slot: slot.slot,
                    identityState: context.identityState,
                    authorityFingerprint: fingerprint,
                  },
                  current,
                  false,
                );
                assert();
                assertScope();
              },
            });
            return true;
          });
          if (result !== true) throw Error("task_activation_unconfirmed");
        }
        assertScope();
        await (
          center.load as (
            task: string,
            force?: boolean,
            preferCombined?: boolean,
          ) => Promise<unknown>
        )(selected.taskId, true, true);
      }
      if (live.current.scope === snapshot) {
        setMode("browse");
        setTab("overview");
      }
    } catch (e) {
      if (live.current.scope === snapshot)
        setLocalError(e instanceof Error ? e.message : "task_activation_unconfirmed");
    } finally {
      if (live.current.scope === snapshot) {
        setActivation(null);
        setLocalBusy(false);
      }
    }
  };
  useEffect(() => {
    if (
      finishing.current &&
      !model.busy &&
      !model.dirty &&
      !model.pending &&
      selected &&
      mode === "edit"
    ) {
      finishing.current = false;
      void configure();
    }
  }, [model.busy, model.dirty, model.pending, selected?.taskId, selected?.taskVersion]);
  const next = () => {
    if (step === 1) {
      if (!form?.name.trim() || !form.goal.trim()) {
        setLocalError("validation_failed");
        return;
      }
      setStep(2);
      setLocalError("");
      return;
    }
    if (scheduled && center.enabled) {
      try {
        new Intl.DateTimeFormat("en", { timeZone: schedule.timeZone });
        if (
          !/^([01]\d|2[0-3]):[0-5]\d$/.test(schedule.localTime) ||
          (schedule.frequency === "weekly" && !schedule.days.length)
        )
          throw Error();
      } catch {
        setLocalError("invalid_schedule");
        return;
      }
    }
    setStep(3);
    setLocalError("");
    if (model.dirty) void model.save(false);
  };
  // Exiting an unchanged review is a local action. A changed head, unresolved
  // assignment or interrupted save still needs the normal activation path.
  const unchanged = Boolean(
    mode === "edit" &&
    selected?.status === "active" &&
    record &&
    record === openedRecord.current &&
    record.taskId === task &&
    savedRules &&
    savedRules.taskVersion === selected.taskVersion &&
    savedRules.executionEpoch === selected.executionEpoch &&
    !model.dirty &&
    !model.pending &&
    !center.pending &&
    !model.pendingOperations.some((op) => op.taskId === task) &&
    !model.drafts.some((draft) => draft.taskId === task) &&
    !localError &&
    !model.error &&
    !center.error &&
    center.executors.status === "ready" &&
    !removals.current.size &&
    JSON.stringify(scheduled ? schedule : null) === JSON.stringify(savedSchedule) &&
    assignments.filter((row) => row.assignment.status === "active").length === providers.length &&
    providers.every((provider) => {
      const row = currentAssignments.find((entry) => entry.assignment.provider === provider);
      const view = available.find((entry) => entry.connection.provider === provider);
      const credential = view?.credential?.reference;
      return (
        row &&
        credential &&
        !view.pending &&
        !view.error &&
        row.authority?.fingerprint &&
        row.authority?.fingerprint === row.assignment.authorityFingerprint &&
        Object.entries(credential).every(([key, value]) => row.assignment.credential[key] === value)
      );
    }),
  );
  const confirm = async () => {
    if (unchanged) {
      const reviewed = live.current;
      setLocalBusy(true);
      try {
        const pending = await Promise.all(
          providers.map((provider) => {
            const { connectionId, clientId } = available.find(
              (v) => v.connection.provider === provider,
            )!.connection;
            return workspace.loadPersistentPending({ connectionId, clientId });
          }),
        );
        if (reviewed.scope !== live.current.scope || reviewed.task !== live.current.task) return;
        if (!pending.some(Boolean)) {
          setTab("overview");
          setMode("browse");
          return;
        }
      } catch {
        if (reviewed.scope === live.current.scope && reviewed.task === live.current.task)
          setLocalError("request_failed");
        return;
      } finally {
        if (reviewed.scope === live.current.scope && reviewed.task === live.current.task)
          setLocalBusy(false);
      }
    }
    if (model.dirty) {
      creatingNew.current = !selected;
      finishing.current = true;
      void model.save(true);
    } else {
      creatingNew.current = false;
      void configure();
    }
  };
  const run = async () => {
    if (!task || busy || !canStartRun || !chosenAgentsCurrent) return;
    setChoosingRun(false);
    try {
      const confirmed = await center.command(task, "manual_intent", runAgents);
      if (confirmed?.taskId === task) showProgress(confirmed.requestId);
    } catch {
      // The command exposes preflight errors and recoverable submissions in the task overview.
    }
  };
  const remove = async () => {
    if (!selected) return;
    setLocalBusy(true);
    try {
      const state = await center.api(center.base(selected.taskId));
      if (!state.rules) await center.command(selected.taskId, "set_rules", null, state);
      await center.command(selected.taskId, "trash");
      setDeleting(false);
      setProgress(null);
      await model.discardDraft();
      await model.reloadTasks();
      setMode("browse");
      window.dispatchEvent(
        new CustomEvent("folioview-task-lifecycle", {
          detail: {
            taskId: selected.taskId,
            vaultId: workspace.vault!.vaultId,
            rootKeyId: workspace.vault!.rootKeyId,
            action: "trash",
          },
        }),
      );
    } catch (e) {
      setLocalError(e instanceof Error ? e.message : "request_failed");
    } finally {
      setLocalBusy(false);
    }
  };
  const purge = async () => {
    const review = purgeReview;
    if (!review || live.current.scope !== review.scope || busy) return;
    setLocalBusy(true);
    setLocalError("");
    try {
      const message = await center.purgeTrashTask(review.row, review.scope);
      if (live.current.scope !== review.scope) return;
      setPurgeNotice({ scope: review.scope, message });
      setPurgeReview(null);
      window.dispatchEvent(
        new CustomEvent("folioview-task-lifecycle", {
          detail: {
            taskId: review.row.taskId,
            vaultId: workspace.vault!.vaultId,
            rootKeyId: workspace.vault!.rootKeyId,
            action: "trash",
          },
        }),
      );
      await center.trashList();
    } catch (e) {
      if (live.current.scope === review.scope) {
        setLocalError(e instanceof Error ? e.message : "request_failed");
        if (e instanceof Error && e.message === "version_conflict") {
          setPurgeReview(null);
          await center.trashList();
        }
      }
    } finally {
      if (live.current.scope === review.scope) setLocalBusy(false);
    }
  };
  const muse = currentAssignments.find((row) => row.assignment.provider === "muse")?.assignment;
  const waitingForMuse = (request?: J | null) =>
    Boolean(
      muse &&
      request?.snapshot?.executors?.some(
        (e: J) =>
          e.assignmentId === muse.assignmentId &&
          e.assignmentVersion === muse.assignmentVersion &&
          e.stage === "waiting",
      ),
    );
  const manualPrompt = (requestId: string) =>
    t("museManualPrompt", { task: task!, request: requestId });
  const prepareMuseRun = async () => {
    if (!task || !muse || busy || !canStartRun) return;
    try {
      const confirmed = await center.command(task, "manual_intent", [muse.assignmentId]);
      if (confirmed?.taskId === task) showProgress(confirmed.requestId);
    } catch {
      // Submission and recovery errors are shown by the task center.
    }
  };
  const failure = localError || center.error || model.error;
  const failureLabel = failure
    ? t.has(`errors.${failure}`)
      ? t(`errors.${failure}`)
      : t("errors.request_failed")
    : "";
  const modeLabel = scheduled ? t("scheduled") : t("manual");
  const formatSchedule = (rule: Schedule | null) =>
    rule
      ? `${rule.frequency === "weekly" ? rule.days.map((d) => t(`days.${d}`)).join("、") : t("daily")} ${rule.localTime} · ${rule.timeZone}`
      : t("manual");
  const nextPreview =
    savedSchedule && (hasReportedPlan || directRun.length > 0)
      ? nextCenterOccurrence(savedSchedule)
      : null;
  const home =
    mode === "browse" &&
    !selected &&
    !form &&
    !navigating &&
    !resultsFocusKey &&
    !(request && request.owner === workspace.owner);
  const expectedScope = `${workspace.owner}:${workspace.vault?.vaultId}:${workspace.vaultGeneration}`;
  const capabilityFailed = center.capabilityState === "error";
  const retryOverviewSections = () => {
    if (capabilityFailed) center.retryCapabilities();
    if (resultState?.error) void resultState.reload();
  };
  const listState =
    !workspace.authenticated ||
    workspace.phase !== "unlocked" ||
    workspace.needsDeviceApproval ||
    !model.unlocked ||
    model.owner !== workspace.owner ||
    model.privateScope !== expectedScope ||
    resultState?.scope !== expectedScope
      ? "locked"
      : model.listError ||
          failure ||
          resultState.error ||
          center.capabilityState === "error" ||
          model.items.some((item) => model.nameErrors[item.taskId]) ||
          (resultState.ready && resultState.partial && !resultState.loading)
        ? "error"
        : !active ||
            busy ||
            center.capabilityState !== "ready" ||
            resultState.busy ||
            model.loading ||
            !model.listReady ||
            !resultState.ready ||
            !resultState.complete ||
            resultState.loading ||
            resultState.partial ||
            model.items.some((item) => !model.taskNames[item.taskId])
          ? "loading"
          : "ready";
  return (
    <section
      className={styles.panel}
      aria-labelledby="task-center-title"
      data-load-scope={home ? "task-list" : undefined}
      data-load-state={home ? listState : undefined}
      aria-busy={
        home
          ? listState !== "locked" &&
            Boolean(
              model.loading ||
              center.capabilityState === "loading" ||
              resultState?.loading ||
              (!model.listReady && !model.listError) ||
              model.items.some(
                (item) => !model.taskNames[item.taskId] && !model.nameErrors[item.taskId],
              ),
            )
          : undefined
      }
    >
      <header className={styles.heading}>
        <h1 id="task-center-title">{t("title")}</h1>
        <div className={styles.actions}>
          <button
            className={styles.textButton}
            disabled={busy}
            onClick={() => {
              if (mode === "trash") void center.trashList();
              else {
                retryOverviewSections();
                void model.reload();
              }
            }}
          >
            {t("refresh")}
          </button>
          <button
            className={styles.textButton}
            disabled={busy || !center.enabled || model.dirty}
            onClick={() => {
              setMode("trash");
              void center.trashList();
            }}
          >
            {t("trash")}
          </button>
          <button
            className={styles.primary}
            disabled={busy || !model.canWrite || model.dirty || Boolean(model.pending)}
            onClick={() => start()}
          >
            {t("new")}
          </button>
        </div>
      </header>
      {resultState?.retiredReportLink && (
        <div className={styles.notice} role="status">
          {t("retiredReportLink")}
        </div>
      )}
      {failureLabel && (
        <InlineError
          message={failureLabel}
          onRetry={() => {
            setLocalError("");
            if (failure === "task_activation_unconfirmed") void configure();
            else if (failure === "manual_not_sent" && canStartRun) setChoosingRun(true);
            else if (task) void center.load(task, true);
            else void model.reload();
          }}
          retryLabel={t(failure === "task_activation_unconfirmed" ? "continueActivation" : "retry")}
        />
      )}
      {model.catalogueError && request && !form && (
        <InlineError
          message={t("resourceCatalogueFailed")}
          retryLabel={t("retry")}
          onRetry={() => void model.reloadCatalogue()}
        />
      )}
      {request && !model.form && model.catalogueLoading && (
        <LoadingIndicator busy hasContent={false} label={t("loading")} />
      )}
      {center.pending?.action === "manual_intent" && center.busy ? (
        <div className={styles.notice} role="status">
          {t("manualProcessing")}
        </div>
      ) : (
        !center.busy &&
        center.pending && (
          <div className={styles.notice} role="status">
            <span>
              {t(
                center.pending.action === "manual_intent" ? "manualReceiptPending" : "unknownSave",
              )}
            </span>
            <button
              onClick={() => {
                if (localError === "operation_pending") setLocalError("");
                void center.recover(center.pending!.taskId);
              }}
              disabled={busy}
            >
              {t("checkSave")}
            </button>
            <button
              onClick={() => void center.recover(center.pending!.taskId, true)}
              disabled={busy}
            >
              {t("retryOriginal")}
            </button>
            <button
              onClick={() => void center.recover(center.pending!.taskId, false, true)}
              disabled={busy}
            >
              {t("abandonSave")}
            </button>
          </div>
        )
      )}
      {recoveryOperations.length > 0 && (
        <div className={styles.notice}>
          <span>{t("unknownSave")}</span>
          {recoveryOperations.map((p) => (
            <button
              key={p.operationId}
              disabled={busy}
              onClick={() => void model.recoverPending(p.taskId)}
            >
              {t("checkSave")}
            </button>
          ))}
          {recoveryOperations.some((p) => p.operationId === model.pending?.operationId) && (
            <button disabled={busy} onClick={() => void model.resendPending()}>
              {t("retryOriginal")}
            </button>
          )}
        </div>
      )}
      {model.drafts.length > 0 && !model.dirty && (
        <details className={styles.drafts}>
          <summary>{t("drafts")}</summary>
          {model.drafts.map((d, i) => (
            <button
              key={d.slot}
              disabled={busy}
              onClick={() => {
                removals.current.clear();
                void model.restoreDraft(d.slot);
                setMode("edit");
                setStep(1);
              }}
            >
              {d.slot === "new"
                ? t("newDraft")
                : (model.taskNames[d.taskId] ?? t("savedDraft", { number: i + 1 }))}
            </button>
          ))}
        </details>
      )}
      {mode === "trash" ? (
        <div className={styles.detail}>
          <div className={styles.heading}>
            <h2>{t("trash")}</h2>
            <button onClick={() => setMode("browse")}>{t("back")}</button>
          </div>
          <LoadingIndicator
            busy={center.loading}
            hasContent={center.trash.length > 0}
            label={t("loading")}
          />
          {purgeNotice?.scope === center.scope && purgeNotice && (
            <p className={styles.notice} role="status">
              {t(purgeNotice.message)}
            </p>
          )}
          {!center.loading && !center.trash.length && (
            <p className={styles.empty}>{t("trashEmpty")}</p>
          )}
          {center.trash.map((r: J) => (
            <div key={r.taskId} className={styles.trashRow}>
              <strong>{r.title ?? t("deletedTask")}</strong>
              <span>{r.canRestore ? t("recoverable") : t("expired")}</span>
              <button
                disabled={busy || !r.canRestore}
                onClick={() => {
                  void center
                    .command(r.taskId, "restore")
                    .then(() =>
                      Promise.all([center.trashList(), model.reloadTasks()]).then(() =>
                        window.dispatchEvent(
                          new CustomEvent("folioview-task-lifecycle", {
                            detail: {
                              taskId: r.taskId,
                              vaultId: workspace.vault!.vaultId,
                              rootKeyId: workspace.vault!.rootKeyId,
                              action: "restore",
                            },
                          }),
                        ),
                      ),
                    )
                    .catch(() => {});
                }}
              >
                {t("restore")}
              </button>
              {r.canRestore && r.title && (
                <button
                  className={styles.danger}
                  disabled={busy || !model.canWrite || !center.scope}
                  onClick={() => {
                    if (center.scope) {
                      setPurgeNotice(null);
                      setLocalError("");
                      setPurgeReview({ scope: center.scope, row: r });
                    }
                  }}
                >
                  {t("purge")}
                </button>
              )}
            </div>
          ))}
          {center.trashCursor && (
            <button disabled={center.loading} onClick={() => void center.trashList(true)}>
              {t("loadMore")}
            </button>
          )}
        </div>
      ) : (
        <div className={styles.layout}>
          <aside className={styles.list} aria-label={t("taskList")}>
            <LoadingIndicator
              busy={model.loading}
              hasContent={model.items.length > 0}
              label={t("loading")}
            />
            {(model.listError || capabilityFailed) && (
              <InlineError
                message={t(
                  model.listError === "request_timeout"
                    ? "listTimeout"
                    : model.listError
                      ? "listFailed"
                      : "capabilitiesFailed",
                )}
                retryLabel={t("retry")}
                onRetry={() => {
                  if (model.listError) void model.reloadTasks();
                  retryOverviewSections();
                }}
              />
            )}
            {model.listReady && !model.listError && !model.loading && !model.items.length && (
              <p className={styles.empty}>{t("noTasks")}</p>
            )}
            {model.items.map((item) => {
              const active = (center.manual[item.taskId] ?? []).some(
                  (r) => r.aggregate?.hasActiveExecutors,
                ),
                unread = unreadCounts[item.taskId] ?? 0;
              return (
                <div
                  key={item.taskId}
                  className={styles.taskRow}
                  data-selected={item.taskId === task}
                >
                  {unread > 0 && (
                    <span
                      className={styles.badge}
                      aria-label={t(unreadPartial ? "unreadAtLeast" : "unread", { count: unread })}
                    >
                      {unread > 99 ? "99+" : unreadPartial ? `${unread}+` : unread}
                    </span>
                  )}
                  <button
                    className={styles.taskButton}
                    disabled={center.busy || localBusy || model.dirty || Boolean(model.pending)}
                    onClick={() => {
                      setMode("browse");
                      setTab("overview");
                      setLocalError("");
                      void model.openTask(item.taskId);
                    }}
                  >
                    <span className={styles.taskTitle}>
                      {model.taskNames[item.taskId] ??
                        (model.nameErrors[item.taskId] ? (
                          t("nameUnavailable")
                        ) : (
                          <span className={styles.nameSkeleton} aria-label={t("loadingName")} />
                        ))}
                      {active && <TaskRunningMark label={t("running")} />}
                    </span>
                    <small>{t(`statuses.${item.status}`)}</small>
                  </button>
                  {model.nameErrors[item.taskId] && (
                    <button
                      className={styles.retryName}
                      onClick={() => model.retryTaskName(item.taskId)}
                    >
                      {t("retry")}
                    </button>
                  )}
                </div>
              );
            })}
          </aside>
          <div className={styles.detail}>
            {mode === "edit" && form ? (
              <div key={`edit-${step}`} className={styles.transition}>
                <div className={styles.heading}>
                  <h2>{selected ? t("edit") : t("new")}</h2>
                  <span className={styles.step}>{t("step", { step })}</span>
                </div>
                <ol className={styles.steps}>
                  {[1, 2, 3].map((n) => (
                    <li key={n} data-current={step === n}>
                      {t(`steps.${n}`)}
                    </li>
                  ))}
                </ol>
                {step === 1 ? (
                  <div className={styles.form}>
                    <label>
                      {t("name")}
                      <input
                        autoFocus
                        maxLength={80}
                        value={form.name}
                        onChange={(e) => model.setForm({ ...form, name: e.target.value })}
                      />
                    </label>
                    <label>
                      {t("goal")}
                      <textarea
                        rows={5}
                        maxLength={2000}
                        value={form.goal}
                        onChange={(e) => model.setForm({ ...form, goal: e.target.value })}
                      />
                    </label>
                    <details className={styles.advancedOptions}>
                      <summary>{t("advanced")}</summary>
                      <label>
                        {t("reportLanguage")}
                        <select
                          value={form.outputSpec.language}
                          onChange={(e) =>
                            model.setForm({
                              ...form,
                              outputSpec: {
                                ...form.outputSpec,
                                language: e.target.value as "en" | "zh",
                              },
                            })
                          }
                        >
                          <option value="en">English</option>
                          <option value="zh">中文</option>
                        </select>
                      </label>
                    </details>
                  </div>
                ) : step === 2 ? (
                  <div className={styles.form}>
                    <fieldset>
                      <legend>{t("resources")}</legend>
                      {model.catalogueError && (
                        <InlineError
                          message={t("resourceCatalogueFailed")}
                          retryLabel={t("retry")}
                          onRetry={() => void model.reloadCatalogue()}
                        />
                      )}
                      {model.catalogueLoading && (
                        <LoadingIndicator
                          busy
                          hasContent={model.catalogue.length > 0}
                          label={t("loading")}
                        />
                      )}{" "}
                      {!model.catalogueLoading &&
                        !model.catalogueError &&
                        model.catalogue.some(
                          (o) =>
                            ["partial", "unavailable"].includes(o.groupStatus) ||
                            o.state === "unavailable",
                        ) && (
                          <InlineError
                            message={t("resourceCataloguePartial")}
                            retryLabel={t("retry")}
                            onRetry={() => void model.reloadCatalogue()}
                          />
                        )}
                      {model.catalogue.map((o, i) => {
                        const binding = o.binding;
                        // A display reference identifies a retained choice, never a new grant.
                        const ref = o.ref ?? binding?.ref;
                        const disabled = Boolean(
                          model.catalogueLoading ||
                          model.catalogueError ||
                          !binding ||
                          !o.selectable,
                        );
                        return (
                          <label className={styles.check} key={o.key}>
                            <input
                              type="checkbox"
                              disabled={disabled}
                              checked={Boolean(
                                ref &&
                                model.bindings.some((b) => bindingKey(b) === bindingKey({ ref })),
                              )}
                              onChange={(e) => {
                                if (disabled || !binding) return;
                                model.setBindings(
                                  e.target.checked
                                    ? [...model.bindings, binding]
                                    : model.bindings.filter(
                                        (b) => bindingKey(b) !== bindingKey(binding),
                                      ),
                                );
                              }}
                            />
                            {t(`kinds.${o.kind}`)}
                            {model.catalogue.filter((x) => x.kind === o.kind).length > 1
                              ? ` ${i + 1}`
                              : ""}
                            {!binding || !o.selectable ? (
                              <small>{t("resourceNotSelectable")}</small>
                            ) : null}
                          </label>
                        );
                      })}
                    </fieldset>
                    <fieldset>
                      <legend>{t("executors")}</legend>
                      {available.map((v) => (
                        <label className={styles.check} key={v.connection.provider}>
                          <input
                            type="checkbox"
                            disabled={!center.enabled || !model.bindings.length}
                            checked={providers.includes(v.connection.provider)}
                            onChange={(e) => {
                              const checked = e.target.checked;
                              const row = assignments.find(
                                ({ assignment }) =>
                                  assignment.status === "active" &&
                                  assignment.provider === v.connection.provider,
                              );
                              if (row) {
                                const { assignmentId, assignmentVersion } = row.assignment;
                                if (checked) removals.current.delete(assignmentId);
                                else removals.current.set(assignmentId, assignmentVersion);
                              }
                              setProviders((p) =>
                                checked
                                  ? [...p, v.connection.provider]
                                  : p.filter((x) => x !== v.connection.provider),
                              );
                            }}
                          />
                          {providerName(v.connection.provider)}
                        </label>
                      ))}
                      {providers.includes("muse") && (
                        <p className={styles.hint}>{t("museSaveHint")}</p>
                      )}
                      {persistent?.loadError ? (
                        <InlineError
                          message={t("errors.request_failed")}
                          retryLabel={t("retry")}
                          onRetry={() => void persistent.reload()}
                        />
                      ) : persistent && !persistent.loaded ? (
                        <LoadingIndicator busy hasContent label={t("loading")} />
                      ) : (
                        (!available.length || !center.enabled) && (
                          <a
                            href="/agents"
                            onClick={(e) => {
                              if (onNavigate) {
                                e.preventDefault();
                                onNavigate("agents");
                              }
                            }}
                          >
                            {t("manageAgents")}
                          </a>
                        )
                      )}
                    </fieldset>
                    <fieldset>
                      <legend>{t("runMode")}</legend>
                      <div className={styles.segment}>
                        <button
                          type="button"
                          aria-pressed={!scheduled}
                          disabled={!center.enabled}
                          onClick={() => setScheduled(false)}
                        >
                          {t("manual")}
                        </button>
                        <button
                          type="button"
                          aria-pressed={scheduled}
                          disabled={!center.enabled}
                          onClick={() => setScheduled(true)}
                        >
                          {t("scheduled")}
                        </button>
                      </div>
                      {scheduled && (
                        <div className={styles.schedule}>
                          <label>
                            {t("frequency")}
                            <select
                              disabled={!center.enabled}
                              value={schedule.frequency}
                              onChange={(e) =>
                                setSchedule((s) => ({
                                  ...s,
                                  frequency: e.target.value as "daily" | "weekly",
                                  days: [],
                                }))
                              }
                            >
                              <option value="daily">{t("daily")}</option>
                              <option value="weekly">{t("weekly")}</option>
                            </select>
                          </label>
                          {schedule.frequency === "weekly" && (
                            <div className={styles.days}>
                              {[1, 2, 3, 4, 5, 6, 7].map((n) => (
                                <label key={n}>
                                  <input
                                    type="checkbox"
                                    disabled={!center.enabled}
                                    checked={schedule.days.includes(n)}
                                    onChange={(e) =>
                                      setSchedule((s) => ({
                                        ...s,
                                        days: (e.target.checked
                                          ? [...s.days, n]
                                          : s.days.filter((d) => d !== n)
                                        ).sort((a, b) => a - b),
                                      }))
                                    }
                                  />
                                  {t(`days.${n}`)}
                                </label>
                              ))}
                            </div>
                          )}
                          <label>
                            {t("time")}
                            <input
                              disabled={!center.enabled}
                              type="time"
                              required
                              value={schedule.localTime}
                              onChange={(e) =>
                                setSchedule((s) => ({ ...s, localTime: e.target.value }))
                              }
                            />
                          </label>
                          <label>
                            {t("timeZone")}
                            <input
                              disabled={!center.enabled}
                              required
                              list="task-time-zones"
                              value={schedule.timeZone}
                              onChange={(e) =>
                                setSchedule((s) => ({ ...s, timeZone: e.target.value }))
                              }
                            />
                            <datalist id="task-time-zones">
                              {[
                                "America/Toronto",
                                "America/New_York",
                                "America/Los_Angeles",
                                "Europe/London",
                                "Asia/Shanghai",
                                "Asia/Tokyo",
                                "UTC",
                              ].map((z) => (
                                <option key={z} value={z} />
                              ))}
                            </datalist>
                          </label>
                        </div>
                      )}
                    </fieldset>
                  </div>
                ) : (
                  <div className={styles.review}>
                    <h3>{form.name}</h3>
                    <p>{form.goal}</p>
                    <dl>
                      <dt>{t("resources")}</dt>
                      <dd>
                        {model.bindings.map((b) => t(`kinds.${b.ref.kind}`)).join("、") ||
                          t("none")}
                      </dd>
                      <dt>{t("executors")}</dt>
                      <dd>{providers.map(providerName).join("、") || t("noExecutor")}</dd>
                      <dt>{t("runMode")}</dt>
                      <dd>{formatSchedule(scheduled ? schedule : null)}</dd>
                    </dl>
                    {model.preview && !model.preview.valid && (
                      <InlineError message={t("errors.validation_failed")} />
                    )}
                  </div>
                )}
                <footer className={styles.footer}>
                  {step === 3 && unchanged && providers.length > 0 && (
                    <button disabled={busy} onClick={() => void configure()}>
                      {t("checkExecutorSetup")}
                    </button>
                  )}
                  <button
                    disabled={busy}
                    onClick={() => {
                      reopen.current = task ?? null;
                      finishing.current = false;
                      void model.discardDraft();
                      setMode("browse");
                    }}
                  >
                    {t("cancel")}
                  </button>
                  {step > 1 && (
                    <button disabled={busy} onClick={() => setStep((n) => n - 1)}>
                      {t("back")}
                    </button>
                  )}
                  <button
                    className={styles.primary}
                    disabled={
                      busy ||
                      Boolean(model.pending) ||
                      (step === 3 &&
                        Boolean(center.pending || (model.dirty && !model.confirmation)))
                    }
                    onClick={step === 3 ? confirm : next}
                  >
                    {activation
                      ? t(activation === "schedule" ? "settingSchedule" : "preparingExecutor")
                      : busy
                        ? t("saving")
                        : step === 3
                          ? t(
                              localError === "task_activation_unconfirmed"
                                ? "continueActivation"
                                : unchanged
                                  ? "done"
                                  : "confirm",
                            )
                          : t("next")}
                  </button>
                </footer>
              </div>
            ) : selected && form ? (
              <>
                <div className={styles.heading}>
                  <h2 className={styles.taskHeading}>
                    {form.name}
                    {running && <TaskRunningMark label={t("running")} />}
                  </h2>
                </div>
                <div className={styles.tabs} role="tablist" aria-label={t("taskViews")}>
                  <button
                    role="tab"
                    aria-selected={tab === "overview"}
                    onClick={() => setTab("overview")}
                  >
                    {t("overview")}
                  </button>
                  <button
                    role="tab"
                    aria-selected={tab === "results"}
                    onClick={() => {
                      if (results) setTab("results");
                      else onNavigate?.("inbox");
                    }}
                  >
                    {t("results")}
                    {(unreadCounts[selected.taskId] ?? 0) > 0 && (
                      <span className={styles.badge}>
                        {unreadPartial
                          ? `${unreadCounts[selected.taskId]}+`
                          : unreadCounts[selected.taskId]}
                      </span>
                    )}
                  </button>
                  <button
                    role="tab"
                    aria-selected={false}
                    disabled={
                      !writable ||
                      busy ||
                      center.loading ||
                      (center.enabled && (!record || center.executors.status !== "ready"))
                    }
                    onClick={() => {
                      openedRecord.current = record;
                      removals.current.clear();
                      setProviders(center.executors.providers);
                      setMode("edit");
                      setStep(1);
                    }}
                  >
                    {t("settings")}
                  </button>
                </div>
                {tab === "results" ? (
                  results
                ) : (
                  <div className={styles.transition} key="overview">
                    <p className={styles.goal}>{form.goal}</p>
                    <dl>
                      <dt>{t("resources")}</dt>
                      <dd>
                        {model.bindings.map((b) => t(`kinds.${b.ref.kind}`)).join("、") ||
                          t("none")}
                      </dd>
                      <dt>{t("executors")}</dt>
                      <dd>
                        {center.executors.status === "loading" ? (
                          <LoadingIndicator busy hasContent label={t("loading")} />
                        ) : center.executors.status === "error" ? (
                          <InlineError
                            message={t("errors.request_failed")}
                            onRetry={center.retryExecutors}
                            retryLabel={t("retry")}
                          />
                        ) : (
                          center.executors.providers.map(providerName).join("、") || t("noExecutor")
                        )}
                      </dd>
                      <dt>{t("runMode")}</dt>
                      <dd>
                        {formatSchedule(savedSchedule)}
                        {savedSchedule && (
                          <small className={styles.hint}>
                            {directRun.length
                              ? t("workSchedule")
                              : hasReportedPlan
                                ? t("agentReportedPlan")
                                : t("planUnconfirmed")}
                          </small>
                        )}
                        {savedSchedule && nextPreview && (
                          <small className={styles.hint}>
                            {t("schedulePreview", {
                              date: new Intl.DateTimeFormat(locale, {
                                dateStyle: "medium",
                                timeStyle: "short",
                                timeZone: savedSchedule.timeZone,
                              }).format(new Date(nextPreview)),
                            })}
                          </small>
                        )}
                      </dd>
                    </dl>
                    {task && muse && center.enabled && writable && selected.status === "active" && (
                      <section
                        className={styles.museInstructions}
                        aria-label={t("museInstructions")}
                      >
                        <h3>{t("museInstructions")}</h3>
                        <p>{t("museSendHint")}</p>
                        {waitingForMuse(currentRequest) ? (
                          <MusePrompt
                            key={currentRequest!.snapshot.requestId + locale}
                            label={t("manualInstruction")}
                            text={manualPrompt(currentRequest!.snapshot.requestId)}
                          />
                        ) : (
                          <div>
                            <button
                              disabled={busy || !canStartRun}
                              onClick={() => void prepareMuseRun()}
                            >
                              {t("prepareManualPrompt")}
                            </button>
                          </div>
                        )}
                        {savedRules?.schedule && savedSchedule ? (
                          <MusePrompt
                            key={task + JSON.stringify(savedSchedule) + locale}
                            label={t("scheduleInstruction")}
                            text={t("museSchedulePrompt", {
                              task,
                              schedule: formatSchedule(savedSchedule),
                            })}
                          />
                        ) : (
                          <small>{t("museSetSchedule")}</small>
                        )}
                      </section>
                    )}
                    {center.runState === "error" && (
                      <InlineError
                        message={t("runStatusFailed")}
                        retryLabel={t("retry")}
                        onRetry={center.retryRunState}
                      />
                    )}
                    {currentRequest && !running && (
                      <p className={styles.hint}>
                        {t("lastRun", {
                          state: t.has(`stages.${currentRequest.aggregate.state}`)
                            ? t(`stages.${currentRequest.aggregate.state}`)
                            : t("stages.awaiting_confirmation"),
                        })}{" "}
                        <button
                          className={styles.textButton}
                          onClick={() => showProgress(currentRequest.snapshot?.requestId)}
                        >
                          {t("viewProgress")}
                        </button>
                      </p>
                    )}
                    {center.capabilityState === "ready" && !center.enabled && (
                      <p className={styles.hint}>{t("runNotEnabled")}</p>
                    )}
                    {chatgpt && work.state !== "ready" && (
                      <p className={styles.hint} role="status">
                        {t(`workStatus.${work.state}`)}{" "}
                        {work.state === "needs_subscription" && (
                          <button
                            className={styles.textButton}
                            onClick={() => onNavigate?.("agents")}
                          >
                            {t("workSetup")}
                          </button>
                        )}
                        {work.state === "error" && (
                          <button className={styles.textButton} onClick={work.refresh}>
                            {t("retry")}
                          </button>
                        )}
                      </p>
                    )}
                    <footer className={styles.footer}>
                      <button
                        className={styles.textButton}
                        disabled={busy || !center.enabled}
                        onClick={() => setDeleting(true)}
                      >
                        {t("delete")}
                      </button>
                      {(!muse || currentAssignments.length > 1 || running) && (
                        <button
                          className={styles.primary}
                          aria-busy={!running && center.runState === "loading"}
                          disabled={
                            busy ||
                            !center.enabled ||
                            !writable ||
                            selected.status !== "active" ||
                            (!running && (!canStartRun || directRun.length === 0))
                          }
                          onClick={() => {
                            if (running) showProgress(currentRequest?.snapshot?.requestId);
                            else {
                              setRunAgents(directRun.map((a) => a.assignment.assignmentId));
                              setChoosingRun(true);
                            }
                          }}
                        >
                          {running ? t("viewProgress") : t("requestRun")}
                        </button>
                      )}
                    </footer>
                  </div>
                )}
              </>
            ) : (
              <div className={styles.empty}>
                <LoadingIndicator busy={model.busy} hasContent={false} label={t("loading")} />
                {!model.busy && (
                  <>
                    <h2>{t("selectTask")}</h2>
                    <p>{t("selectTaskHint")}</p>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      )}
      <ReportDialog
        id="task-run-choice"
        identity={`${center.scope}:${task}:choose`}
        open={choosingRun && Boolean(center.scope) && Boolean(task)}
        title={t("requestRun")}
        closeLabel={t("close")}
        onClose={() => setChoosingRun(false)}
      >
        <div className={styles.form}>
          <p className={styles.hint}>{t("workRunHint")}</p>
          <fieldset>
            <legend>{t("executors")}</legend>
            {directRun.map((a) => (
              <label className={styles.check} key={a.assignment.assignmentId}>
                <input
                  type="checkbox"
                  checked={runAgents.includes(a.assignment.assignmentId)}
                  onChange={(e) =>
                    setRunAgents((v) =>
                      e.target.checked
                        ? [...v, a.assignment.assignmentId]
                        : v.filter((id) => id !== a.assignment.assignmentId),
                    )
                  }
                />
                {providerName(a.assignment.provider)}
              </label>
            ))}
          </fieldset>
          <button
            className={styles.primary}
            disabled={busy || !canStartRun || !chosenAgentsCurrent}
            onClick={() => void run()}
          >
            {t("requestRun")}
          </button>
        </div>
      </ReportDialog>
      <ReportDialog
        id="task-run-progress"
        identity={`${center.scope}:${task ?? ""}:${progress?.requestId ?? ""}`}
        open={active && Boolean(progressRequest)}
        title={t("progress")}
        closeLabel={t("close")}
        onClose={() => setProgress(null)}
      >
        <div className={styles.progress}>
          {progressRequest?.snapshot?.executors.map((e: J) => {
            const provider =
              assignments.find((a) => a.assignment.assignmentId === e.assignmentId)?.assignment
                .provider ?? "agent";
            return (
              <div className={styles.progressRow} key={e.assignmentId}>
                <strong>{providerName(provider)}</strong>
                <span>
                  {["waiting", "running"].includes(e.stage) && (
                    <TaskRunningMark label={t(`stages.${e.stage}`)} />
                  )}{" "}
                  {t(`stages.${e.stage}`)}
                </span>
                {provider === "muse" &&
                  e.stage === "waiting" &&
                  waitingForMuse(progressRequest) && (
                    <MusePrompt
                      key={progressRequest!.snapshot.requestId + locale}
                      label={t("manualInstruction")}
                      text={manualPrompt(progressRequest!.snapshot.requestId)}
                    />
                  )}
              </div>
            );
          })}
          {progressRequest &&
            task &&
            (progressRequest.aggregate?.hasActiveExecutors || progressRequest.canCancel) && (
              <div className={styles.progressActions}>
                {progressRequest.aggregate?.hasActiveExecutors && (
                  <button
                    type="button"
                    disabled={busy || center.refreshingManual}
                    onClick={() => void center.refreshManual?.(task)}
                  >
                    {t("refreshStatus")}
                  </button>
                )}
                {progressRequest.canCancel && (
                  <button
                    onClick={() => void center.cancel(task, progressRequest.snapshot.requestId)}
                  >
                    {t("cancelRun")}
                  </button>
                )}
              </div>
            )}
          <small>{t(waitingForMuse(progressRequest) ? "museSendHint" : "canLeave")}</small>
        </div>
      </ReportDialog>
      <ReportDialog
        id="purge-task"
        identity={`${center.scope}:${purgeReview?.row.taskId}:${purgeReview?.row.definition?.definitionVersion}:purge`}
        open={mode === "trash" && Boolean(purgeReview && purgeReview.scope === center.scope)}
        title={t("purge")}
        closeLabel={t("close")}
        onClose={() => {
          if (!busy) setPurgeReview(null);
        }}
      >
        {purgeReview && purgeReview.scope === center.scope && (
          <>
            <p>{t("purgeConfirm", { title: purgeReview.row.title })}</p>
            {localError && (
              <p role="alert">
                {t(
                  t.has(`errors.${localError}`) ? `errors.${localError}` : "errors.request_failed",
                )}
              </p>
            )}
            <div className={styles.footer}>
              <button disabled={busy} onClick={() => setPurgeReview(null)}>
                {t("cancel")}
              </button>
              <button className={styles.danger} disabled={busy} onClick={() => void purge()}>
                {t("purge")}
              </button>
            </div>
          </>
        )}
      </ReportDialog>
      <ReportDialog
        id="delete-task"
        identity={`${center.scope}:${task}:trash`}
        open={deleting && Boolean(center.scope) && Boolean(task)}
        title={t("delete")}
        closeLabel={t("close")}
        onClose={() => setDeleting(false)}
      >
        <p>{t("deleteConfirm")}</p>
        <div className={styles.footer}>
          <button onClick={() => setDeleting(false)}>{t("cancel")}</button>
          <button className={styles.danger} disabled={busy} onClick={() => void remove()}>
            {t("moveToTrash")}
          </button>
        </div>
      </ReportDialog>
    </section>
  );
}
