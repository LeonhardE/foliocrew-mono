const assert = require("node:assert/strict");
const test = require("node:test");
const { compile, contracts: resources, channels } = require("./resource-library-helpers.cjs");
const tasks = compile("../lib/task-types.ts");
const { PersistentExperienceController: Controller, PersistentExperienceError: ErrorType } =
  compile(
    "../lib/persistent-experience-controller.ts",
    { "./resource-library": resources, "./task-types": tasks },
    { Map, Set, Date },
  );
const connection = {
  connectionId: "connection_A",
  clientId: "muse_A",
  vaultId: "vault_A",
  provider: "muse",
  status: "active",
  accountState: "connected",
  linkedAt: 1000,
};
const packet = {
  kind: "publication",
  connectionId: "connection_A",
  operationId: "synthetic_original_operation_0001",
  body: {
    contractVersion: "folioview.agent-workspace.v2.0",
    envelope: { ciphertext: "ORIGINAL_CIPHERTEXT" },
  },
  fingerprint: "a".repeat(64),
};
const missing = () => {
  throw new ErrorType("not_found");
};
function harness(api) {
  let live = true;
  const w = {
    phase: "unlocked",
    vault: { vaultId: "vault_A", version: 1, registryHistory: [] },
    async refreshVault() {},
    async finishPersistentPending(actor, receipt) {
      assert.equal(actor.connectionId, connection.connectionId);
      assert.equal(receipt.fingerprint, packet.fingerprint);
      w.pending = null;
      w.finishes++;
    },
    pending: packet,
    finishes: 0,
    async loadPersistentPending() {
      return w.pending;
    },
  };
  const c = new Controller(
    api,
    () => w,
    () => {
      if (!live) throw Error("cancelled");
    },
    new AbortController().signal,
  );
  return {
    c,
    w,
    lock: () => {
      live = false;
    },
  };
}
test("a committed publication with a lost acknowledgement resumes by exact receipt without another POST or encryption", async () => {
  const calls = [];
  let receipt = null;
  const h = harness(async (_service, path, options = {}) => {
    calls.push({ path, options });
    if (options.method === "POST") {
      receipt = { fingerprint: packet.fingerprint };
      throw Error("network");
    }
    if (receipt) return receipt;
    return missing();
  });
  await assert.rejects(h.c.send(connection, packet, false), /network/);
  assert.equal(calls.length, 1, "a fresh operation starts with the idempotent write");
  assert.equal(h.w.pending, packet);
  assert.equal(h.w.finishes, 0);
  await h.c.resume(connection);
  assert.equal(h.w.pending, null);
  assert.equal(h.w.finishes, 1);
  assert.equal(calls.filter((c) => c.options.method === "POST").length, 1);
  assert.equal(calls.find((c) => c.options.method === "POST").options.json, packet.body);
});
test("an unchanged source in a new assignment resolves its signed original with one request", async () => {
  const original = { fingerprint: "b".repeat(64), envelope: { verifiedByWorker: true } };
  const calls = [];
  const h = harness(async (_service, path, options) => {
    calls.push({ path, options });
    return original;
  });
  let verified = false;
  h.w.finishPersistentPending = async (actor, receipt) => {
    assert.equal(actor.connectionId, connection.connectionId);
    assert.equal(receipt, original);
    verified = true;
  };
  await h.c.send(connection, { ...packet, context: { ref: { kind: "channel_follows" } } }, false);
  assert.equal(calls.length, 1);
  assert.match(calls[0].path, /\/resource-publications$/);
  assert.equal(calls[0].options.method, "POST");
  assert.equal(calls[0].options.headers["Idempotency-Key"], packet.operationId);
  assert.ok(verified);
});
test("a delayed receipt after lock cannot clear the sealed original", async () => {
  let release;
  const waiting = new Promise((r) => (release = r)),
    h = harness(async () => waiting);
  const operation = h.c.send(connection, packet);
  h.lock();
  release({ fingerprint: packet.fingerprint });
  await assert.rejects(operation, /cancelled/);
  assert.equal(h.w.finishes, 0);
  assert.equal(h.w.pending, packet);
});
for (const outcome of ["committed", "missing", "unknown", "not_superseded"]) {
  test(`directory-advanced publication recovery preserves the original on ${outcome}`, async () => {
    const calls = [],
      current = { identity: "CURRENT_AUTHORITY" },
      h = harness(async (_service, path, options = {}) => {
        calls.push({ path, options });
        if (path.includes("/operations/")) {
          if (outcome === "committed") return { fingerprint: packet.fingerprint };
          if (outcome === "unknown") throw new ErrorType("service_unavailable");
          return missing();
        }
        if (path.startsWith("/api/v3/agent-credentials/")) return current;
        if (options.method === "POST") return { fingerprint: packet.fingerprint };
        throw Error(path);
      });
    h.w.pending = { ...packet, context: { registrySequence: 1 } };
    h.w.vault.registryHistory = [{}, {}];
    let archives = 0;
    h.w.archiveSupersededPersistentPublication = async (args) => {
      archives++;
      assert.equal(args.current, current);
      assert.equal(args.actor.connectionId, connection.connectionId);
      assert.equal(args.expectedOperationId, packet.operationId);
      assert.equal(args.expectedFingerprint, packet.fingerprint);
      assert.equal(Object.hasOwn(args, "packet"), false, "Worker reloads the actual sealed row");
      if (outcome === "not_superseded") return false;
      h.w.pending = null;
      return true;
    };
    if (outcome === "unknown") {
      await assert.rejects(h.c.resume(connection), /service_unavailable/);
      assert.equal(h.w.pending.operationId, packet.operationId);
      assert.equal(h.w.finishes, 0);
    } else await h.c.resume(connection);
    assert.equal(archives, ["missing", "not_superseded"].includes(outcome) ? 1 : 0);
    const posts = calls.filter((c) => c.options.method === "POST");
    assert.equal(posts.length, outcome === "not_superseded" ? 1 : 0);
    if (posts.length) assert.equal(posts[0].options.json, packet.body);
    assert.equal(h.w.finishes, ["committed", "not_superseded"].includes(outcome) ? 1 : 0);
  });
}
test("registry registration recovers an already applied directory without repeating or replacing it", async () => {
  const identity = {
    ...packet,
    kind: "credential",
    setupIntentId: "setup_synthetic_A",
    registryUpdate: { expectedVersion: 1, registryBundle: { checkpoint: "ORIGINAL_DIRECTORY" } },
    body: {
      contractVersion: "folioview.agent-workspace.v2.0",
      command: { payload: "ORIGINAL_BINDING" },
    },
  };
  const calls = [];
  const h = harness(async (_service, path, options = {}) => {
    calls.push({ path, options });
    if (path.includes("/operations/")) return missing();
    if (path === "/api/v2/vaults/current")
      return { vault: { version: 2, registryHistory: [identity.registryUpdate.registryBundle] } };
    if (path.endsWith("/approvals")) return { fingerprint: packet.fingerprint };
    if (path.endsWith("/completion")) return {};
    throw Error(path);
  });
  await h.c.send(connection, identity);
  assert.equal(calls.filter((c) => c.options.method === "PUT").length, 0);
  assert.equal(calls.filter((c) => c.path.endsWith("/approvals")).length, 1);
  assert.equal(h.w.finishes, 1);
});
test("a selected User directory append with a lost response resumes without a legacy read or write", async () => {
  const approval = {
    ...packet,
    kind: "credential",
    registryUpdate: { expectedVersion: 1, registryBundle: { checkpoint: "SAME_SIGNED_HEAD" } },
  };
  const calls = [];
  const h = harness(async (service, path, options = {}) => {
    assert.equal(service, "agent-hub");
    calls.push({ path, method: options.method });
    if (path.endsWith("/approvals")) return { fingerprint: packet.fingerprint };
    if (path.includes("/operations/")) return missing();
    throw Error(path);
  });
  h.w.pending = approval;
  const verified = { ...h.w.vault, userAuthority: { registry: { registryEpoch: 2 } } };
  h.w.vault = verified;
  let writes = 0;
  let next = verified;
  h.w.refreshVault = async () => next;
  h.w.advanceRegistry = async (vault, update, signal) => {
    assert.equal(vault, verified);
    assert.equal(signal.aborted, false);
    assert.equal(update.operationId, "directory_" + approval.operationId);
    assert.equal(update.registryBundle, approval.registryUpdate.registryBundle);
    writes++;
    next = { ...verified, version: 2, registryHistory: [update.registryBundle] };
    throw Error("lost acknowledgement");
  };
  await assert.rejects(h.c.send(connection, approval), /lost acknowledgement/);
  assert.equal(calls.filter((call) => call.path.endsWith("/approvals")).length, 0);
  assert.equal(h.w.pending, approval);
  await h.c.resume(connection);
  assert.equal(writes, 1);
  assert.equal(calls.filter((call) => call.path.endsWith("/approvals")).length, 1);
  assert.equal(h.w.finishes, 1);
});
test("a selected User approval stays pending if the signed readback is different", async () => {
  const approval = {
    ...packet,
    kind: "credential",
    registryUpdate: { expectedVersion: 1, registryBundle: { checkpoint: "SIGNED_HEAD" } },
  };
  const h = harness(async (_service, path) => {
    if (path.includes("/operations/")) return missing();
    throw Error(path);
  });
  h.w.pending = approval;
  const verified = { ...h.w.vault, userAuthority: {} };
  h.w.vault = verified;
  let next = verified;
  h.w.refreshVault = async () => next;
  h.w.advanceRegistry = async () => {
    next = { ...verified, version: 2, registryHistory: [{ checkpoint: "DIFFERENT_HEAD" }] };
  };
  await assert.rejects(h.c.send(connection, approval), /version_conflict/);
  assert.equal(h.w.pending, approval);
  assert.equal(h.w.finishes, 0);
});
test("selected holdings publications reuse the scoped synchronization and an exact snapshot", async () => {
  const item = {
    ref: {
      kind: "holdings",
      sourceService: "portfolio",
      resourceId: "holdings_A",
      incarnation: "incarnation_A",
    },
    sourceEpoch: 3,
    revision: 2,
    snapshotId: "snapshot_A",
  };
  const snapshot = { encrypted: "SIGNED_SNAPSHOT" };
  const order = [];
  const h = harness(async (service, path) => {
    assert.equal(service, "portfolio");
    assert.equal(path, "/api/v2/holdings/sources/holdings_A/snapshots/snapshot_A");
    order.push("snapshot");
    return snapshot;
  });
  h.w.vault.userAuthority = { registry: { registryEpoch: 2 } };
  h.c.catalogue = async () => {
    order.push("catalogue");
    return { groups: [{ items: [item] }] };
  };
  h.w.synchronizeHoldingAuthority = async ({ resourceRef, sourceEpoch }, signal, vault) => {
    assert.equal(resourceRef, item.ref);
    assert.equal(sourceEpoch, item.sourceEpoch);
    assert.equal(signal.aborted, false);
    assert.equal(vault, h.w.vault);
    order.push("scoped synchronization");
  };
  h.w.preparePersistentResource = async ({ source }) => {
    assert.equal(source.snapshot, snapshot);
    assert.equal(source.revision, 2);
    order.push("seal");
    return packet;
  };
  h.c.send = async (_connection, original) => {
    assert.equal(original, packet);
    order.push("publish");
  };
  await h.c.publishResource(connection, {}, item);
  assert.deepEqual(order, [
    "catalogue",
    "scoped synchronization",
    "snapshot",
    "catalogue",
    "seal",
    "publish",
  ]);
});
test("automatic synchronization uses only active continuing permissions; OAuth connection alone grants none", async () => {
  const h = harness(async () => ({}));
  h.w.pending = null;
  const ref = (id) => ({
      kind: "watchlist",
      sourceService: "user",
      resourceId: id,
      incarnation: "incarnation_A",
    }),
    seen = [];
  const permissions = [
    {
      ref: ref("approved"),
      sourceEpoch: 1,
      status: "active",
      versionPolicy: "current_and_future",
      fromRevision: 1,
    },
    {
      ref: ref("revoked"),
      sourceEpoch: 1,
      status: "revoked",
      versionPolicy: "current_and_future",
      fromRevision: 1,
    },
    {
      ref: ref("history_only"),
      sourceEpoch: 1,
      status: "active",
      versionPolicy: "selected",
      fromRevision: 1,
    },
  ];
  h.c.context = async () => ({ policy: { permissions } });
  h.c.catalogue = async () => ({
    groups: [
      {
        items: permissions.map((p) => ({
          ref: p.ref,
          sourceEpoch: 1,
          revision: 4,
          state: "ready",
        })),
      },
    ],
  });
  h.c.publishResource = async (_connection, _context, item) => seen.push(item.ref.resourceId);
  h.c.tasks = async () => [];
  await h.c.synchronize(connection);
  assert.deepEqual(seen, ["approved"]);
  seen.length = 0;
  permissions.length = 0;
  await h.c.synchronize(connection);
  assert.deepEqual(seen, []);
});
test("source revision changing during owner retrieval prevents any new encryption or publication", async () => {
  const item = {
    ref: {
      kind: "watchlist",
      sourceService: "user",
      resourceId: "approved",
      incarnation: "incarnation_A",
    },
    sourceEpoch: 1,
    revision: 1,
    state: "ready",
  };
  const h = harness(async () => ({ items: [], limit: 50 }));
  let reads = 0,
    seals = 0;
  h.c.catalogue = async () => ({
    groups: [{ items: [{ ...item, revision: ++reads === 1 ? 1 : 2 }] }],
  });
  h.w.preparePersistentResource = async () => {
    seals++;
    return packet;
  };
  await assert.rejects(
    h.c.publishResource(connection, {}, item),
    (e) => e.code === "source_unavailable",
  );
  assert.equal(seals, 0);
  assert.equal(h.w.finishes, 0);
});
test("activation follows only one advance of the same source and signs only the re-read content", async () => {
  const item = {
    ref: {
      kind: "channel_follows",
      sourceService: "user",
      resourceId: "approved",
      incarnation: "inc_A",
    },
    sourceEpoch: 1,
    revision: 1,
    state: "ready",
  };
  const catalogue = (row) => ({ groups: [{ items: [row] }] });
  for (const outcome of ["stable", "advance", "second advance", "replaced", "revoked"]) {
    let reads = 0,
      checks = 0;
    const sealed = [];
    const h = harness(async (_service, path) => {
      assert.equal(path, "/api/v1/channel-follows");
      reads++;
      return { items: [], limit: 50, revision: outcome === "stable" ? 1 : 2 };
    });
    h.c.catalogue = async () => {
      checks++;
      return catalogue({
        ...item,
        revision: outcome === "stable" ? 1 : outcome === "second advance" ? checks + 1 : 2,
        sourceEpoch: outcome === "replaced" ? 2 : 1,
        state: outcome === "revoked" ? "disconnected" : "ready",
      });
    };
    h.w.preparePersistentResource = async ({ source }) => {
      sealed.push([source.revision, source.response.revision]);
      return { kind: "no_change" };
    };
    const publication = h.c.publishResource(connection, {}, item, catalogue(item), true);
    if (outcome === "stable" || outcome === "advance") {
      await publication;
      const revision = outcome === "stable" ? 1 : 2;
      assert.deepEqual(sealed, [[revision, revision]]);
    } else {
      await assert.rejects(publication, /source_unavailable/);
      assert.deepEqual(sealed, []);
    }
    assert.equal(reads, outcome === "advance" || outcome === "second advance" ? 2 : 1);
    assert.equal(reads, checks);
  }
});

