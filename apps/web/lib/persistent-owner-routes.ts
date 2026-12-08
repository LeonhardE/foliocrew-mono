/** Shared closed owner route table; no Agent bearer or native OAuth approval proxy. */
const ID = "[A-Za-z0-9][A-Za-z0-9_-]{0,127}";
const OP = "[A-Za-z0-9_-]{22,128}";
export type PersistentOwnerRoute = {
  kind: "read" | "control" | "small" | "persistent-publication" | "credential-approval";
  max: number;
  operation?: boolean;
  author?: boolean;
  responseStatus: 200 | 201;
  query?: Record<string, "limit" | "persistent-cursor">;
};
export function persistentOwnerRoute(path: string, method: string): PersistentOwnerRoute | null {
  const match = (pattern: string) => new RegExp(`^${pattern}$`).test(path);
  if (
    method === "GET" &&
    (path === "/api/v3/agent-credentials/capabilities" ||
      match(`/api/v3/agent-credentials/${ID}/${ID}(?:/(?:setups|operations)/${OP})?`))
  )
    return { kind: "read", max: 0, responseStatus: 200 };
  if (
    method === "GET" &&
    match(`/api/v3/agent-credentials/${ID}/${ID}/restoration(?:/${ID}/[a-f0-9]{64})?`)
  )
    return { kind: "read", max: 0, responseStatus: 200 };
  if (method === "POST" && match(`/api/v3/agent-credentials/${ID}/${ID}/approvals`))
    return { kind: "credential-approval", max: 33000, operation: true, responseStatus: 201 };

  if (
    method === "GET" &&
    (path === "/api/v2/persistent-agents/capabilities" ||
      path === "/api/v2/persistent-connections" ||
      path === "/api/v2/persistent-account-authorizations/capabilities" ||
      match(
        `/api/v2/persistent-agents/${ID}/${ID}(?:/(?:resource-consent|activation-context|(?:operations|resource-operations)/${OP}))?`,
      ) ||
      match(`/api/v2/persistent-content/${ID}/tasks/${ID}/authority`) ||
      match(`/api/v2/persistent-content/${ID}/connections/${ID}/operations/${OP}`) ||
      match(`/api/v2/persistent-plans/${ID}/${ID}/${ID}`) ||
      match(`/api/v2/persistent-results/${ID}/${ID}`))
  )
    return { kind: "read", max: 0, responseStatus: 200 };
  if (method === "GET" && match(`/api/v2/persistent-results/${ID}`))
    return {
      kind: "read",
      max: 0,
      responseStatus: 200,
      query: { limit: "limit", cursor: "persistent-cursor" },
    };
  if (method === "POST" && match(`/api/v2/persistent-connections/${ID}/revocations`))
    return { kind: "small", max: 4096, responseStatus: 200 };
  if (
    method === "POST" &&
    match(
      `/api/v2/persistent-agents/${ID}/${ID}/(?:revocations|resource-approvals|resource-revocations)`,
    )
  )
    return {
      kind: "control",
      max: path.includes("/resource-") ? 98304 : 24576,
      operation: true,
      responseStatus: 201,
    };
  if (
    method === "POST" &&
    match(`/api/v2/persistent-content/${ID}/connections/${ID}/(?:resource-)?publications`)
  )
    return { kind: "persistent-publication", max: 540672, operation: true, responseStatus: 201 };
  if (method === "PATCH" && match(`/api/v2/persistent-results/${ID}/${ID}/state`))
    return { kind: "control", max: 24576, operation: true, author: true, responseStatus: 200 };
  return null;
}

const manualPreflight = new RegExp(`^/api/v3/task-center/${ID}/tasks/${ID}(?:/manual)?$`);
export function isManualPreflightRead(path: string, method: string) {
  return method === "GET" && manualPreflight.test(path);
}

export const OWNER_PROVIDERS = ["muse", "chatgpt", "claude", "gemini"] as const;
const PROVIDERS_RE = "(?:muse|chatgpt|claude|gemini)";

