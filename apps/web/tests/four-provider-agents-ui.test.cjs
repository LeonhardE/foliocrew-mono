const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const jsx = require("react/jsx-runtime");
const { compile } = require("./resource-library-helpers.cjs");
const { all, hooks, jsx: testJsx } = require("./resource-ui-harness.cjs");

const connectionContracts = compile("../lib/agent-connections.ts");
const summaryContracts = compile("../lib/connection-summary.ts");
const providerGroupsModule = compile("../lib/provider-groups.ts");
const storeMap = new Map();
const mcpV4Module = compile(
  "../lib/mcp-v4-handoff.ts",
  { "./connection-summary": summaryContracts },
  {
    URL,
    URLSearchParams,
    window: {
      location: {
        href: "https://foliocrew.example/agents?mcpV4Request=mcpv4_req_123456&locale=zh-Hant",
      },
      history: { replaceState() {} },
      sessionStorage: {
        getItem: (k) => (storeMap.has(k) ? storeMap.get(k) : null),
        setItem: (k, v) => storeMap.set(k, v),
        removeItem: (k) => storeMap.delete(k),
      },
    },
  },
);
const taskCenterOwner = compile("../lib/server/task-center-owner.ts", {
  "server-only": {},
  "../display-name-contract": compile("../lib/display-name-contract.ts"),
  "../persistent-owner-routes": compile("../lib/persistent-owner-routes.ts"),
  "./owner-transport": compile("../lib/server/owner-transport.ts", {
    "server-only": {},
    "../edge-origin": { createEdgeOriginVerifier: () => () => true },
    jose: {},
  }),
});

function createSimpleTranslator(messages, namespace) {
  const bag = messages[namespace] ?? {};
  const lookup = (key) => {
    let cur = bag;
    for (const part of key.split(".")) {
      if (!cur || typeof cur !== "object" || !(part in cur)) return key;
      cur = cur[part];
    }
    return typeof cur === "string" ? cur : key;
  };
  return (key, values = {}) =>
    lookup(key).replace(/\{(\w+)\}/g, (_m, name) =>
      Object.hasOwn(values, name) ? String(values[name]) : `{${name}}`,
    );
}

function renderPanel(locale, state = {}) {
  const ui = state.interact ? hooks() : null;
  const messages = require(`../messages/${locale}.json`);
  const imports = {
    react: ui?.react ?? React,
    "next-intl": {
      useLocale: () => locale,
      useTranslations: (ns) => createSimpleTranslator(messages, ns),
    },
    "react/jsx-runtime": ui ? { jsx: testJsx, jsxs: testJsx } : jsx,
    "@/lib/provider-groups": providerGroupsModule,
    "@/lib/agent-connections": connectionContracts,
    "@/lib/native-owner-bridge": state.native ?? {},
    "@/lib/agent-authorization": { agentAuthorizationHandoff: () => null },
    "@/lib/persistent-experience-controller": {
      DEFAULT_CONNECTION_SECONDS: 7776000,
      TEMPORARY_CONNECTION_SECONDS: 900,
    },
    "./AuthProvider": {
      useAuth: () =>
        state.auth ?? {
          requestNativeAccount: async () => {
            throw Error("unused");
          },
          requestPrivate: async () => {
            throw Error("unused");
          },
        },
    },
    "./ProviderMark": {
      ProviderMark: ({ provider }) =>
        React.createElement("span", { "data-provider": provider }, provider),
    },
    "./ReportDialog": { ReportDialog: () => null },
    "./useWorkSubscription": {
      useWorkSubscription: () => state.workSubscription ?? { state: "ready", refresh() {} },
    },
    "./WorkspaceFeedback": { LoadingIndicator: () => null, InlineError: () => null },
    "./AgentsPanel.module.css": new Proxy({}, { get: (_t, k) => String(k) }),
  };
  const components = compile("../components/PersistentAgentsPanel.tsx", imports, {
    Intl,
    navigator: state.navigator,
    window: state.window ?? { location: { hash: "", search: "" }, history: { replaceState() {} } },
    setTimeout: () => 0,
    clearTimeout: () => {},
  });
  const Panel = components.PersistentAgentsPanel;
  const unlocked = state.unlocked ?? true;
  const workspace = {
    authenticated: true,
    owner: "owner_A",
    vaultGeneration: 1,
    phase: unlocked ? "unlocked" : "locked",
    canWriteState: unlocked,
    busy: false,
    vault: { vaultId: "vault_A" },
    ...state.workspace,
  };
  const model = {
    owner: "owner_A",
    unlocked,
    busy: false,
    loading: false,
    loaded: true,
    displayState: "ready",
    loadError: false,
    error: "",
    enabled: true,
    reload: async () => true,
    views: [],
    providerStates: {},
    geminiTrial: null,
    mcpV4Pending: null,
    mcpV4Busy: false,
    mcpV4Error: "",
    hasQueuedMcpV4: false,
    ...state.model,
  };
  const props = {
    workspace,
    model,
    origin: "https://foliocrew.example",
    hubOrigin: "https://agent-hub-api-123.run.app",
    brandOrigin: connectionContracts.BRANDED_AGENT_ORIGIN,
    active: true,
  };
  return ui
    ? state.interact(() => ui.render(() => Panel(props)))
    : renderToStaticMarkup(React.createElement(Panel, props));
}

function makeV2ProviderState(overrides = {}) {
  return {
    contractVersion: "folioview.agent-workspace.v2.0",
    profile: "folioview.provider-connection-slot.v1",
    slot: null,
    retainedSelections: [],
    retirementCandidates: [],
    legacyBlockers: [],
    requiresFreshGrants: true,
    dispatchMode: "unconnected",
    autoWakeStatus: null,
    preferredRoute: null,
    availableModels: [],
    defaultModelId: null,
    tracks: {
      mcp: false,
      apiKey: false,
      platformTrial: false,
      hasTokenSealedKeys: false,
      hasServerSealedKeys: false,
    },
    apiKey: {
      configured: false,
      keyHint: null,
      fingerprint: null,
      encryptionScheme: null,
      availableModels: [],
      defaultModelId: null,
      paidTierConfirmed: null,
      modelsUpdatedAt: null,
      updatedAt: null,
    },
    ...overrides,
  };
}

