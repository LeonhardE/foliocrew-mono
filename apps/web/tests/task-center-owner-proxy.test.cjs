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
