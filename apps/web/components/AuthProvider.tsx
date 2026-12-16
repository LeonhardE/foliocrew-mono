"use client";
import { holdingsViewRequest } from "@/lib/holdings-view";
import {
  holdingsHistoryRequest,
  holdingsNotesQueryRequest,
  holdingsNoteWriteRequest,
} from "@/lib/holdings-history";
import { USER_RECOVERY_PROXY, userRecoveryRoute } from "@/lib/user-recovery-route";
import { INVITATION_REQUIRED_MESSAGE, invitationRoute } from "@/lib/workspace-invitations";
import {
  PERMISSIONS_ME_PATH,
  hasManageUsersPermission,
  hasUnlimitedGeminiQuotaPermission,
  readUserPermissionsSnapshot,
  userManagementRoute,
} from "@/lib/user-management";
import { taskControlsRequest, taskDetailRequest } from "@/lib/task-detail-read";
import { taskOverviewRequest } from "@/lib/task-overview-request";
import {
  ACCOUNT_PREFERENCES_PATH,
  AccountPreferenceReads,
  type PreferenceReadMode,
  type PreferenceSection,
} from "@/lib/account-preference-reads";
import { CURRENCY_PREFERENCES_PATH, currencyUpdate } from "@/lib/currency-preferences";
import { FX_FOLLOWS_PATH, fxPreferences } from "@/lib/fx-follows";
import { LANGUAGE_PREFERENCES_PATH, languageUpdate } from "@/lib/language-preferences";

import { DisplayReadPool, untilSignal } from "@/lib/workspace-cache";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  GoogleAuthProvider,
  onIdTokenChanged,
  signInWithPopup,
  signOut as firebaseSignOut,
  type Auth,
  type User,
} from "firebase/auth";
import { getBrowserAuth } from "@/lib/firebase-client";
import { channelInputs, exact } from "@/lib/resource-library";
import { loadAgentLinkConfiguration, mcpV4AuthorizationOrigin } from "@/lib/agent-link";
import {
  verifiedNativeBridge,
  validateNativeCommand,
  type NativeOwnerBridge,
  type NativeOperation,
} from "@/lib/native-owner-bridge";
import { persistentOwnerRoute, taskCenterRoute } from "@/lib/persistent-owner-routes";

const API_BASE_URL = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:8000";
// An unset service origin keeps the current deployment usable during migration.
const USER_API_BASE_URL = process.env.NEXT_PUBLIC_USER_API_BASE_URL || API_BASE_URL;
const CONFIG_API_BASE_URL = process.env.NEXT_PUBLIC_CONFIG_API_BASE_URL || API_BASE_URL;
const INVITATION_MESSAGE = INVITATION_REQUIRED_MESSAGE;

export type PrivateService = "user" | "config" | "portfolio" | "agent-hub" | "market";
export const MANUAL_QUOTES_PATH = "/api/valuation/quotes/manual";
export const MANUAL_MARKET_PATH = "/api/stocks/refresh";
const MARKET_TOKEN_ORIGINS = [
  "https://market-api-630815932903.northamerica-northeast2.run.app",
  "https://market-api-cvvovj6jja-pd.a.run.app",
];
type PrivateMethod = "GET" | "PUT" | "DELETE" | "POST" | "PATCH";
type PrivateRequestOptions = {
  preferenceRead?: PreferenceReadMode;
  coalesceDisplay?: boolean;
  coalesceDisplayScope?: string;
  method?: PrivateMethod;
  signal?: AbortSignal;
  json?: unknown;
  headers?: Record<string, string>;
};
const CONTRACT = "folioview.agent-workspace.v2.0";
const PORTFOLIO_API_BASE_URL = process.env.NEXT_PUBLIC_PORTFOLIO_API_BASE_URL ?? "";
const AGENT_HUB_API_BASE_URL = process.env.NEXT_PUBLIC_AGENT_HUB_API_BASE_URL ?? "";

function encryptedOrigin(service: "portfolio" | "agent-hub"): string | null {
  const value = service === "portfolio" ? PORTFOLIO_API_BASE_URL : AGENT_HUB_API_BASE_URL;
  if (!value) return null;
  try {
    const url = new URL(value);
    if (
      url.origin !== value ||
      (url.protocol !== "https:" &&
        !(url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname)))
    )
      return null;
    return value;
  } catch {
    return null;
  }
}

function developmentEncryptedOrigin(service: "portfolio" | "agent-hub"): string | null {
  if (
    process.env.NODE_ENV !== "development" ||
    typeof window === "undefined" ||
    !["localhost", "127.0.0.1"].includes(window.location.hostname)
  )
    return null;
  const origin = encryptedOrigin(service);
  return origin && ["localhost", "127.0.0.1"].includes(new URL(origin).hostname) ? origin : null;
}

export type OwnerCapabilities = Readonly<{
  portfolio: boolean;
  agentHub: boolean;
  userVault?: true;
  invitationRequired?: true;
  invitationManagement?: true;
}>;
export type OwnerConfigStatus = "loading" | "ready" | "unavailable";
type OwnerConfig = { status: OwnerConfigStatus; flags: OwnerCapabilities };
const disabledCapabilities: OwnerCapabilities = { portfolio: false, agentHub: false };

async function readOwnerCapabilities(
  response: Response,
  signal: AbortSignal,
): Promise<OwnerCapabilities> {
  if (
    response.status !== 200 ||
    response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !==
      "application/json" ||
    !response.body
  )
    throw new Error("Invalid owner configuration");
  const reader = response.body.getReader();
  const cancelRead = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener("abort", cancelRead, { once: true });
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let text = "";
  try {
    while (true) {
      if (signal.aborted) throw new Error("Owner configuration cancelled");
      const { value, done } = await reader.read();
      if (signal.aborted) throw new Error("Owner configuration cancelled");
      if (done) break;
      size += value.byteLength;
      if (size > 4096) throw new Error("Invalid owner configuration");
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
  } finally {
    // Cancellation does not wait for a stalled or malicious response stream.
    signal.removeEventListener("abort", cancelRead);
    cancelRead();
    reader.releaseLock();
  }
  const value: unknown = JSON.parse(text);
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).sort().join("|") !== "flags|schemaVersion"
  )
    throw new Error("Invalid owner configuration");
  const config = value as Record<string, unknown>;
  const flags = config.flags;
  if (
    config.schemaVersion !== 1 ||
    !flags ||
    typeof flags !== "object" ||
    Array.isArray(flags) ||
    Object.keys(flags).some((key) => !["agentHub", "portfolio", "userVault"].includes(key)) ||
    (Object.hasOwn(flags, "userVault") && (flags as Record<string, unknown>).userVault !== true) ||
    typeof (flags as Record<string, unknown>).portfolio !== "boolean" ||
    typeof (flags as Record<string, unknown>).agentHub !== "boolean"
  )
    throw new Error("Invalid owner configuration");
  return {
    portfolio: (flags as Record<string, unknown>).portfolio as boolean,
    agentHub: (flags as Record<string, unknown>).agentHub as boolean,
    ...((flags as Record<string, unknown>).userVault === true ? { userVault: true as const } : {}),
    ...(response.headers.get("X-Foliocrew-Workspace-Invitation") === "required"
      ? { invitationRequired: true as const }
      : {}),
    ...(response.headers.get("X-Foliocrew-Invitation-Management") === "enabled"
      ? { invitationManagement: true as const }
      : {}),
  };
}

