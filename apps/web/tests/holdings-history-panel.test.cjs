const test = require("node:test");
const assert = require("node:assert/strict");
const { compile } = require("./resource-library-helpers.cjs");
const { hooks, jsx, all } = require("./resource-ui-harness.cjs");
const english = require("../messages/en.json");
const zhHans = require("../messages/zh.json");
const zhHant = require("../messages/zh-Hant.json");

function messageLookup(root, key) {
  let current = root;
  for (const part of key.split(".")) {
    if (!current || typeof current !== "object" || !(part in current)) return null;
    current = current[part];
  }
  return typeof current === "string" ? current : null;
}

function makeTranslator(root) {
  const fn = (key, values = {}) => {
    const raw = messageLookup(root, key) ?? key;
    return raw
      .replace(/\{(\w+), plural, one \{([^}]*)\} other \{([^}]*)\}\}/g, (_, k, one, other) =>
        (Number(values[k]) === 1 ? one : other).replace(/#/g, String(values[k] ?? "")),
      )
      .replace(/\{(\w+)\}/g, (_, k) => String(values[k] ?? ""));
  };
  fn.has = (key) => messageLookup(root, key) !== null;
  return fn;
}

function textOf(node) {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  return textOf(node.props?.children);
}

function buildSnapshot({
  snapshotId,
  revision,
  previousSnapshot = null,
  editKind = "edit",
  quantity = "10",
  unitCost = "12.345",
  cashBalance = "1000",
}) {
  return {
    state: "ready",
    coverage: { state: "complete", issues: [] },
    sourceAsOf: null,
    fetchedAt: "2026-12-01T12:00:00Z",
    freshness: "unknown",
    data: {
      kind: "holdings",
      profile: "folioview.holdings-facts.v2",
      snapshotId,
      previousSnapshot,
      editKind,
      reportDate: null,
      importSnapshot: null,
      excludedAssets: [],
      accounts: [
        {
          accountId: "acc_1",
          displayName: "Main TFSA",
          accountType: "tfsa",
          balances: [{ currency: "CAD", cashBalance }],
          positions: [
            {
              assetId: "asset_1",
              instrument: { symbol: "SHOP", market: "XTSE", currency: "CAD" },
              name: "Shopify Inc.",
              quantity,
              unitCost: { currency: "CAD", amount: unitCost },
              bookCost: null,
              provenance: {
                quantity: { origin: "manual", updatedAt: "2026-12-01T12:00:00Z" },
                unitCost: { origin: "manual", updatedAt: "2026-12-01T12:00:00Z" },
              },
            },
          ],
        },
      ],
    },
  };
}

const cssProxy = new Proxy({}, { get: (_target, prop) => String(prop) });

function mountHistoryPanel({ workspace, historyState, onBack = () => {}, displayNames = {} } = {}) {
  const ui = hooks();
  const facts = compile("../lib/holdings-facts.ts");
  const historyLib = compile("../lib/holdings-history.ts", {
    "./task-types": compile("../lib/task-types.ts"),
    "./holdings-facts": facts,
  });
  let currentHistory = historyState;
  const mod = compile("../components/HoldingsHistoryPanel.tsx", {
    react: ui.react,
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "next-intl": {
      useLocale: () => "en",
      useTranslations: (ns) => makeTranslator(ns ? english[ns] : english),
    },
    "./WorkspaceFeedback": {
      LoadingIndicator: ({ busy, label }) =>
        busy ? jsx("div", { "data-loading": true, children: label }) : null,
      InlineError: ({ message, retryLabel, onRetry }) =>
        jsx("div", {
          role: "alert",
          children: [
            message,
            jsx("button", { type: "button", onClick: onRetry, children: retryLabel }),
          ],
        }),
    },
    "./useHoldingsWorkspace": {},
    "./useDisplayNames": {
      useDisplayNames: () => ({
        name: (ref) => displayNames[ref.resourceId] ?? null,
      }),
    },
    "./useHoldingsHistory": {
      useHoldingsHistory: () => currentHistory,
    },
    "@/lib/holdings-facts": facts,
    "@/lib/holdings-history": historyLib,
    "./HoldingsHistoryPanel.module.css": cssProxy,
  });
  return {
    draw: () => ui.render(() => mod.default({ workspace, active: true, onBack })),
    setHistory: (next) => {
      currentHistory = next;
    },
    close: ui.close,
  };
}

