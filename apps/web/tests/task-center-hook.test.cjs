const test = require("node:test"),
  assert = require("node:assert/strict");
const { compile, settle } = require("./resource-library-helpers.cjs");
const CONTRACT = "folioview.agent-workspace.v2.0";
const meta = (taskId = "task_A", patch = {}) => ({
  taskId,
  taskVersion: 1,
  executionEpoch: 1,
  status: "active",
  envelopeFingerprint: "fingerprint_A",
  resourceBindings: [],
  ...patch,
});
const state = (taskId = "task_A", patch = {}) => ({
  contractVersion: CONTRACT,
  taskId,
  taskVersion: 1,
  executionEpoch: 1,
  rules: null,
  assignments: [],
  ...patch,
});
function harness({
  pending = new Map(),
  transport,
  timers,
  document = Object.assign(new EventTarget(), { visibilityState: "visible" }),
  initial = meta(),
  bodyReady = false,
  overview,
  selectedDetail,
} = {}) {
  let selected = initial;
  let owner = "owner_A",
    index = 0,
    dirty = false;
  const cells = [],
    effects = [],
    calls = [];
  const changed = (a, b) => !a || b.some((v, i) => v !== a[i]);
  const react = {
    useRef(v) {
      const n = index++;
      return (cells[n] ??= { current: v });
    },
    useState(v) {
      const n = index++;
      cells[n] ??= { value: typeof v === "function" ? v() : v };
      return [
        cells[n].value,
        (next) => {
          const value = typeof next === "function" ? next(cells[n].value) : next;
          dirty ||= !Object.is(value, cells[n].value);
          cells[n].value = value;
        },
      ];
    },
    useCallback(v, deps) {
      const n = index++;
      if (!cells[n] || changed(cells[n].deps, deps)) cells[n] = { deps, value: v };
      return cells[n].value;
    },
    useEffect(f, deps) {
      const n = index++;
      if (!cells[n] || changed(cells[n].deps, deps)) effects.push({ n, f, deps });
    },
  };
  const requestPrivate = async (_s, path, _o, options) => {
    calls.push({ path, options });
    const special = await transport?.(path, options, pending);
    if (special) return special;
    return Response.json(
      path.endsWith("capabilities")
        ? { enabled: true }
        : path.endsWith("/manual")
          ? { items: [] }
          : state(path.split("/").at(-1)),
    );
  };
  const workspace = {
    owner,
    phase: "unlocked",
    canWriteState: true,
    vault: {
      vaultId: "vault_A",
      rootKeyId: "root_A",
      version: 1,
      archive: { ownerSubject: "subject_A" },
    },
    vaultGeneration: 1,
    verifyTaskCenterState: async (s) => s,
    loadTaskCenterPending: async (t) => pending.get(t) ?? null,
    prepareTaskCenterControl: async (args) => {
      const p = {
        taskId: args.state.taskId,
        operationId: "center_01234567890123456789012345678901",
        action: args.action,
        body: {
          contractVersion: CONTRACT,
          command: { protected: "p", payload: "q", signature: "s" },
        },
      };
      pending.set(p.taskId, p);
      return p;
    },
    finishTaskCenterPending: async (t) => pending.delete(t),
  };
  const m = compile(
    "../components/useTaskCenter.ts",
    {
      react,
      "./AuthProvider": {
        useAuth: () => ({ status: "authenticated", sessionKey: owner, requestPrivate }),
      },
    },
    {
      Response,
      AbortController,
      setTimeout: timers
        ? (fn, ms) => {
            const id = {};
            timers.set(id, { fn, ms });
            return id;
          }
        : setTimeout,
      clearTimeout: timers ? (id) => timers.delete(id) : clearTimeout,
      setInterval,
      clearInterval,
      TextEncoder,
      TextDecoder,
      Uint8Array,
      Date,
      document,
      crypto: require("node:crypto").webcrypto,
    },
  );

  function render() {
    let result,
      n = 0;
    do {
      assert.ok(n++ < 30, "render loop");
      dirty = false;
      index = 0;
      result = m.useTaskCenter(workspace, true, selected, overview, selectedDetail, bodyReady);
      for (const e of effects.splice(0)) {
        cells[e.n]?.cleanup?.();
        cells[e.n] = { deps: e.deps, cleanup: e.f() };
      }
    } while (dirty);
    return result;
  }
  return {
    select(value) {
      selected = value;
    },
    pending,
    calls,
    workspace,
    render,
    async ready() {
      for (let n = 0; n < 4; n++) {
        render();
        await settle();
      }
      return render();
    },
    owner(v) {
      owner = v;
      workspace.owner = v;
      workspace.vaultGeneration++;
    },
    close() {
      for (const c of cells) c?.cleanup?.();
    },
  };
}
test("unknown task saves survive remount without an automatic replacement or resend", async () => {
  const pending = new Map();
  const transport = async (path, o, p) => {
    if (o.method === "POST") {
      assert.ok(p.has("task_A"), "encrypted outbox must precede transport");
      throw Error("lost response");
    }
  };
  const h = harness({ pending, transport });
  let m = await h.ready();
  await assert.rejects(m.command("task_A", "set_rules", null));
  assert.equal(pending.size, 1);
  h.close();
  const restored = harness({
    pending,
    transport: async (path) =>
      path.includes("/operations/") ? Response.json({ original: true }) : undefined,
  });
  m = await restored.ready();
  assert.ok(m.pending);
  assert.equal(restored.calls.filter((c) => c.options.method === "POST").length, 0);
  await m.recover("task_A");
  m = await restored.ready();
  assert.equal(m.pending, null);
  assert.equal(pending.size, 0);
  restored.close();
});
test("opening a task resolves a confirmed manual request without sending another write", async () => {
  const original = { taskId: "task_A", operationId: "center_original", action: "manual_intent" };
  const receipt = { requestId: original.operationId, fingerprint: "verified-by-workspace" };
  const h = harness({
    pending: new Map([["task_A", original]]),
    transport: (path) => {
      if (path.endsWith("/manual"))
        return Response.json({
          items: [{ snapshot: { taskId: "task_A", requestId: original.operationId } }],
        });
      if (path.endsWith("/manual/center_original")) return Response.json({ receipt });
    },
  });
  try {
    h.workspace.finishTaskCenterPending = async (task, received) => {
      assert.equal(received.requestId, receipt.requestId);
      assert.equal(received.fingerprint, receipt.fingerprint);
      return h.pending.delete(task);
    };
    const m = await h.ready();
    assert.equal(
      countCalls(h, "/manual/center_original"),
      1,
      JSON.stringify(h.calls.map(({ path }) => path)),
    );
    assert.equal(m.runState, "ready");
    assert.equal(m.pending, null);
    assert.equal(h.calls.filter(({ options }) => options.method === "POST").length, 0);
  } finally {
    h.close();
  }
});

