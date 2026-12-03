const assert = require("node:assert/strict"),
  test = require("node:test");
const { createTranslator } = require("next-intl");
const { compile } = require("./resource-library-helpers.cjs");
const { hooks, jsx, all } = require("./resource-ui-harness.cjs");
const types = compile("../lib/task-types.ts");
const forms = compile("../lib/task-forms.ts", { "./task-types": types });
const ref = (kind, id) => ({
  kind,
  sourceService: kind === "holdings" ? "portfolio" : "user",
  resourceId: id,
  incarnation: "incarnation_A",
});
const refs = Array.from({ length: 4 }, (_, i) => ref("holdings", "holdings_" + i));
const savedBinding = { ref: refs[1], sourceEpoch: 1 };
function catalogue(mode = "unavailable") {
  return {
    contractVersion: types.TASK_CONTRACT,
    profile: "folioview.owner-resource-discovery.v1",
    readAt: "2026-11-17T00:00:00Z",
    groups: [
      {
        kind: "holdings",
        sourceService: "portfolio",
        status:
          mode === "partial" ? "partial" : mode === "unavailable" ? "unavailable" : "available",
        items: refs.map((r, i) => {
          const unavailable = mode === "unavailable" || (mode === "partial" && i === 1);
          return {
            ref: r,
            revision: unavailable || mode === "pending" ? null : 1,
            sourceEpoch: unavailable ? null : 1,
            state: unavailable ? "unavailable" : mode === "pending" ? "pending" : "active",
            snapshotId: unavailable || mode === "pending" ? null : "snapshot_" + i,
            updatedAt: null,
            encryptedEvidence: "not_checked",
          };
        }),
      },
      {
        kind: "watchlist",
        sourceService: "user",
        status: "available",
        items: [
          {
            ref: ref("watchlist", "watchlist_A"),
            revision: 1,
            sourceEpoch: 1,
            state: "ready",
            snapshotId: null,
            updatedAt: "2026-11-17T00:00:00Z",
            encryptedEvidence: "not_prepared",
          },
        ],
      },
      {
        kind: "channel_follows",
        sourceService: "user",
        status: "available",
        items: [
          {
            ref: null,
            revision: null,
            sourceEpoch: null,
            state: "uninitialized",
            snapshotId: null,
            updatedAt: null,
            encryptedEvidence: "not_prepared",
          },
        ],
      },
    ],
  };
}
const text = (n) =>
  typeof n === "string" || typeof n === "number"
    ? String(n)
    : Array.isArray(n)
      ? n.map(text).join("")
      : n && typeof n === "object"
        ? text(n.props?.children)
        : "";
