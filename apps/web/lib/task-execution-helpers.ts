import type {
  ApiKeySummary,
  ByokModelInfo,
  ExecutionRoute,
  GeminiTrialQuota,
  ProviderId,
  ProviderTracks,
  RoutineTriggerSummary,
} from "./connection-summary";
import type { ResourceBindingMetadata } from "./encrypted-types";
import type { PersistentConnectionView } from "./persistent-experience-controller";

export const ALL_EXECUTOR_PROVIDERS: readonly ProviderId[] = [
  "muse",
  "chatgpt",
  "claude",
  "gemini",
] as const;

export function providerDisplayName(provider: string): string {
  switch (provider) {
    case "muse":
      return "Muse";
    case "chatgpt":
      return "ChatGPT";
    case "claude":
      return "Claude";
    case "gemini":
      return "Gemini";
    default:
      return "Agent";
  }
}

export type ExecutorGroupView = {
  provider: ProviderId;
  current: PersistentConnectionView | null;
  legacyMcp?: boolean;
  availableModels: ByokModelInfo[];
  defaultModelId: string | null;
  preferredRoute: ExecutionRoute | null;
  tracks: ProviderTracks;
  apiKey: ApiKeySummary;
  routineTrigger: RoutineTriggerSummary | null;
  dispatchMode: "auto_wake" | "conversational_pickup" | "unconnected";
};

export function isGeminiTrialUnlimited(geminiTrial: GeminiTrialQuota | null | undefined): boolean {
  return Boolean(geminiTrial?.enabled && geminiTrial.unlimited === true);
}

export function effectiveGeminiTrialRemaining(
  geminiTrial: GeminiTrialQuota | null | undefined,
): number {
  if (!geminiTrial || !geminiTrial.enabled) return 0;
  if (geminiTrial.unlimited === true) return Number.MAX_SAFE_INTEGER;
  if (geminiTrial.exhausted || geminiTrial.globalExhausted) return 0;
  const userLeft = Math.max(0, geminiTrial.userLimit - geminiTrial.userUsed);
  const globalLeft = Math.max(0, geminiTrial.globalLimit - geminiTrial.globalUsed);
  return Math.max(0, Math.min(geminiTrial.remainingRuns, userLeft, globalLeft));
}

export function resolveAvailableRoutes(
  group: Pick<ExecutorGroupView, "provider" | "current" | "tracks">,
  geminiTrial?: GeminiTrialQuota | null,
): ExecutionRoute[] {
  const routes: ExecutionRoute[] = [];
  const clientId = group.current?.connection.clientId ?? "";
  const hasMcp =
    group.provider !== "gemini" &&
    (group.tracks.mcp ||
      (Boolean(group.current) &&
        group.tracks.hasTokenSealedKeys !== false &&
        !clientId.startsWith("direct_")));
  if (hasMcp) routes.push("mcp");
  if (group.tracks.apiKey) routes.push("api_key");
  if (
    group.provider === "gemini" &&
    (group.tracks.platformTrial || geminiTrial?.enabled === true)
  ) {
    routes.push("platform_trial");
  }
  return routes;
}

export function defaultExecutionRoute(
  group: Pick<ExecutorGroupView, "provider" | "current" | "tracks" | "preferredRoute">,
  geminiTrial?: GeminiTrialQuota | null,
  configuredRoute?: ExecutionRoute | null,
): ExecutionRoute {
  const routes = resolveAvailableRoutes(group, geminiTrial);
  const geminiTrialRemaining =
    group.provider === "gemini" ? effectiveGeminiTrialRemaining(geminiTrial) : 0;
  if (
    group.provider === "gemini" &&
    configuredRoute === "platform_trial" &&
    geminiTrialRemaining <= 0 &&
    routes.includes("api_key")
  ) {
    return "api_key";
  }
  if (configuredRoute && routes.includes(configuredRoute)) return configuredRoute;
  if (!routes.length && configuredRoute) return configuredRoute;
  // Always pre-select MCP subscription by default when dual-track and no per-task route is configured.
  if (routes.includes("mcp")) return "mcp";
  if (
    group.provider === "gemini" &&
    routes.includes("platform_trial") &&
    geminiTrialRemaining > 0
  ) {
    return "platform_trial";
  }
  if (routes.includes("api_key")) return "api_key";
  if (routes.includes("platform_trial")) return "platform_trial";
  return routes[0] ?? (group.provider === "gemini" ? "platform_trial" : "mcp");
}

