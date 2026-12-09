const assert = require("node:assert/strict");
const test = require("node:test");
const { compile } = require("./resource-library-helpers.cjs");

const { WORKSPACE_INVITATIONS: PATH, WORKSPACE_INVITATION_REQUESTS: REQUESTS_PATH } = compile(
  "../lib/workspace-invitations.ts",
);
const SITE = "https://workspace.example.test";
const ORIGIN = "https://user-api-123456789.northamerica-northeast2.run.app";
const TARGET = ORIGIN + "/api/v1/workspace-invitations";
const INTERNAL_REQUEST_TARGET = ORIGIN + "/internal/v2/workspace-invitations/requests";
const METADATA_PREFIX =
  "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity";
const JWKS =
  "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";
const PROJECT = "fictional-project";
const NOW = Date.now();
const EMAIL = "fictional.member@gmail.com";
const INVITATION = {
  id: "a".repeat(64),
  revision: "b".repeat(32),
  email: EMAIL,
  status: "invited",
  updatedAt: 1800000000,
  expiresAt: 1800010000,
  canRetry: false,
  canRevoke: true,
};
const INVITATION_REQUEST = {
  id: "d".repeat(64),
  revision: "e".repeat(32),
  email: EMAIL,
  note: "Research note",
  status: "pending",
  notificationStatus: "notified",
  requestCount: 1,
  createdAt: 1800000000,
  updatedAt: 1800000000,
};
let createProxy;
let token;
let oidcToken;
let jwk;

test.before(async () => {
  const jose = await import("jose");
  const { privateKey, publicKey } = await jose.generateKeyPair("RS256");
  jwk = { ...(await jose.exportJWK(publicKey)), kid: "fixture", alg: "RS256", use: "sig" };
  token = await new jose.SignJWT({
    iss: `https://securetoken.google.com/${PROJECT}`,
    aud: PROJECT,
    sub: "synthetic-admin",
    exp: Math.floor(NOW / 1000) + 600,
    iat: Math.floor(NOW / 1000) - 1,
    auth_time: Math.floor(NOW / 1000) - 1,
    firebase: { sign_in_provider: "google.com" },
  })
    .setProtectedHeader({ alg: "RS256", kid: jwk.kid })
    .sign(privateKey);
  oidcToken = await new jose.SignJWT({
    iss: "https://accounts.google.com",
    aud: ORIGIN,
    sub: "web-runtime",
    exp: Math.floor(NOW / 1000) + 600,
    iat: Math.floor(NOW / 1000) - 1,
  })
    .setProtectedHeader({ alg: "RS256", kid: jwk.kid })
    .sign(privateKey);
  const globals = { fetch, URL, Buffer, AbortSignal, process: { env: {} } };
  const transport = compile(
    "../lib/server/owner-transport.ts",
    { "server-only": {}, jose },
    globals,
  );
  createProxy = compile(
    "../lib/server/workspace-invitations.ts",
    { "server-only": {}, "./owner-transport": transport },
    globals,
  ).createWorkspaceInvitationsProxy;
});

function setup(reply, env = {}) {
  const forwarded = [];
  let metadataCalls = 0;
  const handle = createProxy({
    env: {
      FOLIOCREW_INVITATION_UI_ENABLED: "1",
      FOLIOCREW_WORKSPACE_ACCESS_RESTRICTED: "1",
      FOLIOVIEW_USER_ORIGIN: ORIGIN,
      FOLIOVIEW_OWNER_FIREBASE_PROJECT_ID: PROJECT,
      ...env,
    },
    now: () => NOW,
    fetch: async (url, options) => {
      if (url === JWKS) return Response.json({ keys: [jwk] });
      if (typeof url === "string" && url.startsWith(METADATA_PREFIX)) {
        metadataCalls += 1;
        return new Response(oidcToken, {
          status: 200,
          headers: { "Metadata-Flavor": "Google" },
        });
      }
      forwarded.push({ url, options });
      return reply(url, options);
    },
  });
  return { handle, forwarded, metadataCalls: () => metadataCalls };
}

function request(path = "", { method = "GET", headers = {}, body } = {}) {
  return new Request(SITE + PATH + path, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...headers,
    },
    body,
  });
}

test("only the selected User origin receives the verified browser token and invitation body", async () => {
  const { handle, forwarded } = setup(() => Response.json(INVITATION));
  const body = JSON.stringify({ email: EMAIL });
  const response = await handle(
    request("", {
      method: "POST",
      headers: { Origin: SITE, "X-User-Id": "forged", Cookie: "discard=me" },
      body,
    }),
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await response.json(), INVITATION);
  assert.equal(forwarded.length, 1);
  assert.equal(forwarded[0].url, TARGET);
  assert.equal(forwarded[0].options.body.toString(), body);
  assert.equal(forwarded[0].options.headers.Authorization, `Bearer ${token}`);
  assert.equal(Object.keys(forwarded[0].options.headers).length, 2);
  assert.equal(forwarded[0].options.redirect, "error");
});