function picker({
  locale = "en",
  mode = "unavailable",
  credential = "active",
  schedule = null,
  openPicker = true,
  setup,
} = {}) {
  const h = hooks(),
    messages = require("../messages/" + locale + ".json");
  let retries = 0,
    changes = 0;
  const InlineError = () => null,
    LoadingIndicator = () => null;
  const component = compile(
    "../components/TaskCenterPanel.tsx",
    {
      react: h.react,
      "react/jsx-runtime": { jsx, jsxs: jsx },
      "next-intl": {
        useLocale: () => locale,
        useTranslations: (ns) =>
          createTranslator({
            locale,
            messages,
            namespace: ns,
            onError: (e) => {
              throw e;
            },
          }),
      },
      "@/lib/task-forms": forms,
      "@/lib/task-center-schedule": { nextCenterOccurrence: () => null },
      "@/lib/task-types": types,
      "./ReportDialog": { ReportDialog: () => null },
      "./useWorkSubscription": { useWorkSubscription: () => ({ state: "ready" }) },
      "./WorkspaceFeedback": { InlineError, LoadingIndicator },
      "./TaskCenterPanel.module.css": { __esModule: true, default: {} },
    },
    { Intl, Date },
  );
  const meta = { taskId: "task_A", status: "active", taskVersion: 1 };
  const model = {
    owner: "owner_A",
    privateScope: "owner_A:vault_A:1",
    unlocked: true,
    selected: meta,
    items: [meta],
    taskNames: { task_A: "Synthetic task" },
    nameErrors: {},
    form: { ...forms.defaultTask("custom"), name: "Synthetic task", goal: "Synthetic test" },
    canWrite: true,
    bindings: structuredClone([savedBinding]),
    drafts: [],
    pendingOperations: [],
    catalogue: types.taskCatalogue(catalogue(mode)),
    catalogueReady: true,
    catalogueLoading: false,
    catalogueError: "",
    error: "",
    reloadCatalogue() {
      retries++;
    },
    setBindings(v) {
      changes++;
      model.bindings = v;
    },
  };
  const center = {
    scope: "owner_A:vault_A:1",
    enabled: true,
    capabilityState: "ready",
    selectedRecord: { rules: { definition: { schedule } }, assignments: [] },
    currentAssignments: [],
    executors: { status: "ready", providers: [] },
    manual: {},
    pending: null,
  };
  const persistent = {
    loaded: true,
    loading: false,
    tasks: [],
    views: [
      {
        connection: { provider: "chatgpt", status: "active" },
        credential: { status: credential },
        tasks: [],
      },
    ],
  };
  const workspace = {
    authenticated: true,
    owner: "owner_A",
    phase: "unlocked",
    vault: { vaultId: "vault_A" },
    vaultGeneration: 1,
  };
  setup?.({ model, center, persistent, workspace });
  const draw = () =>
    h.render(() =>
      component.TaskCenterView({
        workspace,
        model,
        center,
        persistent,
      }),
    );
  const button = (tree, label) =>
    all(tree, (n) => n.type === "button" && n.props.children === label)[0];
  if (openPicker) {
    button(draw(), messages.taskCenter.settings).props.onClick();
    button(draw(), messages.taskCenter.next).props.onClick();
  }
  const rows = (tree) => {
    const field = all(
      tree,
      (n) =>
        n.type === "fieldset" &&
        all(n, (c) => c.type === "legend" && c.props.children === messages.taskCenter.resources)
          .length,
    )[0];
    return all(field, (n) => n.type === "label");
  };
  return {
    draw,
    model,
    center,
    messages: messages.taskCenter,
    rows,
    InlineError,
    LoadingIndicator,
    button,
    close: h.close,
    retries: () => retries,
    changes: () => changes,
  };
}
for (const locale of ["en", "zh", "zh-Hant"])
  test(
    "unavailable holdings remain visible with retained selection and local retry in " + locale,
    () => {
      const p = picker({ locale });
      try {
        let tree = p.draw(),
          holdings = p.rows(tree).filter((n) => text(n).includes(p.messages.kinds.holdings));
        assert.equal(holdings.length, 4);
        const inputs = holdings.flatMap((n) => all(n, (c) => c.type === "input"));
        assert.ok(inputs.every((n) => n.props.disabled));
        assert.equal(inputs.filter((n) => n.props.checked).length, 1);
        assert.ok(holdings.every((n) => text(n).includes(p.messages.resourceNotSelectable)));
        const notice = all(
          tree,
          (n) =>
            n.type?.name === "InlineError" &&
            n.props.message === p.messages.resourceCataloguePartial,
        );
        assert.equal(notice.length, 1);
        assert.equal(p.retries(), 0);
        const renderedNotice = notice[0].type(notice[0].props);
        assert.equal(renderedNotice.props.role, "alert");
        assert.ok(text(renderedNotice).includes(p.messages.resourceCataloguePartial));
        all(renderedNotice, (n) => n.type === "button")[0].props.onClick();
        assert.equal(p.retries(), 1);
        inputs[1].props.onChange({ target: { checked: false } });
        assert.equal(p.changes(), 0);
        assert.deepEqual(JSON.parse(JSON.stringify(p.model.bindings)), [savedBinding]);
        assert.ok(
          p.model.catalogue
            .filter((o) => o.kind === "holdings")
            .every((o) => o.binding === null && !o.selectable),
        );
        p.model.catalogue = types.taskCatalogue(catalogue("available"));
        tree = p.draw();
        const recovered = p.rows(tree).filter((n) => text(n).includes(p.messages.kinds.holdings));
        assert.equal(recovered.length, 4);
        const recoveredInputs = recovered.flatMap((n) => all(n, (c) => c.type === "input"));
        assert.ok(recoveredInputs.every((n) => !n.props.disabled));
        assert.equal(recoveredInputs.filter((n) => n.props.checked).length, 1);
        assert.equal(all(tree, (n) => n.type?.name === "InlineError").length, 0);
        assert.equal(p.changes(), 0, "successful discovery does not rewrite saved bindings");
        p.button(tree, p.messages.next).props.onClick();
        tree = p.draw();
        assert.ok(
          all(tree, (n) => n.type === "dd" && text(n) === p.messages.kinds.holdings).length,
        );
      } finally {
        p.close();
      }
    },
  );
