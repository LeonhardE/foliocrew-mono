const assert = require("node:assert/strict"),
  test = require("node:test"),
  React = require("react");
const { renderToStaticMarkup } = require("react-dom/server"),
  { createTranslator } = require("next-intl");
const { compile } = require("./resource-library-helpers.cjs");
const { all, hooks, jsx: testJsx } = require("./resource-ui-harness.cjs");
const jsx = require("react/jsx-runtime");
const connectionContracts = compile("../lib/agent-connections.ts");
function render(locale, unlocked, plan, credential = null, duration = null, state = {}) {
  const ui = state.interact ? hooks() : null;
  const imports = {
    react: ui?.react ?? React,
    "@/lib/provider-groups": compile("../lib/provider-groups.ts"),
    "@/lib/agent-connections": connectionContracts,
    "./ProviderMark": {
      ProviderMark: ({ provider }) =>
        React.createElement("span", { "data-provider": provider }, provider),
    },
    "./ReportDialog": { ReportDialog: () => null },
    "./useWorkSubscription": { useWorkSubscription: () => ({ state: "ready", refresh() {} }) },
    "./WorkspaceFeedback": { LoadingIndicator: () => null, InlineError: () => null },
    "react/jsx-runtime": ui ? { jsx: testJsx, jsxs: testJsx } : jsx,
    "next-intl": {
      useLocale: () => locale,
      useTranslations: (namespace) =>
        createTranslator({
          locale,
          messages: require("../messages/" + locale + ".json"),
          namespace,
        }),
    },
    "./AuthProvider": {
      useAuth: () =>
        state.auth ?? {
          requestNativeAccount: async () => {
            throw Error("render cannot authorize");
          },
        },
    },
    "@/lib/native-owner-bridge": state.native ?? {},
    "@/lib/agent-authorization": { agentAuthorizationHandoff: () => state.pairing ?? null },
    "@/lib/persistent-experience-controller": {
      DEFAULT_CONNECTION_SECONDS: 7776000,
      TEMPORARY_CONNECTION_SECONDS: 900,
    },
    "./AgentsPanel.module.css": new Proxy({}, { get: (_t, k) => String(k) }),
  };
  const components = compile("../components/PersistentAgentsPanel.tsx", imports, {
    Intl,
    navigator: state.navigator,
    window: state.window,
    setTimeout: state.setTimeout ?? (() => 0),
    clearTimeout: () => {},
    Date:
      state.now === undefined
        ? Date
        : class extends Date {
            static now() {
              return state.now * 1000;
            }
          },
  });
  if (duration)
    return renderToStaticMarkup(
      React.createElement(components.AgentConnectionDuration, { ...duration, onChange() {} }),
    );
  const Panel = components.PersistentAgentsPanel;
  const workspace = {
    authenticated: true,
    owner: "owner_A",
    vaultGeneration: 1,
    phase: unlocked ? "unlocked" : "locked",
    canWriteState: unlocked,
    busy: false,
    unlock() {
      throw Error("render cannot unlock");
    },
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
    providerStates: {},
    views: [
      {
        connection: {
          connectionId: "connection_A",
          clientId: "muse_A",
          provider: "muse",
          status: "active",
          accountState: "connected",
          linkedAt: 1000,
        },
        identity: {},
        credential,
        policy: { permissions: [{ status: "active" }] },
        pending: false,
        tasks: [
          {
            taskId: "task_A",
            title: "PRIVATE_TASK_CANARY",
            content: {
              deliveryExpectation: {
                cadence: "daily",
                localTime: "09:00",
                timeZone: "America/Toronto",
              },
            },
            plan,
          },
        ],
      },
    ],
    ...state.model,
    ...(state.slots
      ? {
          loaded: state.slots.loaded ?? true,
          loading: state.slots.loading ?? false,
          loadError: state.slots.error ?? false,
          providerStates: state.slots.states ?? {},
        }
      : {}),
  };
  const props = {
    workspace,
    model,
    origin: "https://agent-hub-api-123456789.northamerica-northeast2.run.app",
    brandOrigin: state.brandOrigin,
    active: state.active ?? !ui,
  };
  return ui
    ? state.interact(() => ui.render(() => Panel(props)))
    : renderToStaticMarkup(React.createElement(Panel, props));
}
test("Agent management offers Passkey setup before unlock for a new account", () => {
  let created = false;
  render("en", false, null, null, null, {
    workspace: {
      phase: "needs-vault",
      vaultConfigured: true,
      create() {
        created = true;
      },
    },
    interact(view) {
      const tree = view();
      const button = all(
        tree,
        (node) => node.type === "button" && node.props.children === "Set up Passkey",
      )[0];
      assert.ok(button);
      assert.equal(button.props.disabled, false);
      assert.equal(
        all(tree, (node) => node.type === "button" && node.props.children === "Unlock").length,
        0,
      );
      button.props.onClick();
    },
  });
  assert.equal(created, true);
});