test("a repeated confirmation sends the sealed original credential and never generates another key approval", async () => {
  const h = harness(async () => ({
    lease: { credentialFingerprint: "credential_A" },
    identity: { bindingFingerprint: "binding_A" },
  }));
  const original = {
    kind: "credential",
    connectionId: connection.connectionId,
    setupIntentId: "setup_synthetic_A",
    operationId: "original_credential_operation_0001",
    expectedLease: { credentialFingerprint: "credential_A" },
    identity: { bindingFingerprint: "binding_A" },
  };
  const review = {
    connection,
    setup: { setupIntentId: original.setupIntentId },
    current: {},
    scope: { reviewDigest: "scope_A" },
    tasks: [],
    renewing: false,
  };
  h.w.pending = original;
  h.c.inspectAuthorization = async () => review;
  h.w.prepareAgentCredential = async () => assert.fail("must use the sealed original");
  let sent;
  h.c.send = async (_c, p) => {
    sent = p;
  };
  assert.equal((await h.c.authorize({}, review, [])).connected, true);
  assert.equal(sent, original);
});
test("a changed offer checks the original receipt before archiving an expired journal", async () => {
  const calls = [],
    h = harness(async (_s, path) => {
      calls.push(path);
      if (path.includes("/operations/")) return missing();
      if (path.includes("/setups/")) return { setupIntentId: "old_setup" };
      return {
        lease: { credentialFingerprint: "new_credential" },
        identity: { bindingFingerprint: "new_binding" },
      };
    });
  const original = {
      kind: "credential",
      setupIntentId: "old_setup",
      operationId: "original_credential_operation_0001",
    },
    packet = {
      kind: "credential",
      expectedLease: { credentialFingerprint: "new_credential" },
      identity: { bindingFingerprint: "new_binding" },
    },
    review = {
      connection,
      setup: { setupIntentId: "new_setup" },
      current: {},
      scope: { reviewDigest: "scope_A" },
      tasks: [],
      renewing: false,
    };
  h.w.pending = original;
  h.c.inspectAuthorization = async () => review;
  h.w.archiveExpiredCredentialPending = async (a) => {
    assert.ok(calls.at(-2).includes("/operations/"));
    assert.equal(a.previousSetup.setupIntentId, "old_setup");
    calls.push("archive");
  };
  h.w.prepareAgentCredential = async () => {
    assert.equal(calls.at(-1), "archive");
    return packet;
  };
  h.c.send = async (_c, p) => assert.equal(p, packet);
  assert.equal((await h.c.authorize({}, review, [])).connected, true);
});