type EncryptedRule = {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  keys?: string[];
  optionalKeys?: string[];
  idempotent?: boolean;
  author?: boolean;
  authority?: boolean;
  maxBytes?: number;
  rootCommand?: boolean;
  rootCommandMaxBytes?: number;
  rootCommands?: string[];
  taskPackets?: boolean;
  taskOverview?: boolean;
  taskDetail?: boolean;
  holdingsView?: string;
  holdingsHistory?: boolean;
  holdingsNotesQuery?: boolean;
  holdingsNoteWrite?: boolean;
};
function hubOwnerRule(path: string, method: PrivateMethod): EncryptedRule | null {
  if (path.length > 8192 || /[\\#]/.test(path)) return null;
  const parts = path.split("?");
  if (parts.length > 2 || /%/.test(parts[0])) return null;
  const pathname = parts[0];
  const id = "[A-Za-z0-9][A-Za-z0-9_-]{0,127}";
  const matches = (pattern: string) => new RegExp(`^${pattern}$`).test(pathname);
  let queryKeys: string[] = [];
  let rule: EncryptedRule | null = null;
  const center = taskCenterRoute(pathname, method);
  const persistent = persistentOwnerRoute(pathname, method);
  if (center) {
    queryKeys = Object.keys("query" in center && center.query ? center.query : {});
    const isBodyless = "bodyless" in center && center.bodyless === true;
    const centerBodyShape = (() => {
      if (center.kind !== "center" || isBodyless) return {};
      if (/\/(commands|manual|direct-enroll)$/.test(pathname))
        return { keys: ["contractVersion", "command"] };
      if (pathname.endsWith("/byok"))
        return { keys: ["contractVersion", "apiKey"], optionalKeys: ["defaultModelId"] };
      if (pathname.endsWith("/byok/refresh-models")) return { keys: ["contractVersion"] };
      if (pathname.endsWith("/byok/default-model")) return { keys: ["contractVersion", "modelId"] };
      if (pathname.endsWith("/route-preference"))
        return { keys: ["contractVersion", "preferredRoute"] };
      if (pathname.endsWith("/server-sealed-keys"))
        return { keys: ["contractVersion", "envelope"], optionalKeys: ["serverWrappingKey"] };
      if (pathname.endsWith("/claude/routine-trigger"))
        return { keys: ["contractVersion"], optionalKeys: ["curlCommand", "url", "token"] };
      if (pathname.endsWith("/byok-run"))
        return {
          keys: ["contractVersion", "provider", "taskPlaintext"],
          optionalKeys: ["executionRoute", "modelId", "locale", "inputs"],
        };
      if (pathname.endsWith("/local-report-import"))
        return { keys: ["contractVersion", "envelope"] };
      if (pathname.endsWith("/trash/query")) return { keys: ["contractVersion", "cursor"] };
      if (/\/operations\/[^/]+\/cancel$/.test(pathname))
        return { keys: ["contractVersion", "fingerprint"] };
      if (/\/(maintenance|cancel)$/.test(pathname)) return { keys: ["contractVersion"] };
      if (pathname.endsWith("/activation-contexts/query"))
        return { keys: ["contractVersion", "profile", "providers"] };
      if (pathname.endsWith("/activate-batch"))
        return {
          keys: ["contractVersion", "profile", "setRules", "removeAssignments", "providers"],
        };
      if (pathname.endsWith("/readiness"))
        return {
          keys: [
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
          ],
        };
      return { keys: ["contractVersion", "request"] };
    })();
    rule = {
      method: method as EncryptedRule["method"],
      ...centerBodyShape,
      taskDetail: center.kind === "task-detail",
      idempotent: "operation" in center ? center.operation : undefined,
      maxBytes: center.max,
      rootCommand:
        center.kind === "center" &&
        /\/(commands|manual)$/.test(pathname) &&
        !pathname.startsWith("/api/v3/provider-connections/"),
      rootCommandMaxBytes: pathname.startsWith("/api/v3/private-display-names/")
        ? 12288
        : center.max,
    };
  } else if (persistent) {
    queryKeys = Object.keys(persistent.query ?? {});
    rule = {
      method: method as EncryptedRule["method"],
      ...(persistent.kind === "read"
        ? {}
        : {
            keys:
              persistent.kind === "small"
                ? ["contractVersion"]
                : [
                    "contractVersion",
                    persistent.kind === "persistent-publication" ? "envelope" : "command",
                  ],
          }),
      idempotent: persistent.operation,
      author: persistent.author,
      maxBytes: persistent.max,
      rootCommand: persistent.kind === "control" && !persistent.author,
      rootCommandMaxBytes: persistent.max,
    };
  } else if (
    method === "POST" &&
    new RegExp(`^/api/v3/tasks/${id}/overview/query$`).test(pathname) &&
    parts.length === 1
  ) {
    rule = {
      method: "POST",
      maxBytes: 16384,
      taskOverview: true,
    };
  } else if (method === "POST" && pathname === "/api/v2/tasks/packets/query") {
    rule = {
      method: "POST",
      keys: ["contractVersion", "taskIds"],
      maxBytes: 4096,
      taskPackets: true,
    };
  } else if (method === "GET") {
    if (
      ["/api/v2/vaults/current", "/api/v2/resources/catalogue"].includes(pathname) ||
      matches(`/api/v2/agent-connections/${id}/tasks/${id}/preparation-intent`) ||
      matches(`/api/v2/vaults/${id}/key-renewal-state`) ||
      matches(`/api/v2/vaults/${id}/key-renewal-operations/[A-Za-z0-9_-]{22,128}`) ||
      matches(`/api/v2/vaults/${id}/archive`) ||
      matches(`/api/v2/vaults/${id}/archive-operations/[A-Za-z0-9_-]{22,128}`) ||
      matches(`/api/v2/tasks/${id}/(?:operations|operation-cancellations)/[A-Za-z0-9_-]{22,128}`)
    )
      rule = { method };
    else if (pathname === "/api/v2/tasks") {
      queryKeys = ["limit", "cursor"];
      rule = { method };
    } else if (matches(`/api/v2/tasks/${id}`)) rule = { method };
    else if (matches(`/api/v2/tasks/${id}/versions/(?:[1-9]|[1-4][0-9]|50)`)) rule = { method };
  } else if (method === "POST" && pathname === "/api/v2/vaults") {
    rule = {
      method,
      keys: ["contractVersion", "vaultId", "rootJwk", "rootKeyId", "registryBundle", "archive"],
      idempotent: true,
    };
  } else if (method === "PUT" && matches(`/api/v2/vaults/${id}/registry`)) {
    rule = {
      method,
      keys: ["contractVersion", "expectedVersion", "registryBundle"],
      idempotent: true,
    };
  } else if (method === "PUT" && matches(`/api/v2/vaults/${id}/archive`)) {
    rule = {
      method,
      keys: ["contractVersion", "archive", "command"],
      idempotent: true,
      maxBytes: 65536,
      rootCommand: true,
    };
  } else if (method === "POST" && matches(`/api/v2/vaults/${id}/retired-archive-cleanup`)) {
    rule = { method, keys: ["contractVersion"], maxBytes: 1024 };
  } else if (method === "POST" && matches(`/api/v2/vaults/${id}/archive-deletion-withdrawals`)) {
    rule = {
      method,
      keys: ["contractVersion", "command", "deletionCommand"],
      idempotent: true,
      maxBytes: 24576,
      rootCommands: ["command", "deletionCommand"],
    };
  } else if (
    method === "POST" &&
    matches(`/api/v2/vaults/${id}/(?:archive-deletions|archive-deletion-checks)`)
  ) {
    rule = {
      method,
      keys: ["contractVersion", "command"],
      idempotent: pathname.endsWith("/archive-deletions"),
      maxBytes: 8192,
      rootCommand: true,
    };
  } else if (method === "POST" && matches(`/api/v2/vaults/${id}/key-renewals`)) {
    rule = {
      method,
      keys: ["contractVersion", "registryBundle", "archive", "command", "archiveCommand"],
      idempotent: true,
      maxBytes: 589824,
      rootCommands: ["command", "archiveCommand"],
    };
  } else if (
    method === "POST" &&
    matches(`/api/v2/vaults/${id}/recovery-authorizations(?:/${id}/revoke)?`)
  ) {
    rule = {
      method,
      keys: ["contractVersion", "command"],
      idempotent: true,
      maxBytes: 8192,
      rootCommand: true,
    };
  } else if (method === "POST" && matches(`/api/v2/vaults/${id}/holdings-sources/${id}`)) {
    rule = {
      method,
      keys: ["contractVersion", "command"],
      idempotent: true,
      author: true,
      maxBytes: 66560,
    };
  } else if (method === "POST" && pathname === "/api/v2/vaults/current/authority-token") {
    rule = { method, keys: ["contractVersion"], maxBytes: 1024 };
  } else if (method === "POST" && matches(`/api/v2/vaults/${id}/portfolio-authority-tokens`)) {
    rule = {
      method,
      keys: ["contractVersion", "sourceId", "nonce", "minimumRegistryEpoch"],
      maxBytes: 1024,
    };
  } else if (method === "POST" && matches(`/api/v2/tasks/${id}/operation-cancellations`)) {
    rule = {
      method,
      keys: ["contractVersion", "command"],
      idempotent: true,
      maxBytes: 8192,
      rootCommand: true,
    };
  } else if (method === "POST" && pathname === "/api/v2/tasks") {
    rule = {
      method,
      keys: ["contractVersion", "taskId", "expectedVersion", "resourceBindings", "envelope"],
      idempotent: true,
      author: true,
    };
  } else if (method === "PUT" && matches(`/api/v2/tasks/${id}`)) {
    rule = {
      method,
      keys: ["contractVersion", "expectedVersion", "resourceBindings", "envelope"],
      idempotent: true,
      author: true,
    };
  } else if (method === "POST" && matches(`/api/v2/tasks/${id}/transitions`)) {
    rule = {
      method,
      keys: [
        "contractVersion",
        "expectedVersion",
        "resourceBindings",
        "envelope",
        "transitionIntent",
      ],
      idempotent: true,
      author: true,
    };
  } else if (
    method === "PUT" &&
    matches(`/api/v2/agent-connections/${id}/tasks/${id}/preparation/objects/${id}`)
  ) {
    rule = { method, keys: ["contractVersion", "envelope"], idempotent: true, author: true };
  } else if (
    method === "POST" &&
    matches(`/api/v2/agent-connections/${id}/tasks/${id}/preparation/commit`)
  ) {
    rule = { method, keys: ["contractVersion", "objects"], idempotent: true, maxBytes: 8192 };
  }
  if (!rule) return null;
  if (parts.length === 2) {
    const raw = parts[1];
    if (
      !raw ||
      /%(?![0-9A-Fa-f]{2})/.test(raw) ||
      raw.split("&").some((pair) => !pair || !pair.includes("="))
    )
      return null;
    const seen = new Set<string>();
    for (const [name, value] of new URLSearchParams(raw)) {
      if (!queryKeys.includes(name) || seen.has(name)) return null;
      seen.add(name);
      if (name === "cursor") {
        if (
          !(
            persistent ? /^[A-Za-z0-9_-]{22,128}:[1-9][0-9]{0,2}$/ : /^[A-Za-z0-9_-]{1,2048}$/
          ).test(value)
        )
          return null;
      } else if (name === "version") {
        if (value !== "2") return null;
      } else {
        const number = Number(value);
        if (!/^[1-9][0-9]*$/.test(value) || !Number.isSafeInteger(number) || number > 50)
          return null;
      }
    }
  }
  return rule;
}

function encryptedRule(
  service: "portfolio" | "agent-hub",
  path: string,
  method: PrivateMethod,
): EncryptedRule | null {
  if (service === "agent-hub") return hubOwnerRule(path, method);
  const id = "[A-Za-z0-9][A-Za-z0-9_-]{0,127}";
  const operation = "[A-Za-z0-9_-]{22,128}";
  if (method === "POST" && new RegExp(`^/api/v3/holdings/sources/${id}/view/query$`).test(path))
    return {
      method: "POST",
      keys: ["contractVersion", "expected"],
      maxBytes: 16384,
      holdingsView: path.split("/")[5],
    };
  if (method === "POST" && new RegExp(`^/api/v3/holdings/sources/${id}/history/query$`).test(path))
    return {
      method: "POST",
      keys: ["contractVersion", "beforeRevision", "limit"],
      maxBytes: 1024,
      holdingsHistory: true,
    };
  if (method === "POST" && new RegExp(`^/api/v3/holdings/sources/${id}/notes/query$`).test(path))
    return {
      method: "POST",
      keys: ["contractVersion", "snapshotIds"],
      maxBytes: 4096,
      holdingsNotesQuery: true,
    };
  if (
    method === "PUT" &&
    new RegExp(`^/api/v3/holdings/sources/${id}/snapshots/${id}/note$`).test(path)
  )
    return {
      method: "PUT",
      keys: ["contractVersion", "profile", "noteCarrier"],
      maxBytes: 12288,
      holdingsNoteWrite: true,
    };
  if (
    method === "POST" &&
    new RegExp(`^/api/v2/holdings/sources/${id}/operation-cancellations$`).test(path)
  )
    return {
      method,
      keys: ["contractVersion", "command"],
      idempotent: true,
      maxBytes: 8192,
      rootCommand: true,
    };
  if (
    new RegExp(
      `^/api/v2/holdings/sources/${id}(?:/latest|/snapshots/${id}|/(?:operations|operation-cancellations|mutations)/${operation})?$`,
    ).test(path)
  )
    return { method: "GET" };
  if (new RegExp(`^/api/v2/holdings/sources/${id}/authority-sync$`).test(path))
    return { method: "POST", keys: ["contractVersion"], authority: true };
  if (
    method === "POST" &&
    new RegExp(
      `^/api/v2/holdings/sources/${id}/(?:mutations/${operation}/synchronize|operations/${operation}/synchronize-revision)$`,
    ).test(path)
  )
    return { method, keys: ["contractVersion"], maxBytes: 1024 };
  return null;
}

function encryptedRequestHeaders(
  rule: EncryptedRule,
  options: PrivateRequestOptions,
): Record<string, string> {
  const method = options.method ?? "GET";
  // Snapshot reads and writes share a path, but have independently closed bodies.
  if (method !== rule.method) throw new Error("Invalid private API request");
  if (rule.taskOverview) {
    if (!taskOverviewRequest(options.json)) throw new Error("Invalid private API request");
  } else if (rule.taskDetail) {
    if (!taskDetailRequest(options.json) && !taskControlsRequest(options.json))
      throw new Error("Invalid private API request");
  } else if (rule.keys) {
    const value = options.json;
    if (
      !value ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      (rule.optionalKeys
        ? !rule.keys.every((key) => Object.hasOwn(value, key)) ||
          Object.keys(value).some(
            (key) => !rule.keys!.includes(key) && !rule.optionalKeys!.includes(key),
          )
        : Object.keys(value).sort().join("|") !== [...rule.keys].sort().join("|")) ||
      (value as Record<string, unknown>).contractVersion !== CONTRACT
    )
      throw new Error("Invalid private API request");
  } else if (options.json !== undefined) throw new Error("Invalid private API request");
  if (rule.holdingsView && !holdingsViewRequest(options.json, rule.holdingsView))
    throw new Error("Invalid private API request");
  if (rule.holdingsHistory && !holdingsHistoryRequest(options.json))
    throw new Error("Invalid private API request");
  if (rule.holdingsNotesQuery && !holdingsNotesQueryRequest(options.json))
    throw new Error("Invalid private API request");
  if (rule.holdingsNoteWrite && !holdingsNoteWriteRequest(options.json))
    throw new Error("Invalid private API request");
  if (rule.taskPackets) {
    const ids = (options.json as Record<string, unknown>).taskIds;
    if (
      !Array.isArray(ids) ||
      ids.length < 1 ||
      ids.length > 4 ||
      !ids.every((id) => typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id)) ||
      new Set(ids).size !== ids.length
    )
      throw new Error("Invalid private API request");
  }
  for (const name of rule.rootCommands ?? (rule.rootCommand ? ["command"] : [])) {
    const command = (options.json as Record<string, unknown>)[name];
    if (
      !exact(command, ["protected", "payload", "signature"]) ||
      !Object.values(command).every(
        (value) => typeof value === "string" && /^[A-Za-z0-9_-]+$/.test(value),
      ) ||
      new TextEncoder().encode(JSON.stringify(command)).byteLength >
        (rule.rootCommandMaxBytes ?? 8192)
    )
      throw new Error("Invalid private API request");
  }
  const headers: Record<string, string> = { "X-FolioView-Contract": CONTRACT };
  const allowed: Record<string, string> = { "x-folioview-contract": "X-FolioView-Contract" };
  if (rule.idempotent) allowed["idempotency-key"] = "Idempotency-Key";
  if (rule.author) allowed["x-folioview-author-key"] = "X-FolioView-Author-Key";
  if (rule.authority)
    allowed["x-folioview-authority-delegation"] = "X-FolioView-Authority-Delegation";
  const seen = new Set<string>();
  for (const [name, value] of Object.entries(options.headers ?? {})) {
    const lower = name.toLowerCase();
    if (
      !Object.hasOwn(allowed, lower) ||
      seen.has(lower) ||
      typeof value !== "string" ||
      /[\r\n]/.test(value)
    )
      throw new Error("Invalid private API request");
    seen.add(lower);
    headers[allowed[lower]] = value;
  }
  if (
    headers["X-FolioView-Contract"] !== CONTRACT ||
    (rule.idempotent && !/^[A-Za-z0-9_-]{22,128}$/.test(headers["Idempotency-Key"] ?? "")) ||
    (rule.author && !/^[A-Za-z0-9_-]{43}$/.test(headers["X-FolioView-Author-Key"] ?? "")) ||
    (rule.authority &&
      !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(
        headers["X-FolioView-Authority-Delegation"] ?? "",
      )) ||
    (headers["X-FolioView-Authority-Delegation"]?.length ?? 0) > 16384
  )
    throw new Error("Invalid private API request");
  return headers;
}

export type AccountProfile = {
  uid: string;
  email: string | null;
  displayName: string | null;
  photoURL: string | null;
};

export type AuthStatus =
  | "loading"
  | "unavailable"
  | "anonymous"
  | "signing-in"
  | "verifying"
  | "authenticated"
  | "signing-out"
  | "error";

type AuthState = {
  status: AuthStatus;
  profile: AccountProfile | null;
  error: string | null;
  hasFirebaseUser: boolean;
};

type AuthContextValue = AuthState & {
  ownerConfigStatus: OwnerConfigStatus;
  privateWorkspaceAvailable: boolean;
  ownerCapabilities: OwnerCapabilities;
  portfolioConfigured: boolean;
  agentHubConfigured: boolean;
  sessionKey: string | null;
  permissions: readonly string[];
  permissionsLoaded: boolean;
  canManageUsers: boolean;
  hasUnlimitedGeminiQuota: boolean;
  refreshPermissions: () => Promise<void>;
  requestPrivate: (
    service: PrivateService,
    path: string,
    sessionKey: string,
    options?: PrivateRequestOptions,
  ) => Promise<Response>;
  requestNativeAccount: (
    bridge: NativeOwnerBridge,
    op: NativeOperation,
    json: unknown,
    sessionKey: string,
    signal?: AbortSignal,
  ) => Promise<unknown>;
  requestMcpV4Authorization: (
    action: "pending" | "complete",
    requestId: string,
    json: Record<string, unknown>,
    sessionKey: string,
    options?: { idempotencyKey?: string; signal?: AbortSignal },
  ) => Promise<unknown>;
  signIn: () => Promise<void>;
  signOut: () => Promise<void>;
  retry: () => Promise<void>;
};

type PermissionsState = {
  sessionKey: string | null;
  loaded: boolean;
  permissions: readonly string[];
};

const emptyPermissions: PermissionsState = {
  sessionKey: null,
  loaded: false,
  permissions: [],
};

const AuthContext = createContext<AuthContextValue | null>(null);
const anonymousState: AuthState = {
  status: "anonymous",
  profile: null,
  error: null,
  hasFirebaseUser: false,
};

function readProfile(value: unknown, expectedUid: string): AccountProfile {
  if (!value || typeof value !== "object") throw new Error("Invalid account response");
  const profile = value as Record<string, unknown>;
  if (
    profile.uid !== expectedUid ||
    ![profile.email, profile.displayName, profile.photoURL].every(
      (field) => field === null || typeof field === "string",
    )
  ) {
    throw new Error("Invalid account response");
  }
  return profile as AccountProfile;
}

function popupErrorMessage(error: unknown, invitationRequired: boolean): string | null {
  const failure = error && typeof error === "object" ? error : null;
  const code = failure && "code" in failure ? failure.code : null;
  if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") return null;
  if (
    invitationRequired &&
    code === "auth/internal-error" &&
    failure &&
    "message" in failure &&
    typeof failure.message === "string" &&
    /\bWORKSPACE_INVITATION_REQUIRED\b/.test(failure.message)
  ) {
    return INVITATION_MESSAGE;
  }
  if (code === "auth/popup-blocked") {
    return "Allow pop-ups for this site, then try signing in again.";
  }
  if (code === "auth/network-request-failed") {
    return "Could not connect to Google. Check your connection and try again.";
  }
  return "Google sign-in is temporarily unavailable. You can continue browsing.";
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [clientMounted, setClientMounted] = useState(false);
  const [state, setState] = useState<AuthState>({ ...anonymousState, status: "loading" });
  const [ownerConfig, setOwnerConfig] = useState<OwnerConfig>({
    status: "loading",
    flags: disabledCapabilities,
  });
  const ownerConfigRef = useRef(ownerConfig);
  ownerConfigRef.current = ownerConfig;
  const authRef = useRef<Auth | null>(null);
  const firebaseUserRef = useRef<User | null>(null);
  const signingOutRef = useRef(false);
  const generationRef = useRef(0);
  const requestRef = useRef<AbortController | null>(null);
  const displayReads = useRef(new DisplayReadPool());
  const preferenceReads = useRef(new AccountPreferenceReads());
  useEffect(
    () => () => {
      displayReads.current.clear();
      preferenceReads.current.clear();
    },
    [],
  );
  useEffect(() => {
    if (state.status !== "authenticated") preferenceReads.current.clear();
  }, [state.status]);
  const verifiedSessionRef = useRef<{ key: string; user: User } | null>(null);
  const [permissionsState, setPermissionsState] = useState<PermissionsState>(emptyPermissions);
  const permissionsRequestRef = useRef<AbortController | null>(null);
  const permissionsGenerationRef = useRef(0);

  const clearPermissions = useCallback(() => {
    ++permissionsGenerationRef.current;
    permissionsRequestRef.current?.abort();
    permissionsRequestRef.current = null;
    setPermissionsState(emptyPermissions);
  }, []);

  const loadPermissionsWithToken = useCallback(
    async (token: string, targetSessionKey: string, preserveLoaded: boolean) => {
      const permissionsGeneration = ++permissionsGenerationRef.current;
      permissionsRequestRef.current?.abort();
      const controller = new AbortController();
      permissionsRequestRef.current = controller;
      if (!preserveLoaded) {
        setPermissionsState({ sessionKey: targetSessionKey, loaded: false, permissions: [] });
      }
      try {
        const reply = await fetch(`${USER_API_BASE_URL}${PERMISSIONS_ME_PATH}`, {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
          credentials: "omit",
          redirect: "error",
          referrerPolicy: "no-referrer",
          signal: controller.signal,
        });
        if (
          controller.signal.aborted ||
          permissionsGeneration !== permissionsGenerationRef.current ||
          verifiedSessionRef.current?.key !== targetSessionKey
        ) {
          return;
        }
        const payload = reply.ok ? await reply.json().catch(() => null) : null;
        if (
          controller.signal.aborted ||
          permissionsGeneration !== permissionsGenerationRef.current ||
          verifiedSessionRef.current?.key !== targetSessionKey
        ) {
          return;
        }
        const snapshot = readUserPermissionsSnapshot(payload);
        setPermissionsState({
          sessionKey: targetSessionKey,
          loaded: true,
          permissions: snapshot ? snapshot.permissions : [],
        });
      } catch {
        if (
          controller.signal.aborted ||
          permissionsGeneration !== permissionsGenerationRef.current ||
          verifiedSessionRef.current?.key !== targetSessionKey
        ) {
          return;
        }
        setPermissionsState({ sessionKey: targetSessionKey, loaded: true, permissions: [] });
      }
    },
    [],
  );

  useEffect(() => {
    // SSR and the first hydration render must expose the same capabilities.
    // Browser-only development origins become visible after the client commits.
    setClientMounted(true);
  }, []);

  const verifyUser = useCallback(
    async (user: User | null, forceRefresh = false) => {
      // A refresh notification for the old user can arrive while sign-out is pending.
      if (user && signingOutRef.current) return;
      // Reverify token rotation without replacing the already verified SDK owner's
      // session. A different User instance or explicit retry starts a new session.
      const verified = verifiedSessionRef.current;
      const retained =
        !forceRefresh &&
        user &&
        verified?.user === user &&
        firebaseUserRef.current === user &&
        authRef.current?.currentUser === user
          ? verified
          : null;
      const generation = ++generationRef.current;
      if (!retained) verifiedSessionRef.current = null;
      requestRef.current?.abort();
      const controller = new AbortController();
      requestRef.current = controller;
      firebaseUserRef.current = user;

      if (!user) {
        clearPermissions();
        setState(anonymousState);
        return;
      }

      if (!retained)
        setState({ status: "verifying", profile: null, error: null, hasFirebaseUser: true });
      let message = "Could not verify your account. Please try again.";
      let timedOut = false;
      const timeout = window.setTimeout(() => {
        timedOut = true;
        controller.abort();
        if (generation === generationRef.current) {
          verifiedSessionRef.current = null;
          clearPermissions();
          setState({
            status: "error",
            profile: null,
            error: "Account verification took too long. Please try again.",
            hasFirebaseUser: true,
          });
        }
      }, 15_000);
      try {
        const token = await user.getIdToken(forceRefresh);
        if (generation !== generationRef.current || controller.signal.aborted) return;
        const response = await fetch(`${USER_API_BASE_URL}/api/v1/me`, {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
          credentials: "omit",
          signal: controller.signal,
        });
        if (response.status === 401) {
          message = "Your session could not be verified. Sign out and sign in again.";
        } else if (response.status === 403 && ownerConfigRef.current.flags.invitationRequired) {
          message = INVITATION_MESSAGE;
        } else if (response.status === 503) {
          message = "Sign-in is temporarily unavailable. Please try again.";
        }
        if (!response.ok) throw new Error("Account verification failed");
        const profile = readProfile(await response.json(), user.uid);
        if (generation !== generationRef.current || controller.signal.aborted) return;
        const session = retained ?? { key: `${user.uid}:${generation}`, user };
        verifiedSessionRef.current = session;
        setState({ status: "authenticated", profile, error: null, hasFirebaseUser: true });
        void loadPermissionsWithToken(token, session.key, Boolean(retained));
      } catch {
        if (generation !== generationRef.current || (controller.signal.aborted && !timedOut))
          return;
        verifiedSessionRef.current = null;
        clearPermissions();
        setState({ status: "error", profile: null, error: message, hasFirebaseUser: true });
      } finally {
        window.clearTimeout(timeout);
      }
    },
    [clearPermissions, loadPermissionsWithToken],
  );

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const publish = (config: OwnerConfig) => {
      if (!active) return;
      ownerConfigRef.current = config;
      setOwnerConfig(config);
    };
    const timeout = window.setTimeout(() => {
      controller.abort();
      publish({ status: "unavailable", flags: disabledCapabilities });
    }, 5_000);
    void (async () => {
      try {
        const response = await fetch("/api/private/owner-config", {
          method: "GET",
          cache: "no-store",
          credentials: "omit",
          redirect: "error",
          referrerPolicy: "no-referrer",
          signal: controller.signal,
        });
        const flags = await readOwnerCapabilities(response, controller.signal);
        if (!controller.signal.aborted) publish({ status: "ready", flags });
      } catch {
        if (!controller.signal.aborted)
          publish({ status: "unavailable", flags: disabledCapabilities });
      } finally {
        window.clearTimeout(timeout);
      }
    })();
    return () => {
      active = false;
      controller.abort();
      window.clearTimeout(timeout);
    };
  }, []);

  useEffect(() => {
    let unsubscribe: (() => void) | undefined;
    try {
      const auth = getBrowserAuth();
      authRef.current = auth;
      if (!auth) {
        setState({ ...anonymousState, status: "unavailable" });
      } else {
        unsubscribe = onIdTokenChanged(
          auth,
          (user) => void verifyUser(user),
          () => {
            if (signingOutRef.current) return;
            ++generationRef.current;
            verifiedSessionRef.current = null;
            clearPermissions();
            requestRef.current?.abort();
            firebaseUserRef.current = auth.currentUser;
            setState({
              status: "error",
              profile: null,
              error: "Could not restore your session. Please try again.",
              hasFirebaseUser: Boolean(auth.currentUser),
            });
          },
        );
      }
    } catch {
      setState({ ...anonymousState, status: "unavailable" });
    }
    return () => {
      ++generationRef.current;
      verifiedSessionRef.current = null;
      clearPermissions();
      requestRef.current?.abort();
      unsubscribe?.();
      authRef.current = null;
    };
  }, [clearPermissions, verifyUser]);

  const signIn = useCallback(async () => {
    const auth = authRef.current;
    if (!auth || signingOutRef.current) return;
    const generation = ++generationRef.current;
    verifiedSessionRef.current = null;
    clearPermissions();
    requestRef.current?.abort();
    setState({ ...anonymousState, status: "signing-in" });
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: "select_account" });
    try {
      // The token observer performs verification, including after token refreshes.
      await signInWithPopup(auth, provider);
    } catch (error) {
      if (generation !== generationRef.current) return;
      const message = popupErrorMessage(
        error,
        ownerConfigRef.current.flags.invitationRequired === true,
      );
      setState({
        ...anonymousState,
        status: message ? "error" : "anonymous",
        error: message,
      });
    }
  }, [clearPermissions]);

  const signOut = useCallback(async () => {
    const auth = authRef.current;
    if (!auth || signingOutRef.current) return;
    signingOutRef.current = true;
    const generation = ++generationRef.current;
    verifiedSessionRef.current = null;
    clearPermissions();
    requestRef.current?.abort();
    // Clear verified identity immediately, before the asynchronous SDK operation.
    setState({ status: "signing-out", profile: null, error: null, hasFirebaseUser: true });
    try {
      await firebaseSignOut(auth);
      if (generation === generationRef.current) {
        firebaseUserRef.current = null;
        setState(anonymousState);
      }
    } catch {
      if (generation !== generationRef.current) return;
      firebaseUserRef.current = auth.currentUser;
      setState({
        status: "error",
        profile: null,
        error: "Could not finish signing out. Please try again.",
        hasFirebaseUser: Boolean(auth.currentUser),
      });
    } finally {
      signingOutRef.current = false;
    }
  }, [clearPermissions]);

  const retry = useCallback(async () => {
    if (firebaseUserRef.current) await verifyUser(firebaseUserRef.current, true);
    else await signIn();
  }, [signIn, verifyUser]);

  const refreshPermissions = useCallback(async () => {
    const session = verifiedSessionRef.current;
    if (!session || signingOutRef.current) return;
    try {
      const token = await session.user.getIdToken();
      if (verifiedSessionRef.current !== session || signingOutRef.current) return;
      await loadPermissionsWithToken(token, session.key, true);
    } catch {
      // Keep the last known permissions state if token lookup fails.
    }
  }, [loadPermissionsWithToken]);

  const requestPrivate = useCallback(async function requestPrivate(
    service: PrivateService,
    path: string,
    sessionKey: string,
    options: PrivateRequestOptions = {},
  ): Promise<Response> {
    // Only a fixed route on its owning service may receive a Firebase token.
    const method = options.method ?? "GET";
    const preferenceSection: PreferenceSection | null =
      service !== "config"
        ? null
        : path === "/api/v1/preferences"
          ? "ui"
          : path === LANGUAGE_PREFERENCES_PATH
            ? "language"
            : path === CURRENCY_PREFERENCES_PATH
              ? "currency"
              : null;
    const unifiedPreferences = service === "config" && path === ACCOUNT_PREFERENCES_PATH;
    if (
      (unifiedPreferences && method !== "GET") ||
      (options.preferenceRead !== undefined &&
        (!preferenceSection ||
          method !== "GET" ||
          !["cached", "fresh"].includes(options.preferenceRead)))
    )
      throw Error("Invalid private API request");
    if (
      options.coalesceDisplayScope !== undefined &&
      (!options.coalesceDisplay ||
        method !== "GET" ||
        service !== "agent-hub" ||
        path !== "/api/v3/resources/display" ||
        typeof options.coalesceDisplayScope !== "string" ||
        !options.coalesceDisplayScope ||
        new TextEncoder().encode(options.coalesceDisplayScope).byteLength > 8192)
    )
      throw new Error("Invalid private API request");
    let origin: string;
    let contractHeaders: Record<string, string> = {};
    let maxBodyBytes = 589824;
    let validatedJson = options.json;
    const recoveryRead = service === "user" ? userRecoveryRoute(path) : null;
    if (service === "market") {
      if (path !== MANUAL_QUOTES_PATH && path !== MANUAL_MARKET_PATH)
        throw new Error("Invalid private API path");
      if (method !== "POST" || Object.keys(options.headers ?? {}).length)
        throw new Error("Invalid private API request");
      if (path === MANUAL_MARKET_PATH) {
        const value = options.json;
        if (
          !(exact(value, ["kind"]) && value.kind === "overview") &&
          !(
            exact(value, ["kind", "symbol", "range"]) &&
            value.kind === "candles" &&
            typeof value.symbol === "string" &&
            /^[A-Z][A-Z0-9]{0,9}(?:[.-][A-Z0-9]{1,3})?$/.test(value.symbol) &&
            ["1d", "1w", "1m", "3m", "1y"].includes(value.range)
          )
        )
          throw new Error("Invalid private API request");
      } else if (
        !exact(options.json, ["instruments"]) ||
        !Array.isArray(options.json.instruments) ||
        options.json.instruments.length < 1 ||
        options.json.instruments.length > 12 ||
        options.json.instruments.some(
          (item) =>
            !exact(item, ["symbol", "market", "currency"]) ||
            typeof item.symbol !== "string" ||
            !/^[A-Z0-9][A-Z0-9.^-]{0,31}$/.test(item.symbol) ||
            typeof item.market !== "string" ||
            !/^[A-Z0-9]{4}$/.test(item.market) ||
            typeof item.currency !== "string" ||
            !/^[A-Z]{3}$/.test(item.currency),
        )
      )
        throw new Error("Invalid private API request");
      const localMarket =
        process.env.NODE_ENV !== "production" &&
        /^http:\/\/(?:localhost|127\.0\.0\.1)(?::[0-9]+)?$/.test(API_BASE_URL);
      if (!MARKET_TOKEN_ORIGINS.includes(API_BASE_URL) && !localMarket)
        throw new Error("Market quote refresh is not configured");
      origin = API_BASE_URL;
      maxBodyBytes = 2048;
    } else if (service === "user" && invitationRoute(path, method) !== null) {
      origin = "";
      maxBodyBytes = 512;
    } else if (service === "user" && userManagementRoute(path, method) !== null) {
      if (
        Object.keys(options.headers ?? {}).length ||
        (method !== "PUT" && options.json !== undefined)
      ) {
        throw new Error("Invalid private API request");
      }
      origin = "";
      maxBodyBytes = 512;
    } else if (recoveryRead) {
      if (
        !exact(options.json, recoveryRead.keys) ||
        options.json.profile !== recoveryRead.profile ||
        (recoveryRead.vault !== null && options.json.vaultId !== recoveryRead.vault) ||
        (recoveryRead.source !== null && options.json.sourceId !== recoveryRead.source)
      )
        throw new Error("Invalid private API request");
      origin = USER_RECOVERY_PROXY;
      contractHeaders = encryptedRequestHeaders(
        { method: "POST", keys: recoveryRead.keys },
        options,
      );
      maxBodyBytes = recoveryRead.maxRequestBytes;
    } else if (service === "portfolio" || service === "agent-hub") {
      let rule = encryptedRule(service, path, method);
      if (
        service === "portfolio" &&
        method === "POST" &&
        /^\/api\/v2\/holdings\/sources\/[A-Za-z0-9][A-Za-z0-9_-]{0,127}\/mutations\/(fence|disconnect|delete)$/.test(
          path,
        )
      )
        rule = {
          method: "POST",
          keys: ["contractVersion", "expectedVersion", "expectedSourceEpoch", "command"],
          idempotent: true,
          author: true,
        };
      if (
        service === "portfolio" &&
        method === "PUT" &&
        /^\/api\/v2\/holdings\/sources\/[A-Za-z0-9][A-Za-z0-9_-]{0,127}\/snapshots\/[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(
          path,
        )
      ) {
        rule = {
          method: "PUT",
          keys: ["contractVersion", "expectedRevision", "carrier"],
          idempotent: true,
          author: true,
        };
      }
      if (!rule) throw new Error("Invalid private API path");
      if (
        service === "portfolio" &&
        rule.authority &&
        exact(options.json, ["contractVersion", "vaultId", "nonce", "minimumRegistryEpoch"])
      )
        rule = { ...rule, keys: ["contractVersion", "vaultId", "nonce", "minimumRegistryEpoch"] };
      const capability = service === "portfolio" ? "portfolio" : "agentHub";
      const configured =
        ownerConfigRef.current.status === "ready" && ownerConfigRef.current.flags[capability]
          ? service === "portfolio"
            ? "/api/private/portfolio"
            : "/api/private/agent-hub"
          : developmentEncryptedOrigin(service);
      if (!configured) throw new Error("Encrypted workspace is not configured.");
      origin = configured;
      contractHeaders = encryptedRequestHeaders(rule, options);
      maxBodyBytes = rule.maxBytes ?? 589824;
    } else {
      const currencyPath = service === "config" && path === CURRENCY_PREFERENCES_PATH;
      const languagePath = service === "config" && path === LANGUAGE_PREFERENCES_PATH;
      const preferencesPath = Boolean(preferenceSection) || unifiedPreferences;
      const followsPath = service === "user" && path === "/api/v1/channel-follows";
      const fxPath = service === "user" && path === FX_FOLLOWS_PATH;
      const permissionsMePath = service === "user" && path === PERMISSIONS_ME_PATH;
      const jsonPath = preferencesPath || followsPath || fxPath;
      const watchlistPath =
        /^\/api\/v1\/watchlist(?:\/[A-Z][A-Z0-9]{0,9}(?:[.-][A-Z0-9]{1,3})?)?(?:\?includeRevision=true)?$/.test(
          path,
        );
      if (
        (service !== "user" && service !== "config") ||
        (service === "user" && !watchlistPath && !followsPath && !fxPath && !permissionsMePath) ||
        (service === "config" && !preferencesPath)
      )
        throw new Error("Invalid private API path");
      if (
        (permissionsMePath && method !== "GET") ||
        !["GET", "PUT", "DELETE"].includes(method) ||
        Object.keys(options.headers ?? {}).length ||
        (options.json !== undefined && (!jsonPath || method !== "PUT")) ||
        (jsonPath && (method === "DELETE" || (method === "PUT" && options.json === undefined)))
      )
        throw new Error("Invalid private API request");
      if (followsPath && method === "PUT") {
        if (
          !exact(options.json, ["expectedRevision", "items"]) ||
          !Number.isSafeInteger(options.json.expectedRevision) ||
          options.json.expectedRevision < 0
        )
          throw new Error("Invalid private API request");
        validatedJson = {
          expectedRevision: options.json.expectedRevision,
          items: channelInputs(options.json.items),
        };
        maxBodyBytes = 131072;
      }
      if (currencyPath && method === "PUT") {
        validatedJson = currencyUpdate(options.json);
        maxBodyBytes = 1024;
      }
      if (languagePath && method === "PUT") {
        validatedJson = languageUpdate(options.json);
        maxBodyBytes = 1024;
      }
      if (fxPath && method === "PUT") {
        if (
          !exact(options.json, ["expectedVersion", "preferences"]) ||
          !Number.isSafeInteger(options.json.expectedVersion) ||
          options.json.expectedVersion < 0
        )
          throw new Error("Invalid private API request");
        validatedJson = {
          expectedVersion: options.json.expectedVersion,
          preferences: fxPreferences(options.json.preferences),
        };
        maxBodyBytes = 4096;
      }
      origin = service === "user" ? USER_API_BASE_URL : CONFIG_API_BASE_URL;
    }
    const body = validatedJson === undefined ? undefined : JSON.stringify(validatedJson);
    if (body !== undefined && new TextEncoder().encode(body).byteLength > maxBodyBytes)
      throw new Error("Invalid private API request");
    const session = verifiedSessionRef.current;
    const ownsSession = () =>
      session !== null &&
      session.key === sessionKey &&
      verifiedSessionRef.current === session &&
      firebaseUserRef.current === session.user &&
      authRef.current?.currentUser?.uid === session.user.uid &&
      !signingOutRef.current &&
      !options.signal?.aborted;
    const sessionChanged = () => {
      const error = new Error("Your account session changed. Please try again.");
      error.name = "SessionChangedError";
      return error;
    };
    if (!ownsSession() || !session) throw sessionChanged();
    if (preferenceSection && options.preferenceRead) {
      const response = await preferenceReads.current.read(
        sessionKey,
        preferenceSection,
        options.preferenceRead,
        (signal) => requestPrivate("config", ACCOUNT_PREFERENCES_PATH, sessionKey, { signal }),
        options.signal,
      );
      if (!ownsSession()) {
        void response.body?.cancel().catch(() => {});
        throw sessionChanged();
      }
      return response;
    }
    if (preferenceSection && method === "PUT") preferenceReads.current.invalidate();
    const invalidateSession = () => {
      ++generationRef.current;
      verifiedSessionRef.current = null;
      clearPermissions();
      preferenceReads.current.clear();
      requestRef.current?.abort();
      setState({
        status: "error",
        profile: null,
        error: "Your session could not be verified. Sign out and sign in again.",
        hasFirebaseUser: true,
      });
    };
    // Ask the SDK for a current token for each request; never persist a second copy.
    let token: string;
    try {
      token = await untilSignal(session.user.getIdToken(), options.signal, sessionChanged);
    } catch {
      if (ownsSession()) invalidateSession();
      throw sessionChanged();
    }
    if (!ownsSession()) throw sessionChanged();
    const send = (signal: AbortSignal | undefined) => {
      if (!ownsSession() || signal?.aborted) throw sessionChanged();
      return fetch(`${origin}${path}`, {
        method,
        headers: {
          ...contractHeaders,
          Authorization: `Bearer ${token}`,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body }),
        cache: "no-store",
        credentials: "omit",
        redirect: "error",
        referrerPolicy: "no-referrer",
        signal,
      });
    };
    // Leave room for mutations; duplicate only opted-in display GETs. Fresh
    // authority reads and read-only POST queries get unique queue entries.
    const readOnly =
      recoveryRead !== null ||
      method === "GET" ||
      (method === "POST" &&
        service === "portfolio" &&
        /^\/api\/v3\/holdings\/sources\/[^/]+\/view\/query$/.test(path)) ||
      (method === "POST" &&
        service === "agent-hub" &&
        /^\/api\/v3\/tasks\/[^/]+\/overview\/query$/.test(path)) ||
      (method === "POST" && service === "agent-hub" && path === "/api/v2/tasks/packets/query") ||
      (method === "POST" &&
        /^\/api\/v3\/task-center\/[^/]+\/(?:trash\/query|tasks\/[^/]+\/(?:results|progress|detail)\/query)$/.test(
          path,
        ));
    const response =
      options.coalesceDisplay && method === "GET"
        ? await displayReads.current.run(
            JSON.stringify(
              options.coalesceDisplayScope === undefined
                ? [sessionKey, service, path, contractHeaders]
                : [sessionKey, service, path, contractHeaders, options.coalesceDisplayScope],
            ),
            send,
            options.signal,
          )
        : readOnly
          ? await displayReads.current.queue(send, options.signal)
          : await untilSignal(
              send(options.signal).then((reply) => {
                if (!ownsSession()) {
                  void reply.body?.cancel().catch(() => {});
                  throw sessionChanged();
                }
                return reply;
              }),
              options.signal,
              sessionChanged,
            );
    if (!ownsSession()) {
      void response.body?.cancel().catch(() => {});
      throw sessionChanged();
    }
    if (response.status === 401 && service !== "market") {
      invalidateSession();
      throw sessionChanged();
    }
    return response;
  }, []);

  const requestNativeAccount = useCallback(
    async (
      bridge: NativeOwnerBridge,
      op: NativeOperation,
      json: unknown,
      sessionKey: string,
      signal?: AbortSignal,
    ) => {
      // A fresh credential can reach only the source/origin/nonce-bound Hub owner port.
      // Agent/helper ports and arbitrary callback functions are never accepted here.
      const verified = verifiedNativeBridge;
      validateNativeCommand(op, json);
      if (
        !verified(bridge) ||
        ownerConfigRef.current.status !== "ready" ||
        !ownerConfigRef.current.flags.agentHub
      )
        throw new Error("Agent consent is not configured.");
      const session = verifiedSessionRef.current;
      const ownsSession = () =>
        session !== null &&
        session.key === sessionKey &&
        verifiedSessionRef.current === session &&
        firebaseUserRef.current === session.user &&
        authRef.current?.currentUser?.uid === session.user.uid &&
        !signingOutRef.current &&
        !signal?.aborted &&
        verified(bridge) &&
        ownerConfigRef.current.status === "ready" &&
        ownerConfigRef.current.flags.agentHub;
      const changed = () => {
        const error = new Error("Your account session changed. Please try again.");
        error.name = "SessionChangedError";
        return error;
      };
      if (!session || !ownsSession()) throw changed();
      const configuration = await loadAgentLinkConfiguration(signal);
      if (!ownsSession()) throw changed();
      if (
        !configuration.enabled ||
        (configuration.hubOrigin !== bridge.hubOrigin &&
          !(configuration.schemaVersion === 2 && configuration.brandOrigin === bridge.hubOrigin))
      )
        throw new Error("Agent consent is not configured.");
      let token: string;
      try {
        token = await session.user.getIdToken();
      } catch {
        if (ownsSession()) {
          ++generationRef.current;
          verifiedSessionRef.current = null;
          requestRef.current?.abort();
          setState({
            status: "error",
            profile: null,
            error: "Your session could not be verified. Sign out and sign in again.",
            hasFirebaseUser: true,
          });
        }
        throw changed();
      }
      if (!ownsSession()) throw changed();
      const value = await bridge.request(op, json, token, signal);
      if (!ownsSession()) throw changed();
      return value;
    },
    [],
  );

  const requestMcpV4Authorization = useCallback(
    async (
      action: "pending" | "complete",
      requestId: string,
      json: Record<string, unknown>,
      sessionKey: string,
      options: { idempotencyKey?: string; signal?: AbortSignal } = {},
    ) => {
      if (!/^[A-Za-z0-9_-]{8,128}$/.test(requestId)) {
        throw new Error("Invalid MCP v4 authorization request.");
      }
      if (
        action === "complete" &&
        (!options.idempotencyKey || !/^[A-Za-z0-9_-]{22,128}$/.test(options.idempotencyKey))
      ) {
        throw new Error("Invalid MCP v4 completion key.");
      }
      if (ownerConfigRef.current.status !== "ready" || !ownerConfigRef.current.flags.agentHub) {
        throw new Error("Agent consent is not configured.");
      }
      const session = verifiedSessionRef.current;
      const ownsSession = () =>
        session !== null &&
        session.key === sessionKey &&
        verifiedSessionRef.current === session &&
        firebaseUserRef.current === session.user &&
        authRef.current?.currentUser?.uid === session.user.uid &&
        !signingOutRef.current &&
        !options.signal?.aborted &&
        ownerConfigRef.current.status === "ready" &&
        ownerConfigRef.current.flags.agentHub;
      const changed = () => {
        const error = new Error("Your account session changed. Please try again.");
        error.name = "SessionChangedError";
        return error;
      };
      if (!session || !ownsSession()) throw changed();
      let hubBase: string | null = null;
      try {
        const configuration = await loadAgentLinkConfiguration(options.signal);
        hubBase = mcpV4AuthorizationOrigin(configuration);
      } catch {
        hubBase = developmentEncryptedOrigin("agent-hub");
      }
      if (!hubBase) hubBase = developmentEncryptedOrigin("agent-hub");
      if (!hubBase) throw new Error("Agent consent is not configured.");
      let parsedOrigin: string;
      try {
        const url = new URL(hubBase);
        if (
          url.origin !== hubBase ||
          (url.protocol !== "https:" &&
            !(url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname)))
        ) {
          throw new Error("invalid_origin");
        }
        parsedOrigin = url.origin;
      } catch {
        throw new Error("Agent consent is not configured.");
      }
      if (!ownsSession()) throw changed();
      let token: string;
      try {
        token = await session.user.getIdToken();
      } catch {
        if (ownsSession()) {
          ++generationRef.current;
          verifiedSessionRef.current = null;
          requestRef.current?.abort();
          setState({
            status: "error",
            profile: null,
            error: "Your session could not be verified. Sign out and sign in again.",
            hasFirebaseUser: true,
          });
        }
        throw changed();
      }
      if (!ownsSession()) throw changed();
      const response = await fetch(
        `${parsedOrigin}/api/v4/mcp-authorizations/${requestId}/${action}`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "X-FolioView-Contract": CONTRACT,
            "Content-Type": "application/json",
            ...(action === "complete" && options.idempotencyKey
              ? { "Idempotency-Key": options.idempotencyKey }
              : {}),
          },
          body: JSON.stringify({ contractVersion: CONTRACT, ...json }),
          cache: "no-store",
          credentials: "include",
          redirect: "error",
          signal: options.signal,
        },
      );
      if (!ownsSession()) throw changed();
      if (response.status === 401) {
        ++generationRef.current;
        verifiedSessionRef.current = null;
        requestRef.current?.abort();
        setState({
          status: "error",
          profile: null,
          error: "Your session could not be verified. Sign out and sign in again.",
          hasFirebaseUser: true,
        });
        throw changed();
      }
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        const code =
          payload &&
          typeof payload === "object" &&
          "code" in payload &&
          typeof payload.code === "string"
            ? payload.code
            : `http_${response.status}`;
        throw new Error(code);
      }
      return payload;
    },
    [],
  );

  const value = useMemo(() => {
    const activeSessionKey =
      state.status === "authenticated" ? (verifiedSessionRef.current?.key ?? null) : null;
    const activePermissions =
      activeSessionKey !== null && permissionsState.sessionKey === activeSessionKey
        ? permissionsState.permissions
        : [];
    const activePermissionsLoaded =
      activeSessionKey !== null &&
      permissionsState.sessionKey === activeSessionKey &&
      permissionsState.loaded;
    return {
      ...state,
      ownerConfigStatus: ownerConfig.status,
      privateWorkspaceAvailable:
        state.status === "authenticated" ||
        (ownerConfig.status === "ready" && ownerConfig.flags.invitationRequired !== true),
      ownerCapabilities: ownerConfig.flags,
      portfolioConfigured:
        (ownerConfig.status === "ready" && ownerConfig.flags.portfolio) ||
        (clientMounted && developmentEncryptedOrigin("portfolio") !== null),
      agentHubConfigured:
        (ownerConfig.status === "ready" && ownerConfig.flags.agentHub) ||
        (clientMounted && developmentEncryptedOrigin("agent-hub") !== null),
      sessionKey: activeSessionKey,
      permissions: activePermissions,
      permissionsLoaded: activePermissionsLoaded,
      canManageUsers: hasManageUsersPermission(activePermissions),
      hasUnlimitedGeminiQuota: hasUnlimitedGeminiQuotaPermission(activePermissions),
      refreshPermissions,
      requestPrivate,
      requestNativeAccount,
      requestMcpV4Authorization,
      signIn,
      signOut,
      retry,
    };
  }, [
    clientMounted,
    state,
    ownerConfig,
    permissionsState,
    refreshPermissions,
    requestPrivate,
    requestNativeAccount,
    requestMcpV4Authorization,
    signIn,
    signOut,
    retry,
  ]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error("useAuth must be used within AuthProvider");
  return context;
}
