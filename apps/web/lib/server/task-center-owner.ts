/** Closed Owner transport for the already released, optional Hub task center. */
import "server-only";
import { displayNameResponse } from "../display-name-contract";
import { CONTRACT, fields, record, integer, signedObject } from "./owner-transport";
const ID = "[A-Za-z0-9][A-Za-z0-9_-]{0,127}",
  OP = "[A-Za-z0-9_-]{22,128}";
const PROVIDERS = ["muse", "chatgpt", "claude", "gemini"] as const;
const EXECUTION_ROUTES = ["mcp", "api_key", "platform_trial"] as const;
const nullableStr = (v: unknown, max = 512) =>
  v === null || (typeof v === "string" && v.length <= max);
const nullableInt = (v: unknown, min = 0) => v === null || integer(v, min);
const modelEntry = (v: unknown) =>
  record(v) &&
  fields(v, ["modelId", "displayName", "status", "supportsWebSearch"]) &&
  typeof v.modelId === "string" &&
  v.modelId.length >= 1 &&
  v.modelId.length <= 128 &&
  typeof v.displayName === "string" &&
  v.displayName.length >= 1 &&
  v.displayName.length <= 128 &&
  ["available", "paid_tier_required"].includes(String(v.status)) &&
  typeof v.supportsWebSearch === "boolean";
export const trialQuotaResponse = (v: unknown) =>
  record(v) &&
  fields(v, [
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
  ]) &&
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
  typeof v.globalExhausted === "boolean";
const routineTriggerResponse = (v: unknown) =>
  record(v) &&
  fields(v, [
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
  ]) &&
  v.contractVersion === CONTRACT &&
  v.provider === "claude" &&
  typeof v.configured === "boolean" &&
  nullableStr(v.autoWakeStatus, 64) &&
  nullableStr(v.routineId, 128) &&
  nullableStr(v.tokenHint, 64) &&
  nullableStr(v.fingerprint, 64) &&
  nullableStr(v.lastErrorCode, 128) &&
  nullableInt(v.lastErrorAt, 0) &&
  nullableInt(v.updatedAt, 0);
const routineTriggerDeleteResponse = (v: unknown) =>
  record(v) &&
  fields(v, ["contractVersion", "provider", "configured", "autoWakeStatus", "deleted"]) &&
  v.contractVersion === CONTRACT &&
  v.provider === "claude" &&
  v.configured === false &&
  v.autoWakeStatus === null &&
  v.deleted === true;
const byokStatusResponse = (v: unknown, expectedProvider?: string) =>
  record(v) &&
  fields(v, [
    "contractVersion",
    "provider",
    "configured",
    "keyHint",
    "fingerprint",
    "encryptionScheme",
    "keyVersion",
    "availableModels",
    "defaultModelId",
    "paidTierConfirmed",
    "modelsUpdatedAt",
    "updatedAt",
  ]) &&
  v.contractVersion === CONTRACT &&
  PROVIDERS.includes(v.provider as (typeof PROVIDERS)[number]) &&
  (expectedProvider === undefined || v.provider === expectedProvider) &&
  typeof v.configured === "boolean" &&
  nullableStr(v.keyHint, 64) &&
  nullableStr(v.fingerprint, 64) &&
  nullableStr(v.encryptionScheme, 128) &&
  (nullableInt(v.keyVersion, 0) || nullableStr(v.keyVersion, 128)) &&
  Array.isArray(v.availableModels) &&
  v.availableModels.length <= 64 &&
  v.availableModels.every(modelEntry) &&
  nullableStr(v.defaultModelId, 128) &&
  (v.paidTierConfirmed === null || typeof v.paidTierConfirmed === "boolean") &&
  nullableInt(v.modelsUpdatedAt, 0) &&
  nullableInt(v.updatedAt, 0);
const id = (v: unknown) => typeof v === "string" && new RegExp(`^${ID}$`).test(v);
const credentialRef = (v: unknown) =>
  record(v) &&
  fields(v, ["connectionId", "clientId", "credentialGeneration", "credentialFingerprint"]) &&
  id(v.connectionId) &&
  id(v.clientId) &&
  integer(v.credentialGeneration, 1) &&
  typeof v.credentialFingerprint === "string" &&
  /^[a-f0-9]{64}$/.test(v.credentialFingerprint);
