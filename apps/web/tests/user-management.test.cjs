const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { transformSync } = require("next/dist/build/swc");
const { createTranslator } = require("next-intl");
const { compile, settle } = require("./resource-library-helpers.cjs");
const { hooks, all } = require("./resource-ui-harness.cjs");
const find = (tree, predicate) => all(tree, predicate)[0] ?? null;
const english = require("../messages/en.json");

const userMgmt = compile("../lib/user-management.ts");
const { USER_MANAGEMENT_PATH } = userMgmt;
const SITE = "https://workspace.example.test";
const ORIGIN = "https://user-api-123456789.northamerica-northeast2.run.app";
const TARGET = ORIGIN + "/api/v1/user-management";
const JWKS =
  "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";
const PROJECT = "fictional-project";
const NOW = Date.now();

const ADMIN_OWNER = "a".repeat(64);
const INVITED_OWNER = "b".repeat(64);
const HISTORICAL_OWNER = "c".repeat(64);

const ADMIN_USER = {
  ownerSubject: ADMIN_OWNER,
  email: "owner.admin@gmail.com",
  displayName: "Admin Owner",
  isAdmin: true,
  isCurrentUser: true,
  registrationSource: "admin",
  state: "active",
  joinedAt: 1700000000,
  lastSignInAt: 1700050000,
  updatedAt: 1700050000,
  permissionRevision: 2,
  unlimitedGeminiQuota: true,
};

const INVITED_USER = {
  ownerSubject: INVITED_OWNER,
  email: "invited.member@gmail.com",
  displayName: "Invited Member",
  isAdmin: false,
  isCurrentUser: false,
  registrationSource: "invited",
  state: "active",
  joinedAt: 1700010000,
  lastSignInAt: 1700020000,
  updatedAt: 1700020000,
  permissionRevision: 1,
  unlimitedGeminiQuota: false,
};

const HISTORICAL_USER = {
  ownerSubject: HISTORICAL_OWNER,
  email: "legacy.researcher@corp.example.com",
  displayName: null,
  isAdmin: false,
  isCurrentUser: false,
  registrationSource: "pre_invitation",
  state: "active",
  joinedAt: 1690000000,
  lastSignInAt: null,
  updatedAt: 1690000000,
  permissionRevision: 0,
  unlimitedGeminiQuota: false,
};

let createProxy;
let token;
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
  const globals = { fetch, URL, Buffer, AbortSignal, process: { env: {} } };
  const transport = compile(
    "../lib/server/owner-transport.ts",
    { "server-only": {}, jose },
    globals,
  );
  createProxy = compile(
    "../lib/server/user-management.ts",
    {
      "server-only": {},
      "@/lib/user-management": userMgmt,
      "./owner-transport": transport,
    },
    globals,
  ).createUserManagementProxy;
});

function setupProxy(reply, env = {}) {
  const forwarded = [];
  const handle = createProxy({
    env: {
      FOLIOCREW_INVITATION_UI_ENABLED: "1",
      FOLIOVIEW_USER_OWNER_ENABLED: "true",
      FOLIOVIEW_USER_ORIGIN: ORIGIN,
      FOLIOVIEW_OWNER_FIREBASE_PROJECT_ID: PROJECT,
      ...env,
    },
    now: () => NOW,
    fetch: async (url, options) => {
      if (url === JWKS) return Response.json({ keys: [jwk] });
      forwarded.push({ url, options });
      return reply(url, options);
    },
  });
  return { handle, forwarded };
}

function proxyRequest(pathSuffix, { method = "GET", headers = {}, body } = {}) {
  return new Request(SITE + USER_MANAGEMENT_PATH + pathSuffix, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Origin: SITE,
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...headers,
    },
    body,
  });
}

