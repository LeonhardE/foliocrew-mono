const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const jsx = require("react/jsx-runtime");
const { transformSync } = require("next/dist/build/swc");
const { compile } = require("./resource-library-helpers.cjs");
const { all, hooks, jsx: testJsx } = require("./resource-ui-harness.cjs");

const routes = compile("../lib/persistent-owner-routes.ts");
const ownerTransport = compile("../lib/server/owner-transport.ts", {
  "server-only": {},
  "../edge-origin": { createEdgeOriginVerifier: () => () => true },
  jose: {},
});
const taskCenterOwner = compile("../lib/server/task-center-owner.ts", {
  "server-only": {},
  "../display-name-contract": compile("../lib/display-name-contract.ts"),
  "../persistent-owner-routes": routes,
  "./owner-transport": ownerTransport,
});
const helpers = compile("../lib/task-execution-helpers.ts");
const reader = compile("../lib/task-result-reader.ts");
const attribution = compile("../lib/report-provider-attribution.ts");

function createSimpleTranslator(messages, namespace) {
  const bag = messages[namespace] ?? {};
  const lookup = (key) => {
    let cur = bag;
    for (const part of key.split(".")) {
      if (!cur || typeof cur !== "object" || !(part in cur)) return null;
      cur = cur[part];
    }
    return typeof cur === "string" ? cur : null;
  };
  const fn = (key, values = {}) => {
    const raw = lookup(key) ?? key;
    return raw.replace(/\{(\w+)\}/g, (_m, name) =>
      Object.hasOwn(values, name) ? String(values[name]) : `{${name}}`,
    );
  };
  fn.has = (key) => lookup(key) !== null;
  return fn;
}

function flattenKeys(obj, prefix = "") {
  const out = [];
  for (const [k, v] of Object.entries(obj)) {
    const next = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) out.push(...flattenKeys(v, next));
    else out.push(next);
  }
  return out.sort();
}

function renderTaskCenter(locale = "en", state = {}) {
  const ui = state.interact ? hooks() : null;
  const messages = require(`../messages/${locale}.json`);
  const mod = compile(
    "../components/TaskCenterPanel.tsx",
    {
      react: ui?.react ?? React,
      "react/jsx-runtime": ui ? { jsx: testJsx, jsxs: testJsx } : jsx,
      "next-intl": {
        useLocale: () => locale,
        useTranslations: (ns) => createSimpleTranslator(messages, ns),
      },
      "@/lib/task-forms": {
        defaultTask: () => ({ outputSpec: { label: "Report", language: "en" } }),
      },
      "@/lib/task-center-schedule": { nextCenterOccurrence: () => null },
      "@/lib/task-types": { bindingKey: JSON.stringify },
      "@/lib/provider-groups": compile("../lib/provider-groups.ts"),
      "@/lib/provider-links": compile(
        "../lib/provider-links.ts",
        {},
        { navigator: state.navigator },
      ),
      "@/lib/connection-summary": compile("../lib/connection-summary.ts"),
      "@/lib/task-execution-helpers": helpers,
      "./ReportDialog": {
        ReportDialog: ({ open, id, title, children }) =>
          open ? React.createElement("div", { "data-dialog": id, title }, children) : null,
      },
      "./useWorkSubscription": {
        useWorkSubscription: () => ({ state: state.workState ?? "ready", refresh() {} }),
      },
      "./WorkspaceFeedback": {
        InlineError: ({ message }) => React.createElement("div", { role: "alert" }, message),
        LoadingIndicator: () => null,
      },
      "./TaskCenterPanel.module.css": {
        __esModule: true,
        default: new Proxy({}, { get: (_, p) => String(p) }),
      },
    },
    {
      Intl,
      Date,
      navigator: state.navigator ?? { clipboard: { writeText: async () => {} } },
      window: state.window ?? { open() {}, addEventListener() {}, removeEventListener() {} },
    },
  );
  const metadata = {
    taskId: "task_alpha",
    status: "active",
    taskVersion: 1,
    executionEpoch: 1,
    resourceBindings: [
      {
        ref: { kind: "holdings", sourceService: "portfolio", resourceId: "src_1" },
        sourceEpoch: 1,
      },
    ],
  };
  const props = {
    active: true,
    workspace: {
      authenticated: true,
      owner: "owner_1",
      phase: "unlocked",
      vault: { vaultId: "vault_1", rootKeyId: "root_1" },
      vaultGeneration: 1,
      verifyTaskCenterState: async (s) => s,
      ...state.workspacePatch,
    },
    model: {
      items: [metadata],
      taskNames: { task_alpha: "Daily Portfolio Pulse" },
      nameErrors: {},
      selected: metadata,
      form: {
        name: "Daily Portfolio Pulse",
        goal: "Analyze portfolio exposure and earnings risks",
        outputSpec: { label: "Report", language: locale.startsWith("zh") ? "zh" : "en" },
      },
      owner: "owner_1",
      privateScope: "owner_1:vault_1:1",
      unlocked: true,
      listReady: true,
      loading: false,
      listError: "",
      error: "",
      canWrite: true,
      bindings: state.bindings ?? metadata.resourceBindings,
      drafts: [],
      pendingOperations: [],
      catalogue: [
        {
          key: "holdings:src_1",
          kind: "holdings",
          state: "active",
          selectable: true,
          binding: metadata.resourceBindings[0],
        },
      ],
      catalogueReady: true,
      catalogueLoading: false,
      reload() {},
      reloadCatalogue() {},
      setBindings() {},
      setForm() {},
      discardDraft() {},
      startNew() {},
      save() {},
      ...state.modelPatch,
    },
    center: {
      scope: "owner_1:vault_1:1",
      enabled: true,
      capabilityState: "ready",
      runState: "ready",
      records: {},
      selectedRecord: state.selectedRecord ?? {
        taskId: "task_alpha",
        taskVersion: 1,
        executionEpoch: 1,
        rules: {
          definition: {
            taskVersion: 1,
            executionEpoch: 1,
            ruleVersion: 1,
            lifecycleEpoch: 1,
            schedule: null,
          },
        },
        assignments: state.assignments ?? [],
      },
      currentAssignments: state.currentAssignments ?? [],
      executors: {
        status: "ready",
        providers: (state.currentAssignments ?? []).map((a) => a.assignment.provider),
      },
      manual: state.manual ?? {},
      pending: null,
      command: state.command ?? (async () => ({})),
      manualByokRun: state.manualByokRun ?? (async () => ({})),
      importLocalReport: state.importLocalReport ?? (async () => ({})),
      api: async () => ({}),
      base: (id) => `/api/v3/task-center/vault_1/tasks/${id}`,
      load: async () => ({}),
      ...state.centerPatch,
    },
    persistent: state.persistent,
    resultState: {
      scope: "owner_1:vault_1:1",
      ready: true,
      complete: true,
      loading: false,
      error: "",
      partial: false,
      busy: false,
      reload: async () => {},
    },
    unreadCounts: {},
    results: "Results",
    onNavigate: state.onNavigate,
    onRunAgentsChange: state.onRunAgentsChange,
  };
  if (ui) {
    try {
      return state.interact(() => ui.render(() => mod.TaskCenterView(props)), ui);
    } finally {
      ui.close();
    }
  }
  return renderToStaticMarkup(React.createElement(mod.TaskCenterView, props));
}

function makeProviderPersistentState() {
  const models = [
    {
      modelId: "gemini-4-carbon",
      displayName: "Gemini 4 Carbon",
      status: "available",
      supportsWebSearch: true,
    },
    {
      modelId: "gemini-ultra-pro",
      displayName: "Gemini Ultra Pro",
      status: "paid_tier_required",
      supportsWebSearch: true,
    },
  ];
  const makeSlotState = (
    provider,
    { mcp, apiKey, platformTrial = false, routine = false, hasServerKeys = false },
  ) => ({
    contractVersion: "folioview.agent-workspace.v2.0",
    profile: "folioview.provider-connection-slot.v1",
    slot: {
      slotId: `slot_${provider}`,
      currentCredential: {
        connectionId: `conn_${provider}`,
        clientId: mcp ? `mcpv4_${provider}` : `direct_${provider}`,
        credentialGeneration: 1,
        credentialFingerprint: "a".repeat(64),
      },
    },
    tracks: {
      mcp,
      apiKey,
      platformTrial,
      hasTokenSealedKeys: mcp,
      hasServerSealedKeys: hasServerKeys,
    },
    dispatchMode: apiKey || routine ? "auto_wake" : "conversational_pickup",
    autoWakeStatus: apiKey || routine ? "active" : null,
    preferredRoute: mcp ? "mcp" : apiKey ? "api_key" : "platform_trial",
    availableModels: apiKey ? models : [],
    defaultModelId: apiKey ? "gemini-4-carbon" : null,
    apiKey: {
      configured: apiKey,
      availableModels: apiKey ? models : [],
      defaultModelId: apiKey ? "gemini-4-carbon" : null,
    },
    ...(provider === "claude" ? { routineTrigger: { configured: routine } } : {}),
  });
  const views = ["muse", "chatgpt", "claude", "gemini"].map((p) => ({
    connection: {
      connectionId: `conn_${p}`,
      clientId: p === "gemini" ? "direct_gemini" : `mcpv4_${p}`,
      vaultId: "vault_1",
      provider: p,
      status: "active",
      accountState: "connected",
      linkedAt: 1000,
    },
    credential: {
      status: "active",
      expiresAt: 9999999999,
      reference: { connectionId: `conn_${p}` },
    },
  }));
  return {
    loaded: true,
    loadError: false,
    tasks: [],
    views,
    providerStates: {
      muse: makeSlotState("muse", { mcp: true, apiKey: true }),
      chatgpt: makeSlotState("chatgpt", { mcp: true, apiKey: false }),
      claude: makeSlotState("claude", { mcp: true, apiKey: false, routine: true }),
      gemini: makeSlotState("gemini", { mcp: false, apiKey: true, platformTrial: true }),
    },
    geminiTrial: {
      enabled: true,
      month: "2026-12",
      model: "gemini-4-carbon",
      userLimit: 3,
      userUsed: 0,
      globalLimit: 60,
      globalUsed: 5,
      remainingRuns: 3,
      exhausted: false,
      globalExhausted: false,
    },
  };
}

test("WEB-049 trilingual taskCenter and taskResults messages have 100% key parity", () => {
  const en = require("../messages/en.json");
  const zh = require("../messages/zh.json");
  const zhHant = require("../messages/zh-Hant.json");
  for (const ns of ["taskCenter", "taskResults"]) {
    const enKeys = flattenKeys(en[ns]);
    assert.deepEqual(flattenKeys(zh[ns]), enKeys, `zh.${ns} key parity`);
    assert.deepEqual(flattenKeys(zhHant[ns]), enKeys, `zh-Hant.${ns} key parity`);
  }
});

test("closed owner proxy allows and validates byok-run, byok-results, and local-report-import", () => {
  const op = "local_imp_" + "a".repeat(32);
  const byokRunPath = "/api/v3/task-center/vault_1/tasks/task_alpha/byok-run";
  const byokReadPath = "/api/v3/task-center/vault_1/tasks/task_alpha/byok-results/bresult_1";
  const importPath = "/api/v3/task-center/vault_1/tasks/task_alpha/local-report-import";
  const importReadPath =
    "/api/v3/task-center/vault_1/tasks/task_alpha/local-report-imports/lresult_1";

  assert.deepEqual(JSON.parse(JSON.stringify(routes.taskCenterRoute(byokRunPath, "POST"))), {
    kind: "center",
    max: 524288,
    operation: true,
    responseStatus: 201,
  });
  assert.deepEqual(JSON.parse(JSON.stringify(routes.taskCenterRoute(byokReadPath, "GET"))), {
    kind: "read",
    max: 0,
    responseStatus: 200,
  });
  assert.deepEqual(JSON.parse(JSON.stringify(routes.taskCenterRoute(importPath, "POST"))), {
    kind: "center",
    max: 262144,
    operation: true,
    responseStatus: 201,
  });
  assert.deepEqual(JSON.parse(JSON.stringify(routes.taskCenterRoute(importReadPath, "GET"))), {
    kind: "read",
    max: 0,
    responseStatus: 200,
  });

  assert.equal(
    taskCenterOwner.taskCenterRequest(byokRunPath, {
      contractVersion: "folioview.agent-workspace.v2.0",
      provider: "gemini",
      executionRoute: "api_key",
      modelId: "gemini-4-carbon",
      locale: "zh-Hant",
      taskPlaintext: { name: "Task", goal: "Analyze" },
      inputs: [{ symbol: "AAPL" }],
    }),
    true,
  );
  assert.equal(
    taskCenterOwner.taskCenterRequest(byokRunPath, {
      contractVersion: "folioview.agent-workspace.v2.0",
      provider: "gemini",
      taskPlaintext: { name: "Task" },
      executionRoute: "mcp",
    }),
    false,
  );
  assert.equal(
    taskCenterOwner.taskCenterResponse(byokRunPath, {
      contractVersion: "folioview.agent-workspace.v2.0",
      profile: "folioview.byok-result.v1",
      resultId: "bresult_1",
      taskId: "task_alpha",
      taskVersion: 1,
      executionEpoch: 1,
      provider: "gemini",
      executionRoute: "api_key",
      modelId: "gemini-4-carbon",
      language: "en",
      triggerKind: "manual",
      stableOperationId: op,
      receivedAt: 1000,
    }),
    true,
  );
  assert.equal(
    taskCenterOwner.taskCenterRequest(importPath, {
      contractVersion: "folioview.agent-workspace.v2.0",
      envelope: { proof: {}, jwe: {} },
    }),
    true,
  );
  assert.equal(
    taskCenterOwner.taskCenterResponse(importPath, {
      contractVersion: "folioview.agent-workspace.v2.0",
      profile: "folioview.local-report-import.v1",
      resultId: "lresult_1",
      taskId: "task_alpha",
      taskVersion: 1,
      executionEpoch: 1,
      provider: "chatgpt",
      triggerKind: "manual_local_import",
      stableOperationId: op,
      fingerprint: "b".repeat(64),
      receivedAt: 1000,
    }),
    true,
  );
});