test("translation files keep resources.history keys synchronized across en, zh, and zh-Hant", () => {
  const collectKeys = (obj, prefix = "") =>
    Object.keys(obj)
      .sort()
      .flatMap((key) => {
        const next = prefix ? `${prefix}.${key}` : key;
        return typeof obj[key] === "object" && obj[key] !== null
          ? collectKeys(obj[key], next)
          : [next];
      });
  const enKeys = collectKeys(english.resources.history);
  assert.deepEqual(collectKeys(zhHans.resources.history), enKeys);
  assert.deepEqual(collectKeys(zhHant.resources.history), enKeys);
});

test("HoldingsHistoryPanel handles locked, empty, and loaded states, filters, snapshots, and pagination", () => {
  const source1 = {
    sourceEpoch: 1,
    resourceRef: {
      kind: "holdings",
      sourceService: "portfolio",
      resourceId: "src_1",
      incarnation: "inc_1",
    },
  };
  const source2 = {
    sourceEpoch: 1,
    resourceRef: {
      kind: "holdings",
      sourceService: "portfolio",
      resourceId: "src_2",
      incarnation: "inc_2",
    },
  };
  let unlockedCalls = 0;
  let backCalls = 0;
  let selectedSource = "";
  let reloaded = 0;
  let loadedMore = 0;

  const baseWorkspace = {
    configured: true,
    authenticated: true,
    authStatus: "authenticated",
    phase: "locked",
    needsDeviceApproval: false,
    busy: "",
    vault: { vaultId: "vault_A" },
    sources: [source1, source2],
    selectedSourceId: "src_1",
    unlock: () => {
      unlockedCalls++;
    },
    signIn: () => {},
    selectHoldingsSource: (id) => {
      selectedSource = id;
    },
  };

  const emptyHistory = {
    source: source1,
    currentRevision: 0,
    entries: [],
    loading: false,
    loadingMore: false,
    decrypting: false,
    hasMore: false,
    error: "",
    loadMore: () => {
      loadedMore++;
      return Promise.resolve();
    },
    reload: () => {
      reloaded++;
      return Promise.resolve();
    },
  };

  const h = mountHistoryPanel({
    workspace: baseWorkspace,
    historyState: emptyHistory,
    displayNames: { src_1: "Primary Account" },
    onBack: () => {
      backCalls++;
    },
  });

  // 1. Locked state renders Unlock + Back button.
  let tree = h.draw();
  const unlockBtn = all(
    tree,
    (n) => n.type === "button" && textOf(n) === english.resources.unlock,
  )[0];
  assert.ok(unlockBtn);
  unlockBtn.props.onClick();
  assert.equal(unlockedCalls, 1);

  // 2. Unlocked timeline with mixed entries (ready, undecryptable + mismatch, import).
  baseWorkspace.phase = "unlocked";
  const snap1 = buildSnapshot({
    snapshotId: "snap_1",
    revision: 1,
    editKind: "import",
    quantity: "5",
    unitCost: "10.00",
    cashBalance: "500.00",
  });
  const snap2 = buildSnapshot({
    snapshotId: "snap_2",
    revision: 2,
    previousSnapshot: { snapshotId: "snap_1", sourceRevision: 1 },
    editKind: "edit",
    quantity: "10",
    unitCost: "12.345",
    cashBalance: "1000.5",
  });
  h.setHistory({
    ...emptyHistory,
    currentRevision: 2,
    hasMore: true,
    entries: [
      {
        meta: {
          snapshotId: "snap_2",
          revision: 2,
          sourceEpoch: 1,
          stableOperationId: "op_2",
          envelopeFingerprint: "a".repeat(64),
          snapshotPath: "/api/v2/holdings/sources/src_1/snapshots/snap_2",
          storedAt: "2026-12-02T14:00:00Z",
        },
        status: "ready",
        errorCode: null,
        snapshot: snap2,
        facts: snap2,
        actionKind: "mixed_edit",
        changes: [
          {
            entryKind: "position",
            account: "Main TFSA",
            symbol: "SHOP",
            kind: "changed",
            before: { quantity: "5", unitCost: "10.00", currency: "CAD" },
            after: { quantity: "10", unitCost: "12.345", currency: "CAD" },
            manualConflict: false,
          },
          {
            entryKind: "cash",
            account: "Main TFSA",
            symbol: "CAD",
            kind: "changed",
            before: { cashBalance: "500", currency: "CAD" },
            after: { cashBalance: "1000.5", currency: "CAD" },
            manualConflict: false,
          },
        ],
        baselineMissing: false,
        chainStatus: "verified",
      },
      {
        meta: {
          snapshotId: "snap_1",
          revision: 1,
          sourceEpoch: 1,
          stableOperationId: "op_1",
          envelopeFingerprint: "b".repeat(64),
          snapshotPath: "/api/v2/holdings/sources/src_1/snapshots/snap_1",
          storedAt: "2026-12-01T14:00:00Z",
        },
        status: "undecryptable",
        errorCode: "missing_key",
        snapshot: null,
        facts: null,
        actionKind: null,
        changes: null,
        baselineMissing: false,
        chainStatus: "initial",
      },
    ],
  });
  tree = h.draw();
  const fullText = textOf(tree);
  assert.match(fullText, /v2/);
  assert.match(fullText, /Current/);
  // Default-expanded entry formats unit costs to 2 decimals and cash to 2 decimals.
  assert.match(fullText, /12\.34 CAD/);
  assert.match(fullText, /1,000\.50 CAD/);
  assert.match(fullText, /This revision could not be decrypted on this device\./);

  // Switch source via <select>.
  const select = all(tree, (n) => n.type === "select")[0];
  select.props.onChange({ target: { value: "src_2" } });
  assert.equal(selectedSource, "src_2");

  // Refresh & Load more buttons.
  all(tree, (n) => n.type === "button" && textOf(n) === "Refresh")[0].props.onClick();
  assert.equal(reloaded, 1);
  all(
    tree,
    (n) => n.type === "button" && textOf(n) === "Load earlier revisions",
  )[0].props.onClick();
  assert.equal(loadedMore, 1);

  // Snapshot toggle renders SnapshotPreview.
  all(tree, (n) => n.type === "button" && textOf(n) === "View snapshot")[0].props.onClick();
  tree = h.draw();
  const previewNode = all(
    tree,
    (n) => typeof n.type === "function" && n.type.name === "SnapshotPreview",
  )[0];
  assert.ok(previewNode);
  const previewText = textOf(previewNode.type(previewNode.props));
  assert.match(previewText, /Shopify Inc\./);
  assert.match(previewText, /12\.34/);

  // Back button calls onBack.
  all(
    tree,
    (n) => n.type === "button" && textOf(n).includes("Back to Holdings"),
  )[0].props.onClick();
  assert.equal(backCalls, 1);

  // Filter "CSV imports" hides manual revision and shows filtered empty message.
  all(tree, (n) => n.type === "button" && textOf(n) === "CSV imports")[0].props.onClick();
  tree = h.draw();
  assert.match(textOf(tree), /No loaded revisions match the selected filter\./);

  h.close();
});