test("i18n agentAccess keys have 100% parity across EN/ZH/ZH-Hant and avoid crypto internals", () => {
  const en = require("../messages/en.json").agentAccess;
  const zh = require("../messages/zh.json").agentAccess;
  const zhHant = require("../messages/zh-Hant.json").agentAccess;
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort());
  assert.deepEqual(Object.keys(zhHant).sort(), Object.keys(en).sort());
  for (const [k, v] of Object.entries(en)) {
    if (typeof v !== "string") continue;
    assert.doesNotMatch(v, /fingerprint|certificate|recovery code|\bJSON\b/i, `key=${k}`);
  }
});

test("4-provider grid renders all four providers with zero Not supported yet placeholders", () => {
  for (const locale of ["en", "zh", "zh-Hant"]) {
    const html = renderPanel(locale);
    for (const id of ["muse", "chatgpt", "claude", "gemini"]) {
      assert.ok(html.includes(`data-provider="${id}"`), `missing mark for ${id} in ${locale}`);
    }
    assert.ok(html.includes("Muse"));
    assert.ok(html.includes("ChatGPT"));
    assert.ok(html.includes("Claude"));
    assert.ok(html.includes("Gemini"));
    assert.doesNotMatch(html, /Not supported yet|暂未支持|暫未支援|unsupported/);
  }
});

test("v2 connectionSummary validates four providers, BYOK metadata, Claude routine, and geminiTrial", () => {
  const v2 = {
    contractVersion: "folioview.agent-workspace.v2.0",
    profile: "folioview.provider-connection-summary.v1",
    vaultId: "vault_A",
    summaryVersion: 2,
    connections: [],
    providers: {
      muse: makeV2ProviderState(),
      chatgpt: makeV2ProviderState(),
      claude: makeV2ProviderState({
        dispatchMode: "conversational_pickup",
        autoWakeStatus: "quota_limited",
        routineTrigger: {
          contractVersion: "folioview.agent-workspace.v2.0",
          provider: "claude",
          configured: true,
          autoWakeStatus: "quota_limited",
          routineId: "trig_123",
          tokenHint: "••••ab12",
          fingerprint: "a".repeat(64),
          lastErrorCode: "claude_quota_limited",
          lastErrorAt: 1800000000,
          updatedAt: 1800000000,
        },
      }),
      gemini: makeV2ProviderState({
        dispatchMode: "auto_wake",
        preferredRoute: "platform_trial",
        tracks: {
          mcp: false,
          apiKey: false,
          platformTrial: true,
          hasTokenSealedKeys: false,
          hasServerSealedKeys: false,
        },
      }),
    },
    credentials: [],
    geminiTrial: {
      enabled: true,
      month: "2026-12",
      model: "gemini-4-hydrogen",
      userLimit: 3,
      userUsed: 1,
      globalLimit: 60,
      globalUsed: 14,
      remainingRuns: 2,
      exhausted: false,
      globalExhausted: false,
    },
  };
  assert.equal(summaryContracts.connectionSummary(v2, "vault_A"), true);
  assert.equal(
    taskCenterOwner.taskCenterResponse(
      "/api/v3/provider-connections/vault_A/claude",
      v2.providers.claude,
    ),
    true,
  );
  assert.equal(
    taskCenterOwner.taskCenterResponse(
      "/api/v3/provider-connections/vault_A/gemini/trial-quota",
      v2.geminiTrial,
    ),
    true,
  );
  assert.equal(
    taskCenterOwner.taskCenterResponse(
      "/api/v3/provider-connections/vault_A/claude/routine-trigger",
      {
        contractVersion: "folioview.agent-workspace.v2.0",
        provider: "claude",
        configured: false,
        autoWakeStatus: null,
        deleted: true,
      },
    ),
    true,
  );
  assert.equal(
    taskCenterOwner.taskCenterResponse(
      "/api/v3/provider-connections/vault_A/claude/routine-trigger",
      {
        contractVersion: "folioview.agent-workspace.v2.0",
        provider: "claude",
        configured: true,
        autoWakeStatus: null,
        deleted: true,
      },
    ),
    false,
  );
  assert.equal(
    taskCenterOwner.taskCenterResponse(
      "/api/v3/provider-connections/vault_A/claude/routine-trigger",
      {
        contractVersion: "folioview.agent-workspace.v2.0",
        provider: "claude",
        configured: false,
        autoWakeStatus: null,
        deleted: false,
      },
    ),
    false,
  );
  assert.equal(
    taskCenterOwner.taskCenterResponse(
      "/api/v3/provider-connections/vault_A/claude/routine-trigger",
      {
        contractVersion: "folioview.agent-workspace.v2.0",
        provider: "muse",
        configured: false,
        autoWakeStatus: null,
        deleted: true,
      },
    ),
    false,
  );
  assert.equal(
    taskCenterOwner.taskCenterResponse(
      "/api/v3/provider-connections/vault_A/claude/routine-trigger",
      {
        contractVersion: "folioview.agent-workspace.v2.0",
        provider: "claude",
        configured: false,
        autoWakeStatus: null,
        deleted: true,
        extra: 1,
      },
    ),
    false,
  );
  assert.equal(
    taskCenterOwner.taskCenterResponse("/api/v3/provider-connections/vault_A/claude", {
      ...v2.providers.claude,
      routineTrigger: {
        contractVersion: "folioview.agent-workspace.v2.0",
        provider: "claude",
        configured: false,
        autoWakeStatus: null,
        deleted: true,
      },
    }),
    false,
  );
  const byokBase = {
    contractVersion: "folioview.agent-workspace.v2.0",
    provider: "gemini",
    configured: false,
    keyHint: null,
    fingerprint: null,
    encryptionScheme: null,
    keyVersion: 0,
    availableModels: [],
    defaultModelId: null,
    paidTierConfirmed: null,
    modelsUpdatedAt: null,
    updatedAt: null,
  };
  assert.equal(
    taskCenterOwner.taskCenterResponse(
      "/api/v3/provider-connections/vault_A/gemini/byok",
      byokBase,
    ),
    true,
  );
  assert.equal(
    taskCenterOwner.taskCenterResponse("/api/v3/provider-connections/vault_A/gemini/byok", {
      ...byokBase,
      configured: true,
      keyHint: "••••1234",
      fingerprint: "b".repeat(64),
      encryptionScheme: "gcp_kms_aes256gcm_v1",
      keyVersion: 2,
      updatedAt: 1800000000,
    }),
    true,
  );
  assert.equal(
    taskCenterOwner.taskCenterResponse(
      "/api/v3/provider-connections/vault_A/gemini/server-sealed-keys",
      {
        contractVersion: "folioview.agent-workspace.v2.0",
        provider: "gemini",
        slotId: "slot_1",
        hasTokenSealedKeys: false,
        hasServerSealedKeys: false,
      },
    ),
    true,
  );
});