test("account-only confirmation returns to the original authorization with a locked vault", async () => {
  const bridge = { close() {} };
  const approvals = [];
  let returned = false;
  await render("en", false, null, null, null, {
    active: true,
    workspace: { vault: { vaultId: "vault_A" }, canWriteState: false },
    window: {
      location: { hash: "", search: "?native_request=synthetic" },
      history: { replaceState() {} },
      close() {
        returned = true;
      },
    },
    native: {
      nativeHandoff: () => ({ requestId: "synthetic" }),
      async connectNativeOwnerBridge() {
        return bridge;
      },
    },
    auth: {
      async requestNativeAccount(peer, operation, input, owner) {
        assert.equal(peer, bridge);
        assert.equal(owner, "owner_A");
        if (operation === "pending") return { provider: "muse" };
        approvals.push(input.vaultId);
        return { state: "connected", authority: "account_link_only" };
      },
    },
    async interact(view) {
      const button = (label) =>
        all(view(), (node) => node.type === "button" && node.props.children === label)[0];
      view();
      await Promise.resolve();
      view();
      await Promise.resolve();
      const confirm = button("Confirm account");
      assert.equal(confirm.props.disabled, false);
      assert.equal(button("Unlock"), undefined);
      confirm.props.onClick();
      await new Promise(setImmediate);
      assert.deepEqual(approvals, ["vault_A"]);
      button("Back to authorization window").props.onClick();
      assert.equal(returned, true);
    },
  });
});