test("partial discovery keeps healthy choices and does not remove the unavailable saved binding", () => {
  const p = picker({ mode: "partial" });
  try {
    const tree = p.draw(),
      rows = p.rows(tree),
      inputs = rows.flatMap((n) => all(n, (c) => c.type === "input"));
    assert.equal(rows.filter((n) => text(n).includes(p.messages.kinds.holdings)).length, 4);
    assert.equal(inputs.filter((n) => !n.props.disabled).length, 4);
    assert.ok(inputs[1].props.checked && inputs[1].props.disabled);
    inputs[4].props.onChange({ target: { checked: true } });
    assert.equal(p.changes(), 1);
    assert.equal(p.model.bindings.length, 2);
    assert.deepEqual(JSON.parse(JSON.stringify(p.model.bindings[0])), savedBinding);
  } finally {
    p.close();
  }
});
test("loading and transport failure do not masquerade as ready partial discovery or permit new choices", () => {
  const p = picker({ mode: "available" });
  try {
    for (const flags of [
      { catalogueLoading: true, catalogueError: "" },
      { catalogueLoading: false, catalogueError: "source_unavailable" },
    ]) {
      Object.assign(p.model, flags);
      const tree = p.draw(),
        inputs = p.rows(tree).flatMap((n) => all(n, (c) => c.type === "input"));
      assert.ok(inputs.every((n) => n.props.disabled));
      inputs[4].props.onChange({ target: { checked: true } });
      assert.equal(p.changes(), 0);
      assert.equal(
        all(
          tree,
          (n) =>
            n.type?.name === "InlineError" &&
            n.props.message === p.messages.resourceCataloguePartial,
        ).length,
        0,
      );
    }
  } finally {
    p.close();
  }
});
test("a failed resource list is actionable in the picker and does not label a successful save as failed", () => {
  const p = picker({ mode: "available" });
  try {
    p.model.catalogueError = "service_unavailable";
    const errors = () => all(p.draw(), (n) => n.type?.name === "InlineError");
    assert.equal(errors()[0].props.message, p.messages.resourceCatalogueFailed);
    errors()[0].props.onRetry();
    assert.equal(p.retries(), 1);
    p.button(p.draw(), p.messages.next).props.onClick();
    assert.equal(errors().length, 0);
    p.model.error = "request_failed";
    assert.equal(errors()[0].props.message, p.messages.errors.request_failed);
  } finally {
    p.close();
  }
});
test("available and pending holdings remain independent of Agent credential status", () => {
  for (const mode of ["available", "pending"])
    for (const credential of ["active", "revoked"]) {
      const p = picker({ mode, credential });
      try {
        const tree = p.draw(),
          rows = p.rows(tree).filter((n) => text(n).includes(p.messages.kinds.holdings));
        assert.equal(rows.length, 4);
        assert.equal(
          all(
            tree,
            (n) =>
              n.type?.name === "InlineError" &&
              n.props.message === p.messages.resourceCataloguePartial,
          ).length,
          0,
        );
        assert.ok(
          rows
            .flatMap((n) => all(n, (c) => c.type === "input"))
            .every((n) => Boolean(n.props.disabled) === (mode === "pending")),
        );
      } finally {
        p.close();
      }
    }
});
test("display reference does not invent a binding or relax catalogue validation", () => {
  const input = catalogue(),
    options = types.taskCatalogue(input);
  assert.deepEqual(JSON.parse(JSON.stringify(options[1].ref)), refs[1]);
  assert.equal(options[1].binding, null);
  assert.equal(options[1].selectable, false);
  for (const mutate of [
    (v) => (v.groups[0].items[0].ref.extra = true),
    (v) => (v.groups[0].items[0].sourceEpoch = 0),
    (v) => (v.groups[0].items[0].sourceEpoch = true),
  ]) {
    const value = structuredClone(catalogue());
    mutate(value);
    assert.throws(
      () => types.taskCatalogue(value),
      (e) => e.code === "invalid_response",
    );
  }
});

