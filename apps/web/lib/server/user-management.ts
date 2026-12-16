import "server-only";

import {
  MAX_PERMISSION_REVISION,
  OWNER_SUBJECT_ID,
  USER_REGISTRATION_SOURCES,
  userManagementRoute,
} from "@/lib/user-management";
import {
  Failure,
  JWT,
  bytes,
  createEdgeOriginVerifier,
  createFirebaseVerifier,
  errorResponse,
  fail,
  fields,
  integer,
  json,
  requireSameOrigin,
  until,
  type Options,
} from "./owner-transport";

const USER_PATH = "/api/v1/user-management";
const USER_ORIGIN = /^https:\/\/user-api-[0-9]{1,20}\.[a-z]+(?:-[a-z0-9]+)+[0-9]\.run\.app$/;
const PROJECT = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const ASCII_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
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

function nullableInt(value: unknown): boolean {
  return value === null || integer(value, 0);
}

function managedUser(value: unknown): boolean {
  return (
    fields(value, [
      "ownerSubject",
      "email",
      "displayName",
      "isAdmin",
      "isCurrentUser",
      "registrationSource",
      "state",
      "joinedAt",
      "lastSignInAt",
      "updatedAt",
      "permissionRevision",
      "unlimitedGeminiQuota",
    ]) &&
    matches(value.ownerSubject, OWNER_SUBJECT_ID) &&
    typeof value.email === "string" &&
    value.email.length >= 3 &&
    value.email.length <= 254 &&
    ASCII_EMAIL.test(value.email) &&
    (value.displayName === null ||
      (typeof value.displayName === "string" && value.displayName.length <= 128)) &&
    typeof value.isAdmin === "boolean" &&
    typeof value.isCurrentUser === "boolean" &&
    USER_REGISTRATION_SOURCES.some((source) => source === value.registrationSource) &&
    typeof value.state === "string" &&
    value.state.length >= 1 &&
    value.state.length <= 32 &&
    nullableInt(value.joinedAt) &&
    nullableInt(value.lastSignInAt) &&
    nullableInt(value.updatedAt) &&
    integer(value.permissionRevision, 0) &&
    (value.permissionRevision as number) <= MAX_PERMISSION_REVISION &&
    typeof value.unlimitedGeminiQuota === "boolean"
  );
}

function validReply(value: unknown, suffix: string, method: string): boolean {
  if (method === "PUT") {
    const expectedOwner = suffix.split("/")[2];
    return (
      fields(value, ["ownerSubject", "unlimitedGeminiQuota", "permissionRevision", "updatedAt"]) &&
      value.ownerSubject === expectedOwner &&
      typeof value.unlimitedGeminiQuota === "boolean" &&
      integer(value.permissionRevision, 1) &&
      (value.permissionRevision as number) <= MAX_PERMISSION_REVISION &&
      integer(value.updatedAt, 0)
    );
  }
  return (
    fields(value, ["items", "nextCursor"]) &&
    (value.nextCursor === null || matches(value.nextCursor, OWNER_SUBJECT_ID)) &&
    Array.isArray(value.items) &&
    value.items.length <= 50 &&
    value.items.every(managedUser)
  );
}

export function createUserManagementProxy(options: Options = {}) {
  const env = options.env ?? process.env;
  const send = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const edgeOrigin = createEdgeOriginVerifier(env, now);
  const verify = createFirebaseVerifier(send, now);

  return async function userManagementProxy(request: Request) {
    if (
      env.FOLIOCREW_INVITATION_UI_ENABLED !== "1" &&
      env.FOLIOVIEW_USER_OWNER_ENABLED !== "true"
    ) {
      return errorResponse("not_found");
    }
    try {
      const origin = env.FOLIOVIEW_USER_ORIGIN ?? "";
      const project = env.FOLIOVIEW_OWNER_FIREBASE_PROJECT_ID ?? "";
      if (
        !USER_ORIGIN.test(origin) ||
        new URL(origin).origin !== origin ||
        !PROJECT.test(project)
      ) {
        fail("authorization_unavailable");
      }
      const url = new URL(request.url);
      if (/[\\%#]/.test(request.url) || (request.url.includes("?") && !url.search)) fail();
      const path = url.pathname + url.search;
      const suffix = userManagementRoute(path, request.method);
      if (suffix === null) return errorResponse("not_found");
      requireSameOrigin(request, url, edgeOrigin);
      const authorization = request.headers.get("authorization") ?? "";
      if (
        authorization.length > 8192 ||
        !authorization.startsWith("Bearer ") ||
        !JWT.test(authorization.slice(7))
      ) {
        fail("invalid_token");
      }

      const signal = AbortSignal.any([
        request.signal,
        AbortSignal.timeout(options.deadlineMs ?? 15000),
      ]);
      const raw = await bytes(request.body, 512, signal);
      const updatesPermissions = request.method === "PUT";
      if (updatesPermissions) {
        if (
          request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !==
          "application/json"
        ) {
          fail("unsupported_media_type");
        }
        const value = json(raw);
        if (
          !fields(value, ["expectedRevision", "unlimitedGeminiQuota"]) ||
          !integer(value.expectedRevision, 0) ||
          (value.expectedRevision as number) > MAX_PERMISSION_REVISION ||
          typeof value.unlimitedGeminiQuota !== "boolean"
        ) {
          fail("invalid_envelope");
        }
      } else if (raw.byteLength !== 0) {
        fail();
      }
      await verify(authorization.slice(7), project, signal);
      const response = await until(
        send(origin + USER_PATH + suffix, {
          method: request.method,
          headers: {
            Authorization: authorization,
            ...(updatesPermissions ? { "Content-Type": "application/json" } : {}),
          },
          ...(updatesPermissions ? { body: Buffer.from(raw) } : {}),
          cache: "no-store",
          redirect: "error",
          signal,
        }),
        signal,
      );
      if (response.status !== 200) {
        void response.body?.cancel().catch(() => {});
        return errorResponse(RESPONSE_ERRORS.get(response.status) ?? "source_unavailable");
      }
      const maxResponseBytes = updatesPermissions ? 2_048 : 262_144;
      const value = json(await bytes(response.body, maxResponseBytes, signal));
      if (!validReply(value, suffix, request.method)) return errorResponse("source_unavailable");
      return Response.json(value, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      return errorResponse(error instanceof Failure ? error.code : "source_unavailable");
    }
  };
}

export const userManagementProxy = createUserManagementProxy();