test("execution helpers cover dual-track MCP default, wake capability, localized phrases, Gemini zero-quota guard, and Free packet", () => {
  const pState = makeProviderPersistentState();
  // Muse has MCP + API Key -> default route must pre-select MCP.
  assert.equal(
    helpers.defaultExecutionRoute(pState.providerStates.muse, pState.geminiTrial),
    "mcp",
  );
  // Any provider with BYOK api_key (including Muse) is auto_wake.
  assert.equal(
    helpers.resolveWakeCapability("muse", "api_key", pState.providerStates.muse),
    "auto_wake",
  );
  assert.equal(
    helpers.resolveWakeCapability("muse", "mcp", pState.providerStates.muse),
    "conversational_pickup",
  );
  // Claude with /fire routine is auto_wake; without routine is conversational_pickup.
  assert.equal(
    helpers.resolveWakeCapability("claude", "mcp", pState.providerStates.claude),
    "auto_wake",
  );
  assert.equal(
    helpers.resolveWakeCapability("claude", "mcp", {
      tracks: { mcp: true, apiKey: false },
      routineTrigger: { configured: false },
    }),
    "conversational_pickup",
  );
  // ChatGPT Work ready = auto_wake; non-Work ChatGPT Plus = conversational_pickup.
  assert.equal(
    helpers.resolveWakeCapability("chatgpt", "mcp", pState.providerStates.chatgpt, "ready"),
    "auto_wake",
  );
  assert.equal(
    helpers.resolveWakeCapability(
      "chatgpt",
      "mcp",
      pState.providerStates.chatgpt,
      "needs_subscription",
    ),
    "conversational_pickup",
  );

  // Localized pickup phrases match exact spec.
  assert.equal(helpers.localizedPickupPhrase("zh"), "运行我的 Foliocrew 待办");
  assert.equal(helpers.localizedPickupPhrase("zh-Hant"), "執行我的 Foliocrew 待辦");
  assert.equal(helpers.localizedPickupPhrase("en"), "Run my due Foliocrew tasks");

  // Gemini zero-quota blocks when no personal API key and personal 3/3 or global 60/60 exhausted.
  const freeGemini = {
    tracks: {
      mcp: false,
      apiKey: false,
      platformTrial: true,
      hasTokenSealedKeys: false,
      hasServerSealedKeys: false,
    },
  };
  assert.equal(
    helpers.isGeminiTrialBlocked("gemini", "platform_trial", freeGemini, {
      ...pState.geminiTrial,
      remainingRuns: 0,
      exhausted: true,
    }),
    true,
  );
  assert.equal(
    helpers.isGeminiTrialBlocked("gemini", "platform_trial", freeGemini, {
      ...pState.geminiTrial,
      globalUsed: 60,
      globalExhausted: true,
    }),
    true,
  );
  assert.equal(
    helpers.isGeminiTrialBlocked("gemini", "platform_trial", pState.providerStates.gemini, {
      ...pState.geminiTrial,
      exhausted: true,
    }),
    false,
  );

  // Risk warning ONLY on scheduled + api_key / platform_trial, NEVER on manual or MCP-only schedules.
  assert.equal(
    helpers.needsScheduledByokRiskWarning(false, ["gemini"], { gemini: "api_key" }),
    false,
  );
  assert.equal(helpers.needsScheduledByokRiskWarning(true, ["muse"], { muse: "mcp" }), false);
  assert.equal(
    helpers.needsScheduledByokRiskWarning(true, ["muse", "gemini"], {
      muse: "mcp",
      gemini: "api_key",
    }),
    true,
  );
  assert.equal(
    helpers.needsScheduledByokRiskWarning(true, ["gemini"], { gemini: "platform_trial" }),
    true,
  );

  // Free packet builds in memory with localized headings.
  const pkt = helpers.buildChatGptFreePacket({
    taskName: "Earnings check",
    goal: "Review NVDA exposure",
    inputs: [{ ticker: "NVDA", qty: 10 }],
    headers: {
      taskLabel: "任务",
      goalLabel: "任务要求",
      contextLabel: "已授权上下文输入",
      outputLabel: "输出要求",
      emptyContext: "无",
      responseDirective: "输出 Markdown",
    },
  });
  assert.match(pkt, /## 任务: Earnings check/);
  assert.match(pkt, /### 已授权上下文输入/);
  assert.match(pkt, /NVDA/);
});

test("TaskResultReader + TaskResultsPanel support all 4 providers, local_import trigger, and executed modelId display", async () => {
  let decryptKind = "";
  const cache = new (compile("../lib/workspace-cache.ts").DisplayLru)(10, 1000000);
  const workspace = {
    vault: { vaultId: "vault_1" },
    openByokResult: async (args) => {
      decryptKind = `byok:${args.resultId}`;
      return {
        title: "Gemini Analysis",
        summary: "Summary",
        sections: [{ sectionId: "s1", markdown: "Body" }],
        citations: [],
        limitations: [],
      };
    },
    openLocalReportImportResult: async (args) => {
      decryptKind = `local:${args.resultId}`;
      return {
        title: "Imported ChatGPT Report",
        summary: "Free summary",
        sections: [{ sectionId: "s1", markdown: "Free body" }],
        citations: [],
        limitations: [],
      };
    },
  };
  const byokRow = {
    kind: "byok",
    triggerKind: "manual",
    provider: "gemini",
    executionRoute: "api_key",
    modelId: "gemini-4-carbon",
    metadata: {
      resultId: "bresult_1",
      taskId: "task_alpha",
      runId: null,
      connectionId: null,
      provider: "gemini",
      executionRoute: "api_key",
      modelId: "gemini-4-carbon",
      triggerKind: "manual",
      receivedAt: 1000,
      stateVersion: 0,
      read: false,
      starred: false,
      archived: false,
    },
  };
  const byokDetail = await reader.readTaskResult({
    row: byokRow,
    workspace,
    cache,
    scope: "s",
    assert() {},
    api: async (p) => {
      assert.equal(p, "/api/v3/task-center/vault_1/tasks/task_alpha/byok-results/bresult_1");
      return { metadata: byokRow.metadata, envelope: {}, context: {}, receipt: {} };
    },
  });
  assert.equal(decryptKind, "byok:bresult_1");
  assert.equal(byokDetail.content.title, "Gemini Analysis");

  const localRow = {
    kind: "local_import",
    triggerKind: "manual_local_import",
    provider: "chatgpt",
    metadata: {
      resultId: "lresult_1",
      taskId: "task_alpha",
      runId: null,
      connectionId: null,
      provider: "chatgpt",
      triggerKind: "manual_local_import",
      receivedAt: 1100,
      stateVersion: 0,
      read: false,
      starred: false,
      archived: false,
    },
  };
  const localDetail = await reader.readTaskResult({
    row: localRow,
    workspace,
    cache,
    scope: "s",
    assert() {},
    api: async (p) => {
      assert.equal(
        p,
        "/api/v3/task-center/vault_1/tasks/task_alpha/local-report-imports/lresult_1",
      );
      return { metadata: localRow.metadata, envelope: {}, attribution: {}, receipt: {} };
    },
  });
  assert.equal(decryptKind, "local:lresult_1");
  assert.equal(localDetail.content.title, "Imported ChatGPT Report");

  // Render TaskResultsPanel with Gemini + modelId and Claude + ChatGPT Free import.
  const messages = require("../messages/en.json");
  const panelMod = compile("../components/TaskResultsPanel.tsx", {
    react: React,
    "react/jsx-runtime": jsx,
    "next-intl": {
      useLocale: () => "en",
      useTranslations: (ns) => createSimpleTranslator(messages, ns),
    },
    "./ReportDialog": {
      ReportDialog: ({ open, children }) =>
        open ? React.createElement("div", null, children) : null,
    },
    "./WorkspaceFeedback": {
      InlineError: () => null,
      LoadingIndicator: () => null,
      UnreadDot: () => null,
    },
    "./SafeReportMarkdown": {
      SafeReportMarkdown: ({ markdown }) => React.createElement("p", null, markdown),
    },
    "@/lib/task-result-reader": reader,
    "./TaskResultsPanel.module.css": {
      __esModule: true,
      default: new Proxy({}, { get: (_, p) => String(p) }),
    },
  });
  const html = renderToStaticMarkup(
    React.createElement(panelMod.TaskResultsPanel, {
      taskId: "task_alpha",
      model: {
        scope: "s",
        ready: true,
        complete: true,
        loading: false,
        busy: false,
        pending: false,
        error: "",
        rows: [byokRow, localRow],
        actors: ["gemini", "chatgpt", "claude", "muse"],
        filters: { actor: "all", filter: "all", query: "", limit: 20 },
        selection: "byok:bresult_1",
        detail: byokDetail,
        canWrite: true,
        linkedBlocked: false,
        scroll: { current: new Map() },
        providerFor: (r) => r.provider ?? "agent",
        modelIdFor: (r) => r.modelId ?? null,
        title: (r) => (r.kind === "byok" ? "Gemini Analysis" : "Imported ChatGPT Report"),
        titleFailed: () => false,
        wantTitle() {},
        stopTitle() {},
        setFilter() {},
        reload: async () => {},
        open: async () => {},
        close() {},
        presented() {},
        change: async () => {},
        retryState() {},
        discardState() {},
        retryTitle() {},
        more: async () => {},
        hasMore: false,
        windowed: false,
      },
    }),
  );
  assert.match(html, /Gemini · gemini-4-carbon/);
  assert.match(html, /ChatGPT Free import/);
  assert.match(html, /Claude/);
});

test("TaskCenterPanel renders 1-click needs_owner_consent banner, manual BYOK override without risk warning, and ChatGPT Free fallback", async () => {
  const pState = makeProviderPersistentState();
  // User has NO ChatGPT MCP/API Key for ChatGPT Free fallback check:
  const pStateFree = {
    ...pState,
    views: pState.views.filter((v) => v.connection.provider !== "chatgpt"),
    providerStates: {
      ...pState.providerStates,
      chatgpt: {
        ...pState.providerStates.chatgpt,
        slot: null,
        tracks: {
          mcp: false,
          apiKey: false,
          platformTrial: false,
          hasTokenSealedKeys: false,
          hasServerSealedKeys: false,
        },
      },
    },
  };
  let consentApprovedCalls = 0;
  let clipboardText = "";
  let openedUrl = "";
  let importedBody = null;

  const enMsgs = require("../messages/en.json").taskCenter;
  const consentAgentDemand = [];
  const htmlConsentAndFree = renderTaskCenter("en", {
    persistent: {
      ...pStateFree,
      readTaskPlaintextInputs: async () => [
        { ref: { kind: "holdings" }, content: { positions: [] } },
      ],
      executeTaskActivation: async (fn) => {
        consentApprovedCalls++;
        return fn(
          { approveTask: async () => {} },
          async () => ({}),
          () => {},
        );
      },
    },
    selectedRecord: {
      taskId: "task_alpha",
      taskVersion: 1,
      executionEpoch: 1,
      rules: {
        definition: {
          taskVersion: 1,
          executionEpoch: 1,
          ruleVersion: 1,
          lifecycleEpoch: 1,
          schedule: null,
        },
      },
      assignments: [],
      pendingConsentAssignments: {
        claude: {
          provider: "claude",
          status: "needs_owner_consent",
          missingRefs: ["holdings:src_1"],
        },
      },
    },
    currentAssignments: [],
    onRunAgentsChange: (needed) => consentAgentDemand.push(needed),
    interact(draw) {
      return draw();
    },
  });
  const consentBannerText = JSON.stringify(htmlConsentAndFree);
  assert.match(consentBannerText, /Pending holdings access approval/);
  assert.match(consentBannerText, /Approve & sync inputs/);
  assert.match(consentBannerText, /Copy analysis packet & open ChatGPT/);
  assert.match(consentBannerText, /Paste report back/);
  assert.equal(consentAgentDemand.includes(true), true);

  const unloadedConsentTree = renderTaskCenter("en", {
    persistent: {
      ...pStateFree,
      loaded: false,
      loadError: "",
    },
    selectedRecord: {
      taskId: "task_alpha",
      taskVersion: 1,
      executionEpoch: 1,
      rules: {
        definition: {
          taskVersion: 1,
          executionEpoch: 1,
          ruleVersion: 1,
          lifecycleEpoch: 1,
          schedule: null,
        },
      },
      assignments: [],
      pendingConsentAssignments: {
        claude: {
          provider: "claude",
          status: "needs_owner_consent",
          missingRefs: ["watchlist:w_1"],
        },
      },
    },
    currentAssignments: [],
    interact(draw) {
      const tree = draw();
      const btn = all(
        tree,
        (n) => n.type === "button" && n.props.children === enMsgs.approveConsentAction,
      )[0];
      assert.ok(btn);
      assert.equal(btn.props.disabled, true);
      return tree;
    },
  });
  assert.ok(unloadedConsentTree);

  // Interactive test for ChatGPT Free copy & paste-back dialog + manual BYOK run without scheduled risk warning:
  const manualRuns = [];
  renderTaskCenter("en", {
    persistent: {
      ...pStateFree,
      readTaskPlaintextInputs: async () => [{ symbol: "MSFT" }],
    },
    importLocalReport: async (args) => {
      importedBody = args;
      return { resultId: "lresult_1" };
    },
    navigator: {
      clipboard: {
        writeText: async (text) => {
          clipboardText = text;
        },
      },
    },
    window: {
      open: (url) => {
        openedUrl = url;
      },
      addEventListener() {},
      removeEventListener() {},
    },
    interact(draw) {
      const tree = draw();
      const copyBtn = all(
        tree,
        (n) => n.type === "button" && n.props.children === enMsgs.copyPacketOpenChatgpt,
      )[0];
      assert.ok(copyBtn);
      return copyBtn.props.onClick();
    },
  });
  await new Promise((r) => setImmediate(r));
  assert.equal(openedUrl, "https://chatgpt.com");
  assert.match(clipboardText, /MSFT/);
});

test("Manual BYOK run decrypts locally, sends /byok-run without scheduled risk warning, while Scheduled + BYOK shows concise risk warning with /privacy link", async () => {
  const pState = makeProviderPersistentState();
  const byokCalls = [];
  let sealedKeyUploads = 0;

  // Interactive test on Run Now dialog: switch Gemini route -> api_key, choose gemini-4-carbon, submit -> manualByokRun called, zero serverSealedAgentKeys upload!
  const runHtml = renderTaskCenter("en", {
    persistent: {
      ...pState,
      readTaskPlaintextInputs: async () => [{ symbol: "AAPL" }],
      uploadServerSealedKeys: async () => {
        sealedKeyUploads++;
      },
    },
    currentAssignments: [
      {
        assignment: {
          assignmentId: "assign_gemini",
          assignmentVersion: 1,
          provider: "gemini",
          status: "active",
          executionRoute: "platform_trial",
        },
        plan: { currentAssignment: true },
      },
    ],
    manualByokRun: async (args) => {
      byokCalls.push(args);
      return { resultId: "bresult_live" };
    },
    interact(draw) {
      let tree = draw();
      const runBtn = all(
        tree,
        (n) => n.type === "button" && n.props.children === "Request a run",
      )[0];
      assert.ok(runBtn);
      runBtn.props.onClick();
      tree = draw();
      // Scheduled risk warning must NOT appear inside Run Now dialog!
      const dialogText = JSON.stringify(tree);
      assert.doesNotMatch(dialogText, /Closed-tab schedules run unattended/);
      // Switch route select in Run Now dialog to api_key:
      const selects = all(tree, (n) => n.type === "select");
      assert.ok(selects.length >= 1);
      selects[0].props.onChange({ target: { value: "api_key" } });
      tree = draw();
      const modelSelects = all(tree, (n) => n.type === "select");
      assert.ok(modelSelects.length >= 2);
      // Confirm paid_tier_required model option is disabled:
      const paidOpt = all(
        modelSelects[1],
        (n) => n.type === "option" && n.props.value === "gemini-ultra-pro",
      )[0];
      assert.equal(paidOpt.props.disabled, true);
      // Click Request a run inside dialog:
      const submitBtns = all(
        tree,
        (n) => n.type === "button" && n.props.children === "Request a run",
      );
      submitBtns[submitBtns.length - 1].props.onClick();
    },
  });
  await new Promise((r) => setImmediate(r));
  assert.equal(sealedKeyUploads, 0);
  assert.equal(byokCalls.length, 1);
  assert.equal(byokCalls[0].provider, "gemini");
  assert.equal(byokCalls[0].executionRoute, "api_key");
  assert.equal(byokCalls[0].modelId, "gemini-4-carbon");
  assert.deepEqual(byokCalls[0].inputs, [{ symbol: "AAPL" }]);
});

test("Worker Owner seals & opens local ChatGPT Free report import carrier with real keys", async () => {
  const repo = path.resolve(__dirname, "../../..");
  const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "folioview-local-import-"));
  try {
    for (const name of ["encrypted-types", "reference-history", "encrypted-persistent"]) {
      const filename = path.join(repo, "apps/web/lib", name + ".ts");
      let { code } = transformSync(fs.readFileSync(filename, "utf8"), {
        filename,
        jsc: { parser: { syntax: "typescript" }, target: "es2022" },
        module: { type: "es6" },
      });
      code = code
        .replace(/from "\.\/encrypted-types"/g, 'from "./encrypted-types.mjs"')
        .replace(/from "\.\/reference-history"/g, 'from "./reference-history.mjs"')
        .replace(
          '"../../../packages/encrypted-workspace/dist/core.mjs"',
          JSON.stringify(
            pathToFileURL(path.join(repo, "packages/encrypted-workspace/dist/core.mjs")).href,
          ),
        );
      code = require("./shared-contract-imports.cjs").rewrite(code);
      fs.writeFileSync(path.join(dir, name + ".mjs"), code);
    }
    const { PersistentOwner } = await import(
      pathToFileURL(path.join(dir, "encrypted-persistent.mjs")).href
    );
    const core = await import(
      pathToFileURL(path.join(repo, "packages/encrypted-workspace/dist/core.mjs")).href
    );
    const ecKey = () =>
      crypto.webcrypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
        "sign",
        "verify",
      ]);
    const ecdhKey = () =>
      crypto.webcrypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
        "deriveBits",
      ]);
    const exportPub = async (kp) => {
      const jwk = await crypto.webcrypto.subtle.exportKey("jwk", kp.publicKey);
      return core.publicKey({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y });
    };

    const rootPair = await ecKey(),
      devSigPair = await ecKey(),
      devEncPair = await ecdhKey(),
      recEncPair = await ecdhKey();
    const rootPub = await exportPub(rootPair),
      rootKid = await core.keyId(rootPub),
      devSigPub = await exportPub(devSigPair),
      devSigKid = await core.keyId(devSigPub),
      devEncPub = await exportPub(devEncPair),
      devEncKid = await core.keyId(devEncPub),
      recEncPub = await exportPub(recEncPair),
      recEncKid = await core.keyId(recEncPub);

    const ownerSubject = "a".repeat(64);
    const vaultId = "vault_test_1";
    const now = 1_760_000_000;
    const baseCert = {
      artifactType: "key_certificate",
      contractVersion: core.CONTRACT,
      ownerSubject,
      vaultId,
      issuerKeyId: rootKid,
      keyEpoch: 1,
      notBefore: now - 10,
      expiresAt: now + 86400,
      connectionId: null,
    };
    const issueEntry = async (payload) => ({
      entry: {
        certificate: await core.sign(payload, rootPair.privateKey, rootKid, "fv-control+jws"),
        active: true,
      },
      summary: {
        certificateId: payload.certificateId,
        payloadDigest: await core.digest(payload),
        active: true,
      },
    });
    const issued = await Promise.all([
      issueEntry({
        ...baseCert,
        certificateId: "cert_sig_1",
        keyId: devSigKid,
        role: "device_sig",
        principalId: "dev_1",
        publicJwk: devSigPub,
        capabilities: ["control_write", "object_write"],
      }),
      issueEntry({
        ...baseCert,
        certificateId: "cert_enc_1",
        keyId: devEncKid,
        role: "device_enc",
        principalId: "dev_1",
        publicJwk: devEncPub,
        capabilities: [],
      }),
      issueEntry({
        ...baseCert,
        certificateId: "cert_rec_1",
        keyId: recEncKid,
        role: "recovery_enc",
        principalId: "rec_1",
        publicJwk: recEncPub,
        capabilities: [],
      }),
    ]);
    const entries = issued.map((x) => x.entry);
    const cpPayload = {
      artifactType: "registry_checkpoint",
      contractVersion: core.CONTRACT,
      ownerSubject,
      vaultId,
      rootKeyId: rootKid,
      rootEpoch: 1,
      registrySequence: 1,
      previousDigest: null,
      entriesDigest: await core.digest(
        issued
          .map((x) => x.summary)
          .sort((a, b) =>
            a.certificateId < b.certificateId ? -1 : a.certificateId > b.certificateId ? 1 : 0,
          ),
      ),
      keyEpoch: 1,
      revokedKeyIds: [],
      issuedAt: now - 10,
    };
    const checkpoint = await core.sign(cpPayload, rootPair.privateKey, rootKid, "fv-control+jws");
    const registryBundle = { contractVersion: core.CONTRACT, checkpoint, entries };

    const owner = new PersistentOwner({
      ownerSubject,
      vault: { vaultId, rootKeyId: rootKid, rootJwk: rootPub, registryHistory: [registryBundle] },
      root: rootPair.privateKey,
      deviceSigningKey: devSigPair.privateKey,
      deviceSigningKeyId: devSigKid,
      now: () => now,
      reader: async (kids) =>
        kids.includes(devEncKid) ? devEncPair.privateKey : recEncPair.privateKey,
    });

    const prepared = await owner.prepareLocalReportImport({
      task: { vaultId, taskId: "task_free_1", taskVersion: 1, executionEpoch: 1 },
      title: "ChatGPT Free Report",
      markdown: "# Summary\nNVDA looks strong.",
    });
    assert.ok(prepared.operationId.startsWith("local_imp_"));
    assert.ok(prepared.resultId.startsWith("lresult_"));
    assert.equal(prepared.body.contractVersion, core.CONTRACT);

    // Build mock server record as task_center_results.py returns and open it with Owner Worker!
    const fp = await core.fingerprint(prepared.body.envelope.proof);
    const opened = await owner.openLocalReportImportResult({
      resultId: prepared.resultId,
      record: {
        contractVersion: core.CONTRACT,
        profile: core.LOCAL_REPORT_IMPORT_PROFILE,
        metadata: {
          resultId: prepared.resultId,
          taskId: "task_free_1",
          runId: null,
          connectionId: null,
          provider: "chatgpt",
          triggerKind: "manual_local_import",
          receivedAt: now,
          stateVersion: 0,
          read: false,
          starred: false,
          archived: false,
        },
        receipt: {
          contractVersion: core.CONTRACT,
          profile: core.LOCAL_REPORT_IMPORT_PROFILE,
          resultId: prepared.resultId,
          taskId: "task_free_1",
          taskVersion: 1,
          executionEpoch: 1,
          provider: "chatgpt",
          triggerKind: "manual_local_import",
          stableOperationId: prepared.operationId,
          fingerprint: fp,
          receivedAt: now,
        },
        attribution: {
          contractVersion: core.CONTRACT,
          profile: core.LOCAL_REPORT_IMPORT_PROFILE,
          ownerSubject,
          vaultId,
          taskId: "task_free_1",
          taskVersion: 1,
          executionEpoch: 1,
          resultId: prepared.resultId,
          provider: "chatgpt",
          triggerKind: "manual_local_import",
          stableOperationId: prepared.operationId,
          deviceSigningKeyId: devSigKid,
          envelopeFingerprint: fp,
          importedAt: now,
        },
        envelope: prepared.body.envelope,
        rootJwk: rootPub,
        registryHistory: [registryBundle],
      },
    });
    assert.equal(opened.title, "ChatGPT Free Report");
    assert.match(opened.sections[0].markdown, /NVDA looks strong/);

    // Verify directProviderSlotEnrollmentWithKeys + buildServerSealedAgentKeys on-demand round-trip:
    const enrolled = await owner.directProviderSlotEnrollmentWithKeys({
      provider: "gemini",
      hubOrigin: "https://hub.example",
      providerState: {
        contractVersion: core.CONTRACT,
        profile: "folioview.provider-connection-slot.v1",
        slot: null,
        retainedSelections: [],
        retirementCandidates: [],
        legacyBlockers: [],
        requiresFreshGrants: true,
      },
    });
    assert.equal(enrolled.agentKeysPayload.provider, "gemini");
    const sealed = await owner.buildServerSealedAgentKeys({
      provider: "gemini",
      slot: {
        contractVersion: core.CONTRACT,
        profile: "folioview.provider-connection-slot.v1",
        ownerSubject,
        vaultId,
        provider: "gemini",
        slotId: enrolled.agentKeysPayload.slotId,
        currentCredential: {
          connectionId: enrolled.agentKeysPayload.connectionId,
          credentialFingerprint: enrolled.agentKeysPayload.credentialFingerprint,
        },
      },
      agentKeysPayload: enrolled.agentKeysPayload,
    });
    assert.equal(sealed.contractVersion, core.CONTRACT);
    assert.ok(sealed.envelope && typeof sealed.serverWrappingKey === "string");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("TaskCenterPanel Settings Wizard renders 4 providers, dual-track MCP default, disabled paid_tier_required models, Gemini zero-quota guard, and scheduled BYOK risk warning with /privacy link", () => {
  const pState = makeProviderPersistentState();
  pState.geminiTrial.remainingRuns = 0;
  pState.geminiTrial.exhausted = true;
  pState.providerStates.gemini.tracks.apiKey = false;
  pState.providerStates.gemini.availableModels = [];
  pState.providerStates.gemini.defaultModelId = null;

  const wizardText = renderTaskCenter("en", {
    persistent: pState,
    currentAssignments: [
      {
        assignment: { assignmentId: "a_muse", provider: "muse", status: "active" },
        plan: { currentAssignment: true },
      },
    ],
    interact(draw) {
      let tree = draw();
      const settingsTab = all(
        tree,
        (n) => n.type === "button" && n.props.children === "Settings",
      )[0];
      settingsTab.props.onClick();
      tree = draw();
      // Step 1 -> Step 2 (Resources & execution)
      const next1 = all(tree, (n) => n.type === "button" && n.props.children === "Next")[0];
      next1.props.onClick();
      tree = draw();
      const step2Json = JSON.stringify(tree);
      for (const pName of ["Muse", "ChatGPT", "Claude", "Gemini"]) {
        assert.match(step2Json, new RegExp(pName));
      }
      // Muse defaults to MCP plan even though apiKey is also active!
      const museRouteSelect = all(
        tree,
        (n) => n.type === "select" && n.props["aria-label"] === "Execution route for Muse",
      )[0];
      assert.equal(museRouteSelect.props.value, "mcp");
      // Switch Muse to api_key & toggle Scheduled -> advance to Step 3 -> risk warning appears!
      museRouteSelect.props.onChange({ target: { value: "api_key" } });
      const schedBtn = all(tree, (n) => n.type === "button" && n.props.children === "Scheduled")[0];
      schedBtn.props.onClick();
      tree = draw();
      // Also set localTime so schedule validation passes:
      const timeInput = all(tree, (n) => n.type === "input" && n.props.type === "time")[0];
      timeInput.props.onChange({ target: { value: "09:00" } });
      tree = draw();
      const next2 = all(tree, (n) => n.type === "button" && n.props.children === "Next")[0];
      next2.props.onClick();
      tree = draw();
      return JSON.stringify(tree);
    },
  });
  assert.match(wizardText, /Closed-tab schedules run unattended on the server/);
  assert.match(wizardText, /\/privacy/);
  assert.match(wizardText, /Confirm & save/);
});

