const assert = require("node:assert/strict"),
  test = require("node:test");
const { compile } = require("./resource-library-helpers.cjs");
const t = compile("../lib/server/owner-transport.ts", {
  "server-only": {},
  "node:crypto": require("node:crypto"),
  jose: {},
});
const routes = compile("../lib/persistent-owner-routes.ts");
const dto = compile("../lib/server/task-center-owner.ts", {
  "../persistent-owner-routes": routes,
  "server-only": {},
  "./owner-transport": t,
});
const base = "/api/v3/task-center/vault_A/tasks/task_A",
  op = "center_01234567890123456789012345678901";
test("Owner task center routes stay closed; cancellation is narrow, fingerprint-bound and bounded", () => {
  const p = base + "/operations/" + op + "/cancel",
    body = { contractVersion: t.CONTRACT, fingerprint: "a".repeat(64) };
  assert.equal(dto.taskCenterRoute(p, "POST").responseStatus, 200);
  assert.equal(dto.taskCenterRequest(p, body), true);
  assert.equal(dto.taskCenterRequest(p, { ...body, command: {} }), false);
  assert.equal(dto.taskCenterRequest(p, { ...body, fingerprint: "bad" }), false);
  assert.equal(dto.taskCenterRoute(base + "/agent/runs/begin", "POST"), null);
  assert.equal(dto.taskCenterRoute(base + "/commands", "PATCH"), null);
  const outcome = {
    contractVersion: t.CONTRACT,
    taskId: "task_A",
    operationId: op,
    fingerprint: "a".repeat(64),
    state: "cancelled",
    receipt: null,
  };
  assert.equal(dto.taskCenterResponse(p, outcome), true);
  assert.equal(dto.taskCenterResponse(p, { ...outcome, state: "automatic_run_started" }), false);
  assert.equal(dto.taskCenterResponse(p, { ...outcome, extraSecret: "bad" }), false);
});
test("provider slot Owner state uses the published profile and cannot claim native dispatch", () => {
  const path = "/api/v3/provider-connections/vault_A/muse",
    state = {
      contractVersion: t.CONTRACT,
      profile: "folioview.provider-connection-slot.v1",
      slot: null,
      retainedSelections: [],
      retirementCandidates: [],
      legacyBlockers: [],
      requiresFreshGrants: true,
    };
  assert.equal(dto.taskCenterResponse(path, state), true);
  assert.equal(dto.taskCenterResponse(path, { ...state, profile: "invented" }), false);
});

test("only exact task and manual-history GETs receive a cold-start preflight budget", () => {
  for (const path of [base, base + "/manual"]) {
    assert.equal(routes.isManualPreflightRead(path, "GET"), true);
    for (const method of ["POST", "HEAD", "DELETE"])
      assert.equal(routes.isManualPreflightRead(path, method), false);
  }
  for (const path of [
    base + "/",
    base + "?extra=true",
    base + "/manual?x=y",
    base + "/manual/" + op,
    base + "/commands",
    base + "/manual/" + op + "/cancel",
    "/api/private/agent-hub" + base,
    base.replace("vault_A", "%2Fvault_A"),
  ])
    assert.equal(routes.isManualPreflightRead(path, "GET"), false);
});

test("persistent owner route table allows read-only activation-context GET only", () => {
  const path = "/api/v2/persistent-agents/vault_A/connection_A/activation-context";
  assert.deepEqual(JSON.parse(JSON.stringify(routes.persistentOwnerRoute(path, "GET"))), {
    kind: "read",
    max: 0,
    responseStatus: 200,
  });
  for (const method of ["POST", "PUT", "PATCH", "DELETE"])
    assert.equal(routes.persistentOwnerRoute(path, method), null);
});

