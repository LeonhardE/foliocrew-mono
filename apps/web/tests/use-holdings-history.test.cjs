const assert = require("node:assert/strict");
const test = require("node:test");
const { compile } = require("./resource-library-helpers.cjs");
const { hooks } = require("./resource-ui-harness.cjs");
const factsApi = compile("../lib/holdings-facts.ts");
const historyApi = require("./holdings-history-helpers.cjs");

const CONTRACT = historyApi.CONTRACT;
const SOURCE_A = {
  resourceRef: {
    kind: "holdings",
    sourceService: "portfolio",
    resourceId: "source_A",
    incarnation: "inc_A",
  },
  sourceEpoch: 1,
};
const SOURCE_B = {
  resourceRef: {
    kind: "holdings",
    sourceService: "portfolio",
    resourceId: "source_B",
    incarnation: "inc_B",
  },
  sourceEpoch: 1,
};

function makeReceipt(revision, sourceId = "source_A") {
  return {
    contractVersion: CONTRACT,
    vaultId: "vault_A",
    resourceRef: {
      kind: "holdings",
      sourceService: "portfolio",
      resourceId: sourceId,
      incarnation: sourceId === "source_A" ? "inc_A" : "inc_B",
    },
    snapshotId: `snapshot_${revision}`,
    revision,
    sourceEpoch: 1,
    stableOperationId: "synthetic_operation_000001",
    envelopeFingerprint: String(revision).repeat(64).slice(0, 64),
    snapshotPath: `/api/v2/holdings/sources/${sourceId}/snapshots/snapshot_${revision}`,
    storedAt: `2026-12-08T12:0${revision}:00Z`,
  };
}

function makeItem(revision, sourceId = "source_A") {
  const {
    contractVersion: _,
    vaultId: _v,
    resourceRef: _r,
    ...item
  } = makeReceipt(revision, sourceId);
  return item;
}

function makeFacts(revision, qty, prevRef) {
  const edited = factsApi.editHoldings({
    content: null,
    base: null,
    snapshotId: `snapshot_${revision}`,
    at: `2026-12-08T12:0${revision}:00Z`,
    newAccount: { accountId: "acct_1", displayName: "TFSA" },
    edit: {
      accountId: "acct_1",
      assetId: null,
      instrument: {
        symbol: "AAPL",
        market: "XNAS",
        currency: "USD",
        name: "Apple Inc.",
        assetType: "stock",
      },
      quantity: String(qty),
      unitCost: "100",
    },
  });
  return factsApi.bindFacts(edited, revision, prevRef);
}

async function settle(renderFn) {
  for (let i = 0; i < 30; i++) {
    await new Promise((resolve) => setTimeout(resolve, 1));
    renderFn();
  }
}