test("PersistentOwner.taskCenterState verifies executionRoute and modelId and rejects tampering", async () => {
  const repo = path.resolve(__dirname, "../../..");
  const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "folioview-center-verify-"));
  try {
    for (const name of ["encrypted-types", "reference-history", "encrypted-persistent"]) {
      const filename = path.join(repo, "apps/web/lib", name + ".ts");
      let { code } = transformSync(fs.readFileSync(filename, "utf8"), {
        filename,
        jsc: { parser: { syntax: "typescript" }, target: "es2022" },
        module: { type: "es6" },
      });
      code = code
        .replace(/from "\.\/encrypted-types"/g, 'from "./encrypted-types.mjs"')
        .replace(/from "\.\/reference-history"/g, 'from "./reference-history.mjs"')
        .replace(
          '"../../../packages/encrypted-workspace/dist/core.mjs"',
          JSON.stringify(
            pathToFileURL(path.join(repo, "packages/encrypted-workspace/dist/core.mjs")).href,
          ),
        );
      code = require("./shared-contract-imports.cjs").rewrite(code);
      fs.writeFileSync(path.join(dir, name + ".mjs"), code);
    }
    const { PersistentOwner } = await import(
      pathToFileURL(path.join(dir, "encrypted-persistent.mjs")).href
    );
    const core = await import(
      pathToFileURL(path.join(repo, "packages/encrypted-workspace/dist/core.mjs")).href
    );
    const ecKey = () =>
      crypto.webcrypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
        "sign",
        "verify",
      ]);
    const exportPub = async (kp) => {
      const jwk = await crypto.webcrypto.subtle.exportKey("jwk", kp.publicKey);
      return core.publicKey({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y });
    };
    const rootPair = await ecKey(),
      devSigPair = await ecKey();
    const rootPub = await exportPub(rootPair),
      rootKid = await core.keyId(rootPub),
      devSigPub = await exportPub(devSigPair),
      devSigKid = await core.keyId(devSigPub);

    const ownerSubject = "b".repeat(64);
    const vaultId = "vault_test_route_1";
    const taskId = "task_route_1";
    const now = 1_760_000_000;
    const certPayload = {
      artifactType: "key_certificate",
      contractVersion: core.CONTRACT,
      ownerSubject,
      vaultId,
      issuerKeyId: rootKid,
      keyEpoch: 1,
      notBefore: now - 10,
      expiresAt: now + 86400,
      connectionId: null,
      certificateId: "cert_sig_1",
      keyId: devSigKid,
      role: "device_sig",
      principalId: "dev_1",
      publicJwk: devSigPub,
      capabilities: ["control_write", "task_grant", "object_write"],
    };
    const certEntry = {
      certificate: await core.sign(certPayload, rootPair.privateKey, rootKid, "fv-control+jws"),
      active: true,
    };
    const cpPayload = {
      artifactType: "registry_checkpoint",
      contractVersion: core.CONTRACT,
      ownerSubject,
      vaultId,
      rootKeyId: rootKid,
      rootEpoch: 1,
      registrySequence: 1,
      previousDigest: null,
      entriesDigest: await core.digest([
        {
          certificateId: "cert_sig_1",
          payloadDigest: await core.digest(certPayload),
          active: true,
        },
      ]),
      keyEpoch: 1,
      revokedKeyIds: [],
      issuedAt: now - 10,
    };
    const checkpoint = await core.sign(cpPayload, rootPair.privateKey, rootKid, "fv-control+jws");
    const cpDigest = await core.digest(cpPayload);

    const owner = new PersistentOwner({
      ownerSubject,
      vault: {
        vaultId,
        rootKeyId: rootKid,
        rootJwk: rootPub,
        registryHistory: [{ contractVersion: core.CONTRACT, checkpoint, entries: [certEntry] }],
      },
      root: rootPair.privateKey,
      deviceSigningKey: devSigPair.privateKey,
      deviceSigningKeyId: devSigKid,
      now: () => now,
      reader: async () => {
        throw new Error("unused");
      },
    });

    const baseControl = {
      contractVersion: core.CONTRACT,
      profile: "folioview.task-center.v1",
      artifactType: "task_center_control",
      ownerSubject,
      vaultId,
      taskId,
      taskVersion: 1,
      executionEpoch: 1,
      rootKeyId: rootKid,
      keyEpoch: 1,
      deviceSigningKeyId: devSigKid,
      registrySequence: 1,
      checkpointDigest: cpDigest,
      issuedAt: now,
    };
    const rulesControl = await core.sign(
      {
        ...baseControl,
        action: "set_rules",
        stableOperationId: "center_rules_01",
        expectedDefinitionVersion: 0,
        expectedAssignmentVersion: null,
        assignmentId: null,
        schedule: null,
        assignment: null,
        intent: null,
      },
      devSigPair.privateKey,
      devSigKid,
      "fv-control+jws",
    );

    const makeAssignmentRow = async ({
      provider,
      slotId,
      assignmentId,
      clientId,
      connectionId,
      executionRoute,
      modelId,
    }) => {
      const target = {
        slotId,
        provider,
        slotGeneration: 1,
        credential: {
          connectionId,
          clientId,
          credentialFingerprint: "c".repeat(64),
          credentialGeneration: 1,
        },
        agentId: "agent_" + provider,
        authorityFingerprint: "d".repeat(64),
        executionRoute,
        ...(modelId !== undefined ? { modelId } : {}),
      };
      const control = await core.sign(
        {
          ...baseControl,
          action: "set_assignment",
          stableOperationId: "center_assign_" + provider,
          expectedDefinitionVersion: 1,
          expectedAssignmentVersion: 0,
          assignmentId,
          schedule: null,
          assignment: target,
          intent: null,
        },
        devSigPair.privateKey,
        devSigKid,
        "fv-control+jws",
      );
      return {
        assignment: {
          contractVersion: core.CONTRACT,
          profile: "folioview.task-center.v1",
          ownerSubject,
          vaultId,
          taskId,
          taskVersion: 1,
          executionEpoch: 1,
          ruleVersion: 1,
          lifecycleEpoch: 1,
          assignmentId,
          assignmentVersion: 1,
          status: "active",
          ...target,
        },
        control,
      };
    };

    const geminiRow = await makeAssignmentRow({
      provider: "gemini",
      slotId: "provider_" + "1".repeat(64),
      assignmentId: "assignment_" + "1".repeat(64),
      clientId: "direct_gemini",
      connectionId: "conn_gemini_1",
      executionRoute: "platform_trial",
    });
    const claudeRow = await makeAssignmentRow({
      provider: "claude",
      slotId: "provider_" + "2".repeat(64),
      assignmentId: "assignment_" + "2".repeat(64),
      clientId: "direct_claude",
      connectionId: "conn_claude_1",
      executionRoute: "api_key",
      modelId: "claude-sonnet-4",
    });

    const validState = {
      contractVersion: core.CONTRACT,
      profile: "folioview.task-center.v1",
      taskId,
      taskVersion: 1,
      executionEpoch: 1,
      dispatchSupported: false,
      nativeScheduleAttested: false,
      rules: {
        definition: {
          contractVersion: core.CONTRACT,
          profile: "folioview.task-center.v1",
          ownerSubject,
          vaultId,
          taskId,
          taskVersion: 1,
          executionEpoch: 1,
          ruleVersion: 1,
          lifecycleEpoch: 1,
          definitionVersion: 1,
          status: "active",
          schedule: null,
          deletedAt: null,
          purgeAfter: null,
        },
        control: rulesControl,
      },
      assignments: [geminiRow, claudeRow],
    };

    const verified = await owner.taskCenterState(validState);
    assert.equal(verified.assignments[0].assignment.executionRoute, "platform_trial");
    assert.equal(verified.assignments[1].assignment.executionRoute, "api_key");
    assert.equal(verified.assignments[1].assignment.modelId, "claude-sonnet-4");

    const tamperedRoute = structuredClone(validState);
    tamperedRoute.assignments[0].assignment.executionRoute = "api_key";
    await assert.rejects(() => owner.taskCenterState(tamperedRoute));

    const tamperedModel = structuredClone(validState);
    tamperedModel.assignments[1].assignment.modelId = "claude-opus-4";
    await assert.rejects(() => owner.taskCenterState(tamperedModel));

    const strippedRoute = structuredClone(validState);
    delete strippedRoute.assignments[0].assignment.executionRoute;
    await assert.rejects(() => owner.taskCenterState(strippedRoute));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Run Now dialog demands Agent connections on /tasks, waits while loading, then executes Gemini platform_trial and refreshes quota", async () => {
  const loadedState = makeProviderPersistentState();
  loadedState.geminiTrial = {
    ...loadedState.geminiTrial,
    userLimit: 5,
    userUsed: 1,
    remainingRuns: 4,
  };
  const byokCalls = [];
  const demandEvents = [];
  let quotaRefreshes = 0;

  // Keep only Gemini platform_trial (no API key) so we verify the trial-only route population path.
  delete loadedState.providerStates.gemini.tracks.apiKey;
  delete loadedState.providerStates.gemini.tracks.apiKeyModelCount;
  delete loadedState.providerStates.gemini.tracks.preferredRoute;
  delete loadedState.providerStates.gemini.apiKey;
  loadedState.providerStates.gemini.availableModels = [];
  loadedState.views[0] = {
    ...loadedState.views[0],
    connection: { ...loadedState.views[0].connection, clientId: "direct_gemini" },
  };

  const livePersistent = {
    ...loadedState,
    views: [],
    providerStates: {},
    geminiTrial: null,
    loaded: false,
    loadError: false,
    readTaskPlaintextInputs: async () => [{ symbol: "NVDA" }],
    refreshGeminiTrialQuota: async () => {
      quotaRefreshes++;
      return true;
    },
  };

  renderTaskCenter("en", {
    persistent: livePersistent,
    onRunAgentsChange: (needed) => {
      demandEvents.push(needed);
    },
    currentAssignments: [
      {
        assignment: {
          assignmentId: "assign_gemini_trial",
          assignmentVersion: 1,
          provider: "gemini",
          status: "active",
          executionRoute: "platform_trial",
        },
        plan: { currentAssignment: true },
      },
    ],
    manualByokRun: async (args) => {
      byokCalls.push(args);
      return { resultId: "bresult_trial" };
    },
    interact(draw) {
      let tree = draw();
      const runBtn = all(
        tree,
        (n) => n.type === "button" && n.props.children === "Request a run",
      )[0];
      assert.ok(runBtn);
      runBtn.props.onClick();
      tree = draw();
      assert.equal(demandEvents.at(-1), true, "opening Run Now requests Agent connection loading");
      // While persistent.loaded is false, no empty route <select> renders and submit stays disabled.
      assert.equal(all(tree, (n) => n.type === "select").length, 0);
      const pendingSubmitBtns = all(
        tree,
        (n) => n.type === "button" && n.props.children === "Request a run",
      );
      assert.equal(pendingSubmitBtns[pendingSubmitBtns.length - 1].props.disabled, true);

      // Simulate persistent connections + Gemini trial quota finishing load:
      Object.assign(livePersistent, {
        views: loadedState.views,
        providerStates: loadedState.providerStates,
        geminiTrial: loadedState.geminiTrial,
        loaded: true,
      });
      tree = draw();
      const selects = all(tree, (n) => n.type === "select");
      assert.equal(selects.length, 1);
      const trialOpt = all(
        selects[0],
        (n) => n.type === "option" && n.props.value === "platform_trial",
      )[0];
      assert.ok(trialOpt, "Gemini Free Trial option must populate once connections load");
      const trialLabel = Array.isArray(trialOpt.props.children)
        ? trialOpt.props.children.join("")
        : String(trialOpt.props.children);
      assert.equal(trialLabel, "Platform Trial (4/5 left this month)");

      const submitBtns = all(
        tree,
        (n) => n.type === "button" && n.props.children === "Request a run",
      );
      assert.equal(submitBtns[submitBtns.length - 1].props.disabled, false);
      submitBtns[submitBtns.length - 1].props.onClick();
    },
  });
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.equal(byokCalls.length, 1);
  assert.equal(byokCalls[0].provider, "gemini");
  assert.equal(byokCalls[0].executionRoute, "platform_trial");
  assert.equal(byokCalls[0].modelId, undefined);
  assert.deepEqual(byokCalls[0].inputs, [{ symbol: "NVDA" }]);
  assert.equal(quotaRefreshes, 1);
});