const byokRunPath = new RegExp(`^/api/v3/task-center/${ID}/tasks/${ID}/byok-run$`);
const byokProbePath = new RegExp(
  `^/api/v3/provider-connections/${ID}/${PROVIDERS_RE}/byok(?:/refresh-models)?$`,
);
export const BYOK_RUN_PROXY_MS = 75_000;
export const BYOK_RUN_CLIENT_MS = BYOK_RUN_PROXY_MS + 5_000;
export const BYOK_PROBE_PROXY_MS = 25_000;
export const BATCH_ACTIVATION_PROXY_MS = 25_000;
export const BATCH_ACTIVATION_CLIENT_MS = BATCH_ACTIVATION_PROXY_MS + 5_000;
const batchActivationPath = new RegExp(`^/api/v3/task-center/${ID}/tasks/${ID}/activate-batch$`);
const activationContextsQueryPath = new RegExp(
  `^/api/v3/provider-connections/${ID}/activation-contexts/query$`,
);
export function isBatchActivationWrite(path: string, method: string) {
  return method === "POST" && batchActivationPath.test(path);
}
export function isBatchActivationResponse(path: string, method: string) {
  return (
    method === "POST" && (batchActivationPath.test(path) || activationContextsQueryPath.test(path))
  );
}
export function isByokRunWrite(path: string, method: string) {
  return method === "POST" && byokRunPath.test(path);
}
export function isByokModelProbe(path: string, method: string) {
  return (
    ((method === "PUT" && path.endsWith("/byok")) ||
      (method === "POST" && path.endsWith("/byok/refresh-models"))) &&
    byokProbePath.test(path)
  );
}