const slotResponse = (v: unknown) =>
  record(v) &&
  fields(v, [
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
  v.contractVersion === CONTRACT &&
  v.profile === "folioview.provider-connection-slot.v1" &&
  [v.ownerSubject, v.vaultId, v.slotId].every(id) &&
  PROVIDERS.includes(v.provider as (typeof PROVIDERS)[number]) &&
  integer(v.slotVersion, 1) &&
  integer(v.slotGeneration, 1) &&
  (v.currentCredential === null || credentialRef(v.currentCredential)) &&
  credentialRef(v.lastCredential);
export { taskCenterRoute } from "../persistent-owner-routes";
export function taskCenterRequest(path: string, body: unknown) {
  if (!record(body) || body.contractVersion !== CONTRACT) return false;
  if (path.startsWith("/api/v3/private-display-names/"))
    return (
      fields(body, ["contractVersion", "command"]) &&
      signedObject(body.command) &&
      new TextEncoder().encode(JSON.stringify(body.command)).byteLength <= 12288
    );
  if (path.startsWith("/api/v3/provider-connections/")) {
    if (path.endsWith("/claude/routine-trigger"))
      return (
        Object.keys(body).every((key) =>
          ["contractVersion", "curlCommand", "url", "token"].includes(key),
        ) &&
        ["curlCommand", "url", "token"].every(
          (key) =>
            !(key in body) ||
            body[key] === null ||
            (typeof body[key] === "string" && body[key].length <= 4096),
        )
      );
    if (path.endsWith("/byok"))
      return (
        (fields(body, ["contractVersion", "apiKey"]) ||
          fields(body, ["contractVersion", "apiKey", "defaultModelId"])) &&
        typeof body.apiKey === "string" &&
        body.apiKey.length >= 1 &&
        body.apiKey.length <= 4096 &&
        (!("defaultModelId" in body) || nullableStr(body.defaultModelId, 128))
      );
    if (path.endsWith("/byok/refresh-models")) return fields(body, ["contractVersion"]);
    if (path.endsWith("/byok/default-model"))
      return fields(body, ["contractVersion", "modelId"]) && nullableStr(body.modelId, 128);
    if (path.endsWith("/route-preference"))
      return (
        fields(body, ["contractVersion", "preferredRoute"]) &&
        EXECUTION_ROUTES.includes(body.preferredRoute as (typeof EXECUTION_ROUTES)[number])
      );
    if (path.endsWith("/server-sealed-keys"))
      return (
        (fields(body, ["contractVersion", "envelope"]) ||
          fields(body, ["contractVersion", "envelope", "serverWrappingKey"])) &&
        record(body.envelope) &&
        (!("serverWrappingKey" in body) ||
          body.serverWrappingKey === null ||
          (typeof body.serverWrappingKey === "string" && body.serverWrappingKey.length <= 512))
      );
    if (!fields(body, ["contractVersion", "command"]) || !record(body.command)) return false;
    const c = body.command;
    if (Boolean(fields(c, ["approval"]))) return signedObject(c.approval);
    const directEnroll = path.endsWith("/direct-enroll");
    if (
      (directEnroll
        ? !Object.keys(c).every((k) =>
            [
              "approval",
              "review",
              "credential",
              "serverSealedAgentKeys",
              "resourceConsent",
            ].includes(k),
          ) || !("approval" in c && "review" in c && "credential" in c)
        : !fields(c, ["approval", "review", "credential"])) ||
      !signedObject(c.approval) ||
      !record(c.review) ||
      !record(c.credential)
    )
      return false;
    const r = c.review,
      k = c.credential;
    const reviewValid =
      fields(r, [
        "contractVersion",
        "profile",
        "ownerSubject",
        "vaultId",
        "provider",
        "slotId",
        "retiredCredentials",
        "tasks",
      ]) &&
      r.contractVersion === CONTRACT &&
      r.profile === "folioview.provider-connection-slot.v1" &&
      [r.ownerSubject, r.vaultId, r.slotId].every(id) &&
      PROVIDERS.includes(r.provider as (typeof PROVIDERS)[number]) &&
      Array.isArray(r.retiredCredentials) &&
      r.retiredCredentials.length <= 32 &&
      r.retiredCredentials.every(
        (x: unknown) =>
          record(x) &&
          fields(x, [
            "connectionId",
            "clientId",
            "credentialGeneration",
            "credentialFingerprint",
          ]) &&
          id(x.connectionId) &&
          id(x.clientId) &&
          integer(x.credentialGeneration, 1) &&
          typeof x.credentialFingerprint === "string" &&
          /^[a-f0-9]{64}$/.test(x.credentialFingerprint),
      ) &&
      Array.isArray(r.tasks) &&
      r.tasks.length === 0;
    if (!reviewValid) return false;
    if (directEnroll) {
      return (
        fields(k, ["binding", "approval"]) &&
        signedObject(k.binding) &&
        signedObject(k.approval) &&
        (c.serverSealedAgentKeys === undefined ||
          c.serverSealedAgentKeys === null ||
          record(c.serverSealedAgentKeys)) &&
        (c.resourceConsent === undefined || c.resourceConsent === null || record(c.resourceConsent))
      );
    }
    return (
      fields(k, ["binding", "approval", "activation"]) &&
      signedObject(k.binding) &&
      signedObject(k.approval) &&
      record(k.activation) &&
      fields(k.activation, ["version", "iv", "ciphertext"]) &&
      k.activation.version === 1 &&
      typeof k.activation.iv === "string" &&
      /^[A-Za-z0-9_-]{16}$/.test(k.activation.iv) &&
      typeof k.activation.ciphertext === "string" &&
      /^[A-Za-z0-9_-]{22,10923}$/.test(k.activation.ciphertext)
    );
  }
  if (/\/(commands|manual)$/.test(path))
    return fields(body, ["contractVersion", "command"]) && signedObject(body.command);
  if (path.endsWith("/byok-run")) {
    const allowed = [
      "contractVersion",
      "provider",
      "taskPlaintext",
      "executionRoute",
      "modelId",
      "locale",
      "inputs",
    ];
    return (
      ["contractVersion", "provider", "taskPlaintext"].every((k) => k in body) &&
      Object.keys(body).every((k) => allowed.includes(k)) &&
      PROVIDERS.includes(body.provider as (typeof PROVIDERS)[number]) &&
      record(body.taskPlaintext) &&
      (!("executionRoute" in body) ||
        ["api_key", "platform_trial"].includes(String(body.executionRoute))) &&
      (!("modelId" in body) || nullableStr(body.modelId, 128)) &&
      (!("locale" in body) || nullableStr(body.locale, 32)) &&
      (!("inputs" in body) || (Array.isArray(body.inputs) && body.inputs.length <= 32))
    );
  }
  if (path.endsWith("/local-report-import"))
    return fields(body, ["contractVersion", "envelope"]) && record(body.envelope);
  if (path.endsWith("/trash/query"))
    return fields(body, ["contractVersion", "cursor"]) && (body.cursor === null || id(body.cursor));
  if (/\/operations\/[^/]+\/cancel$/.test(path))
    return (
      fields(body, ["contractVersion", "fingerprint"]) &&
      typeof body.fingerprint === "string" &&
      /^[a-f0-9]{64}$/.test(body.fingerprint)
    );
  if (/\/(maintenance|cancel)$/.test(path)) return fields(body, ["contractVersion"]);
  if (!fields(body, ["contractVersion", "request"]) || !record(body.request)) return false;
  const r = body.request;
  if (path.endsWith("/results/query"))
    return (
      fields(r, ["limit", "cursor"]) &&
      integer(r.limit, 1) &&
      Number(r.limit) <= 50 &&
      (r.cursor === null || (typeof r.cursor === "string" && r.cursor.length <= 4096))
    );
  return (
    path.endsWith("/progress/query") &&
    fields(r, ["requestId", "assignmentIds"]) &&
    typeof r.requestId === "string" &&
    new RegExp(`^${OP}$`).test(r.requestId) &&
    Array.isArray(r.assignmentIds) &&
    r.assignmentIds.length >= 1 &&
    r.assignmentIds.length <= 32 &&
    r.assignmentIds.every(id) &&
    new Set(r.assignmentIds).size === r.assignmentIds.length
  );
}
export function taskCenterResponse(path: string, value: unknown, operation?: string) {
  const pathname = path.split("?", 1)[0];
  if (!record(value)) return false;
  if (pathname.startsWith("/api/v3/private-display-names/"))
    return displayNameResponse(pathname, value, operation);
  if (pathname.endsWith("/chatgpt/work-events"))
    return (
      fields(value, ["contractVersion", "state", "connectionId"]) &&
      value.contractVersion === CONTRACT &&
      (value.state === "unavailable"
        ? value.connectionId === null
        : (value.state === "ready" || value.state === "needs_subscription") &&
          id(value.connectionId))
    );
  if (pathname.endsWith("/gemini/trial-quota")) return trialQuotaResponse(value);
  if (pathname.startsWith("/api/v3/provider-connections/")) {
    if (pathname.endsWith("/claude/routine-trigger"))
      return routineTriggerResponse(value) || routineTriggerDeleteResponse(value);
    const parts = pathname.split("/");
    if (
      pathname.endsWith("/byok") ||
      pathname.endsWith("/byok/refresh-models") ||
      pathname.endsWith("/byok/default-model")
    )
      return byokStatusResponse(value, parts[5]);
    if (pathname.endsWith("/route-preference"))
      return (
        fields(value, ["contractVersion", "provider", "slotId", "preferredRoute"]) &&
        value.contractVersion === CONTRACT &&
        value.provider === parts[5] &&
        PROVIDERS.includes(value.provider as (typeof PROVIDERS)[number]) &&
        id(value.slotId) &&
        (value.preferredRoute === null ||
          EXECUTION_ROUTES.includes(value.preferredRoute as (typeof EXECUTION_ROUTES)[number]))
      );
    if (pathname.endsWith("/server-sealed-keys"))
      return (
        fields(value, [
          "contractVersion",
          "provider",
          "slotId",
          "hasTokenSealedKeys",
          "hasServerSealedKeys",
        ]) &&
        value.contractVersion === CONTRACT &&
        value.provider === parts[5] &&
        PROVIDERS.includes(value.provider as (typeof PROVIDERS)[number]) &&
        id(value.slotId) &&
        typeof value.hasTokenSealedKeys === "boolean" &&
        typeof value.hasServerSealedKeys === "boolean"
      );
    if (
      value.contractVersion !== CONTRACT ||
      value.profile !== "folioview.provider-connection-slot.v1"
    )
      return false;
    if (pathname.endsWith("/capabilities")) {
      const v1 =
        fields(value, [
          "contractVersion",
          "profile",
          "enabled",
          "providers",
          "automaticMigration",
        ]) && JSON.stringify(value.providers) === JSON.stringify(["muse", "chatgpt"]);
      const v2 =
        fields(value, [
          "contractVersion",
          "profile",
          "enabled",
          "providers",
          "automaticMigration",
          "summaryVersion",
          "directEnrollEnabled",
          "mcpV4Enabled",
        ]) &&
        value.summaryVersion === 2 &&
        typeof value.directEnrollEnabled === "boolean" &&
        typeof value.mcpV4Enabled === "boolean" &&
        JSON.stringify(value.providers) === JSON.stringify(PROVIDERS);
      return (v1 || v2) && typeof value.enabled === "boolean" && value.automaticMigration === false;
    }
    if (
      value.slot !== null &&
      (!record(value.slot) || value.slot.vaultId !== parts[4] || value.slot.provider !== parts[5])
    )
      return false;
    if (
      /\/operations\//.test(pathname) &&
      (!record(value.operation) || value.operation.stableOperationId !== parts[7])
    )
      return false;
    if (
      pathname.endsWith("/commands") ||
      pathname.endsWith("/direct-enroll") ||
      /\/operations\//.test(pathname)
    ) {
      const baseKeys = [
        "contractVersion",
        "profile",
        "slot",
        "operation",
        "credentialReceipt",
        "retainedSelections",
        "requiresFreshGrants",
      ];
      const withConsent = [...baseKeys, "consentReceipt"];
      const hasValidKeys =
        fields(value, baseKeys) ||
        (pathname.endsWith("/direct-enroll") && fields(value, withConsent));
      return (
        hasValidKeys &&
        slotResponse(value.slot) &&
        record(value.operation) &&
        fields(value.operation, [
          "contractVersion",
          "profile",
          "ownerSubject",
          "vaultId",
          "provider",
          "slotId",
          "stableOperationId",
          "operationFingerprint",
          "slotVersion",
          "slotGeneration",
          "currentCredentialFingerprint",
          "acceptedAt",
        ]) &&
        value.operation.contractVersion === CONTRACT &&
        value.operation.profile === value.profile &&
        [value.operation.ownerSubject, value.operation.vaultId, value.operation.slotId].every(id) &&
        PROVIDERS.includes(value.operation.provider as (typeof PROVIDERS)[number]) &&
        typeof value.operation.stableOperationId === "string" &&
        new RegExp(`^${OP}$`).test(value.operation.stableOperationId) &&
        typeof value.operation.operationFingerprint === "string" &&
        /^[a-f0-9]{64}$/.test(value.operation.operationFingerprint) &&
        integer(value.operation.slotVersion, 1) &&
        integer(value.operation.slotGeneration, 1) &&
        integer(value.operation.acceptedAt, 0) &&
        (value.operation.currentCredentialFingerprint === null ||
          (typeof value.operation.currentCredentialFingerprint === "string" &&
            /^[a-f0-9]{64}$/.test(value.operation.currentCredentialFingerprint))) &&
        Array.isArray(value.retainedSelections) &&
        value.retainedSelections.length === 0 &&
        value.requiresFreshGrants === true &&
        (!("consentReceipt" in value) ||
          value.consentReceipt === null ||
          record(value.consentReceipt))
      );
    }
    const baseSlotFields = [
      "contractVersion",
      "profile",
      "slot",
      "retainedSelections",
      "retirementCandidates",
      "legacyBlockers",
      "requiresFreshGrants",
    ];
    const v2SlotFields = [
      ...baseSlotFields,
      "dispatchMode",
      "autoWakeStatus",
      "preferredRoute",
      "availableModels",
      "defaultModelId",
      "tracks",
      "apiKey",
    ];
    const v2ClaudeFields = [...v2SlotFields, "routineTrigger"];
    const baseOk =
      (fields(value, baseSlotFields) ||
        fields(value, v2SlotFields) ||
        (parts[5] === "claude" && fields(value, v2ClaudeFields))) &&
      (value.slot === null || slotResponse(value.slot)) &&
      Array.isArray(value.retirementCandidates) &&
      value.retirementCandidates.length <= 32 &&
      value.retirementCandidates.every(credentialRef) &&
      Array.isArray(value.legacyBlockers) &&
      value.legacyBlockers.length <= 32 &&
      Array.isArray(value.retainedSelections) &&
      value.retainedSelections.length <= 100 &&
      value.requiresFreshGrants === true;
    if (!baseOk) return false;
    if (!("dispatchMode" in value)) return true;
    return (
      ["auto_wake", "conversational_pickup", "unconnected"].includes(String(value.dispatchMode)) &&
      nullableStr(value.autoWakeStatus, 64) &&
      (value.preferredRoute === null ||
        EXECUTION_ROUTES.includes(value.preferredRoute as (typeof EXECUTION_ROUTES)[number])) &&
      Array.isArray(value.availableModels) &&
      value.availableModels.length <= 64 &&
      value.availableModels.every(modelEntry) &&
      nullableStr(value.defaultModelId, 128) &&
      record(value.tracks) &&
      fields(value.tracks, [
        "mcp",
        "apiKey",
        "platformTrial",
        "hasTokenSealedKeys",
        "hasServerSealedKeys",
      ]) &&
      typeof value.tracks.mcp === "boolean" &&
      typeof value.tracks.apiKey === "boolean" &&
      typeof value.tracks.platformTrial === "boolean" &&
      typeof value.tracks.hasTokenSealedKeys === "boolean" &&
      typeof value.tracks.hasServerSealedKeys === "boolean" &&
      record(value.apiKey) &&
      fields(value.apiKey, [
        "configured",
        "keyHint",
        "fingerprint",
        "encryptionScheme",
        "availableModels",
        "defaultModelId",
        "paidTierConfirmed",
        "modelsUpdatedAt",
        "updatedAt",
      ]) &&
      typeof value.apiKey.configured === "boolean" &&
      nullableStr(value.apiKey.keyHint, 64) &&
      nullableStr(value.apiKey.fingerprint, 64) &&
      nullableStr(value.apiKey.encryptionScheme, 128) &&
      Array.isArray(value.apiKey.availableModels) &&
      value.apiKey.availableModels.every(modelEntry) &&
      nullableStr(value.apiKey.defaultModelId, 128) &&
      (value.apiKey.paidTierConfirmed === null ||
        typeof value.apiKey.paidTierConfirmed === "boolean") &&
      nullableInt(value.apiKey.modelsUpdatedAt, 0) &&
      nullableInt(value.apiKey.updatedAt, 0) &&
      (!("routineTrigger" in value) || routineTriggerResponse(value.routineTrigger))
    );
  }
  if (pathname.endsWith("/byok-run")) {
    return (
      fields(value, [
        "contractVersion",
        "profile",
        "resultId",
        "taskId",
        "taskVersion",
        "executionEpoch",
        "provider",
        "executionRoute",
        "modelId",
        "language",
        "triggerKind",
        "stableOperationId",
        "receivedAt",
      ]) &&
      value.contractVersion === CONTRACT &&
      value.profile === "folioview.byok-result.v1" &&
      [value.resultId, value.taskId].every(id) &&
      integer(value.taskVersion, 1) &&
      integer(value.executionEpoch, 1) &&
      PROVIDERS.includes(value.provider as (typeof PROVIDERS)[number]) &&
      ["api_key", "platform_trial"].includes(String(value.executionRoute)) &&
      typeof value.modelId === "string" &&
      value.modelId.length >= 1 &&
      value.modelId.length <= 128 &&
      typeof value.language === "string" &&
      value.triggerKind === "manual" &&
      typeof value.stableOperationId === "string" &&
      new RegExp(`^${OP}$`).test(value.stableOperationId) &&
      integer(value.receivedAt, 0)
    );
  }
  if (/\/byok-results\/[^/]+$/.test(pathname)) {
    return (
      fields(value, [
        "contractVersion",
        "profile",
        "metadata",
        "receipt",
        "context",
        "envelope",
        "rootJwk",
        "registryHistory",
      ]) &&
      value.contractVersion === CONTRACT &&
      value.profile === "folioview.byok-result.v1" &&
      record(value.metadata) &&
      record(value.receipt) &&
      record(value.context) &&
      record(value.envelope) &&
      record(value.rootJwk) &&
      Array.isArray(value.registryHistory)
    );
  }
  if (pathname.endsWith("/local-report-import")) {
    return (
      fields(value, [
        "contractVersion",
        "profile",
        "resultId",
        "taskId",
        "taskVersion",
        "executionEpoch",
        "provider",
        "triggerKind",
        "stableOperationId",
        "fingerprint",
        "receivedAt",
      ]) &&
      value.contractVersion === CONTRACT &&
      value.profile === "folioview.local-report-import.v1" &&
      [value.resultId, value.taskId].every(id) &&
      integer(value.taskVersion, 1) &&
      integer(value.executionEpoch, 1) &&
      value.provider === "chatgpt" &&
      value.triggerKind === "manual_local_import" &&
      typeof value.stableOperationId === "string" &&
      new RegExp(`^${OP}$`).test(value.stableOperationId) &&
      typeof value.fingerprint === "string" &&
      /^[a-f0-9]{64}$/.test(value.fingerprint) &&
      integer(value.receivedAt, 0)
    );
  }
  if (/\/local-report-imports\/[^/]+$/.test(pathname)) {
    return (
      fields(value, [
        "contractVersion",
        "profile",
        "metadata",
        "receipt",
        "attribution",
        "envelope",
        "rootJwk",
        "registryHistory",
      ]) &&
      value.contractVersion === CONTRACT &&
      value.profile === "folioview.local-report-import.v1" &&
      record(value.metadata) &&
      record(value.receipt) &&
      record(value.attribution) &&
      record(value.envelope) &&
      record(value.rootJwk) &&
      Array.isArray(value.registryHistory)
    );
  }
  // Ciphertext stays opaque here; trusted Worker verifies original controls.
  // No caller-supplied identity, code URL, dispatch claim or extra top-level data.
  const fieldsFor = path.endsWith("/capabilities")
    ? [
        "contractVersion",
        "profile",
        "enabled",
        "actions",
        "dispatchSupported",
        "nativeScheduleAttested",
      ]
    : /\/operations\/[^/]+\/cancel$/.test(path)
      ? ["contractVersion", "taskId", "operationId", "fingerprint", "state", "receipt"]
      : /\/manual\/[^/]+\/cancel$/.test(path)
        ? ["requestId", "cancelled"]
        : path.endsWith("/maintenance")
          ? ["contractVersion", "complete", "reviewRequired", "phase"]
          : path.endsWith("/orchestrated-tasks")
            ? ["contractVersion", "profile", "vaultId", "items"]
            : /\/trash(?:\/query)?$/.test(path)
              ? ["contractVersion", "items", "nextCursor"]
              : path.endsWith("/manual") && "items" in value
                ? ["contractVersion", "items"]
                : /\/manual(?:\/[^/]+)?$/.test(path) && "snapshot" in value
                  ? [
                      "receipt",
                      "snapshot",
                      "aggregate",
                      "reasons",
                      "expiresAt",
                      "canCancel",
                      "dispatchSupported",
                      "continuation",
                      "nativeScheduleAttested",
                    ]
                  : path.endsWith("/manual")
                    ? [
                        "contractVersion",
                        "requestId",
                        "taskId",
                        "fingerprint",
                        "acceptedAt",
                        "expiresAt",
                        "dispatchSupported",
                        "continuation",
                        "nativeScheduleAttested",
                      ]
                    : path.endsWith("/results/query")
                      ? [
                          "contractVersion",
                          "profile",
                          "items",
                          "nextCursor",
                          "total",
                          "historyScanPending",
                          "ordering",
                          "nativeScheduleAttested",
                        ]
                      : path.endsWith("/progress/query")
                        ? ["snapshot", "aggregate", "nativeScheduleAttested"]
                        : /\/(commands|operations\/[^/]+)$/.test(path)
                          ? [
                              "contractVersion",
                              "profile",
                              "taskId",
                              "operationId",
                              "fingerprint",
                              "definition",
                              "assignment",
                              "requiresFreshDelivery",
                              "nativeScheduleAttested",
                            ]
                          : [
                              "contractVersion",
                              "profile",
                              "taskId",
                              "taskVersion",
                              "executionEpoch",
                              "rules",
                              "assignments",
                              "dispatchSupported",
                              "nativeScheduleAttested",
                            ];
  if (
    !fields(value, fieldsFor) ||
    ("contractVersion" in value && value.contractVersion !== CONTRACT) ||
    ("profile" in value && value.profile !== "folioview.task-center.v1") ||
    ("dispatchSupported" in value && value.dispatchSupported !== false) ||
    ("nativeScheduleAttested" in value && value.nativeScheduleAttested !== false)
  )
    return false;
  if (
    /\/operations\/[^/]+\/cancel$/.test(path) &&
    (!["cancelled", "committed"].includes(value.state as string) ||
      (value.state === "cancelled" ? value.receipt !== null : !record(value.receipt)))
  )
    return false;
  if ("items" in value && (!Array.isArray(value.items) || value.items.length > 50)) return false;
  if (
    "assignments" in value &&
    (!Array.isArray(value.assignments) || value.assignments.length > 32)
  )
    return false;
  return true;
}