export function resolveDefaultModelId(
  group: Pick<ExecutorGroupView, "availableModels" | "defaultModelId" | "apiKey">,
  route: ExecutionRoute,
  configuredModelId?: string | null,
): string | null {
  if (route !== "api_key") return null;
  const models = group.availableModels?.length
    ? group.availableModels
    : (group.apiKey?.availableModels ?? []);
  const findSelectable = (id: string | null | undefined) => {
    if (!id) return null;
    const match = models.find((m) => m.modelId === id);
    if (match) return match.status === "paid_tier_required" ? null : match.modelId;
    return id;
  };
  return (
    findSelectable(configuredModelId) ??
    findSelectable(group.defaultModelId ?? group.apiKey?.defaultModelId) ??
    models.find((m) => m.status !== "paid_tier_required")?.modelId ??
    null
  );
}

export function isGeminiTrialBlocked(
  provider: string,
  route: ExecutionRoute,
  group: Pick<ExecutorGroupView, "tracks"> | undefined,
  geminiTrial: GeminiTrialQuota | null | undefined,
): boolean {
  if (provider !== "gemini" || route !== "platform_trial") return false;
  if (group?.tracks.apiKey) return false;
  return effectiveGeminiTrialRemaining(geminiTrial) <= 0;
}

export function isClaudeRoutineActive(
  group: Pick<ExecutorGroupView, "routineTrigger"> | undefined,
): boolean {
  return Boolean(
    group?.routineTrigger?.configured &&
    (!group.routineTrigger.autoWakeStatus || group.routineTrigger.autoWakeStatus === "active"),
  );
}

export function isLegacyMcpConnection(
  group?:
    (Pick<ExecutorGroupView, "provider" | "current" | "tracks"> & { legacyMcp?: boolean }) | null,
): boolean {
  if (!group || group.provider === "gemini" || !group.current) return false;
  if (typeof group.legacyMcp === "boolean") return group.legacyMcp;
  return Boolean(group.tracks.mcp && group.tracks.hasTokenSealedKeys === false);
}

export function resolveWakeCapability(
  provider: string,
  route: ExecutionRoute,
  group:
    | (Pick<ExecutorGroupView, "provider" | "current" | "routineTrigger" | "tracks"> & {
        legacyMcp?: boolean;
      })
    | undefined,
  workState?: string | null,
  geminiTrial?: GeminiTrialQuota | null,
): "auto_wake" | "conversational_pickup" {
  if (route === "api_key") return "auto_wake";
  if (provider === "gemini" && route === "platform_trial") {
    return effectiveGeminiTrialRemaining(geminiTrial) > 0 ? "auto_wake" : "conversational_pickup";
  }
  if (route === "mcp" && isLegacyMcpConnection(group)) {
    return "conversational_pickup";
  }
  if (provider === "chatgpt" && route === "mcp") {
    return workState === "ready" ? "auto_wake" : "conversational_pickup";
  }
  if (provider === "claude" && route === "mcp") {
    return isClaudeRoutineActive(group) ? "auto_wake" : "conversational_pickup";
  }
  return "conversational_pickup";
}