/** Shared by the browser admission boundary and the server proxy. Only allowlisted query params. */
export function taskCenterRoute(path: string, method: string) {
  if (
    method === "GET" &&
    (path === "/api/v3/resources/display" ||
      path === "/api/v3/private-display-names/capabilities" ||
      new RegExp(
        `^/api/v3/private-display-names/${ID}/holdings(?:/${ID}(?:/operations/${OP})?)?$`,
      ).test(path))
  )
    return { kind: "read" as const, max: 0, responseStatus: 200 as const };
  if (
    method === "POST" &&
    new RegExp(`^/api/v3/private-display-names/${ID}/holdings/${ID}/commands$`).test(path)
  )
    return { kind: "center" as const, max: 16384, operation: true, responseStatus: 201 as const };
  if (
    method === "GET" &&
    (path === "/api/v3/provider-connections/capabilities" ||
      new RegExp(`^/api/v3/provider-connections/${ID}/(?:summary|display)$`).test(path))
  )
    return {
      kind: "read" as const,
      max: 0,
      responseStatus: 200 as const,
      query: { version: "version2" as const },
    };
  const providerPath = new RegExp(
    `^/api/v3/provider-connections/${ID}/${PROVIDERS_RE}(?:/operations/${OP})?$`,
  );
  if (
    method === "GET" &&
    (new RegExp(`^/api/v3/provider-connections/${ID}/chatgpt/work-events$`).test(path) ||
      new RegExp(`^/api/v3/provider-connections/${ID}/gemini/trial-quota$`).test(path) ||
      new RegExp(`^/api/v3/provider-connections/${ID}/claude/routine-trigger$`).test(path) ||
      new RegExp(`^/api/v3/provider-connections/${ID}/${PROVIDERS_RE}/byok$`).test(path) ||
      providerPath.test(path))
  )
    return { kind: "read" as const, max: 0, responseStatus: 200 as const };
  if (
    method === "POST" &&
    new RegExp(`^/api/v3/provider-connections/${ID}/${PROVIDERS_RE}/commands$`).test(path)
  )
    return { kind: "center" as const, max: 140000, operation: true, responseStatus: 201 as const };
  if (
    method === "POST" &&
    new RegExp(`^/api/v3/provider-connections/${ID}/${PROVIDERS_RE}/direct-enroll$`).test(path)
  )
    return { kind: "center" as const, max: 180000, operation: true, responseStatus: 201 as const };
  if (
    method === "PUT" &&
    new RegExp(`^/api/v3/provider-connections/${ID}/${PROVIDERS_RE}/server-sealed-keys$`).test(path)
  )
    return { kind: "center" as const, max: 32768, responseStatus: 200 as const };
  if (
    method === "DELETE" &&
    new RegExp(`^/api/v3/provider-connections/${ID}/${PROVIDERS_RE}/server-sealed-keys$`).test(path)
  )
    return { kind: "center" as const, max: 0, bodyless: true, responseStatus: 200 as const };
  if (
    method === "PUT" &&
    new RegExp(`^/api/v3/provider-connections/${ID}/${PROVIDERS_RE}/route-preference$`).test(path)
  )
    return { kind: "center" as const, max: 4096, responseStatus: 200 as const };
  if (
    method === "PUT" &&
    new RegExp(`^/api/v3/provider-connections/${ID}/${PROVIDERS_RE}/byok$`).test(path)
  )
    return { kind: "center" as const, max: 8192, responseStatus: 200 as const };
  if (
    method === "DELETE" &&
    new RegExp(`^/api/v3/provider-connections/${ID}/${PROVIDERS_RE}/byok$`).test(path)
  )
    return { kind: "center" as const, max: 0, bodyless: true, responseStatus: 200 as const };
  if (
    method === "POST" &&
    new RegExp(`^/api/v3/provider-connections/${ID}/${PROVIDERS_RE}/byok/refresh-models$`).test(
      path,
    )
  )
    return { kind: "center" as const, max: 1024, responseStatus: 200 as const };
  if (
    method === "PATCH" &&
    new RegExp(`^/api/v3/provider-connections/${ID}/${PROVIDERS_RE}/byok/default-model$`).test(path)
  )
    return { kind: "center" as const, max: 2048, responseStatus: 200 as const };
  if (
    method === "PUT" &&
    new RegExp(`^/api/v3/provider-connections/${ID}/claude/routine-trigger$`).test(path)
  )
    return { kind: "center" as const, max: 8192, responseStatus: 200 as const };
  if (
    method === "DELETE" &&
    new RegExp(`^/api/v3/provider-connections/${ID}/claude/routine-trigger$`).test(path)
  )
    return { kind: "center" as const, max: 0, bodyless: true, responseStatus: 200 as const };
  if (
    method === "GET" &&
    (path === "/api/v3/task-center/capabilities" ||
      new RegExp(
        `^/api/v3/task-center/${ID}/(?:trash|orchestrated-tasks|tasks/${ID}(?:/operations/${OP}|/manual(?:/${OP})?|/(?:byok-results|local-report-imports)/${ID}|/readiness)?)$`,
      ).test(path))
  )
    return { kind: "read" as const, max: 0, responseStatus: 200 as const };
  if (
    method === "DELETE" &&
    new RegExp(`^/api/v3/task-center/${ID}/tasks/${ID}/readiness/${ID}$`).test(path)
  )
    return { kind: "center" as const, max: 0, bodyless: true, responseStatus: 200 as const };
  if (method !== "POST") return null;
  if (activationContextsQueryPath.test(path))
    return { kind: "center" as const, max: 4096, responseStatus: 200 as const };
  if (new RegExp(`^/api/v3/task-center/${ID}/tasks/${ID}/detail/query$`).test(path))
    return { kind: "task-detail" as const, max: 512, responseStatus: 200 as const };
  if (batchActivationPath.test(path))
    return { kind: "center" as const, max: 1572864, operation: true, responseStatus: 201 as const };
  if (new RegExp(`^/api/v3/task-center/${ID}/tasks/${ID}/readiness$`).test(path))
    return { kind: "center" as const, max: 4096, responseStatus: 200 as const };
  if (new RegExp(`^/api/v3/task-center/${ID}/tasks/${ID}/(?:commands|manual)$`).test(path))
    return { kind: "center" as const, max: 24576, operation: true, responseStatus: 201 as const };
  if (new RegExp(`^/api/v3/task-center/${ID}/tasks/${ID}/byok-run$`).test(path))
    return { kind: "center" as const, max: 524288, operation: true, responseStatus: 201 as const };
  if (new RegExp(`^/api/v3/task-center/${ID}/tasks/${ID}/local-report-import$`).test(path))
    return { kind: "center" as const, max: 262144, operation: true, responseStatus: 201 as const };
  if (
    new RegExp(
      `^/api/v3/task-center/${ID}/(?:trash/query|tasks/${ID}/(?:results/query|progress/query|maintenance|manual/${OP}/cancel|operations/${OP}/cancel))$`,
    ).test(path)
  )
    return { kind: "center" as const, max: 8192, responseStatus: 200 as const };
  return null;
}