test("safe abandonment addresses the original operation with its signing-input fingerprint", async () => {
  const h = harness({
    transport: async (path, o) => {
      if (path.endsWith("/commands")) throw Error("offline");
      if (path.endsWith("/cancel")) {
        assert.match(o.json.fingerprint, /^[a-f0-9]{64}$/);
        return Response.json({ state: "cancelled" });
      }
    },
  });
  let m = await h.ready();
  await assert.rejects(m.command("task_A", "set_rules", null));
  m = await h.ready();
  await m.recover("task_A", false, true);
  assert.equal(h.pending.size, 0);
  assert.equal(h.calls.filter((c) => c.path.endsWith("/commands")).length, 1);
  h.owner("owner_B");
  m = h.render();
  assert.deepEqual(Object.keys(m.records), []);
  assert.equal(m.pending, null);
  h.close();
});

test("ignored command abort settles the UI and keeps its original pending packet without replay", async () => {
  const timers = new Map();
  const h = harness({
    timers,
    transport: async (_path, options) =>
      options.method === "POST" ? new Promise(() => {}) : undefined,
  });
  const model = await h.ready();
  const saving = model.command("task_A", "set_rules", null);
  const rejected = assert.rejects(saving, /request_timeout/);
  await settle();
  assert.equal(h.pending.size, 1);
  const timer = [...timers.values()].find((v) => v.ms === 14000);
  assert.ok(timer);
  timer.fn();
  await rejected;
  assert.equal(h.render().busy, false);
  assert.equal(h.pending.size, 1);
  await assert.rejects(h.render().command("task_A", "set_rules", null), /operation_pending/);
  await h.ready();
  assert.equal(h.calls.filter((c) => c.options.method === "POST").length, 1);
  h.close();
});

test("manual history leaves a display slot free until the task state has been verified", async () => {
  let release;
  const blocked = new Promise((resolve) => {
    release = resolve;
  });
  const h = harness({
    transport: async (path) => (path.endsWith("/tasks/task_A") ? blocked : undefined),
  });
  h.render();
  await settle();
  assert.ok(
    !h.calls.some((call) => call.path.endsWith("/manual")),
    "secondary run history must not take a slot ahead of state or the selected task body",
  );
  assert.equal(h.render().records.task_A, undefined);
  release(Response.json(state()));
  const m = await h.ready();
  assert.ok(m.records.task_A);
  assert.equal(m.runState, "ready");
  assert.equal(countCalls(h, "/manual"), 1);
  h.close();
});

test("capability receipt distinguishes loading legitimate disabled failure and a new Owner", async () => {
  let release,
    fail = false;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const h = harness({
    transport: (path) =>
      path.endsWith("capabilities")
        ? fail
          ? Response.json({}, { status: 503 })
          : gate
        : undefined,
  });
  try {
    assert.equal(h.render().capabilityState, "loading");
    release(Response.json({ enabled: false }));
    let model = await h.ready();
    assert.equal(model.capabilityState, "ready");
    assert.equal(model.enabled, false);
    fail = true;
    h.owner("owner_B");
    assert.equal(h.render().capabilityState, "loading");
    model = await h.ready();
    assert.equal(model.capabilityState, "error");
    assert.equal(model.enabled, false);
  } finally {
    h.close();
  }
});

const binding = { ref: { kind: "watchlist", resourceId: "synth" }, sourceEpoch: 1 };
const modern = (id, provider) =>
  state(id, {
    rules: { definition: { taskVersion: 1, executionEpoch: 1 } },
    assignments: provider
      ? [{ assignment: { status: "active", provider }, plan: { currentAssignment: true } }]
      : [],
  });
const legacyAuthority = (task, overrides = {}) => ({
  contractVersion: CONTRACT,
  profile: "folioview.persistent-content.v1",
  envelope: {},
  authority: {
    context: {
      ownerSubject: "subject_A",
      vaultId: "vault_A",
      rootKeyId: "root_A",
      objectType: "task",
      objectId: task.taskId,
      taskId: task.taskId,
      taskVersion: task.taskVersion,
      executionEpoch: task.executionEpoch,
      ownerTaskFingerprint: task.envelopeFingerprint,
      connectionId: "connection_A",
      ...overrides,
    },
  },
});
const connectionList = {
  contractVersion: CONTRACT,
  profile: "folioview.persistent-account.v1",
  connections: [
    {
      connectionId: "connection_A",
      clientId: "client_A",
      vaultId: "vault_A",
      provider: "muse",
      status: "active",
      accountState: "connected",
      linkedAt: 1,
    },
  ],
};
const countCalls = (h, end) => h.calls.filter((c) => c.path.endsWith(end)).length;
function mappedOverview() {
  const receipt = {
    scope: "owner_A:vault_A:1:1",
    at: Date.now(),
    data: { vaultId: "vault_A", capabilities: { enabled: true }, connections: connectionList },
  };
  return {
    receipt,
    acquireWithFallback: async () => receipt,
    invalidate() {
      assert.fail("passive detail reads discarded the shared overview");
    },
  };
}

test("verified current assignments and confirmed empty tasks do not read legacy authority or discover connections", async () => {
  const a = meta("task_A", { resourceBindings: [binding] }),
    b = meta("task_B"),
    c = meta("task_C", { resourceBindings: [binding] });
  const h = harness({
    initial: a,
    transport: (path) =>
      path.endsWith("/tasks/task_A")
        ? Response.json(modern("task_A", "chatgpt"))
        : path.endsWith("/tasks/task_C")
          ? Response.json(modern("task_C", null))
          : undefined,
  });
  try {
    let m = await h.ready();
    assert.equal(m.executors.status, "ready");
    assert.deepEqual(Array.from(m.executors.providers), ["chatgpt"]);
    h.select(b);
    m = await h.ready();
    assert.deepEqual(Array.from(m.executors.providers), []);
    assert.equal(m.executors.status, "ready");
    h.select(c);
    m = await h.ready();
    assert.deepEqual(Array.from(m.executors.providers), []);
    assert.equal(m.executors.status, "ready");
    h.select(a);
    m = await h.ready();
    assert.deepEqual(Array.from(m.executors.providers), ["chatgpt"]);
    assert.equal(countCalls(h, "/tasks/task_A"), 1);
    assert.equal(countCalls(h, "/authority"), 0);
    assert.equal(countCalls(h, "/persistent-connections"), 0);
  } finally {
    h.close();
  }
});