test("userManagementRoute and readUserPermissionsSnapshot enforce strict schema bounds", () => {
  const cursor = "d".repeat(64);
  assert.equal(userMgmt.userManagementRoute(`${USER_MANAGEMENT_PATH}/users`, "GET"), "/users");
  assert.equal(
    userMgmt.userManagementRoute(`${USER_MANAGEMENT_PATH}/users?refresh=true`, "GET"),
    "/users?refresh=true",
  );
  assert.equal(
    userMgmt.userManagementRoute(`${USER_MANAGEMENT_PATH}/users?after=${cursor}`, "GET"),
    `/users?after=${cursor}`,
  );
  assert.equal(
    userMgmt.userManagementRoute(
      `${USER_MANAGEMENT_PATH}/users?after=${cursor}&refresh=true`,
      "GET",
    ),
    `/users?after=${cursor}&refresh=true`,
  );
  assert.equal(
    userMgmt.userManagementRoute(
      `${USER_MANAGEMENT_PATH}/users/${INVITED_OWNER}/permissions`,
      "PUT",
    ),
    `/users/${INVITED_OWNER}/permissions`,
  );
  assert.equal(userMgmt.userManagementRoute(`${USER_MANAGEMENT_PATH}/users`, "PUT"), null);
  assert.equal(
    userMgmt.userManagementRoute(`${USER_MANAGEMENT_PATH}/users?after=short`, "GET"),
    null,
  );
  assert.equal(
    userMgmt.userManagementRoute(`${USER_MANAGEMENT_PATH}/users/not-hex/permissions`, "PUT"),
    null,
  );

  const valid = userMgmt.readUserPermissionsSnapshot({
    ownerSubject: ADMIN_OWNER,
    permissions: ["manage:users:*", "unlimited:gemini_quota:*", `write:profile:${ADMIN_OWNER}`],
    revision: 4,
  });
  assert.deepEqual(
    [...(valid?.permissions ?? [])],
    ["manage:users:*", "unlimited:gemini_quota:*", `write:profile:${ADMIN_OWNER}`],
  );
  assert.equal(
    userMgmt.readUserPermissionsSnapshot({
      ownerSubject: ADMIN_OWNER,
      permissions: ["bad scope"],
      revision: 1,
    }),
    null,
  );
  assert.equal(
    userMgmt.readUserPermissionsSnapshot({
      ownerSubject: ADMIN_OWNER,
      permissions: [],
      revision: 1,
      extra: true,
    }),
    null,
  );
});

