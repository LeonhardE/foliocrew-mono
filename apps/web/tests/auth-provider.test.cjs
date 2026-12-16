const recoveryRoutes = require("./resource-library-helpers.cjs").compile(
  "../lib/user-recovery-route.ts",
);
const cacheContracts = require("./resource-library-helpers.cjs").compile(
  "../lib/workspace-cache.ts",
);
const currencyContracts = require("./resource-library-helpers.cjs").compile(
  "../lib/currency-preferences.ts",
);
const languageContracts = require("./resource-library-helpers.cjs").compile(
  "../lib/language-preferences.ts",
);
const fxContracts = require("./resource-library-helpers.cjs").compile("../lib/fx-follows.ts", {
  "./currency-preferences": currencyContracts,
});
const { FxFollowStore } = require("./resource-library-helpers.cjs").compile(
  "../lib/fx-follows-store.ts",
  { "./fx-follows": fxContracts },
  { setTimeout, clearTimeout },
);
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { transformSync } = require("next/dist/build/swc");
const { contracts: resourceContracts } = require("./resource-library-helpers.cjs");
const {
  contracts: connectionContracts,
  compile: compileAgent,
} = require("./agent-connections-helpers.cjs");
const persistentRoutes = compileAgent("../lib/persistent-owner-routes.ts");
const nativeBridgeCommands = compileAgent("../lib/native-owner-bridge.ts", {
  "./agent-connections": connectionContracts,
});

// Exercise the actual provider's asynchronous SDK/API boundary without a browser or
// an extra test framework. React rendering and Firebase are isolated at imports.
const source = readFileSync(path.join(__dirname, "../components/AuthProvider.tsx"), "utf8");
const { code } = transformSync(source, {
  filename: "AuthProvider.tsx",
  jsc: {
    parser: { syntax: "typescript", tsx: true },
    target: "es2022",
    transform: { react: { runtime: "automatic" } },
  },
  module: { type: "commonjs" },
});

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function user(uid) {
  return { uid, getIdToken: async () => `test-token-${uid}` };
}

function profileResponse(uid) {
  return {
    ok: true,
    status: 200,
    json: async () => ({ uid, email: `${uid}@example.com`, displayName: uid, photoURL: null }),
  };
}

async function settle() {
  await new Promise((resolve) => setImmediate(resolve));
}

function configResponse(portfolio = true, agentHub = false, headers = {}) {
  return new Response(JSON.stringify({ schemaVersion: 1, flags: { portfolio, agentHub } }), {
    headers: { "Content-Type": "application/json", ...headers },
  });
}

function permissionsResponse(permissions = [], ownerSubject = "0".repeat(64), revision = 0) {
  return {
    ok: true,
    status: 200,
    json: async () => ({ ownerSubject, permissions, revision }),
  };
}

function mountProvider({
  logout = async () => {},
  login = async () => {},
  fetchProfile = async () => profileResponse("a"),
  fetchOwnerConfig = async () => configResponse(),
  fetchPermissions = async () => permissionsResponse(),
  env = {},
  hostname = "folioview.example.test",
  browser = true,
  flushInitialEffects = true,
  fetchLinkConfig = async () => ({
    schemaVersion: 1,
    enabled: true,
    hubOrigin: "https://agent-hub-api-123456789.northamerica-northeast2.run.app",
  }),
} = {}) {
  let observer;
  let observerError;
  let index = 0;
  let dirty = false;
  let mounted = true;
  const effects = [];
  const cells = [];
  const requests = [];
  const configRequests = [];
  const permissionRequests = [];
  const timers = new Map();
  let timerId = 0;
  const auth = { currentUser: null };
  const changed = (before, after) =>
    !before || after.some((value, position) => value !== before[position]);
  const react = {
    createContext: () => ({ Provider: "provider" }),
    useState: (initial) => {
      const slot = index++;
      cells[slot] ??= { state: typeof initial === "function" ? initial() : initial };
      return [
        cells[slot].state,
        (next) => {
          const value = typeof next === "function" ? next(cells[slot].state) : next;
          dirty ||= !Object.is(cells[slot].state, value);
          cells[slot].state = value;
        },
      ];
    },
    useRef: (current) => {
      const slot = index++;
      cells[slot] ??= { current };
      return cells[slot];
    },
    useCallback: (callback, dependencies) => {
      const slot = index++;
      if (!cells[slot] || changed(cells[slot].dependencies, dependencies))
        cells[slot] = { value: callback, dependencies };
      return cells[slot].value;
    },
    useMemo: (callback, dependencies) => {
      const slot = index++;
      if (!cells[slot] || changed(cells[slot].dependencies, dependencies))
        cells[slot] = { value: callback(), dependencies };
      return cells[slot].value;
    },
    useEffect: (effect, dependencies) => {
      const slot = index++;
      if (!cells[slot] || changed(cells[slot].dependencies, dependencies)) {
        cells[slot] = { dependencies, cleanup: cells[slot]?.cleanup };
        effects.push({ slot, effect, dependencies });
      }
    },
  };
  const firebase = {
    onIdTokenChanged: (_auth, next, error) => {
      observer = next;
      observerError = error;
      return () => {};
    },
    signOut: logout,
    signInWithPopup: login,
    GoogleAuthProvider: class {
      setCustomParameters() {}
    },
  };
  const module = { exports: {} };
  const imports = {
    "@/lib/currency-preferences": currencyContracts,
    "@/lib/language-preferences": languageContracts,
    "@/lib/account-preference-reads": require("./resource-library-helpers.cjs").compile(
      "../lib/account-preference-reads.ts",
      { "./workspace-cache": cacheContracts },
      { setTimeout, clearTimeout },
    ),
    "@/lib/fx-follows": fxContracts,
    react,
    "react/jsx-runtime": { jsx: (type, props) => ({ type, props }) },
    "firebase/auth": firebase,
    "@/lib/firebase-client": { getBrowserAuth: () => auth },
    "@/lib/resource-library": resourceContracts,
    "@/lib/agent-link": { loadAgentLinkConfiguration: fetchLinkConfig },
    "@/lib/persistent-owner-routes": persistentRoutes,
    "@/lib/user-recovery-route": recoveryRoutes,
    "@/lib/workspace-invitations": require("./resource-library-helpers.cjs").compile(
      "../lib/workspace-invitations.ts",
    ),
    "@/lib/user-management": require("./resource-library-helpers.cjs").compile(
      "../lib/user-management.ts",
    ),
    "@/lib/holdings-view": require("./holdings-view-helpers.cjs"),
    "@/lib/holdings-history": require("./holdings-history-helpers.cjs"),
    "@/lib/task-detail-read": require("./task-overview-helpers.cjs").detail,
    "@/lib/task-overview-request": require("./task-overview-helpers.cjs").request,
    "@/lib/native-owner-bridge": {
      validateNativeCommand: nativeBridgeCommands.validateNativeCommand,
      verifiedNativeBridge: (bridge) =>
        bridge?.testVerifiedNativeBridge === true && bridge.isLive(),
    },
  };
  vm.runInNewContext(code, {
    module,
    exports: module.exports,
    require: (name) => {
      if (name === "@/lib/workspace-cache") return cacheContracts;
      if (!(name in imports)) throw new Error(`Unexpected test import ${name}`);
      return imports[name];
    },
    process: { env },
    AbortController,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    window: browser
      ? {
          location: { hostname },
          setTimeout: (callback, milliseconds) => {
            timers.set(++timerId, { callback, milliseconds });
            return timerId;
          },
          clearTimeout: (id) => timers.delete(id),
        }
      : undefined,
    fetch: (...args) => {
      if (args[0] === "/api/private/owner-config") {
        configRequests.push(args);
        return fetchOwnerConfig(...args);
      }
      if (typeof args[0] === "string" && args[0].endsWith("/api/v1/permissions/me")) {
        permissionRequests.push(args);
        return fetchPermissions(...args);
      }
      requests.push(args);
      return fetchProfile(...args);
    },
  });
  function render({ flushEffects = true } = {}) {
    assert.equal(mounted, true);
    let tree;
    do {
      dirty = false;
      index = 0;
      tree = module.exports.AuthProvider({ children: null });
      if (flushEffects)
        for (const { slot, effect, dependencies } of effects.splice(0)) {
          cells[slot]?.cleanup?.();
          cells[slot] = { dependencies, cleanup: effect() };
        }
    } while (flushEffects && dirty);
    return tree.props.value;
  }
  const initial = render({ flushEffects: flushInitialEffects });
  return {
    initial,
    get actions() {
      return render();
    },
    auth,
    requests,
    configRequests,
    permissionRequests,
    state: render,
    emitUser: (next) => {
      auth.currentUser = next;
      observer(next);
    },
    emitError: () => observerError(new Error("Observer unavailable")),
    expireConfig: () => {
      const timer = [...timers.values()].find((item) => item.milliseconds === 5_000);
      assert.ok(timer, "owner config timeout exists");
      timer.callback();
    },
    expireVerification: () => {
      const timer = [...timers.values()].find((item) => item.milliseconds === 15_000);
      assert.ok(timer, "account verification timeout exists");
      timer.callback();
    },
    unmount: () => {
      mounted = false;
      cells.forEach((cell) => cell.cleanup?.());
    },
  };
}

test("the signup callback reports an invitation denial with a fixed message before a session exists", async () => {
  for (const [enabled, blockingMessage, expected] of [
    [
      "1",
      "WORKSPACE_INVITATION_REQUIRED",
      "Your Google account needs an invitation to access the workspace.",
    ],
    [
      "1",
      "WORKSPACE_ADMISSION_UNAVAILABLE",
      "Google sign-in is temporarily unavailable. You can continue browsing.",
    ],
    [
      "0",
      "WORKSPACE_INVITATION_REQUIRED",
      "Google sign-in is temporarily unavailable. You can continue browsing.",
    ],
  ]) {
    const mounted = mountProvider({
      fetchOwnerConfig: async () =>
        configResponse(false, false, {
          "X-Foliocrew-Workspace-Invitation": enabled === "1" ? "required" : "off",
        }),
      login: async () => {
        throw {
          code: "auth/internal-error",
          message: `Firebase: Error. ${blockingMessage} (auth/internal-error).`,
        };
      },
    });
    await settle();
    await mounted.actions.signIn();
    assert.equal(mounted.state().error, expected);
    assert.equal(mounted.state().sessionKey, null);
    assert.equal(mounted.requests.length, 0);
    mounted.unmount();
  }
});

test("the existing owner configuration request carries the invitation switches", async () => {
  const config = deferred();
  const h = mountProvider({ fetchOwnerConfig: () => config.promise });
  assert.equal(h.initial.privateWorkspaceAvailable, false);
  h.emitUser(null);
  assert.equal(h.state().privateWorkspaceAvailable, false);
  config.resolve(
    configResponse(false, false, {
      "X-Foliocrew-Workspace-Invitation": "required",
      "X-Foliocrew-Invitation-Management": "enabled",
    }),
  );
  await settle();
  assert.equal(h.state().privateWorkspaceAvailable, false);
  assert.equal(h.actions.ownerCapabilities.invitationManagement, true);
  assert.equal(h.requests.length, 0);
  h.emitUser({ uid: "a", getIdToken: async () => "test-token" });
  await settle();
  assert.equal(h.state().privateWorkspaceAvailable, true);
  assert.equal(h.configRequests.length, 1);
  h.unmount();
});

test("loopback capability markup inputs match SSR and the first client render before mount", async () => {
  for (const hostname of ["localhost", "127.0.0.1"]) {
    const env = {
      NODE_ENV: "development",
      NEXT_PUBLIC_PORTFOLIO_API_BASE_URL: "http://127.0.0.1:8770",
      NEXT_PUBLIC_AGENT_HUB_API_BASE_URL: "http://localhost:8769",
    };
    const server = mountProvider({ env, hostname, browser: false, flushInitialEffects: false });
    const client = mountProvider({ env, hostname, flushInitialEffects: false });
    for (const context of [server.initial, client.initial]) {
      assert.equal(context.status, "loading");
      assert.equal(context.profile, null);
      assert.equal(context.ownerConfigStatus, "loading");
      assert.equal(context.portfolioConfigured, false);
      assert.equal(context.agentHubConfigured, false);
    }
    assert.equal(server.configRequests.length, 0);
    assert.equal(client.configRequests.length, 0);
    // After hydration commits, the existing explicit loopback mode still works.
    const mounted = client.state();
    assert.equal(mounted.portfolioConfigured, true);
    assert.equal(mounted.agentHubConfigured, true);
    assert.equal(client.configRequests.length, 1);
    await settle();
    assert.equal(client.state().portfolioConfigured, true);
    assert.equal(client.state().agentHubConfigured, true);
    server.unmount();
    client.unmount();
  }
});

test("mounting alone cannot enable development capabilities on production or public-host pages", async () => {
  for (const [NODE_ENV, hostname] of [
    ["production", "localhost"],
    ["development", "folioview.example.test"],
  ]) {
    const env = {
      NODE_ENV,
      NEXT_PUBLIC_PORTFOLIO_API_BASE_URL: "http://localhost:8770",
      NEXT_PUBLIC_AGENT_HUB_API_BASE_URL: "http://localhost:8769",
    };
    const h = mountProvider({
      env,
      hostname,
      flushInitialEffects: false,
      fetchOwnerConfig: async () => configResponse(false, false),
    });
    assert.equal(h.initial.portfolioConfigured, false);
    assert.equal(h.initial.agentHubConfigured, false);
    assert.equal(h.state().portfolioConfigured, false);
    assert.equal(h.state().agentHubConfigured, false);
    await settle();
    assert.equal(h.state().ownerConfigStatus, "ready");
    assert.equal(h.state().portfolioConfigured, false);
    assert.equal(h.state().agentHubConfigured, false);
    h.unmount();
  }
});

test("a token refresh cannot restore an identity while sign-out is pending", async () => {
  const logout = deferred();
  const harness = mountProvider({ logout: () => logout.promise });
  const account = user("a");
  harness.emitUser(account);
  await settle();
  assert.equal(harness.state().profile.uid, "a");

  const signingOut = harness.actions.signOut();
  assert.equal(harness.state().profile, null);
  harness.emitUser(account);
  harness.emitError();
  await settle();
  assert.equal(harness.requests.length, 1);
  assert.equal(harness.state().status, "signing-out");
  assert.equal(harness.state().profile, null);

  harness.emitUser(null);
  assert.equal(harness.state().status, "anonymous");
  logout.resolve();
  await signingOut;
  assert.equal(harness.state().profile, null);

  harness.emitUser(account);
  await settle();
  assert.equal(harness.state().profile.uid, "a");
  assert.equal(harness.requests.length, 2);
});

test("a delayed response from a previous account cannot replace the current account", async () => {
  const first = deferred();
  const second = deferred();
  const responses = [first, second];
  const harness = mountProvider({ fetchProfile: () => responses.shift().promise });
  harness.emitUser(user("a"));
  await settle();
  assert.equal(harness.state().profile, null);
  harness.emitUser(user("b"));
  await settle();
  second.resolve(profileResponse("b"));
  await settle();
  assert.equal(harness.state().profile.uid, "b");

  // Deliberately allow a response despite abort, as can happen during body parsing.
  first.resolve(profileResponse("a"));
  await settle();
  assert.equal(harness.state().profile.uid, "b");
  assert.equal(harness.requests[0][1].signal.aborted, true);
});

test("automatic token refresh keeps the owner session while reverifying with fresh credentials", async () => {
  const refresh = deferred();
  let token = "test-token-a-initial";
  let profiles = 0;
  const account = { uid: "a", getIdToken: async () => token };
  const h = mountProvider({
    fetchProfile: async (url) => {
      if (url.endsWith("/api/v1/me"))
        return ++profiles === 1 ? profileResponse("a") : refresh.promise;
      return new Response("[]");
    },
  });
  h.emitUser(account);
  await settle();
  const original = h.state();
  token = "test-token-a-refreshed";
  h.emitUser(account);
  assert.equal(h.state().status, "authenticated");
  assert.equal(h.state().sessionKey, original.sessionKey);
  assert.equal(h.state().profile, original.profile);
  await settle();
  assert.equal(h.requests[1][1].headers.Authorization, "Bearer test-token-a-refreshed");
  await h.actions.requestPrivate("user", "/api/v1/watchlist", original.sessionKey);
  assert.equal(h.requests[2][1].headers.Authorization, "Bearer test-token-a-refreshed");
  refresh.resolve(profileResponse("a"));
  await settle();
  assert.equal(h.state().sessionKey, original.sessionKey);
  assert.equal(h.state().status, "authenticated");
  h.unmount();
});

test("a refresh emitted inside SDK token retrieval does not cancel the original private request", async () => {
  let rotate = false;
  let token = "initial";
  const h = mountProvider({
    fetchProfile: async (url) =>
      url.endsWith("/api/v1/me") ? profileResponse("a") : new Response("[]"),
  });
  const account = {
    uid: "a",
    getIdToken: async () => {
      if (rotate) {
        rotate = false;
        token = "fresh";
        h.emitUser(account);
      }
      return "test-token-a-" + token;
    },
  };
  h.emitUser(account);
  await settle();
  const key = h.actions.sessionKey;
  rotate = true;
  const response = await h.actions.requestPrivate("user", "/api/v1/watchlist", key);
  await settle();
  assert.equal(response.status, 200);
  assert.equal(h.state().sessionKey, key);
  const request = h.requests.find(([url]) => url.endsWith("/api/v1/watchlist"));
  assert.equal(request[1].headers.Authorization, "Bearer test-token-a-fresh");
  h.unmount();
});

test("a replacement SDK user with the same uid must verify again and fences the previous session", async () => {
  const replacement = deferred();
  let profiles = 0;
  const h = mountProvider({
    fetchProfile: async () => (++profiles === 1 ? profileResponse("a") : replacement.promise),
  });
  h.emitUser(user("a"));
  await settle();
  const key = h.actions.sessionKey;
  h.emitUser(user("a"));
  assert.equal(h.state().sessionKey, null);
  assert.equal(h.state().profile, null);
  await assert.rejects(h.actions.requestPrivate("user", "/api/v1/watchlist", key), {
    name: "SessionChangedError",
  });
  replacement.resolve(profileResponse("a"));
  await settle();
  assert.notEqual(h.state().sessionKey, key);
  h.unmount();
});

for (const failure of ["rejected", "wrong-owner", "network", "timeout"])
  test(`automatic refresh verification failure (${failure}) clears the retained session`, async () => {
    const refresh = deferred();
    let profiles = 0;
    const h = mountProvider({
      fetchProfile: async () => (++profiles === 1 ? profileResponse("a") : refresh.promise),
    });
    const account = user("a");
    h.emitUser(account);
    await settle();
    const key = h.actions.sessionKey;
    h.emitUser(account);
    await settle();
    assert.equal(h.state().sessionKey, key);
    if (failure === "timeout") h.expireVerification();
    else if (failure === "network") refresh.reject(new TypeError("Network unavailable"));
    else
      refresh.resolve(
        failure === "wrong-owner" ? profileResponse("b") : { ok: false, status: 401 },
      );
    await settle();
    assert.equal(h.state().status, "error");
    assert.equal(h.state().sessionKey, null);
    assert.equal(h.state().profile, null);
    await assert.rejects(h.actions.requestPrivate("user", "/api/v1/watchlist", key), {
      name: "SessionChangedError",
    });
    // Even a transport that ignores cancellation cannot restore timed-out access.
    if (failure === "timeout") {
      refresh.resolve(profileResponse("a"));
      await settle();
      assert.equal(h.state().sessionKey, null);
    }
    h.unmount();
  });

