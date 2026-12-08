/** Batch task activation, batched activation-context, and readiness checklist contracts. */
import { canonical, deny, unique, validate } from "./crypto.mjs";

export const TASK_CENTER_BATCH_ACTIVATION_PROFILE = "folioview.task-center-batch-activation.v1";
export const PERSISTENT_ACTIVATION_CONTEXT_BATCH_PROFILE =
  "folioview.persistent-activation-context-batch.v1";
export const EXECUTOR_READINESS_PROFILE = "folioview.executor-readiness.v1";
export const READINESS_CONFIRMATION_KINDS = Object.freeze([
  "external_schedule",
  "conversational_pickup",
]);
export const READINESS_AUTHORITY = "owner_checklist_ack";
export const READINESS_STALE_REASONS = Object.freeze([
  "task_version",
  "execution_epoch",
  "rule_version",
  "assignment_version",
  "route",
  "connection",
  "assignment_inactive",
]);
export const MAX_BATCH_ACTIVATION_BYTES = 1572864;
const MAX_CONTROL_BYTES = 65536;

function assertWithinBytes(value, limit) {
  if (canonical(value).length > limit) deny("payload_too_large");
}

function assertProviderRoute(provider, route) {
  if (route === "platform_trial" && provider !== "gemini") deny("invalid_schema");
}

export function validateActivationContextBatchRequest(value) {
  assertWithinBytes(value, MAX_CONTROL_BYTES);
  validate("ActivationContextBatchRequest", value);
  unique(value.providers);
  return structuredClone(value);
}

export function validateActivationContextBatchResponse(value) {
  assertWithinBytes(value, MAX_BATCH_ACTIVATION_BYTES);
  validate("ActivationContextBatchResponse", value);
  unique(value.items.map((item) => item.provider));
  return structuredClone(value);
}

export function validateBatchActivationRequest(value) {
  assertWithinBytes(value, MAX_BATCH_ACTIVATION_BYTES);
  validate("TaskCenterBatchActivationRequest", value);
  if (value.setRules === null && !value.removeAssignments.length && !value.providers.length) {
    deny("invalid_schema");
  }
  unique(value.providers.map((entry) => entry.provider));
  const operationIds = [];
  if (value.setRules !== null) operationIds.push(value.setRules.operationId);
  for (const item of value.removeAssignments) operationIds.push(item.operationId);
  for (const entry of value.providers) {
    if (entry.resourceConsent !== null) operationIds.push(entry.resourceConsent.operationId);
    for (const pub of entry.publications) operationIds.push(pub.operationId);
    if (entry.setAssignment !== null) operationIds.push(entry.setAssignment.operationId);
  }
  unique(operationIds);
  return structuredClone(value);
}

export function validateBatchActivationResponse(value) {
  assertWithinBytes(value, MAX_BATCH_ACTIVATION_BYTES);
  validate("TaskCenterBatchActivationResponse", value);
  unique(value.providerReceipts.map((entry) => entry.provider));
  return structuredClone(value);
}

export function validateExecutorReadinessAckRequest(value) {
  assertWithinBytes(value, MAX_CONTROL_BYTES);
  validate("ExecutorReadinessAckRequest", value);
  assertProviderRoute(value.provider, value.confirmedRoute);
  return structuredClone(value);
}

export function validateExecutorReadinessAck(value) {
  assertWithinBytes(value, MAX_CONTROL_BYTES);
  validate("ExecutorReadinessAck", value);
  assertProviderRoute(value.provider, value.confirmedRoute);
  if (value.authority !== READINESS_AUTHORITY) deny("invalid_schema");
  return structuredClone(value);
}

export function validateExecutorReadinessState(value) {
  assertWithinBytes(value, MAX_BATCH_ACTIVATION_BYTES);
  validate("ExecutorReadinessState", value);
  unique(value.items.map((entry) => entry.ack.assignmentId));
  for (const entry of value.items) {
    const ack = entry.ack;
    if (ack.taskId !== value.taskId) deny("recipient_binding_mismatch");
    assertProviderRoute(ack.provider, ack.confirmedRoute);
  }
  return structuredClone(value);
}

export function evaluateExecutorReadinessAck(ack, currentAssignment) {
  const checked = validateExecutorReadinessAck(ack);
  if (!currentAssignment || currentAssignment.status !== "active") {
    return { stale: true, staleReasons: ["assignment_inactive"] };
  }
  if (
    currentAssignment.assignmentId !== checked.assignmentId ||
    currentAssignment.provider !== checked.provider
  ) {
    deny("recipient_binding_mismatch");
  }
  const staleReasons = [];
  if (currentAssignment.taskVersion !== checked.confirmedTaskVersion) {
    staleReasons.push("task_version");
  }
  if (currentAssignment.executionEpoch !== checked.confirmedExecutionEpoch) {
    staleReasons.push("execution_epoch");
  }
  if (currentAssignment.ruleVersion !== checked.confirmedRuleVersion) {
    staleReasons.push("rule_version");
  }
  if (currentAssignment.assignmentVersion !== checked.confirmedAssignmentVersion) {
    staleReasons.push("assignment_version");
  }
  const liveRoute = currentAssignment.executionRoute ?? "mcp";
  if (liveRoute !== checked.confirmedRoute) {
    staleReasons.push("route");
  }
  if (currentAssignment.credential?.connectionId !== checked.confirmedConnectionId) {
    staleReasons.push("connection");
  }
  return { stale: staleReasons.length > 0, staleReasons };
}