test("a legacy assignment reads its original authority once and reuses matching overview labels without opening its body or refreshing the vault", async () => {
  const task = meta("task_A", { resourceBindings: [binding] });
  const h = harness({
    initial: task,
    overview: mappedOverview(),
    transport: (path) =>
      path.endsWith("/authority") ? Response.json(legacyAuthority(task)) : undefined,
  });
  try {
    const m = await h.ready();
    assert.equal(m.executors.status, "ready");
    assert.deepEqual(Array.from(m.executors.providers), ["muse"]);
    assert.deepEqual(
      h.calls.map((c) => c.path).sort(),
      [
        "/api/v3/task-center/vault_A/tasks/task_A",
        "/api/v3/task-center/vault_A/tasks/task_A/manual",
        "/api/v2/persistent-content/vault_A/tasks/task_A/authority",
      ].sort(),
    );
    h.select(meta("task_B"));
    await h.ready();
    h.select(task);
    await h.ready();
    assert.equal(countCalls(h, "/authority"), 1);
  } finally {
    h.close();
  }
});

test("a legacy failure stays in the executor field and retries just its read; missing or older authority is confirmed empty", async () => {
  const task = meta("task_A", { resourceBindings: [binding], taskVersion: 2 });
  let fail = true,
    old = false;
  const h = harness({
    initial: task,
    transport: (path) =>
      path.endsWith("/tasks/task_A")
        ? Response.json(state("task_A", { taskVersion: 2 }))
        : path.endsWith("/authority")
          ? fail
            ? Response.json({}, { status: 503 })
            : Response.json(
                old
                  ? legacyAuthority(task, { taskVersion: 1 })
                  : {
                      contractVersion: CONTRACT,
                      profile: "folioview.persistent-content.v1",
                      authority: null,
                      envelope: null,
                    },
              )
          : undefined,
  });
  try {
    let m = await h.ready();
    assert.equal(m.error, "");
    assert.equal(m.executors.status, "error");
    fail = false;
    m.retryExecutors();
    m = await h.ready();
    assert.equal(m.executors.status, "ready");
    assert.deepEqual(Array.from(m.executors.providers), []);
    assert.equal(countCalls(h, "/authority"), 2);
    assert.equal(countCalls(h, "/tasks/task_A"), 1);
    old = true;
    await m.load(task.taskId, true);
    m = await h.ready();
    assert.equal(m.executors.status, "ready");
    assert.deepEqual(Array.from(m.executors.providers), []);
    assert.equal(countCalls(h, "/persistent-connections"), 0);
  } finally {
    h.close();
  }
});

test("legacy authority and mapping stay bound to the selected owner, vault, version and fingerprint across rapid switching", async () => {
  const task = meta("task_A", { resourceBindings: [binding] });
  let release,
    wrong = false;
  const delayed = new Promise((r) => {
    release = r;
  });
  const overview = mappedOverview();
  overview.receipt.scope = "owner_B:vault_A:1:1";
  const h = harness({
    initial: task,
    overview,
    transport: (path) =>
      path.endsWith("/authority")
        ? wrong
          ? Response.json(legacyAuthority(task, { ownerTaskFingerprint: "wrong" }))
          : delayed
        : path.endsWith("/persistent-connections")
          ? Response.json(connectionList)
          : undefined,
  });
  try {
    let m = await h.ready();
    assert.equal(m.executors.status, "loading");
    h.select(meta("task_B"));
    m = await h.ready();
    assert.equal(m.executors.status, "ready");
    assert.deepEqual(Array.from(m.executors.providers), []);
    h.select(task);
    await h.ready();
    release(Response.json(legacyAuthority(task)));
    m = await h.ready();
    assert.deepEqual(Array.from(m.executors.providers), ["muse"]);
    assert.equal(countCalls(h, "/persistent-connections"), 1);
    wrong = true;
    h.owner("owner_B");
    m = await h.ready();
    assert.equal(m.executors.status, "error");
    assert.deepEqual(Array.from(m.executors.providers), []);
    assert.equal(m.error, "");
    assert.equal(countCalls(h, "/persistent-connections"), 1);
  } finally {
    h.close();
  }
});

test("a same-version assignment mutation invalidates the receipt and cannot be overwritten by the older read", async () => {
  let provider = "chatgpt",
    block = false,
    release;
  const wait = new Promise((r) => {
    release = r;
  });
  const h = harness({
    transport: (path, o) => {
      if (path.endsWith("/commands")) {
        provider = "muse";
        return Response.json({});
      }
      if (path.endsWith("/tasks/task_A")) {
        if (block) {
          block = false;
          return wait;
        }
        return Response.json(modern("task_A", provider));
      }
    },
  });
  try {
    let m = await h.ready();
    assert.deepEqual(Array.from(m.executors.providers), ["chatgpt"]);
    block = true;
    const stale = m.load("task_A", true);
    await settle();
    await m.command("task_A", "set_rules", null);
    m = await h.ready();
    assert.deepEqual(Array.from(m.executors.providers), ["muse"]);
    release(Response.json(modern("task_A", "chatgpt")));
    await stale;
    m = await h.ready();
    assert.deepEqual(Array.from(m.executors.providers), ["muse"]);
    assert.equal(m.pending, null);
  } finally {
    h.close();
  }
});

test("slow run history and outbox cannot hold back legacy executor authority", async () => {
  const task = meta("task_A", { resourceBindings: [binding] });
  let releaseManual, releasePending;
  const history = new Promise((resolve) => {
    releaseManual = resolve;
  });
  const outbox = new Promise((resolve) => {
    releasePending = resolve;
  });
  const h = harness({
    initial: task,
    overview: mappedOverview(),
    transport: (path) =>
      path.endsWith("/authority")
        ? Response.json(legacyAuthority(task))
        : path.endsWith("/manual")
          ? history
          : undefined,
  });
  h.workspace.loadTaskCenterPending = () => outbox;
  try {
    let m = await h.ready();
    const paths = h.calls.map((c) => c.path);
    assert.ok(
      paths.findIndex((p) => p.endsWith("/authority")) <
        paths.findIndex((p) => p.endsWith("/manual")),
    );
    assert.deepEqual(Array.from(m.executors.providers), ["muse"]);
    assert.equal(m.runState, "loading");
    await assert.rejects(m.command(task.taskId, "manual_intent", []), /request_failed/);
    releaseManual(Response.json({ items: [{ aggregate: { hasActiveExecutors: true } }] }));
    m = await h.ready();
    assert.equal(m.runState, "loading");
    assert.equal(m.manual[task.taskId][0].aggregate.hasActiveExecutors, true);
    releasePending(null);
    m = await h.ready();
    assert.equal(m.runState, "ready");
    await assert.rejects(m.command(task.taskId, "manual_intent", []), /operation_pending/);
    assert.equal(h.calls.filter((c) => c.options.method === "POST").length, 0);
  } finally {
    h.close();
  }
});

