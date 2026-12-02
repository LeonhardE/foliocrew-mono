const assert = require("node:assert/strict");
const test = require("node:test");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { createTranslator } = require("next-intl");
const { compile, catalogue, channels, stocks } = require("./resource-library-helpers.cjs");
const loaded = (data) => ({ data, loading: false, error: "", stale: false });
function model(patch = {}) {
  return {
    owner: "owner_A:1",
    authenticated: true,
    configured: true,
    catalogue: loaded(catalogue()),
    watchlist: loaded(stocks()),
    follows: loaded(channels()),
    busy: false,
    writeError: "",
    reload() {},
    saveFollows() {},
    ...patch,
  };
}
function render(value, { locale = "en", filter = "holdings" } = {}) {
  const messages = require(`../messages/${locale}.json`);
  const { ResourceLibraryView } = compile("../components/ResourceLibrary.tsx", {
    react: {
      ...React,
      useState: (initial) => React.useState(initial === "holdings" ? filter : initial),
    },
    "react/jsx-runtime": require("react/jsx-runtime"),
    "next-intl": {
      useTranslations: (namespace) => createTranslator({ locale, messages, namespace }),
    },
    "./useResourceLibrary": {},
    "./AuthProvider": {
      useAuth: () => ({ status: "authenticated", sessionKey: value.owner, profile: {} }),
    },
    "./ResourceLibrary.module.css": {
      __esModule: true,
      default: new Proxy({}, { get: (_object, name) => name }),
    },
  });
  return renderToStaticMarkup(
    React.createElement(
      ResourceLibraryView,
      { model: value, onOpenWatchlist() {} },
      React.createElement("p", null, "EXISTING_ENCRYPTED_HOLDINGS"),
    ),
  );
}

test("three-kind library reuses Market watchlist and manual follows without broker/agent claims", () => {
  const html = render(model());
  assert.ok(!html.includes("All resources"));
  assert.ok(html.includes("YouTube follows"));
  assert.ok(html.includes("Holdings"));
  assert.ok(html.includes("EXISTING_ENCRYPTED_HOLDINGS"));
  const stocksHtml = render(model(), { filter: "watchlist" }),
    followsHtml = render(model(), { filter: "channel_follows" });
  assert.ok(stocksHtml.includes("SYNTH"));
  assert.ok(stocksHtml.includes("Manage in Market"));
  assert.ok(followsHtml.includes("No YouTube account connection"));
  assert.ok(followsHtml.includes("not protected by the holdings passkey"));
  assert.ok(followsHtml.includes("not independently verified"));
  assert.ok(followsHtml.includes("Edit"));
  assert.ok(followsHtml.includes("Remove"));
  assert.ok(!html.includes("Use in task"));
  assert.ok(!html.includes("Market value"));
  assert.ok(!html.includes("Weight"));
});

test("source failure stays unavailable while empty lists have explicit distinct guidance", () => {
  const failed = render(model({ watchlist: { ...loaded(null), error: "unavailable" } }), {
    filter: "watchlist",
  });
  assert.ok(failed.includes("Its contents are not confirmed empty"));
  assert.ok(!failed.includes("Your watchlist is empty"));
  const empty = render(
    model({
      watchlist: loaded({ items: [], limit: 50 }),
      follows: loaded({ revision: 0, items: [], limit: 50 }),
    }),
    { filter: "watchlist" },
  );
  const emptyFollows = render(model({ follows: loaded({ revision: 0, items: [], limit: 50 }) }), {
    filter: "channel_follows",
  });
  assert.ok(empty.includes("without connecting a broker"));
  assert.ok(emptyFollows.includes("No creators yet"));
  assert.ok(emptyFollows.includes("Add creator"));
});

test("watchlist and YouTube follows remain editable without a task creation shortcut", () => {
  for (const filter of ["watchlist", "channel_follows"]) {
    const html = render(model(), { filter });
    assert.doesNotMatch(html, /Use in task/);
    assert.match(html, filter === "watchlist" ? /Manage in Market/ : /Add creator/);
  }
});