test("user-management proxy validates origin, token, non-gmail pre-invitation rows, PUT updates, 409 conflicts, and fail-closed shapes", async () => {
  const list = setupProxy(() =>
    Response.json({
      items: [ADMIN_USER, INVITED_USER, HISTORICAL_USER],
      nextCursor: null,
    }),
  );
  const res = await list.handle(proxyRequest("/users?refresh=true"));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Cache-Control"), "no-store");
  assert.equal(list.forwarded.length, 1);
  assert.equal(list.forwarded[0].url, TARGET + "/users?refresh=true");
  const listBody = await res.json();
  assert.equal(listBody.items.length, 3);
  assert.equal(listBody.items[2].email, "legacy.researcher@corp.example.com");

  const put = setupProxy(() =>
    Response.json({
      ownerSubject: HISTORICAL_OWNER,
      unlimitedGeminiQuota: true,
      permissionRevision: 1,
      updatedAt: 1800000123,
    }),
  );
  const putRes = await put.handle(
    proxyRequest(`/users/${HISTORICAL_OWNER}/permissions`, {
      method: "PUT",
      body: JSON.stringify({ expectedRevision: 0, unlimitedGeminiQuota: true }),
    }),
  );
  assert.equal(putRes.status, 200);
  assert.equal(putRes.headers.get("Cache-Control"), "no-store");
  assert.equal(put.forwarded[0].url, TARGET + `/users/${HISTORICAL_OWNER}/permissions`);

  const conflict = setupProxy(() => Response.json({ detail: "stale revision" }, { status: 409 }));
  const conflictRes = await conflict.handle(
    proxyRequest(`/users/${HISTORICAL_OWNER}/permissions`, {
      method: "PUT",
      body: JSON.stringify({ expectedRevision: 0, unlimitedGeminiQuota: true }),
    }),
  );
  assert.equal(conflictRes.status, 409);
  const conflictBody = await conflictRes.json();
  assert.equal(conflictBody.error.code, "version_conflict");

  const forbidden = setupProxy(() =>
    Response.json({ detail: "internal secret message" }, { status: 403 }),
  );
  const forbiddenRes = await forbidden.handle(proxyRequest("/users"));
  assert.equal(forbiddenRes.status, 403);
  assert.doesNotMatch(await forbiddenRes.text(), /internal secret message/);

  const badUpstream = setupProxy(() =>
    Response.json({ items: [{ ownerSubject: ADMIN_OWNER, unexpected: true }], nextCursor: null }),
  );
  assert.equal((await badUpstream.handle(proxyRequest("/users"))).status, 503);

  const mismatchedOwner = setupProxy(() =>
    Response.json({
      ownerSubject: INVITED_OWNER,
      unlimitedGeminiQuota: true,
      permissionRevision: 1,
      updatedAt: 1800000123,
    }),
  );
  assert.equal(
    (
      await mismatchedOwner.handle(
        proxyRequest(`/users/${HISTORICAL_OWNER}/permissions`, {
          method: "PUT",
          body: JSON.stringify({ expectedRevision: 0, unlimitedGeminiQuota: true }),
        }),
      )
    ).status,
    503,
  );

  const disabled = setupProxy(() => assert.fail("disabled proxy must not forward"), {
    FOLIOCREW_INVITATION_UI_ENABLED: "0",
    FOLIOVIEW_USER_OWNER_ENABLED: "false",
  });
  assert.equal((await disabled.handle(proxyRequest("/users"))).status, 404);
});