test("invalid methods, paths, payloads and origins never reach the User API", async () => {
  const { handle, forwarded } = setup(() => Response.json(INVITATION));
  const invalid = [
    [request("/capability", { method: "POST" }), 404],
    [request("?after=" + "c".repeat(64) + "&next=1"), 404],
    [request("", { method: "POST", body: '{"email":"not-gmail@example.test"}' }), 422],
    [request("", { method: "POST", body: JSON.stringify({ email: EMAIL, admin: true }) }), 422],
    [request("", { headers: { Origin: "https://other.example.test" } }), 403],
    [request("", { headers: { Authorization: "Bearer invalid" } }), 401],
  ];
  for (const [input, expected] of invalid) assert.equal((await handle(input)).status, expected);
  assert.equal(forwarded.length, 0);
});

test("capability and forbidden responses omit backend fields and remain uncached", async () => {
  const denied = setup(() => Response.json({ detail: "private backend detail" }, { status: 403 }));
  const response = await denied.handle(request());
  assert.equal(response.status, 403);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.doesNotMatch(await response.text(), /private backend detail/);
  const capability = setup(() => Response.json({ canManageInvitations: false }));
  assert.deepEqual(await (await capability.handle(request("/capability"))).json(), {
    canManageInvitations: false,
  });
  const leak = setup(() => Response.json({ canManageInvitations: true, adminUid: "secret" }));
  assert.equal((await leak.handle(request("/capability"))).status, 503);
  const disabled = setup(() => assert.fail("disabled proxy forwarded a request"), {
    FOLIOCREW_INVITATION_UI_ENABLED: "",
  });
  assert.equal((await disabled.handle(request("/capability"))).status, 404);
});

test("list cursors and delivery revisions are scoped to the fixed routes", async () => {
  const cursor = "c".repeat(64);
  const list = setup(() => Response.json({ items: [INVITATION], nextCursor: cursor }));
  assert.equal((await list.handle(request(`?after=${cursor}`))).status, 200);
  assert.equal(list.forwarded[0].url, TARGET + `?after=${cursor}`);
  const retry = setup(() => Response.json(INVITATION));
  const suffix = `/${INVITATION.id}/${INVITATION.revision}/retry`;
  assert.equal((await retry.handle(request(suffix, { method: "POST" }))).status, 200);
  assert.equal(retry.forwarded[0].url, TARGET + suffix);
  assert.equal(retry.forwarded[0].options.body, undefined);
});

test("permanent invitation removal accepts only the reviewed invitation and revision", async () => {
  const { handle, forwarded } = setup(() => new Response(null, { status: 204 }));
  const suffix = `/${INVITATION.id}/${INVITATION.revision}`;
  assert.equal(
    (await handle(request(suffix, { method: "DELETE", headers: { Origin: SITE } }))).status,
    204,
  );
  assert.equal(forwarded[0].url, TARGET + suffix);
  assert.equal(forwarded[0].options.method, "DELETE");
  assert.equal((await handle(request("/" + INVITATION.id, { method: "DELETE" }))).status, 404);
  assert.equal((await handle(request(suffix, { method: "DELETE", body: "{}" }))).status, 400);
  assert.equal(forwarded.length, 1);
});