test("/oauth/v4 handoff validates URL safety, persists across unlock, and renders single-screen consent", async () => {
  const parsed = mcpV4Module.parseMcpV4HandoffFromLocation(
    "?mcpV4Request=mcpv4_req_123456&locale=zh-Hant",
  );
  assert.deepEqual({ ...parsed }, { requestId: "mcpv4_req_123456", locale: "zh-Hant" });
  mcpV4Module.persistPendingMcpV4Request(parsed);
  assert.deepEqual(
    { ...mcpV4Module.readPersistedMcpV4Request() },
    { requestId: "mcpv4_req_123456", locale: "zh-Hant" },
  );
  mcpV4Module.clearPersistedMcpV4Request();
  assert.equal(mcpV4Module.readPersistedMcpV4Request(), null);
  assert.equal(mcpV4Module.isSafeRedirectTarget("https://claude.ai/oauth/cb?code=1"), true);
  assert.equal(mcpV4Module.isSafeRedirectTarget("javascript:alert(1)"), false);

  const lockedHtml = renderPanel("en", { unlocked: false, model: { hasQueuedMcpV4: true } });
  assert.match(lockedHtml, /Passkey/);

  let approvedWithHoldings = null;
  await renderPanel("en", {
    model: {
      mcpV4Pending: {
        contractVersion: "folioview.agent-workspace.v2.0",
        profile: "folioview.mcp-v4-oauth.v1",
        requestId: "mcpv4_req_123456",
        clientId: "claude-web",
        connectionId: "conn_claude_1",
        provider: "claude",
        slotId: "provider_slot_1",
        scope: "runtime:connect",
        locale: "en",
        status: "pending",
        expiresAt: 2000000000,
        vaultId: "vault_A",
        audience: "https://mcp.foliocrew.com",
        resource: "https://mcp.foliocrew.com/mcp/v4",
        currentSlot: null,
        retirementCandidates: [],
      },
      async approveMcpV4Authorization(includeHoldings) {
        approvedWithHoldings = includeHoldings;
        return null;
      },
    },
    async interact(view) {
      const tree = view();
      const checkboxes = all(tree, (n) => n.type === "input" && n.props.type === "checkbox");
      assert.equal(checkboxes.length, 1);
      assert.equal(checkboxes[0].props.checked, false);
      const approveBtn = all(
        tree,
        (n) => n.type === "button" && n.props.children === "Authorize & return to Claude",
      )[0];
      assert.ok(approveBtn);
      await approveBtn.props.onClick();
    },
  });
  assert.equal(approvedWithHoldings, false);

  const errorHtml = renderPanel("en", { model: { mcpV4Error: "vault_mismatch" } });
  assert.match(errorHtml, /role="alert"[^>]*><span>vault_mismatch<\/span>/);
});

test("BYOK drawer, Gemini 3-point Free Tier notice, model badges, wallet-safe default route, and Claude curl trigger render cleanly", () => {
  const html = renderPanel("en", {
    model: {
      providerStates: {
        claude: makeV2ProviderState({
          dispatchMode: "conversational_pickup",
          autoWakeStatus: "quota_limited",
          tracks: {
            mcp: true,
            apiKey: true,
            platformTrial: false,
            hasTokenSealedKeys: true,
            hasServerSealedKeys: false,
          },
          apiKey: {
            configured: true,
            keyHint: "••••ab99",
            fingerprint: "b".repeat(64),
            encryptionScheme: "kms_aes_gcm_v1",
            availableModels: [],
            defaultModelId: "claude-opus-5-5",
            paidTierConfirmed: true,
            modelsUpdatedAt: 1800000000,
            updatedAt: 1800000000,
          },
          routineTrigger: {
            contractVersion: "folioview.agent-workspace.v2.0",
            provider: "claude",
            configured: false,
            autoWakeStatus: "quota_limited",
            routineId: null,
            tokenHint: null,
            fingerprint: null,
            lastErrorCode: "claude_quota_limited",
            lastErrorAt: 1800000000,
            updatedAt: null,
          },
        }),
        gemini: makeV2ProviderState({
          availableModels: [
            {
              modelId: "gemini-4-hydrogen",
              displayName: "Gemini 4 Hydrogen",
              status: "available",
              supportsWebSearch: true,
            },
            {
              modelId: "gemini-4-neon",
              displayName: "Gemini 4 Neon",
              status: "paid_tier_required",
              supportsWebSearch: true,
            },
          ],
          defaultModelId: "gemini-4-hydrogen",
          tracks: {
            mcp: true,
            apiKey: true,
            platformTrial: true,
            hasTokenSealedKeys: false,
            hasServerSealedKeys: false,
          },
          apiKey: {
            configured: true,
            keyHint: "••••gem1",
            fingerprint: "c".repeat(64),
            encryptionScheme: "kms_aes_gcm_v1",
            availableModels: [],
            defaultModelId: "gemini-4-hydrogen",
            paidTierConfirmed: false,
            modelsUpdatedAt: 1800000000,
            updatedAt: 1800000000,
          },
        }),
      },
      geminiTrial: {
        enabled: true,
        month: "2026-12",
        model: "gemini-4-hydrogen",
        userLimit: 3,
        userUsed: 1,
        globalLimit: 60,
        globalUsed: 60,
        remainingRuns: 2,
        exhausted: false,
        globalExhausted: true,
      },
    },
  });
  assert.match(html, /hardware-backed cloud key/);
  assert.match(html, /separate from your consumer subscription/);
  assert.match(html, /Google Gemini Free Tier notice/);
  assert.match(html, /https:\/\/ai\.google\.dev\/gemini-api\/terms/);
  assert.match(html, /Available/);
  assert.match(html, /Paid tier required/);
  assert.match(html, /Claude usage quota is temporarily full/);
  assert.match(html, /Claude routine curl command/);
  // Global cap exhausted zeroes displayed remaining runs immediately even when user remainingRuns was 2
  assert.match(html, /0 of 3 free trial runs left this month/);
  assert.match(html, /shared free trial quota has been reached/);
  assert.doesNotMatch(html, /Shared monthly free pool/);

  // Non-exhausted connected Gemini trial shows user quota only, without platform pool counter
  const activeTrialHtml = renderPanel("en", {
    model: {
      providerStates: {
        gemini: makeV2ProviderState({
          tracks: {
            mcp: true,
            apiKey: false,
            platformTrial: true,
            hasTokenSealedKeys: false,
            hasServerSealedKeys: false,
          },
          preferredRoute: "platform_trial",
        }),
      },
      geminiTrial: {
        enabled: true,
        month: "2026-12",
        model: "gemini-4-hydrogen",
        userLimit: 5,
        userUsed: 1,
        globalLimit: 60,
        globalUsed: 14,
        remainingRuns: 4,
        exhausted: false,
        globalExhausted: false,
      },
    },
  });
  assert.match(activeTrialHtml, /4 of 5 free trial runs left this month/);
  assert.doesNotMatch(activeTrialHtml, /Shared monthly free pool/);
  assert.doesNotMatch(activeTrialHtml, /shared free trial quota has been reached/);
});

