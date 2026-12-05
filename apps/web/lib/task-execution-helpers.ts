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
  availableModels: ByokModelInfo[];
  defaultModelId: string | null;
  preferredRoute: ExecutionRoute | null;
  tracks: ProviderTracks;
  apiKey: ApiKeySummary;
  routineTrigger: RoutineTriggerSummary | null;
  dispatchMode: "auto_wake" | "conversational_pickup" | "unconnected";
};

export function effectiveGeminiTrialRemaining(
  geminiTrial: GeminiTrialQuota | null | undefined,
): number {
  if (!geminiTrial || !geminiTrial.enabled) return 0;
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
    group.tracks.mcp ||
    (Boolean(group.current) &&
      group.tracks.hasTokenSealedKeys !== false &&
      !clientId.startsWith("direct_"));
  if (hasMcp) routes.push("mcp");
  if (group.tracks.apiKey) routes.push("api_key");
  if (
    group.provider === "gemini" &&
    (group.tracks.platformTrial || (geminiTrial?.enabled === true && !group.tracks.apiKey))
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
  if (configuredRoute && routes.includes(configuredRoute)) return configuredRoute;
  if (!routes.length && configuredRoute) return configuredRoute;
  // Always pre-select MCP subscription by default when dual-track and no per-task route is configured.
  if (routes.includes("mcp")) return "mcp";
  if (routes.includes("api_key")) return "api_key";
  if (routes.includes("platform_trial")) return "platform_trial";
  return routes[0] ?? "mcp";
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

export function resolveWakeCapability(
  provider: string,
  route: ExecutionRoute,
  group: Pick<ExecutorGroupView, "routineTrigger" | "tracks"> | undefined,
  workState?: string | null,
  geminiTrial?: GeminiTrialQuota | null,
): "auto_wake" | "conversational_pickup" {
  if (route === "api_key") return "auto_wake";
  if (provider === "gemini" && route === "platform_trial") {
    return effectiveGeminiTrialRemaining(geminiTrial) > 0 ? "auto_wake" : "conversational_pickup";
  }
  if (provider === "chatgpt" && route === "mcp") {
    return workState === "ready" ? "auto_wake" : "conversational_pickup";
  }
  if (provider === "claude" && route === "mcp") {
    return group?.routineTrigger?.configured ? "auto_wake" : "conversational_pickup";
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