for (const newTask of [false, true]) {
  test(`saving a ${newTask ? "new" : "modified"} schedule after viewing a signed rule submits only editable fields`, async () => {
    const p = picker({
      schedule: {
        frequency: "weekly",
        days: [2, 4],
        localTime: "22:00",
        timeZone: "America/Toronto",
        effectiveFrom: 1795489200,
        graceMinutes: 60,
        dstGap: "skip",
        dstFold: "first",
      },
    });
    try {
      if (newTask) {
        p.model.startNew = () => {
          p.model.selected = null;
        };
        p.button(p.draw(), p.messages.new).props.onClick();
        p.button(p.draw(), p.messages.next).props.onClick();
        p.button(p.draw(), p.messages.scheduled).props.onClick();
      }
      const time = all(p.draw(), (n) => n.type === "input" && n.props.type === "time")[0];
      time.props.onChange({ target: { value: "15:21" } });
      p.button(p.draw(), p.messages.next).props.onClick();
      if (newTask) {
        p.model.selected = {
          taskId: "task_B",
          taskVersion: 1,
          executionEpoch: 1,
          status: "active",
        };
        p.center.selectedRecord = { rules: null, assignments: [] };
      }
      const commands = [];
      p.center.base = (taskId) => taskId;
      p.center.api = async () => p.center.selectedRecord;
      p.center.command = async (taskId, action, schedule) => {
        commands.push({ taskId, action, schedule });
      };
      p.center.load = async () => {};
      p.button(p.draw(), p.messages.confirm).props.onClick();
      await new Promise((resolve) => setImmediate(resolve));
      assert.deepEqual(JSON.parse(JSON.stringify(commands)), [
        {
          taskId: newTask ? "task_B" : "task_A",
          action: "set_rules",
          schedule: {
            frequency: newTask ? "daily" : "weekly",
            days: newTask ? [] : [2, 4],
            localTime: "15:21",
            timeZone: "America/Toronto",
          },
        },
      ]);
    } finally {
      p.close();
    }
  });
}

for (const [scenario, expected] of [
  ["reschedule", ["set_rules", "set_assignment"]],
  ["same schedule", []],
  ["pending publication", []],
  ["check setup", []],
  ["initially stale", ["set_rules"]],
  ["deselect", ["set_rules", "remove_assignment"]],
  ["concurrent replacement", ["set_rules"]],
  ["publication changed", ["set_rules"]],
  ["assignment removed before publish", ["set_rules"]],
  ["rules changed before publish", ["set_rules"]],
]) {
  test(`saving a task with an existing Muse assignment: ${scenario}`, async () => {
    const commands = [];
    let checks = 0,
      reads = 0,
      localPendingReads = 0;
    const p = picker({
      mode: "available",
      schedule: { frequency: "daily", days: [], localTime: "15:37", timeZone: "America/Toronto" },
      setup({ model, center, persistent, workspace }) {
        const state = center.selectedRecord;
        state.taskId = model.selected.taskId;
        const d = state.rules.definition;
        const versions = { taskVersion: 1, executionEpoch: 1, ruleVersion: 2, lifecycleEpoch: 1 };
        Object.assign(d, versions);
        Object.assign(model.selected, { executionEpoch: 1, vaultId: "vault_A" });
        const credential = { connectionId: "muse_connection" };
        const row = {
          assignment: {
            ...versions,
            ruleVersion: scenario === "initially stale" ? 1 : 2,
            assignmentId: "original_muse",
            assignmentVersion: 1,
            credential,
            provider: "muse",
            status: "active",
            authorityFingerprint: "same_publication",
          },
          authority: { fingerprint: "same_publication" },
          plan: { currentAssignment: scenario !== "initially stale" },
        };
        state.assignments = [row];
        center.currentAssignments = row.plan.currentAssignment ? [row] : [];
        center.executors.providers = row.plan.currentAssignment ? ["muse"] : [];
        center.base = (id) => id;
        center.api = async () => {
          reads++;
          return state;
        };
        center.load = async () => {};
        center.command = async (id, action, value, reviewed) => {
          assert.equal(reviewed, state);
          commands.push(action);
          if (action === "set_rules") {
            d.schedule = value;
            d.ruleVersion++;
            row.plan.currentAssignment = false;
          } else if (action === "remove_assignment")
            assert.equal(value, row.assignment.assignmentId);
          else assert.equal(value.authorityFingerprint, row.assignment.authorityFingerprint);
        };
        workspace.verifyTaskCenterState = async (current) => current;
        workspace.loadPersistentPending = async () => {
          localPendingReads++;
          return scenario === "pending publication" ? { kind: "publication" } : null;
        };
        persistent.views = [
          {
            connection: { provider: "muse", status: "active", ...credential },
            credential: { status: "active", reference: credential },
          },
        ];
        const controller = {
          async approveTask(connection, selected, { state: reviewedState, beforePublish }) {
            checks++;
            assert.equal(reviewedState, state);
            const reviewedHead = row.authority;
            if (scenario === "publication changed") row.authority = { fingerprint: "replaced" };
            if (scenario === "assignment removed before publish") {
              row.assignment = { ...row.assignment, status: "revoked", assignmentVersion: 2 };
              row.plan.currentAssignment = false;
            }
            if (scenario === "rules changed before publish") {
              center.api = async () => ({
                ...state,
                rules: { definition: { ...d, definitionVersion: 4, ruleVersion: 4 } },
              });
            }
            await beforePublish(
              { kind: "no_change", authority: { fingerprint: "same_publication" } },
              {},
              reviewedHead,
            );
          },
        };
        persistent.executeTaskActivation = (run) =>
          run(
            controller,
            async () => ({ slot: { currentCredential: credential } }),
            () => {},
          );
      },
    });
    try {
      const muse = all(p.draw(), (n) => n.type === "label" && text(n) === "Muse")[0];
      const input = all(muse, (n) => n.type === "input")[0];
      assert.equal(input.props.checked, scenario !== "initially stale");
      if (scenario === "deselect" || scenario === "concurrent replacement")
        input.props.onChange({ target: { checked: false } });
      if (scenario === "concurrent replacement")
        p.center.selectedRecord.assignments[0].assignment.assignmentVersion++;
      const untouched = ["same schedule", "pending publication", "check setup"].includes(scenario);
      if (!untouched) {
        const time = all(p.draw(), (n) => n.type === "input" && n.props.type === "time")[0];
        time.props.onChange({ target: { value: "14:37" } });
      }
      p.button(p.draw(), p.messages.next).props.onClick();
      const action =
        scenario === "check setup"
          ? p.messages.checkExecutorSetup
          : untouched
            ? p.messages.done
            : p.messages.confirm;
      p.button(p.draw(), action).props.onClick();
      await new Promise((resolve) => setImmediate(resolve));
      assert.deepEqual(commands, expected);
      if (untouched) {
        assert.equal(localPendingReads, scenario === "check setup" ? 0 : 1);
        assert.equal(checks, scenario === "same schedule" ? 0 : 1);
        if (scenario === "same schedule") assert.equal(reads, 0);
      }
      if (
        [
          "concurrent replacement",
          "publication changed",
          "assignment removed before publish",
          "rules changed before publish",
        ].includes(scenario)
      ) {
        assert.ok(
          all(p.draw(), (node) => node.props?.message === p.messages.errors.version_conflict)
            .length,
        );
      } else assert.ok(p.button(p.draw(), p.messages.settings));
    } finally {
      p.close();
    }
  });
}