test("status badges use semantic data-tone, redundant track pills are hidden, and Gemini trial-only stays notConnected", () => {
  const now = Math.floor(Date.now() / 1000);
  const activeView = (provider, status = "active", expiresAt = now + 7776000) => ({
    connection: {
      connectionId: `conn_${provider}`,
      clientId: provider === "gemini" ? "direct_gemini" : `client_${provider}`,
      provider,
      status: "active",
      accountState: "connected",
      linkedAt: now - 1000,
    },
    identity: {},
    credential: { status, expiresAt },
    pending: false,
    tasks: [],
  });
  const html = renderPanel("en", {
    model: {
      views: [
        activeView("muse", "active", now + 7776000),
        activeView("chatgpt", "expiring", now + 86400),
        activeView("claude", "expired", now - 60),
        activeView("gemini", "active", now + 7776000),
      ],
      providerStates: {
        muse: makeV2ProviderState({
          tracks: {
            mcp: true,
            apiKey: false,
            platformTrial: false,
            hasTokenSealedKeys: true,
            hasServerSealedKeys: false,
          },
        }),
        chatgpt: makeV2ProviderState({
          tracks: {
            mcp: true,
            apiKey: false,
            platformTrial: false,
            hasTokenSealedKeys: true,
            hasServerSealedKeys: false,
          },
        }),
        claude: makeV2ProviderState(),
        gemini: makeV2ProviderState({
          preferredRoute: "platform_trial",
          tracks: {
            mcp: false,
            apiKey: false,
            platformTrial: true,
            hasTokenSealedKeys: false,
            hasServerSealedKeys: false,
          },
        }),
      },
      geminiTrial: {
        enabled: true,
        month: "2026-12",
        model: "gemini-4-hydrogen",
        userLimit: 5,
        userUsed: 0,
        globalLimit: 60,
        globalUsed: 10,
        remainingRuns: 5,
        exhausted: false,
        globalExhausted: false,
      },
    },
  });
  const cards = html.match(/<article[^>]*>[\s\S]*?<\/article>/g) ?? [];
  assert.equal(cards.length, 4);
  const [museCard, chatgptCard, claudeCard, geminiCard] = cards;

  assert.match(museCard, /data-tone="connected"[^>]*>Connected<\/span>/);
  assert.match(chatgptCard, /data-tone="warning"[^>]*>Expires soon<\/span>/);
  assert.match(claudeCard, /data-tone="danger"[^>]*>Authorization needed<\/span>/);
  assert.match(geminiCard, /data-tone="warning"[^>]*>Not connected<\/span>/);
  assert.match(geminiCard, /5 of 5 free trial runs left this month/);
  assert.match(geminiCard, /Revoke access/);
  assert.doesNotMatch(geminiCard, /Connect Gemini/);

  assert.doesNotMatch(html, /Connected account|Free platform trial/);

  const zhHtml = renderPanel("zh", {
    model: {
      views: [activeView("gemini")],
      providerStates: {
        gemini: makeV2ProviderState({
          preferredRoute: "platform_trial",
          tracks: {
            mcp: false,
            apiKey: false,
            platformTrial: true,
            hasTokenSealedKeys: false,
            hasServerSealedKeys: false,
          },
        }),
      },
      geminiTrial: {
        enabled: true,
        month: "2026-12",
        model: "gemini-4-hydrogen",
        userLimit: 5,
        userUsed: 0,
        globalLimit: 60,
        globalUsed: 10,
        remainingRuns: 5,
        exhausted: false,
        globalExhausted: false,
      },
    },
  });
  assert.doesNotMatch(zhHtml, /已连接账号|平台免费试用/);
  const zhGemini = (zhHtml.match(/<article[^>]*>[\s\S]*?<\/article>/g) ?? [])[3];
  assert.match(zhGemini, /data-tone="warning"[^>]*>未连接<\/span>/);

  const geminiKeyHtml = renderPanel("en", {
    model: {
      views: [activeView("gemini")],
      providerStates: {
        gemini: makeV2ProviderState({
          tracks: {
            mcp: false,
            apiKey: true,
            platformTrial: false,
            hasTokenSealedKeys: false,
            hasServerSealedKeys: false,
          },
          apiKey: {
            configured: true,
            keyHint: "••••gem1",
            fingerprint: "c".repeat(64),
            encryptionScheme: "kms_aes_gcm_v1",
            availableModels: [],
            defaultModelId: "gemini-4-hydrogen",
            paidTierConfirmed: true,
            modelsUpdatedAt: 1800000000,
            updatedAt: 1800000000,
          },
        }),
      },
    },
  });
  const geminiKeyCard = (geminiKeyHtml.match(/<article[^>]*>[\s\S]*?<\/article>/g) ?? [])[3];
  assert.match(geminiKeyCard, /data-tone="connected"[^>]*>Connected<\/span>/);
  assert.match(geminiKeyCard, /Personal API key \(••••gem1\)/);

  const lockedHtml = renderPanel("en", { unlocked: false });
  assert.match(lockedHtml, /data-tone="neutral"[^>]*>Unlock to view<\/span>/);
});