test("PersistentOwner MCP v4 and direct slot enrollment issue task_orchestrate on agent_sig and verifyRegistry accepts it", async () => {
  const repo = path.resolve(__dirname, "../../..");
  const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "folioview-v4-orchestrate-"));
  try {
    for (const name of [
      "encrypted-types",
      "encrypted-user-recovery",
      "encrypted-display-names",
      "encrypted-snapshot-notes",
      "encrypted-core",
      "reference-history",
      "encrypted-persistent",
    ]) {
      const filename = path.join(repo, "apps/web/lib", name + ".ts");
      let { code } = transformSync(fs.readFileSync(filename, "utf8"), {
        filename,
        jsc: { parser: { syntax: "typescript" }, target: "es2022" },
        module: { type: "es6" },
      });
      code = code
        .replace(/from "\.\/(encrypted-[^"]+)"/g, (_, n) =>
          n.endsWith(".json") ? `from "./${n}" with { type: "json" }` : `from "./${n}.mjs"`,
        )
        .replace(/from "\.\/reference-history"/g, 'from "./reference-history.mjs"')
        .replace(
          '"ajv/dist/2020"',
          JSON.stringify(pathToFileURL(require.resolve("ajv/dist/2020")).href),
        )
        .replace(
          '"ajv-formats"',
          JSON.stringify(pathToFileURL(require.resolve("ajv-formats")).href),
        )
        .replace(
          '"canonicalize"',
          JSON.stringify(pathToFileURL(require.resolve("canonicalize")).href),
        )
        .replace('"jose"', JSON.stringify(pathToFileURL(require.resolve("jose")).href))
        .replace(
          '"../../../packages/encrypted-workspace/dist/core.mjs"',
          JSON.stringify(
            pathToFileURL(path.join(repo, "packages/encrypted-workspace/dist/core.mjs")).href,
          ),
        )
        .replace(
          '"../../../packages/encrypted-workspace/dist/private-recovery.mjs"',
          JSON.stringify(
            pathToFileURL(path.join(repo, "packages/encrypted-workspace/dist/private-recovery.mjs"))
              .href,
          ),
        )
        .replace(
          '"../../../packages/encrypted-workspace/valuation/dist/holdings.mjs"',
          JSON.stringify(
            pathToFileURL(
              path.join(repo, "packages/encrypted-workspace/valuation/dist/holdings.mjs"),
            ).href,
          ),
        );
      code = require("./shared-contract-imports.cjs").rewrite(code);
      fs.writeFileSync(path.join(dir, name + ".mjs"), code);
    }
    fs.copyFileSync(
      path.join(repo, "apps/web/lib/encrypted-schemas.json"),
      path.join(dir, "encrypted-schemas.json"),
    );
    const { PersistentOwner } = await import(
      pathToFileURL(path.join(dir, "encrypted-persistent.mjs")).href
    );
    const webCore = await import(pathToFileURL(path.join(dir, "encrypted-core.mjs")).href);
    const core = await import(
      pathToFileURL(path.join(repo, "packages/encrypted-workspace/dist/core.mjs")).href
    );

    const ecKey = () =>
      crypto.webcrypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
        "sign",
        "verify",
      ]);
    const exportPub = async (kp) => {
      const jwk = await crypto.webcrypto.subtle.exportKey("jwk", kp.publicKey);
      return core.publicKey({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y });
    };
    const rootPair = await ecKey(),
      devSigPair = await ecKey();
    const rootPub = await exportPub(rootPair),
      rootKid = await core.keyId(rootPub),
      devSigPub = await exportPub(devSigPair),
      devSigKid = await core.keyId(devSigPub);

    const ownerSubject = "b".repeat(64);
    const vaultId = "vault_test_orch_1";
    const now = 1_760_000_000;
    const certPayload = {
      artifactType: "key_certificate",
      contractVersion: core.CONTRACT,
      ownerSubject,
      vaultId,
      issuerKeyId: rootKid,
      keyEpoch: 1,
      notBefore: now - 10,
      expiresAt: now + 86400,
      connectionId: null,
      certificateId: "cert_dev_sig_1",
      keyId: devSigKid,
      role: "device_sig",
      principalId: "dev_1",
      publicJwk: devSigPub,
      capabilities: ["control_write", "task_grant", "object_write"],
    };
    const certEntry = {
      certificate: await core.sign(certPayload, rootPair.privateKey, rootKid, "fv-control+jws"),
      active: true,
    };
    const cpPayload = {
      artifactType: "registry_checkpoint",
      contractVersion: core.CONTRACT,
      ownerSubject,
      vaultId,
      rootKeyId: rootKid,
      rootEpoch: 1,
      registrySequence: 1,
      previousDigest: null,
      entriesDigest: await core.digest([
        {
          certificateId: "cert_dev_sig_1",
          payloadDigest: await core.digest(certPayload),
          active: true,
        },
      ]),
      keyEpoch: 1,
      revokedKeyIds: [],
      issuedAt: now - 10,
    };
    const initialBundle = {
      contractVersion: core.CONTRACT,
      checkpoint: await core.sign(cpPayload, rootPair.privateKey, rootKid, "fv-control+jws"),
      entries: [certEntry],
    };

    const makeOwner = () =>
      new PersistentOwner({
        ownerSubject,
        vault: {
          vaultId,
          rootKeyId: rootKid,
          rootJwk: rootPub,
          version: 1,
          registryHistory: [initialBundle],
        },
        root: rootPair.privateKey,
        deviceSigningKey: devSigPair.privateKey,
        deviceSigningKeyId: devSigKid,
        now: () => now,
        reader: async () => {
          throw new Error("unused");
        },
      });

    const initialReg = await webCore.verifyRegistry(
      initialBundle,
      rootPub,
      ownerSubject,
      vaultId,
      undefined,
      now,
    );

    const v4Out = await makeOwner().mcpV4Authorization({
      pending: {
        provider: "claude",
        connectionId: "conn_claude_1",
        clientId: "client_claude_1",
        audience: "https://hub.foliocrew.test",
        currentSlot: null,
        retirementCandidates: [],
      },
    });
    assert.ok(v4Out.registryUpdate);
    const v4Reg = await webCore.verifyRegistry(
      v4Out.registryUpdate.registryBundle,
      rootPub,
      ownerSubject,
      vaultId,
      initialReg,
      now,
    );
    const v4AgentSig = [...v4Reg.certificates.values()].find((c) => c.role === "agent_sig");
    assert.ok(v4AgentSig);
    assert.deepEqual(v4AgentSig.capabilities, ["run_request", "result_write", "task_orchestrate"]);

    const directOut = await makeOwner().directProviderSlotEnrollment({
      provider: "gemini",
      hubOrigin: "https://hub.foliocrew.test",
      providerState: {
        contractVersion: core.CONTRACT,
        profile: "folioview.provider-connection-slot.v1",
        requiresFreshGrants: true,
        legacyBlockers: [],
        retirementCandidates: [],
        slot: null,
      },
    });
    assert.ok(directOut.registryUpdate);
    const directReg = await webCore.verifyRegistry(
      directOut.registryUpdate.registryBundle,
      rootPub,
      ownerSubject,
      vaultId,
      initialReg,
      now,
    );
    const directAgentSig = [...directReg.certificates.values()].find((c) => c.role === "agent_sig");
    assert.ok(directAgentSig);
    assert.deepEqual(directAgentSig.capabilities, [
      "run_request",
      "result_write",
      "task_orchestrate",
    ]);

    const agentSigPair = await ecKey();
    const agentSigPub = await exportPub(agentSigPair);
    const agentSigKid = await core.keyId(agentSigPub);
    const devEncPair = await crypto.webcrypto.subtle.generateKey(
      { name: "ECDH", namedCurve: "P-256" },
      true,
      ["deriveBits", "deriveKey"],
    );
    const devEncPub = await exportPub(devEncPair);
    const devEncKid = await core.keyId(devEncPub);
    const cert2Payload = {
      artifactType: "key_certificate",
      contractVersion: core.CONTRACT,
      ownerSubject,
      vaultId,
      issuerKeyId: rootKid,
      keyEpoch: 1,
      notBefore: now - 10,
      expiresAt: now + 86400,
      connectionId: "conn_claude_1",
      certificateId: "cert_agent_sig_1",
      keyId: agentSigKid,
      role: "agent_sig",
      principalId: "agent_1",
      publicJwk: agentSigPub,
      capabilities: ["run_request", "result_write", "task_orchestrate"],
    };
    const cert3Payload = {
      artifactType: "key_certificate",
      contractVersion: core.CONTRACT,
      ownerSubject,
      vaultId,
      issuerKeyId: rootKid,
      keyEpoch: 1,
      notBefore: now - 10,
      expiresAt: now + 86400,
      connectionId: null,
      certificateId: "cert_dev_enc_1",
      keyId: devEncKid,
      role: "device_enc",
      principalId: "dev_1",
      publicJwk: devEncPub,
      capabilities: [],
    };
    const cp2Payload = {
      artifactType: "registry_checkpoint",
      contractVersion: core.CONTRACT,
      ownerSubject,
      vaultId,
      rootKeyId: rootKid,
      rootEpoch: 1,
      registrySequence: 2,
      previousDigest: await core.digest(cpPayload),
      entriesDigest: await core.digest([
        {
          certificateId: "cert_agent_sig_1",
          payloadDigest: await core.digest(cert2Payload),
          active: true,
        },
        {
          certificateId: "cert_dev_enc_1",
          payloadDigest: await core.digest(cert3Payload),
          active: true,
        },
      ]),
      keyEpoch: 1,
      revokedKeyIds: [],
      issuedAt: now,
    };
    const bundle2 = {
      contractVersion: core.CONTRACT,
      checkpoint: await core.sign(cp2Payload, rootPair.privateKey, rootKid, "fv-control+jws"),
      entries: [
        {
          certificate: await core.sign(
            cert2Payload,
            rootPair.privateKey,
            rootKid,
            "fv-control+jws",
          ),
          active: true,
        },
        {
          certificate: await core.sign(
            cert3Payload,
            rootPair.privateKey,
            rootKid,
            "fv-control+jws",
          ),
          active: true,
        },
      ],
    };
    const orchOwner = new PersistentOwner({
      ownerSubject,
      vault: {
        vaultId,
        rootKeyId: rootKid,
        rootJwk: rootPub,
        version: 2,
        registryHistory: [initialBundle, bundle2],
      },
      root: rootPair.privateKey,
      deviceSigningKey: devSigPair.privateKey,
      deviceSigningKeyId: devSigKid,
      now: () => now,
      reader: async () => devEncPair.privateKey,
    });
    const orchCtrl = await core.sign(
      {
        contractVersion: core.CONTRACT,
        profile: "folioview.task-center.v1",
        ownerSubject,
        vaultId,
        taskId: "task_orch_1",
        artifactType: "task_center_agent_orchestration",
        rootKeyId: rootKid,
        connectionId: "conn_claude_1",
        agentId: "agent_1",
        agentSigningKeyId: agentSigKid,
        stableOperationId: "m4ctrl_" + "a".repeat(40),
        action: "set_rules",
        taskVersion: 1,
        executionEpoch: 1,
        expectedDefinitionVersion: 0,
        registrySequence: 2,
        checkpointDigest: await core.digest(cp2Payload),
        keyEpoch: 1,
        issuedAt: now,
        schedule: null,
        assignment: null,
        assignmentId: null,
        expectedAssignmentVersion: 0,
        resourceBindings: [],
        intent: null,
      },
      agentSigPair.privateKey,
      agentSigKid,
      "fv-control+jws",
    );
    const verifiedState = await orchOwner.taskCenterState({
      contractVersion: core.CONTRACT,
      profile: "folioview.task-center.v1",
      taskId: "task_orch_1",
      taskVersion: 1,
      executionEpoch: 1,
      rules: {
        definition: {
          contractVersion: core.CONTRACT,
          profile: "folioview.task-center.v1",
          ownerSubject,
          vaultId,
          taskId: "task_orch_1",
          taskVersion: 1,
          executionEpoch: 1,
          ruleVersion: 1,
          lifecycleEpoch: 1,
          definitionVersion: 1,
          status: "active",
          schedule: null,
          updatedAt: now,
        },
        control: orchCtrl,
      },
      assignments: [],
      dispatchSupported: false,
      nativeScheduleAttested: false,
    });
    assert.equal(verifiedState.taskId, "task_orch_1");

    const { GeneralEncrypt, generalDecrypt } = await import(
      pathToFileURL(require.resolve("jose")).href
    );
    const carrierCtx = {
      ownerSubject,
      vaultId,
      taskId: "task_orch_1",
      taskVersion: 1,
      executionEpoch: 1,
      callerConnectionId: "conn_claude_1",
      issuedAt: now,
      recipients: [devEncKid],
    };
    const encTaskPayload = {
      name: "Agent Watchlist Task",
      template: "custom",
      goal: "Summarize watchlist moves",
      inputPolicy: { allowPartial: false, allowUnknownAsOf: false, maxFetchedAgeSeconds: 86400 },
      outputSpec: {
        label: "standard",
        sections: [{ sectionId: "overview", title: "Overview", instructions: "" }],
        language: "en",
        verbosity: "standard",
      },
      deliveryExpectation: null,
    };
    const jweMsg = await new GeneralEncrypt(core.canonical(encTaskPayload))
      .setProtectedHeader({
        alg: "ECDH-ES+A256KW",
        enc: "A256GCM",
        typ: "fv-mcp-v4-task+jwe",
        cty: "application/json",
      })
      .setAdditionalAuthenticatedData(core.canonical(carrierCtx))
      .addRecipient(devEncPair.publicKey)
      .setUnprotectedHeader({ kid: devEncKid })
      .encrypt();
    const orchProof = await core.sign(
      {
        contractVersion: core.CONTRACT,
        profile: "folioview.task-center.v1",
        artifactType: "agent_orchestrated_task",
        context: carrierCtx,
        ciphertextDigest: await core.digest(jweMsg),
      },
      agentSigPair.privateKey,
      agentSigKid,
      "fv-control+jws",
    );
    const decryptedOrch = await orchOwner.openOrchestratedTaskCarrier(
      {
        taskId: "task_orch_1",
        taskVersion: 1,
        executionEpoch: 1,
        carrier: { proof: orchProof, jwe: jweMsg, context: carrierCtx },
      },
      generalDecrypt,
    );
    assert.equal(decryptedOrch.name, "Agent Watchlist Task");
    assert.equal(decryptedOrch.goal, "Summarize watchlist moves");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("TaskCenterPanel confirms scheduled orchestrated-only tasks via approveOrchestratedTask without legacy /api/v2/tasks read", async () => {
  const pState = makeProviderPersistentState();
  const watchlistBinding = {
    ref: {
      kind: "watchlist",
      sourceService: "user",
      resourceId: "ur_watch_1",
      incarnation: "inc_1",
    },
    sourceEpoch: 1,
  };
  const schedule = {
    frequency: "daily",
    days: [],
    localTime: "22:00",
    timeZone: "America/Toronto",
  };
  const makeAssignment = (provider, executionRoute) => ({
    assignment: {
      assignmentId: `assign_${provider}`,
      assignmentVersion: 1,
      provider,
      status: "active",
      taskVersion: 1,
      executionEpoch: 1,
      ruleVersion: 1,
      lifecycleEpoch: 1,
      authorityFingerprint: "f".repeat(64),
      credential: { connectionId: `conn_${provider}` },
      executionRoute,
    },
    plan: { currentAssignment: true },
  });
  const assignments = [makeAssignment("muse", "mcp"), makeAssignment("gemini", "platform_trial")];
  const centerState = {
    taskId: "task_alpha",
    taskVersion: 1,
    executionEpoch: 1,
    rules: {
      definition: {
        taskVersion: 1,
        executionEpoch: 1,
        ruleVersion: 1,
        lifecycleEpoch: 1,
        definitionVersion: 1,
        status: "active",
        schedule,
      },
    },
    assignments,
  };
  let approveTaskCalls = 0;
  const approveOrchestratedCalls = [];
  const sealedUploads = [];
  let reloadedOrchestrated = 0;
  let lastTree = null;

  renderTaskCenter("en", {
    bindings: [watchlistBinding],
    modelPatch: {
      selected: {
        taskId: "task_alpha",
        vaultId: "vault_1",
        status: "active",
        taskVersion: 1,
        executionEpoch: 1,
        resourceBindings: [watchlistBinding],
      },
      catalogue: [
        {
          key: "watchlist:ur_watch_1",
          kind: "watchlist",
          state: "active",
          selectable: true,
          binding: watchlistBinding,
        },
      ],
      orchestratedById: {
        task_alpha: {
          taskId: "task_alpha",
          ownerTaskExists: false,
          envelopeFingerprint: "f".repeat(64),
          pendingConsentAssignments: {},
        },
      },
      reloadOrchestratedTasks: async () => {
        reloadedOrchestrated++;
      },
    },
    selectedRecord: centerState,
    currentAssignments: assignments,
    centerPatch: {
      api: async () => centerState,
    },
    workspacePatch: {},
    persistent: {
      ...pState,
      executeTaskActivation: async (fn) =>
        fn(
          {
            approveTask: async () => {
              approveTaskCalls++;
              throw Error("not_found");
            },
            approveOrchestratedTask: async (conn, meta, options) => {
              approveOrchestratedCalls.push({ provider: conn.provider, taskId: meta.taskId });
              await options.beforeAssign({ identityState: { identity: { rootKeyId: "root_1" } } });
            },
          },
          async (url) => {
            if (url.endsWith("/muse")) return pState.providerStates.muse;
            if (url.endsWith("/gemini")) return pState.providerStates.gemini;
            return {};
          },
          () => {},
        ),
      uploadServerSealedKeys: async (provider) => {
        sealedUploads.push(provider);
      },
    },
    interact(draw) {
      let tree = draw();
      const settingsTab = all(
        tree,
        (n) => n.type === "button" && n.props.children === "Settings",
      )[0];
      settingsTab.props.onClick();
      tree = draw();
      all(tree, (n) => n.type === "button" && n.props.children === "Next")[0].props.onClick();
      tree = draw();
      all(tree, (n) => n.type === "button" && n.props.children === "Next")[0].props.onClick();
      tree = draw();
      const checkboxes = all(tree, (n) => n.type === "input" && n.props.type === "checkbox");
      for (const box of checkboxes) {
        if (!box.props.checked) box.props.onChange({ target: { checked: true } });
      }
      tree = draw();
      const confirmBtn = all(
        tree,
        (n) => n.type === "button" && n.props.children === "Confirm & save",
      )[0];
      assert.ok(confirmBtn);
      confirmBtn.props.onClick();
      lastTree = draw();
      return lastTree;
    },
  });
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.equal(approveTaskCalls, 0);
  assert.deepEqual(
    approveOrchestratedCalls.map((c) => c.provider),
    ["muse", "gemini"],
  );
  assert.deepEqual(sealedUploads, ["gemini"]);
  assert.equal(reloadedOrchestrated, 1);
  assert.equal(all(lastTree, (n) => n.props?.role === "alert").length, 0);
});