test("ResourcesPanel renders Edit history entry button beside position and cash controls", () => {
  const ui = hooks();
  const facts = compile("../lib/holdings-facts.ts");
  const mod = compile("../components/ResourcesPanel.tsx", {
    react: ui.react,
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "next-intl": {
      useLocale: () => "en",
      useTranslations: (ns) => makeTranslator(ns ? english[ns] : english),
    },
    "next/dynamic": { __esModule: true, default: () => () => null },
    "@/components/useHoldingsWorkspace": {},
    "@/lib/holdings-facts": facts,
    "@/lib/holdings-history": compile("../lib/holdings-history.ts", {
      "./task-types": compile("../lib/task-types.ts"),
      "./holdings-facts": facts,
    }),
    "@/lib/holdings-publication": { workspaceHoldingsPublication: () => null },
    "./HoldingsEditor": { __esModule: true, default: () => null, CashEditor: () => null },
    "./HoldingsValuation": { __esModule: true, default: () => null },
    "./ResourceLibrary": {
      __esModule: true,
      default: ({ children }) => children({ catalogue: { data: null, loading: false } }),
    },
    "./PasskeyHelp": { PasskeyHelp: () => null },
    "./HoldingsSourceBar": { HoldingsSourceBar: () => null },
    "./useDisplayNames": { useDisplayNames: () => ({ scope: "names" }) },
    "./WorkspaceFeedback": { LoadingIndicator: () => null, InlineError: () => null },
    "./ResourcesPanel.module.css": cssProxy,
  });

  let opened = 0;
  const workspace = {
    authenticated: true,
    configured: true,
    authStatus: "authenticated",
    phase: "unlocked",
    needsDeviceApproval: false,
    canWriteState: true,
    busy: "",
    error: "",
    notice: "",
    newSource: false,
    preview: null,
    importPreview: null,
    hasPending: false,
    sourceCreationId: null,
    sourceMutation: null,
    staleSourceMutation: null,
    sourceReview: null,
    uploadCancellation: null,
    uploadCancellationReview: null,
    sources: [
      {
        sourceEpoch: 1,
        resourceRef: {
          kind: "holdings",
          sourceService: "portfolio",
          resourceId: "src_1",
          incarnation: "inc_1",
        },
      },
    ],
    selectedSourceId: "src_1",
    sourceMetadata: { snapshotId: "snap_1", revision: 1, state: "disconnected" },
    content: buildSnapshot({ snapshotId: "snap_1", revision: 1 }),
    editScope: "scope_1",
    vault: { vaultId: "vault_A", version: 1, archive: {} },
    vaultGeneration: 1,
    owner: "owner_A",
  };

  const renderPanel = () =>
    ui.render(() => {
      const panel = mod.default({ workspace, onOpenHistory: () => opened++ });
      const view = panel.type(panel.props);
      const lib = all(view, (n) => typeof n.props?.children === "function")[0];
      const layout = lib.props.children({ catalogue: { data: null, loading: false } });
      const ws = all(layout, (n) => n.type?.name === "Workspace")[0];
      return ws.type(ws.props);
    });

  let tree = renderPanel();
  const historyBtn = all(tree, (n) => n.type === "button" && textOf(n) === "Edit history")[0];
  assert.ok(historyBtn);
  assert.equal(
    historyBtn.props.disabled,
    false,
    "read-only disconnected source still allows history",
  );
  historyBtn.props.onClick();
  assert.equal(opened, 1);

  workspace.newSource = true;
  tree = renderPanel();
  assert.equal(all(tree, (n) => n.type === "button" && textOf(n) === "Edit history").length, 0);

  ui.close();
});