test("ChatGPT background auto-run uses an inline collapsible drawer matching Claude without opening a modal", async () => {
  const now = Math.floor(Date.now() / 1000);
  const writes = [];
  let refreshes = 0;
  const chatgptModel = {
    views: [
      {
        connection: {
          connectionId: "conn_chatgpt",
          clientId: "client_chatgpt",
          provider: "chatgpt",
          status: "active",
          accountState: "connected",
          linkedAt: now - 1000,
        },
        identity: {},
        credential: { status: "active", expiresAt: now + 7776000 },
        pending: false,
        tasks: [],
      },
    ],
    providerStates: {
      chatgpt: makeV2ProviderState({
        tracks: {
          mcp: true,
          apiKey: false,
          platformTrial: false,
          hasTokenSealedKeys: true,
          hasServerSealedKeys: false,
        },
      }),
    },
  };

  const enMessages = require("../messages/en.json").agentAccess;
  await renderPanel("en", {
    model: chatgptModel,
    workSubscription: { state: "needs_subscription", refresh() {} },
    navigator: {
      clipboard: {
        async writeText(value) {
          writes.push(value);
        },
      },
    },
    async interact(view) {
      const tree = view();
      const cards = all(tree, (n) => n.type === "article");
      const chatgptCard = cards[1];
      const summaries = all(chatgptCard, (n) => n.type === "summary");
      assert.ok(summaries.some((s) => s.props.children === enMessages.chatgptWorkSummary));
      assert.equal(
        all(
          chatgptCard,
          (n) => n.type === "button" && n.props.children === "Set up background reports",
        ).length,
        0,
      );
      assert.doesNotMatch(
        enMessages.workSubscriptionPromptV4,
        /client\.mjs|beginAssigned|dueAssigned/,
      );
      const [promptArea] = all(chatgptCard, (n) => n.type === "textarea");
      assert.ok(promptArea);
      assert.equal(promptArea.props.readOnly, true);
      assert.equal(promptArea.props.value, enMessages.workSubscriptionPromptV4);
      const openLink = all(
        chatgptCard,
        (n) => n.type === "a" && n.props.href === "https://chatgpt.com/",
      )[0];
      assert.ok(openLink);
      assert.equal(openLink.props.children, "Open ChatGPT");
      const copyBtn = all(
        chatgptCard,
        (n) => n.type === "button" && n.props.children === enMessages.copyConnectionMessage,
      )[0];
      assert.ok(copyBtn);
      await copyBtn.props.onClick();
      assert.deepEqual(writes, [enMessages.workSubscriptionPromptV4]);
    },
  });

  await renderPanel("en", {
    model: {
      ...chatgptModel,
      providerStates: {
        chatgpt: makeV2ProviderState({
          tracks: {
            mcp: true,
            apiKey: false,
            platformTrial: false,
            hasTokenSealedKeys: false,
            hasServerSealedKeys: false,
          },
        }),
      },
    },
    workSubscription: { state: "needs_subscription", refresh() {} },
    interact(view) {
      const chatgptCard = all(view(), (n) => n.type === "article")[1];
      const [promptArea] = all(chatgptCard, (n) => n.type === "textarea");
      assert.equal(promptArea.props.value, enMessages.workSubscriptionPromptV4);
      assert.doesNotMatch(
        promptArea.props.value,
        /pendingManual|beginManual|dueAssigned|beginAssigned/,
      );
      const cardText = JSON.stringify(chatgptCard);
      assert.ok(cardText.includes(enMessages.upgradeNeeded));
      assert.ok(cardText.includes(enMessages.upgradeMcpV4Button));
      assert.ok(cardText.includes("container resets"));
    },
  });

  await renderPanel("en", {
    model: chatgptModel,
    workSubscription: {
      state: "error",
      refresh() {
        refreshes++;
      },
    },
    interact(view) {
      const chatgptCard = all(view(), (n) => n.type === "article")[1];
      const refreshBtn = all(
        chatgptCard,
        (n) => n.type === "button" && n.props.children === enMessages.refresh,
      )[0];
      assert.ok(refreshBtn);
      refreshBtn.props.onClick();
      assert.equal(refreshes, 1);
    },
  });
});

test("direct BYOK onboarding sends direct-enroll without serverSealedAgentKeys or OAuth redirect", async () => {
  const sent = [];
  const types = compile("../lib/task-types.ts");
  const ctrl = compile("../lib/persistent-experience-controller.ts", {
    "./resource-library": {
      readResourceCatalogue: async () => ({ groups: [] }),
      readResourceWatchlist: async () => null,
      readResourceWatchlistSnapshot: async () => null,
      readChannelFollows: async () => null,
    },
    "./task-types": types,
    "./connection-summary": summaryContracts,
  });
  const controller = new ctrl.PersistentExperienceController(
    async (_svc, reqPath, options = {}) => {
      sent.push({ reqPath, method: options.method ?? "GET", json: options.json });
      return { ok: true };
    },
    () => ({
      phase: "unlocked",
      vault: { vaultId: "vault_A", userAuthority: null },
      async prepareDirectProviderSlot(args) {
        assert.equal(args.provider, "gemini");
        assert.equal(args.hubOrigin, "https://agent-hub.run.app");
        return {
          registryUpdate: null,
          operationId: "direct_slot_" + "a".repeat(22),
          body: {
            contractVersion: "folioview.agent-workspace.v2.0",
            command: {
              approval: { protected: "p", payload: "q", signature: "s" },
              review: { tasks: [] },
              credential: { binding: {}, approval: {} },
            },
          },
        };
      },
    }),
    () => {},
    new AbortController().signal,
    "https://agent-hub.run.app",
    "https://mcp.foliocrew.app",
  );
  await controller.directEnrollProvider("gemini", makeV2ProviderState());
  const syntheticKey = ["test", "gemini", "byok", "key", "value"].join("_");
  await controller.saveByok("gemini", syntheticKey, "gemini-4-hydrogen");

  assert.equal(sent[0].reqPath, "/api/v3/provider-connections/vault_A/gemini/direct-enroll");
  assert.equal(sent[0].method, "POST");
  assert.equal(Object.hasOwn(sent[0].json.command, "serverSealedAgentKeys"), false);
  assert.equal(sent[1].reqPath, "/api/v3/provider-connections/vault_A/gemini/byok");
  assert.equal(sent[1].method, "PUT");
});