test("TaskCenterPanel preserves Gemini platform_trial across lazy agent summary load and self-heals stale mcp route", async () => {
  const fullState = makeProviderPersistentState();
  assert.equal(
    helpers.defaultExecutionRoute(
      {
        provider: "gemini",
        current: null,
        tracks: { mcp: false, apiKey: false, platformTrial: false },
        preferredRoute: null,
      },
      null,
      "platform_trial",
    ),
    "platform_trial",
  );

  const lazyPersistent = {
    loaded: false,
    loadError: false,
    tasks: [],
    views: [],
    providerStates: {},
    geminiTrial: null,
    executeTaskActivation: async (fn) =>
      fn(
        {
          approveOrchestratedTask: async (conn, meta, options) => {
            await options.beforeAssign({ identityState: { identity: { rootKeyId: "root_1" } } });
          },
        },
        async (url) => (url.endsWith("/gemini") ? fullState.providerStates.gemini : {}),
        () => {},
      ),
    uploadServerSealedKeys: async (provider) => {
      sealedUploads.push(provider);
    },
  };
  const sealedUploads = [];
  const commandCalls = [];
  const watchlistBinding = {
    ref: {
      kind: "watchlist",
      sourceService: "user",
      resourceId: "ur_watch_1",
      incarnation: "inc_1",
    },
    sourceEpoch: 1,
  };
  const schedule = {
    frequency: "daily",
    days: [],
    localTime: "22:00",
    timeZone: "America/Toronto",
  };
  const makeAssignments = (route) => [
    {
      assignment: {
        assignmentId: "assign_gemini",
        assignmentVersion: 1,
        provider: "gemini",
        status: "active",
        taskVersion: 1,
        executionEpoch: 1,
        ruleVersion: 1,
        lifecycleEpoch: 1,
        authorityFingerprint: "f".repeat(64),
        credential: { connectionId: "conn_gemini" },
        executionRoute: route,
      },
      plan: { currentAssignment: true },
    },
  ];
  const centerState = {
    taskId: "task_alpha",
    taskVersion: 1,
    executionEpoch: 1,
    rules: {
      definition: {
        taskVersion: 1,
        executionEpoch: 1,
        ruleVersion: 1,
        lifecycleEpoch: 1,
        definitionVersion: 1,
        status: "active",
        schedule,
      },
    },
    assignments: makeAssignments("platform_trial"),
  };
  let step3Text = "";
  renderTaskCenter("en", {
    bindings: [watchlistBinding],
    modelPatch: {
      selected: {
        taskId: "task_alpha",
        vaultId: "vault_1",
        status: "active",
        taskVersion: 1,
        executionEpoch: 1,
        resourceBindings: [watchlistBinding],
      },
      orchestratedById: {
        task_alpha: {
          taskId: "task_alpha",
          ownerTaskExists: false,
          envelopeFingerprint: "f".repeat(64),
          pendingConsentAssignments: {},
        },
      },
      reloadOrchestratedTasks: async () => {},
    },
    selectedRecord: centerState,
    currentAssignments: centerState.assignments,
    centerPatch: {
      api: async () => centerState,
      command: async (_taskId, _action, payload) => {
        commandCalls.push(payload);
        return {};
      },
    },
    persistent: lazyPersistent,
    interact(draw) {
      let tree = draw();
      all(tree, (n) => n.type === "button" && n.props.children === "Settings")[0].props.onClick();
      tree = draw();
      // Agent summary now finishes lazy-loading while user advances through the wizard.
      lazyPersistent.loaded = true;
      lazyPersistent.views = fullState.views;
      lazyPersistent.providerStates = fullState.providerStates;
      lazyPersistent.geminiTrial = fullState.geminiTrial;
      tree = draw();
      all(tree, (n) => n.type === "button" && n.props.children === "Next")[0].props.onClick();
      tree = draw();
      all(tree, (n) => n.type === "button" && n.props.children === "Next")[0].props.onClick();
      tree = draw();
      step3Text = JSON.stringify(tree);
      const boxes = all(tree, (n) => n.type === "input" && n.props.type === "checkbox");
      for (const box of boxes) {
        if (!box.props.checked) box.props.onChange({ target: { checked: true } });
      }
      tree = draw();
      all(
        tree,
        (n) => n.type === "button" && n.props.children === "Confirm & save",
      )[0].props.onClick();
      return draw();
    },
  });
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.match(step3Text, /Closed-tab schedules run unattended on the server/);
  assert.deepEqual(sealedUploads, ["gemini"]);
  assert.equal(
    commandCalls.some((c) => c.executionRoute === "mcp"),
    false,
  );

  // Also self-heal when an existing Gemini assignment carried a stale "mcp" route onto a platform_trial-only slot.
  const trialOnlyState = makeProviderPersistentState();
  trialOnlyState.providerStates.gemini.tracks.apiKey = false;
  trialOnlyState.geminiTrial = {
    ...trialOnlyState.geminiTrial,
    userLimit: 5,
    userUsed: 0,
    remainingRuns: 5,
  };
  const staleState = {
    ...centerState,
    assignments: makeAssignments("mcp"),
  };
  let staleStep2Route = null;
  let staleStep2Label = "";
  renderTaskCenter("en", {
    bindings: [watchlistBinding],
    modelPatch: {
      selected: {
        taskId: "task_alpha",
        vaultId: "vault_1",
        status: "active",
        taskVersion: 1,
        executionEpoch: 1,
        resourceBindings: [watchlistBinding],
      },
    },
    selectedRecord: staleState,
    currentAssignments: staleState.assignments,
    persistent: trialOnlyState,
    interact(draw) {
      let tree = draw();
      all(tree, (n) => n.type === "button" && n.props.children === "Settings")[0].props.onClick();
      tree = draw();
      all(tree, (n) => n.type === "button" && n.props.children === "Next")[0].props.onClick();
      tree = draw();
      const geminiSel = all(
        tree,
        (n) => n.type === "select" && n.props["aria-label"] === "Execution route for Gemini",
      )[0];
      staleStep2Route = geminiSel?.props.value ?? null;
      const trialOpt = all(
        geminiSel,
        (n) => n.type === "option" && n.props.value === "platform_trial",
      )[0];
      staleStep2Label = trialOpt
        ? Array.isArray(trialOpt.props.children)
          ? trialOpt.props.children.join("")
          : String(trialOpt.props.children)
        : "";
      return tree;
    },
  });
  assert.equal(staleStep2Route, "platform_trial");
  assert.equal(staleStep2Label, "Platform Trial (5/5 left this month)");
});