test("temporary authorization sends the Owner-selected lifetime to the Worker", async () => {
  const h = harness(async () => ({
    lease: { credentialFingerprint: "temporary_credential" },
    identity: { bindingFingerprint: "temporary_binding" },
  }));
  const review = {
    connection,
    setup: { setupIntentId: "setup_temporary" },
    current: {},
    scope: { reviewDigest: "scope_A" },
    tasks: [],
    renewing: false,
  };
  h.w.pending = null;
  h.c.inspectAuthorization = async () => review;
  let prepares = 0;
  h.w.prepareAgentCredential = async (args) => {
    prepares++;
    assert.equal(args.lifetimeSeconds, 900);
    return {
      kind: "credential",
      credentialLifetimeSeconds: 900,
      expectedLease: { credentialFingerprint: "temporary_credential" },
      identity: { bindingFingerprint: "temporary_binding" },
    };
  };
  h.c.send = async () => {};
  assert.equal((await h.c.authorize({}, review, [], 900)).connected, true);
  assert.equal(prepares, 1);
});

test("a pending temporary approval is immutable and cannot become ninety days during retry", async () => {
  const h = harness(async () => ({
    lease: { credentialFingerprint: "temporary_credential" },
    identity: { bindingFingerprint: "temporary_binding" },
  }));
  const original = {
    kind: "credential",
    setupIntentId: "setup_temporary",
    credentialLifetimeSeconds: 900,
    expectedLease: { credentialFingerprint: "temporary_credential" },
    identity: { bindingFingerprint: "temporary_binding" },
  };
  const review = {
    connection,
    setup: { setupIntentId: original.setupIntentId },
    current: {},
    scope: { reviewDigest: "scope_A" },
    tasks: [],
    renewing: false,
  };
  h.w.pending = original;
  h.c.inspectAuthorization = async () => review;
  h.w.prepareAgentCredential = async () => assert.fail("must retain the sealed original");
  let sends = 0;
  h.c.send = async (_connection, packet) => {
    sends++;
    assert.equal(packet, original);
  };
  await assert.rejects(
    h.c.authorize({}, review, [], 7776000),
    (e) => e.code === "persistent_operation_pending",
  );
  assert.equal(sends, 0);
  assert.equal(h.w.pending, original);
  assert.equal((await h.c.authorize({}, review, [], 900)).connected, true);
  assert.equal(sends, 1);
});

test("unsupported connection lifetime is refused before reads or Worker preparation", async () => {
  const h = harness(async () => assert.fail("must not request unsupported duration"));
  h.c.inspectAuthorization = async () => assert.fail("must not inspect unsupported duration");
  for (const seconds of [0, 899, 901, 7776001, "900", null])
    await assert.rejects(h.c.authorize({}, {}, [], seconds), (e) => e.code === "review_changed");
});

test("authorization review exposes only the immutable pending connection duration", async () => {
  const setup = {
    setupIntentId: "setup_temporary",
    clientId: connection.clientId,
    provider: "muse",
    predecessorConnectionId: null,
  };
  const h = harness(async (_service, path) => {
    if (path.includes("/setups/")) return setup;
    if (path === "/api/v2/persistent-connections") return { connections: [connection] };
    if (path.endsWith("/restoration")) return { source: null };
    if (path.startsWith("/api/v2/tasks?"))
      return { contractVersion: "folioview.agent-workspace.v2.0", items: [], nextCursor: null };
    return { identity: null, lease: null };
  });
  h.w.inspectAgentCredentialSetup = async () => ({ provider: "muse", reviewDigest: "review_A" });
  h.w.verifyAgentRestoration = async () => ({
    identities: [],
    permissions: [],
    reviewDigest: "scope_A",
  });
  const handoff = {
    issuer: h.c.hubOrigin,
    vaultId: connection.vaultId,
    connectionId: connection.connectionId,
    setupIntentId: setup.setupIntentId,
  };
  h.w.pending = {
    kind: "credential",
    setupIntentId: setup.setupIntentId,
    credentialLifetimeSeconds: 900,
  };
  assert.equal((await h.c.inspectAuthorization(handoff)).pendingLifetimeSeconds, 900);
  delete h.w.pending.credentialLifetimeSeconds;
  assert.equal((await h.c.inspectAuthorization(handoff)).pendingLifetimeSeconds, 7776000);
  h.w.pending.credentialLifetimeSeconds = null;
  await assert.rejects(h.c.inspectAuthorization(handoff), (e) => e.code === "verification_failed");
});

test("an expired invitation cannot be reviewed or submitted", async () => {
  const h = harness(async (_service, path, options) => {
    assert.ok(!options?.method || options.method === "GET");
    if (path.includes("/setups/")) return { expiresAt: Math.floor(Date.now() / 1000) - 1 };
    if (path.endsWith("/persistent-connections")) return { connections: [connection] };
    return {};
  });
  const handoff = {
    issuer: h.c.hubOrigin,
    vaultId: connection.vaultId,
    connectionId: connection.connectionId,
    setupIntentId: "expired_setup",
  };
  await assert.rejects(h.c.inspectAuthorization(handoff), { code: "invitation_expired" });
  await assert.rejects(h.c.authorize(handoff, {}, []), { code: "invitation_expired" });
});

test("the provider slot starts loading while the credential setup is still in flight", async () => {
  let finishSetup, slotStarted;
  const setupRead = new Promise((resolve) => (finishSetup = resolve));
  const slotRead = new Promise((resolve) => (slotStarted = resolve));
  const h = harness(async (_service, path) => {
    if (path.includes("/setups/")) return setupRead;
    if (path.endsWith("/persistent-connections")) return { connections: [connection] };
    if (path.endsWith("/capabilities")) return { enabled: true };
    if (path.endsWith("/muse")) {
      slotStarted();
      return { slot: null };
    }
    return { identity: null, lease: null };
  });
  h.w.providerSlotsSupported = true;
  h.w.inspectAgentCredentialSetup = async () => assert.fail("mismatched setup cannot be approved");
  const review = h.c.inspectAuthorization({
    issuer: h.c.hubOrigin,
    connectionId: connection.connectionId,
    vaultId: connection.vaultId,
    setupIntentId: "setup_A",
  });
  await slotRead;
  finishSetup({ provider: "chatgpt", clientId: connection.clientId });
  await assert.rejects(review, (e) => e.code === "connection_unavailable");
});

test("an unsuccessful parallel vault verification prevents approval", async () => {
  const h = harness(async (_service, path) =>
    path.endsWith("/persistent-connections")
      ? { connections: [connection] }
      : { clientId: connection.clientId, provider: connection.provider },
  );
  h.w.refreshVault = async () => {
    throw new ErrorType("untrusted_vault");
  };
  h.w.inspectAgentCredentialSetup = async () => assert.fail("must verify the vault first");
  h.w.prepareAgentCredential = async () => assert.fail("must not prepare an approval");
  const handoff = {
    issuer: h.c.hubOrigin,
    connectionId: connection.connectionId,
    vaultId: connection.vaultId,
    setupIntentId: "setup_A",
  };
  await assert.rejects(h.c.authorize(handoff, {}, []), (e) => e.code === "untrusted_vault");
});