test("run history failure retries locally without rereading verified state or legacy authority", async () => {
  const task = meta("task_A", { resourceBindings: [binding] });
  let broken = true;
  const h = harness({
    initial: task,
    overview: mappedOverview(),
    transport: (path) =>
      path.endsWith("/authority")
        ? Response.json(legacyAuthority(task))
        : path.endsWith("/manual") && broken
          ? Response.json({}, { status: 503 })
          : undefined,
  });
  try {
    let m = await h.ready();
    assert.equal(m.runState, "error");
    assert.equal(m.executors.status, "ready");
    assert.equal(m.error, "");
    broken = false;
    m.retryRunState();
    m = await h.ready();
    assert.equal(m.runState, "ready");
    assert.equal(countCalls(h, "/authority"), 1);
    assert.equal(countCalls(h, "/tasks/task_A"), 1);
    assert.equal(countCalls(h, "/manual"), 2);
  } finally {
    h.close();
  }
});

test("an earlier visit cannot replace the selected outbox or enable a run before the current check", async () => {
  const h = harness();
  const deferred = [];
  const hold = (task) => new Promise((resolve) => deferred.push({ task, resolve }));
  try {
    let m = await h.ready();
    assert.equal(m.runState, "ready");
    h.workspace.loadTaskCenterPending = hold;
    h.select(meta("task_B"));
    m = await h.ready();
    assert.equal(m.runState, "loading");
    h.select(meta());
    m = h.render();
    assert.equal(m.runState, "loading");
    await assert.rejects(m.command("task_A", "manual_intent", []), /request_failed/);
    h.select(meta("task_B"));
    m = await h.ready();
    assert.equal(m.runState, "loading");
    assert.deepEqual(
      deferred.map((v) => v.task),
      ["task_B", "task_A", "task_B"],
    );
    deferred[0].resolve({ taskId: "task_B", operationId: "older_B" });
    deferred[1].resolve({ taskId: "task_A", operationId: "late_A" });
    m = await h.ready();
    assert.equal(m.pending, null);
    assert.equal(m.runState, "loading");
    deferred[2].resolve({ taskId: "task_B", operationId: "current_B" });
    m = await h.ready();
    assert.equal(m.runState, "ready");
    assert.equal(m.pending.operationId, "current_B");
    assert.equal(countCalls(h, "/manual"), 2);
  } finally {
    h.close();
  }
});

test("manual preflight failure leaves no submitted operation, but a lost POST preserves its identity", async () => {
  let failChecks = false;
  const h = harness({
    transport: (path, options) => {
      if (options.method === "POST") return Response.json({}, { status: 503 });
      if (failChecks && (path.endsWith("/tasks/task_A") || path.endsWith("/manual")))
        return Response.json({}, { status: 503 });
    },
  });
  try {
    let m = await h.ready();
    failChecks = true;
    await assert.rejects(m.command("task_A", "manual_intent", ["agent"]), /service_unavailable/);
    m = h.render();
    assert.equal(m.error, "manual_not_sent");
    assert.equal(m.pending, null);
    assert.equal(h.calls.filter((c) => c.options.method === "POST").length, 0);
    failChecks = false;
    await assert.rejects(m.command("task_A", "manual_intent", ["agent"]), /service_unavailable/);
    m = h.render();
    const posts = h.calls.filter((c) => c.options.method === "POST");
    assert.equal(posts.length, 1);
    assert.equal(m.pending.action, "manual_intent");
    assert.equal(posts[0].options.headers["Idempotency-Key"], m.pending.operationId);
    assert.notEqual(m.error, "manual_not_sent");
  } finally {
    h.close();
  }
});

test("an active request for different executors is not returned as confirmation", async () => {
  let other = false;
  const h = harness({
    transport: (path) =>
      other && path.endsWith("/manual")
        ? Response.json({
            items: [
              {
                snapshot: {
                  taskId: "task_A",
                  requestId: "different",
                  executors: [{ assignmentId: "another" }],
                },
                aggregate: { hasActiveExecutors: true },
              },
            ],
          })
        : undefined,
  });
  try {
    let m = await h.ready();
    other = true;
    assert.equal(await m.command("task_A", "manual_intent", ["selected"]), undefined);
    m = h.render();
    assert.equal(m.error, "manual_other_active");
    assert.equal(m.pending, null);
    assert.equal(h.calls.filter((c) => c.options.method === "POST").length, 0);
  } finally {
    h.close();
  }
});

test("run confirmation checks the current definition and history together and preserves another client's active run", async () => {
  let confirming = false,
    releaseDefinition,
    releaseHistory;
  const h = harness({
    transport: (path) => {
      if (!confirming) return;
      if (path.endsWith("/tasks/task_A"))
        return new Promise((resolve) => {
          releaseDefinition = resolve;
        });
      if (path.endsWith("/manual"))
        return new Promise((resolve) => {
          releaseHistory = resolve;
        });
    },
  });
  let signed = 0;
  h.workspace.prepareTaskCenterControl = () => {
    signed++;
    throw Error("unexpected signing");
  };
  try {
    let m = await h.ready();
    assert.equal(m.runState, "ready");
    assert.equal(m.manual.task_A.length, 0);
    confirming = true;
    const confirmed = m.command("task_A", "manual_intent", ["agent"]);
    await settle();
    assert.equal(typeof releaseDefinition, "function");
    assert.equal(typeof releaseHistory, "function");
    releaseDefinition(Response.json(state()));
    releaseHistory(
      Response.json({
        items: [
          {
            snapshot: {
              taskId: "task_A",
              requestId: "different_executor",
              executors: [{ assignmentId: "unselected" }],
            },
            aggregate: { hasActiveExecutors: true },
          },
          {
            snapshot: {
              taskId: "task_A",
              requestId: "from_other_device",
              executors: [{ assignmentId: "agent" }],
            },
            aggregate: { hasActiveExecutors: true },
          },
        ],
      }),
    );
    const receipt = await confirmed;
    assert.equal(receipt.taskId, "task_A");
    assert.equal(receipt.requestId, "from_other_device");
    m = h.render();
    assert.equal(m.manual.task_A[1].snapshot.requestId, "from_other_device");
    assert.equal(m.error, "");
    assert.equal(signed, 0);
    assert.equal(h.calls.filter((c) => c.options.method === "POST").length, 0);
  } finally {
    h.close();
  }
});