test("exact byok-run POST and BYOK model probe routes receive extended proxy and client budgets", () => {
  assert.ok(routes.BYOK_RUN_PROXY_MS >= 60_000);
  assert.ok(routes.BYOK_RUN_CLIENT_MS > routes.BYOK_RUN_PROXY_MS);
  assert.ok(routes.BYOK_PROBE_PROXY_MS >= 20_000);

  const byokRun = base + "/byok-run";
  assert.equal(routes.isByokRunWrite(byokRun, "POST"), true);
  for (const method of ["GET", "PUT", "PATCH", "DELETE"])
    assert.equal(routes.isByokRunWrite(byokRun, method), false);
  for (const path of [
    byokRun + "/",
    byokRun + "?x=1",
    "/api/private/agent-hub" + byokRun,
    byokRun.replace("vault_A", "%2Fvault_A"),
    base + "/commands",
    base + "/local-report-import",
  ])
    assert.equal(routes.isByokRunWrite(path, "POST"), false);

  for (const provider of ["muse", "chatgpt", "claude", "gemini"]) {
    const byokPath = `/api/v3/provider-connections/vault_A/${provider}/byok`;
    const refreshPath = `${byokPath}/refresh-models`;
    assert.equal(routes.isByokModelProbe(byokPath, "PUT"), true);
    assert.equal(routes.isByokModelProbe(refreshPath, "POST"), true);
    for (const method of ["GET", "POST", "DELETE"])
      assert.equal(routes.isByokModelProbe(byokPath, method), false);
    for (const method of ["GET", "PUT", "DELETE"])
      assert.equal(routes.isByokModelProbe(refreshPath, method), false);
  }
  assert.equal(
    routes.isByokModelProbe("/api/v3/provider-connections/vault_A/other/byok", "PUT"),
    false,
  );
});

test("orchestrated-tasks GET route is allowlisted and strictly typed", () => {
  const path = "/api/v3/task-center/vault_A/orchestrated-tasks";
  assert.deepEqual(JSON.parse(JSON.stringify(routes.taskCenterRoute(path, "GET"))), {
    kind: "read",
    max: 0,
    responseStatus: 200,
  });
  for (const method of ["POST", "PUT", "PATCH", "DELETE"])
    assert.equal(routes.taskCenterRoute(path, method), null);
  const valid = {
    contractVersion: t.CONTRACT,
    profile: "folioview.task-center.v1",
    vaultId: "vault_A",
    items: [],
  };
  assert.equal(dto.taskCenterResponse(path, valid), true);
  assert.equal(dto.taskCenterResponse(path, { ...valid, extra: 1 }), false);
  assert.equal(dto.taskCenterResponse(path, { contractVersion: t.CONTRACT, items: [] }), false);
});