test("restoration follows equivalent descriptors across server JSON property order", async () => {
  // The Hub head builds this descriptor directly, while source() snapshots its
  // response through canonical JSON (recursively sorted object properties).
  const ref = {
    connectionId: connection.connectionId,
    bindingFingerprint: "a".repeat(64),
    credentialFingerprint: "b".repeat(64),
    generation: 1,
  };
  const reordered = Object.fromEntries(Object.entries(ref).sort(([a], [b]) => a.localeCompare(b)));
  const source = {
    source: reordered,
    resourceState: { operations: ["consent_operation_original"] },
    predecessor: null,
  };
  const receipt = { operationId: "consent_operation_original" };
  const calls = [];
  const h = harness(async (_service, path) => {
    calls.push(path);
    if (path.endsWith("/restoration")) return { source: ref };
    if (path.includes("/restoration/")) return source;
    if (path.endsWith("/resource-operations/consent_operation_original")) return receipt;
    assert.fail("unexpected request: " + path);
  });
  assert.deepEqual(JSON.parse(JSON.stringify(await h.c.restorationSources(connection))), [
    { state: source, receipts: [receipt] },
  ]);
  assert.equal(calls.length, 3);

  for (const changed of [
    { ...reordered, generation: 2 },
    { ...reordered, bindingFingerprint: "c".repeat(64) },
    { ...reordered, credentialFingerprint: null },
    { ...reordered, connectionId: "another_connection" },
    { ...reordered, extra: true },
    Object.fromEntries(Object.entries(reordered).filter(([k]) => k !== "generation")),
  ]) {
    source.source = changed;
    calls.length = 0;
    await assert.rejects(h.c.restorationSources(connection), (e) => e.code === "invalid_response");
    assert.equal(calls.length, 2, "changed binding must stop before reading consent receipts");
  }
});

test("authorization accepts reordered JSON fields but rejects changed nested values and array order", async () => {
  const h = harness(async () => assert.fail("must stop before a write"));
  const expected = {
    connection,
    setup: { setupIntentId: "setup_original", binding: { generation: 1, clientId: "muse_A" } },
    current: { lease: { generation: 1, status: "active" } },
    scope: { reviewDigest: "scope_original" },
    tasks: [
      { taskId: "task_A", packet: { metadata: { version: 2, sections: ["overview", "risks"] } } },
    ],
  };
  const reverseObjects = (v) =>
    Array.isArray(v)
      ? v.map(reverseObjects)
      : v !== null && typeof v === "object"
        ? Object.fromEntries(
            Object.entries(v)
              .reverse()
              .map(([k, x]) => [k, reverseObjects(x)]),
          )
        : v;
  let actual = reverseObjects(expected);
  h.c.inspectAuthorization = async () => actual;
  let pendingReads = 0;
  h.w.loadPersistentPending = async () => {
    pendingReads++;
    throw new ErrorType("original_pending_read");
  };
  await assert.rejects(h.c.authorize({}, expected, []), (e) => e.code === "original_pending_read");
  assert.equal(pendingReads, 1, "equivalent review reached the existing sealed-pending boundary");
  for (const change of [
    (v) => {
      v.setup.binding.generation = 2;
    },
    (v) => {
      v.current.lease.status = "revoked";
    },
    (v) => {
      v.tasks[0].packet.metadata.sections.reverse();
    },
    (v) => {
      v.setup.binding.extra = null;
    },
  ]) {
    actual = reverseObjects(expected);
    change(actual);
    await assert.rejects(h.c.authorize({}, expected, []), (e) => e.code === "review_changed");
    assert.equal(pendingReads, 1, "changed review stops before opening or sending a pending write");
  }
});

test("a wrapped provider approval never falls back to the per-connection writer after an unknown response", async () => {
  const calls = [];
  let committed = null;
  const p = {
    ...packet,
    kind: "credential",
    providerActivation: {
      provider: "muse",
      body: {
        contractVersion: "folioview.agent-workspace.v2.0",
        command: { synthetic: "EXACT_ORIGINAL_PROVIDER_CONTROL" },
      },
    },
  };
  const h = harness(async (_service, path, options = {}) => {
    calls.push({ path, options });
    if (options.method === "POST") {
      committed = { slot: { version: 1 }, original: true };
      throw Error("lost response");
    }
    if (committed) return committed;
    return missing();
  });
  h.w.pending = p;
  h.w.finishPersistentPending = async (_a, r) => {
    assert.equal(r, committed);
    h.w.pending = null;
  };
  await assert.rejects(h.c.send(connection, p), /lost response/);
  assert.equal(h.w.pending, p);
  await h.c.resume(connection);
  assert.equal(h.w.pending, null);
  assert.equal(calls.filter((c) => c.options.method === "POST").length, 1);
  assert.ok(calls.every((c) => c.path.startsWith("/api/v3/provider-connections/vault_A/muse/")));
  assert.equal(
    calls.find((c) => c.options.method === "POST").options.json,
    p.providerActivation.body,
  );
});
test("a completed provider cutover leaves task restoration and assignment for explicit task review", async () => {
  const p = {
    ...packet,
    kind: "credential",
    expectedLease: { credentialFingerprint: "b".repeat(64) },
    identity: { bindingFingerprint: "c".repeat(64) },
    providerActivation: { provider: "muse" },
  };
  const h = harness(async () => ({ lease: p.expectedLease, identity: p.identity }));
  h.w.pending = null;
  h.w.prepareAgentCredential = async (args) => {
    assert.ok(args.providerState);
    return p;
  };
  const state = {
    connection,
    setup: { setupIntentId: "setup_A" },
    current: {},
    scope: { reviewDigest: "same" },
    review: {},
    providerState: { slot: null },
    tasks: [],
    renewing: true,
  };
  h.c.inspectAuthorization = async () => state;
  h.c.send = async () => {};
  h.c.restore = async () => {
    throw Error("must not restore silently");
  };
  h.c.approve = async () => {
    throw Error("must not assign silently");
  };
  const result = await h.c.authorize({}, state, []);
  assert.equal(result.requiresTaskReview, true);
});

test("task setup checks the exact saved version and recovers only its own pending publication", async () => {
  const ref = { kind: "watchlist", resourceId: "shared", incarnation: "scope" };
  const binding = { ref, sourceEpoch: 1 };
  const metadata = {
    taskId: "task_A",
    taskVersion: 2,
    envelopeFingerprint: "a".repeat(64),
    resourceBindings: [binding],
  };
  const item = { ...binding, revision: 4, state: "active" };
  const saved = { metadata };
  const head = { publicationId: "pub_muse", context: { connectionId: connection.connectionId } };
  const centerState = {
    taskId: metadata.taskId,
    rules: { definition: {} },
    assignments: [
      {
        assignment: { credential: { connectionId: "another" } },
        authority: { publicationId: "other" },
      },
      { assignment: { credential: { connectionId: connection.connectionId } }, authority: head },
    ],
  };
  const envelope = { proof: "signed" };
  const reads = [];
  const h = harness(async (_service, path) => {
    reads.push(path);
    if (path === "/api/v2/tasks/task_A") return saved;
    if (path === "/api/v3/task-center/vault_A/tasks/task_A") return centerState;
    assert.equal(
      path,
      "/api/v2/persistent-content/vault_A/connections/connection_A/operations/pub_muse",
    );
    return { envelope };
  });
  const context = { identityState: {}, policy: {} };
  h.c.context = async () => context;
  h.c.catalogue = async () => ({
    groups: [{ items: [item, { ...item, ref: { ...ref, resourceId: "unrelated" } }] }],
  });
  let verified = 0;
  h.w.verifyTaskCenterState = async (state) => {
    assert.equal(state, centerState);
    verified++;
    return state;
  };
  h.w.preparePersistentConsent = async ({ resources }) => {
    assert.equal(resources.length, 1);
    assert.equal(resources[0].ref, ref);
    return { kind: "no_change" };
  };
  h.w.preparePersistentTask = async ({ task, authority }) => {
    assert.equal(task, saved);
    assert.equal(authority.authority, head);
    assert.equal(authority.envelope, envelope);
    return { kind: "no_change" };
  };
  const effects = [];
  h.c.send = async (_connection, original) => {
    if (original.kind !== "no_change") effects.push(original);
  };
  h.c.publishResource = async (_connection, verified, current, catalogue) => {
    assert.equal(verified, context);
    assert.equal(current, item);
    assert.ok(catalogue);
    effects.push("selected resource");
  };
  const options = {
    state: centerState,
    beforePublish: async (_packet, _context, actualHead) => {
      assert.equal(actualHead, head);
      effects.push("assignment");
    },
  };
  h.w.pending = { ...packet, context: { objectType: "task", taskId: "unrelated" } };
  await assert.rejects(
    h.c.approveTask(connection, metadata, options),
    (e) => e.code === "persistent_operation_pending",
  );
  assert.deepEqual(effects, []);
  h.w.pending = { ...packet, context: { objectType: "resource", ...binding } };
  await h.c.approveTask(connection, metadata, options);
  assert.deepEqual(effects, [h.w.pending, "assignment", "selected resource"]);
  assert.deepEqual(reads, [
    "/api/v2/tasks/task_A",
    "/api/v2/tasks/task_A",
    "/api/v2/persistent-content/vault_A/connections/connection_A/operations/pub_muse",
  ]);
  assert.equal(verified, 1);
  reads.length = 0;
  h.w.pending = {
    ...packet,
    context: {
      objectType: "task",
      taskId: metadata.taskId,
      taskVersion: metadata.taskVersion,
      ownerTaskFingerprint: metadata.envelopeFingerprint,
    },
  };
  await h.c.approveTask(connection, metadata, options);
  assert.deepEqual(reads, [
    "/api/v2/tasks/task_A",
    "/api/v3/task-center/vault_A/tasks/task_A",
    "/api/v2/persistent-content/vault_A/connections/connection_A/operations/pub_muse",
  ]);
  assert.equal(verified, 2);
});