test("useHoldingsHistory fetches bounded pages, diffs across page boundary, seeds workspace.content, and degrades per-entry errors", async () => {
  const h = hooks();
  const calls = [];
  const snapshots = {
    snapshot_1: makeFacts(1, 10, null),
    snapshot_2: makeFacts(2, 20, { snapshotId: "snapshot_1", sourceRevision: 1 }),
    snapshot_3: makeFacts(3, 30, { snapshotId: "snapshot_2", sourceRevision: 2 }),
    snapshot_4: makeFacts(4, 40, { snapshotId: "snapshot_3", sourceRevision: 3 }),
  };
  snapshots.snapshot_1.data.editKind = "manual";

  let authState = {
    status: "authenticated",
    sessionKey: "owner_A",
    requestPrivate: async (service, path, sessionKey, options = {}) => {
      calls.push({ service, path, sessionKey, body: options.json ?? null });
      if (path === "/api/v3/holdings/sources/source_A/history/query") {
        const { beforeRevision, limit } = options.json;
        assert.equal(limit, 3); // pageSize (2) + 1
        const all = [makeItem(4), makeItem(3), makeItem(2), makeItem(1)];
        const filtered =
          beforeRevision === null ? all : all.filter((i) => i.revision < beforeRevision);
        const slice = filtered.slice(0, limit);
        const last = slice.at(-1);
        return Response.json({
          contractVersion: CONTRACT,
          profile: historyApi.HOLDINGS_HISTORY_PROFILE,
          vaultId: "vault_A",
          sourceId: "source_A",
          resourceRef: SOURCE_A.resourceRef,
          currentRevision: 4,
          items: slice,
          nextBeforeRevision:
            slice.length === limit && last && last.revision > 1 ? last.revision : null,
        });
      }
      if (path === "/api/v3/holdings/sources/source_B/history/query") {
        return Response.json({
          contractVersion: CONTRACT,
          profile: historyApi.HOLDINGS_HISTORY_PROFILE,
          vaultId: "vault_A",
          sourceId: "source_B",
          resourceRef: SOURCE_B.resourceRef,
          currentRevision: 0,
          items: [],
          nextBeforeRevision: null,
        });
      }
      const match = path.match(/\/snapshots\/(snapshot_\d+)$/);
      if (match) {
        const revision = Number(match[1].split("_")[1]);
        return Response.json({
          contractVersion: CONTRACT,
          carrier: { contractVersion: CONTRACT, signedObject: { synthetic: match[1] } },
          keyProofs: { checkpoint: {}, certificates: [] },
          receipt: makeReceipt(revision),
        });
      }
      return new Response("not found", { status: 404 });
    },
  };

  let failRev1 = false;
  let workspaceState = {
    owner: "owner_A",
    phase: "unlocked",
    needsDeviceApproval: false,
    vault: { vaultId: "vault_A", rootKeyId: "root_A" },
    vaultGeneration: 1,
    sources: [SOURCE_A, SOURCE_B],
    selectedSourceId: "source_A",
    newSource: false,
    content: snapshots.snapshot_4, // already unlocked in workspace
    openHoldingsSnapshot: async (stored) => {
      const snapId = stored.receipt.snapshotId;
      if (failRev1 && snapId === "snapshot_1") {
        const err = new Error("missing_key");
        err.code = "missing_key";
        throw err;
      }
      return snapshots[snapId];
    },
  };
  let active = true;

  const useHoldingsHistoryMod = compile(
    "../components/useHoldingsHistory.ts",
    {
      react: h.react,
      "@/components/AuthProvider": { useAuth: () => authState },
      "@/lib/holdings-history": historyApi,
    },
    { AbortController },
  );

  let model;
  const render = () => {
    model = h.render(() => useHoldingsHistoryMod.useHoldingsHistory(workspaceState, active, 2));
    return model;
  };

  render();
  await settle(render);

  // Page 1 shows rev 4 & rev 3; boundary baseline rev 2 was also fetched/decrypted so rev 3 has a diff.
  // snapshot_4 was seeded from workspace.content without a network GET!
  assert.equal(model.entries.length, 2);
  assert.equal(model.hasMore, true);
  assert.equal(model.entries[0].meta.revision, 4);
  assert.equal(model.entries[0].actionKind, "position_edit");
  assert.equal(model.entries[0].changes[0].before.quantity, "30");
  assert.equal(model.entries[0].changes[0].after.quantity, "40");
  assert.equal(model.entries[1].meta.revision, 3);
  assert.equal(model.entries[1].changes[0].before.quantity, "20");
  assert.equal(model.entries[1].changes[0].after.quantity, "30");
  assert.equal(
    calls.some((c) => c.path.endsWith("/snapshots/snapshot_4")),
    false,
  );
  assert.equal(
    calls.some((c) => c.path.endsWith("/snapshots/snapshot_2")),
    true,
  );

  // loadMore fetches beforeRevision = 3 -> gets [rev 2, rev 1], reusing cached snapshot_2!
  const beforeCalls = calls.length;
  failRev1 = true;
  await model.loadMore();
  await settle(render);

  assert.equal(model.entries.length, 4);
  assert.equal(model.hasMore, false);
  const newSnapshotGets = calls
    .slice(beforeCalls)
    .filter((c) => c.path.includes("/snapshots/"))
    .map((c) => c.path);
  assert.deepEqual(newSnapshotGets, ["/api/v2/holdings/sources/source_A/snapshots/snapshot_1"]);

  // rev 2 is ready, marked baselineMissing because rev 1 failed with missing_key; rev 1 is undecryptable.
  assert.equal(model.entries[2].status, "ready");
  assert.equal(model.entries[2].baselineMissing, true);
  assert.equal(model.entries[2].changes, null);
  assert.equal(model.entries[3].status, "undecryptable");
  assert.equal(model.entries[3].errorCode, "missing_key");

  // Switching source clears entries & queries source_B (empty source).
  workspaceState = { ...workspaceState, selectedSourceId: "source_B", content: null };
  render();
  assert.equal(model.entries.length, 0);
  await settle(render);
  assert.equal(model.currentRevision, 0);
  assert.equal(model.entries.length, 0);

  // Locking clears scope and leaves empty state without extra queries.
  const callsBeforeLock = calls.length;
  workspaceState = { ...workspaceState, phase: "locked", vault: null };
  render();
  await settle(render);
  assert.equal(calls.length, callsBeforeLock);
  assert.equal(model.entries.length, 0);

  h.close();
});

