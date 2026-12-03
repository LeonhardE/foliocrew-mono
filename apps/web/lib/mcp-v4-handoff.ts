import { ALL_PROVIDERS, type ProviderId } from "./connection-summary";

const CONTRACT = "folioview.agent-workspace.v2.0";
const PROFILE = "folioview.mcp-v4-oauth.v1";
const REQUEST_ID_RE = /^[A-Za-z0-9_-]{8,128}$/;
const SESSION_STORAGE_KEY = "fc.mcpV4Request";

export type McpV4HandoffQuery = {
  requestId: string;
  locale: string | null;
};

export type McpV4PendingState = {
  contractVersion: typeof CONTRACT;
  profile: typeof PROFILE;
  requestId: string;
  clientId: string;
  connectionId: string;
  provider: ProviderId;
  slotId: string;
  scope: string;
  locale: string | null;
  status: string;
  expiresAt: number;
  vaultId: string | null;
  audience: string;
  resource: string;
  currentSlot: Record<string, any> | null;
  retirementCandidates: Record<string, any>[];
};

export type McpV4CompleteReceipt = {
  contractVersion: typeof CONTRACT;
  profile: typeof PROFILE;
  redirectTo: string;
  provider: ProviderId;
  slot: Record<string, any>;
  connectionId: string;
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const isId = (v: unknown): v is string =>
  typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(v);

export function parseMcpV4HandoffFromLocation(
  search: string = typeof window === "undefined" ? "" : window.location.search,
): McpV4HandoffQuery | null {
  if (!search) return null;
  const params = new URLSearchParams(search);
  const requestId = params.get("mcpV4Request");
  if (!requestId || !REQUEST_ID_RE.test(requestId)) return null;
  const rawLocale = params.get("locale");
  const locale = rawLocale && /^[A-Za-z0-9_-]{2,16}$/.test(rawLocale) ? rawLocale : null;
  return { requestId, locale };
}

export function stripMcpV4HandoffFromUrl(): void {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (!url.searchParams.has("mcpV4Request")) return;
  url.searchParams.delete("mcpV4Request");
  window.history.replaceState(null, "", url.pathname + url.search + url.hash);
}

export function persistPendingMcpV4Request(handoff: McpV4HandoffQuery): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(handoff));
  } catch {
    // Session storage can be disabled in hardened browsers; in-memory state still works.
  }
}

export function readPersistedMcpV4Request(): McpV4HandoffQuery | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (
      !isRecord(parsed) ||
      typeof parsed.requestId !== "string" ||
      !REQUEST_ID_RE.test(parsed.requestId)
    ) {
      return null;
    }
    const locale =
      typeof parsed.locale === "string" && /^[A-Za-z0-9_-]{2,16}$/.test(parsed.locale)
        ? parsed.locale
        : null;
    return { requestId: parsed.requestId, locale };
  } catch {
    return null;
  }
}

export function clearPersistedMcpV4Request(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(SESSION_STORAGE_KEY);
  } catch {
    // Ignore storage cleanup failures.
  }
}

export function readMcpV4PendingState(value: unknown): McpV4PendingState {
  if (!isRecord(value)) throw new Error("invalid_response");
  if (
    value.contractVersion !== CONTRACT ||
    value.profile !== PROFILE ||
    typeof value.requestId !== "string" ||
    !REQUEST_ID_RE.test(value.requestId) ||
    !isId(value.clientId) ||
    !isId(value.connectionId) ||
    !ALL_PROVIDERS.includes(value.provider as ProviderId) ||
    !isId(value.slotId) ||
    typeof value.scope !== "string" ||
    (value.locale !== null && value.locale !== undefined && typeof value.locale !== "string") ||
    typeof value.status !== "string" ||
    !Number.isSafeInteger(value.expiresAt) ||
    (value.vaultId !== null && value.vaultId !== undefined && !isId(value.vaultId)) ||
    typeof value.audience !== "string" ||
    typeof value.resource !== "string" ||
    (value.currentSlot !== null && !isRecord(value.currentSlot)) ||
    !Array.isArray(value.retirementCandidates) ||
    value.retirementCandidates.length > 32
  ) {
    throw new Error("invalid_response");
  }
  return value as unknown as McpV4PendingState;
}

export function isSafeRedirectTarget(redirectTo: string): boolean {
  try {
    const parsed = new URL(redirectTo);
    if (parsed.protocol === "https:") return true;
    return parsed.protocol === "http:" && ["localhost", "127.0.0.1"].includes(parsed.hostname);
  } catch {
    return false;
  }
}

export function readMcpV4CompleteReceipt(value: unknown): McpV4CompleteReceipt {
  if (!isRecord(value)) throw new Error("invalid_response");
  if (
    value.contractVersion !== CONTRACT ||
    value.profile !== PROFILE ||
    typeof value.redirectTo !== "string" ||
    !isSafeRedirectTarget(value.redirectTo) ||
    !ALL_PROVIDERS.includes(value.provider as ProviderId) ||
    !isRecord(value.slot) ||
    !isId(value.connectionId)
  ) {
    throw new Error("invalid_response");
  }
  return value as unknown as McpV4CompleteReceipt;
}