function savedHoldingsHarness() {
  const ref = {
    kind: "holdings",
    sourceService: "portfolio",
    resourceId: "holding_A",
    incarnation: "incarnation_A",
  };
  const saved = {
    owner: "owner_A",
    vaultId: "vault_A",
    source: { resourceRef: ref, sourceEpoch: 3 },
    revision: 4,
  };
  const item = { ref, sourceEpoch: 3, revision: 5, state: "active", snapshotId: "snapshot_latest" };
  const slot = {
    contractVersion: packet.body.contractVersion,
    profile: "folioview.provider-connection-slot.v1",
    slot: null,
    retainedSelections: [],
    retirementCandidates: [],
    legacyBlockers: [],
    requiresFreshGrants: true,
  };
  const summary = {
    contractVersion: packet.body.contractVersion,
    profile: "folioview.provider-connection-summary.v1",
    vaultId: saved.vaultId,
    connections: [connection],
    providers: { muse: slot, chatgpt: slot },
    credentials: [
      {
        connectionId: connection.connectionId,
        state: {
          contractVersion: packet.body.contractVersion,
          profile: "folioview.agent-credential.v1",
          identity: null,
          binding: null,
          lease: null,
          approval: null,
          status: "reauthorization_required",
          defaultValiditySeconds: 7776000,
          noticeSeconds: 604800,
        },
      },
    ],
  };
  const permission = {
    ref,
    sourceEpoch: 3,
    status: "active",
    versionPolicy: "current_and_future",
    fromRevision: 1,
    permissionId: "permission_X",
    permissionEpoch: 1,
  };
  const calls = [];
  const h = harness(async (service, path) => {
    calls.push(path);
    if (path.endsWith("/summary")) return summary;
    if (service === "portfolio" && path.endsWith("snapshot_latest")) return { encrypted: true };
    if (path.includes("/operations/")) return missing();
    throw Error("unexpected: " + path);
  });
  h.w.owner = saved.owner;
  h.w.pending = null;
  h.c.catalogue = async () => ({ groups: [{ items: [item] }] });
  h.c.context = async () => ({
    actor: { connectionId: connection.connectionId, clientId: connection.clientId },
    policy: { permissions: [permission] },
  });
  h.c.inspectCredential = async () => ({ verified: { status: "active" } });
  h.c.publishResource = async (target, _, current) => {
    assert.equal(target, connection);
    assert.equal(current, item);
    calls.push("publish");
  };
  return { ...h, saved, calls, permission, summary };
}

test("saving holdings synchronizes the latest exact version only within continuing authorization", async () => {
  const f = savedHoldingsHarness();
  await assert.rejects(
    f.c.syncSavedHoldings({ ...f.saved, owner: "other_owner" }),
    /verification_failed/,
  );
  await assert.rejects(
    f.c.syncSavedHoldings({ ...f.saved, vaultId: "other_vault" }),
    /verification_failed/,
  );
  assert.deepEqual(f.calls, []);
  for (const changes of [
    { versionPolicy: "exact" },
    { status: "revoked" },
    { sourceEpoch: 2 },
    { ref: { ...f.permission.ref, incarnation: "old_incarnation" } },
    { fromRevision: 6 },
  ]) {
    const original = { ...f.permission };
    Object.assign(f.permission, changes);
    assert.equal(await f.c.syncSavedHoldings(f.saved), 0);
    Object.assign(f.permission, original);
  }
  assert.ok(!f.calls.includes("publish"));
  assert.equal(await f.c.syncSavedHoldings(f.saved), 1);
  assert.equal(f.calls.at(-1), "publish");
});

test("saving holdings preserves another pending operation and settles only an older publication of the same source", async () => {
  const f = savedHoldingsHarness();
  f.w.pending = { ...packet, kind: "consent" };
  await assert.rejects(f.c.syncSavedHoldings(f.saved), /persistent_operation_pending/);
  assert.ok(!f.calls.includes("publish"));
  f.w.pending = {
    ...packet,
    context: {
      objectType: "holdings_snapshot",
      ref: f.saved.source.resourceRef,
      sourceEpoch: 3,
      sourceRevision: 4,
    },
  };
  f.w.archiveSupersededPersistentPublication = async (args) => {
    assert.equal(args.expectedOperationId, packet.operationId);
    assert.equal(args.expectedFingerprint, packet.fingerprint);
    assert.equal(args.newerSource.revision, 5);
    assert.equal(args.newerSource.snapshot.encrypted, true);
    f.w.pending = null;
    f.calls.push("preserve prior operation");
    return true;
  };
  assert.equal(await f.c.syncSavedHoldings(f.saved), 1);
  assert.deepEqual(f.calls.slice(-2), ["preserve prior operation", "publish"]);
});

test("a missing latest revision remains recoverable and one unavailable Agent does not stop another", async () => {
  const missing = savedHoldingsHarness();
  missing.c.catalogue = async () => ({ groups: [] });
  await assert.rejects(missing.c.syncSavedHoldings(missing.saved), /source_unavailable/);
  const f = savedHoldingsHarness();
  const second = {
    ...connection,
    provider: "chatgpt",
    clientId: "chatgpt_A",
    connectionId: "connection_B",
  };
  f.summary.connections.push(second);
  f.summary.credentials.push({ ...f.summary.credentials[0], connectionId: second.connectionId });
  f.c.inspectCredential = async (target) => ({
    verified: { status: target === second ? "active" : "expired" },
  });
  const recipients = [];
  f.c.publishResource = async (target) => recipients.push(target);
  await assert.rejects(f.c.syncSavedHoldings(f.saved), /connection_unavailable/);
  assert.deepEqual(recipients, [second]);
});

function savedUserListHarness(kind = "channel_follows") {
  const f = savedHoldingsHarness();
  const { owner, vaultId, revision } = f.saved;
  const item = {
    ref: {
      kind,
      sourceService: "user",
      resourceId: "channels_A",
      incarnation: "channels_incarnation",
    },
    sourceEpoch: 3,
    revision: 5,
    state: "ready",
    snapshotId: null,
  };
  const saved = { owner, vaultId, revision, confirmed: true };
  if (kind === "watchlist") saved.kind = kind;
  f.permission.ref = item.ref;
  f.c.catalogue = async () => ({
    groups: [
      {
        kind: kind === "watchlist" ? "channel_follows" : "watchlist",
        items: [{ ref: null, state: "uninitialized" }],
      },
      { kind, items: [{ ...item }] },
    ],
  });
  const api = f.c.api;
  let response =
    kind === "watchlist"
      ? { items: [], limit: 50, revision: item.revision }
      : channels("LATEST_CHANNEL", item.revision);
  const readPath =
    kind === "watchlist" ? "/api/v1/watchlist?includeRevision=true" : "/api/v1/channel-follows";
  f.c.api = async (service, path, options) => {
    if (service === "user" && path === readPath) {
      f.calls.push(kind === "watchlist" ? "read User watchlist" : "read User follows");
      return response;
    }
    return api(service, path, options);
  };
  f.c.publishResource = Controller.prototype.publishResource;
  f.c.control = () => ({});
  const sources = [];
  f.w.preparePersistentResource = async ({ source }) => {
    sources.push(source);
    return packet;
  };
  f.c.send = async (target, original) => {
    assert.equal(original, packet);
    f.calls.push(target.connectionId);
  };
  return { ...f, saved, item, sources, setResponse: (value) => (response = value) };
}