test("the native account confirmation and management cards distinguish a lost account link from a verified execution grant", async () => {
  const now = 1_800_000_000;
  const connection = {
    connectionId: "connection_A",
    clientId: "foliocrew-muse-prod",
    vaultId: "vault_A",
    provider: "muse",
    status: "active",
    accountState: "relogin_required",
    linkedAt: now - 86400,
  };
  const reference = {
    connectionId: connection.connectionId,
    clientId: connection.clientId,
    credentialGeneration: 1,
    credentialFingerprint: "a".repeat(64),
  };
  const model = {
    views: [
      {
        connection,
        credential: { status: "active", expiresAt: now + 7776000, reference },
        pending: true,
        pendingKind: "credential",
        tasks: [],
      },
    ],
    providerStates: { muse: { slot: { currentCredential: reference } } },
    execute() {
      assert.fail("account relinking cannot change execution authority");
    },
    continueOperation() {
      assert.fail("account relinking cannot resume execution authorization");
    },
    disconnect() {
      assert.fail("account relinking cannot disconnect the account");
    },
  };
  const ops = [];
  const ui = (tree, type, text) =>
    all(tree, (n) => n.type === type && n.props.children === text)[0];
  await render("en", true, null, null, null, {
    now,
    active: true,
    model,
    workspace: { vault: { vaultId: connection.vaultId } },
    window: {
      location: { hash: "", search: "?native_request=synthetic&native_nonce=" + "n".repeat(43) },
      history: { replaceState() {} },
    },
    native: {
      nativeHandoff: compile(
        "../lib/native-owner-bridge.ts",
        { "./agent-connections": connectionContracts },
        { URLSearchParams },
      ).nativeHandoff,
      async connectNativeOwnerBridge(value) {
        assert.equal(value.requestId, "synthetic");
        return { close() {} };
      },
    },
    auth: {
      async requestNativeAccount(_bridge, operation, input) {
        ops.push(operation);
        if (operation === "approve") assert.equal(input.vaultId, connection.vaultId);
        return { provider: "muse", authority: "account_link_only" };
      },
    },
    async interact(view) {
      view();
      await new Promise(setImmediate);
      view();
      await new Promise(setImmediate);
      const tree = view(),
        card = all(tree, (n) => n.type === "article")[0];
      assert.ok(ui(tree, "button", "Confirm account"));
      assert.ok(ui(card, "span", "Account reconnection required"));
      assert.match(
        all(card, (n) => n.type === "p")
          .map((n) => n.props.children)
          .join(" "),
        /Task execution authorized until/,
      );
      assert.equal(ui(card, "span", "Connected"), undefined);
      assert.equal(all(card, (n) => n.type === "button").length, 0);
      assert.deepEqual(ops, ["pending"]);
      ui(tree, "button", "Confirm account").props.onClick();
      await new Promise(setImmediate);
      assert.deepEqual(ops, ["pending", "approve"]);
      assert.ok(ui(view(), "button", "Back to authorization window"));
      ui(view(), "button", "Refresh").props.onClick();
      assert.ok(ui(view(), "button", "Reconnect account"));
      assert.deepEqual(ops, ["pending", "approve"]);
    },
  });
  await render("en", true, null, null, null, {
    now,
    model,
    interact(view) {
      let tree = view();
      const card = all(tree, (n) => n.type === "article")[0];
      assert.ok(ui(card, "span", "Account reconnection required"));
      assert.equal(ui(card, "button", "Authorize again"), undefined);
      assert.equal(ui(card, "button", "Continue authorization"), undefined);
      ui(card, "button", "Reconnect account").props.onClick();
      tree = view();
      const dialog = all(tree, (n) => n.props?.id === "connect-agent")[0];
      assert.equal(dialog.props.open, true);
      assert.equal(ui(dialog, "a", "Open Muse").props.href, "https://muse.ai/");
      assert.equal(all(dialog, (n) => n.type === "textarea").length, 0);
    },
  });
});

test("a newly linked account shows its next step on the current provider card without a history list", () => {
  const now = 1_800_000_000;
  const current = {
    connection: {
      provider: "muse",
      connectionId: "current",
      status: "active",
      accountState: "connected",
      linkedAt: now - 2000,
    },
    credential: { status: "expired", expiresAt: now - 600, reference: { connectionId: "current" } },
    tasks: [],
  };
  for (const [accountState, secondsAgo, badge, action] of [
    ["connecting", 1, "Waiting for account link", null],
    ["connecting", 300, "Account link timed out", "Restart account link"],
    ["connected", 1, "Waiting for final approval", "Continue connection"],
  ]) {
    const replacement = {
      connection: {
        provider: "muse",
        connectionId: "newer",
        status: "active",
        accountState,
        linkedAt: now - secondsAgo,
      },
      identity: null,
      credential: null,
      tasks: [],
    };
    const html = render("en", true, null, null, null, {
      now,
      model: {
        views: [current, replacement],
        providerStates: { muse: { slot: { currentCredential: current.credential.reference } } },
      },
    });
    assert.ok(html.includes(badge));
    if (action) assert.ok(html.includes(action));
    else assert.doesNotMatch(html, /Restart account link|Authorize again/);
    assert.doesNotMatch(html, /Connection history|Previous connection|Authorization needed/);
    assert.equal(html.split("Unlink account").length - 1, 1);
  }
});