test("HoldingsHistoryPanel offers Restore this version only on older ready entries and handles no-changes/preview guards", () => {
  const source1 = {
    sourceEpoch: 1,
    resourceRef: {
      kind: "holdings",
      sourceService: "portfolio",
      resourceId: "src_1",
      incarnation: "inc_1",
    },
  };
  const snap1 = buildSnapshot({
    snapshotId: "snap_1",
    revision: 1,
    editKind: "import",
    quantity: "5",
    unitCost: "10.00",
    cashBalance: "500.00",
  });
  const snap2 = buildSnapshot({
    snapshotId: "snap_2",
    revision: 2,
    previousSnapshot: { snapshotId: "snap_1", sourceRevision: 1 },
    editKind: "edit",
    quantity: "10",
    unitCost: "12.00",
    cashBalance: "1000.00",
  });

  const restoreCalls = [];
  let restoreResult = true;
  let backCalls = 0;

  const workspace = {
    configured: true,
    authenticated: true,
    authStatus: "authenticated",
    phase: "unlocked",
    needsDeviceApproval: false,
    canWriteState: true,
    busy: "",
    error: "",
    hasPending: false,
    preview: null,
    sourceMutation: null,
    sourceCreationId: null,
    sourceMetadata: { snapshotId: "snap_2", revision: 2, state: "active" },
    content: snap2,
    editScope: "scope_1",
    vault: { vaultId: "vault_A" },
    sources: [source1],
    selectedSourceId: "src_1",
    unlock: () => {},
    signIn: () => {},
    selectHoldingsSource: () => {},
    stageRestoreEdit: (target, expectedSnapshotId, expectedScope) => {
      restoreCalls.push({ target, expectedSnapshotId, expectedScope });
      return restoreResult;
    },
  };

  const entries = [
    {
      meta: {
        snapshotId: "snap_2",
        revision: 2,
        sourceEpoch: 1,
        stableOperationId: "op_2",
        envelopeFingerprint: "a".repeat(64),
        snapshotPath: "/api/v2/holdings/sources/src_1/snapshots/snap_2",
        storedAt: "2026-12-02T14:00:00Z",
      },
      status: "ready",
      errorCode: null,
      snapshot: snap2,
      facts: snap2,
      actionKind: "mixed_edit",
      changes: [],
      baselineMissing: false,
      chainStatus: "verified",
    },
    {
      meta: {
        snapshotId: "snap_1",
        revision: 1,
        sourceEpoch: 1,
        stableOperationId: "op_1",
        envelopeFingerprint: "b".repeat(64),
        snapshotPath: "/api/v2/holdings/sources/src_1/snapshots/snap_1",
        storedAt: "2026-12-01T14:00:00Z",
      },
      status: "ready",
      errorCode: null,
      snapshot: snap1,
      facts: snap1,
      actionKind: "initial_import",
      changes: [],
      baselineMissing: false,
      chainStatus: "initial",
    },
  ];

  const h = mountHistoryPanel({
    workspace,
    historyState: {
      source: source1,
      currentRevision: 2,
      entries,
      loading: false,
      loadingMore: false,
      decrypting: false,
      hasMore: false,
      error: "",
      loadMore: () => Promise.resolve(),
      reload: () => Promise.resolve(),
    },
    onBack: () => backCalls++,
  });

  // Only rev 1 renders "Restore this version" (current rev 2 does not).
  let tree = h.draw();
  let restoreButtons = all(
    tree,
    (n) => n.type === "button" && textOf(n) === english.resources.history.restoreButton,
  );
  assert.equal(restoreButtons.length, 1);
  assert.equal(restoreButtons[0].props.disabled, false);

  // Clicking Restore stages restore preview and navigates back when stageRestoreEdit returns true.
  restoreButtons[0].props.onClick();
  assert.equal(restoreCalls.length, 1);
  assert.equal(restoreCalls[0].target.data.snapshotId, "snap_1");
  assert.equal(restoreCalls[0].expectedSnapshotId, "snap_2");
  assert.equal(restoreCalls[0].expectedScope, "scope_1");
  assert.equal(backCalls, 1);

  // When target equals current content and stageRestoreEdit returns false, show no-changes notice without navigating back.
  restoreResult = false;
  entries[1].snapshot = snap2;
  restoreButtons[0].props.onClick();
  tree = h.draw();
  assert.equal(backCalls, 1);
  assert.match(textOf(tree), /This version matches your current holdings; nothing to restore\./);

  // Active preview in Holdings disables the restore button and renders a helpful notice.
  workspace.preview = { intent: "edit" };
  tree = h.draw();
  restoreButtons = all(
    tree,
    (n) => n.type === "button" && textOf(n) === english.resources.history.restoreButton,
  );
  assert.equal(restoreButtons[0].props.disabled, true);
  assert.match(
    textOf(tree),
    /Save or discard your current unsaved changes in Holdings before restoring an older version\./,
  );

  h.close();
});