test("manual confirmation bounds both reads and abandons them on navigation or expiry before signing", async () => {
  for (const outcome of ["cancel", "deadline"]) {
    const timers = new Map(),
      signals = [];
    let confirming = false;
    const h = harness({
      timers,
      transport: (_path, options) => {
        if (!confirming) return;
        signals.push(options.signal);
        return new Promise(() => {});
      },
    });
    try {
      const m = await h.ready();
      assert.equal(m.runState, "ready");
      confirming = true;
      const confirmation = m.command("task_A", "manual_intent", ["agent"]);
      const rejected = assert.rejects(
        confirmation,
        outcome === "cancel" ? /cancelled/ : /request_timeout/,
      );
      await settle();
      assert.deepEqual(
        [...timers.values()].map((entry) => entry.ms),
        [24000, 24000],
      );
      assert.equal(signals.length, 2);
      assert.ok(signals.every((signal) => !signal.aborted));
      if (outcome === "cancel") h.close();
      else for (const timer of timers.values()) timer.fn();
      await rejected;
      assert.ok(signals.every((signal) => signal.aborted));
      assert.equal(h.pending.size, 0);
      assert.equal(h.calls.filter((call) => call.options.method === "POST").length, 0);
      assert.equal(timers.size, 0);
    } finally {
      h.close();
    }
  }
});

test("selected run polling waits for initial history, spaces slow reads, and stops when hidden, left or terminal", async () => {
  for (const finish of ["terminal", "leave"]) {
    const timers = new Map();
    const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
    const history = [];
    const active = { items: [{ aggregate: { hasActiveExecutors: true } }] };
    const h = harness({
      timers,
      document: doc,
      transport(path, options) {
        if (!path.endsWith("/tasks/task_A/manual")) return;
        const waiting = Promise.withResolvers();
        history.push({ ...waiting, signal: options.signal });
        return waiting.promise;
      },
    });
    const tickTen = () => {
      for (const [id, timer] of [...timers])
        if (timer.ms === 10000) {
          timers.delete(id);
          timer.fn();
        }
    };
    try {
      (await h.ready()).setRunView("progress");
      assert.equal(history.length, 1);
      tickTen();
      tickTen();
      assert.equal(history.length, 1, "first history is still being read");
      history[0].resolve(Response.json(active));
      await h.ready();
      tickTen();
      await settle();
      assert.equal(history.length, 2);
      tickTen();
      tickTen();
      tickTen();
      assert.equal(history.length, 2, "no overlapping polls during a slow read");
      doc.visibilityState = "hidden";
      doc.dispatchEvent(new Event("visibilitychange"));
      await h.ready();
      assert.equal(history[1].signal.aborted, true);
      tickTen();
      tickTen();
      assert.equal(history.length, 2);
      doc.visibilityState = "visible";
      doc.dispatchEvent(new Event("visibilitychange"));
      await settle();
      assert.equal(history.length, 3, "returning to visible triggers an immediate poll");
      history[1].resolve(Response.json({ items: [] }));
      await h.ready();
      assert.equal(
        h.render().manual.task_A.length,
        1,
        "hidden read must not overwrite current progress",
      );
      if (finish === "leave") {
        h.select(meta("task_B"));
        await h.ready();
        assert.equal(history[2].signal.aborted, true);
      }
      history[2].resolve(Response.json({ items: [] }));
      await h.ready();
      tickTen();
      tickTen();
      assert.equal(history.length, 3, "terminal and unselected tasks stop polling");
      if (finish === "terminal") assert.equal(h.render().manual.task_A.length, 0);
      else {
        h.select(meta("task_A", { taskVersion: 2 }));
        await h.ready();
        assert.equal(history.length, 4);
        tickTen();
        tickTen();
        assert.equal(
          history.length,
          4,
          "the previous visit's active run cannot start polling before fresh history arrives",
        );
        history[3].resolve(Response.json({ items: [] }));
        await h.ready();
        tickTen();
        assert.equal(history.length, 4);
      }
    } finally {
      h.close();
    }
  }
});

test("watching results uses slower non-overlapping history reads and surfaces the original report", async () => {
  const timers = new Map(),
    history = [];
  const waiting = {
    items: [
      {
        aggregate: { state: "waiting", hasActiveExecutors: true },
        snapshot: { requestId: "request_A", executors: [{ assignmentId: "a", stage: "waiting" }] },
      },
    ],
  };
  const running = {
    items: [
      {
        aggregate: { state: "running", hasActiveExecutors: true },
        snapshot: { requestId: "request_A", executors: [{ assignmentId: "a", stage: "running" }] },
      },
    ],
  };
  const h = harness({
    timers,
    transport(path, options) {
      if (!path.endsWith("/tasks/task_A/manual")) return;
      const request = Promise.withResolvers();
      history.push({ ...request, signal: options.signal });
      return request.promise;
    },
  });
  const delay = () =>
    [...timers.values()].filter((t) => [10000, 20000, 60000].includes(t.ms)).map((t) => t.ms);
  const tick = () => {
    const entry = [...timers].find(([, timer]) => [10000, 20000, 60000].includes(timer.ms));
    assert.ok(entry);
    timers.delete(entry[0]);
    entry[1].fn();
  };
  try {
    const { setRunView } = await h.ready();
    history[0].resolve(Response.json(waiting));
    await h.ready();
    assert.deepEqual(delay(), []);
    setRunView("progress");
    assert.deepEqual(delay(), [20000]);
    setRunView("summary");
    assert.deepEqual(delay(), [60000]);
    setRunView("hidden");
    assert.deepEqual(delay(), []);
    setRunView("summary");
    tick();
    await settle();
    assert.equal(history.length, 2);
    setRunView("progress");
    assert.deepEqual(delay(), []);
    assert.equal(history[1].signal.aborted, false);
    history[1].resolve(Response.json(running));
    await h.ready();
    assert.deepEqual(delay(), [10000]);
    tick();
    await settle();
    setRunView("summary");
    assert.equal(history[2].signal.aborted, false);
    history[2].resolve(
      Response.json({
        items: [
          {
            aggregate: { hasActiveExecutors: false },
            snapshot: { requestId: "request_A", executors: [{ resultId: "presult_A" }] },
          },
        ],
      }),
    );
    const result = await h.ready();
    assert.equal(result.manual.task_A[0].snapshot.executors[0].resultId, "presult_A");
    assert.deepEqual(delay(), []);
    assert.equal(history.length, 3);
    assert.ok(h.calls.every((c) => !c.options.method || c.options.method === "GET"));
  } finally {
    h.close();
  }
});