test("watchlist sync sends the exact current list only to continuing grants", async () => {
  const f = savedUserListHarness("watchlist");
  await assert.rejects(
    f.c.syncSavedWatchlist({ ...f.saved, vaultId: "different_vault" }),
    /verification_failed/,
  );
  assert.deepEqual(f.calls, []);
  for (const patch of [
    { status: "revoked" },
    { versionPolicy: "exact" },
    { sourceEpoch: 2 },
    { ref: { ...f.item.ref, incarnation: "different_incarnation" } },
    { ref: { ...f.item.ref, kind: "channel_follows" } },
  ]) {
    const original = { ...f.permission };
    Object.assign(f.permission, patch);
    assert.equal(await f.c.syncSavedWatchlist(f.saved), 0);
    Object.assign(f.permission, original);
  }
  assert.ok(!f.calls.includes("read User watchlist"));
  f.item.state = "empty";
  assert.equal(await f.c.syncSavedWatchlist(f.saved), 1);
  assert.equal(f.sources[0].kind, "watchlist");
  assert.equal(f.sources[0].response.revision, f.item.revision);
  assert.deepEqual(f.sources[0].response.items, []);
  assert.equal(f.calls.filter((call) => call === "read User watchlist").length, 1);
});

test("watchlist sync rejects a legacy or inconsistent read and preserves an unrelated pending operation", async () => {
  const f = savedUserListHarness("watchlist");
  for (const data of [
    { items: [], limit: 50 },
    { items: [], limit: 50, revision: null },
    { items: [], limit: 50, revision: 4 },
  ]) {
    f.setResponse(data);
    await assert.rejects(f.c.syncSavedWatchlist(f.saved), /source_unavailable/);
  }
  assert.equal(f.sources.length, 0);
  f.setResponse({ items: [], limit: 50, revision: 5 });
  const pending = {
    ...packet,
    context: {
      objectType: "channel_follows_evidence",
      ref: f.item.ref,
      sourceEpoch: f.item.sourceEpoch,
      sourceRevision: 4,
    },
  };
  f.w.pending = pending;
  await assert.rejects(f.c.syncSavedWatchlist(f.saved), /persistent_operation_pending/);
  assert.equal(f.w.pending, pending);
  pending.context.objectType = "watchlist_evidence";
  f.w.archiveSupersededPersistentPublication = async (args) => {
    assert.equal(args.expectedOperationId, pending.operationId);
    assert.equal(args.expectedFingerprint, pending.fingerprint);
    assert.equal(args.newerSource.response.revision, 5);
    f.w.pending = null;
    return true;
  };
  assert.equal(await f.c.syncSavedWatchlist(f.saved), 1);
});

test("saved YouTube follows require current grants and share one exact User read across approved recipients", async () => {
  const f = savedUserListHarness();
  await assert.rejects(
    f.c.syncSavedChannelFollows({ ...f.saved, owner: "different_owner" }),
    /verification_failed/,
  );
  assert.deepEqual(f.calls, []);
  f.permission.versionPolicy = "exact";
  assert.equal(await f.c.syncSavedChannelFollows(f.saved), 0);
  assert.ok(!f.calls.includes("read User follows"));
  f.permission.versionPolicy = "current_and_future";
  const second = { ...connection, provider: "chatgpt", connectionId: "connection_B" };
  f.summary.connections.push(second);
  f.summary.credentials.push({ ...f.summary.credentials[0], connectionId: second.connectionId });
  assert.equal(await f.c.syncSavedChannelFollows(f.saved), 2);
  assert.equal(f.calls.filter((call) => call === "read User follows").length, 1);
  assert.deepEqual(f.calls.slice(-2), [connection.connectionId, second.connectionId]);
  for (const source of f.sources) {
    assert.equal(source.kind, "channel_follows");
    assert.equal(source.revision, 5);
    assert.equal(source.response.revision, 5);
    assert.equal(source.response.items[0].name, "LATEST_CHANNEL");
  }
});

test("a superseded YouTube follows update can recover its own sealed packet, never another source", async () => {
  const f = savedUserListHarness();
  const pending = {
    ...packet,
    context: {
      objectType: "channel_follows_evidence",
      ref: { ...f.item.ref, incarnation: "other_incarnation" },
      sourceEpoch: f.item.sourceEpoch,
      sourceRevision: 4,
    },
  };
  f.w.pending = pending;
  await assert.rejects(f.c.syncSavedChannelFollows(f.saved), /persistent_operation_pending/);
  assert.ok(!f.calls.includes("read User follows"));
  pending.context.ref = f.item.ref;
  f.w.archiveSupersededPersistentPublication = async (args) => {
    assert.equal(args.expectedFingerprint, pending.fingerprint);
    assert.equal(args.expectedOperationId, pending.operationId);
    assert.equal(args.newerSource.kind, "channel_follows");
    assert.equal(args.newerSource.response.revision, 5);
    f.w.pending = null;
    return true;
  };
  assert.equal(await f.c.syncSavedChannelFollows(f.saved), 1);
  assert.equal(f.calls.filter((call) => call === "read User follows").length, 1);
});

test("YouTube follows must still match the catalogue revision and include newly emptied lists", async () => {
  const f = savedUserListHarness();
  f.setResponse(channels("OLDER_CHANNEL", 4));
  await assert.rejects(f.c.syncSavedChannelFollows(f.saved), /source_unavailable/);
  assert.equal(f.sources.length, 0);
  f.setResponse({ revision: 5, items: [], limit: 50 });
  f.item.state = "empty";
  assert.equal(await f.c.syncSavedChannelFollows(f.saved), 1);
  assert.deepEqual(f.sources[0].response.items, []);
});

test("an interrupted YouTube write stays unconfirmed until a cold read sees the committed revision", async () => {
  const f = savedUserListHarness();
  const attempt = { ...f.saved, revision: 6, confirmed: false };
  assert.equal(await f.c.syncSavedChannelFollows(attempt), null);
  assert.ok(!f.calls.includes("read User follows"));
  f.item.revision = 6;
  f.setResponse(channels("AFTER_REOPEN", 6));
  assert.equal(await f.c.syncSavedChannelFollows(attempt), 1);
  assert.equal(f.sources[0].response.revision, 6);
});

test("controller reads resource operation receipts with bounded concurrency and skips confirmed publications", async () => {
  const ops = Array.from({ length: 12 }, (_, i) => `op_${i}`);
  let active = 0;
  let maxActive = 0;
  const gates = [];
  const h = harness(async (_service, path) => {
    if (path.endsWith("/activation-context")) missing();
    if (path.endsWith("/vault_A/connection_A"))
      return {
        identity: {
          vaultId: "vault_A",
          rootKeyId: "r".repeat(43),
          connectionId: "connection_A",
          bindingFingerprint: "b".repeat(64),
        },
      };
    if (path.endsWith("/resource-consent")) return { operations: ops };
    if (path.includes("/resource-operations/")) {
      active++;
      maxActive = Math.max(maxActive, active);
      return new Promise((resolve) => {
        gates.push(() => {
          active--;
          resolve({ operationId: path.split("/").at(-1) });
        });
      });
    }
    throw Error("unexpected:" + path);
  });
  h.w.verifyPersistentPolicy = async ({ receipts }) => {
    assert.deepEqual([...receipts.map((r) => r.operationId)], ops);
    return {
      permissions: [
        {
          status: "active",
          permissionId: "perm_1",
          permissionEpoch: 1,
          sourceEpoch: 1,
          ref: {
            kind: "holdings",
            sourceService: "portfolio",
            resourceId: "holdings_A",
            incarnation: "inc_A",
          },
        },
      ],
    };
  };
  const reading = h.c.context(connection);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(maxActive, 5);
  while (gates.length) {
    while (gates.length) gates.shift()();
    await new Promise((resolve) => setImmediate(resolve));
  }
  const context = await reading;
  assert.equal(context.receipts.length, 12);

  // Confirmed publication skip in approveReviewed
  const item = {
    ref: {
      kind: "holdings",
      sourceService: "portfolio",
      resourceId: "holdings_A",
      incarnation: "inc_A",
    },
    sourceEpoch: 1,
    revision: 3,
    state: "active",
    snapshotId: "snap_3",
  };
  const taskPacket = {
    metadata: {
      taskId: "task_A",
      taskVersion: 1,
      executionEpoch: 1,
      resourceBindings: [{ ref: item.ref, sourceEpoch: 1 }],
    },
  };
  const published = [];
  let confirmedSet = new Set(["snap_3:3"]);
  h.c.context = async () => context;
  h.c.catalogue = async () => ({
    groups: [{ kind: "holdings", items: [item] }],
  });
  h.c.taskAuthority = async () => ({ authority: null });
  h.c.publishResource = async (_conn, _ctx, target) => {
    published.push(target.snapshotId);
  };
  h.c.send = async () => {};
  h.w.preparePersistentConsent = async () => ({ kind: "no_change" });
  h.w.preparePersistentTask = async () => ({ kind: "no_change", authority: { fingerprint: "fp" } });
  h.w.hasConfirmedResourcePublication = (q) => confirmedSet.has(`${q.snapshotId}:${q.revision}`);

  await h.c.approveReviewed(connection, [{ taskId: "task_A", packet: taskPacket }], null, false, {
    beforePublish: async () => {},
  });
  assert.deepEqual(published, []);

  item.revision = 4;
  item.snapshotId = "snap_4";
  await h.c.approveReviewed(connection, [{ taskId: "task_A", packet: taskPacket }], null, false, {
    beforePublish: async () => {},
  });
  assert.deepEqual(published, ["snap_4"]);
});

