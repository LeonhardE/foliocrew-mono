import { createHash } from "node:crypto";
import { readResourceDisplay, RESOURCE_DISPLAY_PATH } from "../resource-display";
import { TRANSPORT_HISTORY_FORMAT } from "../reference-history";
import "server-only";
import {
  parseTaskDetail,
  parseTaskControls,
  taskControlsRequest,
  taskDetailRequest,
} from "../task-detail-read";
import { taskOverviewRequest, TASK_OVERVIEW_PROXY_MS } from "../task-overview-request";
import { parseTaskOverview, overviewPacketIds } from "../task-overview";
import {
  taskCenterRoute,
  taskCenterRequest,
  taskCenterResponse,
  trialQuotaResponse,
} from "./task-center-owner";
import {
  BATCH_ACTIVATION_PROXY_MS,
  BYOK_PROBE_PROXY_MS,
  BYOK_RUN_PROXY_MS,
  isBatchActivationResponse,
  isBatchActivationWrite,
  isByokModelProbe,
  isByokRunWrite,
  isManualPreflightRead,
  persistentOwnerRoute,
} from "../persistent-owner-routes";
import { connectionSummary, connectionDisplay } from "../connection-summary";
import {
  persistentRequest,
  persistentResponse,
  credentialApprovalRequest,
  credentialReceipt,
} from "./persistent-owner-contracts";
import { cancellationRequest, cancellationResponse } from "./upload-cancellation";

import {
  hubResponse,
  retiredResultMetadataPage,
  vaultKeyRenewalRequest,
  vaultLifecycleArchive,
  vaultLifecycleCommand,
} from "./hub-owner-contracts";

import {
  CONTRACT,
  JWT,
  Failure,
  fail,
  requireSameOrigin,
  createEdgeOriginVerifier,
  fields,
  integer,
  errorResponse,
  until,
  bytes,
  json,
  carrier,
  signedObject,
  record,
  createFirebaseVerifier,
  forwardResponse,
  proxyClock,
  timeProxyResponse,
  type Options,
} from "./owner-transport";