test("a late successful refresh cannot restore a session rejected by a private API", async () => {
  const refresh = deferred();
  let profiles = 0;
  const h = mountProvider({
    fetchProfile: async (url) => {
      if (url.endsWith("/api/v1/me"))
        return ++profiles === 1 ? profileResponse("a") : refresh.promise;
      return { ok: false, status: 401 };
    },
  });
  const account = user("a");
  h.emitUser(account);
  await settle();
  const key = h.actions.sessionKey;
  h.emitUser(account);
  await settle();
  await assert.rejects(h.actions.requestPrivate("user", "/api/v1/watchlist", key), {
    name: "SessionChangedError",
  });
  refresh.resolve(profileResponse("a"));
  await settle();
  assert.equal(h.state().sessionKey, null);
  assert.equal(h.state().status, "error");
  h.unmount();
});

test("an explicit account retry revalidates and replaces even the same SDK user's session", async () => {
  const forced = [];
  const account = {
    uid: "a",
    getIdToken: async (force) => {
      forced.push(force);
      return "test-token-a";
    },
  };
  const h = mountProvider();
  h.emitUser(account);
  await settle();
  const key = h.actions.sessionKey;
  const retry = h.actions.retry();
  assert.equal(h.state().sessionKey, null);
  await retry;
  assert.equal(forced.at(-1), true);
  assert.notEqual(h.state().sessionKey, key);
  assert.equal(h.state().status, "authenticated");
  h.unmount();
});

test("same-owner token refresh preserves an in-flight consent bridge response", async () => {
  const response = deferred();
  let sends = 0;
  const h = mountProvider({ fetchOwnerConfig: async () => configResponse(true, true) });
  const account = user("a");
  h.emitUser(account);
  await settle();
  const key = h.actions.sessionKey;
  const pending = h.actions.requestNativeAccount(
    {
      testVerifiedNativeBridge: true,
      hubOrigin: "https://agent-hub-api-123456789.northamerica-northeast2.run.app",
      isLive: () => true,
      request: async () => {
        sends++;
        return response.promise;
      },
    },
    "pending",
    { contractVersion: "folioview.agent-workspace.v2.0" },
    key,
  );
  await settle();
  assert.equal(sends, 1);
  h.emitUser(account);
  await settle();
  response.resolve({ recorded: true });
  assert.equal((await pending).recorded, true);
  assert.equal(h.state().sessionKey, key);
  h.unmount();
});

test("failed sign-out keeps identity hidden and retries the SDK's current account", async () => {
  const harness = mountProvider({
    logout: async () => {
      throw new Error("Sign-out failed");
    },
    fetchProfile: async (_url, options) =>
      profileResponse(options.headers.Authorization.endsWith("-b") ? "b" : "a"),
  });
  harness.emitUser(user("a"));
  await settle();
  let refreshed = false;
  harness.auth.currentUser = {
    uid: "b",
    getIdToken: async (forceRefresh) => {
      refreshed = forceRefresh;
      return "test-token-b";
    },
  };
  await harness.actions.signOut();
  assert.equal(harness.state().status, "error");
  assert.equal(harness.state().profile, null);

  await harness.actions.retry();
  assert.equal(refreshed, true);
  assert.equal(harness.state().profile.uid, "b");
});

test("private requests use a fresh SDK token, fixed API route, and no credential storage", async () => {
  let tokens = 0;
  const account = { uid: "a", getIdToken: async () => `fresh-token-${++tokens}` };
  const harness = mountProvider();
  harness.emitUser(account);
  await settle();
  await harness.actions.requestPrivate("user", "/api/v1/watchlist/NFLX", "a:1", { method: "PUT" });
  assert.equal(tokens, 2);
  const [url, options] = harness.requests[1];
  assert.match(url, /\/api\/v1\/watchlist\/NFLX$/);
  assert.equal(options.headers.Authorization, "Bearer fresh-token-2");
  assert.equal(options.method, "PUT");
  assert.equal(options.credentials, "omit");
  assert.equal(options.cache, "no-store");
  await assert.rejects(
    harness.actions.requestPrivate("user", "https://example.com/api/v1/watchlist", "a:1"),
    /Invalid private API path/,
  );
  assert.equal(harness.requests.length, 2);
});

test("watchlist revisions opt in with one exact query on the User route", async () => {
  const h = mountProvider();
  h.emitUser(user("a"));
  await settle();
  for (const [method, path] of [
    ["GET", "/api/v1/watchlist?includeRevision=true"],
    ["PUT", "/api/v1/watchlist/BRK.B?includeRevision=true"],
    ["DELETE", "/api/v1/watchlist/BRK.B?includeRevision=true"],
  ]) {
    await h.actions.requestPrivate("user", path, "a:1", { method });
    const [url, request] = h.requests.at(-1);
    assert.ok(url.endsWith(path));
    assert.equal(request.method, method);
  }
  for (const [service, path] of [
    ["user", "/api/v1/watchlist?includeRevision=false"],
    ["user", "/api/v1/watchlist?includeRevision=true&other=true"],
    ["user", "/api/v1/watchlist?includeRevision=true#different"],
    ["user", "/api/v1/watchlist/NFLX?includeRevision=true&includeRevision=true"],
    ["config", "/api/v1/watchlist?includeRevision=true"],
  ])
    await assert.rejects(
      h.actions.requestPrivate(service, path, "a:1"),
      /Invalid private API path/,
    );
  assert.equal(h.requests.length, 4);
  h.unmount();
});

test("manual quote refresh sends the workspace token only to the admitted Market route", async () => {
  const market = "https://market-api-630815932903.northamerica-northeast2.run.app";
  const route = "/api/valuation/quotes/manual";
  const json = { instruments: [{ symbol: "AAPL", market: "XNAS", currency: "USD" }] };
  for (const origin of [market, "https://other.example.com"]) {
    const harness = mountProvider({
      env: {
        NEXT_PUBLIC_API_BASE_URL: origin,
        NEXT_PUBLIC_USER_API_BASE_URL: "https://user.example.com",
        NODE_ENV: "production",
      },
    });
    harness.emitUser(user("a"));
    await settle();
    const load = (path, body = json) =>
      harness.actions.requestPrivate("market", path, "a:1", { method: "POST", json: body });
    await assert.rejects(load("/api/valuation/quotes"), /Invalid private API path/);
    await assert.rejects(
      load(route, { ...json, private: "canary" }),
      /Invalid private API request/,
    );
    assert.equal(harness.requests.length, 1);
    if (origin !== market) {
      await assert.rejects(load(route), /not configured/);
      assert.equal(harness.requests.length, 1);
      continue;
    }
    await load(route);
    const [url, options] = harness.requests.at(-1);
    assert.equal(url, market + route);
    assert.equal(options.headers.Authorization, "Bearer test-token-a");
    assert.deepEqual(JSON.parse(options.body), json);
    assert.equal(options.credentials, "omit");
    assert.equal(options.redirect, "error");
    const twelve = {
      instruments: Array.from({ length: 12 }, (_, idx) => ({
        symbol: `SYM${idx}`,
        market: "XNAS",
        currency: "USD",
      })),
    };
    await load(route, twelve);
    assert.equal(JSON.parse(harness.requests.at(-1)[1].body).instruments.length, 12);
    await assert.rejects(
      load(route, {
        instruments: [...twelve.instruments, { symbol: "SYM12", market: "XNAS", currency: "USD" }],
      }),
      /Invalid private API request/,
    );
  }
});

test("manual market requests use the signed-in transport only for bounded snapshot commands", async () => {
  const market = "https://market-api-630815932903.northamerica-northeast2.run.app";
  const harness = mountProvider({
    env: {
      NEXT_PUBLIC_API_BASE_URL: market,
      NEXT_PUBLIC_USER_API_BASE_URL: "https://user.example.com",
      NODE_ENV: "production",
    },
  });
  harness.emitUser(user("a"));
  await settle();
  const path = "/api/stocks/refresh";
  const load = (json, route = path) =>
    harness.actions.requestPrivate("market", route, "a:1", { method: "POST", json });
  await assert.rejects(load({ kind: "overview" }, "/api/stocks"), /Invalid private API path/);
  await assert.rejects(
    load({ kind: "overview", private: "canary" }),
    /Invalid private API request/,
  );
  await assert.rejects(
    load({ kind: "candles", symbol: "AAPL", range: "all" }),
    /Invalid private API request/,
  );
  for (const command of [{ kind: "overview" }, { kind: "candles", symbol: "AAPL", range: "1d" }]) {
    await load(command);
    const [url, options] = harness.requests.at(-1);
    assert.equal(url, market + path);
    assert.deepEqual(JSON.parse(options.body), command);
    assert.equal(options.headers.Authorization, "Bearer test-token-a");
  }
  assert.equal(harness.requests.length, 3);
});

test("private User recovery reads use only the same-origin POST proxy", async () => {
  const harness = mountProvider({
    env: { NEXT_PUBLIC_USER_API_BASE_URL: "https://user.example.test" },
  });
  harness.emitUser(user("a"));
  await settle();
  const path = "/api/v3/private-resources/vaults/vault_A/recovery-evidence";
  const json = {
    contractVersion: "folioview.agent-workspace.v2.0",
    profile: recoveryRoutes.RECOVERY_PROFILE,
    ownerSubject: "a".repeat(64),
    vaultId: "vault_A",
    nonce: "a".repeat(22),
    deviceId: "device_A",
    deviceSigningKeyId: "a".repeat(43),
    deviceEncryptionKeyId: "b".repeat(43),
  };
  for (const options of [
    { method: "GET", json },
    { method: "POST", json: { ...json, vaultId: "vault_B" } },
    { method: "POST", json, headers: { "X-FolioView-Proxy-Authorization": "synthetic" } },
  ]) {
    await assert.rejects(harness.actions.requestPrivate("user", path, "a:1", options));
  }
  await assert.rejects(
    harness.actions.requestPrivate("user", path + "?x=1", "a:1", { method: "POST", json }),
  );
  const response = await harness.actions.requestPrivate("user", path, "a:1", {
    method: "POST",
    json,
  });
  assert.equal(response.status, 200);
  assert.equal(harness.requests.at(-1)[0], recoveryRoutes.USER_RECOVERY_PROXY + path);
  assert.equal(harness.requests.at(-1)[1].headers.Authorization, "Bearer test-token-a");
  assert.equal(harness.requests.at(-1)[1].redirect, "error");
  assert.equal(harness.requests.at(-1)[1].cache, "no-store");
});

test("profile, watchlist and preferences use only their configured service origins", async () => {
  const harness = mountProvider({
    env: {
      NEXT_PUBLIC_API_BASE_URL: "https://market.example.com",
      NEXT_PUBLIC_USER_API_BASE_URL: "https://user.example.com",
      NEXT_PUBLIC_CONFIG_API_BASE_URL: "https://config.example.com",
    },
  });
  harness.emitUser(user("a"));
  await settle();
  await harness.actions.requestPrivate("user", "/api/v1/watchlist", "a:1");
  await harness.actions.requestPrivate("config", "/api/v1/preferences", "a:1");
  assert.deepEqual(
    harness.requests.map(([url]) => url),
    [
      "https://user.example.com/api/v1/me",
      "https://user.example.com/api/v1/watchlist",
      "https://config.example.com/api/v1/preferences",
    ],
  );
  assert.ok(
    harness.requests.every(
      ([, options]) =>
        options.cache === "no-store" &&
        options.credentials === "omit" &&
        options.headers.Authorization === "Bearer test-token-a",
    ),
  );
});

test("each omitted service origin independently retains the legacy API during migration", async () => {
  for (const [env, userOrigin, configOrigin] of [
    [{}, "http://localhost:8000", "http://localhost:8000"],
    [
      {
        NEXT_PUBLIC_API_BASE_URL: "https://legacy.example.com",
        NEXT_PUBLIC_USER_API_BASE_URL: "",
        NEXT_PUBLIC_CONFIG_API_BASE_URL: "",
      },
      "https://legacy.example.com",
      "https://legacy.example.com",
    ],
    [
      {
        NEXT_PUBLIC_API_BASE_URL: "https://legacy.example.com",
        NEXT_PUBLIC_USER_API_BASE_URL: "https://user.example.com",
      },
      "https://user.example.com",
      "https://legacy.example.com",
    ],
    [
      {
        NEXT_PUBLIC_API_BASE_URL: "https://legacy.example.com",
        NEXT_PUBLIC_CONFIG_API_BASE_URL: "https://config.example.com",
      },
      "https://legacy.example.com",
      "https://config.example.com",
    ],
  ]) {
    const harness = mountProvider({ env });
    harness.emitUser(user("a"));
    await settle();
    await harness.actions.requestPrivate("user", "/api/v1/watchlist", "a:1");
    await harness.actions.requestPrivate("config", "/api/v1/preferences", "a:1");
    assert.deepEqual(
      harness.requests.map(([url]) => url),
      [
        `${userOrigin}/api/v1/me`,
        `${userOrigin}/api/v1/watchlist`,
        `${configOrigin}/api/v1/preferences`,
      ],
    );
  }
});

test("a private route cannot send a token to another domain's service", async () => {
  let tokens = 0;
  const harness = mountProvider();
  harness.emitUser({ uid: "a", getIdToken: async () => `token-${++tokens}` });
  await settle();
  for (const [service, path] of [
    ["user", "/api/v1/preferences"],
    ["config", "/api/v1/watchlist"],
    ["config", "/api/v1/watchlist/AAPL"],
    ["market", "/api/v1/watchlist"],
    ["config", "/api/v1/me"],
    ["user", "//other.example.com/api/v1/watchlist"],
  ]) {
    await assert.rejects(
      harness.actions.requestPrivate(service, path, "a:1"),
      /Invalid private API path/,
    );
  }
  assert.equal(tokens, 1);
  assert.equal(harness.requests.length, 1);
});

test("service failures never retry a token or write against the legacy API", async () => {
  for (const failWith of [
    () => ({ ok: false, status: 503 }),
    () => {
      throw new TypeError("Network unavailable");
    },
  ]) {
    const harness = mountProvider({
      env: {
        NEXT_PUBLIC_API_BASE_URL: "https://legacy.example.com",
        NEXT_PUBLIC_USER_API_BASE_URL: "https://user.example.com",
        NEXT_PUBLIC_CONFIG_API_BASE_URL: "https://config.example.com",
      },
      fetchProfile: async (url) => (url.endsWith("/api/v1/me") ? profileResponse("a") : failWith()),
    });
    harness.emitUser(user("a"));
    await settle();
    const requests = [
      harness.actions.requestPrivate("user", "/api/v1/watchlist/AAPL", "a:1", {
        method: "PUT",
      }),
      harness.actions.requestPrivate("config", "/api/v1/preferences", "a:1", {
        method: "PUT",
        json: { theme: "light", language: "en", defaultChartRange: "1m", expectedVersion: 0 },
      }),
    ];
    const results = await Promise.allSettled(requests);
    assert.ok(
      results.every((result) => result.status === "rejected" || result.value.status === 503),
    );
    assert.equal(harness.requests.length, 3);
    assert.ok(harness.requests.every(([url]) => !url.startsWith("https://legacy.example.com")));
    assert.equal(harness.state().profile.uid, "a");
  }
});

test("switching account while a private token is pending cannot send the previous token", async () => {
  const token = deferred();
  let attempts = 0;
  const harness = mountProvider({
    fetchProfile: async (_url, options) =>
      profileResponse(options.headers.Authorization.endsWith("-b") ? "b" : "a"),
  });
  harness.emitUser({
    uid: "a",
    getIdToken: () => (++attempts === 1 ? Promise.resolve("test-token-a") : token.promise),
  });
  await settle();
  const pending = harness.actions.requestPrivate("user", "/api/v1/watchlist/NFLX", "a:1", {
    method: "PUT",
  });
  const rejected = assert.rejects(pending, /account session changed/);
  harness.emitUser(user("b"));
  await settle();
  token.resolve("late-test-token-a");
  await rejected;
  assert.equal(harness.state().profile.uid, "b");
  assert.equal(harness.requests.length, 2);
  assert.ok(harness.requests.every(([url]) => url.endsWith("/api/v1/me")));
});

test("a private 401 hides verified identity without repeated token refreshes", async () => {
  let attempts = 0;
  const harness = mountProvider({
    fetchProfile: async (url) =>
      url.endsWith("/api/v1/me") ? profileResponse("a") : { ok: false, status: 401 },
  });
  harness.emitUser({ uid: "a", getIdToken: async () => `test-token-${++attempts}` });
  await settle();
  await assert.rejects(
    harness.actions.requestPrivate("user", "/api/v1/watchlist", "a:1"),
    /account session changed/,
  );
  assert.equal(harness.state().status, "error");
  assert.equal(harness.state().profile, null);
  await assert.rejects(harness.actions.requestPrivate("user", "/api/v1/watchlist", "a:1"));
  assert.equal(attempts, 2);
  assert.equal(harness.requests.length, 2);
});

test("a late rejected private response from A cannot invalidate verified account B", async () => {
  const privateResponse = deferred();
  const harness = mountProvider({
    fetchProfile: async (url, options) =>
      url.endsWith("/api/v1/me")
        ? profileResponse(options.headers.Authorization.endsWith("-b") ? "b" : "a")
        : privateResponse.promise,
  });
  harness.emitUser(user("a"));
  await settle();
  const pending = harness.actions.requestPrivate("user", "/api/v1/watchlist", "a:1");
  const rejected = assert.rejects(pending, /account session changed/);
  await settle();
  harness.emitUser(user("b"));
  await settle();
  privateResponse.resolve({ status: 401, ok: false });
  await rejected;
  assert.equal(harness.state().profile.uid, "b");
  assert.equal(harness.state().status, "authenticated");
});

test("failed private token acquisition hides identity and never transmits an invalid token", async () => {
  let attempts = 0;
  const harness = mountProvider();
  harness.emitUser({
    uid: "a",
    getIdToken: async () => {
      if (++attempts > 1) throw new Error("Expired SDK credential");
      return "test-token-a";
    },
  });
  await settle();
  await assert.rejects(
    harness.actions.requestPrivate("user", "/api/v1/watchlist", "a:1"),
    /account session changed/,
  );
  assert.equal(harness.state().profile, null);
  assert.equal(harness.state().status, "error");
  assert.equal(harness.requests.length, 1);
});

test("logging out while a private token is pending prevents the private fetch", async () => {
  const token = deferred();
  let attempts = 0;
  const harness = mountProvider();
  harness.emitUser({
    uid: "a",
    getIdToken: () => (++attempts === 1 ? Promise.resolve("test-token-a") : token.promise),
  });
  await settle();
  const pending = harness.actions.requestPrivate("user", "/api/v1/watchlist/NFLX", "a:1", {
    method: "PUT",
  });
  const rejected = assert.rejects(pending, /account session changed/);
  await harness.actions.signOut();
  token.resolve("late-test-token-a");
  await rejected;
  assert.equal(harness.state().profile, null);
  assert.equal(harness.requests.length, 1);
});

