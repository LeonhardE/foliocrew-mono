/** Display composition only. Original credential signatures still require the owner Worker. */
import type { PersistentConnection } from "./persistent-experience-controller";
export const ALL_PROVIDERS = ["muse", "chatgpt", "claude", "gemini"] as const;
export type ProviderId = (typeof ALL_PROVIDERS)[number];
export type ExecutionRoute = "mcp" | "api_key" | "platform_trial";
export type ByokModelInfo = {
  modelId: string;
  displayName: string;
  status: "available" | "paid_tier_required";
  supportsWebSearch: boolean;
};
export type ProviderTracks = {
  mcp: boolean;
  apiKey: boolean;
  platformTrial: boolean;
  hasTokenSealedKeys: boolean;
  hasServerSealedKeys: boolean;
};
export type ApiKeySummary = {
  configured: boolean;
  keyHint: string | null;
  fingerprint: string | null;
  encryptionScheme: string | null;
  availableModels: ByokModelInfo[];
  defaultModelId: string | null;
  paidTierConfirmed: boolean | null;
  modelsUpdatedAt: number | null;
  updatedAt: number | null;
};
export type RoutineTriggerSummary = {
  contractVersion: string;
  provider: "claude";
  configured: boolean;
  autoWakeStatus: string | null;
  routineId: string | null;
  tokenHint: string | null;
  fingerprint: string | null;
  lastErrorCode: string | null;
  lastErrorAt: number | null;
  updatedAt: number | null;
};
export type GeminiTrialQuota = {
  enabled: boolean;
  month: string;
  model: string;
  userLimit: number;
  userUsed: number;
  globalLimit: number;
  globalUsed: number;
  remainingRuns: number;
  exhausted: boolean;
  globalExhausted: boolean;
  unlimited?: boolean;
};

type Json = Record<string, any>;
const CONTRACT = "folioview.agent-workspace.v2.0";
const record = (v: unknown): v is Json => v !== null && typeof v === "object" && !Array.isArray(v);
const fields = (v: unknown, names: string[]): v is Json =>
  record(v) && Object.keys(v).length === names.length && names.every((k) => Object.hasOwn(v, k));
const fieldsWithOptional = (v: unknown, required: string[], optional: string[]): v is Json =>
  record(v) &&
  required.every((k) => Object.hasOwn(v, k)) &&
  Object.keys(v).every((k) => required.includes(k) || optional.includes(k));
const id = (v: unknown) => typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(v);
const integer = (v: unknown, min = 0) => Number.isSafeInteger(v) && Number(v) >= min;
const nullableStr = (v: unknown, max = 512) =>
  v === null || (typeof v === "string" && v.length <= max);
const nullableInt = (v: unknown, min = 0) => v === null || integer(v, min);
const hash = (v: unknown) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const signed = (v: unknown) =>
  fields(v, ["protected", "payload", "signature"]) &&
  Object.values(v).every((s) => typeof s === "string" && /^[A-Za-z0-9_-]+$/.test(s));
const modelInfo = (v: unknown): v is ByokModelInfo =>
  fields(v, ["modelId", "displayName", "status", "supportsWebSearch"]) &&
  typeof v.modelId === "string" &&
  v.modelId.length >= 1 &&
  v.modelId.length <= 128 &&
  typeof v.displayName === "string" &&
  v.displayName.length >= 1 &&
  v.displayName.length <= 128 &&
  ["available", "paid_tier_required"].includes(String(v.status)) &&
  typeof v.supportsWebSearch === "boolean";
export function isGeminiTrialQuota(v: unknown): v is GeminiTrialQuota {
  return (
    fieldsWithOptional(
      v,
      [
        "enabled",
        "month",
        "model",
        "userLimit",
        "userUsed",
        "globalLimit",
        "globalUsed",
        "remainingRuns",
        "exhausted",
        "globalExhausted",
      ],
      ["unlimited"],
    ) &&
    typeof v.enabled === "boolean" &&
    typeof v.month === "string" &&
    /^\d{4}-\d{2}$/.test(v.month) &&
    typeof v.model === "string" &&
    v.model.length >= 1 &&
    v.model.length <= 128 &&
    integer(v.userLimit, 0) &&
    integer(v.userUsed, 0) &&
    integer(v.globalLimit, 0) &&
    integer(v.globalUsed, 0) &&
    integer(v.remainingRuns, 0) &&
    typeof v.exhausted === "boolean" &&
    typeof v.globalExhausted === "boolean" &&
    (!("unlimited" in v) || typeof v.unlimited === "boolean")
  );
}
const ref = (v: unknown) =>
  fields(v, ["connectionId", "clientId", "credentialGeneration", "credentialFingerprint"]) &&
  id(v.connectionId) &&
  id(v.clientId) &&
  integer(v.credentialGeneration, 1) &&
  hash(v.credentialFingerprint);