test("combined legacy evidence is checked against the original task and optional fallback reads stay local", async () => {
  const task = meta("task_A", { resourceBindings: [binding] });
  for (const mode of ["ready", "unavailable-legacy", "unavailable-provider", "foreign-authority"]) {
    const original = legacyAuthority(
      task,
      mode === "foreign-authority" ? { ownerSubject: "another_owner" } : {},
    );
    const selectedDetail = {
      metadata: task,
      scope: "owner_A:vault_A:1",
      vaultVersion: 1,
      current: () => true,
      read: async () => ({
        state: state(),
        legacy:
          mode === "unavailable-legacy"
            ? { status: "unavailable" }
            : { status: "ready", data: original },
        attribution:
          mode === "unavailable-legacy"
            ? null
            : mode === "unavailable-provider"
              ? { status: "unavailable" }
              : { status: "ready", data: connectionList },
        packet: null,
      }),
    };
    const h = harness({
      initial: task,
      selectedDetail,
      transport: (p) =>
        p.endsWith("/authority")
          ? Response.json(legacyAuthority(task))
          : p.endsWith("/persistent-connections")
            ? Response.json(connectionList)
            : undefined,
    });
    try {
      const m = await h.ready();
      assert.equal(m.executors.status, mode === "foreign-authority" ? "error" : "ready", mode);
      if (mode !== "foreign-authority")
        assert.deepEqual(Array.from(m.executors.providers), ["muse"]);
      assert.equal(countCalls(h, "/tasks/task_A"), 0);
      assert.equal(countCalls(h, "/authority"), mode === "unavailable-legacy" ? 1 : 0);
      assert.equal(
        countCalls(h, "/persistent-connections"),
        ["unavailable-legacy", "unavailable-provider"].includes(mode) ? 1 : 0,
      );
    } finally {
      h.close();
    }
  }
});

const retired = {
  ownerSubject: "subject_A",
  vaultId: "vault_A",
  taskId: "task_A",
  taskVersion: 1,
  executionEpoch: 1,
  definitionVersion: 4,
  lifecycleEpoch: 2,
  deletedAt: 10,
  status: "trashed",
};
const trashRow = {
  taskId: "task_A",
  title: "My task",
  canRestore: true,
  definition: retired,
  envelope: { metadata: { vaultId: "vault_A", taskId: "task_A", taskVersion: 1 } },
};
test("permanent deletion binds the reviewed task and its version before signing", async () => {
  let version = 5;
  const h = harness({
    transport: async (path) => {
      if (path.endsWith("/tasks/task_A"))
        return Response.json(
          state("task_A", { rules: { definition: { ...retired, definitionVersion: version } } }),
        );
      if (path.endsWith("/commands")) return Response.json({ accepted: true });
      if (path.endsWith("/maintenance"))
        return Response.json({ contractVersion: CONTRACT, complete: true, reviewRequired: false });
    },
  });
  const m = await h.ready();
  await assert.rejects(m.purgeTrashTask(trashRow, "foreign-scope"), /unlock_required/);
  await assert.rejects(m.purgeTrashTask(trashRow, m.scope), /version_conflict/);
  assert.equal(h.calls.filter((c) => c.path.endsWith("/commands")).length, 0);
  version = 4;
  assert.equal(await m.purgeTrashTask(trashRow, m.scope), "purgeComplete");
  assert.equal(h.calls.filter((c) => c.path.endsWith("/commands")).length, 1);
  assert.equal(h.calls.filter((c) => c.path.endsWith("/maintenance")).length, 1);
  h.close();
});
test("an erased original receipt is reconciled only by an authenticated maintenance outcome", async () => {
  for (const missing of [true, false]) {
    const pending = new Map([
      [
        "task_A",
        {
          taskId: "task_A",
          action: "purge",
          definition: retired,
          operationId: "original",
          body: {},
        },
      ],
    ]);
    const h = harness({
      pending,
      transport: async (path) => {
        if (path.endsWith("/commands")) return new Response(null, { status: 404 });
        if (path.endsWith("/maintenance"))
          return missing
            ? new Response(null, { status: 404 })
            : Response.json({ contractVersion: CONTRACT, complete: true, reviewRequired: false });
      },
    });
    h.workspace.clearConfirmedPurge = async (task, operation) => {
      assert.equal(operation, "original");
      pending.delete(task);
    };
    const m = await h.ready();
    if (missing) {
      await assert.rejects(m.purgeTrashTask(trashRow, m.scope), /purge_unconfirmed/);
      assert.equal(pending.size, 1);
    } else {
      assert.equal(await m.purgeTrashTask(trashRow, m.scope), "purgeComplete");
      assert.equal(pending.size, 0);
    }
    assert.equal(h.calls.filter((c) => c.path.endsWith("/commands")).length, 1);
    h.close();
  }
});

test("one verified control read serves state and history, with explicit legacy and size fallbacks only", async () => {
  const { controls } = require("./task-overview-fixtures.cjs");
  for (const mode of [
    "ready",
    "old",
    "too large",
    "denied",
    "gone",
    "conflict",
    "failed",
    "wrong 400",
    "malformed",
    "wrong task",
    "wrong version",
    "other owner",
  ]) {
    const task = meta("task_A", { vaultId: "vault_A" });
    let outboxReads = 0;
    const h = harness({
      initial: task,
      bodyReady: true,
      transport: (path, opts) => {
        if (!path.endsWith("/detail/query")) return;
        assert.equal(opts.json.includeManual, true);
        const errors = {
          old: [400, "malformed_request"],
          "too large": [413, "payload_too_large"],
          denied: [403, "insufficient_scope"],
          gone: [404, "not_found"],
          conflict: [409, "version_conflict"],
          failed: [503, "source_unavailable"],
          "wrong 400": [400, "unsupported_query"],
        };
        if (errors[mode]) {
          const [status, code] = errors[mode];
          return Response.json(
            {
              contractVersion: CONTRACT,
              error: { code, requestId: "request_A", retryable: status === 503 },
            },
            { status },
          );
        }
        const view = controls(
          path.split("/").at(-3),
          mode === "other owner" ? "owner_B" : "subject_A",
          true,
        );
        if (mode === "wrong task") view.manual.items[0].snapshot.taskId = "other_task";
        if (mode === "malformed") view.manual.items[0] = {};
        if (mode === "wrong version") view.state.taskVersion++;
        return Response.json(view);
      },
    });
    h.workspace.loadTaskCenterPending = async () => {
      outboxReads++;
      return null;
    };
    const selectedPaths = () =>
      h.calls.filter((c) => c.path.includes("/tasks/")).map((c) => c.path.split("/").at(-1));
    try {
      const current = await h.ready();
      const fallback = mode === "old" || mode === "too large";
      assert.deepEqual(selectedPaths(), fallback ? ["query", "task_A", "manual"] : ["query"], mode);
      const success = mode === "ready" || fallback;
      assert.equal(current.runState, success ? "ready" : "error", mode);
      assert.equal(Boolean(current.selectedRecord), success, mode);
      assert.equal(outboxReads, success ? 1 : 0, mode);
      if (mode === "ready") {
        assert.equal(current.manual.task_A[0].snapshot.executors[0].resultId, "result_A");
        await current.load("task_A", true);
        assert.deepEqual(selectedPaths(), ["query", "task_A"]);
      }
      if (!success)
        await assert.rejects(current.command("task_A", "manual_intent", []), /request_failed/);
      if (mode === "old") {
        h.select(meta("task_B", { vaultId: "vault_A" }));
        await h.ready();
        assert.deepEqual(selectedPaths(), ["query", "task_A", "manual", "task_B", "manual"]);
      }
    } finally {
      h.close();
    }
  }
});

