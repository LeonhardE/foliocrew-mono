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
const TRIAL_QUOTA_FIELDS = [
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
];
export const trialQuotaResponse = (v: unknown) =>
  record(v) &&
  (fields(v, TRIAL_QUOTA_FIELDS) || fields(v, [...TRIAL_QUOTA_FIELDS, "unlimited"])) &&
  (!("unlimited" in v) || typeof v.unlimited === "boolean") &&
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
const EXECUTOR_READINESS_PROFILE = "folioview.executor-readiness.v1";
const READINESS_CONFIRMATION_KINDS = ["external_schedule", "conversational_pickup"] as const;
const READINESS_STALE_REASONS = [
  "task_version",
  "execution_epoch",
  "rule_version",
  "assignment_version",
  "route",
  "connection",
  "assignment_inactive",
] as const;
const isExecutorReadinessState = (
  v: unknown,
  expectedTaskId?: string,
  expectedVaultId?: string,
): boolean => {
  if (
    !record(v) ||
    !fields(v, ["contractVersion", "profile", "taskId", "items"]) ||
    v.contractVersion !== CONTRACT ||
    v.profile !== EXECUTOR_READINESS_PROFILE ||
    !id(v.taskId) ||
    (expectedTaskId !== undefined && v.taskId !== expectedTaskId) ||
    !Array.isArray(v.items) ||
    v.items.length > 32
  )
    return false;
  const seenAssignments = new Set<string>();
  for (const entry of v.items) {
    if (
      !record(entry) ||
      !fields(entry, ["ack", "stale", "staleReasons"]) ||
      typeof entry.stale !== "boolean" ||
      !Array.isArray(entry.staleReasons) ||
      entry.staleReasons.length > 7
    )
      return false;
    const seenReasons = new Set<string>();
    for (const r of entry.staleReasons) {
      if (
        typeof r !== "string" ||
        !READINESS_STALE_REASONS.includes(r as (typeof READINESS_STALE_REASONS)[number]) ||
        seenReasons.has(r)
      )
        return false;
      seenReasons.add(r);
    }
    const ack = entry.ack;
    if (
      !record(ack) ||
      !fields(ack, [
        "contractVersion",
        "profile",
        "vaultId",
        "taskId",
        "assignmentId",
        "provider",
        "confirmedTaskVersion",
        "confirmedExecutionEpoch",
        "confirmedRuleVersion",
        "confirmedAssignmentVersion",
        "confirmedRoute",
        "confirmedConnectionId",
        "confirmationKind",
        "confirmedAt",
        "authority",
      ]) ||
      ack.contractVersion !== CONTRACT ||
      ack.profile !== EXECUTOR_READINESS_PROFILE ||
      ack.authority !== "owner_checklist_ack" ||
      !id(ack.vaultId) ||
      (expectedVaultId !== undefined && ack.vaultId !== expectedVaultId) ||
      ack.taskId !== v.taskId ||
      !id(ack.assignmentId) ||
      seenAssignments.has(ack.assignmentId) ||
      typeof ack.provider !== "string" ||
      !PROVIDERS.includes(ack.provider as (typeof PROVIDERS)[number]) ||
      typeof ack.confirmedRoute !== "string" ||
      !EXECUTION_ROUTES.includes(ack.confirmedRoute as (typeof EXECUTION_ROUTES)[number]) ||
      (ack.confirmedRoute === "platform_trial" && ack.provider !== "gemini") ||
      !id(ack.confirmedConnectionId) ||
      typeof ack.confirmationKind !== "string" ||
      !READINESS_CONFIRMATION_KINDS.includes(
        ack.confirmationKind as (typeof READINESS_CONFIRMATION_KINDS)[number],
      ) ||
      !integer(ack.confirmedTaskVersion, 1) ||
      !integer(ack.confirmedExecutionEpoch, 1) ||
      !integer(ack.confirmedRuleVersion, 1) ||
      !integer(ack.confirmedAssignmentVersion, 1) ||
      !integer(ack.confirmedAt, 0)
    )
      return false;
    seenAssignments.add(ack.assignmentId);
  }
  return true;
};
const id = (v: unknown): v is string => typeof v === "string" && new RegExp(`^${ID}$`).test(v);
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
    if (path.endsWith("/activation-contexts/query"))
      return (
        fields(body, ["contractVersion", "profile", "providers"]) &&
        body.profile === "folioview.persistent-activation-context-batch.v1" &&
        Array.isArray(body.providers) &&
        body.providers.length >= 1 &&
        body.providers.length <= 4 &&
        body.providers.every(
          (p: unknown) =>
            typeof p === "string" && PROVIDERS.includes(p as (typeof PROVIDERS)[number]),
        ) &&
        new Set(body.providers).size === body.providers.length
      );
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
  if (path.endsWith("/readiness"))
    return (
      fields(body, [
        "contractVersion",
        "profile",
        "assignmentId",
        "provider",
        "confirmedTaskVersion",
        "confirmedExecutionEpoch",
        "confirmedRuleVersion",
        "confirmedAssignmentVersion",
        "confirmedRoute",
        "confirmedConnectionId",
        "confirmationKind",
      ]) &&
      body.profile === EXECUTOR_READINESS_PROFILE &&
      id(body.assignmentId) &&
      typeof body.provider === "string" &&
      PROVIDERS.includes(body.provider as (typeof PROVIDERS)[number]) &&
      integer(body.confirmedTaskVersion, 1) &&
      integer(body.confirmedExecutionEpoch, 1) &&
      integer(body.confirmedRuleVersion, 1) &&
      integer(body.confirmedAssignmentVersion, 1) &&
      typeof body.confirmedRoute === "string" &&
      EXECUTION_ROUTES.includes(body.confirmedRoute as (typeof EXECUTION_ROUTES)[number]) &&
      (body.confirmedRoute !== "platform_trial" || body.provider === "gemini") &&
      id(body.confirmedConnectionId) &&
      (body.confirmationKind === "external_schedule" ||
        body.confirmationKind === "conversational_pickup")
    );
  if (path.endsWith("/activate-batch")) {
    if (
      !fields(body, ["contractVersion", "profile", "setRules", "removeAssignments", "providers"]) ||
      body.profile !== "folioview.task-center-batch-activation.v1" ||
      !Array.isArray(body.removeAssignments) ||
      body.removeAssignments.length > 32 ||
      !Array.isArray(body.providers) ||
      body.providers.length > 4 ||
      (body.setRules === null && body.removeAssignments.length === 0 && body.providers.length === 0)
    )
      return false;
    const opRe = new RegExp(`^${OP}$`);
    const validCmd = (v: unknown) =>
      record(v) &&
      fields(v, ["operationId", "command"]) &&
      typeof v.operationId === "string" &&
      opRe.test(v.operationId) &&
      signedObject(v.command);
    if (body.setRules !== null && !validCmd(body.setRules)) return false;
    for (const r of body.removeAssignments) {
      if (
        !record(r) ||
        !fields(r, ["operationId", "command", "deleteServerSealedKeys"]) ||
        typeof r.operationId !== "string" ||
        !opRe.test(r.operationId) ||
        !signedObject(r.command) ||
        typeof r.deleteServerSealedKeys !== "boolean"
      )
        return false;
    }
    const seenProviders = new Set<string>();
    for (const p of body.providers) {
      if (
        !record(p) ||
        !fields(p, [
          "provider",
          "connectionId",
          "resourceConsent",
          "publications",
          "setAssignment",
          "serverSealedAgentKeys",
        ]) ||
        typeof p.provider !== "string" ||
        !PROVIDERS.includes(p.provider as (typeof PROVIDERS)[number]) ||
        seenProviders.has(p.provider) ||
        !id(p.connectionId) ||
        (p.resourceConsent !== null && !validCmd(p.resourceConsent)) ||
        (p.setAssignment !== null && !validCmd(p.setAssignment)) ||
        !Array.isArray(p.publications) ||
        p.publications.length > 12
      )
        return false;
      seenProviders.add(p.provider);
      for (const pub of p.publications) {
        if (
          !record(pub) ||
          !fields(pub, ["kind", "operationId", "carrier", "resolveResource"]) ||
          (pub.kind !== "task" && pub.kind !== "resource") ||
          typeof pub.operationId !== "string" ||
          !opRe.test(pub.operationId) ||
          !record(pub.carrier) ||
          typeof pub.resolveResource !== "boolean"
        )
          return false;
      }
      if (p.serverSealedAgentKeys !== null) {
        if (!record(p.serverSealedAgentKeys)) return false;
        if (p.serverSealedAgentKeys.action === "delete") {
          if (!fields(p.serverSealedAgentKeys, ["action"])) return false;
        } else if (p.serverSealedAgentKeys.action === "upsert") {
          const allowedSealed =
            "serverWrappingKey" in p.serverSealedAgentKeys
              ? ["action", "envelope", "serverWrappingKey"]
              : ["action", "envelope"];
          if (
            !fields(p.serverSealedAgentKeys, allowedSealed) ||
            !record(p.serverSealedAgentKeys.envelope) ||
            ("serverWrappingKey" in p.serverSealedAgentKeys &&
              (typeof p.serverSealedAgentKeys.serverWrappingKey !== "string" ||
                !/^[A-Za-z0-9_-]{43,44}$/.test(p.serverSealedAgentKeys.serverWrappingKey)))
          )
            return false;
        } else return false;
      }
    }
    return true;
  }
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
  if (
    pathname.startsWith("/api/v3/provider-connections/") &&
    pathname.endsWith("/activation-contexts/query")
  )
    return (
      fields(value, ["contractVersion", "profile", "items"]) &&
      value.contractVersion === CONTRACT &&
      value.profile === "folioview.persistent-activation-context-batch.v1" &&
      Array.isArray(value.items) &&
      value.items.length >= 1 &&
      value.items.length <= 4 &&
      value.items.every(
        (item: unknown) =>
          record(item) &&
          fields(item, [
            "provider",
            "connectionId",
            "slot",
            "identityState",
            "resourceState",
            "receipts",
            "publishedResources",
          ]) &&
          typeof item.provider === "string" &&
          PROVIDERS.includes(item.provider as (typeof PROVIDERS)[number]) &&
          (item.connectionId === null || id(item.connectionId)) &&
          (item.slot === null || slotResponse(item.slot)) &&
          (item.identityState === null || record(item.identityState)) &&
          (item.resourceState === null || record(item.resourceState)) &&
          Array.isArray(item.receipts) &&
          Array.isArray(item.publishedResources),
      )
    );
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
  if (/\/readiness(?:\/[^/]+)?$/.test(pathname)) {
    const parts = pathname.split("/");
    return isExecutorReadinessState(value, parts[6], parts[4]);
  }
  if (pathname.endsWith("/activate-batch")) {
    const parts = pathname.split("/");
    const vaultFromPath = parts[4];
    const taskFromPath = parts[6];
    if (
      !fields(value, [
        "contractVersion",
        "profile",
        "rulesReceipt",
        "removedAssignmentReceipts",
        "providerReceipts",
        "detail",
      ]) ||
      value.contractVersion !== CONTRACT ||
      value.profile !== "folioview.task-center-batch-activation.v1" ||
      (value.rulesReceipt !== null && !record(value.rulesReceipt)) ||
      !Array.isArray(value.removedAssignmentReceipts) ||
      !Array.isArray(value.providerReceipts) ||
      value.providerReceipts.length > 4 ||
      !record(value.detail)
    )
      return false;
    const d = value.detail;
    if (
      !fields(d, ["contractVersion", "profile", "state", "manual", "readiness"]) ||
      d.contractVersion !== CONTRACT ||
      d.profile !== "folioview.owner-task-detail.v1" ||
      !record(d.state) ||
      d.state.taskId !== taskFromPath ||
      !record(d.manual) ||
      !Array.isArray(d.manual.items) ||
      !isExecutorReadinessState(d.readiness, taskFromPath, vaultFromPath)
    )
      return false;
    return value.providerReceipts.every(
      (entry: unknown) =>
        record(entry) &&
        fields(entry, [
          "provider",
          "connectionId",
          "consentReceipt",
          "publicationReceipts",
          "assignmentReceipt",
          "serverSealedKeysStatus",
        ]) &&
        typeof entry.provider === "string" &&
        PROVIDERS.includes(entry.provider as (typeof PROVIDERS)[number]) &&
        id(entry.connectionId) &&
        (entry.consentReceipt === null || record(entry.consentReceipt)) &&
        Array.isArray(entry.publicationReceipts) &&
        (entry.assignmentReceipt === null || record(entry.assignmentReceipt)) &&
        ["unchanged", "upserted", "deleted"].includes(String(entry.serverSealedKeysStatus)),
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