const equalRef = (a: Json, b: Json) =>
  ["connectionId", "clientId", "credentialGeneration", "credentialFingerprint"].every(
    (k) => a[k] === b[k],
  );
function providerState(v: unknown, vault: string, provider: string) {
  const baseRequired = [
    "contractVersion",
    "profile",
    "slot",
    "retainedSelections",
    "retirementCandidates",
    "legacyBlockers",
    "requiresFreshGrants",
  ];
  const v2Optional = [
    "dispatchMode",
    "autoWakeStatus",
    "preferredRoute",
    "availableModels",
    "defaultModelId",
    "tracks",
    "apiKey",
    ...(provider === "claude" ? ["routineTrigger"] : []),
  ];
  if (
    !(fields(v, baseRequired) || fieldsWithOptional(v, baseRequired, v2Optional)) ||
    v.contractVersion !== CONTRACT ||
    v.profile !== "folioview.provider-connection-slot.v1" ||
    v.requiresFreshGrants !== true ||
    !Array.isArray(v.retainedSelections) ||
    v.retainedSelections.length > 100 ||
    !Array.isArray(v.retirementCandidates) ||
    v.retirementCandidates.length > 32 ||
    !v.retirementCandidates.every(ref) ||
    new Set(v.retirementCandidates.map((r: Json) => r.connectionId)).size !==
      v.retirementCandidates.length ||
    !Array.isArray(v.legacyBlockers) ||
    v.legacyBlockers.length > 32 ||
    !v.legacyBlockers.every(id) ||
    new Set(v.legacyBlockers).size !== v.legacyBlockers.length
  )
    return false;
  if ("dispatchMode" in v) {
    if (
      !fieldsWithOptional(
        v,
        [...baseRequired, ...v2Optional.filter((k) => k !== "routineTrigger")],
        provider === "claude" ? ["routineTrigger"] : [],
      ) ||
      !["auto_wake", "conversational_pickup", "unconnected"].includes(String(v.dispatchMode)) ||
      !nullableStr(v.autoWakeStatus, 64) ||
      (v.preferredRoute !== null &&
        !["mcp", "api_key", "platform_trial"].includes(String(v.preferredRoute))) ||
      !Array.isArray(v.availableModels) ||
      v.availableModels.length > 64 ||
      !v.availableModels.every(modelInfo) ||
      !nullableStr(v.defaultModelId, 128) ||
      !fields(v.tracks, [
        "mcp",
        "apiKey",
        "platformTrial",
        "hasTokenSealedKeys",
        "hasServerSealedKeys",
      ]) ||
      ![
        v.tracks.mcp,
        v.tracks.apiKey,
        v.tracks.platformTrial,
        v.tracks.hasTokenSealedKeys,
        v.tracks.hasServerSealedKeys,
      ].every((b) => typeof b === "boolean") ||
      !fields(v.apiKey, [
        "configured",
        "keyHint",
        "fingerprint",
        "encryptionScheme",
        "availableModels",
        "defaultModelId",
        "paidTierConfirmed",
        "modelsUpdatedAt",
        "updatedAt",
      ]) ||
      typeof v.apiKey.configured !== "boolean" ||
      !nullableStr(v.apiKey.keyHint, 64) ||
      !nullableStr(v.apiKey.fingerprint, 64) ||
      !nullableStr(v.apiKey.encryptionScheme, 128) ||
      !Array.isArray(v.apiKey.availableModels) ||
      !v.apiKey.availableModels.every(modelInfo) ||
      !nullableStr(v.apiKey.defaultModelId, 128) ||
      (v.apiKey.paidTierConfirmed !== null && typeof v.apiKey.paidTierConfirmed !== "boolean") ||
      !nullableInt(v.apiKey.modelsUpdatedAt, 0) ||
      !nullableInt(v.apiKey.updatedAt, 0)
    )
      return false;
    if (
      provider === "claude" &&
      "routineTrigger" in v &&
      (!fields(v.routineTrigger, [
        "contractVersion",
        "provider",
        "configured",
        "autoWakeStatus",
        "routineId",
        "tokenHint",
        "fingerprint",
        "lastErrorCode",
        "lastErrorAt",
        "updatedAt",
      ]) ||
        v.routineTrigger.contractVersion !== CONTRACT ||
        v.routineTrigger.provider !== "claude" ||
        typeof v.routineTrigger.configured !== "boolean" ||
        !nullableStr(v.routineTrigger.autoWakeStatus, 64) ||
        !nullableStr(v.routineTrigger.routineId, 128) ||
        !nullableStr(v.routineTrigger.tokenHint, 64) ||
        !nullableStr(v.routineTrigger.fingerprint, 64) ||
        !nullableStr(v.routineTrigger.lastErrorCode, 128) ||
        !nullableInt(v.routineTrigger.lastErrorAt, 0) ||
        !nullableInt(v.routineTrigger.updatedAt, 0))
    )
      return false;
  }
  if (
    !v.retainedSelections.every(
      (s: unknown) =>
        fields(s, ["taskId", "taskVersion", "executionEpoch", "grantFingerprint", "resourceIds"]) &&
        id(s.taskId) &&
        integer(s.taskVersion, 1) &&
        integer(s.executionEpoch, 1) &&
        hash(s.grantFingerprint) &&
        Array.isArray(s.resourceIds) &&
        s.resourceIds.length <= 10 &&
        s.resourceIds.every(id) &&
        new Set(s.resourceIds).size === s.resourceIds.length,
    )
  )
    return false;
  if (v.slot === null) return true;
  const s = v.slot;
  return (
    fields(s, [
      "contractVersion",
      "profile",
      "ownerSubject",
      "vaultId",
      "provider",
      "slotId",
      "slotVersion",
      "slotGeneration",
      "currentCredential",
      "lastCredential",
    ]) &&
    s.contractVersion === CONTRACT &&
    s.profile === v.profile &&
    id(s.ownerSubject) &&
    id(s.slotId) &&
    s.vaultId === vault &&
    s.provider === provider &&
    integer(s.slotVersion, 1) &&
    integer(s.slotGeneration, 1) &&
    s.slotGeneration <= s.slotVersion &&
    ref(s.lastCredential) &&
    (s.currentCredential === null ||
      (ref(s.currentCredential) && equalRef(s.currentCredential, s.lastCredential)))
  );
}
function connection(v: unknown) {
  return (
    fields(v, [
      "connectionId",
      "clientId",
      "vaultId",
      "provider",
      "status",
      "accountState",
      "linkedAt",
    ]) &&
    [v.connectionId, v.clientId, v.vaultId].every(id) &&
    ALL_PROVIDERS.includes(v.provider as ProviderId) &&
    ["active", "revoked"].includes(v.status) &&
    ["connected", "revoked", "relogin_required", "connecting"].includes(v.accountState) &&
    integer(v.linkedAt)
  );
}
function credential(v: unknown, c: Json, slot: Json | null) {
  if (
    !fields(v, [
      "contractVersion",
      "profile",
      "identity",
      "binding",
      "lease",
      "approval",
      "status",
      "defaultValiditySeconds",
      "noticeSeconds",
    ]) ||
    v.contractVersion !== CONTRACT ||
    v.profile !== "folioview.agent-credential.v1" ||
    !["active", "expiring", "expired", "revoked", "reauthorization_required"].includes(v.status) ||
    v.defaultValiditySeconds !== 7776000 ||
    v.noticeSeconds !== 604800 ||
    (v.identity === null ? v.binding !== null : !record(v.identity) || !signed(v.binding)) ||
    (v.lease === null ? v.approval !== null : !record(v.lease) || !signed(v.approval)) ||
    (v.lease === null) !== (v.status === "reauthorization_required") ||
    (v.identity === null && v.lease !== null)
  )
    return false;
  for (const actor of [v.identity, v.lease]) {
    if (actor === null) continue;
    if (
      actor.vaultId !== c.vaultId ||
      actor.connectionId !== c.connectionId ||
      actor.clientId !== c.clientId ||
      (slot && actor.ownerSubject !== slot.ownerSubject)
    )
      return false;
  }
  if (v.lease !== null && v.identity.ownerSubject !== v.lease.ownerSubject) return false;
  return (
    !slot ||
    (v.lease !== null &&
      slot.currentCredential.credentialGeneration === v.lease.generation &&
      slot.currentCredential.credentialFingerprint === v.lease.credentialFingerprint)
  );
}
export type WorkEventsSummary = {
  contractVersion: string;
  state: "unavailable" | "ready" | "needs_subscription";
  connectionId: string | null;
};
export type SummaryCapabilities = DisplayCapabilities & {
  providerSlots: { enabled: boolean };
};
export type ConnectionSummary = {
  contractVersion: string;
  profile: string;
  vaultId: string;
  connections: PersistentConnection[];
  providers: Partial<Record<ProviderId, Json>> & Record<"muse" | "chatgpt", Json>;
  credentials: { connectionId: string; state: Json }[];
  workEvents?: WorkEventsSummary;
  capabilities?: SummaryCapabilities;
  summaryVersion?: 2;
  geminiTrial?: GeminiTrialQuota;
};
function workEventsSummary(v: unknown): v is WorkEventsSummary {
  if (!fields(v, ["contractVersion", "state", "connectionId"]) || v.contractVersion !== CONTRACT)
    return false;
  if (v.state === "unavailable") return v.connectionId === null;
  return (v.state === "ready" || v.state === "needs_subscription") && id(v.connectionId);
}
function summaryCapabilities(v: unknown): v is SummaryCapabilities {
  if (!fields(v, ["agents", "account", "credentials", "providerSlots"])) return false;
  return (
    capabilities({ agents: v.agents, account: v.account, credentials: v.credentials }) &&
    fields(v.providerSlots, ["enabled"]) &&
    typeof v.providerSlots.enabled === "boolean"
  );
}
/** Reject partial/duplicate compositions and mismatched actors before publishing verified views. */
export function connectionSummary(v: unknown, vault: string): v is ConnectionSummary {
  if (
    !fieldsWithOptional(
      v,
      ["contractVersion", "profile", "vaultId", "connections", "providers", "credentials"],
      ["workEvents", "capabilities", "summaryVersion", "geminiTrial"],
    ) ||
    v.contractVersion !== CONTRACT ||
    v.profile !== "folioview.provider-connection-summary.v1" ||
    v.vaultId !== vault ||
    !id(vault) ||
    !Array.isArray(v.connections) ||
    v.connections.length > 32 ||
    !v.connections.every(connection) ||
    new Set(v.connections.map((c: Json) => c.connectionId)).size !== v.connections.length
  )
    return false;
  const isV2 = v.summaryVersion === 2 || fields(v.providers, [...ALL_PROVIDERS]);
  if (
    !(isV2
      ? fields(v.providers, [...ALL_PROVIDERS]) &&
        ALL_PROVIDERS.every((p) => providerState(v.providers[p], vault, p))
      : fields(v.providers, ["muse", "chatgpt"]) &&
        providerState(v.providers.muse, vault, "muse") &&
        providerState(v.providers.chatgpt, vault, "chatgpt")) ||
    !Array.isArray(v.credentials) ||
    v.credentials.length > 32 ||
    (v.workEvents !== undefined && !workEventsSummary(v.workEvents)) ||
    (v.capabilities !== undefined && !summaryCapabilities(v.capabilities)) ||
    (v.summaryVersion !== undefined && v.summaryVersion !== 2) ||
    (v.geminiTrial !== undefined && !isGeminiTrialQuota(v.geminiTrial))
  )
    return false;
  const slots = Object.values(v.providers)
    .map((p: any) => p.slot)
    .filter((s) => s !== null);
  if (slots.length >= 2 && new Set(slots.map((s) => s.ownerSubject)).size !== 1) return false;
  const expected = new Map<string, Json>();
  for (const c of v.connections) {
    if (c.status !== "active" || c.vaultId !== vault) continue;
    const providerEntry = v.providers[c.provider];
    if (!providerEntry) return false;
    const slot = providerEntry.slot,
      current = slot?.currentCredential;
    if (!slot || (current?.connectionId === c.connectionId && current.clientId === c.clientId))
      expected.set(c.connectionId, c);
  }
  for (const item of v.credentials) {
    if (!fields(item, ["connectionId", "state"]) || !id(item.connectionId)) return false;
    const c = expected.get(item.connectionId);
    if (!c || !credential(item.state, c, v.providers[c.provider]?.slot ?? null)) return false;
    expected.delete(item.connectionId);
  }
  return expected.size === 0;
}