test("preferences JSON stays on its exact private endpoint with authenticated no-store requests", async () => {
  const harness = mountProvider();
  harness.emitUser(user("a"));
  await settle();
  const preferences = {
    theme: "system",
    language: "zh",
    defaultChartRange: "1y",
    expectedVersion: 2,
  };
  await harness.actions.requestPrivate("config", "/api/v1/preferences", "a:1", {
    method: "PUT",
    json: preferences,
  });
  const [url, options] = harness.requests[1];
  assert.match(url, /\/api\/v1\/preferences$/);
  assert.equal(options.headers["Content-Type"], "application/json");
  assert.equal(options.headers.Authorization, "Bearer test-token-a");
  assert.deepEqual(JSON.parse(options.body), preferences);
  assert.equal(options.cache, "no-store");
  assert.equal(options.credentials, "omit");
  for (const path of [
    "/api/v1/preferences/other",
    "/api/v1/preferences?uid=b",
    "https://example.com/api/v1/preferences",
  ]) {
    await assert.rejects(
      harness.actions.requestPrivate("config", path, "a:1", { method: "PUT", json: preferences }),
      /Invalid private API path/,
    );
  }
  for (const [path, options] of [
    ["/api/v1/watchlist/AAPL", { method: "PUT", json: preferences }],
    ["/api/v1/preferences", { method: "GET", json: preferences }],
    ["/api/v1/preferences", { method: "DELETE" }],
    ["/api/v1/preferences", { method: "PUT" }],
  ]) {
    await assert.rejects(
      harness.actions.requestPrivate(
        path.startsWith("/api/v1/preferences") ? "config" : "user",
        path,
        "a:1",
        options,
      ),
      /Invalid private API request/,
    );
  }
  assert.equal(harness.requests.length, 2);
});

test("currency preferences use their separate exact Config endpoint and closed CAS body", async () => {
  const harness = mountProvider();
  harness.emitUser(user("a"));
  await settle();
  const body = { expectedVersion: 3, defaultPortfolioCurrency: "CNY" };
  await harness.actions.requestPrivate("config", "/api/v2/preferences/currency", "a:1", {
    method: "PUT",
    json: body,
  });
  const [url, options] = harness.requests[1];
  assert.match(url, /\/api\/v2\/preferences\/currency$/);
  assert.deepEqual(JSON.parse(options.body), body);
  assert.equal(options.headers.Authorization, "Bearer test-token-a");
  assert.equal(options.cache, "no-store");
  for (const options of [
    { method: "PUT", json: { ...body, theme: "dark" } },
    { method: "PUT", json: { ...body, owner: "b" } },
    { method: "PUT", json: { ...body, expectedVersion: -1 } },
    { method: "PUT", json: { ...body, defaultPortfolioCurrency: "bad" } },
    { method: "DELETE" },
    { method: "POST", json: body },
  ])
    await assert.rejects(
      harness.actions.requestPrivate("config", "/api/v2/preferences/currency", "a:1", options),
    );
  await assert.rejects(
    harness.actions.requestPrivate("user", "/api/v2/preferences/currency", "a:1"),
  );
  await assert.rejects(
    harness.actions.requestPrivate("config", "/api/v2/preferences/currency?owner=b", "a:1"),
  );
  assert.equal(harness.requests.length, 2);
});

test("FX follows load and save through the actual authenticated User request boundary", async () => {
  let remote = {
    contractVersion: "folioview.valuation.v1",
    profile: "folioview.fx-preferences.v1",
    preferences: null,
    version: 0,
  };
  const harness = mountProvider({
    env: { NEXT_PUBLIC_USER_API_BASE_URL: "https://user.example.test" },
    fetchProfile: async (url, options) => {
      if (url.endsWith("/api/v1/me")) return profileResponse("a");
      assert.equal(url, "https://user.example.test/api/v1/fx-follows");
      if (options.method === "PUT") {
        const update = JSON.parse(options.body);
        assert.equal(update.expectedVersion, remote.version);
        remote = { ...remote, preferences: update.preferences, version: remote.version + 1 };
      }
      return new Response(JSON.stringify(remote), {
        headers: { "Content-Type": "application/json" },
      });
    },
  });
  harness.emitUser(user("a"));
  await settle();
  const store = new FxFollowStore(
    "a:1",
    (path, options) => harness.actions.requestPrivate("user", path, "a:1", options),
    () => {},
  );
  try {
    store.load();
    await settle();
    assert.equal(
      store.state.error,
      false,
      "initial FX read must reach User instead of local refusal",
    );
    assert.equal(store.state.snapshot.version, 0);
    store.change({ kind: "add", pair: { base: "USD", quote: "CAD" }, context: null });
    await settle();
    assert.equal(store.state.error, false);
    assert.equal(store.state.uncertain, false);
    assert.equal(store.state.snapshot.version, 1);
    assert.equal(store.state.snapshot.preferences.pairs[0].quote, "CAD");
    assert.deepEqual(
      harness.requests.slice(1).map(([, options]) => options.method),
      ["GET", "PUT"],
    );
    for (const [, options] of harness.requests.slice(1)) {
      assert.equal(options.headers.Authorization, "Bearer test-token-a");
      assert.equal(options.cache, "no-store");
      assert.equal(options.credentials, "omit");
      assert.equal(options.redirect, "error");
    }
    harness.emitUser(user("b"));
    await settle();
    const count = harness.requests.length;
    await assert.rejects(
      harness.actions.requestPrivate("user", "/api/v1/fx-follows", "a:1"),
      /account session changed/,
    );
    assert.equal(harness.requests.length, count);
  } finally {
    store.dispose();
    harness.unmount();
  }
});

test("FX follows reject alternate routes, methods and invalid CAS bodies before token lookup", async () => {
  const harness = mountProvider();
  let tokenReads = 0;
  harness.emitUser({ uid: "a", getIdToken: async () => (++tokenReads, "test-token-a") });
  await settle();
  const body = {
    expectedVersion: 0,
    preferences: { pairs: [{ base: "USD", quote: "CAD" }], suppressedDefault: null },
  };
  const reads = tokenReads;
  for (const [service, path] of [
    ["config", "/api/v1/fx-follows"],
    ["user", "/api/v1/fx-follows/"],
    ["user", "/api/v1/fx-follows?owner=b"],
    ["user", "https://other.example.test/api/v1/fx-follows"],
  ])
    await assert.rejects(harness.actions.requestPrivate(service, path, "a:1"));
  for (const options of [
    { method: "DELETE" },
    { method: "POST", json: body },
    { method: "PUT" },
    { method: "GET", json: body },
    { headers: { "X-User-Id": "b" } },
    ...[
      { ...body, owner: "b" },
      { ...body, expectedVersion: -1 },
      { ...body, expectedVersion: 0.5 },
      { ...body, expectedVersion: Number.MAX_SAFE_INTEGER + 1 },
      { ...body, preferences: null },
      { ...body, preferences: { ...body.preferences, owner: "b" } },
      { ...body, preferences: { ...body.preferences, pairs: [{ base: "USD", quote: "USD" }] } },
      { ...body, preferences: { ...body.preferences, pairs: [{ base: "USD", quote: "BTC" }] } },
      {
        ...body,
        preferences: {
          ...body.preferences,
          pairs: [body.preferences.pairs[0], body.preferences.pairs[0]],
        },
      },
      {
        ...body,
        preferences: {
          ...body.preferences,
          suppressedDefault: { currency: "USD", currencyGeneration: 1 },
        },
      },
    ].map((json) => ({ method: "PUT", json })),
  ])
    await assert.rejects(
      harness.actions.requestPrivate("user", "/api/v1/fx-follows", "a:1", options),
    );
  assert.equal(tokenReads, reads);
  assert.equal(harness.requests.length, 1);
  harness.unmount();
});

test("aborting a pending settings token prevents its JSON write after the deadline", async () => {
  const token = deferred();
  let attempts = 0;
  const harness = mountProvider();
  harness.emitUser({
    uid: "a",
    getIdToken: () => (++attempts === 1 ? Promise.resolve("test-token-a") : token.promise),
  });
  await settle();
  const controller = new AbortController();
  const pending = harness.actions.requestPrivate("config", "/api/v1/preferences", "a:1", {
    method: "PUT",
    signal: controller.signal,
    json: { theme: "light", language: "en", defaultChartRange: "1m", expectedVersion: 0 },
  });
  const rejected = assert.rejects(pending, /account session changed/);
  controller.abort();
  token.resolve("late-test-token-a");
  await rejected;
  assert.equal(harness.requests.length, 1);
  assert.equal(harness.state().profile.uid, "a");
});

const encryptedEnv = {
  NEXT_PUBLIC_PORTFOLIO_API_BASE_URL: "https://portfolio.example.test",
  NEXT_PUBLIC_AGENT_HUB_API_BASE_URL: "https://hub.example.test",
};
const version = "folioview.agent-workspace.v2.0";
const operation = "synthetic_operation_000001";
const author = "A".repeat(43);
function operationHeaders(extra = {}) {
  return { "Idempotency-Key": operation, ...extra };
}

test("encrypted requests use only explicit services, fixed version, closed methods and no redirects", async () => {
  const harness = mountProvider({
    env: encryptedEnv,
    fetchOwnerConfig: async () => configResponse(true, true),
  });
  harness.emitUser(user("a"));
  await settle();
  const entries = [
    ["agent-hub", "/api/v2/vaults/current", {}],
    ["agent-hub", "/api/v2/vaults/vault_A/archive-operations/" + "_".repeat(22), {}],
    ["agent-hub", "/api/v2/vaults/vault_A/archive-operations/" + "-".repeat(22), {}],
    [
      "agent-hub",
      "/api/v2/vaults",
      {
        method: "POST",
        headers: operationHeaders(),
        json: {
          contractVersion: version,
          vaultId: "vault_A",
          rootJwk: {},
          rootKeyId: author,
          registryBundle: {},
          archive: {},
        },
      },
    ],
    [
      "agent-hub",
      "/api/v2/vaults/vault_A/registry",
      {
        method: "PUT",
        headers: operationHeaders(),
        json: { contractVersion: version, expectedVersion: 1, registryBundle: {} },
      },
    ],
    [
      "agent-hub",
      "/api/v2/vaults/vault_A/holdings-sources/source_A",
      {
        method: "POST",
        headers: operationHeaders({ "X-FolioView-Author-Key": author }),
        json: { contractVersion: version, command: {} },
      },
    ],
    [
      "agent-hub",
      "/api/v2/vaults/current/authority-token",
      { method: "POST", json: { contractVersion: version } },
    ],
    [
      "portfolio",
      "/api/v2/holdings/sources/source_A/authority-sync",
      {
        method: "POST",
        headers: { "X-FolioView-Authority-Delegation": ["a", "b", "c"].join(".") },
        json: { contractVersion: version },
      },
    ],
    ["portfolio", "/api/v2/holdings/sources/source_A", {}],
    ["portfolio", "/api/v2/holdings/sources/source_A/latest", {}],
    [
      "portfolio",
      "/api/v2/holdings/sources/source_A/snapshots/snapshot_A",
      {
        method: "PUT",
        headers: operationHeaders({ "X-FolioView-Author-Key": author }),
        json: { contractVersion: version, expectedRevision: 0, carrier: {} },
      },
    ],
    ["portfolio", "/api/v2/holdings/sources/source_A/operations/synthetic_operation_000001", {}],
    ["portfolio", "/api/v2/holdings/sources/source_A/snapshots/snapshot_A", {}],
    ["portfolio", "/api/v2/holdings/sources/source_A/mutations/synthetic_operation_000001", {}],
    ["portfolio", `/api/v2/holdings/sources/source_A/mutations/_${operation}`, {}],
    [
      "portfolio",
      `/api/v2/holdings/sources/source_A/mutations/${operation}/synchronize`,
      { method: "POST", json: { contractVersion: version } },
    ],
    ...["fence", "disconnect", "delete"].map((action) => [
      "portfolio",
      `/api/v2/holdings/sources/source_A/mutations/${action}`,
      {
        method: "POST",
        headers: operationHeaders({ "X-FolioView-Author-Key": author }),
        json: { contractVersion: version, expectedVersion: 1, expectedSourceEpoch: 1, command: {} },
      },
    ]),
  ];
  for (const [service, path, options] of entries) {
    await harness.actions.requestPrivate(service, path, "a:1", options);
    const [url, request] = harness.requests.at(-1);
    assert.equal(
      url,
      (service === "portfolio" ? "/api/private/portfolio" : "/api/private/agent-hub") + path,
    );
    assert.equal(request.headers["X-FolioView-Contract"], version);
    assert.equal(request.headers.Authorization, "Bearer test-token-a");
    assert.equal(request.credentials, "omit");
    assert.equal(request.cache, "no-store");
    assert.equal(request.redirect, "error");
    assert.equal(request.referrerPolicy, "no-referrer");
  }
});

test("disabled proxy never falls back to direct Portfolio, Market or forwards a bearer", async () => {
  for (const origin of [
    undefined,
    "http://example.test",
    "https://user:pass@example.test",
    "https://example.test/",
    "https://example.test/path",
    "https://example.test?x=1",
  ]) {
    let tokens = 0;
    const harness = mountProvider({
      fetchOwnerConfig: async () => configResponse(false),
      env: {
        NEXT_PUBLIC_API_BASE_URL: "https://market.example.test",
        NEXT_PUBLIC_PORTFOLIO_API_BASE_URL: origin,
      },
    });
    harness.emitUser({
      uid: "a",
      getIdToken: async () => {
        tokens++;
        return "test-token-a";
      },
    });
    await settle();
    await assert.rejects(
      harness.actions.requestPrivate("portfolio", "/api/v2/holdings/sources/source_A", "a:1"),
      /not configured/,
    );
    assert.equal(tokens, 1);
    assert.equal(harness.requests.length, 1);
  }
});

test("encrypted routes reject header overrides, duplicates, wrong methods, unknown bodies and URLs before token retrieval", async () => {
  let tokens = 0;
  const harness = mountProvider({
    env: encryptedEnv,
    fetchOwnerConfig: async () => configResponse(true, true),
  });
  harness.emitUser({
    uid: "a",
    getIdToken: async () => {
      tokens++;
      return "test-token-a";
    },
  });
  await settle();
  const source = "/api/v2/holdings/sources/source_A";
  const failures = [
    ["portfolio", source, { method: "POST" }],
    ["portfolio", source, { json: { holdings: "private" } }],
    ["portfolio", source, { headers: { Authorization: "Bearer stolen" } }],
    ["portfolio", source, { headers: { "X-FolioView-Contract": "old-version" } }],
    [
      "portfolio",
      source,
      { headers: { "X-FolioView-Contract": version, "x-folioview-contract": version } },
    ],
    ["portfolio", source, { headers: JSON.parse('{"__proto__":"unexpected"}') }],
    ["portfolio", "https://other.example.test" + source, {}],
    ["portfolio", source + "?owner=other", {}],
    ["portfolio", source.replace("source_A", "%2fother"), {}],
    [
      "agent-hub",
      "/internal/v2/portfolio-authorities/read",
      { method: "POST", json: { contractVersion: version } },
    ],
    [
      "agent-hub",
      "/api/v2/vaults/current/authority-token",
      { method: "POST", json: { contractVersion: version, ownerUid: "other" } },
    ],
    [
      "agent-hub",
      "/api/v2/vaults/current/authority-token",
      {
        method: "POST",
        json: { contractVersion: version },
        headers: { "X-FolioView-Author-Key": author },
      },
    ],
    [
      "portfolio",
      source + "/authority-sync",
      { method: "POST", json: { contractVersion: version } },
    ],
    [
      "portfolio",
      source + "/snapshots/snapshot_A",
      {
        method: "PUT",
        headers: operationHeaders(),
        json: { contractVersion: version, expectedRevision: 0, carrier: {} },
      },
    ],
  ];
  for (const args of failures)
    await assert.rejects(
      harness.actions.requestPrivate(args[0], args[1], "a:1", args[2]),
      /Invalid private API/,
    );
  assert.equal(tokens, 1);
  assert.equal(harness.requests.length, 1);
});

test("owner capabilities load anonymously and Portfolio waits without delaying account verification", async () => {
  const config = deferred();
  let tokens = 0;
  const h = mountProvider({ fetchOwnerConfig: () => config.promise, env: encryptedEnv });
  h.emitUser({ uid: "a", getIdToken: async () => `test-token-${++tokens}` });
  await settle();
  assert.equal(h.state().status, "authenticated");
  assert.equal(h.actions.ownerConfigStatus, "loading");
  assert.equal(h.actions.portfolioConfigured, false);
  await assert.rejects(
    h.actions.requestPrivate("portfolio", "/api/v2/holdings/sources/source_A", "a:1"),
    /not configured/,
  );
  assert.equal(tokens, 1, "only User profile token is requested before configuration");
  assert.equal(h.requests.length, 1);
  const [url, options] = h.configRequests[0];
  assert.equal(url, "/api/private/owner-config");
  assert.equal(options.method, "GET");
  assert.equal(options.headers, undefined);
  assert.equal(options.credentials, "omit");
  assert.equal(options.cache, "no-store");
  assert.equal(options.redirect, "error");
  assert.equal(options.referrerPolicy, "no-referrer");
  config.resolve(configResponse());
  await settle();
  assert.equal(h.actions.ownerConfigStatus, "ready");
  assert.equal(h.actions.ownerCapabilities.portfolio, true);
  assert.equal(h.actions.ownerCapabilities.agentHub, false);
  assert.equal(h.actions.portfolioConfigured, true);
  await h.actions.requestPrivate("portfolio", "/api/v2/holdings/sources/source_A", "a:1");
  assert.equal(h.requests.at(-1)[0], "/api/private/portfolio/api/v2/holdings/sources/source_A");
  assert.equal(tokens, 2);
});

test("missing, invalid, oversized and future owner configuration disables Portfolio without direct fallback", async () => {
  const json = (value) =>
    new Response(JSON.stringify(value), {
      headers: { "Content-Type": "application/json" },
    });
  for (const reply of [
    () => new Response("missing", { status: 404 }),
    () => {
      throw new Error("unavailable");
    },
    () => configResponse(false),
    () => json({ schemaVersion: 2, flags: { portfolio: true, agentHub: false } }),
    () => json({ schemaVersion: 1, flags: { portfolio: "true", agentHub: false } }),
    () => json({ schemaVersion: 1, flags: { portfolio: true, agentHub: "true" } }),
    () =>
      json({ schemaVersion: 1, flags: { portfolio: true, agentHub: false, upstream: "private" } }),
    () =>
      json({ schemaVersion: 1, flags: { portfolio: true, agentHub: false }, upstream: "private" }),
    () => new Response("x".repeat(4097), { headers: { "Content-Type": "application/json" } }),
    () => new Response("{invalid", { headers: { "Content-Type": "application/json" } }),
    () =>
      new Response(
        JSON.stringify({ schemaVersion: 1, flags: { portfolio: true, agentHub: false } }),
      ),
  ]) {
    let tokens = 0;
    const h = mountProvider({ fetchOwnerConfig: reply, env: encryptedEnv });
    h.emitUser({ uid: "a", getIdToken: async () => `test-token-${++tokens}` });
    await settle();
    assert.equal(h.actions.portfolioConfigured, false);
    assert.equal(h.actions.ownerCapabilities.portfolio, false);
    await assert.rejects(
      h.actions.requestPrivate("portfolio", "/api/v2/holdings/sources/source_A", "a:1"),
      /not configured/,
    );
    assert.equal(tokens, 1);
    assert.equal(h.requests.length, 1);
    assert.equal(h.state().status, "authenticated");
    h.unmount();
  }
});

test("capability deadline aborts a stalled body and late bytes cannot enable Portfolio", async () => {
  let stream;
  let cancelled = false;
  const h = mountProvider({
    fetchOwnerConfig: async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            stream = controller;
          },
          cancel() {
            cancelled = true;
          },
        }),
        { headers: { "Content-Type": "application/json" } },
      ),
  });
  await settle();
  assert.equal(h.actions.ownerConfigStatus, "loading");
  h.expireConfig();
  await settle();
  assert.equal(h.actions.ownerConfigStatus, "unavailable");
  assert.equal(h.actions.portfolioConfigured, false);
  assert.equal(h.configRequests[0][1].signal.aborted, true);
  assert.equal(cancelled, true);
  assert.throws(() =>
    stream.enqueue(
      new TextEncoder().encode(
        JSON.stringify({
          schemaVersion: 1,
          flags: { portfolio: true, agentHub: false },
        }),
      ),
    ),
  );
  h.unmount();
});