const PREFIX = "/api/private/agent-hub";
function capabilitiesResponse(caps: { agents: unknown; account: unknown; credentials: unknown }) {
  return (
    persistentResponse("/api/v2/persistent-agents/capabilities", "GET", caps.agents) &&
    persistentResponse(
      "/api/v2/persistent-account-authorizations/capabilities",
      "GET",
      caps.account,
    ) &&
    persistentResponse("/api/v3/agent-credentials/capabilities", "GET", caps.credentials)
  );
}
function summaryResponse(path: string, body: unknown) {
  return (
    connectionSummary(body, path.split("/")[4]) &&
    persistentResponse("/api/v2/persistent-connections", "GET", {
      contractVersion: CONTRACT,
      profile: "folioview.persistent-account.v1",
      connections: body.connections,
    }) &&
    Object.entries(body.providers).every(([provider, state]) =>
      taskCenterResponse(`/api/v3/provider-connections/${body.vaultId}/${provider}`, state),
    ) &&
    body.credentials.every((item) =>
      persistentResponse(
        `/api/v3/agent-credentials/${body.vaultId}/${item.connectionId}`,
        "GET",
        item.state,
      ),
    ) &&
    (body.workEvents === undefined ||
      taskCenterResponse(
        `/api/v3/provider-connections/${body.vaultId}/chatgpt/work-events`,
        body.workEvents,
      )) &&
    (body.capabilities === undefined ||
      (capabilitiesResponse(body.capabilities) &&
        typeof body.capabilities.providerSlots?.enabled === "boolean")) &&
    (body.geminiTrial === undefined || trialQuotaResponse(body.geminiTrial))
  );
}
function displayResponse(path: string, body: unknown) {
  if (!connectionDisplay(body, path.split("/")[4])) return false;
  return (
    capabilitiesResponse(body.capabilities) &&
    (body.mode === "separate" ||
      (hubResponse("/api/v2/vaults/current", "GET", body.vaultResponse) &&
        summaryResponse(`/api/v3/provider-connections/${body.vaultId}/summary`, body.summary)))
  );
}
function detailResponse(path: string, body: unknown, request: unknown, uid: string) {
  const [, , , , vault, , task] = path.split("/");
  const withReadiness = record(request) && request.includeReadiness === true;
  try {
    if (taskControlsRequest(request)) {
      const view = parseTaskControls(
        body,
        vault,
        task,
        createHash("sha256").update(uid).digest("hex"),
        { includeReadiness: withReadiness },
      );
      const base = `/api/v3/task-center/${vault}/tasks/${task}`;
      return (
        taskCenterResponse(base, view.state) && taskCenterResponse(base + "/manual", view.manual)
      );
    }
    if (!taskDetailRequest(request)) return false;
    const v = parseTaskDetail(body, vault, task, request);
    return (
      taskCenterResponse(`/api/v3/task-center/${vault}/tasks/${task}`, v.state) &&
      (v.vaultResponse?.status !== "ready" ||
        (hubResponse("/api/v2/vaults/current", "GET", v.vaultResponse.data) &&
          (!v.vaultResponse.data.vault.archive ||
            v.vaultResponse.data.vault.archive.ownerSubject ===
              createHash("sha256").update(uid).digest("hex")))) &&
      (v.packet?.status !== "ready" ||
        hubResponse(`/api/v2/tasks/${task}`, "GET", v.packet.data)) &&
      (v.legacy?.status !== "ready" ||
        (persistentResponse(
          `/api/v2/persistent-content/${vault}/tasks/${task}/authority`,
          "GET",
          v.legacy.data,
        ) &&
          (!v.legacy.data.authority ||
            v.legacy.data.authority.context.ownerSubject ===
              createHash("sha256").update(uid).digest("hex")))) &&
      (v.attribution?.status !== "ready" ||
        persistentResponse("/api/v2/persistent-connections", "GET", v.attribution.data))
    );
  } catch {
    return false;
  }
}
function taskDisplayResponse(path: string, body: unknown, request: unknown, uid: string) {
  if (path.endsWith("/detail/query")) return detailResponse(path, body, request, uid);
  try {
    if (!taskOverviewRequest(request)) return false;
    const v = parseTaskOverview(
      body,
      path.split("/")[4],
      request.knownPacketVersions,
      request.packetLimit,
      request.preferredTaskId,
    );
    const ids =
      request.packetLimit === 4
        ? overviewPacketIds(v.tasks.items, request.knownPacketVersions, request.preferredTaskId)
        : [];
    return (
      hubResponse("/api/v2/tasks", "GET", v.tasks) &&
      taskCenterResponse("/api/v3/task-center/capabilities", v.capabilities) &&
      persistentResponse(`/api/v2/persistent-results/${v.vaultId}`, "GET", v.feeds.persistent) &&
      (!v.feeds.foreground ||
        (retiredResultMetadataPage(v.feeds.foreground) &&
          retiredResultMetadataPage(v.feeds.archived))) &&
      persistentResponse("/api/v2/persistent-connections", "GET", v.connections) &&
      (v.packets === null ||
        hubResponse("/api/v2/tasks/packets/query", "POST", v.packets, undefined, ids))
    );
  } catch {
    return false;
  }
}
const ID = "[A-Za-z0-9][A-Za-z0-9_-]{0,127}";
const identifier = (value: unknown) =>
  typeof value === "string" && new RegExp(`^${ID}$`).test(value);
const digest = (value: unknown) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const BINDING = ["ref", "sourceEpoch"];
type Rule = {
  kind:
    | "center"
    | "persistent-publication"
    | "credential-approval"
    | "read"
    | "bootstrap"
    | "registry"
    | "archive"
    | "key-renewal"
    | "lifecycle-control"
    | "deletion-withdrawal"
    | "control"
    | "small"
    | "portfolio-user-authority"
    | "task-create"
    | "task-update"
    | "task-transition"
    | "task-detail"
    | "task-overview"
    | "task-packets"
    | "stage"
    | "commit";
  max: number;
  bodyless?: boolean;
  operation?: boolean;
  author?: boolean;
  vaultId?: string;
  responseStatus?: 200 | 201;
  query?: Record<string, "limit" | "cursor" | "persistent-cursor" | "version2">;
  cancel?: { slot: string; id?: string };
};
type Config = { origin: string; project: string };

export function hubConfiguration(env: NodeJS.ProcessEnv): Config | null {
  const origin = env.FOLIOVIEW_HUB_ORIGIN ?? "";
  const project = env.FOLIOVIEW_OWNER_FIREBASE_PROJECT_ID ?? "";
  if (
    env.FOLIOVIEW_HUB_OWNER_ENABLED !== "true" ||
    !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project) ||
    !/^https:\/\/agent-hub-api-[0-9]{1,20}\.[a-z]+(?:-[a-z0-9]+)+[0-9]\.run\.app$/.test(origin)
  )
    return null;
  return { origin, project };
}