test("useHoldingsHistory loads encrypted notes, tolerates note-query failures, and saves/clears notes", async () => {
  const h = hooks();
  const carrierOk = { protected: "cHJvdA", payload: "cGF5", signature: "c2ln" };
  let failNotesQuery = false;
  let storedNote = {
    snapshotId: "snapshot_1",
    revision: 1,
    sourceEpoch: 1,
    noteCarrier: carrierOk,
    updatedAt: "2026-12-08T12:00:00Z",
  };
  const putCalls = [];

  const authState = {
    status: "authenticated",
    sessionKey: "owner_A",
    requestPrivate: async (_service, path, _sessionKey, options = {}) => {
      if (path === "/api/v3/holdings/sources/source_A/history/query") {
        return Response.json({
          contractVersion: CONTRACT,
          profile: historyApi.HOLDINGS_HISTORY_PROFILE,
          vaultId: "vault_A",
          sourceId: "source_A",
          resourceRef: SOURCE_A.resourceRef,
          currentRevision: 1,
          items: [makeItem(1)],
          nextBeforeRevision: null,
        });
      }
      if (path === "/api/v3/holdings/sources/source_A/notes/query") {
        if (failNotesQuery)
          return Response.json({ error: { code: "request_failed" } }, { status: 500 });
        return Response.json({
          contractVersion: CONTRACT,
          profile: historyApi.HOLDINGS_NOTES_LIST_PROFILE,
          vaultId: "vault_A",
          sourceId: "source_A",
          resourceRef: SOURCE_A.resourceRef,
          items: storedNote ? [storedNote] : [],
        });
      }
      if (path === "/api/v3/holdings/sources/source_A/snapshots/snapshot_1/note") {
        putCalls.push(options.json);
        storedNote = options.json.noteCarrier
          ? {
              snapshotId: "snapshot_1",
              revision: 1,
              sourceEpoch: 1,
              noteCarrier: options.json.noteCarrier,
              updatedAt: "2026-12-08T12:10:00Z",
            }
          : null;
        return Response.json({
          contractVersion: CONTRACT,
          profile: historyApi.HOLDINGS_NOTE_PROFILE,
          vaultId: "vault_A",
          sourceId: "source_A",
          resourceRef: SOURCE_A.resourceRef,
          snapshotId: "snapshot_1",
          revision: 1,
          sourceEpoch: 1,
          noteCarrier: options.json.noteCarrier,
          updatedAt: options.json.noteCarrier ? "2026-12-08T12:10:00Z" : null,
        });
      }
      return new Response("not found", { status: 404 });
    },
  };

  const snap1 = makeFacts(1, 10, null);
  const workspaceState = {
    owner: "owner_A",
    phase: "unlocked",
    needsDeviceApproval: false,
    vault: { vaultId: "vault_A", rootKeyId: "root_A" },
    vaultGeneration: 1,
    sources: [SOURCE_A],
    selectedSourceId: "source_A",
    newSource: false,
    content: snap1,
    openHoldingsSnapshot: async () => snap1,
    openSnapshotNotes: async ({ items }) =>
      items.map((item) => ({
        snapshotId: item.snapshotId,
        status: "ready",
        note: "Initial note",
        updatedAt: item.updatedAt,
        errorCode: null,
      })),
    sealSnapshotNote: async () => ({ noteCarrier: carrierOk }),
  };

  const useHoldingsHistoryMod = compile(
    "../components/useHoldingsHistory.ts",
    {
      react: h.react,
      "@/components/AuthProvider": { useAuth: () => authState },
      "@/lib/holdings-history": historyApi,
    },
    { AbortController },
  );

  let model;
  const render = () => {
    model = h.render(() => useHoldingsHistoryMod.useHoldingsHistory(workspaceState, true, 10));
    return model;
  };

  render();
  await settle(render);
  assert.equal(model.entries.length, 1);
  assert.deepEqual(
    { ...model.notes.snapshot_1 },
    {
      status: "ready",
      note: "Initial note",
      updatedAt: "2026-12-08T12:00:00Z",
      errorCode: null,
    },
  );

  // Save updated note -> updates local state immediately.
  const updated = await model.saveNote(model.entries[0].meta, "Updated note");
  render();
  assert.equal(updated.ok, true);
  assert.equal(putCalls.length, 1);
  assert.deepEqual(putCalls[0].noteCarrier, carrierOk);
  assert.equal(model.notes.snapshot_1.note, "Updated note");

  // Invalid note text -> rejected locally without network call.
  const invalid = await model.saveNote(model.entries[0].meta, "a".repeat(281));
  assert.deepEqual({ ...invalid }, { ok: false, errorCode: "invalid_note" });
  assert.equal(putCalls.length, 1);

  // Clear note -> sends noteCarrier: null and clears state.
  const cleared = await model.saveNote(model.entries[0].meta, null);
  render();
  assert.equal(cleared.ok, true);
  assert.equal(putCalls[1].noteCarrier, null);
  assert.equal(model.notes.snapshot_1.note, null);

  // Reloading when notes/query fails -> history entries stay ready and note shows error state.
  failNotesQuery = true;
  await model.reload();
  await settle(render);
  assert.equal(model.error, "");
  assert.equal(model.entries.length, 1);
  assert.equal(model.notes.snapshot_1.status, "error");

  h.close();
});
