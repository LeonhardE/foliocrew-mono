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

/** Shared by the browser admission boundary and the server proxy. No query strings. */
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
  const providerPath = new RegExp(
    `^/api/v3/provider-connections/${ID}/(?:muse|chatgpt)(?:/operations/${OP})?$`,
  );
  if (
    method === "GET" &&
    (path === "/api/v3/provider-connections/capabilities" ||
      new RegExp(`^/api/v3/provider-connections/${ID}/(?:summary|display)$`).test(path) ||
      new RegExp(`^/api/v3/provider-connections/${ID}/chatgpt/work-events$`).test(path) ||
      providerPath.test(path))
  )
    return { kind: "read" as const, max: 0, responseStatus: 200 as const };
  if (
    method === "POST" &&
    new RegExp(`^/api/v3/provider-connections/${ID}/(?:muse|chatgpt)/commands$`).test(path)
  )
    return { kind: "center" as const, max: 140000, operation: true, responseStatus: 201 as const };
  if (
    method === "GET" &&
    (path === "/api/v3/task-center/capabilities" ||
      new RegExp(
        `^/api/v3/task-center/${ID}/(?:trash|tasks/${ID}(?:/operations/${OP}|/manual(?:/${OP})?)?)$`,
      ).test(path))
  )
    return { kind: "read" as const, max: 0, responseStatus: 200 as const };
  if (method !== "POST") return null;
  if (new RegExp(`^/api/v3/task-center/${ID}/tasks/${ID}/detail/query$`).test(path))
    return { kind: "task-detail" as const, max: 512, responseStatus: 200 as const };
  if (new RegExp(`^/api/v3/task-center/${ID}/tasks/${ID}/(?:commands|manual)$`).test(path))
    return { kind: "center" as const, max: 24576, operation: true, responseStatus: 201 as const };
  if (
    new RegExp(
      `^/api/v3/task-center/${ID}/(?:trash/query|tasks/${ID}/(?:results/query|progress/query|maintenance|manual/${OP}/cancel|operations/${OP}/cancel))$`,
    ).test(path)
  )
    return { kind: "center" as const, max: 8192, responseStatus: 200 as const };
  return null;
}