type DisplayCapabilities = Record<"agents" | "account" | "credentials", Json>;
type DisplayBase = {
  contractVersion: string;
  profile: string;
  vaultId: string;
  capabilities: DisplayCapabilities;
};
export type ConnectionDisplay = DisplayBase &
  (
    | { mode: "complete"; vaultResponse: Json; summary: ConnectionSummary }
    | { mode: "separate"; vaultResponse: null; summary: null }
  );
function capabilities(v: unknown): v is DisplayCapabilities {
  if (!fields(v, ["agents", "account", "credentials"])) return false;
  const a = v.agents,
    b = v.account,
    c = v.credentials;
  return (
    fields(a, [
      "contractVersion",
      "profile",
      "enrollmentEnabled",
      "resourceConsentEnabled",
      "executionEnabled",
    ]) &&
    a.contractVersion === CONTRACT &&
    a.profile === "folioview.persistent-agent-capabilities.v1" &&
    [a.enrollmentEnabled, a.resourceConsentEnabled, a.executionEnabled].every(
      (v) => typeof v === "boolean",
    ) &&
    fields(b, ["contractVersion", "profile", "accountLinkEnabled", "scope", "runtimeReady"]) &&
    b.contractVersion === CONTRACT &&
    b.profile === "folioview.persistent-account.v1" &&
    typeof b.accountLinkEnabled === "boolean" &&
    b.scope === "runtime:connect" &&
    b.runtimeReady === false &&
    fields(c, [
      "contractVersion",
      "profile",
      "enabled",
      "defaultValiditySeconds",
      "noticeSeconds",
    ]) &&
    c.contractVersion === CONTRACT &&
    c.profile === "folioview.agent-credential.v1" &&
    typeof c.enabled === "boolean" &&
    c.defaultValiditySeconds === 7776000 &&
    c.noticeSeconds === 604800
  );
}
function currentVaultResponse(v: unknown, vault: string) {
  // This closes the composition. The proxy's original DTO, the original bounded
  // vault parser and the owner Worker still validate the complete vault/proofs.
  return (
    fields(v, ["contractVersion", "vault", "sources"]) &&
    v.contractVersion === CONTRACT &&
    fields(v.vault, ["vaultId", "rootJwk", "rootKeyId", "registryHistory", "archive", "version"]) &&
    v.vault.vaultId === vault &&
    record(v.vault.rootJwk) &&
    typeof v.vault.rootKeyId === "string" &&
    integer(v.vault.version, 1) &&
    Array.isArray(v.vault.registryHistory) &&
    v.vault.registryHistory.length >= 1 &&
    v.vault.registryHistory.length <= 32 &&
    Array.isArray(v.sources) &&
    v.sources.length <= 10 &&
    v.sources.every(
      (s: unknown) =>
        fields(s, ["resourceRef", "sourceEpoch"]) &&
        integer(s.sourceEpoch, 1) &&
        fields(s.resourceRef, ["kind", "sourceService", "resourceId", "incarnation"]) &&
        s.resourceRef.kind === "holdings" &&
        s.resourceRef.sourceService === "portfolio" &&
        id(s.resourceRef.resourceId) &&
        id(s.resourceRef.incarnation),
    )
  );
}
export function connectionDisplay(v: unknown, vault: string): v is ConnectionDisplay {
  if (
    !fields(v, [
      "contractVersion",
      "profile",
      "vaultId",
      "mode",
      "vaultResponse",
      "summary",
      "capabilities",
    ]) ||
    v.contractVersion !== CONTRACT ||
    v.profile !== "folioview.provider-connection-display.v1" ||
    v.vaultId !== vault ||
    !id(vault) ||
    !capabilities(v.capabilities)
  )
    return false;
  if (v.mode === "separate") return v.vaultResponse === null && v.summary === null;
  return (
    v.mode === "complete" &&
    currentVaultResponse(v.vaultResponse, vault) &&
    connectionSummary(v.summary, vault)
  );
}