test("batch activation, activation-contexts/query, and readiness routes are closed and typed", () => {
  assert.ok(routes.BATCH_ACTIVATION_PROXY_MS >= 20_000);
  assert.ok(routes.BATCH_ACTIVATION_CLIENT_MS > routes.BATCH_ACTIVATION_PROXY_MS);

  const batchCtxPath = "/api/v3/provider-connections/vault_A/activation-contexts/query";
  assert.deepEqual(JSON.parse(JSON.stringify(routes.taskCenterRoute(batchCtxPath, "POST"))), {
    kind: "center",
    max: 4096,
    responseStatus: 200,
  });
  assert.equal(routes.isBatchActivationResponse(batchCtxPath, "POST"), true);
  assert.equal(routes.isBatchActivationWrite(batchCtxPath, "POST"), false);
  assert.equal(
    dto.taskCenterRequest(batchCtxPath, {
      contractVersion: t.CONTRACT,
      profile: "folioview.persistent-activation-context-batch.v1",
      providers: ["muse", "chatgpt", "claude", "gemini"],
    }),
    true,
  );
  assert.equal(
    dto.taskCenterRequest(batchCtxPath, {
      contractVersion: t.CONTRACT,
      profile: "folioview.persistent-activation-context-batch.v1",
      providers: ["muse", "muse"],
    }),
    false,
  );
  assert.equal(
    dto.taskCenterResponse(batchCtxPath, {
      contractVersion: t.CONTRACT,
      profile: "folioview.persistent-activation-context-batch.v1",
      items: [
        {
          provider: "muse",
          connectionId: "conn_1",
          slot: null,
          identityState: {},
          resourceState: {},
          receipts: [],
          publishedResources: [],
        },
      ],
    }),
    true,
  );

  const activatePath = base + "/activate-batch";
  assert.deepEqual(JSON.parse(JSON.stringify(routes.taskCenterRoute(activatePath, "POST"))), {
    kind: "center",
    max: 1572864,
    operation: true,
    responseStatus: 201,
  });
  assert.equal(routes.isBatchActivationWrite(activatePath, "POST"), true);
  assert.equal(routes.isBatchActivationResponse(activatePath, "POST"), true);
  const signed = { protected: "eyJhbGciOiJFUzI1NiJ9", payload: "e30", signature: "sig_abc123" };
  assert.equal(
    dto.taskCenterRequest(activatePath, {
      contractVersion: t.CONTRACT,
      profile: "folioview.task-center-batch-activation.v1",
      setRules: { operationId: op, command: signed },
      removeAssignments: [],
      providers: [],
    }),
    true,
  );
  assert.equal(
    dto.taskCenterRequest(activatePath, {
      contractVersion: t.CONTRACT,
      profile: "folioview.task-center-batch-activation.v1",
      setRules: null,
      removeAssignments: [],
      providers: [],
    }),
    false,
  );

  const readinessPath = base + "/readiness";
  const deleteReadinessPath = readinessPath + "/assignment_1";
  assert.equal(routes.taskCenterRoute(readinessPath, "GET").responseStatus, 200);
  assert.equal(routes.taskCenterRoute(readinessPath, "POST").max, 4096);
  assert.equal(routes.taskCenterRoute(deleteReadinessPath, "DELETE").bodyless, true);
  assert.equal(
    dto.taskCenterRequest(readinessPath, {
      contractVersion: t.CONTRACT,
      profile: "folioview.executor-readiness.v1",
      assignmentId: "assignment_1",
      provider: "muse",
      confirmedTaskVersion: 1,
      confirmedExecutionEpoch: 1,
      confirmedRuleVersion: 1,
      confirmedAssignmentVersion: 1,
      confirmedRoute: "mcp",
      confirmedConnectionId: "conn_1",
      confirmationKind: "external_schedule",
    }),
    true,
  );
  assert.equal(
    dto.taskCenterRequest(readinessPath, {
      contractVersion: t.CONTRACT,
      profile: "folioview.executor-readiness.v1",
      assignmentId: "assignment_1",
      provider: "chatgpt",
      confirmedTaskVersion: 1,
      confirmedExecutionEpoch: 1,
      confirmedRuleVersion: 1,
      confirmedAssignmentVersion: 1,
      confirmedRoute: "platform_trial",
      confirmedConnectionId: "conn_1",
      confirmationKind: "conversational_pickup",
    }),
    false,
  );
  const readinessState = {
    contractVersion: t.CONTRACT,
    profile: "folioview.executor-readiness.v1",
    taskId: "task_A",
    items: [
      {
        ack: {
          contractVersion: t.CONTRACT,
          profile: "folioview.executor-readiness.v1",
          vaultId: "vault_A",
          taskId: "task_A",
          assignmentId: "assignment_1",
          provider: "muse",
          confirmedTaskVersion: 1,
          confirmedExecutionEpoch: 1,
          confirmedRuleVersion: 1,
          confirmedAssignmentVersion: 1,
          confirmedRoute: "mcp",
          confirmedConnectionId: "conn_1",
          confirmationKind: "external_schedule",
          confirmedAt: 1700000000,
          authority: "owner_checklist_ack",
        },
        stale: false,
        staleReasons: [],
      },
    ],
  };
  assert.equal(dto.taskCenterResponse(readinessPath, readinessState), true);
  assert.equal(dto.taskCenterResponse(deleteReadinessPath, readinessState), true);
  const detail = require("./task-overview-helpers.cjs").detail;
  assert.equal(detail.taskControlsRequest(detail.TASK_CONTROLS_WITH_READINESS_REQUEST), true);
  const controlsParsed = detail.parseTaskControls(
    {
      contractVersion: t.CONTRACT,
      profile: "folioview.owner-task-detail.v1",
      state: {
        contractVersion: t.CONTRACT,
        profile: "folioview.task-center.v1",
        taskId: "task_A",
      },
      manual: { contractVersion: t.CONTRACT, items: [] },
      readiness: readinessState,
    },
    "vault_A",
    "task_A",
    undefined,
    { includeReadiness: true },
  );
  assert.equal(controlsParsed.readiness.items.length, 1);
});