test("account unavailable UI omits private list rows and escapes manual text in both languages", () => {
  const follows = channels('<img src=x onerror="bad">');
  follows.items[0].note = "<script>private</script>";
  const html = render(model({ follows: loaded(follows) }), { filter: "channel_follows" });
  assert.ok(html.includes("&lt;img"));
  assert.ok(!html.includes("<img"));
  assert.ok(!html.includes("<script>"));
  const guest = render(model({ authenticated: false, owner: null }), { filter: "channel_follows" });
  assert.ok(!guest.includes("Synthetic Creator"));
  assert.ok(!guest.includes("SYNTH"));
  assert.ok(guest.includes("Sign in with Google"));
  const zh = render(model(), { locale: "zh", filter: "channel_follows" });
  assert.ok(zh.includes("自选股"));
  assert.ok(zh.includes("手动维护创作者名单"));
  assert.ok(zh.includes("不受持仓通行密钥加密保护"));
});

test("cached resource rows remain visible during refresh failure and stale follow edits stay disabled", () => {
  for (const locale of ["en", "zh", "zh-Hant"]) {
    const stale = (data) => ({ data, loading: false, stale: true, error: "unavailable" });
    const value = model({
      catalogue: stale(catalogue()),
      watchlist: stale(stocks()),
      follows: stale(channels()),
    });
    const follows = render(value, { locale, filter: "channel_follows" });
    const watchlist = render(value, { locale, filter: "watchlist" });
    assert.match(follows, /Synthetic Creator/);
    assert.match(watchlist, /SYNTH/);
    assert.match(follows, /role="status"/);
    assert.match(follows, /disabled=""/);
    assert.doesNotMatch(follows, /No creators yet/);
  }
});

test("an unrequested or first-loading channel list is unknown rather than an invented empty list", () => {
  for (const loading of [false, true]) {
    const html = render(model({ follows: { data: null, loading, error: "", stale: false } }), {
      filter: "channel_follows",
    });
    assert.doesNotMatch(html, /No creators yet|Synthetic Creator/);
    assert.doesNotMatch(html, /<form|Add creator/);
  }
  const holdings = render(
    model({ follows: { data: null, loading: false, error: "", stale: false } }),
  );
  assert.doesNotMatch(holdings, /No creators yet|Could not load|aria-busy="true"/);
});

test("visited library tabs remain mounted with hidden attribute instead of unmounting", () => {
  const { hooks, jsx, all } = require("./resource-ui-harness.cjs");
  const h = hooks();
  const locale = "en";
  const messages = require(`../messages/${locale}.json`);
  const { ResourceLibraryView } = compile("../components/ResourceLibrary.tsx", {
    react: h.react,
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "fragment" },
    "next-intl": {
      useTranslations: (namespace) => createTranslator({ locale, messages, namespace }),
    },
    "./useResourceLibrary": {},
    "./AuthProvider": {
      useAuth: () => ({ status: "authenticated", sessionKey: "owner_A:1", profile: {} }),
    },
    "./ResourceLibrary.module.css": {
      __esModule: true,
      default: new Proxy({}, { get: (_object, name) => name }),
    },
  });
  const renderInteractive = () =>
    h.render(() =>
      ResourceLibraryView({
        model: model(),
        onOpenWatchlist() {},
        children: jsx("p", { children: "EXISTING_ENCRYPTED_HOLDINGS" }),
      }),
    );
  let tree = renderInteractive();
  const findButtons = (node) => all(node, (n) => n.type === "button");
  const findSections = (node) => all(node, (n) => n.type === "section");
  assert.equal(findSections(tree).length, 1);
  findButtons(tree)
    .find((b) => String(b.props.children).includes("YouTube follows"))
    .props.onClick();
  tree = renderInteractive();
  let sections = findSections(tree);
  assert.equal(sections.length, 2);
  assert.equal(sections[0].props.hidden, true);
  assert.equal(sections[1].props.hidden, false);
  findButtons(tree)
    .find((b) => String(b.props.children).includes("Holdings"))
    .props.onClick();
  tree = renderInteractive();
  sections = findSections(tree);
  assert.equal(sections.length, 2);
  assert.equal(sections[0].props.hidden, false);
  assert.equal(sections[1].props.hidden, true);
  h.close();
});