test("an unlocked workspace opens the pairing review without approving it", async () => {
  const pairing = { setupIntentId: "synthetic_intent" };
  let inspected = 0;
  await render("en", true, null, null, null, {
    active: true,
    pairing,
    native: { nativeHandoff: () => null },
    window: {
      location: { hash: "#synthetic", search: "" },
      history: { replaceState() {} },
    },
    model: {
      enabled: false,
      async execute(request) {
        return request({
          inspectAuthorization(value) {
            assert.equal(value, pairing);
            inspected++;
            return { connection: { provider: "muse" }, tasks: [] };
          },
          authorize() {
            throw Error("the Owner has not approved");
          },
        });
      },
    },
    async interact(view) {
      view();
      await new Promise(setImmediate);
      const buttons = all(view(), (node) => node.type === "button").map(
        (node) => node.props.children,
      );
      assert.ok(buttons.includes("Authorize and connect"));
      assert.equal(inspected, 1);
    },
  });
});

test("an open invitation expires before confirmation, even if its timer was suspended", async () => {
  for (const suspended of [false, true]) {
    let timer,
      writes = 0;
    const state = {
      now: 1800000000,
      active: true,
      pairing: { setupIntentId: "temporary_invitation" },
      native: { nativeHandoff: () => null },
      window: { location: { hash: "#synthetic", search: "" }, history: { replaceState() {} } },
      setTimeout(callback, delay) {
        if (delay === 30000) timer = callback;
        return 1;
      },
      model: {
        async execute(request) {
          return request({
            inspectAuthorization: () => ({
              setup: { expiresAt: 1800000030 },
              tasks: [],
              connection: { provider: "chatgpt" },
            }),
            authorize() {
              writes++;
            },
          });
        },
      },
      async interact(view) {
        view();
        await new Promise(setImmediate);
        const submit = () =>
          all(
            view(),
            (node) => node.type === "button" && node.props.children === "Authorize and connect",
          )[0];
        const button = submit();
        assert.ok(button);
        assert.equal(typeof timer, "function");
        state.now += 30;
        if (suspended) button.props.onClick();
        else timer();
        assert.equal(submit(), undefined);
        assert.equal(writes, 0);
        assert.ok(
          all(
            view(),
            (node) =>
              node.props?.role === "status" &&
              String(node.props.children).includes("invitation has expired"),
          ).length,
        );
      },
    };
    await render("en", true, null, null, null, state);
  }
});

test("successful approval offers a copyable final step in every workbench language", async () => {
  const cases = [
    [
      "en",
      "Authorize and connect",
      "Authorization saved",
      "Copy message",
      "Copied",
      /finish setting up the same connection/,
    ],
    ["zh", "授权并连接", "授权已保存", "复制消息", "已复制", /请完成刚才的连接/],
    ["zh-Hant", "授權並連線", "授權已儲存", "複製訊息", "已複製", /請完成剛才的連線/],
  ];
  for (const [locale, approve, saved, copy, copied, sameConnection] of cases) {
    const writes = [];
    const button = (tree, label) =>
      all(tree, (node) => node.type === "button" && node.props.children === label)[0];
    await render(locale, true, null, null, null, {
      active: true,
      pairing: { setupIntentId: "synthetic_intent" },
      native: { nativeHandoff: () => null },
      window: {
        location: { hash: "#synthetic", search: "" },
        history: { replaceState() {} },
      },
      navigator: {
        clipboard: {
          async writeText(value) {
            writes.push(value);
          },
        },
      },
      model: {
        async execute(request) {
          return request({
            inspectAuthorization: () => ({ connection: { provider: "muse" }, tasks: [] }),
            authorize: () => ({ connected: true }),
          });
        },
      },
      async interact(view) {
        assert.equal(button(view(), copy), undefined);
        await new Promise(setImmediate);
        button(view(), approve).props.onClick();
        await new Promise(setImmediate);
        const finished = view();
        assert.ok(
          all(finished, (node) => node.type === "h2" && node.props.children === saved).length,
        );
        const [field] = all(finished, (node) => node.type === "textarea");
        assert.equal(field.props.readOnly, true);
        assert.match(field.props.value, sameConnection);
        const [instructions] = all(
          finished,
          (node) => node.props.id === field.props["aria-describedby"],
        );
        assert.match(instructions.props.children, /Muse/);
        await button(finished, copy).props.onClick();
        assert.deepEqual(writes, [field.props.value]);
        assert.ok(button(view(), copied));
      },
    });
  }
});