test("public trilingual Privacy Policy HTML includes EN/ZH/ZH-Hant and zero inline scripts", () => {
  const html = fs.readFileSync(path.join(__dirname, "../landing/privacy/index.html"), "utf8");
  assert.ok(html.includes('data-privacy-lang="en"'));
  assert.ok(html.includes('data-privacy-lang="zh"'));
  assert.ok(html.includes('data-privacy-lang="zh-Hant"'));
  assert.ok(html.includes('<script src="/privacy/privacy.js" defer></script>'));
  // Ensure no inline <script> body or inline on* handlers
  assert.equal(/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), false);
  assert.equal(/\son[a-z]+\s*=/i.test(html), false);
  assert.ok(html.includes("Google Cloud KMS"));
  assert.ok(html.includes("Vertex AI"));
  assert.ok(html.includes("never inspects, logs, or stores plaintext brokerage holdings"));
  assert.ok(html.includes("绝不人工审阅、记录或持久化存储用户的明文持仓数据"));
  assert.ok(html.includes("絕不人工檢視、記錄或持久化儲存使用者的明文持倉資料"));
});

test("new users see /mcp/v4 dialogs for Muse, ChatGPT, and Claude and never see Gemini MCP connect UI or mcp route", async () => {
  const brandOrigin = "https://mcp.foliocrew.app";
  const newUserModel = {
    views: [],
    providerStates: {},
    geminiTrial: {
      enabled: true,
      month: "2026-12",
      model: "gemini-4-hydrogen",
      userLimit: 5,
      userUsed: 0,
      globalLimit: 60,
      globalUsed: 2,
      remainingRuns: 5,
      exhausted: false,
      globalExhausted: false,
    },
  };
  const enHtml = renderPanel("en", { brandOrigin, model: newUserModel });
  const cards = enHtml.match(/<article[^>]*>[\s\S]*?<\/article>/g) ?? [];
  assert.equal(cards.length, 4);
  const geminiCard = cards[3];
  assert.doesNotMatch(geminiCard, /Connect Gemini|Authorize again/);
  assert.match(geminiCard, /Start free Gemini trial/);

  const zhHtml = renderPanel("zh", { brandOrigin, model: newUserModel });
  assert.doesNotMatch(zhHtml, /连接 Gemini|\/mcp\/v3/);
  assert.match(zhHtml, /开启免费 Gemini 试用/);

  for (const provider of ["Muse", "ChatGPT", "Claude"]) {
    await renderPanel("en", {
      brandOrigin,
      model: newUserModel,
      interact(view) {
        const connectBtn = all(
          view(),
          (n) => n.type === "button" && n.props.children === `Connect ${provider}`,
        )[0];
        assert.ok(connectBtn, `Connect ${provider} button should exist`);
        connectBtn.props.onClick();
        const tree = view();
        const [promptArea] = all(tree, (n) => n.type === "textarea");
        assert.ok(promptArea);
        assert.ok(promptArea.props.value.includes(`${brandOrigin}/mcp/v4`));
        assert.doesNotMatch(
          promptArea.props.value,
          /\/mcp\/v3|pendingManual|beginManual|dueAssigned|beginAssigned|publicationId/,
        );
      },
    });
  }

  const geminiNoMcpHtml = renderPanel("en", {
    brandOrigin,
    model: {
      views: [],
      providerStates: {
        gemini: makeV2ProviderState({
          preferredRoute: "mcp",
          tracks: {
            mcp: true,
            apiKey: true,
            platformTrial: true,
            hasTokenSealedKeys: false,
            hasServerSealedKeys: false,
          },
        }),
      },
      geminiTrial: newUserModel.geminiTrial,
    },
  });
  const geminiNoMcpCard = (geminiNoMcpHtml.match(/<article[^>]*>[\s\S]*?<\/article>/g) ?? [])[3];
  assert.doesNotMatch(geminiNoMcpCard, /Connect Gemini|Authorize again|<option value="mcp"/);
});