function mountWorkspaceShell({
  pathname = "/users",
  authStatus = "authenticated",
  canManageUsers = false,
  permissionsLoaded = true,
} = {}) {
  const h = hooks();
  const jsx = (type, props, key) => ({ type, props, key });
  const workspaceStarts = [];
  const replaceCalls = [];
  let mountedUsersPanel = 0;
  let currentPath = pathname;
  const location = {
    get pathname() {
      return currentPath;
    },
    search: "",
    hash: "",
  };
  const windowObj = {
    location,
    scrollY: 0,
    scrollTo() {},
    requestAnimationFrame: (cb) => (cb(), 1),
    cancelAnimationFrame() {},
    matchMedia: () => ({ matches: false }),
    addEventListener() {},
    removeEventListener() {},
    history: {
      pushState: (_state, _title, href) => {
        currentPath = href;
      },
      replaceState: (_state, _title, href) => {
        replaceCalls.push(href);
        currentPath = href;
      },
    },
  };
  const noData = () => ({ data: null, loading: false, hasSettled: true, error: "" });
  const Sidebar = () => null;
  const UsersPanel = () => null;
  const Dashboard = compile(
    "../components/WorkspaceShell.tsx",
    {
      react: h.react,
      "next/navigation": {
        usePathname: () => currentPath,
        useRouter: () => {
          throw new Error("Unexpected Next router navigation");
        },
      },
      "./AuthProvider": {
        MANUAL_MARKET_PATH: "/api/stocks/refresh",
        useAuth: () => ({
          agentHubConfigured: false,
          canManageUsers,
          ownerConfigStatus: "ready",
          ownerCapabilities: { portfolio: true, agentHub: false },
          permissionsLoaded,
          privateWorkspaceAvailable: true,
          status: authStatus,
          requestPrivate: async () => new Response("{}"),
          sessionKey: authStatus === "authenticated" ? ADMIN_OWNER : null,
        }),
      },
      "./useWorkspaceJourney": { useWorkspaceJourney: () => () => {} },
      "@/lib/workspace-routes": compile("../lib/workspace-routes.ts"),
      "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "fragment" },
      "next-intl": { useLocale: () => "en", useTranslations: () => (key) => key },
      "./usePersistentWorkspace": { usePersistentWorkspace: () => ({ enabled: false }) },
      "./useAgentLinkConfiguration": { useAgentLinkConfiguration: () => ({ data: null }) },
      "@/components/PreferencesProvider": {
        usePreferences: () => ({ preferences: { defaultChartRange: "1m" }, resolvedTheme: "dark" }),
      },
      "@/components/UserManagementPanel": {
        __esModule: true,
        default: UsersPanel,
      },
      "@/components/SettingsPanel": { __esModule: true, default: () => null },
      "@/components/ResourcesPanel": { __esModule: true, default: () => null },
      "@/components/HoldingsHistoryPanel": { __esModule: true, default: () => null },
      "@/components/TasksPanel": { __esModule: true, default: () => null },
      "@/components/PersistentAgentsPanel": { __esModule: true, default: () => null },
      "@/components/CandlestickChart": { CandlestickChart: () => null },
      "@/components/useHoldingsWorkspace": {
        useHoldingsWorkspace: (start) => {
          workspaceStarts.push(start);
          return {
            owner: authStatus === "authenticated" ? ADMIN_OWNER : null,
            authenticated: authStatus === "authenticated",
            authStatus,
            phase: "locked",
            vaultConfigured: true,
            needsDeviceApproval: false,
            lock() {},
          };
        },
      },
      "@/lib/holdings-publication": compile("../lib/holdings-publication.ts", {
        "./resource-library": compile("../lib/resource-library.ts", {
          "./watchlist": compile("../lib/watchlist.ts"),
        }),
      }),
      "@/lib/ui-messages": { localizeMessage: (msg) => msg ?? "" },
      "@/lib/inbox-link": {
        clearInboxResultLink() {},
        isAgentConsentHandoff: () => false,
        readInboxResultLink: () => null,
      },
      "@/components/InstrumentMetrics": { InstrumentMetrics: () => null },
      "@/components/FxRatesPanel": { __esModule: true, default: () => null },
      "@/components/WorkspaceSidebar": {
        WorkspaceSidebar: Sidebar,
      },
      "@/components/useCachedMarketResource": { useCachedMarketResource: noData },
      "@/components/useMarketResource": { useMarketResource: noData },
      "@/components/PersonalWatchlist": {
        PersonalWatchlist: () => null,
        WatchlistAction: () => null,
      },
      "@/components/useWatchlist": { useWatchlist: () => ({ items: [], authenticated: false }) },
      "@/components/useWatchlistQuotes": { useWatchlistQuotes: () => ({ quotes: {} }) },
      "@/components/WatchlistNotification": { WatchlistNotification: () => null },
      "@/lib/market-data": compile("../lib/market-data.ts"),
    },
    { window: windowObj, document: { visibilityState: "visible" } },
  ).default;

  const tree = h.render(() => Dashboard());
  const sidebarNode = find(tree, (node) => node.type === Sidebar);
  const usersPanelNode = find(tree, (node) => node.type === UsersPanel);
  h.close();
  return {
    tree,
    workspaceStarts,
    replaceCalls,
    sidebarProps: sidebarNode?.props ?? null,
    usersPanelNode,
  };
}