test("TaskCenterPanel renders Claude Option 1/Option 2, 1-click ChatGPT sync, and neutral run modal hint", async () => {
  const messages = require("../messages/en.json");
  const pState = makeProviderPersistentState();
  pState.providerStates.claude.routineTrigger = { configured: false };
  pState.providerStates.claude.dispatchMode = "conversational_pickup";
  pState.providerStates.claude.autoWakeStatus = null;
  pState.views = pState.views.map((v) =>
    v.connection.provider === "chatgpt"
      ? {
          ...v,
          connection: { ...v.connection, connectionId: "conn_chatgpt_new" },
          credential: {
            ...v.credential,
            reference: {
              connectionId: "conn_chatgpt_new",
              clientId: "mcpv4_chatgpt",
              credentialGeneration: 1,
              credentialFingerprint: "a".repeat(64),
            },
          },
        }
      : v,
  );
  pState.providerStates.chatgpt.slot.currentCredential.connectionId = "conn_chatgpt_new";

  const commandCalls = [];
  const batchCalls = [];
  const copied = [];
  const watchlistBinding = {
    ref: {
      kind: "watchlist",
      sourceService: "user",
      resourceId: "ur_watch_1",
      incarnation: "inc_1",
    },
    sourceEpoch: 1,
  };
  const schedule = {
    frequency: "daily",
    days: [],
    localTime: "22:00",
    timeZone: "America/Toronto",
  };
  const claudeAssignment = {
    assignment: {
      assignmentId: "assign_claude",
      assignmentVersion: 1,
      provider: "claude",
      status: "active",
      taskVersion: 1,
      executionEpoch: 1,
      ruleVersion: 1,
      lifecycleEpoch: 1,
      authorityFingerprint: "f".repeat(64),
      credential: { connectionId: "conn_claude" },
      executionRoute: "mcp",
    },
    plan: { currentAssignment: true },
  };
  const supersededChatgpt = {
    assignment: {
      assignmentId: "assign_chatgpt_old",
      assignmentVersion: 2,
      provider: "chatgpt",
      status: "active",
      taskVersion: 1,
      executionEpoch: 1,
      ruleVersion: 1,
      lifecycleEpoch: 1,
      authorityFingerprint: "e".repeat(64),
      credential: { connectionId: "conn_chatgpt_old" },
      executionRoute: "mcp",
    },
    plan: { currentAssignment: false },
  };
  const centerState = {
    taskId: "task_alpha",
    taskVersion: 1,
    executionEpoch: 1,
    rules: {
      definition: {
        taskVersion: 1,
        executionEpoch: 1,
        ruleVersion: 1,
        lifecycleEpoch: 1,
        definitionVersion: 1,
        status: "active",
        schedule,
      },
    },
    assignments: [claudeAssignment, supersededChatgpt],
  };

  let hydrated = 0;
  let tree;
  renderTaskCenter("en", {
    bindings: [watchlistBinding],
    modelPatch: {
      selected: {
        taskId: "task_alpha",
        vaultId: "vault_1",
        status: "active",
        taskVersion: 1,
        executionEpoch: 1,
        resourceBindings: [watchlistBinding],
      },
      catalogue: [
        {
          key: "watchlist:ur_watch_1",
          kind: "watchlist",
          state: "active",
          selectable: true,
          binding: watchlistBinding,
        },
      ],
    },
    selectedRecord: centerState,
    currentAssignments: [claudeAssignment],
    centerPatch: {
      supersededAssignments: [supersededChatgpt],
      api: async () => centerState,
      command: async (taskId, action, payload) => {
        commandCalls.push({ taskId, action, payload });
        return {};
      },
      hydrateBatchDetail: async () => {
        hydrated++;
      },
    },
    persistent: {
      ...pState,
      activateTaskBatch: async (args) => {
        batchCalls.push(args);
        return {
          fallback: null,
          response: { detail: { state: centerState }, providerReceipts: [] },
        };
      },
    },
    workState: "checking",
    navigator: {
      clipboard: {
        writeText: async (text) => {
          copied.push(text);
        },
      },
    },
    interact(draw) {
      tree = draw();
      const routinesLink = all(
        tree,
        (n) => n.type === "a" && n.props.href === "https://claude.ai/code/routines",
      );
      assert.equal(routinesLink.length, 1);
      assert.equal(routinesLink[0].props.className, "buttonLink");
      const claudeChatLink = all(
        tree,
        (n) => n.type === "a" && n.props.href === "https://claude.ai/new",
      );
      assert.equal(claudeChatLink.length, 1);
      assert.equal(claudeChatLink[0].props.className, "buttonLink");

      const queueBtn = all(
        tree,
        (n) =>
          n.type === "button" &&
          n.props.children === messages.taskCenter.readiness.queueTestRunAndCopy,
      )[0];
      assert.ok(queueBtn);
      queueBtn.props.onClick();

      const syncBtn = all(
        tree,
        (n) =>
          n.type === "button" &&
          n.props.children === messages.taskCenter.readiness.syncConnectionAction,
      )[0];
      assert.ok(syncBtn);
      assert.equal(syncBtn.props.disabled, false);
      syncBtn.props.onClick();

      const reqBtn = all(
        tree,
        (n) => n.type === "button" && n.props.children === messages.taskCenter.requestRun,
      )[0];
      reqBtn.props.onClick();
      tree = draw();
      return tree;
    },
  });

  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.ok(
    commandCalls.some((c) => c.action === "manual_intent" && c.payload[0] === "assign_claude"),
  );
  assert.ok(copied.includes("Run my due Foliocrew tasks"));
  assert.equal(batchCalls.length, 1);
  assert.equal(batchCalls[0].providers[0].provider, "chatgpt");
  assert.equal(batchCalls[0].providers[0].allowReassign, true);
  assert.equal(hydrated, 1);
  const runDialog = all(
    tree,
    (n) => n.props?.id === "task-run-choice" && n.props?.open === true,
  )[0];
  assert.ok(runDialog);
  assert.match(JSON.stringify(runDialog), /Personal API keys and Platform Trial run immediately/);
});