test("HoldingsHistoryPanel displays, edits, saves, and deletes encrypted snapshot notes and ResourcesPanel passes optional note to save", async () => {
  const snap1 = buildSnapshot({ snapshotId: "snap_1", revision: 1 });
  const snap2 = buildSnapshot({ snapshotId: "snap_2", revision: 2 });
  const source1 = {
    sourceEpoch: 1,
    resourceRef: {
      kind: "holdings",
      sourceService: "portfolio",
      resourceId: "src_1",
      incarnation: "inc_1",
    },
  };
  const saveNoteCalls = [];
  const entries = [
    {
      meta: {
        snapshotId: "snap_2",
        revision: 2,
        sourceEpoch: 1,
        stableOperationId: "op_2",
        envelopeFingerprint: "a".repeat(64),
        snapshotPath: "/api/v2/holdings/sources/src_1/snapshots/snap_2",
        storedAt: "2026-12-02T14:00:00Z",
      },
      status: "ready",
      errorCode: null,
      snapshot: snap2,
      facts: snap2,
      actionKind: "position_edit",
      changes: [],
      baselineMissing: false,
      chainStatus: "verified",
    },
    {
      meta: {
        snapshotId: "snap_1",
        revision: 1,
        sourceEpoch: 1,
        stableOperationId: "op_1",
        envelopeFingerprint: "b".repeat(64),
        snapshotPath: "/api/v2/holdings/sources/src_1/snapshots/snap_1",
        storedAt: "2026-12-01T14:00:00Z",
      },
      status: "ready",
      errorCode: null,
      snapshot: snap1,
      facts: snap1,
      actionKind: "initial_manual",
      changes: [],
      baselineMissing: false,
      chainStatus: "initial",
    },
  ];
  const workspace = {
    authenticated: true,
    configured: true,
    phase: "unlocked",
    needsDeviceApproval: false,
    canWriteState: true,
    busy: "",
    hasPending: false,
    preview: null,
    sourceMetadata: { snapshotId: "snap_2", revision: 2, state: "active" },
    sourceMutation: null,
    sourceCreationId: null,
    sources: [source1],
    selectedSourceId: "src_1",
    content: snap2,
    editScope: "scope_1",
    vault: { vaultId: "vault_A", archive: {} },
  };
  const historyState = {
    source: source1,
    currentRevision: 2,
    entries,
    notes: {
      snap_2: {
        status: "ready",
        note: "Trimmed tech allocation",
        updatedAt: "2026-12-02T14:01:00Z",
        errorCode: null,
      },
      snap_1: {
        status: "undecryptable",
        note: null,
        updatedAt: null,
        errorCode: "missing_key",
      },
    },
    savingNoteId: null,
    loading: false,
    loadingMore: false,
    decrypting: false,
    hasMore: false,
    error: "",
    loadMore: () => Promise.resolve(),
    reload: () => Promise.resolve(),
    saveNote: async (meta, text) => {
      saveNoteCalls.push({ snapshotId: meta.snapshotId, text });
      return { ok: true };
    },
  };

  const h = mountHistoryPanel({ workspace, historyState });
  let tree = h.draw();
  assert.match(textOf(tree), /Trimmed tech allocation/);
  assert.match(textOf(tree), /This note could not be decrypted on this device\./);

  const editBtn = all(
    tree,
    (n) => n.type === "button" && textOf(n) === english.resources.history.editNote,
  )[0];
  editBtn.props.onClick();
  tree = h.draw();
  const textarea = all(tree, (n) => n.type === "textarea")[0];
  assert.equal(textarea.props.value, "Trimmed tech allocation");
  textarea.props.onChange({ target: { value: "  Updated note text  " } });
  tree = h.draw();

  const saveBtn = all(
    tree,
    (n) => n.type === "button" && textOf(n) === english.resources.history.saveNote,
  )[0];
  saveBtn.props.onClick();
  await new Promise((r) => setTimeout(r, 10));
  tree = h.draw();
  assert.deepEqual(saveNoteCalls[0], { snapshotId: "snap_2", text: "Updated note text" });

  // Open editor again and delete note.
  all(
    tree,
    (n) => n.type === "button" && textOf(n) === english.resources.history.editNote,
  )[0].props.onClick();
  tree = h.draw();
  all(
    tree,
    (n) => n.type === "button" && textOf(n) === english.resources.history.deleteNote,
  )[0].props.onClick();
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(saveNoteCalls[1], { snapshotId: "snap_2", text: null });
  h.close();

  // Verify ResourcesPanel optional note input passes entered note to workspace.save(..., editNote).
  const ui = hooks();
  const facts = compile("../lib/holdings-facts.ts");
  const panelMod = compile("../components/ResourcesPanel.tsx", {
    react: ui.react,
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "next-intl": {
      useLocale: () => "en",
      useTranslations: (ns) => makeTranslator(ns ? english[ns] : english),
    },
    "next/dynamic": { __esModule: true, default: () => () => null },
    "@/components/useHoldingsWorkspace": {},
    "@/lib/holdings-facts": facts,
    "@/lib/holdings-history": compile("../lib/holdings-history.ts", {
      "./task-types": compile("../lib/task-types.ts"),
      "./holdings-facts": facts,
    }),
    "@/lib/holdings-publication": { workspaceHoldingsPublication: () => null },
    "./HoldingsEditor": { __esModule: true, default: () => null, CashEditor: () => null },
    "./HoldingsValuation": { __esModule: true, default: () => null },
    "./ResourceLibrary": {
      __esModule: true,
      default: ({ children }) => children({ catalogue: { data: null, loading: false } }),
    },
    "./PasskeyHelp": { PasskeyHelp: () => null },
    "./HoldingsSourceBar": { HoldingsSourceBar: () => null },
    "./useDisplayNames": { useDisplayNames: () => ({ scope: "names", rename: async () => true }) },
    "./WorkspaceFeedback": { LoadingIndicator: () => null, InlineError: () => null },
    "./ResourcesPanel.module.css": cssProxy,
  });

  const savedCalls = [];
  const wsWithPreview = {
    ...workspace,
    error: "",
    notice: "",
    newSource: false,
    importPreview: null,
    staleSourceMutation: null,
    sourceReview: null,
    uploadCancellation: null,
    uploadCancellationReview: null,
    preview: {
      intent: "edit",
      brokerId: "manual",
      resourceContent: snap2,
      base: null,
      changes: [],
      warnings: [],
      stats: { accounts: 1, positions: 1, totals: {}, excluded: 0, duplicates: 0 },
    },
    save: async (onReady, note) => {
      savedCalls.push({ hasOnReady: Boolean(onReady), note });
    },
  };

  const renderPreview = () =>
    ui.render(() => {
      const panel = panelMod.default({ workspace: wsWithPreview });
      const view = panel.type(panel.props);
      const lib = all(view, (n) => typeof n.props?.children === "function")[0];
      const layout = lib.props.children({ catalogue: { data: null, loading: false } });
      const ws = all(layout, (n) => n.type?.name === "Workspace")[0];
      return ws.type(ws.props);
    });

  let previewTree = renderPreview();
  const noteInput = all(
    previewTree,
    (n) => n.type === "input" && n.props?.placeholder === english.resources.history.notePlaceholder,
  )[0];
  assert.ok(noteInput);
  noteInput.props.onChange({ target: { value: "Added NVDA position" } });
  previewTree = renderPreview();
  const confirmBtn = all(
    previewTree,
    (n) => n.type === "button" && textOf(n) === english.resources.confirmSave,
  )[0];
  await confirmBtn.props.onClick();
  assert.deepEqual(savedCalls, [{ hasOnReady: false, note: "Added NVDA position" }]);
  ui.close();
});
