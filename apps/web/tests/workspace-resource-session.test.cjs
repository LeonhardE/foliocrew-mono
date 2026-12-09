const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { transformSync } = require("next/dist/build/swc");

function compile(file, imports, globals = {}) {
  const { code } = transformSync(readFileSync(path.join(__dirname, file), "utf8"), {
    filename: file,
    jsc: {
      parser: { syntax: "typescript", tsx: file.endsWith(".tsx") },
      target: "es2022",
      transform: { react: { runtime: "automatic" } },
    },
    module: { type: "commonjs" },
  });
  const module = { exports: {} };
  vm.runInNewContext(code, {
    module,
    exports: module.exports,
    require: (name) => {
      if (name === "./WorkspacePanels")
        return require("./workspace-panel-helpers.cjs").panelStandins(imports);
      assert.ok(name in imports, name);
      return imports[name];
    },
    ...globals,
  });
  return module.exports;
}
function find(tree, predicate, trail = [], parent = null) {
  if (!tree || typeof tree !== "object") return null;
  if (Array.isArray(tree)) {
    for (let index = 0; index < tree.length; index++) {
      const result = find(tree[index], predicate, [...trail, index], parent);
      if (result) return result;
    }
    return null;
  }
  if (predicate(tree)) return { tree, parent, trail };
  return find(tree.props?.children, predicate, [...trail, "children"], tree);
}