test("unmount aborts capability body reads and late config fetches cannot publish", async () => {
  const config = deferred();
  const h = mountProvider({ fetchOwnerConfig: () => config.promise });
  h.unmount();
  assert.equal(h.configRequests[0][1].signal.aborted, true);
  config.resolve(configResponse());
  await settle();
  assert.equal(h.configRequests.length, 1);
  assert.equal(h.requests.length, 0);
});

test("only an explicit development loopback page and loopback API permit legacy direct Portfolio", async () => {
  for (const [nodeEnv, hostname, origin, direct] of [
    ["development", "localhost", "http://127.0.0.1:8788", true],
    ["development", "127.0.0.1", "http://localhost:8788", true],
    ["production", "localhost", "http://127.0.0.1:8788", false],
    ["development", "folioview.example.test", "http://127.0.0.1:8788", false],
    ["development", "localhost", "https://portfolio.example.test", false],
    ["development", "localhost", "http://127.0.0.1.evil.test:8788", false],
    ["development", "localhost", "http://localhost:8788/path", false],
  ]) {
    const h = mountProvider({
      fetchOwnerConfig: async () => configResponse(false),
      env: { NODE_ENV: nodeEnv, NEXT_PUBLIC_PORTFOLIO_API_BASE_URL: origin },
      hostname,
    });
    h.emitUser(user("a"));
    await settle();
    assert.equal(h.actions.portfolioConfigured, direct);
    if (direct) {
      await h.actions.requestPrivate("portfolio", "/api/v2/holdings/sources/source_A", "a:1");
      assert.equal(h.requests.at(-1)[0], origin + "/api/v2/holdings/sources/source_A");
    } else {
      await assert.rejects(
        h.actions.requestPrivate("portfolio", "/api/v2/holdings/sources/source_A", "a:1"),
        /not configured/,
      );
      assert.equal(h.requests.length, 1);
    }
    h.unmount();
  }
});

test("Portfolio proxy preserves account switch, logout, abort and late 401 session fences", async () => {
  for (const transition of ["switch", "logout", "abort"]) {
    const token = deferred();
    let attempts = 0;
    const h = mountProvider({
      fetchProfile: async (_url, options) =>
        profileResponse(options.headers.Authorization.endsWith("-b") ? "b" : "a"),
    });
    h.emitUser({
      uid: "a",
      getIdToken: () => (++attempts === 1 ? Promise.resolve("test-token-a") : token.promise),
    });
    await settle();
    const controller = new AbortController();
    const pending = h.actions.requestPrivate(
      "portfolio",
      "/api/v2/holdings/sources/source_A",
      "a:1",
      { signal: controller.signal },
    );
    const rejected = assert.rejects(pending, /account session changed/);
    if (transition === "switch") h.emitUser(user("b"));
    if (transition === "logout") await h.actions.signOut();
    if (transition === "abort") controller.abort();
    await settle();
    token.resolve("late-test-token-a");
    await rejected;
    assert.ok(h.requests.every(([url]) => url.endsWith("/api/v1/me")));
    h.unmount();
  }
  const response = deferred();
  const h = mountProvider({
    fetchProfile: async (url, options) =>
      url.endsWith("/api/v1/me")
        ? profileResponse(options.headers.Authorization.endsWith("-b") ? "b" : "a")
        : response.promise,
  });
  h.emitUser(user("a"));
  await settle();
  const pending = h.actions.requestPrivate("portfolio", "/api/v2/holdings/sources/source_A", "a:1");
  const rejected = assert.rejects(pending, /account session changed/);
  await settle();
  h.emitUser(user("b"));
  await settle();
  response.resolve({ status: 401, ok: false });
  await rejected;
  assert.equal(h.state().profile.uid, "b");
  h.unmount();
});

test("Portfolio 401 invalidates the active session and invalid mutation shapes never request a token", async () => {
  let tokens = 0;
  const h = mountProvider({
    fetchProfile: async (url) =>
      url.endsWith("/api/v1/me") ? profileResponse("a") : { status: 401, ok: false },
  });
  h.emitUser({ uid: "a", getIdToken: async () => `test-token-${++tokens}` });
  await settle();
  for (const [path, options] of [
    [
      "/api/v2/holdings/sources/source_A/mutations/unknown",
      {
        method: "POST",
        json: { contractVersion: version, expectedVersion: 1, expectedSourceEpoch: 1, command: {} },
        headers: operationHeaders({ "X-FolioView-Author-Key": author }),
      },
    ],
    [
      "/api/v2/holdings/sources/source_A/mutations/fence",
      {
        method: "POST",
        json: {
          contractVersion: version,
          expectedVersion: 1,
          expectedSourceEpoch: 1,
          command: {},
          ownerUid: "b",
        },
        headers: operationHeaders({ "X-FolioView-Author-Key": author }),
      },
    ],
    [
      "/api/v2/holdings/sources/source_A/mutations/delete",
      {
        method: "POST",
        json: { contractVersion: version, expectedVersion: 1, expectedSourceEpoch: 1, command: {} },
        headers: operationHeaders(),
      },
    ],
    [
      "/api/v2/holdings/sources/source_A/mutations/disconnect",
      {
        method: "POST",
        json: { contractVersion: version, expectedVersion: 1, expectedSourceEpoch: 1, command: {} },
        headers: { "X-FolioView-Author-Key": author },
      },
    ],
    ["/api/v2/holdings/sources/source_A/mutations/operation_A/ack", {}],
    [
      "/api/v2/holdings/sources/source_A/mutations/short/synchronize",
      { method: "POST", json: { contractVersion: version } },
    ],
    [
      `/api/v2/holdings/sources/source_A/mutations/${operation}/synchronize`,
      { method: "POST", json: { contractVersion: version, sourceEpoch: 2 } },
    ],
    [
      `/api/v2/holdings/sources/source_A/mutations/${operation}/synchronize`,
      { method: "POST", json: { contractVersion: version }, headers: operationHeaders() },
    ],
  ])
    await assert.rejects(
      h.actions.requestPrivate("portfolio", path, "a:1", options),
      /Invalid private API/,
    );
  assert.equal(tokens, 1);
  await assert.rejects(
    h.actions.requestPrivate("portfolio", "/api/v2/holdings/sources/source_A", "a:1"),
    /account session changed/,
  );
  assert.equal(h.state().status, "error");
  assert.equal(h.state().profile, null);
  assert.equal(tokens, 2);
});

test("Hub capability is independent and production never falls back to its legacy remote origin", async () => {
  for (const [portfolio, agentHub] of [
    [true, false],
    [false, true],
    [false, false],
  ]) {
    let tokens = 0;
    const h = mountProvider({
      env: encryptedEnv,
      fetchOwnerConfig: async () => configResponse(portfolio, agentHub),
    });
    h.emitUser({ uid: "a", getIdToken: async () => `test-token-${++tokens}` });
    await settle();
    assert.equal(h.actions.portfolioConfigured, portfolio);
    assert.equal(h.actions.agentHubConfigured, agentHub);
    assert.equal(h.actions.ownerCapabilities.agentHub, agentHub);
    for (const [service, path, enabled] of [
      ["portfolio", "/api/v2/holdings/sources/source_A", portfolio],
      ["agent-hub", "/api/v2/vaults/current", agentHub],
    ]) {
      const before = tokens;
      if (enabled) {
        await h.actions.requestPrivate(service, path, "a:1");
        assert.equal(h.requests.at(-1)[0], `/api/private/${service}${path}`);
        assert.equal(tokens, before + 1);
      } else {
        await assert.rejects(h.actions.requestPrivate(service, path, "a:1"), /not configured/);
        assert.equal(tokens, before);
      }
    }
    assert.ok(h.requests.every(([url]) => !url.startsWith("https://hub.example.test")));
    h.unmount();
  }
  const pending = deferred();
  const h = mountProvider({ fetchOwnerConfig: () => pending.promise, env: encryptedEnv });
  h.emitUser(user("a"));
  await settle();
  assert.equal(h.state().status, "authenticated");
  await assert.rejects(
    h.actions.requestPrivate("agent-hub", "/api/v2/vaults/current", "a:1"),
    /not configured/,
  );
  assert.equal(h.requests.length, 1);
  pending.resolve(configResponse(false, true));
  await settle();
  assert.equal(h.actions.agentHubConfigured, true);
  h.unmount();
});

test("Hub owner catalogue, tasks and preparation use only closed same-origin routes", async () => {
  const h = mountProvider({
    fetchOwnerConfig: async () => configResponse(true, true),
    env: encryptedEnv,
  });
  h.emitUser(user("a"));
  await settle();
  const cursor = "A".repeat(32);
  const signedHeaders = operationHeaders({ "X-FolioView-Author-Key": author });
  const versioned = {
    contractVersion: version,
    expectedVersion: 1,
    resourceBindings: [],
    envelope: {},
  };
  const entries = [
    ["/api/v2/resources/catalogue", {}],
    ["/api/v2/tasks?" + new URLSearchParams({ limit: "50", cursor }), {}],
    ["/api/v2/tasks/task_A", {}],
    ["/api/v2/tasks/task_A/versions/50", {}],
    ["/api/v2/agent-connections/connection_A/tasks/task_A/preparation-intent", {}],
    [
      "/api/v2/tasks",
      { method: "POST", json: { ...versioned, taskId: "task_A" }, headers: signedHeaders },
    ],
    ["/api/v2/tasks/task_A", { method: "PUT", json: versioned, headers: signedHeaders }],
    [
      "/api/v2/tasks/task_A/transitions",
      { method: "POST", json: { ...versioned, transitionIntent: {} }, headers: signedHeaders },
    ],
    [
      "/api/v2/agent-connections/connection_A/tasks/task_A/preparation/objects/object_A",
      { method: "PUT", json: { contractVersion: version, envelope: {} }, headers: signedHeaders },
    ],
    [
      "/api/v2/agent-connections/connection_A/tasks/task_A/preparation/commit",
      {
        method: "POST",
        json: {
          contractVersion: version,
          objects: [{ objectId: "object_A", envelopeFingerprint: author }],
        },
        headers: operationHeaders(),
      },
    ],
  ];
  for (const [path, options] of entries) {
    await h.actions.requestPrivate("agent-hub", path, "a:1", options);
    const [url, sent] = h.requests.at(-1);
    assert.equal(url, "/api/private/agent-hub" + path);
    assert.equal(sent.method, options.method ?? "GET");
    assert.equal(sent.headers.Authorization, "Bearer test-token-a");
    assert.equal(sent.headers["X-FolioView-Contract"], version);
    assert.equal(sent.headers["X-Serverless-Authorization"], undefined);
    assert.equal(sent.credentials, "omit");
    assert.equal(sent.cache, "no-store");
    assert.equal(sent.redirect, "error");
    if (options.json) assert.equal(sent.body, JSON.stringify(options.json));
  }
  h.unmount();
});

test("the client rejects retired foreground connection reads and revocations before using a token", async () => {
  const h = mountProvider({ fetchOwnerConfig: async () => configResponse(true, true) });
  h.emitUser(user("a"));
  await settle();
  const before = h.requests.length;
  const revoke = { method: "POST", json: { contractVersion: version } };
  for (const [route, options] of [
    ["/api/v2/agent-capabilities", {}],
    ["/api/v2/agent-connections", {}],
    ["/api/v2/agent-connections/connection_A/revoke", revoke],
    ["/api/v2/agent-connections/connection_A/grants/grant_A/revoke", revoke],
  ]) {
    await assert.rejects(
      h.actions.requestPrivate("agent-hub", route, "a:1", options),
      /Invalid private API path/,
    );
  }
  assert.equal(h.requests.length, before);
  h.unmount();
});

test("real crypto lifecycle packets pass the actual provider boundary for BFF and local native acceptance", async () => {
  const { createHarness, createOwner, decoded } = require("./full-flow-crypto-fixture.cjs");
  const crypto = await createHarness();
  try {
    const owner = await createOwner(crypto, "a");
    const checkpoint = decoded(owner.vault.registryHistory.at(-1).checkpoint);
    const state = {
      contractVersion: version,
      profile: "folioview.vault-lifecycle.v1",
      vaultId: owner.vault.vaultId,
      rootKeyId: owner.vault.rootKeyId,
      vaultVersion: owner.vault.version,
      registrySequence: checkpoint.registrySequence,
      checkpointDigest: await crypto.core.sha(crypto.core.canonical(checkpoint)),
      keyEpoch: checkpoint.keyEpoch,
      lifecycleVersion: 0,
      archiveRevision: 0,
      archiveDigest: await crypto.core.sha(crypto.core.canonical(owner.vault.archive)),
      archive: owner.vault.archive,
      pendingAuthorization: null,
      history: [],
    };
    const made = await owner.session.prepareArchiveChange(
      owner.vault,
      state,
      {
        credentialId: crypto.core.b64(new TextEncoder().encode("synthetic-replacement")),
        prfSalt: crypto.core.b64(new Uint8Array(32).fill(22)),
        secret: new Uint8Array(32).fill(33).buffer,
      },
      "passkey_change",
    );
    const cancel = await owner.session.prepareArchiveCancellation(owner.vault, state, made.record);
    const [authorize, revoke] = cancel.packet.commands;
    const prefix = `/api/v2/vaults/${owner.vault.vaultId}`;
    const entries = [
      [prefix + "/archive", {}],
      [prefix + `/archive-operations/${made.packet.operationId}`, {}],
      [
        prefix + "/archive",
        {
          method: "PUT",
          json: {
            contractVersion: version,
            archive: made.packet.archive,
            command: made.packet.command,
          },
          headers: { "Idempotency-Key": made.packet.operationId },
        },
      ],
      [
        prefix + "/recovery-authorizations",
        {
          method: "POST",
          json: { contractVersion: version, command: authorize.command },
          headers: { "Idempotency-Key": authorize.operationId },
        },
      ],
      [
        prefix + `/recovery-authorizations/${revoke.authorizationId}/revoke`,
        {
          method: "POST",
          json: { contractVersion: version, command: revoke.command },
          headers: { "Idempotency-Key": revoke.operationId },
        },
      ],
    ];
    for (const local of [false, true]) {
      const h = mountProvider({
        hostname: local ? "localhost" : "folioview.example.test",
        env: local
          ? { NODE_ENV: "development", NEXT_PUBLIC_AGENT_HUB_API_BASE_URL: "http://localhost:8769" }
          : encryptedEnv,
        fetchOwnerConfig: async () => configResponse(false, !local),
      });
      h.emitUser(user("a"));
      await settle();
      for (const [path, options] of entries) {
        await h.actions.requestPrivate("agent-hub", path, "a:1", options);
        const [url, sent] = h.requests.at(-1);
        assert.equal(url, (local ? "http://localhost:8769" : "/api/private/agent-hub") + path);
        assert.equal(sent.method, options.method ?? "GET");
        assert.equal(sent.headers.Authorization, "Bearer test-token-a");
        assert.equal(sent.headers["X-FolioView-Author-Key"], undefined);
        assert.equal(sent.headers["X-FolioView-Authority-Delegation"], undefined);
        assert.equal(sent.credentials, "omit");
        assert.equal(sent.cache, "no-store");
        assert.equal(sent.redirect, "error");
        assert.equal(
          sent.body,
          options.json === undefined ? undefined : JSON.stringify(options.json),
        );
      }
      assert.equal(h.requests.length, entries.length + 1);
      h.unmount();
    }
  } finally {
    await crypto.close();
  }
});

test("real crypto key-renewal packets pass the browser provider for both BFF and local native acceptance", async () => {
  const { createHarness, createOwner } = require("./full-flow-crypto-fixture.cjs");
  const { lifecycleState } = require("./vault-key-renewal-fixture.cjs");
  const crypto = await createHarness();
  try {
    const owner = await createOwner(crypto, "a");
    owner.time(2000);
    const state = await lifecycleState(crypto, owner);
    await owner.session.unlockForKeyRenewal(owner.vault, owner.material(), {
      pin: owner.local.pin,
      device: owner.local.device,
    });
    const { packet } = await owner.session.prepareKeyRenewal(owner.vault, state);
    const prefix = `/api/v2/vaults/${owner.vault.vaultId}`;
    const entries = [
      [prefix + "/key-renewal-state", {}],
      [prefix + `/key-renewal-operations/${packet.operationId}`, {}],
      [
        prefix + "/key-renewals",
        {
          method: "POST",
          json: packet.body,
          headers: { "Idempotency-Key": packet.operationId },
        },
      ],
    ];
    for (const local of [false, true]) {
      const h = mountProvider({
        hostname: local ? "localhost" : "folioview.example.test",
        env: local
          ? { NODE_ENV: "development", NEXT_PUBLIC_AGENT_HUB_API_BASE_URL: "http://localhost:8769" }
          : encryptedEnv,
        fetchOwnerConfig: async () => configResponse(false, !local),
      });
      h.emitUser(user("a"));
      await settle();
      for (const [path, options] of entries) {
        await h.actions.requestPrivate("agent-hub", path, "a:1", options);
        const [url, sent] = h.requests.at(-1);
        assert.equal(url, (local ? "http://localhost:8769" : "/api/private/agent-hub") + path);
        assert.equal(sent.method, options.method ?? "GET");
        assert.equal(sent.headers.Authorization, "Bearer test-token-a");
        assert.equal(sent.headers["X-FolioView-Contract"], version);
        assert.equal(sent.headers["Idempotency-Key"], options.headers?.["Idempotency-Key"]);
        assert.equal(sent.headers["X-FolioView-Author-Key"], undefined);
        assert.equal(sent.headers["X-FolioView-Authority-Delegation"], undefined);
        assert.equal(sent.headers["X-Serverless-Authorization"], undefined);
        assert.equal(sent.credentials, "omit");
        assert.equal(sent.cache, "no-store");
        assert.equal(sent.redirect, "error");
        assert.equal(
          sent.body,
          options.json === undefined ? undefined : JSON.stringify(packet.body),
        );
      }
      assert.equal(h.requests.length, entries.length + 1);
      h.unmount();
    }
  } finally {
    await crypto.close();
  }
});