test("WorkspaceShell redirects /users to /market for non-admins and mounts /users for admins without Passkey unlock", () => {
  const memberVisit = mountWorkspaceShell({
    pathname: "/users",
    authStatus: "authenticated",
    canManageUsers: false,
    permissionsLoaded: true,
  });
  assert.equal(memberVisit.sidebarProps.canManageUsers, false);
  assert.equal(memberVisit.sidebarProps.activeView, "markets");
  assert.deepEqual(memberVisit.replaceCalls, ["/market"]);
  assert.equal(memberVisit.usersPanelNode, null);

  const guestVisit = mountWorkspaceShell({
    pathname: "/users",
    authStatus: "anonymous",
    canManageUsers: false,
    permissionsLoaded: false,
  });
  assert.equal(guestVisit.sidebarProps.canManageUsers, false);
  assert.equal(guestVisit.sidebarProps.activeView, "markets");
  assert.deepEqual(guestVisit.replaceCalls, ["/market"]);
  assert.equal(guestVisit.usersPanelNode, null);

  const adminVisit = mountWorkspaceShell({
    pathname: "/users",
    authStatus: "authenticated",
    canManageUsers: true,
    permissionsLoaded: true,
  });
  assert.equal(adminVisit.sidebarProps.canManageUsers, true);
  assert.equal(adminVisit.sidebarProps.activeView, "users");
  assert.deepEqual(adminVisit.replaceCalls, []);
  assert.ok(adminVisit.usersPanelNode);
  assert.equal(adminVisit.usersPanelNode.props.active, true);
  assert.ok(
    adminVisit.workspaceStarts.every((started) => started === false),
    "/users must work without starting or unlocking the Passkey vault",
  );
});