test("returning to an expired task reads history from the refreshed controls once", async (t) => {
  const { controls } = require("./task-overview-fixtures.cjs");
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const task = meta("task_A", { vaultId: "vault_A" });
  const h = harness({
    initial: task,
    bodyReady: true,
    transport: (path) => {
      if (path.endsWith("/detail/query")) return Response.json(controls("task_A"));
    },
  });
  try {
    assert.equal((await h.ready()).runState, "ready");
    h.select(null);
    await h.ready();
    now += 16_000;
    h.calls.length = 0;
    h.select(task);
    assert.equal((await h.ready()).runState, "ready");
    assert.deepEqual(
      h.calls.filter((c) => c.path.includes("/tasks/")).map((c) => c.path.split("/").at(-1)),
      ["query"],
    );
  } finally {
    h.close();
  }
});

test("returning to a selected task ignores an older unfinished control read and can finish the new visit", async () => {
  const { controls } = require("./task-overview-fixtures.cjs");
  const queues = [];
  const a = meta("task_A", { vaultId: "vault_A" }),
    b = meta("task_B", { vaultId: "vault_A" });
  const h = harness({
    initial: a,
    bodyReady: true,
    transport: (path) => {
      if (!path.endsWith("/detail/query")) return;
      const gate = Promise.withResolvers();
      queues.push({ id: path.split("/").at(-3), gate });
      return gate.promise;
    },
  });
  try {
    await h.ready();
    h.select(b);
    await h.ready();
    h.select(a);
    await h.ready();
    assert.deepEqual(
      queues.map((q) => q.id),
      ["task_A", "task_B", "task_A"],
    );
    for (const q of queues.slice(0, 2))
      q.gate.resolve(Response.json(controls(q.id, "subject_A", true)));
    const waiting = await h.ready();
    assert.equal(waiting.runState, "loading");
    assert.equal(waiting.selectedRecord, undefined);
    queues[2].gate.resolve(Response.json(controls("task_A")));
    const selected = await h.ready();
    assert.equal(selected.runState, "ready");
    assert.equal(selected.selectedRecord.taskId, "task_A");
    assert.equal(selected.manual.task_A.length, 0);
    assert.equal(h.calls.filter((c) => c.path.endsWith("/manual")).length, 0);
  } finally {
    h.close();
  }
});

test("the combined display read waits for the local outbox, then a manual command still checks independent live state and history", async () => {
  const { controls } = require("./task-overview-fixtures.cjs");
  const task = meta("task_A", { vaultId: "vault_A" }),
    gate = Promise.withResolvers();
  const h = harness({
    bodyReady: true,
    initial: task,
    transport: (path, o) => {
      if (path.endsWith("/detail/query")) return Response.json(controls("task_A"));
      if (path.endsWith("/manual") && o.method === "GET") return Response.json({}, { status: 503 });
    },
  });
  h.workspace.loadTaskCenterPending = () => gate.promise;
  try {
    const waiting = await h.ready();
    assert.equal(waiting.runState, "loading");
    await assert.rejects(waiting.command("task_A", "manual_intent", []), /request_failed/);
    gate.resolve(null);
    const ready = await h.ready();
    assert.equal(ready.runState, "ready");
    await assert.rejects(ready.command("task_A", "manual_intent", []), /service_unavailable/);
    assert.deepEqual(
      h.calls
        .filter((c) => c.path.includes("/tasks/"))
        .map((c) => [c.options.method, c.path.split("/").at(-1)]),
      [
        ["POST", "query"],
        ["GET", "task_A"],
        ["GET", "manual"],
      ],
    );
    assert.equal(h.pending.size, 0);
  } finally {
    h.close();
  }
});

test("manual_intent, cancel, and refreshManual avoid detail flashes and redundant GETs", async () => {
  const payload = Buffer.from(
    JSON.stringify({
      intent: { assignments: [{ assignmentId: "assigned_muse", assignmentVersion: 1 }] },
    }),
  ).toString("base64url");
  const requestId = "center_01234567890123456789012345678901";
  let manualItems = [];
  const h = harness({
    transport(path, options) {
      if (path.endsWith("/manual") && options.method === "POST") {
        manualItems = [
          {
            snapshot: {
              requestId,
              taskId: "task_A",
              executors: [
                { assignmentId: "assigned_muse", assignmentVersion: 1, stage: "waiting" },
              ],
            },
            aggregate: { state: "waiting", hasActiveExecutors: true },
            canCancel: true,
          },
        ];
        return Response.json({ acceptedAt: 100, expiresAt: 700 });
      }
      if (path.endsWith(`/manual/${requestId}/cancel`) && options.method === "POST") {
        manualItems = [];
        return Response.json({ state: "cancelled" });
      }
      if (path.endsWith("/manual") && options.method === "GET") {
        return Response.json({ items: manualItems });
      }
    },
  });
  h.workspace.prepareTaskCenterControl = async (args) => {
    const packet = {
      taskId: args.state.taskId,
      operationId: requestId,
      action: args.action,
      body: {
        contractVersion: CONTRACT,
        command: { protected: "p", payload, signature: "s" },
      },
    };
    h.pending.set(packet.taskId, packet);
    return packet;
  };
  try {
    let m = await h.ready();
    const initialCalls = h.calls.length;
    const confirmed = await m.command("task_A", "manual_intent", ["assigned_muse"]);
    assert.deepEqual(JSON.parse(JSON.stringify(confirmed)), { acceptedAt: 100, expiresAt: 700 });
    m = h.render();
    assert.equal(m.loading, false);
    assert.equal(m.manual.task_A.length, 1);
    assert.equal(m.manual.task_A[0].aggregate.state, "waiting");
    assert.deepEqual(
      h.calls.slice(initialCalls).map((c) => [c.options.method, c.path.split("/").at(-1)]),
      [
        ["GET", "task_A"],
        ["GET", "manual"],
        ["POST", "manual"],
      ],
    );
    m.setRunView("progress");
    const beforeRefresh = h.calls.length;
    manualItems = [
      {
        snapshot: {
          requestId,
          taskId: "task_A",
          executors: [{ assignmentId: "assigned_muse", assignmentVersion: 1, stage: "running" }],
        },
        aggregate: { state: "running", hasActiveExecutors: true },
        canCancel: true,
      },
    ];
    await m.refreshManual("task_A");
    m = h.render();
    assert.equal(m.refreshingManual, false);
    assert.equal(m.manual.task_A[0].aggregate.state, "running");
    assert.deepEqual(
      h.calls.slice(beforeRefresh).map((c) => [c.options.method, c.path.split("/").at(-1)]),
      [["GET", "manual"]],
    );
    const beforeCancel = h.calls.length;
    await m.cancel("task_A", requestId);
    m = h.render();
    assert.equal(m.manual.task_A.length, 0);
    assert.deepEqual(
      h.calls.slice(beforeCancel).map((c) => [c.options.method, c.path.split("/").at(-1)]),
      [
        ["POST", "cancel"],
        ["GET", "manual"],
      ],
    );
  } finally {
    h.close();
  }
});