test("key-renewal browser admission rejects alternate routes, open bodies and credential overrides before token access", async () => {
  let tokens = 0;
  const h = mountProvider({ fetchOwnerConfig: async () => configResponse(false, true) });
  h.emitUser({ uid: "a", getIdToken: async () => `test-token-${++tokens}` });
  await settle();
  const prefix = "/api/v2/vaults/vault_A";
  const operation = "synthetic_renewal_operation_0001";
  const command = { protected: "e30", payload: "e30", signature: "AA" };
  const body = {
    contractVersion: version,
    registryBundle: {},
    archive: {},
    command,
    archiveCommand: command,
  };
  const write = { method: "POST", json: body, headers: operationHeaders() };
  const reads = [prefix + "/key-renewal-state", prefix + `/key-renewal-operations/${operation}`];
  const attempts = [
    ...[...reads, prefix + "/key-renewals"].flatMap((path) => [
      [path + "?", path.endsWith("key-renewals") ? write : {}],
      [path + "?ownerUid=b", path.endsWith("key-renewals") ? write : {}],
      [path + "/extra", path.endsWith("key-renewals") ? write : {}],
    ]),
    [prefix + "/key-renewal-operations/short", {}],
    [prefix + `/key-renewal-operations/${"A".repeat(129)}`, {}],
    [prefix + `/key-renewal-operations/${"A".repeat(21)}`, {}],
    [prefix + "/key-renewal-operations/encoded%5Foperation_0000000001", {}],
    ["https://evil.test" + reads[0], {}],
    [reads[0], { method: "POST", json: body, headers: operationHeaders() }],
    [reads[1], { json: { contractVersion: version } }],
    [reads[0], { headers: operationHeaders() }],
    [reads[1], { headers: { "X-FolioView-Author-Key": author } }],
    [prefix + "/key-renewals", {}],
    [prefix + "/key-renewals", { ...write, method: "PUT" }],
    [prefix + "/key-renewals", { ...write, headers: {} }],
    [
      prefix + "/key-renewals",
      { ...write, headers: operationHeaders({ "X-FolioView-Author-Key": author }) },
    ],
    [
      prefix + "/key-renewals",
      { ...write, headers: operationHeaders({ "X-FolioView-Authority-Delegation": "a.b.c" }) },
    ],
    [
      prefix + "/key-renewals",
      { ...write, headers: operationHeaders({ "X-Serverless-Authorization": "Bearer forged" }) },
    ],
    [prefix + "/key-renewals", { ...write, json: { ...body, ownerSubject: "body-selected" } }],
    [prefix + "/key-renewals", { ...write, json: { ...body, contractVersion: "wrong" } }],
    [
      prefix + "/key-renewals",
      { ...write, json: { contractVersion: version, registryBundle: {}, archive: {}, command } },
    ],
    ...["command", "archiveCommand"].flatMap((name) => [
      [
        prefix + "/key-renewals",
        { ...write, json: { ...body, [name]: { ...command, privateKey: "CANARY" } } },
      ],
      [
        prefix + "/key-renewals",
        { ...write, json: { ...body, [name]: { ...command, signature: "not/base64" } } },
      ],
      [prefix + "/key-renewals", { ...write, json: { ...body, [name]: null } }],
    ]),
  ];
  for (const [path, options] of attempts)
    await assert.rejects(
      h.actions.requestPrivate("agent-hub", path, "a:1", options),
      /Invalid private API/,
    );
  assert.equal(tokens, 1);
  assert.equal(h.requests.length, 1);
  h.unmount();
});

test("key-renewal browser admission bounds each root command and the aggregate body before token access", async () => {
  let tokens = 0;
  const h = mountProvider({ fetchOwnerConfig: async () => configResponse(false, true) });
  h.emitUser({ uid: "a", getIdToken: async () => `test-token-${++tokens}` });
  await settle();
  const command = { protected: "e30", payload: "e30", signature: "AA" };
  const body = {
    contractVersion: version,
    registryBundle: {},
    archive: {},
    command,
    archiveCommand: command,
  };
  const bodies = [
    ...["command", "archiveCommand"].map((name) => ({
      ...body,
      [name]: { ...command, payload: "A".repeat(8192) },
    })),
    { ...body, archive: { ciphertext: "A".repeat(589824) } },
  ];
  for (const json of bodies)
    await assert.rejects(
      h.actions.requestPrivate("agent-hub", "/api/v2/vaults/vault_A/key-renewals", "a:1", {
        method: "POST",
        json,
        headers: operationHeaders(),
      }),
      /Invalid private API/,
    );
  assert.equal(tokens, 1);
  assert.equal(h.requests.length, 1);
  h.unmount();
});

test("lifecycle admission rejects alternate routes, queries, device-author overrides and open bodies before token retrieval", async () => {
  let tokens = 0;
  const h = mountProvider({ fetchOwnerConfig: async () => configResponse(false, true) });
  h.emitUser({ uid: "a", getIdToken: async () => `test-token-${++tokens}` });
  await settle();
  const prefix = "/api/v2/vaults/vault_A";
  const command = { protected: "e30", payload: "e30", signature: "AA" };
  const write = {
    method: "PUT",
    json: { contractVersion: version, archive: {}, command },
    headers: operationHeaders(),
  };
  const authorization = {
    method: "POST",
    json: { contractVersion: version, command },
    headers: operationHeaders(),
  };
  const paths = [
    prefix + "/archive",
    prefix + "/archive-operations/" + operation,
    prefix + "/recovery-authorizations",
    prefix + "/recovery-authorizations/authorization_A/revoke",
  ];
  const attempts = [
    ...paths.flatMap((path) => [
      [
        path + "?ownerUid=b",
        path.includes("recovery-authorizations")
          ? authorization
          : path.endsWith("archive")
            ? write
            : {},
      ],
      [
        path + "?",
        path.includes("recovery-authorizations")
          ? authorization
          : path.endsWith("archive")
            ? write
            : {},
      ],
    ]),
    [prefix + "/archive", { method: "POST", ...{ json: write.json, headers: write.headers } }],
    [
      prefix + "/archive",
      { ...write, headers: operationHeaders({ "X-FolioView-Author-Key": author }) },
    ],
    [prefix + "/archive", { ...write, headers: {} }],
    [prefix + "/archive", { ...write, json: { ...write.json, ownerSubject: "another-owner" } }],
    [prefix + "/archive", { ...write, json: { contractVersion: version, archive: {} } }],
    [prefix + "/archive", { ...write, json: { ...write.json, command: { ...command, jwk: {} } } }],
    [
      prefix + "/archive",
      { ...write, json: { ...write.json, command: { ...command, signature: "not/base64" } } },
    ],
    [prefix + "/archive", { json: { contractVersion: version } }],
    [prefix + "/archive", { headers: operationHeaders() }],
    [
      prefix + "/archive-operations/" + operation,
      { method: "PUT", json: authorization.json, headers: operationHeaders() },
    ],
    [
      prefix + "/archive-operations/" + operation,
      { headers: { "X-FolioView-Author-Key": author } },
    ],
    [prefix + "/recovery-authorizations", {}],
    [
      prefix + "/recovery-authorizations",
      { ...authorization, headers: operationHeaders({ "X-FolioView-Author-Key": author }) },
    ],
    [
      prefix + "/recovery-authorizations/authorization_A/revoke",
      { ...authorization, json: { ...authorization.json, authorizationId: "body-selected" } },
    ],
    [
      prefix + "/recovery-authorizations/authorization_A/revoke",
      {
        ...authorization,
        headers: { ...authorization.headers, "X-Serverless-Authorization": "Bearer forged" },
      },
    ],
    [prefix + "/recovery-authorizations/authorization_A", authorization],
    [prefix + "/archive/extra", write],
    ["/api/v2/vaults/%76ault_A/archive", {}],
    ["https://evil.test" + prefix + "/archive", {}],
    [prefix + "/archive", { ...write, method: "DELETE" }],
  ];
  for (const [path, options] of attempts)
    await assert.rejects(
      h.actions.requestPrivate("agent-hub", path, "a:1", options),
      /Invalid private API/,
    );
  assert.equal(tokens, 1);
  assert.equal(h.requests.length, 1);
  h.unmount();
});

test("lifecycle archive and authorization budgets are enforced independently before credential access", async () => {
  let tokens = 0;
  const h = mountProvider({ fetchOwnerConfig: async () => configResponse(false, true) });
  h.emitUser({ uid: "a", getIdToken: async () => `test-token-${++tokens}` });
  await settle();
  const prefix = "/api/v2/vaults/vault_A";
  const command = { protected: "AA", payload: "AA", signature: "AA" };
  const nearCommand = { ...command, payload: "A".repeat(8100) };
  const authorization = { contractVersion: version, command: nearCommand };
  assert.ok(new TextEncoder().encode(JSON.stringify(nearCommand)).byteLength <= 8192);
  assert.ok(new TextEncoder().encode(JSON.stringify(authorization)).byteLength > 8192);
  for (const [path, method, json] of [
    [
      prefix + "/archive",
      "PUT",
      { contractVersion: version, archive: { ciphertext: "A".repeat(65536) }, command },
    ],
    [
      prefix + "/archive",
      "PUT",
      { contractVersion: version, archive: {}, command: { ...command, payload: "A".repeat(8192) } },
    ],
    [prefix + "/recovery-authorizations", "POST", authorization],
    [prefix + "/recovery-authorizations/authorization_A/revoke", "POST", authorization],
  ])
    await assert.rejects(
      h.actions.requestPrivate("agent-hub", path, "a:1", {
        method,
        json,
        headers: operationHeaders(),
      }),
      /Invalid private API/,
    );
  assert.equal(tokens, 1);
  assert.equal(h.requests.length, 1);
  h.unmount();
});

test("archive deletion browser admission keeps three fixed routes, original bytes and independent root bounds", async () => {
  let tokens = 0;
  const h = mountProvider({ fetchOwnerConfig: async () => configResponse(false, true) });
  h.emitUser({ uid: "a", getIdToken: async () => `test-token-${++tokens}` });
  await settle();
  const base = "/api/v2/vaults/vault_A",
    command = { protected: "e30", payload: "e30", signature: "AA" };
  const body = { contractVersion: version, command };
  for (const [path, json, headers] of [
    [base + "/archive-deletions", body, operationHeaders()],
    [
      base + "/archive-deletion-withdrawals",
      { ...body, deletionCommand: command },
      operationHeaders(),
    ],
    [base + "/archive-deletion-checks", body, {}],
  ]) {
    await h.actions.requestPrivate("agent-hub", path, "a:1", { method: "POST", json, headers });
    assert.equal(h.requests.at(-1)[0], "/api/private/agent-hub" + path);
    assert.deepEqual(JSON.parse(h.requests.at(-1)[1].body), json);
  }
  const before = { tokens, requests: h.requests.length };
  for (const [path, json, headers] of [
    [base + "/archive-deletion-checks", body, operationHeaders()],
    [base + "/archive-deletions", { ...body, ownerSubject: "selected_owner" }, operationHeaders()],
    [
      base + "/archive-deletion-withdrawals",
      { ...body, deletionCommand: { ...command, payload: "A".repeat(8192) } },
      operationHeaders(),
    ],
    [
      base + "/archive-deletion-withdrawals",
      { ...body, deletionCommand: { ...command, privateKey: "PRIVATE_CANARY" } },
      operationHeaders(),
    ],
    [
      base + "/archive-deletion-withdrawals",
      { ...body, deletionCommand: command },
      operationHeaders({ "X-FolioView-Author-Key": "A".repeat(43) }),
    ],
    [base + "/archive-deletion-checks?owner=other", body, {}],
  ])
    await assert.rejects(
      h.actions.requestPrivate("agent-hub", path, "a:1", { method: "POST", json, headers }),
      /Invalid private API/,
    );
  assert.equal(tokens, before.tokens);
  assert.equal(h.requests.length, before.requests);
  h.unmount();
});

test("Hub owner queries reject duplicate, unknown, malformed and out-of-range values before retrieving a token", async () => {
  let tokens = 0;
  const h = mountProvider({ fetchOwnerConfig: async () => configResponse(false, true) });
  h.emitUser({ uid: "a", getIdToken: async () => `test-token-${++tokens}` });
  await settle();
  for (const path of [
    "/api/v2/tasks?ownerUid=b",
    "/api/v2/tasks?limit=1&limit=2",
    "/api/v2/tasks?limit=0",
    "/api/v2/tasks?limit=51",
    "/api/v2/tasks?limit=01",
    "/api/v2/tasks?cursor=",
    "/api/v2/tasks?cursor=" + "A".repeat(2049),
    "/api/v2/tasks?cursor=%",
    "/api/v2/tasks?cursor=%2F",
    "/api/v2/tasks?",
    "/api/v2/tasks?&",
    "/api/v2/tasks?limit=1&",
    "/api/v2/tasks/task_A?limit=1",
    "/api/v2/results?filter=everything",
    "/api/v2/results?taskId=owner%2Ftask",
    "/api/v2/results?cursor=a&cursor=b",
    "/api/v2/results/counts?limit=1",
    "/api/v2/results/counts?taskId=a&taskId=b",
    "/api/v2/results/result_A?revision=33",
    "/api/v2/results/result_A?revision=01",
    "/api/v2/results/result_A?deliveryRevision=0",
    "/api/v2/results/result_A?deliveryRevision=9007199254740992",
    "/api/v2/results/result_A/revisions/33/evidence",
    "/api/v2/results/result_A/revisions/1/registries/33",
    "/api/v2/tasks/task_A/versions/51",
    "/api/v2/tasks/task_A/versions/01",
    "/api/v2/vaults/current?owner=a",
    "/api/v2/resources/catalogue?kind=holdings",
    "/api/v2/tasks/%41",
    "/api/v2/tasks/task_A#fragment",
  ])
    await assert.rejects(h.actions.requestPrivate("agent-hub", path, "a:1"), /Invalid private API/);
  assert.equal(tokens, 1);
  assert.equal(h.requests.length, 1);
  h.unmount();
});

test("Hub owner rejects authorization flow, agent protocols, internal/helper paths and header/body bypasses", async () => {
  let tokens = 0;
  const h = mountProvider({ fetchOwnerConfig: async () => configResponse(false, true) });
  h.emitUser({ uid: "a", getIdToken: async () => `test-token-${++tokens}` });
  await settle();
  const state = "/api/v2/results/result_A/state";
  const good = {
    method: "PATCH",
    json: { contractVersion: version, command: {} },
    headers: operationHeaders({ "X-FolioView-Author-Key": author }),
  };
  const attempts = [
    ["/api/v2/agent-authorizations/request_A", {}],
    ...["claim", "prepare", "prepare-encrypted", "decision"].map((action) => [
      "/api/v2/agent-authorizations/request_A/" + action,
      { method: "POST", json: { contractVersion: version } },
    ]),
    ["/oauth/token", { method: "POST" }],
    ["/mcp/v2", { method: "POST" }],
    ["/.well-known/jwks.json", {}],
    ["/internal/v2/source-fences", { method: "POST" }],
    ["/agent/v2/helper/worker.js", {}],
    ["/agent/v2/tasks/task_A", {}],
    ["https://evil.test/api/v2/tasks", {}],
    ["//evil.test/api/v2/tasks", {}],
    [state, { ...good, method: "PUT" }],
    [state, { ...good, json: { ...good.json, ownerUid: "b" } }],
    [state, { ...good, headers: operationHeaders() }],
    [
      state,
      { ...good, headers: { ...good.headers, "X-Serverless-Authorization": "Bearer forged" } },
    ],
    [state, { ...good, headers: { ...good.headers, "X-FolioView-Delegation": "forged" } }],
    [state, { ...good, headers: { ...good.headers, Origin: "https://evil.test" } }],
    [state, { ...good, headers: { ...good.headers, Cookie: "fv_oauth_flow=forged" } }],
    ["/api/v2/resources/catalogue", { json: { contractVersion: version } }],
    [
      "/api/v2/tasks",
      {
        method: "POST",
        json: { contractVersion: version, expectedVersion: 0, resourceBindings: [], envelope: {} },
        headers: good.headers,
      },
    ],
    [
      "/api/v2/agent-connections/connection_A/revoke",
      { method: "POST", json: { contractVersion: version }, headers: good.headers },
    ],
    [
      "/api/v2/agent-connections/connection_A/tasks/task_A/preparation/commit",
      { method: "POST", json: { contractVersion: version, objects: [] }, headers: good.headers },
    ],
  ];
  for (const [path, options] of attempts)
    await assert.rejects(
      h.actions.requestPrivate("agent-hub", path, "a:1", options),
      /Invalid private API/,
    );
  assert.equal(tokens, 1);
  assert.equal(h.requests.length, 1);
  h.unmount();
});

test("Hub owner write budgets reject oversized state, source control, commit and task bodies before token access", async () => {
  let tokens = 0;
  const h = mountProvider({ fetchOwnerConfig: async () => configResponse(false, true) });
  h.emitUser({ uid: "a", getIdToken: async () => `test-token-${++tokens}` });
  await settle();
  const headers = operationHeaders({ "X-FolioView-Author-Key": author });
  for (const [path, method, json, selectedHeaders] of [
    [
      "/api/v2/results/result_A/state",
      "PATCH",
      { contractVersion: version, command: "A".repeat(65536) },
      headers,
    ],
    [
      "/api/v2/vaults/vault_A/holdings-sources/source_A",
      "POST",
      { contractVersion: version, command: "A".repeat(66560) },
      headers,
    ],
    [
      "/api/v2/agent-connections/connection_A/tasks/task_A/preparation/commit",
      "POST",
      { contractVersion: version, objects: ["A".repeat(8192)] },
      operationHeaders(),
    ],
    [
      "/api/v2/tasks",
      "POST",
      {
        contractVersion: version,
        taskId: "task_A",
        expectedVersion: 0,
        resourceBindings: [],
        envelope: "A".repeat(589824),
      },
      headers,
    ],
  ])
    await assert.rejects(
      h.actions.requestPrivate("agent-hub", path, "a:1", {
        method,
        json,
        headers: selectedHeaders,
      }),
      /Invalid private API/,
    );
  assert.equal(tokens, 1);
  assert.equal(h.requests.length, 1);
  h.unmount();
});

test("Hub proxy preserves pending-token account switch, logout, cancellation and late401 fences", async () => {
  for (const transition of ["switch", "logout", "abort"]) {
    const token = deferred();
    let attempts = 0;
    const h = mountProvider({
      fetchOwnerConfig: async () => configResponse(false, true),
      fetchProfile: async (_url, options) =>
        profileResponse(options.headers.Authorization.endsWith("-b") ? "b" : "a"),
    });
    h.emitUser({
      uid: "a",
      getIdToken: () => (++attempts === 1 ? Promise.resolve("test-token-a") : token.promise),
    });
    await settle();
    const controller = new AbortController();
    const pending = h.actions.requestPrivate(
      "agent-hub",
      "/api/v2/persistent-results/vault_A/presult_A",
      "a:1",
      {
        signal: controller.signal,
      },
    );
    const rejected = assert.rejects(pending, /account session changed/);
    if (transition === "switch") h.emitUser(user("b"));
    if (transition === "logout") await h.actions.signOut();
    if (transition === "abort") controller.abort();
    await settle();
    token.resolve("late-test-token-a");
    await rejected;
    assert.ok(h.requests.every(([url]) => url.endsWith("/api/v1/me")));
    h.unmount();
  }
  const reply = deferred();
  const h = mountProvider({
    fetchOwnerConfig: async () => configResponse(false, true),
    fetchProfile: async (url, options) =>
      url.endsWith("/api/v1/me")
        ? profileResponse(options.headers.Authorization.endsWith("-b") ? "b" : "a")
        : reply.promise,
  });
  h.emitUser(user("a"));
  await settle();
  const pending = h.actions.requestPrivate(
    "agent-hub",
    "/api/v2/persistent-results/vault_A/presult_A",
    "a:1",
  );
  const rejected = assert.rejects(pending, /account session changed/);
  await settle();
  h.emitUser(user("b"));
  await settle();
  reply.resolve({ ok: false, status: 401 });
  await rejected;
  assert.equal(h.state().profile.uid, "b");
  h.unmount();
});

test("Hub active401 invalidates identity while infrastructure503 preserves the owner", async () => {
  for (const status of [503, 401]) {
    const h = mountProvider({
      fetchOwnerConfig: async () => configResponse(false, true),
      fetchProfile: async (url) =>
        url.endsWith("/api/v1/me") ? profileResponse("a") : { ok: false, status },
    });
    h.emitUser(user("a"));
    await settle();
    const pending = h.actions.requestPrivate("agent-hub", "/api/v2/resources/catalogue", "a:1");
    if (status === 401) {
      await assert.rejects(pending, /account session changed/);
      assert.equal(h.state().profile, null);
    } else {
      assert.equal((await pending).status, 503);
      assert.equal(h.state().profile.uid, "a");
    }
    h.unmount();
  }
});