test("a failed manual click never opens a past run, and confirmed progress stays tied to its receipt", async () => {
  const row = (id, stage) => ({
    snapshot: { requestId: id, executors: [{ assignmentId: "assignment_A", stage }] },
    aggregate: { state: stage, hasActiveExecutors: stage === "waiting" },
  });
  const old = row("previous", "failed"),
    current = row("original", "waiting");
  const p = picker({
    openPicker: false,
    setup({ center, model }) {
      Object.assign(center.selectedRecord, model.selected);
      center.runState = "ready";
      center.currentAssignments = [
        { assignment: { assignmentId: "assignment_A", provider: "chatgpt" } },
      ];
      center.selectedRecord.assignments = center.currentAssignments;
      center.manual.task_A = [old];
    },
  });
  const dialog = (tree, id) => all(tree, (n) => n.props.id === id)[0];
  const click = async () => {
    p.button(p.draw(), p.messages.requestRun).props.onClick();
    const choose = dialog(p.draw(), "task-run-choice");
    assert.equal(choose.props.open, true);
    p.button(choose, p.messages.requestRun).props.onClick();
    await new Promise((resolve) => setImmediate(resolve));
  };
  try {
    p.center.command = async () => {
      p.center.error = "manual_not_sent";
      throw Error("service_unavailable");
    };
    await click();
    let view = p.draw();
    assert.equal(dialog(view, "task-run-progress").props.open, false);
    assert.ok(all(view, (n) => n.props.message === p.messages.errors.manual_not_sent).length);

    let finishSubmission;
    p.center.command = async () => {
      p.center.busy = true;
      p.center.pending = { action: "manual_intent", taskId: "task_A", operationId: "original" };
      await new Promise((resolve) => {
        finishSubmission = resolve;
      });
      p.center.busy = false;
      p.center.error = "service_unavailable";
      p.center.pending = { action: "manual_intent", taskId: "task_A", operationId: "original" };
      throw Error("service_unavailable");
    };
    await click();
    view = p.draw();
    assert.equal(dialog(view, "task-run-progress").props.open, false);
    assert.ok(text(view).includes(p.messages.manualProcessing));
    assert.ok(!text(view).includes(p.messages.manualReceiptPending));
    assert.equal(p.button(view, p.messages.checkSave), undefined);
    assert.equal(p.button(view, p.messages.retryOriginal), undefined);
    assert.equal(p.button(view, p.messages.abandonSave), undefined);
    finishSubmission();
    await new Promise((resolve) => setImmediate(resolve));
    view = p.draw();
    assert.ok(text(view).includes(p.messages.manualReceiptPending));
    assert.ok(p.button(view, p.messages.checkSave));

    p.center.pending = null;
    p.center.error = "";
    p.center.command = async () => {
      p.center.manual.task_A = [old, current];
      return { taskId: "task_A", requestId: "original" };
    };
    await click();
    let progress = dialog(p.draw(), "task-run-progress");
    assert.equal(progress.props.open, true);
    assert.ok(progress.props.identity.endsWith(":original"));
    p.center.manual.task_A = [row("original", "result_received"), row("other", "waiting")];
    progress = dialog(p.draw(), "task-run-progress");
    assert.ok(text(progress).includes(p.messages.stages.result_received));
    assert.ok(!text(progress).includes(p.messages.stages.waiting));
    p.center.manual.task_A = [old];
    assert.equal(dialog(p.draw(), "task-run-progress").props.open, false);
  } finally {
    p.close();
  }
});