test("useTaskCenter surfaces supersededAssignments and keeps warm record visible during background refresh", async () => {
  const realNow = Date.now;
  let clock = 1_700_000_000_000;
  Date.now = () => clock;
  let refreshCount = 0;
  let resolveRefresh;
  const h = harness({
    transport: (path) => {
      if (!path.endsWith("/tasks/task_A")) return undefined;
      refreshCount++;
      if (refreshCount === 1) {
        return Response.json({
          taskId: "task_A",
          taskVersion: 1,
          executionEpoch: 1,
          rules: { definition: { taskVersion: 1, executionEpoch: 1, ruleVersion: 1 } },
          assignments: [
            {
              assignment: {
                assignmentId: "a_muse",
                provider: "muse",
                status: "active",
                assignmentVersion: 1,
              },
              plan: { currentAssignment: true },
            },
            {
              assignment: {
                assignmentId: "a_cgpt_old",
                provider: "chatgpt",
                status: "active",
                assignmentVersion: 2,
              },
              plan: { currentAssignment: false },
            },
          ],
        });
      }
      return new Promise((resolve) => {
        resolveRefresh = resolve;
      });
    },
  });
  try {
    let m = await h.ready();
    assert.deepEqual(Array.from(m.executors.providers), ["muse"]);
    assert.equal(m.supersededAssignments.length, 1);
    assert.equal(m.supersededAssignments[0].assignment.provider, "chatgpt");

    clock += 20_000;
    const bgLoad = m.load("task_A");
    await settle();
    m = h.render();
    assert.equal(m.executors.status, "ready");
    assert.deepEqual(Array.from(m.executors.providers), ["muse"]);
    assert.equal(m.loading, false);
    resolveRefresh(
      Response.json({
        taskId: "task_A",
        taskVersion: 1,
        executionEpoch: 1,
        rules: { definition: { taskVersion: 1, executionEpoch: 1, ruleVersion: 1 } },
        assignments: [
          {
            assignment: {
              assignmentId: "a_muse",
              provider: "muse",
              status: "active",
              assignmentVersion: 1,
            },
            plan: { currentAssignment: true },
          },
          {
            assignment: {
              assignmentId: "a_cgpt_old",
              provider: "chatgpt",
              status: "active",
              assignmentVersion: 2,
            },
            plan: { currentAssignment: false },
          },
        ],
      }),
    );
    await bgLoad;
  } finally {
    Date.now = realNow;
    h.close();
  }
});

test("trashList and purgeTrashTask decrypt orchestratedTask carriers and loop multi-step maintenance", async () => {
  const orchRetired = { ...retired, taskId: "task_orch_1" };
  let maintenanceStep = 0;
  const h = harness({
    transport: async (path) => {
      if (path.endsWith("/trash/query")) {
        return Response.json({
          contractVersion: CONTRACT,
          items: [
            {
              taskId: "task_orch_1",
              definition: orchRetired,
              canRestore: true,
              cleanupState: "pending",
              envelope: null,
              orchestratedTask: {
                taskId: "task_orch_1",
                vaultId: "vault_A",
                taskVersion: 1,
              },
            },
          ],
          nextCursor: null,
        });
      }
      if (path.endsWith("/tasks/task_orch_1")) {
        return Response.json(state("task_orch_1", { rules: { definition: orchRetired } }));
      }
      if (path.endsWith("/commands")) return Response.json({ accepted: true });
      if (path.endsWith("/maintenance")) {
        maintenanceStep += 1;
        return Response.json({
          contractVersion: CONTRACT,
          complete: maintenanceStep >= 3,
          reviewRequired: false,
        });
      }
    },
  });
  h.workspace.openOrchestratedTask = async (item) => ({ name: `Orch:${item.taskId}` });
  try {
    const m = await h.ready();
    await m.trashList();
    const afterList = h.render();
    assert.equal(afterList.trash.length, 1);
    assert.equal(afterList.trash[0].title, "Orch:task_orch_1");

    const outcome = await m.purgeTrashTask(afterList.trash[0], m.scope);
    assert.equal(outcome, "purgeComplete");
    assert.equal(maintenanceStep, 3);
    assert.equal(h.render().trash.length, 0);
  } finally {
    h.close();
  }
});

test("trash command does not issue a post-trash /detail/query request", async () => {
  const h = harness({
    transport: async (path, options) => {
      if (path.endsWith("/tasks/task_A") && (!options.method || options.method === "GET")) {
        return Response.json(state("task_A"));
      }
      if (path.endsWith("/commands")) {
        return Response.json({ accepted: true, definition: { ...retired, status: "trashed" } });
      }
      if (path.endsWith("/detail/query")) {
        throw Error("unexpected detail/query after trash");
      }
    },
  });
  try {
    const m = await h.ready();
    await m.command("task_A", "trash", null, state("task_A"), false);
    assert.equal(
      h.calls.some((c) => c.path.endsWith("/detail/query") && h.calls.indexOf(c) > 0),
      false,
    );
  } finally {
    h.close();
  }
});