test("Hub legacy direct transport exists only for explicit development loopback testing", async () => {
  for (const [mode, hostname, origin, enabled] of [
    ["development", "localhost", "http://127.0.0.1:8788", true],
    ["development", "127.0.0.1", "https://localhost:8788", true],
    ["production", "localhost", "http://localhost:8788", false],
    ["development", "folioview.example.test", "http://localhost:8788", false],
    ["development", "localhost", "https://hub.example.test", false],
    ["development", "localhost", "http://localhost.evil.test:8788", false],
  ]) {
    const h = mountProvider({
      fetchOwnerConfig: async () => configResponse(false, false),
      hostname,
      env: { NODE_ENV: mode, NEXT_PUBLIC_AGENT_HUB_API_BASE_URL: origin },
    });
    h.emitUser(user("a"));
    await settle();
    assert.equal(h.actions.agentHubConfigured, enabled);
    if (enabled) {
      await h.actions.requestPrivate("agent-hub", "/api/v2/vaults/current", "a:1");
      assert.equal(h.requests.at(-1)[0], origin + "/api/v2/vaults/current");
    } else
      await assert.rejects(
        h.actions.requestPrivate("agent-hub", "/api/v2/vaults/current", "a:1"),
        /not configured/,
      );
    h.unmount();
  }
});

test("manual follows permits only fixed User GET and bounded CAS PUT before obtaining a token", async () => {
  const h = mountProvider();
  const account = user("a");
  h.emitUser(account);
  await settle();
  let tokens = 0;
  account.getIdToken = async () => {
    tokens++;
    return "synthetic-token";
  };
  const valid = {
    expectedRevision: 0,
    items: [{ name: "Synthetic", handleOrUrl: "@synthetic", note: "" }],
  };
  await h.actions.requestPrivate("user", "/api/v1/channel-follows", "a:1");
  await h.actions.requestPrivate("user", "/api/v1/channel-follows", "a:1", {
    method: "PUT",
    json: valid,
  });
  assert.equal(tokens, 2);
  const last = h.requests.at(-1);
  assert.equal(last[0], "http://localhost:8000/api/v1/channel-follows");
  assert.equal(last[1].credentials, "omit");
  assert.equal(last[1].redirect, "error");
  assert.equal(
    last[1].body,
    JSON.stringify({
      ...valid,
      items: [{ ...valid.items[0], handleOrUrl: "https://www.youtube.com/@synthetic" }],
    }),
  );
  const cases = [
    ["user", "/api/v1/channel-follows?owner=b", {}],
    ["user", "/api/v1/channel-follows/item", {}],
    ["config", "/api/v1/channel-follows", {}],
    ["user", "/api/v1/channel-follows", { method: "DELETE" }],
    ["user", "/api/v1/channel-follows", { method: "POST", json: valid }],
    ["user", "/api/v1/channel-follows", { json: valid }],
    ["user", "/api/v1/channel-follows", { method: "PUT" }],
    ["user", "/api/v1/channel-follows", { headers: { Authorization: "Bearer arbitrary" } }],
    ["user", "/api/v1/channel-follows", { method: "PUT", json: { ...valid, owner: "b" } }],
    [
      "user",
      "/api/v1/channel-follows",
      { method: "PUT", json: { ...valid, expectedRevision: -1 } },
    ],
    [
      "user",
      "/api/v1/channel-follows",
      {
        method: "PUT",
        json: { ...valid, items: [{ ...valid.items[0], handleOrUrl: "https://evil.test/@a" }] },
      },
    ],
    [
      "user",
      "/api/v1/channel-follows",
      {
        method: "PUT",
        json: {
          ...valid,
          items: Array.from({ length: 50 }, (_, i) => ({
            name: "A",
            handleOrUrl: `@a${i}`,
            note: "字".repeat(1000),
          })),
        },
      },
    ],
  ];
  for (const [service, route, options] of cases)
    await assert.rejects(h.actions.requestPrivate(service, route, "a:1", options));
  assert.equal(tokens, 2, "invalid route/body never requests an SDK token");
  h.unmount();
});

test("owner consent uses only a verified fixed Hub bridge and a fresh raw credential after body checks", async () => {
  const h = mountProvider({ fetchOwnerConfig: async () => configResponse(true, true) });
  let tokens = 0;
  h.emitUser({
    uid: "a",
    getIdToken: async () => {
      tokens++;
      return "RAW.JWT.fixture";
    },
  });
  await settle();
  const calls = [],
    bridge = {
      testVerifiedNativeBridge: true,
      hubOrigin: "https://agent-hub-api-123456789.northamerica-northeast2.run.app",
      isLive: () => true,
      async request(...args) {
        calls.push(args);
        return { recorded: true };
      },
    };
  const key = h.actions.sessionKey,
    before = tokens;
  await h.actions.requestNativeAccount(
    bridge,
    "pending",
    { contractVersion: "folioview.agent-workspace.v2.0" },
    key,
  );
  assert.equal(tokens, before + 1);
  assert.equal(calls[0][2], "RAW.JWT.fixture");
  assert.equal(calls[0][0], "pending");
  await assert.rejects(
    h.actions.requestNativeAccount(
      { ...bridge, testVerifiedNativeBridge: false },
      "pending",
      { contractVersion: "folioview.agent-workspace.v2.0" },
      key,
    ),
  );
  await assert.rejects(
    h.actions.requestNativeAccount(
      bridge,
      "decision",
      { contractVersion: "folioview.agent-workspace.v2.0", decision: "approve", signedGrants: [] },
      key,
    ),
  );
  await assert.rejects(
    h.actions.requestNativeAccount(
      bridge,
      "pending",
      { contractVersion: "folioview.agent-workspace.v2.0", privateKey: "CANARY" },
      key,
    ),
  );
  assert.equal(tokens, before + 1);
  assert.equal(calls.length, 1);
  h.unmount();
});
test("owner consent never retrieves or sends a credential to a different configured Hub origin", async () => {
  const h = mountProvider({
    fetchOwnerConfig: async () => configResponse(true, true),
    fetchLinkConfig: async () => ({
      schemaVersion: 1,
      enabled: true,
      hubOrigin: "https://agent-hub-api-987654321.northamerica-northeast2.run.app",
    }),
  });
  let tokens = 0,
    calls = 0;
  h.emitUser({
    uid: "a",
    getIdToken: async () => {
      tokens++;
      return "RAW.JWT.fixture";
    },
  });
  await settle();
  const before = tokens,
    bridge = {
      testVerifiedNativeBridge: true,
      hubOrigin: "https://agent-hub-api-123456789.northamerica-northeast2.run.app",
      isLive: () => true,
      request: async () => calls++,
    };
  await assert.rejects(
    h.actions.requestNativeAccount(
      bridge,
      "pending",
      { contractVersion: "folioview.agent-workspace.v2.0" },
      h.actions.sessionKey,
    ),
  );
  assert.equal(tokens, before);
  assert.equal(calls, 0);
  h.unmount();
});
test("a delayed owner-consent token cannot cross account changes or a closed browser port", async () => {
  const h = mountProvider({
    fetchOwnerConfig: async () => configResponse(true, true),
    fetchProfile: async (_url, init) =>
      profileResponse(init.headers.Authorization.includes("b") ? "b" : "a"),
  });
  const token = deferred();
  let wait = false,
    live = true,
    sends = 0;
  const a = { uid: "a", getIdToken: async () => (wait ? token.promise : "RAW.a.fixture") };
  h.emitUser(a);
  await settle();
  wait = true;
  const bridge = {
    testVerifiedNativeBridge: true,
    hubOrigin: "https://agent-hub-api-123456789.northamerica-northeast2.run.app",
    isLive: () => live,
    request: async () => sends++,
  };
  const pending = h.actions.requestNativeAccount(
    bridge,
    "pending",
    { contractVersion: "folioview.agent-workspace.v2.0" },
    h.actions.sessionKey,
  );
  await settle();
  h.emitUser({ uid: "b", getIdToken: async () => "RAW.b.fixture" });
  await settle();
  live = false;
  token.resolve("RAW.old.fixture");
  await assert.rejects(pending, { name: "SessionChangedError" });
  assert.equal(sends, 0);
  h.unmount();
});

for (const service of ["agent-hub", "portfolio"])
  test(`${service} admits only closed Root cancellation routes and full operation identifiers before token access`, async () => {
    let tokens = 0;
    const h = mountProvider({ fetchOwnerConfig: async () => configResponse(true, true) });
    h.emitUser({ uid: "a", getIdToken: async () => `test-token-${++tokens}` });
    await settle();
    const prefix =
        service === "agent-hub" ? "/api/v2/tasks/task_A" : "/api/v2/holdings/sources/source_A",
      version = "folioview.agent-workspace.v2.0",
      op = "_".repeat(22),
      body = {
        contractVersion: version,
        command: { protected: "e30", payload: "e30", signature: "AA" },
      },
      write = { method: "POST", json: body, headers: { "Idempotency-Key": op } };
    for (const path of [prefix + "/operations/" + op, prefix + "/operation-cancellations/" + op])
      await h.actions.requestPrivate(service, path, "a:1");
    await h.actions.requestPrivate(service, prefix + "/operation-cancellations", "a:1", write);
    const count = tokens,
      requests = h.requests.length;
    for (const [route, options] of [
      [prefix + "/operation-cancellations?", write],
      [prefix + "/operation-cancellations/short", {}],
      [prefix + "/operation-cancellations/" + op + "/extra", {}],
      [prefix + "/operation-cancellations", { ...write, headers: {} }],
      ...[
        "X-FolioView-Author-Key",
        "X-FolioView-Authority-Delegation",
        "X-Serverless-Authorization",
      ].map((name) => [
        prefix + "/operation-cancellations",
        { ...write, headers: { ...write.headers, [name]: "forged" } },
      ]),
      [
        prefix + "/operation-cancellations",
        { ...write, json: { ...body, ownerSubject: "selected" } },
      ],
      [
        prefix + "/operation-cancellations",
        { ...write, json: { ...body, command: { ...body.command, privateKey: "CANARY" } } },
      ],
      [
        prefix + "/operation-cancellations",
        { ...write, json: { ...body, command: { ...body.command, payload: "A".repeat(8192) } } },
      ],
    ])
      await assert.rejects(
        h.actions.requestPrivate(service, route, "a:1", options),
        /Invalid private API/,
      );
    assert.equal(tokens, count);
    assert.equal(h.requests.length, requests);
    h.unmount();
  });

test("opt-in display GETs coalesce transport without sharing cancellation or persisting responses", async () => {
  const gate = deferred();
  const h = mountProvider({
    fetchProfile: async (url) => (url.endsWith("/api/v1/me") ? profileResponse("a") : gate.promise),
  });
  h.emitUser(user("a"));
  await settle();
  const a = new AbortController(),
    b = new AbortController();
  const first = h.actions.requestPrivate("user", "/api/v1/watchlist", "a:1", {
    coalesceDisplay: true,
    signal: a.signal,
  });
  const rejected = assert.rejects(first, /cancelled|session changed/);
  const second = h.actions.requestPrivate("user", "/api/v1/watchlist", "a:1", {
    coalesceDisplay: true,
    signal: b.signal,
  });
  await settle();
  assert.equal(h.requests.filter(([url]) => url.endsWith("/api/v1/watchlist")).length, 1);
  a.abort();
  await rejected;
  gate.resolve(new Response("[]", { headers: { "content-type": "application/json" } }));
  assert.equal(await (await second).text(), "[]");
  assert.equal(h.state().profile.uid, "a");
});

test("task-center and provider controls cross the real browser boundary with closed paths, bodies and headers", async () => {
  const h = mountProvider({ fetchOwnerConfig: async () => configResponse(false, true) });
  h.emitUser(user("a"));
  await settle();
  const OPERATION = operationHeaders()["Idempotency-Key"];
  const root = { protected: "YQ", payload: "Yg", signature: "Yw" };
  const base = "/api/v3/task-center/vault_A/tasks/task_A";
  const cases = [
    ["/api/v3/task-center/capabilities"],
    [base],
    [base + "/manual"],
    [base + "/manual/" + OPERATION],
    [base + "/operations/" + OPERATION],
    ["/api/v3/provider-connections/capabilities"],
    ["/api/v3/provider-connections/vault_A/summary"],
    ["/api/v3/provider-connections/vault_A/display"],
    ["/api/v3/provider-connections/vault_A/muse"],
    ["/api/v3/provider-connections/vault_A/chatgpt/operations/" + OPERATION],
    [base + "/commands", { command: root }, true],
    [base + "/manual", { command: root }, true],
    [base + "/results/query", { request: { limit: 20, cursor: null } }],
    [
      base + "/progress/query",
      { request: { requestId: OPERATION, assignmentIds: ["assignment_A"] } },
    ],
    ["/api/v3/task-center/vault_A/trash/query", { cursor: null }],
    [base + "/operations/" + OPERATION + "/cancel", { fingerprint: "a".repeat(64) }],
    [base + "/manual/" + OPERATION + "/cancel", {}],
    [base + "/maintenance", {}],
    ["/api/v3/provider-connections/vault_A/muse/commands", { command: { approval: root } }, true],
  ];
  for (const [path, body, operation] of cases) {
    await h.actions.requestPrivate(
      "agent-hub",
      path,
      "a:1",
      body === undefined
        ? {}
        : {
            method: "POST",
            json: { contractVersion: version, ...body },
            headers: operation ? operationHeaders() : {},
          },
    );
    const [url, options] = h.requests.at(-1);
    assert.ok(url.endsWith(path));
    assert.equal(options.headers.Authorization, "Bearer test-token-a");
    assert.equal(options.cache, "no-store");
    if (operation) assert.equal(options.headers["Idempotency-Key"], OPERATION);
  }
  const sent = h.requests.length;
  for (const [path, options] of [
    [base + "?limit=20", {}],
    [
      base + "/results/query?cursor=x",
      { method: "POST", json: { contractVersion: version, request: {} } },
    ],
    [
      base + "/commands",
      {
        method: "POST",
        json: { contractVersion: version, command: root, ownerSubject: "forged" },
        headers: operationHeaders(),
      },
    ],
    [base + "/manual", { method: "POST", json: { contractVersion: version, command: root } }],
    [
      base + "/maintenance",
      {
        method: "POST",
        json: { contractVersion: version },
        headers: { Authorization: "Bearer forged" },
      },
    ],
    ["/api/v3/provider-connections/vault_A/unknown", {}],
    ["/api/v3/provider-connections/vault_A/summary?owner=other", {}],
    ["/api/v3/provider-connections/vault_A/display?owner=other", {}],
    ["/api/v3/provider-connections/vault_A/display", { method: "POST", json: {} }],
    ["/api/v3/provider-connections/vault_A/summary", { method: "POST", json: {} }],
    [
      "/api/v3/provider-connections/vault_A/summary",
      { headers: { "X-FolioView-Delegation": "forged" } },
    ],
  ])
    await assert.rejects(
      h.actions.requestPrivate("agent-hub", path, "a:1", options),
      /Invalid private API/,
    );
  assert.equal(h.requests.length, sent);
  h.unmount();
});

test("display-name read/write/original lookup cross the real browser boundary without private selectors", async () => {
  const h = mountProvider({ fetchOwnerConfig: async () => configResponse(false, true) });
  h.emitUser(user("a"));
  await settle();
  const base = "/api/v3/private-display-names/vault_A/holdings/source_A",
    command = { protected: "YQ", payload: "Yg", signature: "Yw" };
  for (const path of [
    "/api/v3/private-display-names/capabilities",
    "/api/v3/private-display-names/vault_A/holdings",
    base,
    base + "/operations/" + operation,
  ])
    await h.actions.requestPrivate("agent-hub", path, "a:1");
  await h.actions.requestPrivate("agent-hub", base + "/commands", "a:1", {
    method: "POST",
    json: { contractVersion: version, command },
    headers: operationHeaders(),
  });
  assert.equal(JSON.parse(h.requests.at(-1)[1].body).command.payload, "Yg");
  const sent = h.requests.length;
  for (const [path, options] of [
    [base + "?owner=other", {}],
    [
      base + "/commands",
      {
        method: "POST",
        json: { contractVersion: version, command, displayName: "Plaintext" },
        headers: operationHeaders(),
      },
    ],
    [
      base + "/commands",
      {
        method: "POST",
        json: { contractVersion: version, command: { ...command, payload: "A".repeat(13000) } },
        headers: operationHeaders(),
      },
    ],
    [
      base + "/commands",
      {
        method: "POST",
        json: { contractVersion: version, command },
        headers: { ...operationHeaders(), "X-FolioView-Delegation": "forged" },
      },
    ],
  ])
    await assert.rejects(
      h.actions.requestPrivate("agent-hub", path, "a:1", options),
      /Invalid private API/,
    );
  assert.equal(h.requests.length, sent);
  h.unmount();
});

test("task packet queries use the two-read transport queue and never mutation headers", async () => {
  const pending = [];
  const h = mountProvider({
    fetchOwnerConfig: async () => configResponse(false, true),
    fetchProfile: (url, options) =>
      String(url).includes("/tasks/packets/query")
        ? new Promise((resolve) => pending.push({ resolve, options }))
        : Promise.resolve(profileResponse("a")),
  });
  h.emitUser(user("a"));
  await settle();
  const controls = Array.from({ length: 3 }, () => new AbortController());
  const calls = controls.map((c) =>
    h.actions.requestPrivate("agent-hub", "/api/v2/tasks/packets/query", "a:1", {
      method: "POST",
      signal: c.signal,
      json: { contractVersion: version, taskIds: ["task_A"] },
    }),
  );
  const cancelled = assert.rejects(calls[2]);
  await settle();
  assert.equal(pending.length, 2);
  controls[2].abort();
  await cancelled;
  for (const p of pending) {
    assert.equal(p.options.headers["Idempotency-Key"], undefined);
    assert.equal(p.options.headers["X-FolioView-Author-Key"], undefined);
    p.resolve(Response.json({ readOnly: true }));
  }
  await Promise.all(calls.slice(0, 2));
  h.unmount();
});
test("task packet query body and selector validation happen before token access", async () => {
  let tokens = 0;
  const h = mountProvider({ fetchOwnerConfig: async () => configResponse(false, true) });
  h.emitUser({ uid: "a", getIdToken: async () => `test-token-${++tokens}` });
  await settle();
  const before = tokens,
    requests = h.requests.length,
    path = "/api/v2/tasks/packets/query";
  for (const [route, body, headers] of [
    [path + "?owner=foreign", { contractVersion: version, taskIds: ["task_A"] }, {}],
    ...[
      [],
      ["task_A", "task_A"],
      [true],
      ["../private"],
      Array.from({ length: 5 }, (_, n) => `task_${n}`),
    ].map((taskIds) => [path, { contractVersion: version, taskIds }, {}]),
    [path, { contractVersion: version, taskIds: ["task_A"], title: "PRIVATE" }, {}],
    [path, { contractVersion: version, taskIds: ["task_A"] }, operationHeaders()],
  ])
    await assert.rejects(
      h.actions.requestPrivate("agent-hub", route, "a:1", { method: "POST", json: body, headers }),
      /Invalid private API/,
    );
  assert.equal(tokens, before);
  assert.equal(h.requests.length, requests);
  h.unmount();
});