test("Agent connection messages copy the exact localized text and the branded v4 address", async () => {
  const brand = connectionContracts.BRANDED_AGENT_ORIGIN;
  const endpoint = brand + "/mcp/v4";
  const writes = [];
  const button = (tree, label) =>
    all(tree, (node) => node.type === "button" && node.props.children === label)[0];
  const message = (tree) => all(tree, (node) => node.type === "textarea")[0].props.value;
  const addressFromMessage = (value) =>
    value.split("\n").find((line) => line.startsWith("https://"));
  await render("zh", true, null, null, null, {
    brandOrigin: brand,
    model: { views: [] },
    navigator: {
      clipboard: {
        async writeText(value) {
          writes.push(value);
        },
      },
    },
    async interact(view) {
      button(view(), "连接 Muse").props.onClick();
      const muse = message(view());
      assert.match(muse, /^请帮我使用 OAuth 添加/);
      assert.equal(addressFromMessage(muse), endpoint);
      assert.match(muse, /foliocrew-muse-prod/);
      assert.match(muse, /list_due_runs/);
      await button(view(), "复制消息").props.onClick();
      assert.deepEqual(writes, [muse]);
      assert.ok(button(view(), "已复制"));

      button(view(), "连接 ChatGPT").props.onClick();
      const chatgpt = message(view());
      assert.match(chatgpt, /^请帮我在 ChatGPT 通过 OAuth/);
      assert.equal(addressFromMessage(chatgpt), endpoint);
      assert.doesNotMatch(
        chatgpt,
        /foliocrew-muse-prod|val010|pendingManual|beginManual|Client ID/,
      );
      assert.match(chatgpt, /打开原连接并重新授权/);
      assert.match(chatgpt, /submit_task_report/);
      await button(view(), "复制消息").props.onClick();
      assert.deepEqual(writes, [muse, chatgpt]);
    },
  });
  render("en", true, null, null, null, {
    model: { views: [] },
    interact(view) {
      button(view(), "Connect Muse").props.onClick();
      const guide = message(view());
      assert.match(guide, /^Help me add/);
      assert.equal(
        addressFromMessage(guide),
        "https://agent-hub-api-123456789.northamerica-northeast2.run.app/mcp/v4",
      );
      assert.doesNotMatch(guide, /Client ID|\/mcp\/v3/);
    },
  });
});
test("connection management links private tasks back to the task center and conceals them while locked", () => {
  for (const locale of ["zh", "en"]) {
    const open = render(locale, true, { reported: null, observed: { receivedAt: 1001 } });
    assert.match(open, /PRIVATE_TASK_CANARY/);
    assert.match(open, /href="\/tasks#task\/task_A"/);
    assert.doesNotMatch(open, /09:00|America\/Toronto|Waiting for Agent confirmation|已收到报告/);
    const locked = render(locale, false, null);
    assert.doesNotMatch(locked, /PRIVATE_TASK_CANARY/);
    assert.match(locked, locale === "zh" ? /解锁/ : /Unlock/);
    assert.match(open, /Claude/);
    assert.match(open, /Gemini/);
  }
});

test("connection UI offers ordinary reauthorization and expiry notice without exposing credential internals", () => {
  for (const locale of ["zh", "en"]) {
    const out = render(locale, true, null, {
      status: "expiring",
      expiresAt: Date.now() / 1000 + 86400,
      privateKey: "PRIVATE_KEY_CANARY",
      bindingFingerprint: "BINDING_CANARY",
      generation: 9,
    });
    assert.match(out, locale === "zh" ? /即将到期/ : /Expires soon/);
    assert.match(out, locale === "zh" ? /重新授权/ : /Authorize again/);
    assert.match(out, /Muse/);
    assert.match(out, /ChatGPT/);
    assert.doesNotMatch(
      out,
      /PRIVATE_KEY_CANARY|BINDING_CANARY|fingerprint|certificate|恢复码|恢复文件|recovery code|recovery file|JSON/,
    );
  }
});