export function localizedPickupPhrase(locale: string): string {
  const norm = (typeof locale === "string" ? locale : "en").toLowerCase().replaceAll("_", "-");
  if (
    norm.startsWith("zh-hant") ||
    norm.startsWith("zh-tw") ||
    norm.startsWith("zh-hk") ||
    norm.startsWith("zh-mo") ||
    norm.includes("-hant")
  ) {
    return "執行我的 Foliocrew 待辦";
  }
  if (norm.startsWith("zh")) {
    return "运行我的 Foliocrew 待办";
  }
  return "Run my due Foliocrew tasks";
}

export function needsScheduledByokRiskWarning(
  scheduled: boolean,
  selectedProviders: readonly string[],
  routeByProvider: Record<string, ExecutionRoute | undefined>,
): boolean {
  if (!scheduled || !selectedProviders.length) return false;
  return selectedProviders.some((p) => {
    const route = routeByProvider[p] ?? "mcp";
    return route === "api_key" || route === "platform_trial";
  });
}

export type ChatGptFreePacketHeaders = {
  taskLabel: string;
  goalLabel: string;
  contextLabel: string;
  outputLabel: string;
  emptyContext: string;
  responseDirective: string;
};

export function buildChatGptFreePacket({
  taskName,
  goal,
  inputs,
  headers,
}: {
  taskName: string;
  goal: string;
  inputs: unknown[];
  headers: ChatGptFreePacketHeaders;
}): string {
  const cleanName = taskName.trim() || "Foliocrew Task";
  const cleanGoal = goal.trim();
  const contextBlock = inputs.length
    ? "```json\n" + JSON.stringify(inputs, null, 2) + "\n```"
    : headers.emptyContext;
  return [
    `## ${headers.taskLabel}: ${cleanName}`,
    "",
    `### ${headers.goalLabel}`,
    cleanGoal,
    "",
    `### ${headers.contextLabel}`,
    contextBlock,
    "",
    `### ${headers.outputLabel}`,
    headers.responseDirective,
  ].join("\n");
}

export type PendingConsentInfo = {
  needed: boolean;
  providers: ProviderId[];
  missingRefs: string[];
};

export function detectPendingConsent({
  record,
  resourceBindings,
  missingByProvider,
}: {
  record: Record<string, any> | undefined;
  resourceBindings: ResourceBindingMetadata[];
  missingByProvider?: Partial<Record<ProviderId, boolean>>;
}): PendingConsentInfo {
  const raw = record?.pendingConsentAssignments;
  const providers: ProviderId[] = [];
  const missingRefs: string[] = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === "string" && ALL_EXECUTOR_PROVIDERS.includes(item as ProviderId)) {
        providers.push(item as ProviderId);
      } else if (
        item &&
        typeof item === "object" &&
        ALL_EXECUTOR_PROVIDERS.includes(item.provider as ProviderId)
      ) {
        providers.push(item.provider as ProviderId);
        if (Array.isArray(item.missingRefs)) {
          for (const ref of item.missingRefs) {
            if (typeof ref === "string") missingRefs.push(ref);
            else if (ref && typeof ref === "object" && typeof ref.kind === "string")
              missingRefs.push(`${ref.kind}:${ref.resourceId ?? ""}`);
          }
        }
      }
    }
  } else if (raw && typeof raw === "object") {
    for (const [key, value] of Object.entries(raw)) {
      if (ALL_EXECUTOR_PROVIDERS.includes(key as ProviderId)) {
        providers.push(key as ProviderId);
      }
      if (value && typeof value === "object" && Array.isArray((value as any).missingRefs)) {
        for (const ref of (value as any).missingRefs) {
          if (typeof ref === "string") missingRefs.push(ref);
          else if (ref && typeof ref === "object" && typeof ref.kind === "string")
            missingRefs.push(`${ref.kind}:${ref.resourceId ?? ""}`);
        }
      }
    }
  }
  if (!providers.length && missingByProvider && resourceBindings.length && record?.rules) {
    for (const p of ALL_EXECUTOR_PROVIDERS) {
      if (missingByProvider[p]) providers.push(p);
    }
  }
  return {
    needed: providers.length > 0,
    providers: [...new Set(providers)],
    missingRefs: [...new Set(missingRefs)],
  };
}