test("cancelling a stalled token SDK read settles without invalidating the signed-in account", async () => {
  const h = mountProvider({ fetchOwnerConfig: async () => configResponse(false, true) });
  const current = user("a");
  h.emitUser(current);
  await settle();
  current.getIdToken = () => new Promise(() => {});
  const controller = new AbortController(),
    before = h.requests.length;
  const pending = h.actions.requestPrivate("agent-hub", "/api/v2/tasks", "a:1", {
    signal: controller.signal,
  });
  const rejected = assert.rejects(pending, /session changed/);
  controller.abort();
  await rejected;
  assert.equal(h.state().status, "authenticated");
  assert.equal(h.requests.length, before);
  h.unmount();
});

test("Traditional language store crosses the actual authenticated Config boundary and reloads its saved selection", async () => {
  const { LanguagePreferenceStore } = require("./resource-library-helpers.cjs").compile(
    "../lib/language-preferences-store.ts",
    { "./language-preferences": languageContracts },
    { setTimeout, clearTimeout },
  );
  let remote = { preferences: null, version: 0 };
  const harness = mountProvider({
    env: { NEXT_PUBLIC_CONFIG_API_BASE_URL: "https://config.example.test" },
    fetchProfile: async (url, options) => {
      if (url.endsWith("/api/v1/me")) return profileResponse("a");
      if (options.method === "GET") {
        assert.equal(url, "https://config.example.test/api/v2/preferences");
        return Response.json({
          ui: { state: "available", preferences: null, version: 0 },
          language: { state: "available", ...remote },
          currency: { state: "unavailable" },
          effective: {},
        });
      }
      assert.equal(url, "https://config.example.test/api/v2/preferences/language");
      if (options.method === "PUT") {
        const body = JSON.parse(options.body);
        assert.equal(body.expectedVersion, remote.version);
        remote = { preferences: { language: body.language }, version: remote.version + 1 };
      }
      return Response.json(remote);
    },
  });
  harness.emitUser(user("a"));
  await settle();
  const make = () =>
    new LanguagePreferenceStore(
      "a:1",
      (path, options) => harness.actions.requestPrivate("config", path, "a:1", options),
      () => {},
    );
  const first = make();
  let restored;
  try {
    first.start();
    await settle();
    first.select("zh-Hant");
    await settle();
    assert.equal(first.state.error, null);
    assert.equal(first.state.selected, "zh-Hant");
    restored = make();
    restored.start();
    await settle();
    assert.equal(restored.state.selected, "zh-Hant");
    assert.deepEqual(
      harness.requests.slice(1).map(([, o]) => o.method),
      ["GET", "PUT", "GET"],
    );
    for (const [, options] of harness.requests.slice(1)) {
      assert.equal(options.headers.Authorization, "Bearer test-token-a");
      assert.equal(options.cache, "no-store");
      assert.equal(options.credentials, "omit");
    }
    harness.emitUser(user("b"));
    await settle();
    const count = harness.requests.length;
    await assert.rejects(
      harness.actions.requestPrivate("config", "/api/v2/preferences/language", "a:1"),
      /account session changed/,
    );
    assert.equal(harness.requests.length, count);
  } finally {
    first.dispose();
    restored?.dispose();
    harness.unmount();
  }
});

test("three preference views coalesce into one scoped read and refresh without legacy GETs", async () => {
  let loads = 0;
  const harness = mountProvider({
    fetchProfile: async (url, options) => {
      const owner = options.headers.Authorization.endsWith("-a") ? "a" : "b";
      if (url.endsWith("/api/v1/me")) return profileResponse(owner);
      assert.ok(url.endsWith("/api/v2/preferences"));
      assert.equal(options.method, "GET");
      loads++;
      return Response.json({
        ui: { state: "available", preferences: null, version: 0 },
        language: {
          state: "available",
          preferences: { language: owner === "a" ? "zh-Hant" : "en" },
          version: loads,
        },
        currency: { state: "unavailable" },
        effective: {},
      });
    },
  });
  try {
    harness.emitUser(user("a"));
    await settle();
    const read = (path, preferenceRead = "cached", key = "a:1") =>
      harness.actions.requestPrivate("config", path, key, { preferenceRead });
    const language = "/api/v2/preferences/language";
    const [ui, choice, currency] = await Promise.all([
      read("/api/v1/preferences"),
      read(language),
      read("/api/v2/preferences/currency"),
    ]);
    assert.equal(loads, 1);
    assert.deepEqual(await ui.json(), { preferences: null, version: 0 });
    assert.equal((await choice.json()).preferences.language, "zh-Hant");
    assert.equal(currency.status, 503);
    assert.equal((await (await read(language)).json()).version, 1);
    const sameFlight = await Promise.all([read(language, "fresh"), read(language, "fresh")]);
    assert.equal(loads, 2);
    for (const response of sameFlight) assert.equal((await response.json()).version, 2);

    harness.emitUser(user("b"));
    await settle();
    await assert.rejects(read(language), /account session changed/);
    const byNewOwner = await read(language, "cached", harness.actions.sessionKey);
    assert.equal((await byNewOwner.json()).preferences.language, "en");
    assert.equal(loads, 3);
  } finally {
    harness.unmount();
  }
});

test("language endpoint admits only its exact Config route and closed CAS update before token lookup", async () => {
  const harness = mountProvider();
  let tokens = 0;
  harness.emitUser({ uid: "a", getIdToken: async () => (++tokens, "test-token-a") });
  await settle();
  const before = tokens;
  for (const [service, path] of [
    ["user", "/api/v2/preferences/language"],
    ["config", "/api/v2/preferences/language?uid=b"],
    ["config", "/api/v2/preferences/language/"],
    ["config", "https://other.test/api/v2/preferences/language"],
  ])
    await assert.rejects(harness.actions.requestPrivate(service, path, "a:1"));
  for (const options of [
    { method: "DELETE" },
    { method: "PUT" },
    { method: "GET", json: {} },
    { method: "POST", json: {} },
    { headers: { "X-User-Id": "b" } },
    ...[
      { language: "zh-TW", expectedVersion: 0 },
      { language: "zh-Hant", expectedVersion: -1 },
      { language: "en", expectedVersion: 0, theme: "dark" },
    ].map((json) => ({ method: "PUT", json })),
  ])
    await assert.rejects(
      harness.actions.requestPrivate("config", "/api/v2/preferences/language", "a:1", options),
    );
  assert.equal(tokens, before);
  assert.equal(harness.requests.length, 1);
  harness.unmount();
});

test("compound display local scope shares only equal-context GETs and never enters the transport", async () => {
  const gates = [],
    calls = [];
  const h = mountProvider({
    fetchOwnerConfig: async () => configResponse(false, true),
    fetchProfile: async (url, options) => {
      if (url.endsWith("/api/v1/me")) return profileResponse("a");
      const gate = deferred();
      gates.push(gate);
      calls.push({ url, options });
      return gate.promise;
    },
  });
  try {
    h.emitUser(user("a"));
    await settle();
    const a = new AbortController(),
      b = new AbortController();
    const options = (scope, signal) => ({
      coalesceDisplay: true,
      coalesceDisplayScope: scope,
      signal,
    });
    const first = h.actions.requestPrivate(
      "agent-hub",
      "/api/v3/resources/display",
      "a:1",
      options("scope_A", a.signal),
    );
    const rejected = assert.rejects(first, /cancelled|session changed/);
    const second = h.actions.requestPrivate(
      "agent-hub",
      "/api/v3/resources/display",
      "a:1",
      options("scope_A", b.signal),
    );
    const other = h.actions.requestPrivate(
      "agent-hub",
      "/api/v3/resources/display",
      "a:1",
      options("scope_B"),
    );
    await settle();
    assert.equal(calls.length, 2);
    for (const call of calls) {
      assert.equal(call.url, "/api/private/agent-hub/api/v3/resources/display");
      assert.equal(call.options.body, undefined);
      assert.equal(
        Object.keys(call.options.headers).sort().join(","),
        "Authorization,X-FolioView-Contract",
      );
      assert.ok(!JSON.stringify(call.options).includes("scope_"));
    }
    a.abort();
    await rejected;
    assert.equal(calls[0].options.signal.aborted, false);
    const queued = h.actions.requestPrivate(
      "agent-hub",
      "/api/v3/resources/display",
      "a:1",
      options("scope_C"),
    );
    await settle();
    assert.equal(calls.length, 2, "Physical two-read cap remains");
    gates[0].resolve(new Response("A"));
    assert.equal(await (await second).text(), "A");
    await settle();
    assert.equal(calls.length, 3);
    gates[1].resolve(new Response("B"));
    gates[2].resolve(new Response("C"));
    assert.equal(await (await other).text(), "B");
    assert.equal(await (await queued).text(), "C");
    const again = h.actions.requestPrivate(
      "agent-hub",
      "/api/v3/resources/display",
      "a:1",
      options("scope_A"),
    );
    await settle();
    assert.equal(calls.length, 4, "No settled response reuse");
    gates[3].resolve(new Response("new"));
    await again;
  } finally {
    h.unmount();
  }
});
test("compound GET admission and local key bound reject before token retrieval, including UTF-8 and delegated headers", async () => {
  let tokens = 0;
  const h = mountProvider({ fetchOwnerConfig: async () => configResponse(false, true) });
  try {
    h.emitUser({ uid: "a", getIdToken: async () => `test-token-${++tokens}` });
    await settle();
    const before = tokens,
      requests = h.requests.length;
    for (const [path, options] of [
      ["/api/v3/resources/display?", {}],
      ["/api/v3/resources/display?scope=A", {}],
      ["/api/v3/resources/display", { method: "POST" }],
      ["/api/v3/resources/display", { json: {} }],
      ...[
        "X-Serverless-Authorization",
        "X-FolioView-Authority-Delegation",
        "X-FolioView-Author-Key",
        "Idempotency-Key",
      ].map((k) => ["/api/v3/resources/display", { headers: { [k]: "forged" } }]),
      ...["", "x".repeat(8193), "界".repeat(2731)].map((key) => [
        "/api/v3/resources/display",
        { coalesceDisplay: true, coalesceDisplayScope: key },
      ]),
      ["/api/v3/resources/display", { coalesceDisplayScope: "scope" }],
      ["/api/v2/resources/catalogue", { coalesceDisplay: true, coalesceDisplayScope: "scope" }],
    ])
      await assert.rejects(
        h.actions.requestPrivate("agent-hub", path, "a:1", options),
        /Invalid private API/,
      );
    assert.equal(tokens, before);
    assert.equal(h.requests.length, requests);
  } finally {
    h.unmount();
  }
});

// Run the actual ResourcesView and both read hooks against the actual AuthProvider pool.
function mountCompoundResources(auth, f) {
  const { hooks, jsx, all } = require("./resource-ui-harness.cjs"),
    { compile, contracts, stocks } = require("./resource-library-helpers.cjs");
  const ui = hooks(),
    events = new Map();
  let active = true,
    visible = true,
    current,
    names,
    tree,
    opens = 0,
    workerError = null,
    clock = 100000,
    rootReads = 0,
    pending = 0;
  const globals = {
    Date: class extends Date {
      static now() {
        return clock;
      }
    },
    document: {
      get visibilityState() {
        return visible ? "visible" : "hidden";
      },
      addEventListener(k, fn) {
        if (!events.has(k)) events.set(k, new Set());
        events.get(k).add(fn);
      },
      removeEventListener: (k, fn) => events.get(k)?.delete(fn),
    },
    window: { setTimeout, clearTimeout },
    setTimeout,
    clearTimeout,
  };
  const ownerAuth = { useAuth: () => auth.actions };
  const namesModule = compile(
    "../components/useDisplayNames.ts",
    { react: ui.react, "./AuthProvider": ownerAuth },
    globals,
  );
  const hook = compile(
    "../components/useResourceLibrary.ts",
    {
      react: ui.react,
      "@/components/AuthProvider": ownerAuth,
      "@/lib/resource-library": contracts,
    },
    globals,
  );
  const lib = compile(
    "../components/ResourceLibrary.tsx",
    {
      react: ui.react,
      "react/jsx-runtime": { jsx, jsxs: jsx },
      "next-intl": { useTranslations: () => (k) => k },
      "./useResourceLibrary": hook,
      "./AuthProvider": ownerAuth,
      "@/lib/resource-library": contracts,
      "./ResourceLibrary.module.css": { __esModule: true, default: {} },
    },
    globals,
  );
  const view = compile(
    "../components/ResourcesPanel.tsx",
    {
      react: ui.react,
      "react/jsx-runtime": { jsx, jsxs: jsx },
      "next-intl": { useTranslations: () => (k) => k },
      "next/dynamic": { __esModule: true, default: () => () => null },
      "@/components/useHoldingsWorkspace": {},
      "@/lib/holdings-facts": compile("../lib/holdings-facts.ts"),
      "./HoldingsEditor": { __esModule: true, default: () => null },
      "./HoldingsValuation": { __esModule: true, default: () => null },
      "./ResourceLibrary": lib,
      "./PasskeyHelp": {},
      "./HoldingsSourceBar": {},
      "./useDisplayNames": {
        useDisplayNames: (...args) => (names = namesModule.useDisplayNames(...args)),
      },
      "./ResourcesPanel.module.css": { __esModule: true, default: {} },
    },
    globals,
  );
  const workspace = () => ({
    owner: f.state.owner,
    authenticated: true,
    configured: true,
    phase: f.state.eligible ? "unlocked" : "locked",
    vault: f.state.vault,
    vaultGeneration: f.state.generation,
    sources: f.state.sources,
    selectedSourceId: null,
    sourceMetadata: null,
    content: null,
    canWriteState: false,
    needsDeviceApproval: false,
    newSource: false,
    busy: null,
    error: "",
    resourceDisplay: {
      get readKey() {
        return f.state.proof?.context(() => f.state)?.coalesceScope ?? null;
      },
      prepare: () => f.state.proof?.context(() => f.state) ?? null,
    },
    refreshVault: async (signal) => {
      rootReads++;
      const reply = await auth.actions.requestPrivate(
        "agent-hub",
        "/api/v2/vaults/current",
        f.state.owner,
        { signal },
      );
      const data = await reply.json();
      await f.owner.session.acceptResultVault(structuredClone(data.vault));
      return data.vault;
    },
    openDisplayNames: async (refs, items) => {
      opens++;
      try {
        return await f.owner.session.openDisplayNames(structuredClone({ refs, items }));
      } catch (error) {
        workerError = { code: error.code, message: error.message };
        throw error;
      }
    },
    loadDisplayNamePending: async () => {
      pending++;
      return null;
    },
    readStored: async () => {
      throw Error("Read-only view cannot start Portfolio reads");
    },
  });
  const render = () =>
    ui.render(() => {
      const root = view.default({
        workspace: workspace(),
        active,
        watchlist: {
          sessionKey: f.state.owner,
          items: stocks().items,
          limit: 50,
          loading: false,
          busy: false,
        },
      });
      const panel = root.type(root.props);
      const child = all(panel, (n) => n.type === lib.default)[0];
      const node = child.type(child.props);
      current = node.props.model;
      return (tree = node.type(node.props));
    });
  return {
    render,
    get model() {
      return current;
    },
    get names() {
      return names;
    },
    get opens() {
      return opens;
    },
    get workerError() {
      return workerError;
    },
    get rootReads() {
      return rootReads;
    },
    advance(ms) {
      clock += ms;
    },
    filter(kind) {
      const button = all(
        tree,
        (n) => n.type === "button" && n.props.children === "kinds." + kind,
      )[0];
      assert.ok(button);
      button.props.onClick();
      return render();
    },
    get pending() {
      return pending;
    },
    active(v) {
      active = v;
      return render();
    },
    visibility(v) {
      visible = v;
      for (const fn of events.get("visibilitychange") ?? []) fn();
      return render();
    },
    async settle() {
      for (let i = 0; i < 4; i++) {
        await settle();
        render();
      }
      return tree;
    },
    async complete() {
      const until = Date.now() + 2000;
      while (Date.now() < until) {
        await new Promise((r) => setTimeout(r, 1));
        render();
        if (!current.catalogue.loading && !names.loading) {
          await settle();
          return render();
        }
      }
      throw Error("Display did not settle");
    },
    close: ui.close,
  };
}
for (const mode of [
  "full",
  "separate",
  "404",
  "bad-other-component",
  "wrong-scope",
  "bad-signature",
])
  test(`actual ResourcesView/Auth pool compound ${mode} retains original Worker and fallback boundaries`, async () => {
    const f = await require("./resource-display-fixtures.cjs").fixture("a"),
      gate = deferred(),
      calls = [];
    let ui;
    const h = mountProvider({
      fetchOwnerConfig: async () => configResponse(false, true),
      fetchProfile: async (url) => {
        if (url.endsWith("/api/v1/me")) return profileResponse("a");
        calls.push(url);
        if (url.endsWith("/api/v3/resources/display")) return gate.promise;
        const v = f.body();
        if (url.endsWith("/resources/catalogue")) return Response.json(v.catalogue);
        if (url.endsWith("/capabilities")) return Response.json(v.displayNameCapabilities);
        if (url.endsWith("/holdings")) return Response.json(v.displayNames);
        throw Error("Unexpected request");
      },
    });
    try {
      h.emitUser(user("a"));
      await settle();
      ui = mountCompoundResources(h, f);
      ui.render();
      await ui.settle();
      assert.equal(calls.length, 1);
      assert.ok(calls[0].endsWith("/api/v3/resources/display"));
      assert.equal(ui.opens, 0);
      assert.equal(ui.model.catalogue.loading, true);
      let value = f.body(),
        status = 200;
      if (mode === "separate")
        value = {
          contractVersion: "folioview.agent-workspace.v2.0",
          profile: "folioview.owner-resource-display.v1",
          mode: "separate",
          reason: "aggregate_too_large",
        };
      if (mode === "404") {
        value = { error: { code: "not_found" } };
        status = 404;
      }
      if (mode === "bad-other-component") value.displayNameCapabilities.extra = true;
      if (mode === "wrong-scope") value.scope.keyEpoch++;
      if (mode === "bad-signature") value.displayNames.items[0].command.signature = "A".repeat(86);
      gate.resolve(Response.json(value, { status }));
      await ui.complete();
      assert.equal(calls.length, mode === "separate" ? 4 : 1);
      if (mode === "full" || mode === "separate") {
        assert.ok(ui.model.catalogue.data);
        assert.equal(ui.model.catalogue.stale, false);
        assert.equal(
          ui.names.ready,
          true,
          JSON.stringify({
            error: ui.names.error,
            loading: ui.names.loading,
            opens: ui.opens,
            pending: ui.pending,
            worker: ui.workerError,
          }),
        );
        assert.equal(ui.names.name(f.state.sources[0].resourceRef), "Synthetic alias");
        assert.equal(ui.opens, 1);
        assert.equal(ui.pending, 1);
      } else {
        assert.equal(ui.names.ready, false);
        assert.ok(ui.names.error);
        assert.equal(ui.pending, 0);
        if (mode === "bad-signature") {
          assert.equal(ui.opens, 1);
          assert.ok(ui.model.catalogue.data);
        } else {
          assert.equal(ui.opens, 0);
          assert.equal(ui.model.catalogue.data, null);
          assert.ok(ui.model.catalogue.error);
        }
      }
    } finally {
      gate.resolve(Response.json({}));
      ui?.close();
      h.unmount();
      await f.close();
    }
  });