test("mobile vs desktop links use native Universal/App Links on mobile and updated Claude + Connectors copy", async () => {
  const providerLinks = compile("../lib/provider-links.ts");
  assert.equal(
    providerLinks.isMobileClient("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)", 5),
    true,
  );
  assert.equal(providerLinks.isMobileClient("Mozilla/5.0 (Linux; Android 15; Pixel 9)", 5), true);
  assert.equal(
    providerLinks.isMobileClient("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", 5),
    true,
  );
  assert.equal(
    providerLinks.isMobileClient("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", 0),
    false,
  );
  assert.equal(
    providerLinks.providerOutboundUrl("claude", "connect", true),
    "https://claude.ai/new",
  );
  assert.equal(
    providerLinks.providerOutboundUrl("chatgpt", "connect", true),
    "https://chatgpt.com/",
  );
  assert.equal(
    providerLinks.providerOutboundUrl("chatgpt", "connect", false),
    "https://chatgpt.com/plugins",
  );
  assert.equal(Object.keys(providerLinks.providerLinkTargetProps(true)).length, 0);
  assert.deepEqual(
    { ...providerLinks.providerLinkTargetProps(false) },
    {
      target: "_blank",
      rel: "noopener noreferrer",
    },
  );

  // Verify updated trilingual Claude "+" -> Connectors instructions.
  for (const locale of ["en", "zh", "zh-Hant"]) {
    const msg = require(`../messages/${locale}.json`).agentAccess;
    assert.ok(msg.claudeConnectHelp.includes("+"), `${locale} should mention +`);
    assert.ok(msg.claudeConnectHelp.includes("Connectors"), `${locale} should mention Connectors`);
    assert.doesNotMatch(
      msg.claudeConnectHelp,
      /Settings → Connectors|设置 → Connectors|設定 → Connectors/,
    );
  }

  const mobileNav = {
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)",
    maxTouchPoints: 5,
  };
  const desktopNav = {
    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
    maxTouchPoints: 0,
  };
  const makeUiHarness = (nav) => {
    const ui = hooks();
    const messages = require("../messages/en.json");
    const components = compile(
      "../components/PersistentAgentsPanel.tsx",
      {
        react: ui.react,
        "next-intl": {
          useLocale: () => "en",
          useTranslations: (ns) => createSimpleTranslator(messages, ns),
        },
        "react/jsx-runtime": { jsx: testJsx, jsxs: testJsx },
        "@/lib/provider-groups": providerGroupsModule,
        "@/lib/provider-links": compile("../lib/provider-links.ts", {}, { navigator: nav }),
        "@/lib/agent-connections": connectionContracts,
        "@/lib/native-owner-bridge": {},
        "@/lib/agent-authorization": { agentAuthorizationHandoff: () => null },
        "@/lib/persistent-experience-controller": {
          DEFAULT_CONNECTION_SECONDS: 7776000,
          TEMPORARY_CONNECTION_SECONDS: 900,
        },
        "./AuthProvider": { useAuth: () => ({}) },
        "./ProviderMark": { ProviderMark: () => null },
        "./ReportDialog": {
          ReportDialog: ({ open, id, title, children }) =>
            open ? testJsx("div", { "data-dialog": id, title, children }) : null,
        },
        "./useWorkSubscription": { useWorkSubscription: () => ({ state: "ready", refresh() {} }) },
        "./WorkspaceFeedback": { LoadingIndicator: () => null, InlineError: () => null },
        "./AgentsPanel.module.css": new Proxy({}, { get: (_t, k) => String(k) }),
      },
      {
        Intl,
        navigator: nav,
        window: { location: { hash: "", search: "" }, history: { replaceState() {} } },
        setTimeout: () => 0,
        clearTimeout: () => {},
      },
    );
    return { ui, Panel: components.PersistentAgentsPanel };
  };

  for (const [label, nav, expectedChatgptConnect, expectedTarget] of [
    ["mobile", mobileNav, "https://chatgpt.com/", undefined],
    ["desktop", desktopNav, "https://chatgpt.com/plugins", "_blank"],
  ]) {
    const { ui, Panel } = makeUiHarness(nav);
    const props = {
      workspace: {
        authenticated: true,
        owner: "owner_A",
        vaultGeneration: 1,
        phase: "unlocked",
        canWriteState: true,
        busy: false,
        vault: { vaultId: "vault_A" },
      },
      model: {
        owner: "owner_A",
        unlocked: true,
        loaded: true,
        enabled: true,
        busy: false,
        loading: false,
        loadError: false,
        displayState: "ready",
        views: [],
        providerStates: {},
        geminiTrial: null,
        reload: async () => {},
        expectProviderReturn: () => {},
      },
      origin: "https://hub.foliocrew.app",
      brandOrigin: "https://mcp.foliocrew.app",
      active: true,
    };
    const tree1 = ui.render(() => Panel(props));
    const connectClaude = all(
      tree1,
      (n) => n.type === "button" && n.props.children === "Connect Claude",
    )[0];
    connectClaude.props.onClick();
    const treeClaude = ui.render(() => Panel(props));
    const claudeLink = all(
      treeClaude,
      (n) => n.type === "a" && n.props.children === "Open Claude",
    )[0];
    assert.equal(claudeLink.props.href, "https://claude.ai/new", `${label} Claude href`);
    assert.equal(claudeLink.props.target, expectedTarget, `${label} Claude target`);

    const connectChatgpt = all(
      treeClaude,
      (n) => n.type === "button" && n.props.children === "Connect ChatGPT",
    )[0];
    connectChatgpt.props.onClick();
    const treeChatgpt = ui.render(() => Panel(props));
    const chatgptLink = all(
      treeChatgpt,
      (n) => n.type === "a" && n.props.children === "Open ChatGPT",
    )[0];
    assert.equal(chatgptLink.props.href, expectedChatgptConnect, `${label} ChatGPT href`);
    assert.equal(chatgptLink.props.target, expectedTarget, `${label} ChatGPT target`);
    ui.close();
  }
});

test("non-Gemini direct_slot distinguishes BYOK-only connectability, empty slot reset, and slotless BYOK authorizationNeeded", () => {
  const now = Math.floor(Date.now() / 1000);
  const directView = (provider) => ({
    connection: {
      connectionId: `direct_conn_${provider}`,
      clientId: `direct_${provider}`,
      provider,
      status: "active",
      accountState: "connected",
      linkedAt: now - 1000,
    },
    identity: {},
    credential: { status: "active", expiresAt: now + 7776000 },
    pending: false,
    tasks: [],
  });

  const html = renderPanel("en", {
    model: {
      views: [directView("claude"), directView("chatgpt")],
      providerStates: {
        // BYOK-only direct_slot on Claude keeps Connected badge AND exposes Connect Claude for MCP.
        claude: makeV2ProviderState({
          preferredRoute: "api_key",
          tracks: {
            mcp: false,
            apiKey: true,
            platformTrial: false,
            hasTokenSealedKeys: false,
            hasServerSealedKeys: false,
          },
          apiKey: {
            configured: true,
            keyHint: "••••cl99",
            fingerprint: "d".repeat(64),
            encryptionScheme: "kms_aes_gcm_v1",
            availableModels: [],
            defaultModelId: "claude-opus-5-5",
            paidTierConfirmed: true,
            modelsUpdatedAt: 1800000000,
            updatedAt: 1800000000,
          },
        }),
        // Empty direct_slot on ChatGPT without API key drops to Not connected and allows unlinking.
        chatgpt: makeV2ProviderState(),
        // Slotless API key on Muse prompts authorization again.
        muse: makeV2ProviderState({
          preferredRoute: "api_key",
          tracks: {
            mcp: false,
            apiKey: true,
            platformTrial: false,
            hasTokenSealedKeys: false,
            hasServerSealedKeys: false,
          },
          apiKey: {
            configured: true,
            keyHint: "••••mu11",
            fingerprint: "e".repeat(64),
            encryptionScheme: "kms_aes_gcm_v1",
            availableModels: [],
            defaultModelId: "muse-spark",
            paidTierConfirmed: true,
            modelsUpdatedAt: 1800000000,
            updatedAt: 1800000000,
          },
        }),
      },
    },
  });

  const cards = html.match(/<article[^>]*>[\s\S]*?<\/article>/g) ?? [];
  assert.equal(cards.length, 4);
  const [museCard, chatgptCard, claudeCard] = cards;

  assert.match(claudeCard, /data-tone="connected"[^>]*>Connected<\/span>/);
  assert.match(claudeCard, /Connect Claude/);
  assert.doesNotMatch(claudeCard, /Revoke access/);

  assert.match(chatgptCard, /data-tone="warning"[^>]*>Not connected<\/span>/);
  assert.match(chatgptCard, /Connect ChatGPT/);
  assert.match(chatgptCard, /Unlink account/);

  assert.match(museCard, /data-tone="danger"[^>]*>Authorization needed<\/span>/);
  assert.match(museCard, /Authorize again/);
});