export type ReadinessTone = "positive" | "warning" | "negative";
export type ReadinessSourceKind =
  "auto_wake_verified" | "agent_reported" | "owner_confirmed" | "manual_pickup";
export type ReadinessActionKind =
  | "none"
  | "approve_consent"
  | "upgrade_gemini_byok"
  | "select_available_model"
  | "reconnect_agent"
  | "upgrade_mcp_v4"
  | "enable_chatgpt_work"
  | "configure_claude_routine"
  | "confirm_muse_setup"
  | "confirm_pickup"
  | "resync_server_keys"
  | "sync_updated_connection";

export type ExecutorReadinessItem = {
  assignmentId: string;
  provider: ProviderId;
  route: ExecutionRoute;
  modelId: string | null;
  connectionId: string;
  taskVersion: number;
  executionEpoch: number;
  ruleVersion: number;
  assignmentVersion: number;
  tone: ReadinessTone;
  source: ReadinessSourceKind | null;
  actionKind: ReadinessActionKind;
  stale: boolean;
  staleReasons: string[];
  autoWake: boolean;
  canRevoke: boolean;
  confirmationKind: "external_schedule" | "conversational_pickup" | null;
  trialRemaining?: number;
  trialLimit?: number;
  trialUnlimited?: boolean;
};