function mountUserManagementPanel({
  usersResponse = () => ({ items: [ADMIN_USER, INVITED_USER, HISTORICAL_USER], nextCursor: null }),
  updateResponse = () => ({
    status: 200,
    body: {
      ownerSubject: ADMIN_OWNER,
      unlimitedGeminiQuota: false,
      permissionRevision: 3,
      updatedAt: 1800000500,
    },
  }),
} = {}) {
  const outer = hooks();
  const inner = hooks();
  let activeHooks = outer;
  const requests = [];
  let refreshCalls = 0;
  const source = readFileSync(
    path.join(__dirname, "../components/UserManagementPanel.tsx"),
    "utf8",
  );
  const { code } = transformSync(source, {
    filename: "UserManagementPanel.tsx",
    jsc: {
      parser: { syntax: "typescript", tsx: true },
      target: "es2022",
      transform: { react: { runtime: "automatic" } },
    },
    module: { type: "commonjs" },
  });
  const module = { exports: {} };
  const jsxRuntime = require("react/jsx-runtime");
  const imports = {
    react: {
      useState: (...args) => activeHooks.react.useState(...args),
      useRef: (...args) => activeHooks.react.useRef(...args),
      useCallback: (...args) => activeHooks.react.useCallback(...args),
      useEffect: (...args) => activeHooks.react.useEffect(...args),
    },
    "react/jsx-runtime": jsxRuntime,
    "next-intl": {
      useLocale: () => "en",
      useTranslations: (ns) => createTranslator({ locale: "en", namespace: ns, messages: english }),
    },
    "@/lib/user-management": userMgmt,
    "@/lib/workspace-invitations": compile("../lib/workspace-invitations.ts"),
    "./UserManagementPanel.module.css": {
      __esModule: true,
      default: new Proxy({}, { get: (_t, name) => `um_${String(name)}` }),
    },
    "./AuthProvider": {
      useAuth: () => ({
        ownerCapabilities: { invitationManagement: true },
        status: "authenticated",
        sessionKey: ADMIN_OWNER,
        canManageUsers: true,
        refreshPermissions: async () => {
          refreshCalls += 1;
        },
        requestPrivate: async (_service, reqPath, _sessionKey, options = {}) => {
          requests.push({ path: reqPath, method: options.method ?? "GET", json: options.json });
          if (reqPath.startsWith(`${USER_MANAGEMENT_PATH}/users/`) && options.method === "PUT") {
            const reply = updateResponse(reqPath, options.json);
            return new Response(JSON.stringify(reply.body), {
              status: reply.status,
              headers: { "Content-Type": "application/json" },
            });
          }
          if (reqPath.startsWith(`${USER_MANAGEMENT_PATH}/users`)) {
            return new Response(JSON.stringify(usersResponse(reqPath)), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            });
          }
          return new Response(JSON.stringify({ items: [], nextCursor: null }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        },
      }),
    },
  };
  vm.runInNewContext(code, {
    module,
    exports: module.exports,
    AbortController,
    Response,
    require: (name) => {
      if (!(name in imports)) throw new Error(`Unexpected import: ${name}`);
      return imports[name];
    },
  });
  const Panel = module.exports.default;
  const render = () => {
    activeHooks = outer;
    const wrapper = outer.render(() => Panel({ active: true }));
    if (!wrapper || typeof wrapper.type !== "function") return wrapper;
    activeHooks = inner;
    return inner.render(() => wrapper.type(wrapper.props));
  };
  return {
    render,
    requests,
    getRefreshCalls: () => refreshCalls,
    close: () => {
      inner.close();
      outer.close();
    },
  };
}

function collectText(node) {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(collectText).join(" ");
  return collectText(node.props?.children);
}

test("UserManagementPanel shows all users, hides manage:users:*, supports self unlimited toggle, and handles 409 conflicts", async () => {
  const panel = mountUserManagementPanel();
  panel.render();
  await settle();
  await settle();
  let tree = panel.render();
  const fullText = collectText(tree);
  assert.ok(fullText.includes("owner.admin@gmail.com"));
  assert.ok(fullText.includes("invited.member@gmail.com"));
  assert.ok(fullText.includes("legacy.researcher@corp.example.com"));
  assert.ok(fullText.includes("Pre-invitation"));
  assert.ok(!fullText.includes("manage:users:*"), "manage:users:* must stay hidden");

  const revokeAdminBtn = find(
    tree,
    (node) =>
      node.type === "button" &&
      node.props["aria-label"] ===
        "Revoke unlimited platform Gemini quota from owner.admin@gmail.com",
  );
  assert.ok(revokeAdminBtn, "admin row supports toggling unlimited Gemini quota");
  revokeAdminBtn.props.onClick();
  tree = panel.render();

  const confirmBtn = find(
    tree,
    (node) => node.type === "button" && collectText(node) === "Revoke unlimited Gemini",
  );
  assert.ok(confirmBtn);
  confirmBtn.props.onClick();
  await settle();
  await settle();
  tree = panel.render();

  const putCall = panel.requests.find((req) => req.method === "PUT");
  assert.ok(putCall);
  assert.equal(putCall.path, `${USER_MANAGEMENT_PATH}/users/${ADMIN_OWNER}/permissions`);
  assert.deepEqual({ ...putCall.json }, { expectedRevision: 2, unlimitedGeminiQuota: false });
  assert.equal(
    panel.getRefreshCalls(),
    1,
    "toggling current user refreshes AuthProvider permissions",
  );
  panel.close();

  const conflictPanel = mountUserManagementPanel({
    updateResponse: () => ({ status: 409, body: { detail: "revision_conflict" } }),
  });
  conflictPanel.render();
  await settle();
  await settle();
  let cTree = conflictPanel.render();
  find(
    cTree,
    (node) =>
      node.type === "button" &&
      node.props["aria-label"] ===
        "Grant unlimited platform Gemini quota to invited.member@gmail.com",
  ).props.onClick();
  cTree = conflictPanel.render();
  find(
    cTree,
    (node) => node.type === "button" && collectText(node) === "Grant unlimited Gemini",
  ).props.onClick();
  await settle();
  await settle();
  cTree = conflictPanel.render();
  assert.ok(collectText(cTree).includes("Permissions changed since your last load"));
  assert.ok(
    conflictPanel.requests.some((req) => req.path === `${USER_MANAGEMENT_PATH}/users?refresh=true`),
  );
  conflictPanel.close();
});

test("geminiTrial.unlimited is accepted by DTO validators and bypasses exhausted quota blockers", () => {
  const connectionSummary = compile("../lib/connection-summary.ts");
  const serverTransport = compile(
    "../lib/server/owner-transport.ts",
    { "server-only": {}, jose: {} },
    { process: { env: {} } },
  );
  const taskCenterOwner = compile("../lib/server/task-center-owner.ts", {
    "server-only": {},
    "./owner-transport": serverTransport,
    "../display-name-contract": compile("../lib/display-name-contract.ts"),
    "../persistent-owner-routes": compile("../lib/persistent-owner-routes.ts"),
  });
  const helpers = compile("../lib/task-execution-helpers.ts");

  const baseTrial = {
    enabled: true,
    month: "2026-12",
    model: "gemini-2.5-flash",
    userLimit: 5,
    userUsed: 5,
    globalLimit: 60,
    globalUsed: 60,
    remainingRuns: 0,
    exhausted: true,
    globalExhausted: true,
  };
  const unlimitedTrial = { ...baseTrial, unlimited: true };
  const standardTrial = { ...baseTrial, unlimited: false };

  assert.equal(connectionSummary.isGeminiTrialQuota(baseTrial), true);
  assert.equal(connectionSummary.isGeminiTrialQuota(unlimitedTrial), true);
  assert.equal(connectionSummary.isGeminiTrialQuota(standardTrial), true);
  assert.equal(connectionSummary.isGeminiTrialQuota({ ...baseTrial, unlimited: "yes" }), false);
  assert.equal(
    connectionSummary.isGeminiTrialQuota({ ...baseTrial, unlimited: true, extra: 1 }),
    false,
  );

  assert.equal(taskCenterOwner.trialQuotaResponse(baseTrial), true);
  assert.equal(taskCenterOwner.trialQuotaResponse(unlimitedTrial), true);
  assert.equal(taskCenterOwner.trialQuotaResponse({ ...baseTrial, unlimited: 1 }), false);

  const trialOnlyGroup = {
    provider: "gemini",
    current: null,
    tracks: {
      mcp: false,
      apiKey: false,
      platformTrial: true,
      hasTokenSealedKeys: false,
      hasServerSealedKeys: false,
    },
    preferredRoute: "platform_trial",
  };

  assert.equal(helpers.isGeminiTrialUnlimited(unlimitedTrial), true);
  assert.equal(helpers.effectiveGeminiTrialRemaining(unlimitedTrial), Number.MAX_SAFE_INTEGER);
  assert.equal(
    helpers.isGeminiTrialBlocked("gemini", "platform_trial", trialOnlyGroup, unlimitedTrial),
    false,
  );
  assert.equal(
    helpers.defaultExecutionRoute(
      { ...trialOnlyGroup, tracks: { ...trialOnlyGroup.tracks, apiKey: true } },
      unlimitedTrial,
    ),
    "platform_trial",
  );
  assert.equal(
    helpers.resolveWakeCapability("gemini", "platform_trial", trialOnlyGroup, null, unlimitedTrial),
    "auto_wake",
  );

  assert.equal(helpers.isGeminiTrialUnlimited(standardTrial), false);
  assert.equal(helpers.effectiveGeminiTrialRemaining(standardTrial), 0);
  assert.equal(
    helpers.isGeminiTrialBlocked("gemini", "platform_trial", trialOnlyGroup, standardTrial),
    true,
  );

  const readiness = helpers.computeExecutorReadiness({
    currentAssignments: [
      {
        assignment: {
          assignmentId: "assign_gemini",
          provider: "gemini",
          executionRoute: "platform_trial",
          taskVersion: 1,
          executionEpoch: 1,
          ruleVersion: 1,
          assignmentVersion: 1,
          credential: { connectionId: "conn_gemini" },
        },
      },
    ],
    scheduled: false,
    groupByProvider: { gemini: trialOnlyGroup },
    geminiTrial: unlimitedTrial,
  });
  assert.equal(readiness[0].tone, "positive");
  assert.equal(readiness[0].autoWake, true);
  assert.equal(readiness[0].trialUnlimited, true);
});