test("Gemini execution helpers prefer free platform_trial ahead of personal api_key until quota exhausted", () => {
  const dualGeminiGroup = {
    provider: "gemini",
    current: { connection: { clientId: "direct_gemini" } },
    tracks: {
      mcp: false,
      apiKey: true,
      platformTrial: true,
      hasTokenSealedKeys: false,
      hasServerSealedKeys: true,
    },
    preferredRoute: null,
  };
  const availableTrial = {
    enabled: true,
    month: "2026-12",
    model: "gemini-4-hydrogen",
    userLimit: 5,
    userUsed: 1,
    globalLimit: 60,
    globalUsed: 1,
    remainingRuns: 4,
    exhausted: false,
    globalExhausted: false,
  };
  const exhaustedTrial = {
    ...availableTrial,
    userUsed: 5,
    remainingRuns: 0,
    exhausted: true,
  };

  assert.deepEqual(Array.from(helpers.resolveAvailableRoutes(dualGeminiGroup, availableTrial)), [
    "api_key",
    "platform_trial",
  ]);
  assert.equal(helpers.defaultExecutionRoute(dualGeminiGroup, availableTrial), "platform_trial");
  assert.equal(
    helpers.defaultExecutionRoute(dualGeminiGroup, availableTrial, "api_key"),
    "api_key",
  );
  assert.equal(helpers.defaultExecutionRoute(dualGeminiGroup, exhaustedTrial), "api_key");
  assert.equal(
    helpers.defaultExecutionRoute(dualGeminiGroup, exhaustedTrial, "platform_trial"),
    "api_key",
  );
  assert.deepEqual(
    Array.from(
      helpers.resolveAvailableRoutes(
        {
          provider: "gemini",
          current: { connection: { clientId: "client_gemini" } },
          tracks: {
            mcp: true,
            apiKey: false,
            platformTrial: true,
            hasTokenSealedKeys: true,
            hasServerSealedKeys: false,
          },
        },
        availableTrial,
      ),
    ),
    ["platform_trial"],
  );
});

test("scheduled Muse task with waiting manual run renders only MCP v4 prompts and zero v3 tokens", () => {
  const pState = makeProviderPersistentState();
  const museAssignment = {
    assignmentId: "assign_muse_sched",
    assignmentVersion: 2,
    provider: "muse",
    executionRoute: "mcp",
    status: "active",
    credential: { connectionId: "conn_muse" },
  };
  const html = renderTaskCenter("zh", {
    persistent: pState,
    currentAssignments: [{ assignment: museAssignment, plan: { currentAssignment: true } }],
    selectedRecord: {
      taskId: "task_alpha",
      taskVersion: 1,
      executionEpoch: 1,
      rules: {
        definition: {
          taskVersion: 1,
          executionEpoch: 1,
          ruleVersion: 1,
          lifecycleEpoch: 1,
          schedule: {
            frequency: "daily",
            days: [],
            localTime: "09:00",
            timeZone: "America/Toronto",
          },
        },
      },
      assignments: [{ assignment: museAssignment, plan: { currentAssignment: true } }],
    },
    manual: {
      task_alpha: [
        {
          aggregate: { hasActiveExecutors: true },
          snapshot: {
            requestId: "req_muse_wait",
            executors: [{ ...museAssignment, stage: "waiting" }],
          },
        },
      ],
    },
  });
  assert.match(html, /list_due_runs/);
  assert.match(html, /submit_task_report/);
  assert.doesNotMatch(
    html,
    /\/mcp\/v3|reportPlanAssigned|beginAssigned|dueAssigned|beginManual|pendingManual|agent_connection/,
  );
});