test("approveTask uses activation-context, reuses packet, skips server-published resources, and batches multi-resource reads", async () => {
  const holdingsRef = {
    kind: "holdings",
    sourceService: "portfolio",
    resourceId: "holding_A",
    incarnation: "inc_A",
  };
  const followsRef = {
    kind: "channel_follows",
    sourceService: "user",
    resourceId: "channel_follows",
    incarnation: "inc_follows",
  };
  const bindings = [
    { ref: holdingsRef, sourceEpoch: 1 },
    { ref: followsRef, sourceEpoch: 2 },
  ];
  const metadata = {
    taskId: "task_A",
    taskVersion: 1,
    executionEpoch: 1,
    envelopeFingerprint: "a".repeat(64),
    resourceBindings: bindings,
  };
  const taskPacket = { metadata };
  const identity = {
    vaultId: "vault_A",
    rootKeyId: "r".repeat(43),
    connectionId: "connection_A",
    bindingFingerprint: "b".repeat(64),
  };
  const holdingsItem = {
    ref: holdingsRef,
    sourceEpoch: 1,
    revision: 1,
    state: "active",
    snapshotId: "snap_1",
  };
  const followsItem = {
    ref: followsRef,
    sourceEpoch: 2,
    revision: 5,
    state: "active",
  };
  const policy = {
    permissions: [
      {
        status: "active",
        permissionId: "perm_h",
        permissionEpoch: 1,
        sourceEpoch: 1,
        ref: holdingsRef,
      },
      {
        status: "active",
        permissionId: "perm_f",
        permissionEpoch: 1,
        sourceEpoch: 2,
        ref: followsRef,
      },
    ],
  };
  const seen = [];
  let catalogueCount = 0;
  let publishedResources = [
    {
      contractVersion: "folioview.agent-workspace.v2.0",
      profile: "folioview.persistent-content.v1",
      publicationId: "pub_h1",
      fingerprint: "c".repeat(64),
      context: {
        vaultId: "vault_A",
        rootKeyId: identity.rootKeyId,
        connectionId: "connection_A",
        bindingFingerprint: identity.bindingFingerprint,
        permissionId: "perm_h",
        permissionEpoch: 1,
        sourceEpoch: 1,
        sourceRevision: 1,
        ref: holdingsRef,
        objectId: "snap_1",
      },
    },
    {
      contractVersion: "folioview.agent-workspace.v2.0",
      profile: "folioview.persistent-content.v1",
      publicationId: "pub_f5",
      fingerprint: "d".repeat(64),
      context: {
        vaultId: "vault_A",
        rootKeyId: identity.rootKeyId,
        connectionId: "connection_A",
        bindingFingerprint: identity.bindingFingerprint,
        permissionId: "perm_f",
        permissionEpoch: 1,
        sourceEpoch: 2,
        sourceRevision: 5,
        ref: followsRef,
        objectId: "channel_follows",
      },
    },
  ];
  const h = harness(async (service, path) => {
    seen.push([service, path]);
    if (path === "/api/v2/persistent-agents/vault_A/connection_A/activation-context")
      return {
        contractVersion: "folioview.agent-workspace.v2.0",
        profile: "folioview.persistent-activation-context.v1",
        identityState: { identity },
        resourceState: { operations: ["op_1"] },
        receipts: [{ operationId: "op_1" }],
        publishedResources,
      };
    if (path === "/api/v2/vaults/current/authority-token") return { token: "auth_tok" };
    if (path.endsWith("/authority-sync")) return {};
    if (path.endsWith("/snapshots/snap_1"))
      return {
        contractVersion: "folioview.agent-workspace.v2.0",
        holdings: [],
        snapshotId: "snap_1",
        revision: 1,
      };
    if (path === "/api/v1/channel-follows")
      return {
        items: [],
        limit: 50,
        revision: 5,
      };
    if (path.endsWith("/publications") || path.endsWith("/resource-publications"))
      return { fingerprint: "a".repeat(64) };
    throw Error("unexpected:" + service + ":" + path);
  });
  h.c.catalogue = async () => {
    catalogueCount++;
    return {
      groups: [
        { kind: "holdings", items: [holdingsItem] },
        { kind: "channel_follows", items: [followsItem] },
      ],
    };
  };
  h.w.pending = null;
  h.w.verifyTaskCenterState = async (v) => v;
  h.w.verifyPersistentPolicy = async () => policy;
  h.w.preparePersistentConsent = async () => ({ kind: "no_change" });
  h.w.preparePersistentTask = async () => ({
    kind: "publication",
    connectionId: "connection_A",
    operationId: "pub_task_1",
    body: { envelope: {} },
    fingerprint: "a".repeat(64),
  });
  h.w.preparePersistentResource = async ({ source }) => ({
    kind: "publication",
    connectionId: "connection_A",
    operationId: "pub_" + source.kind,
    context: {
      ref: source.ref,
      sourceEpoch: source.sourceEpoch,
      sourceRevision: source.revision,
    },
    body: { envelope: {} },
    fingerprint: "a".repeat(64),
  });

  // 1. Pre-published resources from server activation-context skip all source reads & resource uploads;
  // passing options.packet skips GET /api/v2/tasks/task_A.
  await h.c.approveTask(connection, metadata, {
    state: { taskId: "task_A", rules: { definition: {} }, assignments: [] },
    packet: taskPacket,
    previous: {
      contractVersion: "folioview.agent-workspace.v2.0",
      profile: "folioview.persistent-content.v1",
      authority: null,
      envelope: null,
    },
    beforePublish: async () => {},
  });
  assert.equal(
    seen.some(([, p]) => p.includes("/api/v2/tasks/")),
    false,
  );
  assert.equal(
    seen.some(([, p]) => p.endsWith("/resource-publications")),
    false,
  );
  assert.equal(catalogueCount, 1);

  // 2. When 2 resources are unconfirmed, source reads run and share ONE after-catalogue check.
  seen.length = 0;
  catalogueCount = 0;
  publishedResources = [];
  await h.c.approveTask(connection, metadata, {
    state: { taskId: "task_A", rules: { definition: {} }, assignments: [] },
    packet: taskPacket,
    previous: {
      contractVersion: "folioview.agent-workspace.v2.0",
      profile: "folioview.persistent-content.v1",
      authority: null,
      envelope: null,
    },
    beforePublish: async () => {},
  });
  assert.equal(catalogueCount, 2, "initial catalogue + single shared post-read catalogue");
  assert.equal(seen.filter(([, p]) => p.endsWith("/resource-publications")).length, 2);
});