test("connection duration keeps ninety days selected by default and freezes pending originals", () => {
  for (const locale of ["zh", "en"]) {
    const normal = render(locale, true, null, null, {
      seconds: 7776000,
      pending: false,
      busy: false,
    });
    assert.match(normal, /<option value="7776000" selected=""/);
    assert.equal((normal.match(/<option\b/g) ?? []).length, 2);
    assert.match(normal, locale === "zh" ? /15 分钟（临时）/ : /15 minutes \(temporary\)/);
    const pending = render(locale, true, null, null, { seconds: 900, pending: true, busy: false });
    assert.match(pending, /<select[^>]*disabled=""/);
    assert.match(pending, /<option value="900" selected=""/);
    assert.match(pending, locale === "zh" ? /时长已固定/ : /duration is fixed/);
    assert.doesNotMatch(
      normal + pending,
      /fingerprint|certificate|恢复码|恢复文件|recovery code|JSON/,
    );
  }
});

test("slow or failed connection reads never render an invented disconnection or enable reconnect", () => {
  for (const locale of ["en", "zh"]) {
    for (const state of [
      { model: { loaded: false, loading: true, views: [] } },
      { slots: { loaded: false, loading: true } },
      {
        model: {
          loaded: false,
          loading: false,
          loadError: true,
          error: "request_failed",
          views: [],
        },
      },
      { slots: { loaded: false, error: true } },
    ]) {
      const out = render(locale, true, null, null, null, state);
      assert.doesNotMatch(
        out,
        /Not connected|未连接|Authorization needed|需要重新授权|PRIVATE_TASK_CANARY/,
      );
      assert.match(
        out,
        state.model?.loadError || state.slots?.error
          ? /Status unavailable|状态暂不可用/
          : /Loading connections|正在加载连接/,
      );
      const cards = out.match(/<article[^>]*>[\s\S]*?<\/article>/g).slice(0, 2);
      const buttons = cards.map((card) => [card.match(/<button[^>]*>/)[0]]);
      assert.equal(buttons.length, 2);
      assert.ok(buttons.every(([tag]) => tag.includes('disabled=""')));
    }
    const empty = render(locale, true, null, null, null, { model: { views: [] } });
    assert.equal((empty.match(/Not connected|未连接/g) ?? []).length, 4);
    assert.ok(
      empty
        .match(/<article[^>]*>[\s\S]*?<\/article>/g)
        .slice(0, 3)
        .every((card) => !card.match(/<button[^>]*>/)[0].includes("disabled")),
    );
    const geminiEmptyCard = empty.match(/<article[^>]*>[\s\S]*?<\/article>/g)[3];
    assert.doesNotMatch(geminiEmptyCard, /Connect Gemini|连接 Gemini|Authorize again|重新授权/);
  }
});

test("revoked connections render the same empty setup cards for Muse and ChatGPT", () => {
  const views = ["muse", "chatgpt"].map((provider) => ({
    connection: { provider, status: "revoked", connectionId: provider + "_old" },
    credential: { status: "expired", expiresAt: 1 },
    tasks: [{ title: "PRIVATE_TASK_CANARY" }],
  }));
  const providerStates = {
    chatgpt: {
      slot: { currentCredential: { connectionId: "chatgpt_old" } },
      legacyBlockers: ["chatgpt_old"],
    },
  };
  for (const locale of ["en", "zh", "zh-Hant"]) {
    const state = { model: { views, providerStates } };
    assert.equal(
      render(locale, true, null, null, null, state),
      render(locale, true, null, null, null, { model: { views: [] } }),
    );
  }
});