test("unauthenticated invitation requests validate origin, honeypot, and gmail before forwarding with OIDC", async () => {
  const { handle, forwarded, metadataCalls } = setup(() =>
    Response.json({ accepted: true }, { status: 202 }),
  );
  const guestPost = (body, headers = { Origin: SITE }) =>
    new Request(SITE + REQUESTS_PATH, {
      method: "POST",
      headers: {
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...headers,
      },
      body: typeof body === "string" ? body : body !== undefined ? JSON.stringify(body) : undefined,
    });

  // Missing Origin and cross-origin are rejected before contacting metadata or upstream.
  assert.equal((await handle(guestPost({ email: EMAIL }, {}))).status, 403);
  assert.equal(
    (await handle(guestPost({ email: EMAIL }, { Origin: "https://other.example.test" }))).status,
    403,
  );
  // Invalid emails, control characters, and overlong notes fail closed.
  assert.equal((await handle(guestPost({ email: "alias+1@gmail.com" }))).status, 422);
  assert.equal((await handle(guestPost({ email: EMAIL, note: "bad\x00note" }))).status, 422);
  assert.equal((await handle(guestPost({ email: EMAIL, note: "x".repeat(281) }))).status, 422);
  // Populated honeypot returns silent 202 with zero upstream calls.
  const botReply = await handle(guestPost({ email: EMAIL, website: "https://bot.example.test" }));
  assert.equal(botReply.status, 202);
  assert.deepEqual(await botReply.json(), { accepted: true });
  assert.equal(forwarded.length, 0);
  assert.equal(metadataCalls(), 0);

  // Disabled invite-only mode returns 404 for unauthenticated requests.
  const openWorkspace = setup(() => assert.fail("open mode forwarded request"), {
    FOLIOCREW_WORKSPACE_ACCESS_RESTRICTED: "0",
  });
  assert.equal((await openWorkspace.handle(guestPost({ email: EMAIL }))).status, 404);

  // Valid request with 280-char CJK note succeeds with Cloud Run proxy OIDC and HMAC rateKey.
  const cjkNote = "中".repeat(280);
  const ok = await handle(
    guestPost(
      { email: "  User.One@Gmail.com  ", note: cjkNote },
      {
        Origin: SITE,
        "CF-Connecting-IP": "198.51.100.7",
      },
    ),
  );
  assert.equal(ok.status, 202);
  assert.equal(ok.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await ok.json(), { accepted: true });
  assert.equal(metadataCalls(), 1);
  assert.equal(forwarded.length, 1);
  assert.equal(forwarded[0].url, INTERNAL_REQUEST_TARGET);
  assert.equal(
    forwarded[0].options.headers["X-FolioView-Proxy-Authorization"],
    `Bearer ${oidcToken}`,
  );
  const upstreamPayload = JSON.parse(forwarded[0].options.body);
  assert.equal(upstreamPayload.email, "user.one@gmail.com");
  assert.equal(upstreamPayload.note, cjkNote);
  assert.match(upstreamPayload.rateKey, /^[0-9a-f]{64}$/);

  // Upstream 429 rate limit maps to structured 429 response with Retry-After.
  const limited = setup(() => Response.json({ code: "rate_limited" }, { status: 429 }));
  const limitedReply = await limited.handle(guestPost({ email: EMAIL }));
  assert.equal(limitedReply.status, 429);
  assert.equal(limitedReply.headers.get("Retry-After"), "3600");
  assert.equal((await limitedReply.json()).error.code, "rate_limited");
});

test("admin invitation request management supports list >24KB, approve, dismiss, and delete", async () => {
  const bigNote = "A".repeat(280);
  const largeItems = Array.from({ length: 50 }, (_, index) => ({
    ...INVITATION_REQUEST,
    id: index.toString(16).padStart(64, "a"),
    note: bigNote,
  }));
  const list = setup(() => Response.json({ items: largeItems, nextCursor: null }));
  const listReply = await list.handle(request("/requests"));
  assert.equal(listReply.status, 200);
  assert.equal((await listReply.json()).items.length, 50);

  const cursor = "f".repeat(64);
  assert.equal((await list.handle(request(`/requests?after=${cursor}`))).status, 200);
  assert.equal(list.forwarded[1].url, TARGET + `/requests?after=${cursor}`);

  const approve = setup(() =>
    Response.json({
      request: { ...INVITATION_REQUEST, status: "approved" },
      invitation: INVITATION,
    }),
  );
  const approveSuffix = `/requests/${INVITATION_REQUEST.id}/${INVITATION_REQUEST.revision}/approve`;
  const approveReply = await approve.handle(
    request(approveSuffix, { method: "POST", headers: { Origin: SITE } }),
  );
  assert.equal(approveReply.status, 200);
  assert.equal(approve.forwarded[0].url, TARGET + approveSuffix);
  assert.equal((await approveReply.json()).invitation.id, INVITATION.id);

  const dismiss = setup(() => Response.json({ ...INVITATION_REQUEST, status: "dismissed" }));
  const dismissSuffix = `/requests/${INVITATION_REQUEST.id}/${INVITATION_REQUEST.revision}/dismiss`;
  assert.equal(
    (await dismiss.handle(request(dismissSuffix, { method: "POST", headers: { Origin: SITE } })))
      .status,
    200,
  );

  const erase = setup(() => new Response(null, { status: 204 }));
  const deleteSuffix = `/requests/${INVITATION_REQUEST.id}/${INVITATION_REQUEST.revision}`;
  assert.equal(
    (await erase.handle(request(deleteSuffix, { method: "DELETE", headers: { Origin: SITE } })))
      .status,
    204,
  );
  assert.equal(erase.forwarded[0].url, TARGET + deleteSuffix);

  const badShape = setup(() => Response.json({ items: [{ unexpected: true }], nextCursor: null }));
  assert.equal((await badShape.handle(request("/requests"))).status, 503);
});