export function computeExecutorReadiness({
  currentAssignments,
  supersededAssignments = [],
  scheduled,
  activeRuleVersion,
  groupByProvider,
  workState,
  geminiTrial,
  pendingConsentProviders,
  readinessState,
  connectionsPending = false,
}: {
  currentAssignments: readonly Record<string, any>[];
  supersededAssignments?: readonly Record<string, any>[];
  scheduled: boolean;
  activeRuleVersion?: number | null;
  groupByProvider: Partial<Record<string, ExecutorGroupView>>;
  workState?: string | null;
  geminiTrial?: GeminiTrialQuota | null;
  pendingConsentProviders?: readonly ProviderId[];
  readinessState?: { items?: Array<Record<string, any>> } | null;
  connectionsPending?: boolean;
}): ExecutorReadinessItem[] {
  const blockedConsent = new Set<string>(pendingConsentProviders ?? []);
  const ackByAssignment = new Map<string, Record<string, any>>();
  for (const entry of readinessState?.items ?? []) {
    if (entry?.ack?.assignmentId) ackByAssignment.set(entry.ack.assignmentId, entry);
  }
  const activeItems = currentAssignments.map(({ assignment, plan }) => {
    const provider = assignment.provider as ProviderId;
    const g = groupByProvider[provider];
    const route = g
      ? defaultExecutionRoute(
          g,
          geminiTrial,
          assignment.executionRoute as ExecutionRoute | undefined,
        )
      : ((assignment.executionRoute as ExecutionRoute) ??
        (provider === "gemini" ? "platform_trial" : "mcp"));
    const modelId = route === "api_key" ? (assignment.modelId ?? g?.defaultModelId ?? null) : null;
    const connectionId = String(assignment.credential?.connectionId ?? "");
    const liveRuleVersion = activeRuleVersion ?? assignment.ruleVersion;
    const base = {
      assignmentId: String(assignment.assignmentId),
      provider,
      route,
      modelId,
      connectionId,
      taskVersion: Number(assignment.taskVersion),
      executionEpoch: Number(assignment.executionEpoch),
      ruleVersion: Number(liveRuleVersion),
      assignmentVersion: Number(assignment.assignmentVersion),
    };
    const ackEntry = ackByAssignment.get(base.assignmentId);
    const ack = ackEntry?.ack;
    const localReasons: string[] = Array.isArray(ackEntry?.staleReasons)
      ? [...ackEntry.staleReasons]
      : [];
    if (ack) {
      if (ack.confirmedTaskVersion !== base.taskVersion && !localReasons.includes("task_version"))
        localReasons.push("task_version");
      if (
        ack.confirmedExecutionEpoch !== base.executionEpoch &&
        !localReasons.includes("execution_epoch")
      )
        localReasons.push("execution_epoch");
      if (ack.confirmedRuleVersion !== base.ruleVersion && !localReasons.includes("rule_version"))
        localReasons.push("rule_version");
      if (
        ack.confirmedAssignmentVersion !== base.assignmentVersion &&
        !localReasons.includes("assignment_version")
      )
        localReasons.push("assignment_version");
      if (ack.confirmedRoute !== route && !localReasons.includes("route"))
        localReasons.push("route");
      if (ack.confirmedConnectionId !== connectionId && !localReasons.includes("connection"))
        localReasons.push("connection");
    }
    const stale = Boolean(ackEntry && (ackEntry.stale || localReasons.length > 0));
    const validAck = Boolean(ackEntry && !stale);

    const make = (
      patch: Omit<ExecutorReadinessItem, keyof typeof base | "stale" | "staleReasons"> & {
        stale?: boolean;
        staleReasons?: string[];
      },
    ): ExecutorReadinessItem => ({
      ...base,
      stale,
      staleReasons: localReasons,
      ...patch,
    });

    if (blockedConsent.has(provider)) {
      return make({
        tone: "negative",
        source: null,
        actionKind: "approve_consent",
        autoWake: false,
        canRevoke: false,
        confirmationKind: null,
      });
    }
    if (!connectionsPending && g && isGeminiTrialBlocked(provider, route, g, geminiTrial)) {
      return make({
        tone: "negative",
        source: null,
        actionKind: "upgrade_gemini_byok",
        autoWake: false,
        canRevoke: false,
        confirmationKind: null,
        trialRemaining: effectiveGeminiTrialRemaining(geminiTrial),
        trialLimit: geminiTrial?.userLimit ?? 5,
      });
    }
    if (route === "api_key" && modelId && g) {
      const models = g.availableModels?.length
        ? g.availableModels
        : (g.apiKey?.availableModels ?? []);
      const matched = models.find((m) => m.modelId === modelId);
      if (matched?.status === "paid_tier_required") {
        return make({
          tone: "negative",
          source: null,
          actionKind: "select_available_model",
          autoWake: false,
          canRevoke: false,
          confirmationKind: null,
        });
      }
    }
    if (
      route === "mcp" &&
      g?.current &&
      !["active", "expiring"].includes(g.current.credential?.status ?? "")
    ) {
      return make({
        tone: "negative",
        source: null,
        actionKind: "reconnect_agent",
        autoWake: false,
        canRevoke: false,
        confirmationKind: null,
      });
    }
    if (!connectionsPending && route === "mcp" && isLegacyMcpConnection(g)) {
      return make({
        tone: "negative",
        source: null,
        actionKind: "upgrade_mcp_v4",
        autoWake: false,
        canRevoke: false,
        confirmationKind: null,
      });
    }

    if (route === "api_key") {
      if (!connectionsPending && scheduled && g && !g.tracks.hasServerSealedKeys) {
        return make({
          tone: "warning",
          source: null,
          actionKind: "resync_server_keys",
          autoWake: false,
          canRevoke: false,
          confirmationKind: null,
        });
      }
      return make({
        tone: "positive",
        source: "auto_wake_verified",
        actionKind: "none",
        stale: false,
        staleReasons: [],
        autoWake: true,
        canRevoke: false,
        confirmationKind: null,
      });
    }

    if (provider === "gemini" && route === "platform_trial") {
      const unlimited = isGeminiTrialUnlimited(geminiTrial);
      const remaining =
        connectionsPending && !geminiTrial
          ? undefined
          : unlimited
            ? undefined
            : effectiveGeminiTrialRemaining(geminiTrial);
      if (!connectionsPending && scheduled && g && !g.tracks.hasServerSealedKeys) {
        return make({
          tone: "warning",
          source: null,
          actionKind: "resync_server_keys",
          autoWake: false,
          canRevoke: false,
          confirmationKind: null,
          trialRemaining: remaining,
          trialLimit: geminiTrial?.userLimit ?? 5,
          ...(unlimited ? { trialUnlimited: true } : {}),
        });
      }
      return make({
        tone: "positive",
        source: "auto_wake_verified",
        actionKind: "none",
        stale: false,
        staleReasons: [],
        autoWake: true,
        canRevoke: false,
        confirmationKind: null,
        trialRemaining: remaining,
        trialLimit: geminiTrial?.userLimit ?? 5,
        ...(unlimited ? { trialUnlimited: true } : {}),
      });
    }

    if (provider === "chatgpt" && route === "mcp") {
      if (workState === "ready") {
        return make({
          tone: "positive",
          source: "auto_wake_verified",
          actionKind: "none",
          stale: false,
          staleReasons: [],
          autoWake: true,
          canRevoke: false,
          confirmationKind: null,
        });
      }
      if (!scheduled) {
        return make({
          tone: "positive",
          source: "manual_pickup",
          actionKind: "none",
          stale: false,
          staleReasons: [],
          autoWake: false,
          canRevoke: false,
          confirmationKind: null,
        });
      }
      const kind = "conversational_pickup" as const;
      if (validAck) {
        return make({
          tone: "positive",
          source: "owner_confirmed",
          actionKind: "none",
          autoWake: false,
          canRevoke: true,
          confirmationKind: (ack?.confirmationKind as typeof kind) ?? kind,
        });
      }
      return make({
        tone: "warning",
        source: null,
        actionKind: "enable_chatgpt_work",
        autoWake: false,
        canRevoke: false,
        confirmationKind: kind,
      });
    }

    if (provider === "claude" && route === "mcp") {
      if (isClaudeRoutineActive(g)) {
        return make({
          tone: "positive",
          source: "auto_wake_verified",
          actionKind: "none",
          stale: false,
          staleReasons: [],
          autoWake: true,
          canRevoke: false,
          confirmationKind: null,
        });
      }
      if (!scheduled) {
        return make({
          tone: "positive",
          source: "manual_pickup",
          actionKind: "none",
          stale: false,
          staleReasons: [],
          autoWake: false,
          canRevoke: false,
          confirmationKind: null,
        });
      }
      const expectedKind = "external_schedule" as const;
      if (validAck && ack?.confirmationKind === "external_schedule") {
        return make({
          tone: "positive",
          source: "owner_confirmed",
          actionKind: "none",
          autoWake: false,
          canRevoke: true,
          confirmationKind: expectedKind,
        });
      }
      return make({
        tone: "warning",
        source: null,
        actionKind: "configure_claude_routine",
        autoWake: false,
        canRevoke: false,
        confirmationKind: expectedKind,
      });
    }

    if (provider === "muse" && route === "mcp") {
      if (scheduled && plan?.status === "enabled" && plan?.currentAssignment !== false) {
        return make({
          tone: "positive",
          source: "agent_reported",
          actionKind: "none",
          stale: false,
          staleReasons: [],
          autoWake: false,
          canRevoke: false,
          confirmationKind: null,
        });
      }
      if (!scheduled) {
        return make({
          tone: "positive",
          source: "manual_pickup",
          actionKind: "none",
          stale: false,
          staleReasons: [],
          autoWake: false,
          canRevoke: false,
          confirmationKind: null,
        });
      }
      const expectedKind = "external_schedule" as const;
      if (validAck && ack?.confirmationKind === "external_schedule") {
        return make({
          tone: "positive",
          source: "owner_confirmed",
          actionKind: "none",
          autoWake: false,
          canRevoke: true,
          confirmationKind: expectedKind,
        });
      }
      return make({
        tone: "warning",
        source: null,
        actionKind: "confirm_muse_setup",
        autoWake: false,
        canRevoke: false,
        confirmationKind: expectedKind,
      });
    }

    if (!scheduled) {
      return make({
        tone: "positive",
        source: "manual_pickup",
        actionKind: "none",
        stale: false,
        staleReasons: [],
        autoWake: false,
        canRevoke: false,
        confirmationKind: null,
      });
    }

    return make({
      tone: "warning",
      source: null,
      actionKind: "confirm_pickup",
      autoWake: false,
      canRevoke: false,
      confirmationKind: "conversational_pickup",
    });
  });

  const activeProviders = new Set(activeItems.map((item) => item.provider));
  const supersededItems: ExecutorReadinessItem[] = [];
  for (const row of supersededAssignments) {
    const assignment = row?.assignment;
    if (!assignment?.provider || activeProviders.has(assignment.provider)) continue;
    activeProviders.add(assignment.provider);
    const provider = assignment.provider as ProviderId;
    const g = groupByProvider[provider];
    const route = g
      ? defaultExecutionRoute(
          g,
          geminiTrial,
          assignment.executionRoute as ExecutionRoute | undefined,
        )
      : ((assignment.executionRoute as ExecutionRoute) ??
        (provider === "gemini" ? "platform_trial" : "mcp"));
    const modelId = route === "api_key" ? (assignment.modelId ?? g?.defaultModelId ?? null) : null;
    const hasActiveSlot = Boolean(
      (g?.current &&
        g.current.connection.status === "active" &&
        ["active", "expiring"].includes(g.current.credential?.status ?? "")) ||
      g?.tracks.apiKey ||
      (provider === "gemini" && g?.tracks.platformTrial),
    );
    supersededItems.push({
      assignmentId: String(assignment.assignmentId),
      provider,
      route,
      modelId,
      connectionId: String(assignment.credential?.connectionId ?? ""),
      taskVersion: Number(assignment.taskVersion),
      executionEpoch: Number(assignment.executionEpoch),
      ruleVersion: Number(activeRuleVersion ?? assignment.ruleVersion),
      assignmentVersion: Number(assignment.assignmentVersion),
      tone: connectionsPending || hasActiveSlot ? "warning" : "negative",
      source: null,
      actionKind:
        connectionsPending || hasActiveSlot ? "sync_updated_connection" : "reconnect_agent",
      stale: true,
      staleReasons: ["connection"],
      autoWake: false,
      canRevoke: false,
      confirmationKind: null,
    });
  }
  return [...activeItems, ...supersededItems];
}

export type ScheduleReadinessSummary = {
  mode: "manual" | "no_executors" | "all_auto_wake" | "all_ready" | "partial";
  total: number;
  readyCount: number;
  autoWakeCount: number;
  actionCount: number;
  blockedCount: number;
  needSetupCount: number;
};

export function summarizeScheduleReadiness(
  items: readonly ExecutorReadinessItem[],
  scheduled: boolean,
): ScheduleReadinessSummary {
  const total = items.length;
  const readyCount = items.filter((item) => item.tone === "positive").length;
  const autoWakeCount = items.filter((item) => item.autoWake).length;
  const actionCount = items.filter((item) => item.tone === "warning").length;
  const blockedCount = items.filter((item) => item.tone === "negative").length;
  const needSetupCount = actionCount + blockedCount;
  const mode = !scheduled
    ? "manual"
    : total === 0
      ? "no_executors"
      : needSetupCount === 0 && autoWakeCount === total
        ? "all_auto_wake"
        : needSetupCount === 0
          ? "all_ready"
          : "partial";
  return {
    mode,
    total,
    readyCount,
    autoWakeCount,
    actionCount,
    blockedCount,
    needSetupCount,
  };
}