test("refreshing keeps the last loaded connection visible and adds a busy indicator", () => {
  for (const locale of ["en", "zh"]) {
    const out = render(
      locale,
      true,
      null,
      {
        status: "active",
        expiresAt: Date.now() / 1000 + 7776000,
      },
      null,
      { model: { loading: true, busy: true } },
    );
    const muse = out.match(/<article[^>]*>[\s\S]*?<\/article>/)[0];
    assert.match(muse, /Connected|已连接/);
    assert.doesNotMatch(muse, /Not connected|未连接/);
    assert.match(muse, /aria-busy="true"/);
    assert.match(muse, /data-checking="true"/);
    assert.match(muse, /<button disabled="">(?:Revoke access|取消授权)/);
  }
});

test("background summary refresh preserves actions on the last verified connection", () => {
  const out = render(
    "en",
    true,
    null,
    { status: "active", expiresAt: Date.now() / 1000 + 7776000 },
    null,
    { model: { loading: true, busy: false } },
  );
  const muse = out.match(/<article[^>]*>[\s\S]*?<\/article>/)[0];
  assert.match(muse, /aria-busy="true"/);
  assert.match(muse, /<button>Revoke access/);
  assert.doesNotMatch(muse, /Authorize again|Continue authorization/);
});

test("Agent readiness reflects the complete verified display and never treats retained errors or stale data as ready", () => {
  const state = (options = {}, unlocked = true) => {
    const html = render("en", unlocked, null, null, null, options);
    return html.slice(0, html.indexOf(">") + 1);
  };
  assert.match(state(), /data-load-scope="agent-connections" data-load-state="ready"/);
  for (const model of [
    { loaded: false, loading: true, displayState: "loading" },
    { loaded: true, loading: true, displayState: "loading" },
    { loaded: true, loading: false, displayState: "loading" },
    { busy: true },
  ])
    assert.match(state({ model }), /data-load-state="loading"/);
  assert.match(
    state({ model: { loaded: true, loadError: true, displayState: "error" } }),
    /data-load-state="error"/,
  );
  assert.match(state({}, false), /data-load-state="locked"/);
  assert.match(state({ workspace: { owner: "owner_B" } }), /data-load-state="locked"/);
  assert.doesNotMatch(state(), /connection_A|owner_A|PRIVATE/);
});

test("expiry changes at the exact credential deadline and account unlinking follows the independent account status", () => {
  const now = 1_800_000_000;
  for (const [locale, expired, valid, unlink] of [
    ["en", "Credential expired on", "Task execution authorized until", "Unlink account"],
    ["zh", "执行凭证已于", "有效至", "解除账号关联"],
    ["zh-Hant", "執行憑證已於", "有效至", "解除帳號連結"],
  ]) {
    for (const provider of ["muse", "chatgpt"]) {
      function row(id, time, linked = true) {
        return {
          connection: {
            connectionId: id,
            status: linked ? "active" : "revoked",
            accountState: linked ? "relogin_required" : "revoked",
            provider,
          },
          credential: { status: "active", expiresAt: time, reference: { connectionId: id } },
          pending: false,
          tasks: [],
        };
      }
      const current = row("current", now);
      const previous = row("previous", now - 86400);
      const removed = row("removed", now - 86400, false);
      const model = {
        views: [current, previous, removed],
        providerStates: {
          [provider]: { slot: { currentCredential: current.credential.reference } },
        },
      };
      const at = (clock, unlocked = true) =>
        render(locale, unlocked, null, null, null, { now: clock, model });
      const earlier = at(now - 1);
      assert.ok(earlier.includes(valid));
      assert.equal(earlier.split(expired).length - 1, 0);
      for (const clock of [now, now + 1]) {
        const out = at(clock);
        assert.equal(out.split(expired).length - 1, 1);
        assert.equal(out.split(unlink).length - 1, 1);
        assert.ok(!out.includes(valid));
      }
      const locked = at(now, false);
      assert.ok(!locked.includes(expired));
      assert.ok(!locked.includes(unlink));
    }
  }
});