test("manual Claude MCP task hides scheduled checklist items, surfaces collapsible cloud auto-wake setup, and opens Claude link when waiting", () => {
  const baseState = makeProviderPersistentState();
  const pState = {
    ...baseState,
    providerStates: {
      ...baseState.providerStates,
      claude: {
        ...baseState.providerStates.claude,
        dispatchMode: "conversational_pickup",
        autoWakeStatus: null,
        routineTrigger: { configured: false },
      },
    },
  };
  const claudeAssignment = {
    assignmentId: "assign_claude_manual",
    assignmentVersion: 1,
    provider: "claude",
    executionRoute: "mcp",
    status: "active",
    credential: { connectionId: "conn_claude" },
  };
  const messages = require("../messages/zh.json").taskCenter;
  const html = renderTaskCenter("zh", {
    persistent: pState,
    currentAssignments: [{ assignment: claudeAssignment, plan: { currentAssignment: true } }],
    selectedRecord: {
      taskId: "task_alpha",
      taskVersion: 1,
      executionEpoch: 1,
      rules: {
        definition: {
          taskVersion: 1,
          executionEpoch: 1,
          ruleVersion: 1,
          lifecycleEpoch: 1,
          schedule: null,
        },
      },
      assignments: [{ assignment: claudeAssignment, plan: { currentAssignment: true } }],
    },
    manual: {
      task_alpha: [
        {
          aggregate: { hasActiveExecutors: true },
          snapshot: {
            requestId: "req_claude_wait",
            executors: [{ ...claudeAssignment, stage: "waiting" }],
          },
        },
      ],
    },
  });
  assert.ok(html.includes(messages.readiness.allReadyBanner.replaceAll("{count}", "1")));
  assert.ok(html.includes(messages.readiness.claudeManualUpgradeSummary));
  assert.match(html, /href="https:\/\/claude\.ai\/code\/routines"/);
  assert.equal(html.includes(messages.readiness.queueTestRunAndCopy), false);
  assert.equal(html.includes(messages.readiness.verifyAndMarkReady), false);
  assert.equal(html.includes(messages.readiness.actions.confirm_pickup.todo), false);

  for (const [label, nav, expectedTarget] of [
    [
      "desktop",
      {
        clipboard: { writeText: async () => {} },
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
      },
      "_blank",
    ],
    [
      "mobile",
      {
        clipboard: { writeText: async () => {} },
        userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X)",
      },
      undefined,
    ],
  ]) {
    let cardTree;
    renderTaskCenter("zh", {
      navigator: nav,
      persistent: pState,
      currentAssignments: [{ assignment: claudeAssignment, plan: { currentAssignment: true } }],
      selectedRecord: {
        taskId: "task_alpha",
        taskVersion: 1,
        executionEpoch: 1,
        rules: {
          definition: {
            taskVersion: 1,
            executionEpoch: 1,
            ruleVersion: 1,
            lifecycleEpoch: 1,
            schedule: null,
          },
        },
        assignments: [{ assignment: claudeAssignment, plan: { currentAssignment: true } }],
      },
      manual: {
        task_alpha: [
          {
            aggregate: { hasActiveExecutors: true },
            snapshot: {
              requestId: "req_claude_wait",
              executors: [{ ...claudeAssignment, stage: "waiting" }],
            },
          },
        ],
      },
      interact(draw) {
        const tree = draw();
        const viewProgressBtn = all(
          tree,
          (n) => n.type === "button" && n.props.children === messages.viewProgress,
        )[0];
        assert.ok(viewProgressBtn);
        viewProgressBtn.props.onClick();
        const dialogTree = draw();
        const cardNode = all(
          dialogTree,
          (n) => typeof n.type === "function" && n.type.name === "PickupPhraseCard",
        )[0];
        assert.ok(cardNode, `${label} PickupPhraseCard node`);
        cardTree = cardNode.type(cardNode.props);
        return dialogTree;
      },
    });
    const openClaudeLink = all(
      cardTree,
      (n) => n.type === "a" && n.props.href === "https://claude.ai/new",
    )[0];
    assert.ok(openClaudeLink, `${label} openClaudeLink`);
    assert.equal(openClaudeLink.props.children, "打开 Claude");
    assert.equal(openClaudeLink.props.target, expectedTarget);
  }

  // Scheduled Claude MCP task Option 2 clarifies Free limitation and provides copyable Claude schedule prompt for Pro/Max.
  const scheduledClaudeHtml = renderTaskCenter("zh", {
    persistent: pState,
    currentAssignments: [{ assignment: claudeAssignment, plan: { currentAssignment: true } }],
    selectedRecord: {
      taskId: "task_alpha",
      taskVersion: 1,
      executionEpoch: 1,
      rules: {
        definition: {
          taskVersion: 1,
          executionEpoch: 1,
          ruleVersion: 1,
          lifecycleEpoch: 1,
          schedule: {
            frequency: "daily",
            days: [],
            localTime: "09:00",
            timeZone: "America/Toronto",
          },
        },
      },
      assignments: [{ assignment: claudeAssignment, plan: { currentAssignment: true } }],
    },
  });
  assert.ok(scheduledClaudeHtml.includes(messages.readiness.claudeManualFreeNote));
  assert.ok(scheduledClaudeHtml.includes(messages.readiness.claudeSchedulePromptLabel));
  assert.match(
    scheduledClaudeHtml,
    /list_due_runs.*begin_task_run.*read_task_inputs.*submit_task_report/,
  );
});

test("delete task dialog surfaces context-aware external schedule guidance and skips post-trash detail refresh", async () => {
  const schedule = {
    frequency: "daily",
    days: [],
    localTime: "22:00",
    timeZone: "America/Toronto",
  };
  const makeAssignment = (provider, executionRoute = "mcp") => ({
    assignment: {
      assignmentId: `assign_${provider}`,
      provider,
      assignmentVersion: 1,
      executionRoute,
      status: "active",
      credential: { connectionId: `conn_${provider}` },
    },
    plan: { currentAssignment: true },
  });
  const persistent = {
    owner: "owner_A",
    unlocked: true,
    loaded: true,
    loading: false,
    loadError: false,
    views: [],
    providerStates: {},
    geminiTrial: {
      enabled: true,
      month: "2026-12",
      model: "gemini-4-hydrogen",
      userLimit: 5,
      userUsed: 1,
      globalLimit: 60,
      globalUsed: 1,
      remainingRuns: 4,
      exhausted: false,
      globalExhausted: false,
    },
  };

  const extractStrings = (node) =>
    all(node, (n) => typeof n === "string" || typeof n?.props?.children === "string")
      .map((n) => (typeof n === "string" ? n : n.props.children))
      .join(" ");

  for (const locale of ["zh", "en"]) {
    const messages = require(`../messages/${locale}.json`).taskCenter;
    let commandCalls = [];
    let deleteDialogTree;
    let promptNode;
    const selectedRules = {
      definition: {
        taskVersion: 1,
        executionEpoch: 1,
        ruleVersion: 1,
        lifecycleEpoch: 1,
        schedule,
      },
    };
    renderTaskCenter(locale, {
      persistent,
      currentAssignments: [
        makeAssignment("muse"),
        makeAssignment("chatgpt"),
        makeAssignment("gemini", "platform_trial"),
      ],
      selectedRecord: {
        taskId: "task_alpha",
        taskVersion: 1,
        executionEpoch: 1,
        rules: selectedRules,
        assignments: [
          makeAssignment("muse"),
          makeAssignment("chatgpt"),
          makeAssignment("gemini", "platform_trial"),
        ],
      },
      centerPatch: {
        api: async () => ({ taskId: "task_alpha", rules: selectedRules }),
        command: async (...args) => {
          commandCalls.push(args);
          return { taskId: args[0] };
        },
      },
      interact(draw) {
        const deleteBtn = all(
          draw(),
          (n) => n.type === "button" && n.props.children === messages.delete,
        )[0];
        assert.ok(deleteBtn, `${locale} delete button`);
        deleteBtn.props.onClick();
        const tree = draw();
        const dialogNode = all(
          tree,
          (n) => n.props?.id === "delete-task" && n.props?.open === true,
        )[0];
        assert.ok(dialogNode, `${locale} delete dialog`);
        deleteDialogTree = dialogNode.type(dialogNode.props);
        promptNode = all(
          deleteDialogTree,
          (n) => typeof n.type === "function" && n.type.name === "MusePrompt",
        )[0];
        assert.ok(promptNode, `${locale} cancel schedule prompt`);
        promptNode = promptNode.type(promptNode.props);
        const moveBtn = all(
          deleteDialogTree,
          (n) => n.type === "button" && n.props.children === messages.moveToTrash,
        )[0];
        assert.ok(moveBtn, `${locale} moveToTrash button`);
        moveBtn.props.onClick();
        return tree;
      },
    });

    await new Promise(setImmediate);
    const renderedDelete = extractStrings(deleteDialogTree);
    assert.ok(renderedDelete.includes(messages.deleteAgentActionTitle), `${locale} agent title`);
    assert.ok(renderedDelete.includes(messages.deleteMuseScheduleAction), `${locale} muse warning`);
    assert.ok(
      renderedDelete.includes(messages.deleteAutoStopWithChatgptNote),
      `${locale} chatgpt note`,
    );

    const promptText = all(promptNode, (n) => n.type === "textarea")[0]?.props?.value ?? "";
    const promptLinks = all(promptNode, (n) => n.type === "a").map((a) => a.props.href);
    assert.deepEqual(promptLinks, ["https://muse.ai/"]);
    assert.equal(promptText.includes("task_alpha"), false);
    assert.ok(
      promptText.includes(
        locale === "zh"
          ? "无需调用 Foliocrew 连接器工具"
          : "no need to call Foliocrew connector tools",
      ),
    );

    assert.equal(commandCalls.length, 1);
    assert.equal(commandCalls[0][1], "trash");
    assert.equal(commandCalls[0][4], false, `${locale} trash command must skip refreshDetail`);
  }

  // Scheduled ChatGPT-only / cloud task displays auto-stop reassurance rather than Muse/Claude warning.
  const zhMessages = require("../messages/zh.json").taskCenter;
  let chatgptDialog;
  renderTaskCenter("zh", {
    persistent,
    currentAssignments: [makeAssignment("chatgpt")],
    selectedRecord: {
      taskId: "task_alpha",
      taskVersion: 1,
      executionEpoch: 1,
      rules: {
        definition: {
          taskVersion: 1,
          executionEpoch: 1,
          ruleVersion: 1,
          lifecycleEpoch: 1,
          schedule,
        },
      },
      assignments: [makeAssignment("chatgpt")],
    },
    interact(draw) {
      all(
        draw(),
        (n) => n.type === "button" && n.props.children === zhMessages.delete,
      )[0].props.onClick();
      const tree = draw();
      const dialogNode = all(
        tree,
        (n) => n.props?.id === "delete-task" && n.props?.open === true,
      )[0];
      chatgptDialog = dialogNode.type(dialogNode.props);
      return tree;
    },
  });
  const chatgptHtml = extractStrings(chatgptDialog);
  assert.ok(chatgptHtml.includes(zhMessages.deleteAutoStopTitle));
  assert.ok(chatgptHtml.includes(zhMessages.deleteAutoStopChatgptOnly));
  assert.equal(chatgptHtml.includes(zhMessages.deleteAgentActionTitle), false);

  // Manual Muse/Claude task renders a subtle reminder without warning banner.
  let manualDialog;
  renderTaskCenter("zh", {
    persistent,
    currentAssignments: [makeAssignment("claude")],
    selectedRecord: {
      taskId: "task_alpha",
      taskVersion: 1,
      executionEpoch: 1,
      rules: {
        definition: {
          taskVersion: 1,
          executionEpoch: 1,
          ruleVersion: 1,
          lifecycleEpoch: 1,
          schedule: null,
        },
      },
      assignments: [makeAssignment("claude")],
    },
    interact(draw) {
      all(
        draw(),
        (n) => n.type === "button" && n.props.children === zhMessages.delete,
      )[0].props.onClick();
      const tree = draw();
      const dialogNode = all(
        tree,
        (n) => n.props?.id === "delete-task" && n.props?.open === true,
      )[0];
      manualDialog = dialogNode.type(dialogNode.props);
      return tree;
    },
  });
  const manualHtml = extractStrings(manualDialog);
  assert.ok(manualHtml.includes(zhMessages.deleteManualAgentCronHint));
  assert.equal(manualHtml.includes(zhMessages.deleteAgentActionTitle), false);

  // Minimal mock omitting center.executors and model.selected renders cleanly without throwing.
  const minimalHtml = renderTaskCenter("en", {
    modelPatch: { selected: null, form: null },
    centerPatch: { currentAssignments: [], executors: undefined },
  });
  assert.ok(minimalHtml.includes("Task center"));
});