test("workspace navigation keeps one owner session without server transitions after deployment", () => {
  const cells = [];
  let index = 0;
  const ResourcePanel = () => null;
  const HistoryPanel = () => null;
  const InboxPanel = () => null;
  const TasksPanel = () => null;
  const AccessBanner = () => null;
  const sharedWorkspace = { lock() {}, owner: "session_A", authenticated: true };
  const workspaceStarts = [];
  let pathname = "/";
  let privateWorkspaceAvailable = true;
  const historyCalls = [];
  const agentReads = [];
  const window = {
    history: {
      pushState: (_state, _title, href) => {
        historyCalls.push(href);
        pathname = href;
      },
    },
  };
  const Sidebar = () => null;
  const noData = () => ({ data: null, loading: false, hasSettled: true, error: "" });
  const jsx = (type, props, key) => ({ type, props, key });
  const module = compile(
    "../components/WorkspaceShell.tsx",
    {
      "next/navigation": {
        usePathname: () => pathname,
        useRouter: () => {
          throw new Error("Server navigation would reload the stale client and lose its keys");
        },
      },
      "./AuthProvider": {
        useAuth: () => ({
          ownerConfigStatus: "ready",
          ownerCapabilities: { invitationRequired: !privateWorkspaceAvailable },
          privateWorkspaceAvailable,
          status: privateWorkspaceAvailable ? "authenticated" : "anonymous",
          sessionKey: privateWorkspaceAvailable ? sharedWorkspace.owner : null,
        }),
      },
      "./useWorkspaceJourney": { useWorkspaceJourney: () => () => {} },
      "@/lib/workspace-routes": compile("../lib/workspace-routes.ts", {}),
      react: {
        useState(initial) {
          const slot = index++;
          if (!(slot in cells)) cells[slot] = { value: initial };
          return [
            cells[slot].value,
            (next) => {
              cells[slot].value = typeof next === "function" ? next(cells[slot].value) : next;
            },
          ];
        },
        useRef(value) {
          const slot = index++;
          cells[slot] ??= { current: value };
          return cells[slot];
        },
        useEffect() {},
        useCallback(value) {
          return value;
        },
      },
      "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "fragment" },
      "next-intl": { useLocale: () => "en", useTranslations: () => (key) => key },
      "./PersistentAgentsPanel": { PersistentAgentsPanel: () => null },
      "./IndependentAgentPanel": { IndependentAgentPanel: () => null },
      "./useIndependentAgent": { useIndependentAgent: () => ({ configuration: null }) },
      "./PersistentInboxPanel": { PersistentInboxPanel: () => null },
      "./usePersistentWorkspace": {
        usePersistentWorkspace: (_workspace, _origin, active) => {
          agentReads.push(active);
          return { enabled: false, views: [] };
        },
      },
      "./useAgentLinkConfiguration": { useAgentLinkConfiguration: () => ({ data: null }) },
      "@/components/PreferencesProvider": {
        usePreferences: () => ({ preferences: { defaultChartRange: "1m" }, resolvedTheme: "dark" }),
      },
      "@/components/SettingsPanel": { __esModule: true, default: () => null },
      "@/components/ResourcesPanel": { __esModule: true, default: ResourcePanel },
      "@/components/HoldingsHistoryPanel": { __esModule: true, default: HistoryPanel },
      "@/components/AgentsPanel": { __esModule: true, default: () => null },
      "@/components/TasksPanel": { __esModule: true, default: TasksPanel },
      "@/components/InboxPanel": { __esModule: true, default: InboxPanel },
      "@/components/useHoldingsWorkspace": {
        useHoldingsWorkspace: (start) => {
          workspaceStarts.push(start);
          return sharedWorkspace;
        },
      },
      "@/lib/holdings-publication": require("./resource-library-helpers.cjs").compile(
        "../lib/holdings-publication.ts",
      ),
      "@/lib/ui-messages": { localizeMessage: (message) => message ?? "" },
      "@/lib/inbox-link": {
        clearInboxResultLink() {},
        isAgentConsentHandoff: () => false,
        readInboxResultLink: () => null,
      },
      "@/components/CandlestickChart": { CandlestickChart: () => null },
      "@/components/InstrumentMetrics": { InstrumentMetrics: () => null },
      "@/components/FxRatesPanel": { __esModule: true, default: () => null },
      "@/components/WorkspaceSidebar": { WorkspaceSidebar: Sidebar },
      "@/components/WorkspaceAccessBanner": { WorkspaceAccessBanner: AccessBanner },
      "@/components/InvitationRequestDialog": { InvitationRequestDialog: () => null },
      "@/components/useCachedMarketResource": { useCachedMarketResource: noData },
      "@/components/useMarketResource": { useMarketResource: noData },
      "@/components/PersonalWatchlist": {
        PersonalWatchlist: () => null,
        WatchlistAction: () => null,
      },
      "@/components/useWatchlist": { useWatchlist: () => ({ items: [], authenticated: false }) },
      "@/components/useWatchlistQuotes": { useWatchlistQuotes: () => ({ quotes: {} }) },
      "@/components/WatchlistNotification": { WatchlistNotification: () => null },
      "@/lib/market-data": compile("../lib/market-data.ts", {}),
    },
    { window },
  );
  const render = () => {
    index = 0;
    return module.default();
  };
  let tree = render();
  let sidebar = find(tree, (node) => node.type === Sidebar).tree;
  assert.equal(sidebar.props.activeView, "markets");
  assert.equal(
    find(tree, (node) => node.type === ResourcePanel),
    null,
  );
  assert.equal(
    find(tree, (node) => node.type === TasksPanel),
    null,
  );
  assert.deepEqual(workspaceStarts, [false]);
  sidebar.props.onNavigate("resources");
  assert.equal(pathname, "/resources");
  tree = render();
  assert.equal(workspaceStarts.at(-1), true);
  const first = find(tree, (node) => node.type === ResourcePanel);
  assert.equal(first.tree.props.workspace, sharedWorkspace);
  const active = first;
  assert.equal(active.parent.props.hidden, false);
  assert.deepEqual(active.trail, first.trail);
  assert.equal(active.tree.type, first.tree.type);
  assert.equal(active.tree.key, first.tree.key);
  sidebar = find(tree, (node) => node.type === Sidebar).tree;
  sidebar.props.onNavigate("inbox");
  tree = render();
  assert.equal(
    find(tree, (node) => node.type === InboxPanel),
    null,
  );
  const inboxTaskHost = find(tree, (node) => node.type === TasksPanel);
  assert.equal(inboxTaskHost.tree.props.workspace, sharedWorkspace);
  assert.equal(inboxTaskHost.tree.props.active, true);
  assert.equal(inboxTaskHost.parent.props.hidden, false);
  assert.deepEqual(find(tree, (node) => node.type === ResourcePanel).trail, first.trail);
  sidebar = find(tree, (node) => node.type === Sidebar).tree;
  sidebar.props.onNavigate("tasks");
  tree = render();
  const tasks = find(tree, (node) => node.type === TasksPanel);
  assert.equal(tasks.tree.props.workspace, sharedWorkspace);
  assert.equal(tasks.tree.props.active, true);
  assert.equal(tasks.parent.props.hidden, false);
  assert.equal(agentReads.at(-1), false, "task list does not discover Agents");
  tasks.tree.props.onAgentConnectionsNeeded(true);
  render();
  assert.equal(agentReads.at(-1), true, "details and creation request executors");
  const oldDemand = tasks.tree.props.onAgentConnectionsNeeded;
  sharedWorkspace.vaultGeneration = 2;
  render();
  assert.equal(agentReads.at(-1), false, "new vault generation cannot inherit demand");
  oldDemand(true);
  render();
  assert.equal(agentReads.at(-1), false, "old task callback cannot request another generation");
  sidebar = find(tree, (node) => node.type === Sidebar).tree;
  sidebar.props.onNavigate("markets");
  tree = render();
  assert.equal(workspaceStarts.at(-1), true, "Market retains an established private session");
  const returned = find(tree, (node) => node.type === ResourcePanel);
  assert.equal(returned.parent.props.hidden, true);
  assert.deepEqual(returned.trail, first.trail);
  assert.equal(returned.tree.type, first.tree.type);
  const selection = {
    ref: {
      kind: "watchlist",
      sourceService: "user",
      resourceId: "watchlist_A",
      incarnation: "incarnation_A",
    },
    sourceEpoch: 2,
  };
  returned.tree.props.onCreateTask(selection);
  tree = render();
  const seeded = find(tree, (node) => node.type === TasksPanel).tree;
  assert.equal(seeded.props.active, true);
  assert.equal(seeded.props.request.owner, "session_A");
  assert.deepEqual(seeded.props.request.binding, selection);
  assert.deepEqual(historyCalls, ["/resources", "/inbox", "/tasks", "/market", "/tasks"]);
  sharedWorkspace.owner = "session_B";
  tree = render();
  assert.equal(find(tree, (node) => node.type === TasksPanel).tree.props.request, null);
  for (const [url, view] of [
    ["/", "markets"],
    ["/market", "markets"],
    ["/resources", "resources"],
    ["/resources/history", "resources"],
    ["/tasks", "tasks"],
    ["/agents", "agents"],
    ["/inbox", "tasks"],
    ["/settings", "settings"],
  ]) {
    pathname = url;
    tree = render();
    assert.equal(find(tree, (node) => node.type === Sidebar).tree.props.activeView, view);
    const persistent = find(tree, (node) => node.type === ResourcePanel);
    assert.equal(persistent.tree.props.workspace, sharedWorkspace);
    assert.deepEqual(persistent.trail, first.trail);
  }
  pathname = "/resources";
  tree = render();
  find(tree, (node) => node.type === ResourcePanel).tree.props.onOpenHistory();
  assert.equal(pathname, "/resources/history");
  tree = render();
  assert.equal(find(tree, (node) => node.type === Sidebar).tree.props.activeView, "resources");
  const historyNode = find(tree, (node) => node.type === HistoryPanel);
  assert.equal(historyNode.parent.props.hidden, false);
  assert.equal(historyNode.tree.props.workspace, sharedWorkspace);
  assert.equal(historyNode.tree.props.active, true);
  assert.deepEqual(find(tree, (node) => node.type === ResourcePanel).trail, first.trail);
  historyNode.tree.props.onBack();
  assert.equal(pathname, "/resources");
  tree = render();
  assert.equal(find(tree, (node) => node.type === HistoryPanel).parent.props.hidden, true);
  assert.equal(find(tree, (node) => node.type === ResourcePanel).parent.props.hidden, false);
  pathname = "/resources";
  sharedWorkspace.authenticated = false;
  tree = render();
  assert.equal(find(tree, (node) => node.type === Sidebar).tree.props.activeView, "resources");
  sharedWorkspace.authenticated = true;
  tree = render();
  assert.equal(
    find(tree, (node) => node.type === Sidebar).tree.props.activeView,
    "resources",
    "Completing login retains the selected path",
  );
  // Stable component type/key/position keeps its private Worker alive within the app session.
  // Lock/logout isolation is exercised against the hook in holdings-workspace.test.cjs.
  privateWorkspaceAvailable = false;
  sharedWorkspace.authenticated = false;
  for (const url of [
    "/resources",
    "/resources/history",
    "/tasks",
    "/agents",
    "/inbox",
    "/settings",
  ]) {
    pathname = url;
    tree = render();
    sidebar = find(tree, (node) => node.type === Sidebar).tree;
    assert.equal(sidebar.props.activeView, "markets");
    assert.equal(sidebar.props.privateNavigationDisabled, true);
    assert.equal(
      find(tree, (node) => node.type === ResourcePanel),
      null,
    );
    assert.equal(
      find(tree, (node) => node.type === TasksPanel),
      null,
    );
    const accessBanner = find(tree, (node) => node.type === AccessBanner);
    assert.ok(accessBanner && accessBanner.tree.props.blockedView === true);
    assert.equal(agentReads.at(-1), false);
    const before = historyCalls.length;
    sidebar.props.onNavigate("agents");
    assert.equal(historyCalls.length, before);
  }
  privateWorkspaceAvailable = true;
  sharedWorkspace.authenticated = true;
  pathname = "/resources";
  assert.equal(find(render(), (node) => node.type === ResourcePanel).parent.props.hidden, false);
});