test("connector dialogs open the official provider and copy Muse setup details in each locale", async () => {
  const brandOrigin = connectionContracts.BRANDED_AGENT_ORIGIN;
  const endpoint = brandOrigin + "/mcp/v4";
  const clientId = "foliocrew-muse-prod";
  for (const [locale, connect, open, copy, guide, copyClientId, clientIdHelp] of [
    [
      "en",
      "Connect",
      "Open",
      "Copy address",
      /ChatGPT Plugins/,
      "Copy Client ID",
      "Client ID (only if Muse asks)",
    ],
    [
      "zh",
      "连接",
      "打开",
      "复制地址",
      /ChatGPT 的插件页面/,
      "复制 Client ID",
      "Client ID（仅在 Muse 要求时使用）",
    ],
    [
      "zh-Hant",
      "連線",
      "開啟",
      "複製位址",
      /ChatGPT 的外掛程式頁面/,
      "複製 Client ID",
      "Client ID（僅在 Muse 要求時使用）",
    ],
  ]) {
    let launches = 0;
    const writes = [];
    const button = (tree, label) =>
      all(tree, (node) => node.type === "button" && node.props.children === label)[0];
    await render(locale, true, null, null, null, {
      brandOrigin,
      model: {
        views: [],
        expectProviderReturn() {
          launches++;
        },
      },
      navigator: {
        clipboard: {
          async writeText(value) {
            writes.push(value);
          },
        },
      },
      async interact(view) {
        for (const [provider, url] of [
          ["Muse", "https://muse.ai/"],
          ["ChatGPT", "https://chatgpt.com/plugins"],
        ]) {
          button(view(), `${connect} ${provider}`).props.onClick();
          const tree = view();
          const [link] = all(tree, (node) => node.type === "a" && node.props.href === url);
          assert.equal(link.props.children, `${open} ${provider}`);
          assert.equal(link.props.target, "_blank");
          assert.equal(link.props.rel, "noopener noreferrer");
          link.props.onClick();
          if (provider === "ChatGPT") {
            const [instructions] = all(
              tree,
              (node) => node.props.id === "connect-agent-instructions",
            );
            assert.match(instructions.props.children, guide);
            assert.equal(button(tree, copyClientId), undefined);
          }
          await button(tree, copy).props.onClick();
          if (provider === "Muse") {
            assert.equal(
              all(tree, (node) => node.type === "span" && node.props.children === clientIdHelp)
                .length,
              1,
            );
            assert.equal(
              all(tree, (node) => node.type === "code" && node.props.children === clientId).length,
              1,
            );
            const [message] = all(tree, (node) => node.type === "textarea");
            assert.ok(message.props.value.includes(clientId));
            await button(tree, copyClientId).props.onClick();
          }
        }
      },
    });
    assert.equal(launches, 2);
    assert.deepEqual(writes, [endpoint, clientId, endpoint]);
  }
});

test("the public Muse Client ID stays out of unbranded setup and credential pairing", async () => {
  const pairingView = {
    connection: {
      provider: "muse",
      connectionId: "pairing",
      status: "active",
      accountState: "connected",
      linkedAt: 1000,
    },
    credential: { status: "reauthorization_required" },
    tasks: [],
  };
  for (const [brandOrigin, views, action] of [
    [undefined, [], "Connect Muse"],
    [connectionContracts.BRANDED_AGENT_ORIGIN, [pairingView], "Continue connection"],
  ]) {
    await render("en", true, null, null, null, {
      brandOrigin,
      model: { views },
      async interact(view) {
        const button = all(
          view(),
          (node) => node.type === "button" && node.props.children === action,
        )[0];
        button.props.onClick();
        const tree = view();
        assert.equal(
          all(tree, (node) => node.type === "button" && node.props.children === "Copy Client ID")
            .length,
          0,
        );
        const [message] = all(tree, (node) => node.type === "textarea");
        assert.doesNotMatch(message.props.value, /foliocrew-muse-prod/);
      },
    });
  }
});