test("Work subscription reads once across renders and rejects a superseded connection", async () => {
  const h = hooks(),
    calls = [];
  const { useWorkSubscription } = compile(
    "../components/useWorkSubscription.ts",
    { react: h.react },
    { AbortController },
  );
  const read = (path, signal) =>
    new Promise((resolve, reject) => calls.push({ path, signal, resolve, reject }));
  const draw = (cid) => h.render(() => useWorkSubscription("owner:vault:1", "vault_A", cid, read));
  assert.equal(draw("connection_A").state, "checking");
  draw("connection_A");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, "/api/v3/provider-connections/vault_A/chatgpt/work-events");
  draw("connection_B");
  assert.equal(calls[0].signal.aborted, true);
  calls[0].resolve({ state: "ready", connectionId: "connection_A" });
  calls[1].resolve({ state: "needs_subscription", connectionId: "connection_B" });
  await new Promise((resolve) => setImmediate(resolve));
  const setup = draw("connection_B");
  assert.equal(setup.state, "needs_subscription");
  setup.refresh();
  draw("connection_B");
  calls[2].resolve({ state: "ready", connectionId: "connection_B" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(draw("connection_B").state, "ready");
  assert.equal(calls.length, 3);
  draw(undefined);
  assert.equal(calls.length, 3);
  h.close();
});

test("Work subscription reuses prefetched summary workEvents without extra HTTP requests until manually refreshed", async () => {
  const h = hooks(),
    calls = [];
  const { useWorkSubscription } = compile(
    "../components/useWorkSubscription.ts",
    { react: h.react },
    { AbortController },
  );
  const read = (path, signal) =>
    new Promise((resolve, reject) => calls.push({ path, signal, resolve, reject }));
  let prefetched = {
    contractVersion: "folioview.agent-workspace.v2.0",
    state: "needs_subscription",
    connectionId: "connection_A",
  };
  let rev = 1;
  const draw = () =>
    h.render(() =>
      useWorkSubscription("owner:vault:1", "vault_A", "connection_A", read, prefetched, rev),
    );
  const initial = draw();
  assert.equal(initial.state, "needs_subscription");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.length, 0);
  initial.refresh();
  draw();
  assert.equal(calls.length, 1);
  calls[0].resolve({ state: "ready", connectionId: "connection_A" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(draw().state, "ready");
  prefetched = {
    contractVersion: "folioview.agent-workspace.v2.0",
    state: "ready",
    connectionId: "connection_A",
  };
  rev = 2;
  assert.equal(draw().state, "ready");
  assert.equal(calls.length, 1);
  h.close();
});

test("TaskCenterPanel reuses matching rules and confirmed set_rules definitions without extra GETs", async () => {
  const initialSchedule = {
    frequency: "daily",
    days: [],
    localTime: "15:37",
    timeZone: "America/Toronto",
  };
  let reads = 0;
  let rulesControl;
  const p = picker({
    mode: "available",
    schedule: initialSchedule,
    setup({ model, center, persistent }) {
      const def = {
        taskVersion: 1,
        executionEpoch: 1,
        ruleVersion: 1,
        definitionVersion: 1,
        lifecycleEpoch: 1,
        status: "active",
        schedule: initialSchedule,
      };
      Object.assign(model.selected, { executionEpoch: 1, vaultId: "vault_A" });
      const row = {
        assignment: {
          assignmentId: "assignment_A",
          assignmentVersion: 1,
          provider: "muse",
          status: "active",
          taskVersion: 1,
          executionEpoch: 1,
          ruleVersion: 1,
          lifecycleEpoch: 1,
          credential: { connectionId: "connection_A", clientId: "client_A", vaultId: "vault_A" },
          authorityFingerprint: "same_publication",
        },
        authority: { fingerprint: "same_publication" },
        plan: { currentAssignment: true },
      };
      const state = {
        taskId: "task_A",
        taskVersion: 1,
        executionEpoch: 1,
        rules: { definition: def, control: { signed: true } },
        assignments: [row],
      };
      Object.assign(center.selectedRecord, state);
      center.currentAssignments = [row];
      center.executors.providers = ["muse"];
      center.base = (id) => id;
      center.api = async () => {
        reads++;
        return state;
      };
      center.load = async () => {};
      center.confirmedRules = (receipt) => rulesControl?.get(receipt) ?? null;
      center.command = async (_id, action, value) => {
        if (action === "set_rules") {
          const updated = { ...def, schedule: value, ruleVersion: 2, definitionVersion: 2 };
          const receipt = { operationId: "op_set_rules", definition: updated };
          rulesControl = new Map([[receipt, { definition: updated, control: { signed: "new" } }]]);
          return receipt;
        }
        return {};
      };
      persistent.views = [
        {
          connection: {
            provider: "muse",
            status: "active",
            connectionId: "connection_A",
            clientId: "client_A",
            vaultId: "vault_A",
          },
          credential: {
            status: "active",
            reference: { connectionId: "connection_A", clientId: "client_A", vaultId: "vault_A" },
          },
        },
      ];
    },
  });
  try {
    // 1. Removing an executor without changing schedule reuses record without a pre-command GET
    const muse = all(p.draw(), (n) => n.type === "label" && text(n) === "Muse")[0];
    all(muse, (n) => n.type === "input")[0].props.onChange({ target: { checked: false } });
    p.button(p.draw(), p.messages.next).props.onClick();
    p.button(p.draw(), p.messages.confirm).props.onClick();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(reads, 0);
  } finally {
    p.close();
  }

  let postReads = 0;
  let postRulesControl;
  const p2 = picker({
    mode: "available",
    schedule: initialSchedule,
    setup({ model, center, persistent }) {
      const def = {
        taskVersion: 1,
        executionEpoch: 1,
        ruleVersion: 1,
        definitionVersion: 1,
        lifecycleEpoch: 1,
        status: "active",
        schedule: initialSchedule,
      };
      Object.assign(model.selected, { executionEpoch: 1, vaultId: "vault_A" });
      const row = {
        assignment: {
          assignmentId: "assignment_A",
          assignmentVersion: 1,
          provider: "muse",
          status: "active",
          taskVersion: 1,
          executionEpoch: 1,
          ruleVersion: 1,
          lifecycleEpoch: 1,
          credential: { connectionId: "connection_A", clientId: "client_A", vaultId: "vault_A" },
          authorityFingerprint: "same_publication",
        },
        authority: { fingerprint: "same_publication" },
        plan: { currentAssignment: true },
      };
      const state = {
        taskId: "task_A",
        taskVersion: 1,
        executionEpoch: 1,
        rules: { definition: def, control: { signed: true } },
        assignments: [row],
      };
      Object.assign(center.selectedRecord, state);
      center.currentAssignments = [row];
      center.executors.providers = [];
      center.base = (id) => id;
      center.api = async () => {
        postReads++;
        return state;
      };
      center.load = async () => {};
      center.confirmedRules = (receipt) => postRulesControl?.get(receipt) ?? null;
      center.command = async (_id, action, value) => {
        if (action === "set_rules") {
          const updated = { ...def, schedule: value, ruleVersion: 2, definitionVersion: 2 };
          const receipt = { operationId: "op_set_rules", definition: updated };
          postRulesControl = new Map([
            [receipt, { definition: updated, control: { signed: "new" } }],
          ]);
          return receipt;
        }
        return {};
      };
      persistent.views = [];
    },
  });
  try {
    // 2. Modifying schedule uses confirmed set_rules receipt with zero post-command GET
    const time = all(p2.draw(), (n) => n.type === "input" && n.props.type === "time")[0];
    time.props.onChange({ target: { value: "14:37" } });
    p2.button(p2.draw(), p2.messages.next).props.onClick();
    p2.button(p2.draw(), p2.messages.confirm).props.onClick();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(postReads, 0);
  } finally {
    p2.close();
  }
});

test("creating a new task skips legacy /authority lookup, prefetches provider slot, and uses combined reload", async () => {
  const apiCalls = [];
  const loadCalls = [];
  let approvePacket;
  const newMeta = {
    taskId: "task_NEW",
    vaultId: "vault_A",
    status: "active",
    taskVersion: 1,
    executionEpoch: 1,
    envelopeFingerprint: "f".repeat(64),
    resourceBindings: [],
  };
  const newPacket = { metadata: newMeta };
  const p = picker({
    mode: "available",
    openPicker: false,
    setup({ model, center, workspace, persistent }) {
      const state = {
        taskId: "task_NEW",
        taskVersion: 1,
        executionEpoch: 1,
        rules: null,
        assignments: [],
      };
      model.selected = null;
      model.items = [];
      model.dirty = false;
      model.form = null;
      model.confirmation = "rules";
      model.startNew = () => {
        model.selected = null;
        model.dirty = true;
        model.form = {
          name: "New Brief",
          goal: "Goal",
          outputSpec: {
            label: "Report",
            sections: [{ sectionId: "overview", title: "Overview", instructions: "" }],
            language: "en",
            verbosity: "standard",
          },
          deliveryExpectation: null,
        };
      };
      model.save = async (confirmed) => {
        if (confirmed) {
          model.dirty = false;
          model.selected = newMeta;
          model.selectedPacket = newPacket;
        }
      };
      center.selectedRecord = null;
      center.executors.providers = [];
      center.base = (id) => `/api/v3/task-center/vault_A/tasks/${id}`;
      center.api = async (path) => {
        apiCalls.push(path);
        return state;
      };
      center.command = async (_id, action) => {
        if (action === "set_rules") {
          state.rules = {
            definition: {
              taskVersion: 1,
              executionEpoch: 1,
              ruleVersion: 1,
              definitionVersion: 1,
              lifecycleEpoch: 1,
              status: "active",
              schedule: null,
            },
            control: { signed: true },
          };
          return { operationId: "op_rules", definition: state.rules.definition };
        }
        return {};
      };
      center.load = async (id, force, preferCombined) => {
        loadCalls.push([id, force, preferCombined]);
      };
      workspace.verifyTaskCenterState = async (v) => v;
      const credential = { connectionId: "muse_conn" };
      persistent.views = [
        {
          connection: { provider: "muse", status: "active", ...credential },
          credential: { status: "active", reference: credential },
        },
      ];
      let slotPromise;
      const controller = {
        async approveTask(_conn, _meta, options) {
          approvePacket = options.packet;
          assert.equal(options.previous?.authority, null);
          await options.beforePublish(
            { kind: "publication", authority: { fingerprint: "fp_new" } },
            {},
            null,
          );
          assert.ok(slotPromise);
        },
      };
      persistent.executeTaskActivation = (run) =>
        run(
          controller,
          (path) => {
            apiCalls.push(path);
            slotPromise = Promise.resolve({ slot: { currentCredential: credential } });
            return slotPromise;
          },
          () => {},
        );
    },
  });
  try {
    p.button(p.draw(), p.messages.new).props.onClick();
    p.button(p.draw(), p.messages.next).props.onClick();
    const muse = all(p.draw(), (n) => n.type === "label" && text(n) === "Muse")[0];
    all(muse, (n) => n.type === "input")[0].props.onChange({ target: { checked: true } });
    p.button(p.draw(), p.messages.next).props.onClick();
    p.button(p.draw(), p.messages.confirm).props.onClick();
    await new Promise((resolve) => setImmediate(resolve));
    p.draw();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(
      apiCalls.some((path) => path.includes("/authority")),
      false,
      "brand-new taskVersion 1 skips legacy /authority fetch",
    );
    assert.ok(apiCalls.some((path) => path.includes("/provider-connections/vault_A/muse")));
    assert.equal(approvePacket, newPacket);
    assert.deepEqual(loadCalls, [["task_NEW", true, true]]);
  } finally {
    p.close();
  }
});
