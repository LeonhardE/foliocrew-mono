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
import { providerGroups } from "@/lib/provider-groups";
import { isMobileClient, providerLinkTargetProps, providerOutboundUrl } from "@/lib/provider-links";
import type { ExecutionRoute, ProviderId } from "@/lib/connection-summary";
import {
  buildChatGptFreePacket,
  computeExecutorReadiness,
  defaultExecutionRoute,
  detectPendingConsent,
  effectiveGeminiTrialRemaining,
  isGeminiTrialBlocked,
  isGeminiTrialUnlimited,
  localizedPickupPhrase,
  needsScheduledByokRiskWarning,
  providerDisplayName,
  resolveAvailableRoutes,
  resolveDefaultModelId,
  resolveWakeCapability,
  summarizeScheduleReadiness,
  type ExecutorGroupView,
  type ExecutorReadinessItem,
  type ReadinessTone,
} from "@/lib/task-execution-helpers";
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
const providerName = providerDisplayName;
function PickupPhraseCard({
  provider,
  providerId,
  phrase,
  showOpenLink = false,
}: {
  provider: string;
  providerId?: string;
  phrase: string;
  showOpenLink?: boolean;
}) {
  const t = useTranslations("taskCenter");
  const mobileClient = isMobileClient();
  const [feedback, setFeedback] = useState<"copied" | "clipboard_unavailable" | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(phrase);
      setFeedback("copied");
    } catch {
      setFeedback("clipboard_unavailable");
    }
  };
  return (
    <div className={styles.pickupBox}>
      <strong>{t("pickupInstructionTitle")}</strong>
      <small>{t("pickupHint", { provider })}</small>
      <div className={styles.pickupRow}>
        <code>{phrase}</code>
        <button type="button" onClick={() => void copy()}>
          {t("copyPickupPhrase")}
        </button>
        {showOpenLink && providerId && ["claude", "chatgpt", "muse"].includes(providerId) && (
          <a
            className={styles.buttonLink}
            href={providerOutboundUrl(providerId, "chat", mobileClient)}
            {...providerLinkTargetProps(mobileClient)}
          >
            {t("openProviderAction", { provider })}
          </a>
        )}
        {feedback && (
          <small role="status">
            {t(feedback === "copied" ? "copied" : "errors.clipboard_unavailable")}
          </small>
        )}
      </div>
    </div>
  );
}
function MusePrompt({
  label,
  text,
  extraActions,
}: {
  label: string;
  text: string;
  extraActions?: ReactNode;
}) {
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
        {extraActions}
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
  onRunAgentsChange,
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
  onRunAgentsChange?: (needed: boolean) => void;
  onRunViewChange?: (view: TaskRunView) => void;
}) {
  const t = useTranslations("taskCenter"),
    locale = useLocale();
  const mobileClient = isMobileClient();
  const linkTargetProps = providerLinkTargetProps(mobileClient);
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
    [activation, setActivation] = useState<"schedule" | "prepare" | null>(null),
    [taskRoutes, setTaskRoutes] = useState<Record<string, ExecutionRoute>>({}),
    [taskModels, setTaskModels] = useState<Record<string, string>>({}),
    [scheduledRiskConfirmed, setScheduledRiskConfirmed] = useState(false),
    [runRoutes, setRunRoutes] = useState<Record<string, ExecutionRoute>>({}),
    [runModels, setRunModels] = useState<Record<string, string>>({}),
    [byokRunNotice, setByokRunNotice] = useState<{ provider: string; done: boolean } | null>(null),
    [approvingConsent, setApprovingConsent] = useState(false),
    [consentNotice, setConsentNotice] = useState(false),
    [packetCopyNotice, setPacketCopyNotice] = useState<"copied" | "error" | null>(null),
    [importingFreeReport, setImportingFreeReport] = useState(false),
    [localImportTitle, setLocalImportTitle] = useState(""),
    [localImportMarkdown, setLocalImportMarkdown] = useState(""),
    [localImportSaved, setLocalImportSaved] = useState(false),
    [checklistForceOpenTask, setChecklistForceOpenTask] = useState<string | null>(null),
    [checklistBusyProvider, setChecklistBusyProvider] = useState<string | null>(null),
    [checklistNotice, setChecklistNotice] = useState(""),
    [chatgptWorkFallbackPrompt, setChatgptWorkFallbackPrompt] =
      useState<ExecutorReadinessItem | null>(null),
    [inlineRoutineCurl, setInlineRoutineCurl] = useState(""),
    [inlineRoutineError, setInlineRoutineError] = useState(""),
    [savingRoutineInline, setSavingRoutineInline] = useState(false);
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
  const supersededAssignments: J[] = center.supersededAssignments ?? [];
  const chatgpt = currentAssignments.find(
    ({ assignment }) => assignment.provider === "chatgpt",
  )?.assignment;
  const work = useWorkSubscription(
    active ? center.scope : null,
    workspace.vault?.vaultId,
    chatgpt?.credential?.connectionId,
    (path, signal) => center.api(path, { signal }),
    persistent?.workEvents,
    persistent?.revision ?? 0,
    Boolean(persistent && !persistent.loaded && !persistent.loadError),
  );
  const allGroups = persistent
    ? providerGroups(
        persistent.views ?? [],
        persistent.providerStates ?? {},
        Math.floor(Date.now() / 1000),
      )
    : [];
  const groupByProvider = Object.fromEntries(allGroups.map((g) => [g.provider, g])) as Record<
    string,
    ExecutorGroupView
  >;
  const availableGroups = allGroups.filter((g) => {
    const routes = resolveAvailableRoutes(g, persistent?.geminiTrial);
    if (!routes.length) return false;
    const activeConn =
      g.current &&
      g.current.connection.status === "active" &&
      ["active", "expiring"].includes(g.current.credential?.status ?? "");
    return Boolean(
      activeConn || g.tracks.apiKey || (g.provider === "gemini" && g.tracks.platformTrial),
    );
  });
  const muse = currentAssignments.find((row) => row.assignment.provider === "muse")?.assignment;
  const museHasApiKey = Boolean(groupByProvider.muse?.tracks.apiKey);
  const directRun = currentAssignments.filter(({ assignment }) => {
    const p = assignment.provider;
    if (p === "chatgpt") {
      return (
        work.state === "ready" ||
        Boolean(groupByProvider.chatgpt?.tracks.apiKey) ||
        Boolean(groupByProvider.chatgpt?.tracks.mcp)
      );
    }
    if (p === "claude" || p === "gemini") return true;
    if (p === "muse") return museHasApiKey || currentAssignments.length > 1;
    return false;
  });
  const resolvedTaskRoute = (provider: string): ExecutionRoute => {
    const assigned = currentAssignments.find((r) => r.assignment.provider === provider)?.assignment;
    const g = persistent?.loaded ? groupByProvider[provider] : undefined;
    if (g) {
      const routes = resolveAvailableRoutes(g, persistent?.geminiTrial);
      const chosen = taskRoutes[provider];
      if (chosen && (!routes.length || routes.includes(chosen))) return chosen;
      return defaultExecutionRoute(g, persistent?.geminiTrial, assigned?.executionRoute);
    }
    return (
      taskRoutes[provider] ??
      (assigned?.executionRoute as ExecutionRoute) ??
      (provider === "gemini" ? "platform_trial" : "mcp")
    );
  };
  const resolvedTaskModel = (provider: string, route: ExecutionRoute): string | null => {
    if (route !== "api_key") return null;
    if (taskModels[provider]) return taskModels[provider];
    const assigned = currentAssignments.find((r) => r.assignment.provider === provider)?.assignment;
    const g = groupByProvider[provider];
    if (g) return resolveDefaultModelId(g, route, assigned?.modelId);
    return assigned?.modelId ?? null;
  };
  const resolvedTaskRoutesMap = Object.fromEntries(providers.map((p) => [p, resolvedTaskRoute(p)]));
  const hasGeminiQuotaBlock = providers.some((p) =>
    isGeminiTrialBlocked(p, resolvedTaskRoute(p), groupByProvider[p], persistent?.geminiTrial),
  );
  const scheduledByokWarning = needsScheduledByokRiskWarning(
    scheduled,
    providers,
    resolvedTaskRoutesMap,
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
    setChecklistNotice("");
    setChatgptWorkFallbackPrompt(null);
    setInlineRoutineError("");
  }, [center.scope, task]);
  useEffect(() => {
    onEditingChange?.(mode === "edit");
    return () => onEditingChange?.(false);
  }, [mode, onEditingChange]);
  const selectedOrchestrated = selected ? model.orchestratedById?.[selected.taskId] : undefined;
  const pendingConsent = detectPendingConsent({
    record: selectedOrchestrated?.pendingConsentAssignments
      ? {
          ...(record ?? {}),
          pendingConsentAssignments: selectedOrchestrated.pendingConsentAssignments,
        }
      : record,
    resourceBindings: model.bindings,
  });
  const pendingConsentVisible = Boolean(
    pendingConsent.needed && writable && selected?.status === "active",
  );
  useEffect(() => {
    onRunAgentsChange?.(choosingRun || localBusy || approvingConsent || pendingConsentVisible);
    return () => onRunAgentsChange?.(false);
  }, [choosingRun, localBusy, approvingConsent, pendingConsentVisible, onRunAgentsChange]);
  const runConnectionsPending = Boolean(
    persistent && persistent.loaded === false && !persistent.loadError,
  );
  const readinessItems = computeExecutorReadiness({
    currentAssignments,
    supersededAssignments,
    scheduled: Boolean(savedSchedule),
    activeRuleVersion: savedRules?.ruleVersion ?? null,
    groupByProvider,
    workState: work.state,
    geminiTrial: persistent?.geminiTrial,
    pendingConsentProviders: pendingConsent.needed ? pendingConsent.providers : [],
    readinessState: center.readiness,
    connectionsPending: runConnectionsPending,
  });
  const scheduleSummary = summarizeScheduleReadiness(readinessItems, Boolean(savedSchedule));
  const toneClass = (tone: ReadinessTone) =>
    tone === "positive"
      ? styles.tonePositive
      : tone === "warning"
        ? styles.toneWarning
        : styles.toneNegative;
  const available = ["muse", "chatgpt", "claude", "gemini"].flatMap((provider) => {
    const rows =
      persistent?.views.filter(
        (v) =>
          v.connection.provider === provider &&
          v.connection.status === "active" &&
          ["active", "expiring"].includes(v.credential?.status ?? ""),
      ) ?? [];
    if (rows.length === 1) return rows;
    const g = groupByProvider[provider];
    return g?.current &&
      g.current.connection.status === "active" &&
      ["active", "expiring"].includes(g.current.credential?.status ?? "")
      ? [g.current]
      : [];
  });
  useEffect(() => {
    setPurgeReview(null);
    setPurgeNotice(null);
    if (!center.scope) {
      removals.current.clear();
      setMode("browse");
      setDeleting(false);
      setProviders([]);
      setTaskRoutes({});
      setTaskModels({});
      setScheduledRiskConfirmed(false);
      setByokRunNotice(null);
      setConsentNotice(false);
      setPacketCopyNotice(null);
      setImportingFreeReport(false);
      setLocalImportSaved(false);
      setChecklistForceOpenTask(null);
      setChecklistBusyProvider(null);
      setChecklistNotice("");
      setChatgptWorkFallbackPrompt(null);
      setInlineRoutineCurl("");
      setInlineRoutineError("");
      setSavingRoutineInline(false);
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
    setTaskRoutes({});
    setTaskModels({});
    setScheduledRiskConfirmed(false);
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
        const isOrchestratedOnly = Boolean(
          selectedOrchestrated && !selectedOrchestrated.ownerTaskExists,
        );
        const skipLegacyAuthority = isOrchestratedOnly || (isNewTask && selected.taskVersion === 1);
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
        for (const provider of providers) {
          const group = groupByProvider[provider];
          const desiredRoute = resolvedTaskRoute(provider);
          if (isGeminiTrialBlocked(provider, desiredRoute, group, persistent?.geminiTrial))
            throw Error("gemini_trial_exhausted");
          if (
            scheduled &&
            (desiredRoute === "api_key" || desiredRoute === "platform_trial") &&
            !scheduledRiskConfirmed
          )
            throw Error("byok_risk_unconfirmed");
          const view = available.find((v) => v.connection.provider === provider);
          if (!view || !persistent) throw Error("connection_unavailable");
        }
        if (
          persistent &&
          typeof persistent.activateTaskBatch === "function" &&
          typeof (center as any).hydrateBatchDetail === "function" &&
          !isOrchestratedOnly
        ) {
          const needsRulesWrite =
            !d ||
            d.taskVersion !== selected.taskVersion ||
            d.executionEpoch !== selected.executionEpoch ||
            !matchesSchedule(d);
          const removeAssignmentsBatch: Array<{
            assignmentId: string;
            deleteServerSealedKeys: boolean;
          }> = [];
          for (const row of state.assignments) {
            const reviewedVersion = removals.current.get(row.assignment.assignmentId);
            if (row.assignment.status === "active" && reviewedVersion !== undefined) {
              if (row.assignment.assignmentVersion !== reviewedVersion)
                throw Error("version_conflict");
              const removedGroup = groupByProvider[row.assignment.provider];
              removeAssignmentsBatch.push({
                assignmentId: row.assignment.assignmentId,
                deleteServerSealedKeys: Boolean(
                  removedGroup?.tracks.hasServerSealedKeys &&
                  !providers.includes(row.assignment.provider),
                ),
              });
            }
          }
          const providerInputs = providers.map((provider) => {
            const group = groupByProvider[provider];
            const desiredRoute = resolvedTaskRoute(provider);
            const desiredModel = resolvedTaskModel(provider, desiredRoute);
            const view = available.find((v) => v.connection.provider === provider)!;
            const reviewed = state.assignments.find(
              (row: J) => row.assignment.provider === provider,
            )?.assignment;
            const multiTrack =
              Boolean(group && resolveAvailableRoutes(group, persistent.geminiTrial).length > 1) ||
              desiredRoute !== "mcp" ||
              reviewed?.executionRoute !== undefined;
            const includeModel =
              (desiredRoute === "api_key" && desiredModel !== null) ||
              (reviewed?.modelId !== undefined && desiredModel !== reviewed.modelId);
            const needsSealed =
              scheduled && (desiredRoute === "api_key" || desiredRoute === "platform_trial");
            const serverSealedAgentKeysAction: "upsert" | "delete" | null = needsSealed
              ? group?.tracks.hasServerSealedKeys
                ? null
                : "upsert"
              : group?.tracks.hasServerSealedKeys
                ? "delete"
                : null;
            return {
              provider: provider as ProviderId,
              connection: view.connection,
              slot: persistent.providerStates?.[provider]?.slot ?? null,
              executionRoute: desiredRoute,
              modelId: desiredModel,
              multiTrack,
              includeModel,
              allowReassign: Boolean(
                reviewed && reviewed.credential?.connectionId !== view.connection.connectionId,
              ),
              serverSealedAgentKeysAction,
            };
          });
          if (needsRulesWrite || removeAssignmentsBatch.length > 0 || providerInputs.length > 0) {
            setActivation("prepare");
            const batchOutcome = await persistent.activateTaskBatch({
              selected,
              packet: model.selectedPacket ?? undefined,
              catalogueOptions: model.catalogue,
              state,
              previousLegacyAuthority: previous,
              updateRules: needsRulesWrite,
              setRules: needsRulesWrite ? desired : null,
              removeAssignments: removeAssignmentsBatch,
              providers: providerInputs,
            });
            assertScope();
            if (!batchOutcome) throw Error("task_activation_unconfirmed");
            if ("error" in batchOutcome && batchOutcome.error) {
              throw Error(batchOutcome.error);
            }
            if (batchOutcome.fallback === null && "response" in batchOutcome) {
              await (center as any).hydrateBatchDetail(
                selected.taskId,
                batchOutcome.response.detail,
              );
              assertScope();
              const sealedChanged =
                batchOutcome.response.providerReceipts?.some(
                  (entry: J) => entry.serverSealedKeysStatus !== "unchanged",
                ) || removeAssignmentsBatch.some((entry) => entry.deleteServerSealedKeys);
              if (sealedChanged) void persistent.reload();
              setChecklistForceOpenTask(null);
              if (live.current.scope === snapshot) {
                setMode("browse");
                setTab("overview");
              }
              return;
            }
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
            const removedGroup = groupByProvider[row.assignment.provider];
            if (removedGroup?.tracks.hasServerSealedKeys) {
              await persistent?.deleteServerSealedKeys?.(row.assignment.provider as ProviderId);
            }
          }
        }
        for (const provider of providers) {
          assertScope();
          const group = groupByProvider[provider];
          const desiredRoute = resolvedTaskRoute(provider);
          const desiredModel = resolvedTaskModel(provider, desiredRoute);
          if (isGeminiTrialBlocked(provider, desiredRoute, group, persistent?.geminiTrial))
            throw Error("gemini_trial_exhausted");
          if (
            scheduled &&
            (desiredRoute === "api_key" || desiredRoute === "platform_trial") &&
            !scheduledRiskConfirmed
          )
            throw Error("byok_risk_unconfirmed");
          const view = available.find((v) => v.connection.provider === provider);
          if (!view || !persistent) throw Error("connection_unavailable");
          const reviewed = state.assignments.find(
            (row: J) => row.assignment.provider === provider,
          )?.assignment;
          const multiTrack =
            Boolean(group && resolveAvailableRoutes(group, persistent.geminiTrial).length > 1) ||
            desiredRoute !== "mcp" ||
            reviewed?.executionRoute !== undefined;
          const includeModel =
            (desiredRoute === "api_key" && desiredModel !== null) ||
            (reviewed?.modelId !== undefined && desiredModel !== reviewed.modelId);
          const routeChanged = multiTrack && (reviewed?.executionRoute ?? "mcp") !== desiredRoute;
          const modelChanged =
            includeModel && (reviewed?.modelId ?? null) !== (desiredModel ?? null);
          setActivation("prepare");
          const result = await persistent.executeTaskActivation(async (controller, api, assert) => {
            const slotPromise = api(
              `/api/v3/provider-connections/${selected.vaultId}/${provider}`,
            ).then(
              (value) => ({ ok: true as const, value }),
              (error) => ({ ok: false as const, error }),
            );
            const syncAssignment = async (
              context: J,
              fingerprint: string,
              allowReuse: boolean,
              reviewedAuthorityFingerprint?: string | null,
            ) => {
              assert();
              assertScope();
              const loadSlot = async () => {
                const prefetched = await slotPromise;
                if (!prefetched.ok) throw prefetched.error;
                return prefetched.value;
              };
              const willAssign =
                !allowReuse ||
                !reviewed ||
                reviewed.status !== "active" ||
                reviewed.credential.connectionId !== view.connection.connectionId ||
                reviewed.ruleVersion !== state.rules?.definition.ruleVersion ||
                routeChanged ||
                modelChanged;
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
                (reviewedAuthorityFingerprint !== undefined &&
                  assigned?.assignment.credential.connectionId === view.connection.connectionId &&
                  (assigned.authority?.fingerprint ?? null) !== reviewedAuthorityFingerprint)
              )
                throw Error("version_conflict");
              if (allowReuse && !routeChanged && !modelChanged) {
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
                  ...(multiTrack ? { executionRoute: desiredRoute } : {}),
                  ...(includeModel ? { modelId: desiredModel } : {}),
                },
                current,
                false,
              );
              assert();
              assertScope();
            };
            if (isOrchestratedOnly) {
              await controller.approveOrchestratedTask(view.connection, selected, {
                beforeAssign: (context) =>
                  syncAssignment(
                    context,
                    reviewed?.authorityFingerprint ?? selectedOrchestrated!.envelopeFingerprint,
                    true,
                  ),
              });
              return true;
            }
            await controller.approveTask(view.connection, selected, {
              state,
              previous,
              packet: model.selectedPacket ?? undefined,
              allowReassign: Boolean(
                reviewed && reviewed.credential?.connectionId !== view.connection.connectionId,
              ),
              beforePublish: (packet, context, reviewedAuthority) =>
                syncAssignment(
                  context,
                  packet.kind === "no_change" ? packet.authority.fingerprint : packet.fingerprint,
                  packet.kind === "no_change",
                  reviewedAuthority?.fingerprint ?? null,
                ),
            });
            return true;
          });
          if (result !== true) throw Error("task_activation_unconfirmed");
          if (scheduled && (desiredRoute === "api_key" || desiredRoute === "platform_trial")) {
            await persistent.uploadServerSealedKeys?.(
              provider as ProviderId,
              undefined,
              !group?.tracks.mcp,
            );
          } else if (group?.tracks.hasServerSealedKeys) {
            await persistent.deleteServerSealedKeys?.(provider as ProviderId);
          }
        }
        assertScope();
        await Promise.all([
          (
            center.load as (
              task: string,
              force?: boolean,
              preferCombined?: boolean,
            ) => Promise<unknown>
          )(selected.taskId, true, true),
          ...(isOrchestratedOnly && model.reloadOrchestratedTasks
            ? [model.reloadOrchestratedTasks()]
            : []),
        ]);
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
    if (hasGeminiQuotaBlock) {
      setLocalError("gemini_trial_exhausted");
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
      const g = groupByProvider[provider];
      const desiredRoute = resolvedTaskRoute(provider);
      const desiredModel = resolvedTaskModel(provider, desiredRoute);
      const savedRoute = g
        ? defaultExecutionRoute(g, persistent?.geminiTrial, row?.assignment.executionRoute)
        : (row?.assignment.executionRoute ?? (provider === "gemini" ? "platform_trial" : "mcp"));
      const savedModel = row?.assignment.modelId ?? null;
      const needsServerKeys =
        scheduled && (desiredRoute === "api_key" || desiredRoute === "platform_trial");
      const serverKeysReady = !needsServerKeys || Boolean(g?.tracks.hasServerSealedKeys);
      const needsServerKeyWipe =
        (!scheduled || desiredRoute === "mcp") && Boolean(g?.tracks.hasServerSealedKeys);
      return (
        row &&
        credential &&
        !view.pending &&
        !view.error &&
        row.authority?.fingerprint &&
        row.authority?.fingerprint === row.assignment.authorityFingerprint &&
        savedRoute === desiredRoute &&
        (desiredRoute !== "api_key" || savedModel === desiredModel) &&
        serverKeysReady &&
        !needsServerKeyWipe &&
        Object.entries(credential).every(([key, value]) => row.assignment.credential[key] === value)
      );
    }),
  );
  const confirm = async () => {
    if (scheduledByokWarning && !scheduledRiskConfirmed) {
      setLocalError("byok_risk_unconfirmed");
      return;
    }
    if (hasGeminiQuotaBlock) {
      setLocalError("gemini_trial_exhausted");
      return;
    }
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
  const resolvedRunRoute = (assignment: J): ExecutionRoute => {
    if (runRoutes[assignment.assignmentId]) return runRoutes[assignment.assignmentId];
    const g = groupByProvider[assignment.provider];
    return g
      ? defaultExecutionRoute(g, persistent?.geminiTrial, assignment.executionRoute)
      : (assignment.executionRoute ??
          (assignment.provider === "gemini" ? "platform_trial" : "mcp"));
  };
  const resolvedRunModel = (assignment: J, route: ExecutionRoute): string | null => {
    if (route !== "api_key") return null;
    if (runModels[assignment.assignmentId]) return runModels[assignment.assignmentId];
    const g = groupByProvider[assignment.provider];
    return g ? resolveDefaultModelId(g, route, assignment.modelId) : (assignment.modelId ?? null);
  };
  const run = async () => {
    if (!task || !selected || !form || busy || !canStartRun || !chosenAgentsCurrent) return;
    const selectedRows = directRun.filter((row) => runAgents.includes(row.assignment.assignmentId));
    const byokTargets = selectedRows.filter(({ assignment }) => {
      const r = resolvedRunRoute(assignment);
      return r === "api_key" || r === "platform_trial";
    });
    const mcpTargets = selectedRows.filter(
      ({ assignment }) => resolvedRunRoute(assignment) === "mcp",
    );
    for (const { assignment } of byokTargets) {
      const r = resolvedRunRoute(assignment);
      if (
        isGeminiTrialBlocked(
          assignment.provider,
          r,
          groupByProvider[assignment.provider],
          persistent?.geminiTrial,
        )
      ) {
        setLocalError("gemini_trial_exhausted");
        return;
      }
    }
    setChoosingRun(false);
    setLocalError("");
    try {
      if (byokTargets.length > 0) {
        setLocalBusy(true);
        const inputs =
          selected.resourceBindings?.length && persistent?.readTaskPlaintextInputs
            ? ((await persistent.readTaskPlaintextInputs(selected.resourceBindings)) ?? [])
            : [];
        for (const { assignment } of byokTargets) {
          const r = resolvedRunRoute(assignment) as "api_key" | "platform_trial";
          const m = r === "api_key" ? resolvedRunModel(assignment, r) : undefined;
          setByokRunNotice({ provider: assignment.provider, done: false });
          await center.manualByokRun({
            taskId: task,
            provider: assignment.provider,
            executionRoute: r,
            modelId: m,
            taskPlaintext: { name: form.name, goal: form.goal, outputSpec: form.outputSpec },
            inputs,
            locale,
          });
          if (r === "platform_trial") {
            await persistent?.refreshGeminiTrialQuota?.();
          }
          setByokRunNotice({ provider: assignment.provider, done: true });
        }
      }
      if (mcpTargets.length > 0) {
        const hasOverride = mcpTargets.some(({ assignment }) => {
          const m = runModels[assignment.assignmentId];
          return (
            Boolean(
              runRoutes[assignment.assignmentId] &&
              assignment.executionRoute &&
              runRoutes[assignment.assignmentId] !== assignment.executionRoute,
            ) || Boolean(m && m !== assignment.modelId)
          );
        });
        const intentPayload = hasOverride
          ? mcpTargets.map(({ assignment }) => ({
              assignmentId: assignment.assignmentId,
              executionRoute: "mcp" as const,
              ...(runModels[assignment.assignmentId]
                ? { modelId: runModels[assignment.assignmentId] }
                : {}),
            }))
          : mcpTargets.map(({ assignment }) => assignment.assignmentId);
        const confirmed = await center.command(task, "manual_intent", intentPayload);
        if (confirmed?.taskId === task) showProgress(confirmed.requestId);
      }
    } catch (e) {
      setByokRunNotice(null);
      if (e instanceof Error && e.message) setLocalError(e.message);
    } finally {
      setLocalBusy(false);
    }
  };
  const approvePendingConsent = async (targetProviders: ProviderId[]) => {
    if (!selected || !record || !persistent || busy) return;
    setApprovingConsent(true);
    setLocalError("");
    setConsentNotice(false);
    try {
      const state = await center.api(center.base(selected.taskId));
      const previous = persistent.tasks.find((v) => v.taskId === selected.taskId)?.authority;
      let approvedCount = 0;
      for (const provider of targetProviders) {
        const view = available.find((v) => v.connection.provider === provider);
        if (!view) continue;
        approvedCount++;
        if (selectedOrchestrated && !selectedOrchestrated.ownerTaskExists) {
          await persistent.executeTaskActivation(async (controller, api) => {
            await controller.approveOrchestratedTask(view.connection, selected, {
              beforeAssign: async (context) => {
                const current = await center.api(center.base(selected.taskId));
                const slot = await api(
                  `/api/v3/provider-connections/${selected.vaultId}/${provider}`,
                );
                if (!slot.slot?.currentCredential) throw Error("connection_unavailable");
                const pendingEntry = selectedOrchestrated.pendingConsentAssignments?.[provider];
                await center.command(
                  selected.taskId,
                  "set_assignment",
                  {
                    slot: slot.slot,
                    identityState: context.identityState,
                    authorityFingerprint: selectedOrchestrated.envelopeFingerprint,
                    ...(pendingEntry?.executionRoute
                      ? { executionRoute: pendingEntry.executionRoute }
                      : {}),
                    ...(pendingEntry?.modelId ? { modelId: pendingEntry.modelId } : {}),
                  },
                  current,
                  false,
                );
              },
            });
            return true;
          });
          continue;
        }
        await persistent.executeTaskActivation(async (controller, api) => {
          await controller.approveTask(view.connection, selected, {
            state,
            previous,
            packet: model.selectedPacket ?? undefined,
            beforePublish: async (packet, context) => {
              const current = await center.api(center.base(selected.taskId));
              const slot = await api(
                `/api/v3/provider-connections/${selected.vaultId}/${provider}`,
              );
              if (!slot.slot?.currentCredential) throw Error("connection_unavailable");
              const fp =
                packet.kind === "no_change" ? packet.authority.fingerprint : packet.fingerprint;
              await center.command(
                selected.taskId,
                "set_assignment",
                {
                  slot: slot.slot,
                  identityState: context.identityState,
                  authorityFingerprint: fp,
                },
                current,
                false,
              );
            },
          });
          return true;
        });
      }
      if (!approvedCount) throw Error("connection_unavailable");
      await Promise.all([
        (
          center.load as (
            task: string,
            force?: boolean,
            preferCombined?: boolean,
          ) => Promise<unknown>
        )(selected.taskId, true, true),
        model.reloadOrchestratedTasks?.(),
      ]);
      setConsentNotice(true);
    } catch (e) {
      setLocalError(e instanceof Error ? e.message : "request_failed");
    } finally {
      setApprovingConsent(false);
    }
  };
  const submitChecklistAck = async (
    item: ExecutorReadinessItem,
    confirmationKind: "external_schedule" | "conversational_pickup",
  ) => {
    if (!selected) return;
    await center.ackReadiness(selected.taskId, {
      assignmentId: item.assignmentId,
      provider: item.provider,
      confirmedTaskVersion: item.taskVersion,
      confirmedExecutionEpoch: item.executionEpoch,
      confirmedRuleVersion: savedRules?.ruleVersion ?? item.ruleVersion,
      confirmedAssignmentVersion: item.assignmentVersion,
      confirmedRoute: item.route,
      confirmedConnectionId: item.connectionId,
      confirmationKind,
    });
    setChecklistNotice(t("readiness.markedReadyNotice", { provider: providerName(item.provider) }));
  };
  const syncSupersededProvider = async (item: ExecutorReadinessItem) => {
    if (!selected || !persistent) return;
    const view = available.find((v) => v.connection.provider === item.provider);
    if (!view) {
      if (!persistent.loaded) await persistent.reload?.();
      else onNavigate?.("agents");
      return;
    }
    const baseState = record ?? (await center.api(center.base(selected.taskId)));
    const reviewed = baseState.assignments?.find(
      (row: J) => row.assignment?.provider === item.provider,
    )?.assignment;
    const group = groupByProvider[item.provider];
    const desiredRoute = resolvedTaskRoute(item.provider);
    const desiredModel = resolvedTaskModel(item.provider, desiredRoute);
    const multiTrack =
      Boolean(group && resolveAvailableRoutes(group, persistent.geminiTrial).length > 1) ||
      desiredRoute !== "mcp" ||
      reviewed?.executionRoute !== undefined;
    const includeModel =
      (desiredRoute === "api_key" && desiredModel !== null) ||
      (reviewed?.modelId !== undefined && desiredModel !== reviewed.modelId);
    const needsSealed =
      Boolean(savedSchedule) && (desiredRoute === "api_key" || desiredRoute === "platform_trial");
    const serverSealedAgentKeysAction: "upsert" | "delete" | null = needsSealed
      ? group?.tracks.hasServerSealedKeys
        ? null
        : "upsert"
      : group?.tracks.hasServerSealedKeys
        ? "delete"
        : null;
    const isOrchestratedOnly = Boolean(
      selectedOrchestrated && !selectedOrchestrated.ownerTaskExists,
    );
    const previous = persistent.tasks.find((v) => v.taskId === selected.taskId)?.authority;
    if (
      typeof persistent.activateTaskBatch === "function" &&
      typeof (center as any).hydrateBatchDetail === "function" &&
      !isOrchestratedOnly
    ) {
      const batchOutcome = await persistent.activateTaskBatch({
        selected,
        packet: model.selectedPacket ?? undefined,
        catalogueOptions: model.catalogue,
        state: baseState,
        previousLegacyAuthority: previous,
        updateRules: false,
        setRules: null,
        removeAssignments: [],
        providers: [
          {
            provider: item.provider as ProviderId,
            connection: view.connection,
            slot: persistent.providerStates?.[item.provider]?.slot ?? null,
            executionRoute: desiredRoute,
            modelId: desiredModel,
            multiTrack,
            includeModel,
            allowReassign: true,
            serverSealedAgentKeysAction,
          },
        ],
      });
      if (!batchOutcome) throw Error("task_activation_unconfirmed");
      if ("error" in batchOutcome && batchOutcome.error) throw Error(batchOutcome.error);
      if (batchOutcome.fallback === null && "response" in batchOutcome) {
        await (center as any).hydrateBatchDetail(selected.taskId, batchOutcome.response.detail);
        if (
          batchOutcome.response.providerReceipts?.some(
            (entry: J) => entry.serverSealedKeysStatus !== "unchanged",
          )
        )
          void persistent.reload();
        setChecklistNotice(
          t("readiness.syncedConnectionNotice", { provider: providerName(item.provider) }),
        );
        return;
      }
    }
    const routeChanged = multiTrack && (reviewed?.executionRoute ?? "mcp") !== desiredRoute;
    const modelChanged = includeModel && (reviewed?.modelId ?? null) !== (desiredModel ?? null);
    const result = await persistent.executeTaskActivation(async (controller, api, assert) => {
      const syncAssignment = async (context: J, fingerprint: string) => {
        assert();
        const [current, slot] = await Promise.all([
          center.api(center.base(selected.taskId)),
          api(`/api/v3/provider-connections/${selected.vaultId}/${item.provider}`),
        ]);
        if (!slot.slot?.currentCredential) throw Error("connection_unavailable");
        await center.command(
          selected.taskId,
          "set_assignment",
          {
            slot: slot.slot,
            identityState: context.identityState,
            authorityFingerprint: fingerprint,
            ...(multiTrack ? { executionRoute: desiredRoute } : {}),
            ...(includeModel ? { modelId: desiredModel } : {}),
          },
          current,
          false,
        );
        assert();
      };
      if (isOrchestratedOnly) {
        await controller.approveOrchestratedTask(view.connection, selected, {
          beforeAssign: (context) =>
            syncAssignment(
              context,
              reviewed?.authorityFingerprint ?? selectedOrchestrated!.envelopeFingerprint,
            ),
        });
        return true;
      }
      await controller.approveTask(view.connection, selected, {
        state: baseState,
        previous,
        packet: model.selectedPacket ?? undefined,
        allowReassign: true,
        beforePublish: (packet, context) => {
          const sameConn = reviewed?.credential?.connectionId === view.connection.connectionId;
          if (sameConn && !routeChanged && !modelChanged) return Promise.resolve();
          return syncAssignment(
            context,
            packet.kind === "no_change" ? packet.authority.fingerprint : packet.fingerprint,
          );
        },
      });
      return true;
    });
    if (result !== true) throw Error("task_activation_unconfirmed");
    if (needsSealed) {
      await persistent.uploadServerSealedKeys?.(
        item.provider as ProviderId,
        undefined,
        !group?.tracks.mcp,
      );
    } else if (group?.tracks.hasServerSealedKeys) {
      await persistent.deleteServerSealedKeys?.(item.provider as ProviderId);
    }
    await (
      center.load as (task: string, force?: boolean, preferCombined?: boolean) => Promise<unknown>
    )(selected.taskId, true, true);
    void persistent.reload();
    setChecklistNotice(
      t("readiness.syncedConnectionNotice", { provider: providerName(item.provider) }),
    );
  };
  const startTestRunAndCopyPhrase = async (item: ExecutorReadinessItem) => {
    if (!selected || checklistBusyProvider) return;
    setChecklistBusyProvider(item.provider);
    setLocalError("");
    setChecklistNotice("");
    try {
      const alreadyWaiting = Boolean(
        currentRequest?.snapshot?.executors?.some(
          (e: J) =>
            e.assignmentId === item.assignmentId &&
            (e.stage === "waiting" || e.stage === "running"),
        ),
      );
      if (!alreadyWaiting) {
        if (!canStartRun) throw Error("manual_not_sent");
        await center.command(selected.taskId, "manual_intent", [item.assignmentId]);
      }
      const phrase = localizedPickupPhrase(locale);
      try {
        await navigator.clipboard.writeText(phrase);
      } catch {
        // Keep the queued notice visible even if clipboard access is blocked.
      }
      setChecklistNotice(
        t("readiness.testRunQueuedNotice", {
          provider: providerName(item.provider),
          phrase,
        }),
      );
    } catch (e) {
      setLocalError(e instanceof Error ? e.message : "request_failed");
    } finally {
      setChecklistBusyProvider(null);
    }
  };
  const verifyChecklistItem = async (item: ExecutorReadinessItem) => {
    if (!selected || checklistBusyProvider) return;
    setChecklistBusyProvider(item.provider);
    setLocalError("");
    setChecklistNotice("");
    setChatgptWorkFallbackPrompt(null);
    try {
      if (item.actionKind === "sync_updated_connection") {
        await syncSupersededProvider(item);
        return;
      }
      if (item.actionKind === "approve_consent") {
        await approvePendingConsent([item.provider]);
        return;
      }
      if (
        item.actionKind === "upgrade_gemini_byok" ||
        item.actionKind === "select_available_model" ||
        item.actionKind === "reconnect_agent" ||
        item.actionKind === "upgrade_mcp_v4"
      ) {
        if (item.actionKind === "select_available_model") {
          onNavigate?.("agents");
          return;
        }
        await persistent?.reload?.();
        return;
      }
      if (item.actionKind === "resync_server_keys") {
        const g = groupByProvider[item.provider];
        await persistent?.uploadServerSealedKeys?.(item.provider, undefined, !g?.tracks.mcp);
        void persistent?.reload?.();
        return;
      }
      if (item.actionKind === "enable_chatgpt_work") {
        const liveWorkState = await work.verifyLive();
        if (liveWorkState === "ready") {
          setChecklistNotice(t("readiness.chatgptWorkVerifiedNotice"));
          return;
        }
        setChatgptWorkFallbackPrompt(item);
        return;
      }
      if (item.confirmationKind) {
        await submitChecklistAck(item, item.confirmationKind);
      }
    } catch (e) {
      setLocalError(e instanceof Error ? e.message : "request_failed");
    } finally {
      setChecklistBusyProvider(null);
    }
  };
  const unmarkChecklistItem = async (item: ExecutorReadinessItem) => {
    if (!selected || checklistBusyProvider) return;
    setChecklistBusyProvider(item.provider);
    setLocalError("");
    setChecklistNotice("");
    try {
      await center.revokeReadiness(selected.taskId, item.assignmentId);
      setChecklistNotice(t("readiness.unmarkedNotice", { provider: providerName(item.provider) }));
    } catch (e) {
      setLocalError(e instanceof Error ? e.message : "request_failed");
    } finally {
      setChecklistBusyProvider(null);
    }
  };
  const confirmChatgptManualPickup = async (item: ExecutorReadinessItem) => {
    if (checklistBusyProvider) return;
    setChecklistBusyProvider(item.provider);
    setLocalError("");
    try {
      await submitChecklistAck(item, "conversational_pickup");
      setChatgptWorkFallbackPrompt(null);
    } catch (e) {
      setLocalError(e instanceof Error ? e.message : "request_failed");
    } finally {
      setChecklistBusyProvider(null);
    }
  };
  const submitInlineRoutine = async () => {
    const trimmed = inlineRoutineCurl.trim();
    if (!trimmed || !persistent?.saveClaudeRoutineTrigger || savingRoutineInline) return;
    setSavingRoutineInline(true);
    setInlineRoutineError("");
    setChecklistNotice("");
    try {
      await persistent.saveClaudeRoutineTrigger({ curlCommand: trimmed });
      setInlineRoutineCurl("");
      setChecklistNotice(t("readiness.inlineRoutineSavedNotice"));
    } catch (e) {
      setInlineRoutineError(
        t.has(`errors.${e instanceof Error ? e.message : "request_failed"}`)
          ? t(`errors.${e instanceof Error ? e.message : "request_failed"}`)
          : t("errors.request_failed"),
      );
    } finally {
      setSavingRoutineInline(false);
    }
  };
  const hasChatGptPaidOrMcp = Boolean(
    groupByProvider.chatgpt?.tracks.apiKey ||
    groupByProvider.chatgpt?.tracks.mcp ||
    currentAssignments.some((row) => row.assignment.provider === "chatgpt") ||
    supersededAssignments.some((row) => row.assignment.provider === "chatgpt"),
  );
  const copyFreePacketAndOpen = async () => {
    if (!selected || !form || busy) return;
    setLocalBusy(true);
    setLocalError("");
    setPacketCopyNotice(null);
    try {
      const inputs =
        model.bindings.length && persistent?.readTaskPlaintextInputs
          ? ((await persistent.readTaskPlaintextInputs(model.bindings)) ?? [])
          : [];
      const packetText = buildChatGptFreePacket({
        taskName: form.name,
        goal: form.goal,
        inputs,
        headers: {
          taskLabel: t("freePacket.taskLabel"),
          goalLabel: t("freePacket.goalLabel"),
          contextLabel: t("freePacket.contextLabel"),
          outputLabel: t("freePacket.outputLabel"),
          emptyContext: t("freePacket.emptyContext"),
          responseDirective: t("freePacket.responseDirective"),
        },
      });
      await navigator.clipboard.writeText(packetText);
      setPacketCopyNotice("copied");
      if (mobileClient) {
        window.location.assign(providerOutboundUrl("chatgpt", "chat", true));
      } else {
        window.open("https://chatgpt.com", "_blank", "noopener,noreferrer");
      }
    } catch {
      setPacketCopyNotice("error");
      setLocalError("clipboard_unavailable");
    } finally {
      setLocalBusy(false);
    }
  };
  const submitLocalReport = async () => {
    if (!selected || !localImportMarkdown.trim() || busy) return;
    setLocalBusy(true);
    setLocalError("");
    try {
      await center.importLocalReport({
        task: selected,
        title: localImportTitle.trim() || form?.name || "ChatGPT Analysis",
        markdown: localImportMarkdown,
      });
      setImportingFreeReport(false);
      setLocalImportMarkdown("");
      setLocalImportSaved(true);
    } catch (e) {
      setLocalError(e instanceof Error ? e.message : "request_failed");
    } finally {
      setLocalBusy(false);
    }
  };
  const remove = async () => {
    if (!selected) return;
    setLocalBusy(true);
    try {
      const state = await center.api(center.base(selected.taskId));
      if (!state.rules) await center.command(selected.taskId, "set_rules", null, state, false);
      await center.command(selected.taskId, "trash", null, state.rules ? state : undefined, false);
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
  const manualPrompt = () =>
    t("museManualPromptV4", { task: task!, phrase: localizedPickupPhrase(locale) });
  const prepareMuseRun = async () => {
    if (!task || !muse || busy || !canStartRun) return;
    try {
      const confirmed = await center.command(task, "manual_intent", [muse.assignmentId]);
      if (confirmed?.taskId === task) showProgress(confirmed.requestId);
    } catch {
      // Submission and recovery errors are shown by the task center.
    }
  };
  const renderClaudeRoutineSteps = () => (
    <ol className={styles.readinessSteps}>
      <li>
        <span>
          {t("readiness.claudeAutoStep1", {
            phrase: localizedPickupPhrase(locale),
          })}
        </span>
        <div className={styles.readinessStepRow}>
          <a
            className={styles.buttonLink}
            href={providerOutboundUrl("claude", "routines", mobileClient)}
            {...linkTargetProps}
          >
            {t("readiness.openClaudeRoutines")}
          </a>
        </div>
      </li>
      <li>
        <span>{t("readiness.claudeAutoStep2")}</span>
        <div className={styles.inlineRoutineForm}>
          <div className={styles.inlineRoutineRow}>
            <input
              type="text"
              aria-label={t("readiness.inlineRoutineLabel")}
              value={inlineRoutineCurl}
              placeholder={t("readiness.inlineRoutinePlaceholder")}
              onChange={(e) => setInlineRoutineCurl(e.target.value)}
            />
            <button
              type="button"
              disabled={savingRoutineInline || !inlineRoutineCurl.trim()}
              onClick={() => void submitInlineRoutine()}
            >
              {t("readiness.inlineRoutineSave")}
            </button>
          </div>
          {inlineRoutineError && <small role="alert">{inlineRoutineError}</small>}
        </div>
      </li>
    </ol>
  );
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
  const deleteExecutorMap = new Map<string, ExecutionRoute>();
  for (const row of [...(currentAssignments ?? []), ...(supersededAssignments ?? [])]) {
    const p = row?.assignment?.provider;
    if (p && !deleteExecutorMap.has(p)) {
      deleteExecutorMap.set(
        p,
        (row.assignment.executionRoute as ExecutionRoute) ??
          (p === "gemini" ? "platform_trial" : "mcp"),
      );
    }
  }
  if (deleteExecutorMap.size === 0 && !record?.rules) {
    for (const p of center.executors?.providers ?? []) {
      if (!deleteExecutorMap.has(p)) {
        deleteExecutorMap.set(p, p === "gemini" ? "platform_trial" : "mcp");
      }
    }
  }
  const deleteHasMuseMcp = deleteExecutorMap.get("muse") === "mcp";
  const deleteHasClaudeMcp = deleteExecutorMap.get("claude") === "mcp";
  const deleteHasChatgptMcp = deleteExecutorMap.get("chatgpt") === "mcp";
  const deleteHasCloudScheduled =
    deleteExecutorMap.get("gemini") === "platform_trial" ||
    [...deleteExecutorMap.values()].includes("api_key");
  const deleteIsScheduled = Boolean(savedSchedule);
  const deleteNeedsExternalCancel = deleteHasMuseMcp || deleteHasClaudeMcp;
  const deleteTaskTitle =
    (selected ? model.taskNames?.[selected.taskId] : undefined)?.trim() || form?.name?.trim() || "";
  const deleteCancelPrompt = deleteTaskTitle
    ? t("deleteCancelSchedulePromptNamed", { title: deleteTaskTitle })
    : t("deleteCancelSchedulePromptUnnamed");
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
                      {available.map((v) => {
                        const provider = v.connection.provider;
                        const checked = providers.includes(provider);
                        const group = groupByProvider[provider];
                        const routes = group
                          ? resolveAvailableRoutes(group, persistent?.geminiTrial)
                          : ([
                              provider === "gemini" ? "platform_trial" : "mcp",
                            ] as ExecutionRoute[]);
                        const route = resolvedTaskRoute(provider);
                        const modelId = resolvedTaskModel(provider, route);
                        const models = group?.availableModels?.length
                          ? group.availableModels
                          : (group?.apiKey?.availableModels ?? []);
                        const quotaBlocked = isGeminiTrialBlocked(
                          provider,
                          route,
                          group,
                          persistent?.geminiTrial,
                        );
                        return (
                          <div className={styles.executorItem} key={provider}>
                            <label className={styles.check}>
                              <input
                                type="checkbox"
                                disabled={!center.enabled || !model.bindings.length}
                                checked={checked}
                                onChange={(e) => {
                                  const isChecked = e.target.checked;
                                  const row = assignments.find(
                                    ({ assignment }) =>
                                      assignment.status === "active" &&
                                      assignment.provider === provider,
                                  );
                                  if (row) {
                                    const { assignmentId, assignmentVersion } = row.assignment;
                                    if (isChecked) removals.current.delete(assignmentId);
                                    else removals.current.set(assignmentId, assignmentVersion);
                                  }
                                  if (isChecked && group) {
                                    const defRoute = defaultExecutionRoute(
                                      group,
                                      persistent?.geminiTrial,
                                      row?.assignment.executionRoute,
                                    );
                                    setTaskRoutes((r) => ({ ...r, [provider]: defRoute }));
                                    const defModel = resolveDefaultModelId(
                                      group,
                                      defRoute,
                                      row?.assignment.modelId,
                                    );
                                    if (defModel) {
                                      setTaskModels((m) => ({ ...m, [provider]: defModel }));
                                    }
                                  }
                                  setScheduledRiskConfirmed(false);
                                  setProviders((p) =>
                                    isChecked ? [...p, provider] : p.filter((x) => x !== provider),
                                  );
                                }}
                              />
                              {providerName(provider)}
                            </label>
                            {checked &&
                              (routes.length > 1 ||
                                route !== "mcp" ||
                                group?.tracks.apiKey ||
                                group?.tracks.platformTrial ||
                                provider === "gemini") && (
                                <div className={styles.executorConfig}>
                                  <label>
                                    {t("executionRouteFor", {
                                      provider: providerName(provider),
                                    })}
                                    <select
                                      aria-label={t("executionRouteFor", {
                                        provider: providerName(provider),
                                      })}
                                      disabled={!center.enabled}
                                      value={route}
                                      onChange={(e) => {
                                        const nextRoute = e.target.value as ExecutionRoute;
                                        setScheduledRiskConfirmed(false);
                                        setTaskRoutes((r) => ({ ...r, [provider]: nextRoute }));
                                        if (nextRoute === "api_key" && group) {
                                          const defModel = resolveDefaultModelId(group, nextRoute);
                                          if (defModel) {
                                            setTaskModels((m) => ({ ...m, [provider]: defModel }));
                                          }
                                        }
                                      }}
                                    >
                                      {routes.map((r) => (
                                        <option key={r} value={r}>
                                          {r === "platform_trial"
                                            ? isGeminiTrialUnlimited(persistent?.geminiTrial)
                                              ? t("routes.platform_trial_unlimited")
                                              : t("routes.platform_trial", {
                                                  remaining: effectiveGeminiTrialRemaining(
                                                    persistent?.geminiTrial,
                                                  ),
                                                  limit: persistent?.geminiTrial?.userLimit ?? 5,
                                                })
                                            : t(`routes.${r}`)}
                                        </option>
                                      ))}
                                    </select>
                                  </label>
                                  {route === "api_key" && (
                                    <>
                                      {models.length > 0 && (
                                        <label>
                                          {t("modelSelectFor", {
                                            provider: providerName(provider),
                                          })}
                                          <select
                                            aria-label={t("modelSelectFor", {
                                              provider: providerName(provider),
                                            })}
                                            disabled={!center.enabled}
                                            value={modelId ?? ""}
                                            onChange={(e) =>
                                              setTaskModels((m) => ({
                                                ...m,
                                                [provider]: e.target.value,
                                              }))
                                            }
                                          >
                                            {models.map((m) => (
                                              <option
                                                key={m.modelId}
                                                value={m.modelId}
                                                disabled={m.status === "paid_tier_required"}
                                              >
                                                {m.displayName}
                                                {m.status === "paid_tier_required"
                                                  ? ` (${t("paidTierRequired")})`
                                                  : ""}
                                              </option>
                                            ))}
                                          </select>
                                        </label>
                                      )}
                                      <small className={styles.hint}>
                                        {t("byokBillingReminder")}
                                      </small>
                                    </>
                                  )}
                                  {quotaBlocked && (
                                    <p role="alert" className={styles.hint}>
                                      {t("geminiTrialExhaustedBlock")}{" "}
                                      <a
                                        href="/agents"
                                        onClick={(e) => {
                                          if (onNavigate) {
                                            e.preventDefault();
                                            onNavigate("agents");
                                          }
                                        }}
                                      >
                                        {t("goToAgents")}
                                      </a>
                                    </p>
                                  )}
                                </div>
                              )}
                          </div>
                        );
                      })}
                      {providers.includes("muse") && resolvedTaskRoute("muse") === "mcp" && (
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
                      <dd>
                        {providers.length
                          ? providers
                              .map((p) => {
                                const r = resolvedTaskRoute(p);
                                const m = resolvedTaskModel(p, r);
                                const label = providerName(p);
                                return m ? `${label} · ${m}` : label;
                              })
                              .join("、")
                          : t("noExecutor")}
                      </dd>
                      <dt>{t("runMode")}</dt>
                      <dd>{formatSchedule(scheduled ? schedule : null)}</dd>
                    </dl>
                    {scheduledByokWarning && (
                      <div className={styles.riskWarning} role="note">
                        <p>
                          {t("scheduledByokRiskNotice")}{" "}
                          <a href="/privacy">{t("privacyPolicyLink")}</a>
                        </p>
                        <label className={styles.check}>
                          <input
                            type="checkbox"
                            checked={scheduledRiskConfirmed}
                            onChange={(e) => setScheduledRiskConfirmed(e.target.checked)}
                          />
                          {t("scheduledByokRiskConfirm")}
                        </label>
                      </div>
                    )}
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
                      (step === 2 && hasGeminiQuotaBlock) ||
                      (step === 3 &&
                        Boolean(
                          center.pending ||
                          (model.dirty && !model.confirmation) ||
                          (scheduledByokWarning && !scheduledRiskConfirmed) ||
                          hasGeminiQuotaBlock,
                        ))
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
                      const initialRoutes: Record<string, ExecutionRoute> = {};
                      const initialModels: Record<string, string> = {};
                      const seedAssignments = [...currentAssignments, ...supersededAssignments];
                      for (const { assignment } of seedAssignments) {
                        if (initialRoutes[assignment.provider]) continue;
                        const g = persistent?.loaded
                          ? groupByProvider[assignment.provider]
                          : undefined;
                        if (g) {
                          const r = defaultExecutionRoute(
                            g,
                            persistent?.geminiTrial,
                            assignment.executionRoute,
                          );
                          initialRoutes[assignment.provider] = r;
                          const m = resolveDefaultModelId(g, r, assignment.modelId);
                          if (m) initialModels[assignment.provider] = m;
                        } else if (assignment.executionRoute) {
                          initialRoutes[assignment.provider] =
                            assignment.executionRoute as ExecutionRoute;
                          if (assignment.modelId)
                            initialModels[assignment.provider] = assignment.modelId;
                        }
                      }
                      const activeSupersededProviders = supersededAssignments
                        .map((row) => row.assignment.provider as string)
                        .filter((p) => available.some((v) => v.connection.provider === p));
                      setTaskRoutes(initialRoutes);
                      setTaskModels(initialModels);
                      setScheduledRiskConfirmed(false);
                      setProviders([
                        ...new Set([...center.executors.providers, ...activeSupersededProviders]),
                      ]);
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
                    {pendingConsent.needed && writable && selected.status === "active" && (
                      <div
                        className={styles.consentBanner}
                        role="region"
                        aria-label={t("pendingConsentTitle")}
                      >
                        <strong>{t("pendingConsentTitle")}</strong>
                        <p>
                          {t("pendingConsentBody", {
                            providers: pendingConsent.providers.map(providerName).join("、"),
                          })}
                        </p>
                        <div>
                          <button
                            type="button"
                            className={styles.primary}
                            disabled={busy || approvingConsent || runConnectionsPending}
                            onClick={() => void approvePendingConsent(pendingConsent.providers)}
                          >
                            {approvingConsent ? t("approvingConsent") : t("approveConsentAction")}
                          </button>
                        </div>
                      </div>
                    )}
                    {consentNotice && (
                      <p className={styles.notice} role="status">
                        {t("consentApprovedNotice")}
                      </p>
                    )}
                    {checklistNotice && (
                      <p className={styles.notice} role="status">
                        {checklistNotice}
                      </p>
                    )}
                    {readinessItems.length > 0 &&
                      center.executors.status === "ready" &&
                      !model.dirty &&
                      writable &&
                      selected.status === "active" &&
                      (scheduleSummary.needSetupCount === 0 && checklistForceOpenTask !== task ? (
                        <section
                          className={styles.readinessBanner}
                          aria-label={t("readiness.checklistTitle")}
                        >
                          <strong>
                            {t("readiness.allReadyBanner", { count: readinessItems.length })}
                          </strong>
                          <button
                            type="button"
                            className={styles.textButton}
                            onClick={() => setChecklistForceOpenTask(task ?? null)}
                          >
                            {t("readiness.viewDetails")}
                          </button>
                        </section>
                      ) : (
                        <section
                          id="next-steps-checklist"
                          className={styles.readinessCard}
                          aria-label={t("readiness.checklistTitle")}
                        >
                          <div className={styles.readinessHeader}>
                            <div>
                              <h3>{t("readiness.checklistTitle")}</h3>
                              <small className={styles.hint}>
                                {t("readiness.checklistSubtitle", {
                                  ready: scheduleSummary.readyCount,
                                  total: scheduleSummary.total,
                                  pending: scheduleSummary.needSetupCount,
                                })}
                              </small>
                            </div>
                            {scheduleSummary.needSetupCount === 0 && (
                              <button
                                type="button"
                                className={styles.textButton}
                                onClick={() => setChecklistForceOpenTask(null)}
                              >
                                {t("readiness.hideDetails")}
                              </button>
                            )}
                          </div>
                          <div className={styles.readinessList}>
                            {[...readinessItems]
                              .sort((a, b) => {
                                const rank = { negative: 0, warning: 1, positive: 2 };
                                return rank[a.tone] - rank[b.tone];
                              })
                              .map((item) => {
                                const label = providerName(item.provider);
                                const isBusyItem =
                                  busy ||
                                  checklistBusyProvider === item.provider ||
                                  (item.actionKind === "enable_chatgpt_work" &&
                                    work.state === "checking") ||
                                  (item.actionKind === "sync_updated_connection" &&
                                    runConnectionsPending);
                                const routeTag = item.modelId
                                  ? `${item.modelId}`
                                  : item.route === "platform_trial"
                                    ? "Trial"
                                    : "MCP";
                                return (
                                  <div className={styles.readinessItem} key={item.assignmentId}>
                                    <div className={styles.readinessItemHeader}>
                                      <span
                                        className={`${styles.executorBadge} ${toneClass(item.tone)}`}
                                      >
                                        <span
                                          className={styles.executorBadgeDot}
                                          aria-hidden="true"
                                        />
                                        {label} · {routeTag} · {t(`readiness.pill.${item.tone}`)}
                                      </span>
                                      {item.source && (
                                        <small className={styles.hint}>
                                          {t(`readiness.readySource.${item.source}`)}
                                        </small>
                                      )}
                                    </div>
                                    {item.stale && (
                                      <p className={styles.readinessStale}>
                                        {t("readiness.staleWarning")}
                                      </p>
                                    )}
                                    {item.tone === "positive" ? (
                                      <div className={styles.readinessItemActions}>
                                        <small className={styles.hint}>
                                          {item.source === "manual_pickup"
                                            ? t("readiness.readySummary.manual_pickup", {
                                                provider: label,
                                              })
                                            : item.source === "agent_reported"
                                              ? t("readiness.readySummary.agent_reported")
                                              : item.source === "owner_confirmed"
                                                ? t("readiness.readySummary.owner_confirmed")
                                                : item.provider === "gemini" &&
                                                    item.route === "platform_trial"
                                                  ? item.trialUnlimited
                                                    ? t(
                                                        "readiness.readySummary.platform_trial_unlimited",
                                                      )
                                                    : t("readiness.readySummary.platform_trial", {
                                                        remaining: item.trialRemaining ?? "—",
                                                        limit: item.trialLimit ?? 5,
                                                      })
                                                  : item.route === "api_key"
                                                    ? t("readiness.readySummary.api_key", {
                                                        model: item.modelId ?? "API",
                                                      })
                                                    : item.provider === "chatgpt"
                                                      ? t("readiness.readySummary.chatgpt_work")
                                                      : t("readiness.readySummary.claude_routine")}
                                        </small>
                                        {item.canRevoke && (
                                          <button
                                            type="button"
                                            className={styles.textButton}
                                            disabled={isBusyItem}
                                            onClick={() => void unmarkChecklistItem(item)}
                                          >
                                            {t("readiness.unmarkReady")}
                                          </button>
                                        )}
                                      </div>
                                    ) : (
                                      <>
                                        <p style={{ margin: 0 }}>
                                          {t(`readiness.actions.${item.actionKind}.todo`, {
                                            provider: label,
                                            remaining: item.trialRemaining ?? 0,
                                            limit: item.trialLimit ?? 5,
                                          })}
                                        </p>
                                        <p className={styles.readinessSkipped}>
                                          {t("readiness.ifSkippedLabel", {
                                            text: t(
                                              `readiness.actions.${item.actionKind}.skipped`,
                                              {
                                                provider: label,
                                              },
                                            ),
                                          })}
                                        </p>
                                        {item.actionKind === "configure_claude_routine" && (
                                          <div className={styles.readinessOptionGrid}>
                                            <div className={styles.readinessOptionBox}>
                                              <strong>{t("readiness.claudeAutoTitle")}</strong>
                                              {renderClaudeRoutineSteps()}
                                            </div>
                                            <div className={styles.readinessOptionBox}>
                                              <strong>{t("readiness.claudeManualTitle")}</strong>
                                              <small className={styles.hint}>
                                                {t("readiness.claudeManualFreeNote")}
                                              </small>
                                              <small className={styles.hint}>
                                                {t("readiness.claudeManualTimingHint")}
                                              </small>
                                              <PickupPhraseCard
                                                provider={label}
                                                phrase={localizedPickupPhrase(locale)}
                                              />
                                              {task && savedSchedule && (
                                                <MusePrompt
                                                  key={`${task}-claude-concise-${locale}`}
                                                  label={t("readiness.claudeSchedulePromptLabel")}
                                                  text={t(
                                                    "readiness.claudeConciseScheduledPrompt",
                                                    {
                                                      task: form?.name?.trim() || task,
                                                      schedule: formatSchedule(savedSchedule),
                                                      phrase: localizedPickupPhrase(locale),
                                                    },
                                                  )}
                                                />
                                              )}
                                              <div className={styles.readinessStepRow}>
                                                {currentAssignments.some(
                                                  (row) =>
                                                    row.assignment.assignmentId ===
                                                    item.assignmentId,
                                                ) && (
                                                  <button
                                                    type="button"
                                                    disabled={
                                                      isBusyItem || (!canStartRun && !running)
                                                    }
                                                    onClick={() =>
                                                      void startTestRunAndCopyPhrase(item)
                                                    }
                                                  >
                                                    {t("readiness.queueTestRunAndCopy")}
                                                  </button>
                                                )}
                                                <a
                                                  className={styles.buttonLink}
                                                  href={providerOutboundUrl(
                                                    "claude",
                                                    "chat",
                                                    mobileClient,
                                                  )}
                                                  {...linkTargetProps}
                                                >
                                                  {t("readiness.openClaudeChat")}
                                                </a>
                                              </div>
                                            </div>
                                          </div>
                                        )}
                                        {item.actionKind === "confirm_muse_setup" &&
                                          task &&
                                          savedSchedule && (
                                            <>
                                              <MusePrompt
                                                key={`${task}-concise-${locale}`}
                                                label={t("readiness.museConciseLabel")}
                                                text={t("readiness.museConciseScheduledPrompt", {
                                                  task,
                                                  schedule: formatSchedule(savedSchedule),
                                                  phrase: localizedPickupPhrase(locale),
                                                })}
                                              />
                                              {currentAssignments.some(
                                                (row) =>
                                                  row.assignment.assignmentId === item.assignmentId,
                                              ) && (
                                                <div className={styles.readinessStepRow}>
                                                  <button
                                                    type="button"
                                                    disabled={
                                                      isBusyItem || (!canStartRun && !running)
                                                    }
                                                    onClick={() =>
                                                      void startTestRunAndCopyPhrase(item)
                                                    }
                                                  >
                                                    {t("readiness.queueTestRunAndCopy")}
                                                  </button>
                                                </div>
                                              )}
                                            </>
                                          )}
                                        {item.actionKind === "confirm_pickup" && (
                                          <>
                                            <PickupPhraseCard
                                              provider={label}
                                              phrase={localizedPickupPhrase(locale)}
                                            />
                                            {currentAssignments.some(
                                              (row) =>
                                                row.assignment.assignmentId === item.assignmentId,
                                            ) && (
                                              <div className={styles.readinessStepRow}>
                                                <button
                                                  type="button"
                                                  disabled={
                                                    isBusyItem || (!canStartRun && !running)
                                                  }
                                                  onClick={() =>
                                                    void startTestRunAndCopyPhrase(item)
                                                  }
                                                >
                                                  {t("readiness.queueTestRunAndCopy")}
                                                </button>
                                              </div>
                                            )}
                                          </>
                                        )}
                                        {chatgptWorkFallbackPrompt?.assignmentId ===
                                          item.assignmentId && (
                                          <div className={styles.notice} role="status">
                                            <span>{t("readiness.chatgptWorkStillMissing")}</span>
                                            {currentAssignments.some(
                                              (row) =>
                                                row.assignment.assignmentId === item.assignmentId,
                                            ) && (
                                              <button
                                                type="button"
                                                disabled={isBusyItem || (!canStartRun && !running)}
                                                onClick={() => void startTestRunAndCopyPhrase(item)}
                                              >
                                                {t("readiness.queueTestRunAndCopy")}
                                              </button>
                                            )}
                                            <button
                                              type="button"
                                              disabled={isBusyItem}
                                              onClick={() => onNavigate?.("agents")}
                                            >
                                              {t("workSetup")}
                                            </button>
                                            <button
                                              type="button"
                                              disabled={isBusyItem}
                                              onClick={() => void confirmChatgptManualPickup(item)}
                                            >
                                              {t("readiness.confirmManualPickupOnly")}
                                            </button>
                                          </div>
                                        )}
                                        <div className={styles.readinessItemActions}>
                                          {(item.actionKind === "enable_chatgpt_work" ||
                                            item.actionKind === "upgrade_gemini_byok" ||
                                            item.actionKind === "reconnect_agent" ||
                                            item.actionKind === "upgrade_mcp_v4") && (
                                            <button
                                              type="button"
                                              onClick={() => onNavigate?.("agents")}
                                            >
                                              {t("goToAgents")}
                                            </button>
                                          )}
                                          <button
                                            type="button"
                                            className={styles.primary}
                                            disabled={isBusyItem || approvingConsent}
                                            onClick={() => void verifyChecklistItem(item)}
                                          >
                                            {checklistBusyProvider === item.provider
                                              ? t("readiness.verifying")
                                              : item.actionKind === "approve_consent"
                                                ? t("approveConsentAction")
                                                : item.actionKind === "resync_server_keys"
                                                  ? t("readiness.resyncKeysAction")
                                                  : item.actionKind === "sync_updated_connection"
                                                    ? t("readiness.syncConnectionAction")
                                                    : t("readiness.verifyAndMarkReady")}
                                          </button>
                                        </div>
                                      </>
                                    )}
                                  </div>
                                );
                              })}
                          </div>
                        </section>
                      ))}
                    {!savedSchedule &&
                      writable &&
                      !model.dirty &&
                      selected.status === "active" &&
                      center.executors.status === "ready" &&
                      readinessItems.some(
                        (item) =>
                          item.provider === "claude" &&
                          item.route === "mcp" &&
                          !item.autoWake &&
                          item.tone === "positive",
                      ) && (
                        <details className={styles.manualWakeDrawer}>
                          <summary>{t("readiness.claudeManualUpgradeSummary")}</summary>
                          <div className={styles.manualWakeBody}>
                            <p style={{ margin: 0 }}>{t("readiness.claudeManualUpgradeBody")}</p>
                            {renderClaudeRoutineSteps()}
                          </div>
                        </details>
                      )}
                    {byokRunNotice && (
                      <p className={styles.notice} role="status">
                        {t(byokRunNotice.done ? "byokComplete" : "byokRunning", {
                          provider: providerName(byokRunNotice.provider),
                        })}
                      </p>
                    )}
                    {localImportSaved && (
                      <p className={styles.notice} role="status">
                        {t("localImportSaved")}
                      </p>
                    )}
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
                        ) : readinessItems.length > 0 ? (
                          <div className={styles.executorBadges}>
                            {readinessItems.map((item) => {
                              const label = providerName(item.provider);
                              const suffix = item.modelId
                                ? `${item.modelId}`
                                : item.route === "platform_trial"
                                  ? "Trial"
                                  : "MCP";
                              return (
                                <button
                                  key={item.assignmentId}
                                  type="button"
                                  className={`${styles.executorBadge} ${toneClass(item.tone)}`}
                                  onClick={() => {
                                    setChecklistForceOpenTask(task ?? null);
                                    if (typeof document !== "undefined") {
                                      document
                                        .getElementById("next-steps-checklist")
                                        ?.scrollIntoView({ behavior: "smooth", block: "nearest" });
                                    }
                                  }}
                                >
                                  <span className={styles.executorBadgeDot} aria-hidden="true" />
                                  {label} · {suffix} · {t(`readiness.pill.${item.tone}`)}
                                </button>
                              );
                            })}
                          </div>
                        ) : (
                          center.executors.providers.map(providerName).join("、") || t("noExecutor")
                        )}
                      </dd>
                      <dt>{t("runMode")}</dt>
                      <dd>
                        {formatSchedule(savedSchedule)}
                        {savedSchedule && scheduleSummary.total > 0 && (
                          <small className={styles.hint}>
                            {scheduleSummary.mode === "all_auto_wake"
                              ? t("readiness.scheduleSummary.allAutoWake", {
                                  total: scheduleSummary.total,
                                })
                              : scheduleSummary.mode === "all_ready"
                                ? hasReportedPlan &&
                                  scheduleSummary.autoWakeCount === 0 &&
                                  readinessItems.every((item) => item.source === "agent_reported")
                                  ? t("agentReportedPlan")
                                  : t("readiness.scheduleSummary.allReady", {
                                      total: scheduleSummary.total,
                                    })
                                : t("readiness.scheduleSummary.partial", {
                                    autoWake: scheduleSummary.autoWakeCount,
                                    pending: scheduleSummary.needSetupCount,
                                  })}
                          </small>
                        )}
                        {savedSchedule && scheduleSummary.total === 0 && (
                          <small className={styles.hint}>
                            {hasReportedPlan ? t("agentReportedPlan") : t("planUnconfirmed")}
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
                    {task &&
                      muse &&
                      (!museHasApiKey || (muse.executionRoute ?? "mcp") === "mcp") &&
                      center.enabled &&
                      writable &&
                      selected.status === "active" &&
                      !(
                        Boolean(savedSchedule) &&
                        !waitingForMuse(currentRequest) &&
                        (runConnectionsPending ||
                          readinessItems.some(
                            (item) =>
                              item.provider === "muse" && item.actionKind === "confirm_muse_setup",
                          ))
                      ) && (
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
                              text={manualPrompt()}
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
                                phrase: localizedPickupPhrase(locale),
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
                    {!running &&
                      writable &&
                      selected.status === "active" &&
                      center.enabled &&
                      Boolean(persistent) &&
                      !runConnectionsPending &&
                      !hasChatGptPaidOrMcp && (
                        <section className={styles.freeFallback} aria-label={t("chatgptFreeTitle")}>
                          <strong>{t("chatgptFreeTitle")}</strong>
                          <small className={styles.hint}>{t("chatgptFreeHint")}</small>
                          <div className={styles.freeActions}>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void copyFreePacketAndOpen()}
                            >
                              {t("copyPacketOpenChatgpt")}
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => {
                                setLocalImportTitle(form.name);
                                setLocalImportMarkdown("");
                                setLocalImportSaved(false);
                                setImportingFreeReport(true);
                              }}
                            >
                              {t("pasteReportBack")}
                            </button>
                          </div>
                          {packetCopyNotice === "copied" && (
                            <small role="status">{t("packetCopiedOpenHint")}</small>
                          )}
                        </section>
                      )}
                    <footer className={styles.footer}>
                      <button
                        className={styles.textButton}
                        disabled={busy || !center.enabled}
                        onClick={() => setDeleting(true)}
                      >
                        {t("delete")}
                      </button>
                      {(!muse || museHasApiKey || currentAssignments.length > 1 || running) && (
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
                              const nextRunRoutes: Record<string, ExecutionRoute> = {};
                              const nextRunModels: Record<string, string> = {};
                              if (!runConnectionsPending) {
                                for (const row of directRun) {
                                  const a = row.assignment;
                                  const g = groupByProvider[a.provider];
                                  const r = g
                                    ? defaultExecutionRoute(
                                        g,
                                        persistent?.geminiTrial,
                                        a.executionRoute,
                                      )
                                    : ((a.executionRoute as ExecutionRoute) ??
                                      (a.provider === "gemini" ? "platform_trial" : "mcp"));
                                  nextRunRoutes[a.assignmentId] = r;
                                  const m = g
                                    ? resolveDefaultModelId(g, r, a.modelId)
                                    : (a.modelId ?? null);
                                  if (m) nextRunModels[a.assignmentId] = m;
                                }
                              }
                              setRunRoutes(nextRunRoutes);
                              setRunModels(nextRunModels);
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
          <p className={styles.hint}>
            {t(
              (() => {
                if (runConnectionsPending) return "requestRunHint";
                const selectedRows = directRun.filter((a) =>
                  runAgents.includes(a.assignment.assignmentId),
                );
                if (!selectedRows.length) return "requestRunHint";
                const allAutoWake = selectedRows.every(
                  (a) =>
                    resolveWakeCapability(
                      a.assignment.provider,
                      resolvedRunRoute(a.assignment),
                      groupByProvider[a.assignment.provider],
                      work.state,
                      persistent?.geminiTrial,
                    ) === "auto_wake",
                );
                if (!allAutoWake) return "requestRunHint";
                if (
                  selectedRows.every(
                    (a) =>
                      a.assignment.provider === "chatgpt" &&
                      resolvedRunRoute(a.assignment) === "mcp" &&
                      work.state === "ready",
                  )
                ) {
                  return "workRunHint";
                }
                if (
                  selectedRows.some(
                    (a) =>
                      a.assignment.provider === "claude" &&
                      resolvedRunRoute(a.assignment) === "mcp",
                  )
                ) {
                  return "autoWakeRunHint";
                }
                return "requestRunHint";
              })(),
            )}
          </p>
          {runConnectionsPending ? (
            <LoadingIndicator busy hasContent={false} label={t("loading")} />
          ) : (
            <fieldset>
              <legend>{t("executors")}</legend>
              {directRun.map((a) => {
                const aid = a.assignment.assignmentId;
                const provider = a.assignment.provider;
                const g = groupByProvider[provider];
                const checked = runAgents.includes(aid);
                const routes = g
                  ? resolveAvailableRoutes(g, persistent?.geminiTrial)
                  : ([provider === "gemini" ? "platform_trial" : "mcp"] as ExecutionRoute[]);
                const r = resolvedRunRoute(a.assignment);
                const m = resolvedRunModel(a.assignment, r);
                const models = g?.availableModels?.length
                  ? g.availableModels
                  : (g?.apiKey?.availableModels ?? []);
                const quotaBlocked = isGeminiTrialBlocked(provider, r, g, persistent?.geminiTrial);
                return (
                  <div className={styles.executorItem} key={aid}>
                    <label className={styles.check}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) =>
                          setRunAgents((v) =>
                            e.target.checked ? [...v, aid] : v.filter((id) => id !== aid),
                          )
                        }
                      />
                      {providerName(provider)}
                    </label>
                    {checked &&
                      (routes.length > 1 ||
                        (routes.length > 0 && r !== "mcp") ||
                        g?.tracks.apiKey ||
                        g?.tracks.platformTrial ||
                        (provider === "gemini" && routes.length > 0)) && (
                        <div className={styles.executorConfig}>
                          {routes.length > 0 && (
                            <label>
                              {t("executionRouteFor", { provider: providerName(provider) })}
                              <select
                                aria-label={t("executionRouteFor", {
                                  provider: providerName(provider),
                                })}
                                value={r}
                                onChange={(e) => {
                                  const nextRoute = e.target.value as ExecutionRoute;
                                  setRunRoutes((prev) => ({ ...prev, [aid]: nextRoute }));
                                  if (nextRoute === "api_key" && g) {
                                    const defModel = resolveDefaultModelId(g, nextRoute);
                                    if (defModel) {
                                      setRunModels((prev) => ({ ...prev, [aid]: defModel }));
                                    }
                                  }
                                }}
                              >
                                {routes.map((opt) => (
                                  <option key={opt} value={opt}>
                                    {opt === "platform_trial"
                                      ? isGeminiTrialUnlimited(persistent?.geminiTrial)
                                        ? t("routes.platform_trial_unlimited")
                                        : t("routes.platform_trial", {
                                            remaining: effectiveGeminiTrialRemaining(
                                              persistent?.geminiTrial,
                                            ),
                                            limit: persistent?.geminiTrial?.userLimit ?? 5,
                                          })
                                      : t(`routes.${opt}`)}
                                  </option>
                                ))}
                              </select>
                            </label>
                          )}
                          {r === "api_key" && (
                            <>
                              {models.length > 0 && (
                                <label>
                                  {t("modelSelectFor", { provider: providerName(provider) })}
                                  <select
                                    aria-label={t("modelSelectFor", {
                                      provider: providerName(provider),
                                    })}
                                    value={m ?? ""}
                                    onChange={(e) =>
                                      setRunModels((prev) => ({ ...prev, [aid]: e.target.value }))
                                    }
                                  >
                                    {models.map((item) => (
                                      <option
                                        key={item.modelId}
                                        value={item.modelId}
                                        disabled={item.status === "paid_tier_required"}
                                      >
                                        {item.displayName}
                                        {item.status === "paid_tier_required"
                                          ? ` (${t("paidTierRequired")})`
                                          : ""}
                                      </option>
                                    ))}
                                  </select>
                                </label>
                              )}
                              <small className={styles.hint}>{t("byokBillingReminder")}</small>
                            </>
                          )}
                          {quotaBlocked && (
                            <p role="alert" className={styles.hint}>
                              {t("geminiTrialExhaustedBlock")}{" "}
                              <a
                                href="/agents"
                                onClick={(e) => {
                                  if (onNavigate) {
                                    e.preventDefault();
                                    onNavigate("agents");
                                  }
                                }}
                              >
                                {t("goToAgents")}
                              </a>
                            </p>
                          )}
                        </div>
                      )}
                  </div>
                );
              })}
            </fieldset>
          )}
          <button
            className={styles.primary}
            disabled={
              busy ||
              runConnectionsPending ||
              !canStartRun ||
              !chosenAgentsCurrent ||
              directRun.some(
                (a) =>
                  runAgents.includes(a.assignment.assignmentId) &&
                  isGeminiTrialBlocked(
                    a.assignment.provider,
                    resolvedRunRoute(a.assignment),
                    groupByProvider[a.assignment.provider],
                    persistent?.geminiTrial,
                  ),
              )
            }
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
            const matched = assignments.find(
              (a) => a.assignment.assignmentId === e.assignmentId,
            )?.assignment;
            const provider = matched?.provider ?? "agent";
            const r = (e.executionRoute ??
              matched?.executionRoute ??
              (provider === "gemini" ? "platform_trial" : "mcp")) as ExecutionRoute;
            const wakeCap = resolveWakeCapability(
              provider,
              r,
              groupByProvider[provider],
              work.state,
              persistent?.geminiTrial,
            );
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
                r === "mcp" &&
                e.stage === "waiting" &&
                waitingForMuse(progressRequest) ? (
                  <MusePrompt
                    key={progressRequest!.snapshot.requestId + locale}
                    label={t("manualInstruction")}
                    text={manualPrompt()}
                  />
                ) : e.stage === "waiting" && wakeCap === "conversational_pickup" ? (
                  <PickupPhraseCard
                    provider={providerName(provider)}
                    providerId={provider}
                    phrase={localizedPickupPhrase(locale)}
                    showOpenLink
                  />
                ) : null}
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
        id="chatgpt-free-import"
        identity={`${center.scope}:${task}:free-import`}
        open={importingFreeReport && Boolean(center.scope) && Boolean(task)}
        title={t("localImportTitle")}
        closeLabel={t("close")}
        onClose={() => setImportingFreeReport(false)}
      >
        <div className={styles.form}>
          <label>
            {t("localImportReportTitle")}
            <input
              type="text"
              maxLength={160}
              value={localImportTitle}
              onChange={(e) => setLocalImportTitle(e.target.value)}
            />
          </label>
          <label>
            {t("localImportMarkdown")}
            <textarea
              rows={8}
              value={localImportMarkdown}
              placeholder={t("localImportMarkdownPlaceholder")}
              onChange={(e) => setLocalImportMarkdown(e.target.value)}
            />
          </label>
          <div className={styles.footer}>
            <button type="button" onClick={() => setImportingFreeReport(false)}>
              {t("cancel")}
            </button>
            <button
              type="button"
              className={styles.primary}
              disabled={busy || !localImportMarkdown.trim()}
              onClick={() => void submitLocalReport()}
            >
              {t("saveEncryptedReport")}
            </button>
          </div>
        </div>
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
        {deleteIsScheduled && deleteNeedsExternalCancel && (
          <div
            className={styles.riskWarning}
            role="region"
            aria-label={t("deleteAgentActionTitle")}
          >
            <strong>{t("deleteAgentActionTitle")}</strong>
            <ul className={styles.deleteGuidanceList}>
              {deleteHasMuseMcp && <li>{t("deleteMuseScheduleAction")}</li>}
              {deleteHasClaudeMcp && <li>{t("deleteClaudeScheduleAction")}</li>}
              {deleteHasChatgptMcp ? (
                <li>{t("deleteAutoStopWithChatgptNote")}</li>
              ) : (
                deleteHasCloudScheduled && <li>{t("deleteAutoStopCloudOnlyNote")}</li>
              )}
            </ul>
            <MusePrompt
              key={`${task ?? "task"}:delete-cancel:${locale}`}
              label={t("deleteCancelPromptLabel")}
              text={deleteCancelPrompt}
              extraActions={
                <>
                  {deleteHasMuseMcp && (
                    <a
                      className={styles.buttonLink}
                      href={providerOutboundUrl("muse", "chat", mobileClient)}
                      {...linkTargetProps}
                    >
                      {t("openProviderAction", { provider: "Muse" })}
                    </a>
                  )}
                  {deleteHasClaudeMcp && (
                    <a
                      className={styles.buttonLink}
                      href={providerOutboundUrl("claude", "chat", mobileClient)}
                      {...linkTargetProps}
                    >
                      {t("openProviderAction", { provider: "Claude" })}
                    </a>
                  )}
                </>
              }
            />
          </div>
        )}
        {deleteIsScheduled &&
          !deleteNeedsExternalCancel &&
          (deleteHasChatgptMcp || deleteHasCloudScheduled) && (
            <div className={styles.pickupBox} role="note">
              <strong>{t("deleteAutoStopTitle")}</strong>
              <p className={styles.deleteGuidanceText}>
                {t(deleteHasChatgptMcp ? "deleteAutoStopChatgptOnly" : "deleteAutoStopCloudOnly")}
              </p>
            </div>
          )}
        {!deleteIsScheduled && deleteNeedsExternalCancel && (
          <p className={styles.hint}>{t("deleteManualAgentCronHint")}</p>
        )}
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
