import "server-only";

import { createHmac, randomBytes, randomUUID } from "node:crypto";
import {
  INVITATION_EMAIL,
  INVITATION_ID,
  INVITATION_NOTIFICATION_STATUSES,
  INVITATION_REQUEST_NOTE_MAX,
  INVITATION_REQUEST_STATUSES,
  INVITATION_REVISION,
  INVITATION_STATUSES,
  WORKSPACE_INVITATION_REQUESTS,
  invitationRoute,
} from "@/lib/workspace-invitations";
import {
  CONTRACT,
  JWT,
  Failure,
  bytes,
  createCloudRunIdentity,
  createEdgeOriginVerifier,
  createFirebaseVerifier,
  errorResponse,
  fail,
  fields,
  integer,
  json,
  record,
  requireSameOrigin,
  until,
  type Options,
} from "./owner-transport";

const USER_PATH = "/api/v1/workspace-invitations";
const USER_INTERNAL_REQUESTS_PATH = "/internal/v2/workspace-invitations/requests";
const USER_ORIGIN = /^https:\/\/user-api-[0-9]{1,20}\.[a-z]+(?:-[a-z0-9]+)+[0-9]\.run\.app$/;
const PROJECT = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const REQUEST_BODY_FIELDS = new Set(["email", "note", "website"]);
const APPROVE_REQUEST_ROUTE = /^\/requests\/[a-f0-9]{64}\/[a-f0-9]{32}\/approve$/;
const DISMISS_REQUEST_ROUTE = /^\/requests\/[a-f0-9]{64}\/[a-f0-9]{32}\/dismiss$/;
const RESPONSE_ERRORS = new Map([
  [400, "malformed_request"],
  [401, "invalid_token"],
  [403, "insufficient_scope"],
  [404, "not_found"],
  [409, "version_conflict"],
  [413, "payload_too_large"],
  [415, "unsupported_media_type"],
  [422, "invalid_envelope"],
]);

function matches(value: unknown, pattern: RegExp) {
  return typeof value === "string" && pattern.test(value);
}

function sanitizeRequestNote(value: unknown): string | null {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string" || value.length > 560) return null;
  const normalized = value.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  for (let index = 0; index < normalized.length; index++) {
    const code = normalized.charCodeAt(index);
    if ((code < 32 && code !== 9 && code !== 10) || code === 127) return null;
  }
  const cleaned = normalized
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (cleaned.length > INVITATION_REQUEST_NOTE_MAX) return null;
  return cleaned;
}

function invite(value: unknown): boolean {
  return (
    fields(value, [
      "id",
      "revision",
      "email",
      "status",
      "updatedAt",
      "expiresAt",
      "canRetry",
      "canRevoke",
    ]) &&
    matches(value.id, INVITATION_ID) &&
    matches(value.revision, INVITATION_REVISION) &&
    matches(value.email, INVITATION_EMAIL) &&
    INVITATION_STATUSES.some((status) => status === value.status) &&
    integer(value.updatedAt, 0) &&
    integer(value.expiresAt, 0) &&
    typeof value.canRetry === "boolean" &&
    typeof value.canRevoke === "boolean"
  );
}

function invitationRequestItem(value: unknown): boolean {
  return (
    fields(value, [
      "id",
      "revision",
      "email",
      "note",
      "status",
      "notificationStatus",
      "requestCount",
      "createdAt",
      "updatedAt",
    ]) &&
    matches(value.id, INVITATION_ID) &&
    matches(value.revision, INVITATION_REVISION) &&
    matches(value.email, INVITATION_EMAIL) &&
    typeof value.note === "string" &&
    value.note.length <= INVITATION_REQUEST_NOTE_MAX &&
    INVITATION_REQUEST_STATUSES.some((status) => status === value.status) &&
    INVITATION_NOTIFICATION_STATUSES.some((status) => status === value.notificationStatus) &&
    integer(value.requestCount, 1) &&
    integer(value.createdAt, 0) &&
    integer(value.updatedAt, 0)
  );
}