test("activateTaskBatch batches activation-contexts/query and activate-batch while preserving fallbacks", async () => {
  const seen = [];
  let batchStatus = 200;
  let prepareSize = 1024;
  let postCount = 0;
  let catalogueCalled = 0;
  const watchlistRef = {
    kind: "watchlist",
    sourceService: "user",
    resourceId: "default_watchlist",
    incarnation: 1,
  };
  const selected = {
    contractVersion: "folioview.agent-workspace.v2.0",
    vaultId: "vault_A",
    taskId: "task_A",
    taskVersion: 1,
    executionEpoch: 1,
    status: "active",
    resourceBindings: [{ ref: watchlistRef, sourceEpoch: 1 }],
    objectRevision: 1,
    deliveryRevision: 1,
    envelopeFingerprint: "a".repeat(64),
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  };
  const h = harness(async (service, path, options = {}) => {
    seen.push([service, path, options.method ?? "GET"]);
    if (path.endsWith("/activation-contexts/query")) {
      if (batchStatus === 404) throw new ErrorType("not_found");
      return {
        contractVersion: "folioview.agent-workspace.v2.0",
        profile: "folioview.persistent-activation-context-batch.v1",
        items: ["muse", "chatgpt", "claude", "gemini"].map((p) => ({
          provider: p,
          connectionId: `conn_${p}`,
          slot: { currentCredential: { connectionId: `conn_${p}`, clientId: `cli_${p}` } },
          identityState: {
            identity: {
              vaultId: "vault_A",
              rootKeyId: "rk_1",
              connectionId: `conn_${p}`,
              bindingFingerprint: "b".repeat(64),
            },
          },
          resourceState: { consent: { permissions: [] } },
          receipts: [],
          publishedResources: [],
        })),
      };
    }
    if (path === "/api/v1/watchlist") {
      return { items: [], limit: 50 };
    }
    if (path.endsWith("/activate-batch")) {
      postCount++;
      if (batchStatus === 404) throw new ErrorType("not_found");
      return {
        contractVersion: "folioview.agent-workspace.v2.0",
        profile: "folioview.task-center-batch-activation.v1",
        rulesReceipt: {},
        removedAssignmentReceipts: [],
        providerReceipts: [],
        detail: { state: { taskId: "task_A" }, manual: { items: [] }, readiness: { items: [] } },
      };
    }
    throw new Error("unexpected_call:" + path);
  });
  h.c.catalogue = async () => {
    catalogueCalled++;
    throw new Error("should_not_fetch_catalogue");
  };
  h.w.prepareTaskCenterBatchActivation = async () => ({
    operationId: "batch_op_00000000000000000001",
    body: { padding: "x".repeat(prepareSize) },
  });

  const input = {
    selected,
    packet: { metadata: selected },
    catalogueOptions: [
      {
        kind: "watchlist",
        state: "ready",
        ref: watchlistRef,
        binding: { ref: watchlistRef, sourceEpoch: 1 },
        revision: 3,
      },
    ],
    state: { taskId: "task_A", rules: null, assignments: [] },
    updateRules: true,
    setRules: null,
    removeAssignments: [],
    providers: ["muse", "chatgpt", "claude", "gemini"].map((p) => ({
      provider: p,
      connection: {
        connectionId: `conn_${p}`,
        clientId: `cli_${p}`,
        vaultId: "vault_A",
        provider: p,
        status: "active",
        accountState: "connected",
        linkedAt: 1000,
      },
      slot: null,
      executionRoute: "mcp",
      modelId: null,
      multiTrack: false,
      includeModel: false,
      allowReassign: false,
      serverSealedAgentKeysAction: null,
    })),
  };

  // 1. Happy path reuses caller catalogueOptions and fetches watchlist once across all 4 providers.
  const ok = await h.c.activateTaskBatch(input);
  assert.equal(ok.fallback, null);
  assert.equal(catalogueCalled, 0);
  assert.equal(seen.filter(([, p]) => p === "/api/v1/watchlist").length, 1);
  assert.equal(seen.filter(([, p]) => p.endsWith("/activation-contexts/query")).length, 1);
  assert.equal(postCount, 1);

  // 2. Oversized batch payload falls back gracefully before HTTP POST.
  prepareSize = 1_600_000;
  postCount = 0;
  const big = await h.c.activateTaskBatch(input);
  assert.equal(big.fallback, "payload_too_large");
  assert.equal(postCount, 0);

  // 3. Backend 404 returns fallback="unsupported".
  prepareSize = 1024;
  batchStatus = 404;
  const legacy = await h.c.activateTaskBatch(input);
  assert.equal(legacy.fallback, "unsupported");
});

test("activateTaskBatch overlaps cold operation reads with activation-contexts/query and caches task authorities across warm retries", async () => {
  const events = [];
  let releaseContext;
  const contextGate = new Promise((resolve) => {
    releaseContext = resolve;
  });
  let released = false;
  const h = harness(async (_service, path, options = {}) => {
    events.push(`${options.method ?? "GET"} ${path}`);
    if (path.includes("/operations/")) {
      return { envelope: { mockEnvelope: path } };
    }
    if (path.endsWith("/activation-contexts/query")) {
      if (!released) {
        released = true;
        await contextGate;
      }
      return {
        contractVersion: "folioview.agent-workspace.v2.0",
        profile: "folioview.persistent-activation-context-batch.v1",
        items: ["muse", "chatgpt"].map((p) => ({
          provider: p,
          connectionId: `conn_${p}`,
          slot: { currentCredential: { connectionId: `conn_${p}`, clientId: `cli_${p}` } },
          identityState: {
            identity: {
              vaultId: "vault_A",
              rootKeyId: "rk_1",
              connectionId: `conn_${p}`,
              bindingFingerprint: "b".repeat(64),
            },
          },
          resourceState: { consent: { permissions: [] } },
          receipts: [],
          publishedResources: [],
        })),
      };
    }
    if (path.endsWith("/activate-batch")) {
      return {
        contractVersion: "folioview.agent-workspace.v2.0",
        profile: "folioview.task-center-batch-activation.v1",
        rulesReceipt: {},
        removedAssignmentReceipts: [],
        providerReceipts: [],
        detail: { state: { taskId: "task_A" }, manual: { items: [] }, readiness: { items: [] } },
      };
    }
    throw new Error("unexpected_call:" + path);
  });

  h.w.prepareTaskCenterBatchActivation = async (args) => {
    const authPubs = Object.fromEntries(
      args.providers.map((p) => [p.connectionId, p.authority?.envelope ?? null]),
    );
    return {
      operationId: "batch_op_00000000000000000002",
      body: {
        authPubs,
        providers: args.providers.map((p) => ({
          connectionId: p.connectionId,
          publications: [
            {
              kind: "task",
              operationId: `pub_next_${p.provider}`,
              carrier: { nextCarrierFor: p.provider },
            },
          ],
        })),
      },
    };
  };

  const makeState = (suffix) => ({
    taskId: "task_A",
    rules: { definition: { taskVersion: 1, executionEpoch: 1 } },
    assignments: ["muse", "chatgpt"].map((p) => ({
      assignment: {
        assignmentId: `assign_${p}`,
        provider: p,
        credential: { connectionId: `conn_${p}` },
      },
      authority: { publicationId: `pub_${suffix}_${p}` },
    })),
  });
  const providers = ["muse", "chatgpt"].map((p) => ({
    provider: p,
    connection: {
      connectionId: `conn_${p}`,
      clientId: `cli_${p}`,
      vaultId: "vault_A",
      provider: p,
      status: "active",
      accountState: "connected",
      linkedAt: 1000,
    },
    slot: null,
    executionRoute: "mcp",
    modelId: null,
    multiTrack: false,
    includeModel: false,
    allowReassign: false,
    serverSealedAgentKeysAction: null,
  }));
  const selected = {
    contractVersion: "folioview.agent-workspace.v2.0",
    vaultId: "vault_A",
    taskId: "task_A",
    taskVersion: 1,
    executionEpoch: 1,
    status: "active",
    resourceBindings: [],
    objectRevision: 1,
    deliveryRevision: 1,
    envelopeFingerprint: "a".repeat(64),
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  };

  // Cold run starts GET /operations/... before activation-contexts/query resolves.
  const firstRun = h.c.activateTaskBatch({
    selected,
    packet: { metadata: selected },
    catalogueOptions: [],
    state: makeState("cold"),
    updateRules: true,
    setRules: null,
    removeAssignments: [],
    providers,
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(
    events.filter((entry) =>
      entry.startsWith("GET /api/v2/persistent-content/vault_A/connections/"),
    ).length,
    2,
  );
  releaseContext();
  const coldRes = await firstRun;
  assert.equal(coldRes.fallback, null);

  // Warm edit targeting publicationIds just published by activate-batch issues 0 GET /operations/... calls.
  events.length = 0;
  const warmRes = await h.c.activateTaskBatch({
    selected,
    packet: { metadata: selected },
    catalogueOptions: [],
    state: makeState("next"),
    updateRules: true,
    setRules: null,
    removeAssignments: [],
    providers,
  });
  assert.equal(warmRes.fallback, null);
  assert.deepEqual(events, [
    "POST /api/v3/provider-connections/vault_A/activation-contexts/query",
    "POST /api/v3/task-center/vault_A/tasks/task_A/activate-batch",
  ]);
});