function decimal(value: string, maximum: number) {
  return (
    /^[1-9][0-9]{0,15}$/.test(value) &&
    Number.isSafeInteger(Number(value)) &&
    Number(value) <= maximum
  );
}

function route(
  request: Request,
  edgeOrigin: ReturnType<typeof createEdgeOriginVerifier>,
): { path: string; rule: Rule } {
  const url = new URL(request.url);
  // Query values can be encoded; encoded PATH separators/segments cannot select a route.
  if (/[\\%#]/.test(request.url.split("?", 1)[0]) || url.hash) fail();
  requireSameOrigin(request, url, edgeOrigin);
  if (!url.pathname.startsWith(PREFIX + "/")) fail();
  const path = url.pathname.slice(PREFIX.length);
  const get = request.method === "GET";
  let rule: Rule | undefined;
  const center = taskCenterRoute(path, request.method);
  const persistent = persistentOwnerRoute(path, request.method);
  if (
    get &&
    path === RESOURCE_DISPLAY_PATH &&
    (request.headers.has("x-serverless-authorization") ||
      request.headers.has("x-folioview-delegation"))
  )
    fail("insufficient_scope");
  if (center) rule = center;
  else if (persistent) rule = persistent;
  else if (get && ["/api/v2/vaults/current", "/api/v2/resources/catalogue"].includes(path))
    rule = { kind: "read", max: 0 };
  else if (get && path === "/api/v2/tasks")
    rule = { kind: "read", max: 0, query: { limit: "limit", cursor: "cursor" } };
  else if (
    request.method === "POST" &&
    new RegExp(`^/api/v3/tasks/${ID}/overview/query$`).test(path)
  ) {
    if (
      request.headers.has("x-folioview-delegation") ||
      request.headers.has("x-serverless-authorization")
    )
      fail("insufficient_scope");
    rule = { kind: "task-overview", max: 16384, responseStatus: 200 };
  } else if (request.method === "POST" && path === "/api/v2/tasks/packets/query") {
    if (
      request.headers.has("x-folioview-delegation") ||
      request.headers.has("x-serverless-authorization")
    )
      fail("insufficient_scope");
    rule = { kind: "task-packets", max: 4096, responseStatus: 200 };
  } else if (
    (get &&
      new RegExp(`^/api/v2/tasks/${ID}/operation-cancellations/[A-Za-z0-9_-]{22,128}$`).test(
        path,
      )) ||
    (request.method === "POST" &&
      new RegExp(`^/api/v2/tasks/${ID}/operation-cancellations$`).test(path))
  ) {
    if (
      request.headers.has("x-folioview-delegation") ||
      request.headers.has("x-serverless-authorization")
    )
      fail("insufficient_scope");
    rule = {
      kind: get ? "read" : "small",
      max: get ? 0 : 8192,
      operation: !get,
      responseStatus: 200,
      cancel: { slot: path.split("/")[4], ...(get ? { id: path.split("/").at(-1)! } : {}) },
    };
  } else if (
    get &&
    new RegExp(
      `^/api/v2/vaults/${ID}/(?:key-renewal-state|key-renewal-operations/[A-Za-z0-9_-]{22,128})$`,
    ).test(path)
  )
    rule = { kind: "read", max: 0, responseStatus: 200 };
  else if (
    request.method === "POST" &&
    new RegExp(`^/api/v2/vaults/${ID}/key-renewals$`).test(path)
  )
    rule = {
      kind: "key-renewal",
      max: 589824,
      operation: true,
      vaultId: path.split("/")[4],
      responseStatus: 201,
    };
  else if (get && new RegExp(`^/api/v2/tasks/${ID}/operations/[A-Za-z0-9_-]{22,128}$`).test(path)) {
    if (
      request.headers.has("x-folioview-delegation") ||
      request.headers.has("x-serverless-authorization")
    )
      fail("insufficient_scope");
    rule = { kind: "read", max: 0, responseStatus: 200 };
  } else if (
    get &&
    new RegExp(`^/api/v2/tasks/${ID}(?:/versions/(?:[1-9]|[1-4][0-9]|50))?$`).test(path)
  )
    rule = { kind: "read", max: 0 };
  else if (
    get &&
    new RegExp(`^/api/v2/agent-connections/${ID}/tasks/${ID}/preparation-intent$`).test(path)
  )
    rule = { kind: "read", max: 0 };
  else if (
    get &&
    new RegExp(`^/api/v2/vaults/${ID}/(?:archive|archive-operations/[A-Za-z0-9_-]{22,128})$`).test(
      path,
    )
  )
    rule = { kind: "read", max: 0 };
  else if (
    request.method === "POST" &&
    new RegExp(`^/api/v2/vaults/${ID}/archive-deletion-withdrawals$`).test(path)
  )
    rule = { kind: "deletion-withdrawal", max: 24576, operation: true, responseStatus: 201 };
  else if (
    request.method === "POST" &&
    new RegExp(`^/api/v2/vaults/${ID}/archive-deletions$`).test(path)
  )
    rule = { kind: "lifecycle-control", max: 8192, operation: true, responseStatus: 201 };
  else if (
    request.method === "POST" &&
    new RegExp(`^/api/v2/vaults/${ID}/archive-deletion-checks$`).test(path)
  )
    rule = { kind: "lifecycle-control", max: 8192, responseStatus: 200 };
  else if (
    request.method === "POST" &&
    new RegExp(`^/api/v2/vaults/${ID}/retired-archive-cleanup$`).test(path)
  )
    rule = { kind: "small", max: 1024, responseStatus: 200 };
  else if (request.method === "PUT" && new RegExp(`^/api/v2/vaults/${ID}/archive$`).test(path))
    rule = { kind: "archive", max: 65536, operation: true, vaultId: path.split("/")[4] };
  else if (
    request.method === "POST" &&
    new RegExp(`^/api/v2/vaults/${ID}/recovery-authorizations(?:/${ID}/revoke)?$`).test(path)
  )
    rule = { kind: "lifecycle-control", max: 8192, operation: true };
  else if (request.method === "POST" && path === "/api/v2/vaults")
    rule = { kind: "bootstrap", max: 589824, operation: true };
  else if (request.method === "PUT" && new RegExp(`^/api/v2/vaults/${ID}/registry$`).test(path))
    rule = { kind: "registry", max: 589824, operation: true };
  else if (
    request.method === "POST" &&
    new RegExp(`^/api/v2/vaults/${ID}/holdings-sources/${ID}$`).test(path)
  )
    rule = { kind: "control", max: 66560, operation: true, author: true };
  else if (request.method === "POST" && path === "/api/v2/vaults/current/authority-token")
    rule = { kind: "small", max: 1024 };
  else if (
    request.method === "POST" &&
    new RegExp(`^/api/v2/vaults/${ID}/portfolio-authority-tokens$`).test(path)
  )
    rule = { kind: "portfolio-user-authority", max: 1024 };
  else if (request.method === "POST" && path === "/api/v2/tasks")
    rule = { kind: "task-create", max: 589824, operation: true, author: true };
  else if (request.method === "PUT" && new RegExp(`^/api/v2/tasks/${ID}$`).test(path))
    rule = { kind: "task-update", max: 589824, operation: true, author: true };
  else if (request.method === "POST" && new RegExp(`^/api/v2/tasks/${ID}/transitions$`).test(path))
    rule = { kind: "task-transition", max: 589824, operation: true, author: true };
  else if (
    request.method === "PUT" &&
    new RegExp(`^/api/v2/agent-connections/${ID}/tasks/${ID}/preparation/objects/${ID}$`).test(path)
  )
    rule = { kind: "stage", max: 589824, operation: true, author: true };
  else if (
    request.method === "POST" &&
    new RegExp(`^/api/v2/agent-connections/${ID}/tasks/${ID}/preparation/commit$`).test(path)
  )
    rule = { kind: "commit", max: 8192, operation: true };
  if (!rule) return fail();
  if (url.searchParams.size === 0 && request.url.includes("?")) fail("unsupported_query");
  for (const [key, value] of url.searchParams) {
    const kind = rule.query && Object.hasOwn(rule.query, key) ? rule.query[key] : undefined;
    if (
      !kind ||
      url.searchParams.getAll(key).length !== 1 ||
      (kind === "limit"
        ? !decimal(value, 50)
        : kind === "persistent-cursor"
          ? !/^[A-Za-z0-9_-]{22,128}:[1-9][0-9]{0,2}$/.test(value)
          : kind === "version2"
            ? value !== "2"
            : !/^[A-Za-z0-9_-]{1,2048}$/.test(value))
    )
      fail("unsupported_query");
  }
  return { path: path + url.search, rule };
}

function binding(value: unknown) {
  return (
    fields(value, BINDING) &&
    integer(value.sourceEpoch, 1) &&
    fields(value.ref, ["kind", "sourceService", "resourceId", "incarnation"]) &&
    ["holdings", "watchlist", "channel_follows"].includes(value.ref.kind as string) &&
    value.ref.sourceService === (value.ref.kind === "holdings" ? "portfolio" : "user") &&
    identifier(value.ref.resourceId) &&
    identifier(value.ref.incarnation)
  );
}

function validBody(body: unknown, kind: Rule["kind"], vaultId?: string) {
  if (!record(body) || body.contractVersion !== CONTRACT) return false;
  switch (kind) {
    case "task-detail":
      return taskDetailRequest(body) || taskControlsRequest(body);
    case "task-overview":
      return taskOverviewRequest(body);
    case "task-packets":
      return (
        fields(body, ["contractVersion", "taskIds"]) &&
        Array.isArray(body.taskIds) &&
        body.taskIds.length >= 1 &&
        body.taskIds.length <= 4 &&
        body.taskIds.every(identifier) &&
        new Set(body.taskIds).size === body.taskIds.length
      );
    case "credential-approval":
      return credentialApprovalRequest(body);
    case "small":
      return fields(body, ["contractVersion"]);
    case "portfolio-user-authority":
      return (
        fields(body, ["contractVersion", "sourceId", "nonce", "minimumRegistryEpoch"]) &&
        identifier(body.sourceId) &&
        typeof body.nonce === "string" &&
        /^[A-Za-z0-9_-]{22,128}$/.test(body.nonce) &&
        integer(body.minimumRegistryEpoch, 2)
      );
    case "control":
      return fields(body, ["contractVersion", "command"]) && signedObject(body.command);
    case "lifecycle-control":
      return fields(body, ["contractVersion", "command"]) && vaultLifecycleCommand(body.command);
    case "deletion-withdrawal":
      return (
        fields(body, ["contractVersion", "command", "deletionCommand"]) &&
        vaultLifecycleCommand(body.command) &&
        vaultLifecycleCommand(body.deletionCommand)
      );
    case "archive":
      return (
        fields(body, ["contractVersion", "archive", "command"]) &&
        vaultLifecycleArchive(body.archive, vaultId) &&
        vaultLifecycleCommand(body.command)
      );
    case "key-renewal":
      return vaultKeyRenewalRequest(body, vaultId);
    case "persistent-publication":
      return persistentRequest(body);
    case "stage":
      return fields(body, ["contractVersion", "envelope"]) && carrier(body.envelope);
    case "registry":
      return (
        fields(body, ["contractVersion", "expectedVersion", "registryBundle"]) &&
        integer(body.expectedVersion, 1) &&
        registryBundle(body.registryBundle)
      );
    case "bootstrap":
      return (
        fields(body, [
          "contractVersion",
          "vaultId",
          "rootJwk",
          "rootKeyId",
          "registryBundle",
          "archive",
        ]) &&
        identifier(body.vaultId) &&
        fields(body.rootJwk, ["kty", "crv", "x", "y"]) &&
        body.rootJwk.kty === "EC" &&
        body.rootJwk.crv === "P-256" &&
        /^[A-Za-z0-9_-]{43}$/.test(body.rootKeyId as string) &&
        registryBundle(body.registryBundle) &&
        fields(body.archive, [
          "profile",
          "ownerSubject",
          "vaultId",
          "rootKeyId",
          "credentialId",
          "prfSalt",
          "iv",
          "ciphertext",
        ]) &&
        body.archive.profile === "folioview.passkey-vault.v1" &&
        Object.values(body.archive).every((value) => typeof value === "string")
      );
    case "commit":
      return (
        fields(body, ["contractVersion", "objects"]) &&
        Array.isArray(body.objects) &&
        body.objects.length >= 1 &&
        body.objects.length <= 11 &&
        body.objects.every(
          (item) =>
            fields(item, ["objectId", "envelopeFingerprint"]) &&
            identifier(item.objectId) &&
            digest(item.envelopeFingerprint),
        )
      );
    default: {
      const create = kind === "task-create",
        transition = kind === "task-transition";
      return (
        fields(body, [
          "contractVersion",
          "expectedVersion",
          "resourceBindings",
          "envelope",
          ...(create ? ["taskId"] : []),
          ...(transition ? ["transitionIntent"] : []),
        ]) &&
        integer(body.expectedVersion, create ? 0 : 1) &&
        (!create || identifier(body.taskId)) &&
        Array.isArray(body.resourceBindings) &&
        body.resourceBindings.length <= 10 &&
        body.resourceBindings.every(binding) &&
        carrier(body.envelope) &&
        (!transition || signedObject(body.transitionIntent))
      );
    }
  }
}

function registryBundle(value: unknown) {
  return (
    fields(value, ["contractVersion", "checkpoint", "entries"]) &&
    value.contractVersion === CONTRACT &&
    signedObject(value.checkpoint) &&
    Array.isArray(value.entries) &&
    value.entries.length <= 64 &&
    value.entries.every(
      (entry) =>
        fields(entry, ["certificate", "active"]) &&
        signedObject(entry.certificate) &&
        typeof entry.active === "boolean",
    )
  );
}

async function transport(
  request: Request,
  rule: Rule,
  signal: AbortSignal,
): Promise<{
  headers: Headers;
  raw: Awaited<ReturnType<typeof bytes>> | undefined;
  token: string;
  taskIds?: string[];
  displayRequest?: unknown;
}> {
  if (request.headers.get("x-folioview-contract") !== CONTRACT) fail("unsupported_contract");
  const auth = request.headers.get("authorization") ?? "";
  if (auth.length > 8192 || !auth.startsWith("Bearer ") || !JWT.test(auth.slice(7)))
    fail("invalid_token");
  const headers = new Headers({ Authorization: auth, "X-FolioView-Contract": CONTRACT });
  for (const [name, required, pattern] of [
    ["idempotency-key", rule.operation, /^[A-Za-z0-9_-]{22,128}$/],
    ["x-folioview-author-key", rule.author, /^[A-Za-z0-9_-]{43}$/],
  ] as const) {
    const value = request.headers.get(name);
    if (required) {
      if (!value || !pattern.test(value)) fail();
      headers.set(name, value!);
    } else if (value !== null) fail();
  }
  // Build a fresh allowlist: cookies, caller identity/delegation and Origin are not forwarded.
  if (request.headers.has("x-folioview-authority-delegation")) fail();
  if (request.headers.has("content-encoding")) fail("unsupported_media_type");
  const raw = await bytes(request.body, rule.max, signal);
  if (rule.kind === "read" || rule.bodyless)
    return { headers, raw: undefined, token: auth.slice(7) };
  if (request.headers.get("content-type")?.split(";", 1)[0].toLowerCase() !== "application/json")
    fail("unsupported_media_type");
  const payload = json(raw);
  if (
    rule.kind === "center"
      ? !taskCenterRequest(new URL(request.url).pathname.slice(PREFIX.length), payload)
      : rule.cancel
        ? !cancellationRequest("task", payload, rule.cancel.slot, headers.get("idempotency-key")!)
        : !validBody(payload, rule.kind, rule.vaultId)
  )
    fail();
  headers.set("Content-Type", "application/json");
  return {
    headers,
    raw,
    token: auth.slice(7),
    ...(["task-overview", "task-detail"].includes(rule.kind) ? { displayRequest: payload } : {}),
    ...(rule.kind === "task-packets"
      ? { taskIds: (payload as Record<string, unknown>).taskIds as string[] }
      : {}),
  };
}

export function createHubProxy(options: Options = {}) {
  const env = options.env ?? process.env,
    send = options.fetch ?? fetch,
    now = options.now ?? Date.now;
  const edgeOrigin = createEdgeOriginVerifier(env, now);
  const verifyOwner = createFirebaseVerifier(send, now);
  return async function hubProxy(request: Request): Promise<Response> {
    const started = proxyClock();
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const signal = AbortSignal.any([request.signal, controller.signal]);
    try {
      const config = hubConfiguration(env);
      if (!config) fail("authorization_unavailable");
      const { path, rule } = route(request, edgeOrigin);
      const budget =
        options.deadlineMs ??
        (rule.kind === "task-overview"
          ? TASK_OVERVIEW_PROXY_MS
          : isByokRunWrite(path, request.method)
            ? BYOK_RUN_PROXY_MS
            : isBatchActivationWrite(path, request.method)
              ? BATCH_ACTIVATION_PROXY_MS
              : isByokModelProbe(path, request.method)
                ? BYOK_PROBE_PROXY_MS
                : isManualPreflightRead(path, request.method)
                  ? 20_000
                  : 12_000);
      const setBudget = (ms: number) => {
        clearTimeout(timer);
        const remaining = ms - (proxyClock() - started);
        if (remaining <= 0) controller.abort();
        else timer = setTimeout(() => controller.abort(), Math.ceil(remaining));
      };
      setBudget(budget);
      const { headers, raw, token, taskIds, displayRequest } = await transport(
        request,
        rule,
        signal,
      );
      if (
        options.deadlineMs === undefined &&
        rule.kind === "task-detail" &&
        taskControlsRequest(displayRequest)
      )
        setBudget(20_000);
      const uid = await verifyOwner(token, config!.project, signal);
      const pathname = path.split("?", 1)[0];
      if (
        request.method === "GET" &&
        /^\/api\/v2\/persistent-results\/[^/]+\/[^/]+$/.test(pathname)
      ) {
        headers.set("X-FolioView-History-Encoding", TRANSPORT_HISTORY_FORMAT);
      }
      const response = await until(
        send(config!.origin + path, {
          method: request.method,
          headers,
          body: raw,
          signal,
          redirect: "manual",
          cache: "no-store",
          credentials: "omit",
        }),
        signal,
      );
      if (
        response.status < 400 &&
        rule.responseStatus !== undefined &&
        response.status !== rule.responseStatus
      ) {
        void response.body?.cancel().catch(() => {});
        fail("authorization_unavailable");
      }
      return timeProxyResponse(
        await forwardResponse(
          response,
          signal,
          (body) =>
            pathname === RESOURCE_DISPLAY_PATH
              ? (() => {
                  try {
                    const display = readResourceDisplay(body);
                    return (
                      display.mode === "separate" ||
                      display.scope.ownerSubject === createHash("sha256").update(uid).digest("hex")
                    );
                  } catch {
                    return false;
                  }
                })()
              : rule.kind === "task-overview" || rule.kind === "task-detail"
                ? taskDisplayResponse(pathname, body, displayRequest, uid)
                : /^\/api\/v3\/provider-connections\/[^/]+\/display$/.test(pathname)
                  ? displayResponse(pathname, body)
                  : /^\/api\/v3\/provider-connections\/[^/]+\/summary$/.test(pathname)
                    ? summaryResponse(pathname, body)
                    : taskCenterRoute(pathname, request.method)
                      ? taskCenterResponse(
                          pathname,
                          body,
                          headers.get("idempotency-key") ?? undefined,
                        ) &&
                        (!pathname.startsWith("/api/v3/provider-connections/") ||
                          !record(body) ||
                          !("credentialReceipt" in body) ||
                          body.credentialReceipt === null ||
                          credentialReceipt(
                            body.credentialReceipt,
                            headers.get("idempotency-key") ?? pathname.split("/operations/")[1],
                          ))
                      : rule.cancel
                        ? cancellationResponse(
                            "task",
                            body,
                            rule.cancel.slot,
                            rule.cancel.id ?? headers.get("idempotency-key") ?? undefined,
                          )
                        : persistentOwnerRoute(path.split("?", 1)[0], request.method)
                          ? persistentResponse(
                              path,
                              request.method,
                              body,
                              headers.get("idempotency-key") ?? undefined,
                            )
                          : hubResponse(
                              path,
                              request.method,
                              body,
                              headers.get("idempotency-key") ?? undefined,
                              taskIds,
                            ),
          isBatchActivationResponse(pathname, request.method) ? 1_572_864 : 1_048_576,
        ),
        started,
      );
    } catch (error) {
      const response = errorResponse(
        error instanceof Failure ? error.code : "authorization_unavailable",
      );
      if (request.method === "GET" && controller.signal.aborted && !request.signal.aborted)
        response.headers.set("X-FolioView-Read-Failure", "deadline");
      return timeProxyResponse(response, started);
    } finally {
      clearTimeout(timer);
    }
  };
}

export const hubProxy = createHubProxy();