test("agents panel exposes Unlink account for historical pairingNeeded row and surfaces post-revoke host cleanup notice", async () => {
  const now = 1_800_000_000;
  const expiredPairingView = {
    connection: {
      connectionId: "conn_chatgpt_orphan_pairing",
      clientId: "dcr_chatgpt_v4",
      vaultId: "vault_A",
      provider: "chatgpt",
      status: "active",
      accountState: "connected",
      linkedAt: now - 10,
    },
    identity: null,
    credential: null,
    tasks: [],
    pending: false,
    error: "",
  };
  let disconnectedIds = [];
  const pairingModel = {
    views: [expiredPairingView],
    providerStates: {
      chatgpt: makeV2ProviderState({
        slot: {
          lastCredential: {
            connectionId: "conn_chatgpt_old_revoked",
            clientId: "legacy_chatgpt",
            credentialGeneration: 1,
            credentialFingerprint: "f".repeat(64),
          },
        },
      }),
    },
    disconnect: async (conn) => {
      disconnectedIds.push(conn.connectionId);
      return true;
    },
  };
  const pairingHtml = renderPanel("zh", { now, model: pairingModel });
  assert.match(pairingHtml, /等待最后授权/);
  assert.match(pairingHtml, /解除账号关联/);

  renderPanel("zh", {
    now,
    model: pairingModel,
    interact(view) {
      const tree = view();
      const chatgptArticle = all(
        tree,
        (n) =>
          n.type === "article" &&
          all(n, (c) => c.type === "h2" && c.props.children === "ChatGPT").length > 0,
      )[0];
      assert.ok(chatgptArticle);
      const unlinkBtn = all(
        chatgptArticle,
        (n) => n.type === "button" && n.props.children === "解除账号关联",
      )[0];
      assert.ok(
        unlinkBtn,
        "Unlink account button must appear when group.current is null on pairingNeeded history",
      );
      unlinkBtn.props.onClick();
    },
  });
  await new Promise(setImmediate);
  assert.deepEqual(disconnectedIds, ["conn_chatgpt_orphan_pairing"]);

  // Active Muse MCP connection shows post-revoke external schedule cleanup banner with cancel prompt & link.
  const museActiveView = {
    connection: {
      connectionId: "conn_muse_active",
      clientId: "dcr_muse_v4",
      vaultId: "vault_A",
      provider: "muse",
      status: "active",
      accountState: "connected",
      linkedAt: now - 100,
    },
    identity: null,
    credential: { status: "active", expiresAt: now + 7776000 },
    tasks: [],
    pending: false,
    error: "",
  };
  const museState = {
    slot: { currentCredential: null },
    tracks: {
      mcp: true,
      apiKey: false,
      platformTrial: false,
      hasTokenSealedKeys: true,
      hasServerSealedKeys: false,
    },
  };
  const ui = hooks();
  const messages = require("../messages/zh.json");
  let activeViews = [museActiveView];
  let activeProviderStates = {
    muse: makeV2ProviderState({
      ...museState,
      slot: {
        currentCredential: {
          connectionId: "conn_muse_active",
          clientId: "dcr_muse_v4",
          credentialGeneration: 1,
          credentialFingerprint: "a".repeat(64),
        },
      },
    }),
  };
  museActiveView.credential.reference = activeProviderStates.muse.slot.currentCredential;
  const mod = compile(
    "../components/PersistentAgentsPanel.tsx",
    {
      react: ui.react,
      "next-intl": {
        useLocale: () => "zh",
        useTranslations: (ns) => createSimpleTranslator(messages, ns),
      },
      "react/jsx-runtime": { jsx: testJsx, jsxs: testJsx },
      "@/lib/provider-groups": providerGroupsModule,
      "@/lib/provider-links": compile("../lib/provider-links.ts"),
      "@/lib/agent-connections": connectionContracts,
      "@/lib/native-owner-bridge": {},
      "@/lib/agent-authorization": { agentAuthorizationHandoff: () => null },
      "@/lib/persistent-experience-controller": {
        DEFAULT_CONNECTION_SECONDS: 7776000,
        TEMPORARY_CONNECTION_SECONDS: 900,
      },
      "./AuthProvider": { useAuth: () => ({}) },
      "./ProviderMark": { ProviderMark: () => null },
      "./ReportDialog": { ReportDialog: () => null },
      "./useWorkSubscription": { useWorkSubscription: () => ({ state: "ready", refresh() {} }) },
      "./WorkspaceFeedback": { LoadingIndicator: () => null, InlineError: () => null },
      "./AgentsPanel.module.css": new Proxy({}, { get: (_t, k) => String(k) }),
    },
    {
      Intl,
      navigator: { clipboard: { writeText: async () => {} } },
      window: { location: { hash: "", search: "" }, history: { replaceState() {} } },
      setTimeout: () => 0,
      clearTimeout: () => {},
    },
  );
  const draw = () =>
    ui.render(() =>
      mod.PersistentAgentsPanel({
        workspace: {
          authenticated: true,
          owner: "owner_A",
          vaultGeneration: 1,
          phase: "unlocked",
          canWriteState: true,
          busy: false,
          vault: { vaultId: "vault_A" },
        },
        model: {
          owner: "owner_A",
          unlocked: true,
          loaded: true,
          enabled: true,
          busy: false,
          loading: false,
          loadError: false,
          displayState: "ready",
          views: activeViews,
          providerStates: activeProviderStates,
          geminiTrial: null,
          disconnect: async () => {
            activeViews = [];
            activeProviderStates = { muse: makeV2ProviderState() };
            return true;
          },
          reload: async () => {},
        },
        active: true,
        brandOrigin: "https://mcp.foliocrew.app",
      }),
    );

  const revokeBtn = all(draw(), (n) => n.type === "button" && n.props.children === "取消授权")[0];
  assert.ok(revokeBtn);
  revokeBtn.props.onClick();
  await new Promise(setImmediate);
  const postRevokeTree = draw();
  const textContent = all(
    postRevokeTree,
    (n) => typeof n === "string" || typeof n?.props?.children === "string",
  )
    .map((n) => (typeof n === "string" ? n : n.props.children))
    .join(" ");
  assert.ok(textContent.includes(messages.agentAccess.revokedMuseExternalHint));
  assert.ok(textContent.includes(messages.agentAccess.copyCancelSchedulePrompt));
  assert.ok(
    all(postRevokeTree, (n) => n.type === "a" && n.props.href === "https://muse.ai/").length > 0,
  );
  assert.ok(textContent.includes(messages.agentAccess.dismissNotice));
});