test("actual compound subscriber cancellation fences old outcomes, retains original TTL and explicit fresh calls", async () => {
  const f = await require("./resource-display-fixtures.cjs").fixture("a"),
    gates = [],
    calls = [];
  let ui;
  const h = mountProvider({
    fetchOwnerConfig: async () => configResponse(false, true),
    fetchProfile: async (url, options) => {
      if (url.endsWith("/api/v1/me")) return profileResponse("a");
      calls.push({ url, options });
      const value = f.body();
      if (url.endsWith("/api/v3/resources/display")) {
        const g = deferred();
        gates.push(g);
        return g.promise;
      }
      if (url.endsWith("/vaults/current"))
        return Response.json({
          contractVersion: "folioview.agent-workspace.v2.0",
          vault: f.state.vault,
          sources: f.state.sources,
        });
      if (url.endsWith("/resources/catalogue")) return Response.json(value.catalogue);
      if (url.endsWith("/capabilities")) return Response.json(value.displayNameCapabilities);
      if (url.endsWith("/holdings")) return Response.json(value.displayNames);
      throw Error("Unexpected read");
    },
  });
  try {
    h.emitUser(user("a"));
    await settle();
    ui = mountCompoundResources(h, f);
    ui.render();
    await ui.settle();
    assert.equal(calls.length, 1);
    ui.active(false);
    await ui.settle();
    assert.equal(calls[0].options.signal.aborted, true);
    ui.active(true);
    await ui.settle();
    assert.equal(calls.length, 2);
    gates[0].resolve(Response.json(f.body()));
    await ui.settle();
    assert.equal(ui.model.catalogue.loading, true);
    assert.equal(ui.model.catalogue.data, null);
    assert.equal(ui.opens, 0);
    gates[1].resolve(Response.json(f.body()));
    await ui.complete();
    assert.equal(ui.opens, 1);
    ui.active(false);
    ui.advance(29999);
    ui.active(true);
    await ui.settle();
    assert.equal(calls.length, 2);
    ui.active(false);
    ui.advance(2);
    ui.active(true);
    await ui.settle();
    assert.equal(calls.length, 3);
    gates[2].resolve(Response.json(f.body()));
    await ui.complete();
    assert.equal(ui.opens, 2);
    await ui.model.reload("catalogue");
    await ui.complete();
    assert.equal(calls.length, 4);
    assert.ok(calls.at(-1).url.endsWith("/resources/catalogue"));
    assert.equal(ui.opens, 2);
    await ui.names.reload();
    await ui.complete();
    assert.equal(calls.length, 7);
    assert.equal(ui.rootReads, 1);
    assert.deepEqual(
      calls
        .slice(-3)
        .map(
          (c) =>
            new URL(c.url, "https://synthetic.test").pathname.split("/api/private/agent-hub")[1],
        ),
      [
        "/api/v2/vaults/current",
        "/api/v3/private-display-names/capabilities",
        `/api/v3/private-display-names/${f.state.vault.vaultId}/holdings`,
      ],
    );
    assert.equal(ui.opens, 3);
  } finally {
    for (const g of gates) g.resolve(Response.json({}));
    ui?.close();
    h.unmount();
    await f.close();
  }
});
for (const success of [true, false])
  test(`soft display-context invalidation preserves User PUT and ${success ? "acknowledged revision" : "uncertain recovery"} with on-demand discovery`, async () => {
    const f = await require("./resource-display-fixtures.cjs").fixture("a"),
      putGate = deferred(),
      calls = [];
    let ui,
      revision = 1;
    const { channels } = require("./resource-library-helpers.cjs");
    const h = mountProvider({
      fetchOwnerConfig: async () => configResponse(false, true),
      fetchProfile: async (url, options) => {
        if (url.endsWith("/api/v1/me")) return profileResponse("a");
        calls.push({ url, options });
        const value = f.body();
        value.catalogue.groups[2].items[0].revision = revision;
        if (url.endsWith("/api/v3/resources/display")) return Response.json(value);
        if (url.endsWith("/resources/catalogue")) return Response.json(value.catalogue);
        if (url.endsWith("/capabilities")) return Response.json(value.displayNameCapabilities);
        if (url.endsWith("/holdings")) return Response.json(value.displayNames);
        if (url.endsWith("/channel-follows"))
          return options.method === "PUT"
            ? putGate.promise
            : Response.json(channels("Synthetic", revision));
        throw Error("Unexpected read");
      },
    });
    try {
      h.emitUser(user("a"));
      await settle();
      ui = mountCompoundResources(h, f);
      ui.render();
      await ui.complete();
      ui.filter("channel_follows");
      await ui.complete();
      assert.ok(ui.model.follows.data);
      const write = ui.model.saveFollows(
        ui.model.follows.data.items.map(({ name, handleOrUrl, note }) => ({
          name,
          handleOrUrl,
          note,
        })),
      );
      await ui.settle();
      const put = calls.find((c) => c.options.method === "PUT");
      assert.ok(put);
      const catalogueBefore = calls.filter((c) => c.url.endsWith("/resources/catalogue")).length;
      f.state.vault = structuredClone(f.state.vault);
      ui.render();
      await ui.settle();
      assert.equal(put.options.signal.aborted, false);
      assert.equal(ui.model.busy, true);
      assert.equal(
        calls.filter((c) => c.url.endsWith("/resources/catalogue")).length,
        catalogueBefore,
        "No pre-ACK catalogue can become fresh",
      );
      assert.equal(ui.model.catalogue.data, null);
      if (success) revision = 2;
      putGate.resolve(
        Response.json(success ? channels("Synthetic", revision) : {}, {
          status: success ? 200 : 503,
        }),
      );
      assert.equal(await write, success);
      await ui.complete();
      assert.equal(calls.filter((c) => c.options.method === "PUT").length, 1);
      assert.equal(
        calls.filter((c) => c.url.endsWith("/resources/catalogue")).length,
        catalogueBefore,
      );
      if (success) {
        assert.equal(ui.model.follows.data.revision, 2);
        ui.filter("holdings");
        await ui.complete();
        assert.ok(ui.model.catalogue.data);
        assert.equal(ui.model.catalogue.stale, false);
      } else {
        assert.equal(ui.model.follows.stale, true);
        assert.equal(ui.model.writeError, "unavailable");
        assert.equal(ui.model.catalogue.data, null);
      }
    } finally {
      putGate.resolve(Response.json({}, { status: 503 }));
      ui?.close();
      h.unmount();
      await f.close();
    }
  });

test("soft display-context invalidation preserves an in-flight User channel GET", async () => {
  const f = await require("./resource-display-fixtures.cjs").fixture("a"),
    follow = deferred(),
    calls = [];
  let ui;
  const h = mountProvider({
    fetchOwnerConfig: async () => configResponse(false, true),
    fetchProfile: async (url, options) => {
      if (url.endsWith("/api/v1/me")) return profileResponse("a");
      calls.push({ url, options });
      const v = f.body();
      if (url.endsWith("/api/v3/resources/display")) return Response.json(v);
      if (url.endsWith("/resources/catalogue")) return Response.json(v.catalogue);
      if (url.endsWith("/capabilities")) return Response.json(v.displayNameCapabilities);
      if (url.endsWith("/holdings")) return Response.json(v.displayNames);
      if (url.endsWith("/channel-follows")) return follow.promise;
      throw Error("Unexpected read");
    },
  });
  try {
    h.emitUser(user("a"));
    await settle();
    ui = mountCompoundResources(h, f);
    ui.render();
    await ui.complete();
    ui.filter("channel_follows");
    await ui.settle();
    const reading = calls.find((c) => c.url.endsWith("/channel-follows"));
    assert.ok(reading);
    f.state.vault = structuredClone(f.state.vault);
    ui.render();
    await ui.settle();
    assert.equal(reading.options.signal.aborted, false);
    follow.resolve(Response.json(require("./resource-library-helpers.cjs").channels("Synthetic")));
    await ui.settle();
    assert.equal(ui.model.follows.data.items[0].name, "Synthetic");
    assert.equal(calls.filter((c) => c.url.endsWith("/channel-follows")).length, 1);
  } finally {
    follow.resolve(Response.json({}));
    ui?.close();
    h.unmount();
    await f.close();
  }
});

for (const [bytes, status] of [
  [1048576, 200],
  [1048577, 200],
  [0, 201],
])
  test(`actual compound body/status boundary ${bytes} bytes HTTP${status} preserves fail-closed behavior`, async () => {
    const f = await require("./resource-display-fixtures.cjs").fixture("a"),
      calls = [];
    let ui;
    const raw = JSON.stringify(f.body()),
      body = bytes ? raw + " ".repeat(bytes - Buffer.byteLength(raw)) : raw;
    const h = mountProvider({
      fetchOwnerConfig: async () => configResponse(false, true),
      fetchProfile: async (url) => {
        if (url.endsWith("/api/v1/me")) return profileResponse("a");
        calls.push(url);
        assert.ok(url.endsWith("/api/v3/resources/display"));
        return new Response(body, { status, headers: { "Content-Type": "application/json" } });
      },
    });
    try {
      h.emitUser(user("a"));
      await settle();
      ui = mountCompoundResources(h, f);
      ui.render();
      await ui.complete();
      assert.equal(calls.length, 1);
      if (bytes === 1048576) {
        assert.ok(ui.model.catalogue.data);
        assert.equal(ui.names.ready, true);
        assert.equal(ui.opens, 1);
      } else {
        assert.equal(ui.model.catalogue.data, null);
        assert.equal(ui.names.ready, false);
        assert.ok(ui.model.catalogue.error);
        assert.ok(ui.names.error);
        assert.equal(ui.opens, 0);
      }
    } finally {
      ui?.close();
      h.unmount();
      await f.close();
    }
  });

test("actual AuthProvider admits batch activation and readiness payloads and rejects malformed bodies", async () => {
  const seen = [];
  const h = mountProvider({
    fetchOwnerConfig: async () => configResponse(false, true),
    fetchProfile: async (url, options) => {
      if (url.endsWith("/api/v1/me")) return profileResponse("a");
      seen.push({ url, method: options?.method, headers: options?.headers });
      return Response.json({ ok: true });
    },
  });
  try {
    h.emitUser(user("a"));
    await settle();
    const key = h.actions.sessionKey;
    assert.ok(key);
    const CONTRACT = "folioview.agent-workspace.v2.0";

    const ctxPath = "/api/v3/provider-connections/vault_A/activation-contexts/query";
    await h.actions.requestPrivate("agent-hub", ctxPath, key, {
      method: "POST",
      json: {
        contractVersion: CONTRACT,
        profile: "folioview.persistent-activation-context-batch.v1",
        providers: ["muse", "chatgpt"],
      },
    });
    await assert.rejects(
      h.actions.requestPrivate("agent-hub", ctxPath, key, {
        method: "POST",
        json: { contractVersion: CONTRACT, request: {} },
      }),
      /Invalid private API request/,
    );

    const batchPath = "/api/v3/task-center/vault_A/tasks/task_A/activate-batch";
    await h.actions.requestPrivate("agent-hub", batchPath, key, {
      method: "POST",
      headers: { "Idempotency-Key": "batch_0123456789012345678901" },
      json: {
        contractVersion: CONTRACT,
        profile: "folioview.task-center-batch-activation.v1",
        setRules: null,
        removeAssignments: [],
        providers: [],
      },
    });
    await assert.rejects(
      h.actions.requestPrivate("agent-hub", batchPath, key, {
        method: "POST",
        json: {
          contractVersion: CONTRACT,
          profile: "folioview.task-center-batch-activation.v1",
          setRules: null,
          removeAssignments: [],
          providers: [],
        },
      }),
      /Invalid private API request/,
    );
    await assert.rejects(
      h.actions.requestPrivate("agent-hub", batchPath, key, {
        method: "POST",
        headers: { "Idempotency-Key": "batch_0123456789012345678901" },
        json: { contractVersion: CONTRACT, request: {} },
      }),
      /Invalid private API request/,
    );

    const readinessPath = "/api/v3/task-center/vault_A/tasks/task_A/readiness";
    await h.actions.requestPrivate("agent-hub", readinessPath, key, { method: "GET" });
    await h.actions.requestPrivate("agent-hub", readinessPath, key, {
      method: "POST",
      json: {
        contractVersion: CONTRACT,
        profile: "folioview.executor-readiness.v1",
        assignmentId: "assign_A",
        provider: "muse",
        confirmedTaskVersion: 1,
        confirmedExecutionEpoch: 1,
        confirmedRuleVersion: 1,
        confirmedAssignmentVersion: 1,
        confirmedRoute: "mcp",
        confirmedConnectionId: "conn_A",
        confirmationKind: "external_schedule",
      },
    });
    await assert.rejects(
      h.actions.requestPrivate("agent-hub", readinessPath, key, {
        method: "POST",
        json: { contractVersion: CONTRACT, request: {} },
      }),
      /Invalid private API request/,
    );

    const deletePath = readinessPath + "/assign_A";
    await h.actions.requestPrivate("agent-hub", deletePath, key, { method: "DELETE" });
    await assert.rejects(
      h.actions.requestPrivate("agent-hub", deletePath, key, {
        method: "DELETE",
        json: { contractVersion: CONTRACT },
      }),
      /Invalid private API request/,
    );

    assert.equal(seen.length, 5);
    assert.deepEqual(
      seen.map((entry) => [entry.method, entry.url]),
      [
        ["POST", "/api/private/agent-hub" + ctxPath],
        ["POST", "/api/private/agent-hub" + batchPath],
        ["GET", "/api/private/agent-hub" + readinessPath],
        ["POST", "/api/private/agent-hub" + readinessPath],
        ["DELETE", "/api/private/agent-hub" + deletePath],
      ],
    );
  } finally {
    h.unmount();
  }
});

test("actual AuthProvider admits Portfolio holdings history query and rejects malformed requests", async () => {
  const seen = [];
  const h = mountProvider({
    fetchOwnerConfig: async () => configResponse(true, false),
    fetchProfile: async (url, options) => {
      if (url.endsWith("/api/v1/me")) return profileResponse("a");
      seen.push({ url, method: options?.method, body: options?.body });
      return Response.json({ ok: true });
    },
  });
  try {
    h.emitUser(user("a"));
    await settle();
    const key = h.actions.sessionKey;
    assert.ok(key);
    const CONTRACT = "folioview.agent-workspace.v2.0";
    const historyPath = "/api/v3/holdings/sources/source_A/history/query";
    await h.actions.requestPrivate("portfolio", historyPath, key, {
      method: "POST",
      json: { contractVersion: CONTRACT, beforeRevision: null, limit: 10 },
    });
    await assert.rejects(
      h.actions.requestPrivate("portfolio", historyPath + "?limit=10", key, {
        method: "POST",
        json: { contractVersion: CONTRACT, beforeRevision: null, limit: 10 },
      }),
      /Invalid private API path/,
    );
    await assert.rejects(
      h.actions.requestPrivate("portfolio", historyPath, key, {
        method: "POST",
        json: { contractVersion: CONTRACT, beforeRevision: null, limit: 21 },
      }),
      /Invalid private API request/,
    );
    await assert.rejects(
      h.actions.requestPrivate("portfolio", historyPath, key, {
        method: "POST",
        json: { contractVersion: CONTRACT, beforeRevision: null, limit: 10, extra: 1 },
      }),
      /Invalid private API request/,
    );
    assert.equal(seen.length, 1);
    assert.deepEqual(
      [seen[0].method, seen[0].url],
      ["POST", "/api/private/portfolio" + historyPath],
    );

    const notesQueryPath = "/api/v3/holdings/sources/source_A/notes/query";
    const noteWritePath = "/api/v3/holdings/sources/source_A/snapshots/snap_1/note";
    await h.actions.requestPrivate("portfolio", notesQueryPath, key, {
      method: "POST",
      json: { contractVersion: CONTRACT, snapshotIds: ["snap_1"] },
    });
    await h.actions.requestPrivate("portfolio", noteWritePath, key, {
      method: "PUT",
      json: {
        contractVersion: CONTRACT,
        profile: "folioview.holdings-snapshot-note.v1",
        noteCarrier: { protected: "cHJvdA", payload: "cGF5", signature: "c2ln" },
      },
    });
    await assert.rejects(
      h.actions.requestPrivate("portfolio", notesQueryPath, key, {
        method: "POST",
        json: { contractVersion: CONTRACT, snapshotIds: [] },
      }),
      /Invalid private API request/,
    );
    await assert.rejects(
      h.actions.requestPrivate("portfolio", noteWritePath, key, {
        method: "PUT",
        json: {
          contractVersion: CONTRACT,
          profile: "wrong",
          noteCarrier: null,
        },
      }),
      /Invalid private API request/,
    );
    assert.equal(seen.length, 3);
    assert.deepEqual(
      [seen[1].method, seen[1].url],
      ["POST", "/api/private/portfolio" + notesQueryPath],
    );
    assert.deepEqual(
      [seen[2].method, seen[2].url],
      ["PUT", "/api/private/portfolio" + noteWritePath],
    );
  } finally {
    h.unmount();
  }
});

test("AuthProvider loads user permissions on sign-in with the verified token, fails closed on bad payload, clears on sign-out, and allowlists user-management routes", async () => {
  let tokens = 0;
  let permsPayload = permissionsResponse(
    ["manage:users:*", "unlimited:gemini_quota:*", "write:profile:" + "a".repeat(64)],
    "a".repeat(64),
    3,
  );
  const seenUserMgmt = [];
  const h = mountProvider({
    fetchProfile: async (url) => {
      if (typeof url === "string" && url.startsWith("/api/private/user-management")) {
        seenUserMgmt.push(url);
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return profileResponse("a");
    },
    fetchPermissions: async () => permsPayload,
  });
  try {
    h.emitUser({ uid: "a", getIdToken: async () => `tok-${++tokens}` });
    await settle();
    await settle();
    assert.equal(tokens, 1, "initial sign-in reuses verified token for /api/v1/permissions/me");
    assert.equal(h.permissionRequests.length, 1);
    assert.equal(h.actions.status, "authenticated");
    assert.equal(h.actions.permissionsLoaded, true);
    assert.equal(h.actions.canManageUsers, true);
    assert.equal(h.actions.hasUnlimitedGeminiQuota, true);

    const key = h.actions.sessionKey;
    const targetOwner = "b".repeat(64);
    await h.actions.requestPrivate("user", "/api/private/user-management/users", key);
    await h.actions.requestPrivate(
      "user",
      `/api/private/user-management/users/${targetOwner}/permissions`,
      key,
      {
        method: "PUT",
        json: { expectedRevision: 0, unlimitedGeminiQuota: true },
      },
    );
    await assert.rejects(
      h.actions.requestPrivate("user", "/api/private/user-management/users?evil=1", key),
      /Invalid private API path/,
    );
    await assert.rejects(
      h.actions.requestPrivate("user", "/api/private/user-management/users", key, {
        method: "PUT",
        json: { expectedRevision: 0, unlimitedGeminiQuota: true },
      }),
      /Invalid private API path/,
    );
    assert.deepEqual(seenUserMgmt, [
      "/api/private/user-management/users",
      `/api/private/user-management/users/${targetOwner}/permissions`,
    ]);

    permsPayload = {
      ok: true,
      status: 200,
      json: async () => ({ ownerSubject: "bad", permissions: [], revision: 0 }),
    };
    await h.actions.refreshPermissions();
    await settle();
    assert.equal(h.actions.status, "authenticated");
    assert.equal(h.actions.permissionsLoaded, true);
    assert.equal(h.actions.canManageUsers, false);
    assert.equal(h.actions.hasUnlimitedGeminiQuota, false);

    h.emitUser(null);
    await settle();
    assert.equal(h.actions.permissionsLoaded, false);
    assert.equal(h.actions.canManageUsers, false);
    assert.deepEqual([...h.actions.permissions], []);
  } finally {
    h.unmount();
  }
});