function validReply(value: unknown, suffix: string, method: string): boolean {
  if (suffix === "/capability") {
    return (
      fields(value, ["canManageInvitations"]) && typeof value.canManageInvitations === "boolean"
    );
  }
  if (suffix === "/requests" || suffix.startsWith("/requests?after=")) {
    return (
      fields(value, ["items", "nextCursor"]) &&
      (value.nextCursor === null || matches(value.nextCursor, INVITATION_ID)) &&
      Array.isArray(value.items) &&
      value.items.length <= 50 &&
      value.items.every(invitationRequestItem)
    );
  }
  if (method === "POST" && APPROVE_REQUEST_ROUTE.test(suffix)) {
    return (
      fields(value, ["request", "invitation"]) &&
      invitationRequestItem(value.request) &&
      invite(value.invitation)
    );
  }
  if (method === "POST" && DISMISS_REQUEST_ROUTE.test(suffix)) {
    return invitationRequestItem(value);
  }
  if (method === "POST") return invite(value);
  return (
    fields(value, ["items", "nextCursor"]) &&
    (value.nextCursor === null || matches(value.nextCursor, INVITATION_ID)) &&
    Array.isArray(value.items) &&
    value.items.length <= 50 &&
    value.items.every(invite)
  );
}

export function createWorkspaceInvitationsProxy(options: Options = {}) {
  const env = options.env ?? process.env;
  const send = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const edgeOrigin = createEdgeOriginVerifier(env, now);
  const verify = createFirebaseVerifier(send, now);
  const identity = createCloudRunIdentity(send, now);
  const rateSecret = randomBytes(32);

  return async function workspaceInvitationsProxy(request: Request) {
    if (env.FOLIOCREW_INVITATION_UI_ENABLED !== "1") return errorResponse("not_found");
    try {
      const origin = env.FOLIOVIEW_USER_ORIGIN ?? "";
      const url = new URL(request.url);
      if (/[\\%#]/.test(request.url) || (request.url.includes("?") && !url.search)) fail();
      if (
        request.method === "POST" &&
        url.pathname === WORKSPACE_INVITATION_REQUESTS &&
        url.search === ""
      ) {
        if (env.FOLIOCREW_WORKSPACE_ACCESS_RESTRICTED !== "1") return errorResponse("not_found");
        if (!USER_ORIGIN.test(origin) || new URL(origin).origin !== origin)
          fail("authorization_unavailable");
        if (request.headers.get("origin") === null) fail("insufficient_scope");
        requireSameOrigin(request, url, edgeOrigin);
        if (
          request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !==
          "application/json"
        )
          fail("unsupported_media_type");
        const signal = AbortSignal.any([
          request.signal,
          AbortSignal.timeout(options.deadlineMs ?? 15000),
        ]);
        const raw = await bytes(request.body, 3072, signal);
        const value = json(raw);
        if (!record(value)) return errorResponse("invalid_envelope");
        if (
          !Object.hasOwn(value, "email") ||
          !Object.keys(value).every((key) => REQUEST_BODY_FIELDS.has(key)) ||
          typeof value.email !== "string" ||
          (Object.hasOwn(value, "note") &&
            value.note !== undefined &&
            value.note !== null &&
            (typeof value.note !== "string" || value.note.length > 560)) ||
          (Object.hasOwn(value, "website") &&
            value.website !== undefined &&
            value.website !== null &&
            (typeof value.website !== "string" || value.website.length > 256))
        )
          return errorResponse("invalid_envelope");
        if (typeof value.website === "string" && value.website.trim().length > 0) {
          return Response.json(
            { accepted: true },
            { status: 202, headers: { "Cache-Control": "no-store" } },
          );
        }
        const email = value.email.trim().toLowerCase();
        if (email.length > 74 || !matches(email, INVITATION_EMAIL)) fail("invalid_envelope");
        const note = sanitizeRequestNote(value.note);
        if (note === null) fail("invalid_envelope");

        const cfIp = request.headers.get("cf-connecting-ip")?.trim();
        const forwardedIp = request.headers.get("x-forwarded-for")?.split(",", 1)[0]?.trim();
        const clientIp = (cfIp || forwardedIp || "anonymous").slice(0, 64);
        const rateKey = createHmac("sha256", rateSecret).update(clientIp, "utf8").digest("hex");

        const token = await until(identity(origin), signal);
        const upstreamBody = JSON.stringify({
          contractVersion: CONTRACT,
          email,
          ...(note ? { note } : {}),
          rateKey,
        });
        const response = await until(
          send(origin + USER_INTERNAL_REQUESTS_PATH, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-FolioView-Contract": CONTRACT,
              "X-FolioView-Proxy-Authorization": `Bearer ${token}`,
            },
            body: upstreamBody,
            cache: "no-store",
            redirect: "error",
            signal,
          }),
          signal,
        );
        if (response.status === 202) {
          const reply = json(await bytes(response.body, 512, signal));
          if (!fields(reply, ["accepted"]) || reply.accepted !== true)
            return errorResponse("source_unavailable");
          return Response.json(
            { accepted: true },
            { status: 202, headers: { "Cache-Control": "no-store" } },
          );
        }
        void response.body?.cancel().catch(() => {});
        if (response.status === 429) {
          return Response.json(
            {
              contractVersion: CONTRACT,
              error: {
                code: "rate_limited",
                retryable: true,
                requestId: randomUUID().replaceAll("-", ""),
              },
            },
            { status: 429, headers: { "Cache-Control": "no-store", "Retry-After": "3600" } },
          );
        }
        return errorResponse(RESPONSE_ERRORS.get(response.status) ?? "source_unavailable");
      }

      const project = env.FOLIOVIEW_OWNER_FIREBASE_PROJECT_ID ?? "";
      if (!USER_ORIGIN.test(origin) || new URL(origin).origin !== origin || !PROJECT.test(project))
        fail("authorization_unavailable");
      const path = url.pathname + url.search;
      const suffix = invitationRoute(path, request.method);
      if (suffix === null) return errorResponse("not_found");
      requireSameOrigin(request, url, edgeOrigin);
      const authorization = request.headers.get("authorization") ?? "";
      if (
        authorization.length > 8192 ||
        !authorization.startsWith("Bearer ") ||
        !JWT.test(authorization.slice(7))
      )
        fail("invalid_token");

      const signal = AbortSignal.any([
        request.signal,
        AbortSignal.timeout(options.deadlineMs ?? 15000),
      ]);
      const raw = await bytes(request.body, 512, signal);
      const createsInvitation = request.method === "POST" && suffix === "";
      if (createsInvitation) {
        if (
          request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !==
          "application/json"
        )
          fail("unsupported_media_type");
        const value = json(raw);
        if (
          !(fields(value, ["email"]) || fields(value, ["email", "replaceRevision"])) ||
          typeof value.email !== "string" ||
          value.email.length > 74 ||
          !matches(value.email.trim().toLowerCase(), INVITATION_EMAIL) ||
          (Object.hasOwn(value, "replaceRevision") &&
            !matches(value.replaceRevision, INVITATION_REVISION))
        )
          fail("invalid_envelope");
      } else if (raw.byteLength !== 0) {
        fail();
      }
      await verify(authorization.slice(7), project, signal);
      const response = await until(
        send(origin + USER_PATH + suffix, {
          method: request.method,
          headers: {
            Authorization: authorization,
            ...(createsInvitation ? { "Content-Type": "application/json" } : {}),
          },
          ...(createsInvitation ? { body: Buffer.from(raw) } : {}),
          cache: "no-store",
          redirect: "error",
          signal,
        }),
        signal,
      );
      if (request.method === "DELETE" && response.status === 204)
        return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
      if (response.status !== 200 || request.method === "DELETE") {
        void response.body?.cancel().catch(() => {});
        return errorResponse(RESPONSE_ERRORS.get(response.status) ?? "source_unavailable");
      }
      const maxResponseBytes = suffix.startsWith("/requests") ? 131_072 : 24_000;
      const value = json(await bytes(response.body, maxResponseBytes, signal));
      if (!validReply(value, suffix, request.method)) return errorResponse("source_unavailable");
      return Response.json(value, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      return errorResponse(error instanceof Failure ? error.code : "source_unavailable");
    }
  };
}

export const workspaceInvitationsProxy = createWorkspaceInvitationsProxy();
