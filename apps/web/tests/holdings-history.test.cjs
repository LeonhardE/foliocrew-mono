const assert = require("node:assert/strict");
const test = require("node:test");
const factsApi = require("./resource-library-helpers.cjs").compile("../lib/holdings-facts.ts");
const historyApi = require("./holdings-history-helpers.cjs");

const CONTRACT = historyApi.CONTRACT;
const SOURCE = "holdings_A";
const VAULT = "vault_A";
const OPERATION = "synthetic_operation_000001";
const RESOURCE_REF = {
  kind: "holdings",
  sourceService: "portfolio",
  resourceId: SOURCE,
  incarnation: "inc_A",
};

function receiptItem(revision, patch = {}) {
  return {
    snapshotId: `snapshot_${revision}`,
    revision,
    sourceEpoch: 1,
    stableOperationId: OPERATION,
    envelopeFingerprint: String(revision).repeat(64).slice(0, 64),
    snapshotPath: `/api/v2/holdings/sources/${SOURCE}/snapshots/snapshot_${revision}`,
    storedAt: `2026-12-08T12:0${revision}:00Z`,
    ...patch,
  };
}

function pagePayload(items, patch = {}) {
  return {
    contractVersion: CONTRACT,
    profile: historyApi.HOLDINGS_HISTORY_PROFILE,
    vaultId: VAULT,
    sourceId: SOURCE,
    resourceRef: RESOURCE_REF,
    currentRevision: items[0]?.revision ?? 0,
    items,
    nextBeforeRevision: null,
    ...patch,
  };
}

function manualSnapshot(revision, prevRef, quantity = "10", cash = null) {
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
      quantity,
      unitCost: "100",
    },
  });
  let result = edited;
  if (cash !== null) {
    result = factsApi.editCash({
      content: result,
      base: { snapshotId: `snapshot_${revision}`, sourceRevision: revision },
      snapshotId: `snapshot_${revision}`,
      at: `2026-12-08T12:0${revision}:00Z`,
      edit: { accountId: "acct_1", balances: [{ currency: "USD", cashBalance: cash }] },
    });
  }
  return factsApi.bindFacts(result, revision, prevRef);
}

test("holdingsHistoryRequest and parseHoldingsHistoryPage enforce closed contracts", () => {
  assert.equal(
    historyApi.holdingsHistoryRequest({
      contractVersion: CONTRACT,
      beforeRevision: null,
      limit: 10,
    }),
    true,
  );
  assert.equal(
    historyApi.holdingsHistoryRequest({ contractVersion: CONTRACT, beforeRevision: 5, limit: 20 }),
    true,
  );
  for (const bad of [
    null,
    {},
    { contractVersion: "wrong", beforeRevision: null, limit: 10 },
    { contractVersion: CONTRACT, beforeRevision: 0, limit: 10 },
    { contractVersion: CONTRACT, beforeRevision: 1.5, limit: 10 },
    { contractVersion: CONTRACT, beforeRevision: null, limit: 0 },
    { contractVersion: CONTRACT, beforeRevision: null, limit: 21 },
    { contractVersion: CONTRACT, beforeRevision: null, limit: 10, extra: 1 },
  ]) {
    assert.equal(historyApi.holdingsHistoryRequest(bad), false);
  }

  const parsed = historyApi.parseHoldingsHistoryPage(
    pagePayload([receiptItem(3), receiptItem(2)], { currentRevision: 3, nextBeforeRevision: 2 }),
    {
      sourceId: SOURCE,
      vaultId: VAULT,
      resourceRef: RESOURCE_REF,
      beforeRevision: null,
      limit: 2,
    },
  );
  assert.equal(parsed.items.length, 2);
  assert.equal(parsed.nextBeforeRevision, 2);

  const empty = historyApi.parseHoldingsHistoryPage(
    pagePayload([], { currentRevision: 0, nextBeforeRevision: null }),
    { sourceId: SOURCE, beforeRevision: null, limit: 10 },
  );
  assert.deepEqual(empty.items, []);

  for (const mutate of [
    (p) => (p.profile = "wrong"),
    (p) => (p.sourceId = "other"),
    (p) => (p.items = [receiptItem(2)]), // head mismatch when beforeRevision is null
    (p) => (p.items = [receiptItem(2), receiptItem(3)]), // non-descending
    (p) => (p.items[0].envelopeFingerprint = "bad"),
    (p) => (p.items[0].snapshotPath = "/api/v2/holdings/sources/other/snapshots/snapshot_3"),
    (p) => (p.items[0].carrierJson = "SECRET"),
    (p) => (p.nextBeforeRevision = 1), // not matching last item or <= 1
    (p) => (p.items = [receiptItem(3), receiptItem(2), receiptItem(1)]), // exceeds limit 2
  ]) {
    const broken = pagePayload([receiptItem(3), receiptItem(2)], {
      currentRevision: 3,
      nextBeforeRevision: 2,
    });
    mutate(broken);
    assert.throws(
      () =>
        historyApi.parseHoldingsHistoryPage(broken, {
          sourceId: SOURCE,
          vaultId: VAULT,
          resourceRef: RESOURCE_REF,
          beforeRevision: null,
          limit: 2,
        }),
      /invalid_response/,
    );
  }
});

test("classifyHoldingsRevision distinguishes all edit kinds accurately", () => {
  const rev1Manual = manualSnapshot(1, null, "10", null);
  rev1Manual.data.editKind = "manual";
  assert.equal(historyApi.classifyHoldingsRevision(rev1Manual, null, []), "initial_manual");

  const rev1Import = structuredClone(rev1Manual);
  rev1Import.data.editKind = "import";
  assert.equal(historyApi.classifyHoldingsRevision(rev1Import, null, []), "initial_import");

  const rev2Replace = structuredClone(rev1Import);
  rev2Replace.data.snapshotId = "snapshot_2";
  assert.equal(historyApi.classifyHoldingsRevision(rev2Replace, rev1Import, []), "csv_replace");

  const rev2Cash = factsApi.editCash({
    content: rev1Manual,
    base: { snapshotId: "snapshot_1", sourceRevision: 1 },
    snapshotId: "snapshot_2",
    at: "2026-12-08T12:02:00Z",
    edit: { accountId: "acct_1", balances: [{ currency: "USD", cashBalance: "500" }] },
  });
  const cashChanges = factsApi.holdingsChanges(rev1Manual, rev2Cash);
  assert.equal(historyApi.classifyHoldingsRevision(rev2Cash, rev1Manual, cashChanges), "cash_edit");

  const rev3Pos = factsApi.editHoldings({
    content: rev2Cash,
    base: { snapshotId: "snapshot_2", sourceRevision: 2 },
    snapshotId: "snapshot_3",
    at: "2026-12-08T12:03:00Z",
    edit: {
      accountId: "acct_1",
      assetId: rev2Cash.data.accounts[0].positions[0].assetId,
      instrument: null,
      quantity: "15",
      unitCost: "100",
    },
  });
  const posChanges = factsApi.holdingsChanges(rev2Cash, rev3Pos);
  assert.equal(historyApi.classifyHoldingsRevision(rev3Pos, rev2Cash, posChanges), "position_edit");

  assert.equal(
    historyApi.classifyHoldingsRevision(rev3Pos, rev2Cash, [...posChanges, ...cashChanges]),
    "mixed_edit",
  );
  assert.equal(historyApi.classifyHoldingsRevision(rev3Pos, rev3Pos, []), "no_content_change");

  const rev4Merge = structuredClone(rev3Pos);
  rev4Merge.data.editKind = "edit";
  rev4Merge.data.reportDate = "2026-12-08";
  assert.equal(historyApi.classifyHoldingsRevision(rev4Merge, rev3Pos, posChanges), "csv_merge");
});

test("buildHoldingsHistoryEntry, verifyHistoryLink, summarizeHoldingsChanges, and mapConcurrent", async () => {
  const meta1 = receiptItem(1);
  const meta2 = receiptItem(2);
  const meta3 = receiptItem(3);
  const snap1 = manualSnapshot(1, null, "10");
  snap1.data.editKind = "manual";
  const snap2 = manualSnapshot(2, { snapshotId: "snapshot_1", sourceRevision: 1 }, "15", "200");
  const snap3Mismatch = manualSnapshot(
    3,
    { snapshotId: "other_snap", sourceRevision: 2 },
    "20",
    "200",
  );

  const entry1 = historyApi.buildHoldingsHistoryEntry({
    meta: meta1,
    snapshot: snap1,
    prevMeta: null,
    prevSnapshot: null,
  });
  assert.equal(entry1.status, "ready");
  assert.equal(entry1.actionKind, "initial_manual");
  assert.equal(entry1.chainStatus, "initial");
  assert.equal(entry1.changes.length, 1);

  const entry2 = historyApi.buildHoldingsHistoryEntry({
    meta: meta2,
    snapshot: snap2,
    prevMeta: meta1,
    prevSnapshot: snap1,
  });
  assert.equal(entry2.status, "ready");
  assert.equal(entry2.actionKind, "mixed_edit");
  assert.equal(entry2.chainStatus, "verified");
  assert.deepEqual(
    { ...historyApi.summarizeHoldingsChanges(entry2.changes) },
    {
      added: 1,
      changed: 1,
      removed: 0,
      positions: 1,
      cash: 1,
    },
  );

  const entry3Mismatch = historyApi.buildHoldingsHistoryEntry({
    meta: meta3,
    snapshot: snap3Mismatch,
    prevMeta: meta2,
    prevSnapshot: null,
    prevErrorCode: "missing_key",
  });
  assert.equal(entry3Mismatch.status, "ready");
  assert.equal(entry3Mismatch.chainStatus, "mismatch");
  assert.equal(entry3Mismatch.baselineMissing, true);
  assert.equal(entry3Mismatch.changes, null);

  const entryUndecryptable = historyApi.buildHoldingsHistoryEntry({
    meta: meta2,
    snapshot: null,
    errorCode: "missing_key",
    prevMeta: meta1,
    prevSnapshot: snap1,
  });
  assert.equal(entryUndecryptable.status, "undecryptable");

  const legacy = {
    state: "ready",
    coverage: { state: "complete", issues: [] },
    sourceAsOf: null,
    fetchedAt: "2026-11-01T00:00:00Z",
    freshness: "unknown",
    data: {
      kind: "holdings",
      snapshotId: "snapshot_1",
      excludedAssets: [],
      accounts: [],
    },
  };
  assert.equal(historyApi.verifyHistoryLink(legacy, 2, meta1), "legacy_boundary");

  let active = 0;
  let maxSeen = 0;
  const output = await historyApi.mapConcurrent([1, 2, 3, 4, 5, 6], 2, async (n) => {
    active++;
    maxSeen = Math.max(maxSeen, active);
    await new Promise((resolve) => setTimeout(resolve, 2));
    active--;
    return n * 10;
  });
  assert.deepEqual([...output], [10, 20, 30, 40, 50, 60]);
  assert.ok(maxSeen <= 2);

  assert.equal(
    historyApi.holdingsNotesQueryPath("source_A"),
    "/api/v3/holdings/sources/source_A/notes/query",
  );
  assert.equal(
    historyApi.holdingsNotePath("source_A", "snap_1"),
    "/api/v3/holdings/sources/source_A/snapshots/snap_1/note",
  );
  assert.equal(historyApi.normalizeSnapshotNoteInput("  hello\r\nworld  "), "hello\nworld");
  assert.equal(historyApi.isValidSnapshotNoteText("hello\nworld"), true);
  assert.equal(historyApi.isValidSnapshotNoteText(""), false);
  assert.equal(historyApi.isValidSnapshotNoteText("a".repeat(281)), false);
  assert.equal(historyApi.isValidSnapshotNoteText("bad\u0007bell"), false);
  assert.equal(
    historyApi.holdingsNotesQueryRequest({
      contractVersion: historyApi.CONTRACT,
      snapshotIds: ["snap_1", "snap_2"],
    }),
    true,
  );
  assert.equal(
    historyApi.holdingsNotesQueryRequest({
      contractVersion: historyApi.CONTRACT,
      snapshotIds: ["snap_1", "snap_1"],
    }),
    false,
  );
  assert.equal(
    historyApi.holdingsNoteWriteRequest({
      contractVersion: historyApi.CONTRACT,
      profile: historyApi.HOLDINGS_NOTE_PROFILE,
      noteCarrier: null,
    }),
    true,
  );
  const validCarrier = { protected: "cHJvdA", payload: "cGF5", signature: "c2ln" };
  const parsedNotes = historyApi.parseHoldingsNotesList(
    {
      contractVersion: historyApi.CONTRACT,
      profile: historyApi.HOLDINGS_NOTES_LIST_PROFILE,
      vaultId: "vault_A",
      sourceId: "source_A",
      resourceRef: {
        kind: "holdings",
        sourceService: "portfolio",
        resourceId: "source_A",
        incarnation: "inc_A",
      },
      items: [
        {
          snapshotId: "snap_2",
          revision: 2,
          sourceEpoch: 1,
          noteCarrier: validCarrier,
          updatedAt: "2026-12-08T12:00:00Z",
        },
      ],
    },
    { sourceId: "source_A", vaultId: "vault_A", snapshotIds: ["snap_2", "snap_1"] },
  );
  assert.equal(parsedNotes.items.length, 1);
  assert.throws(
    () =>
      historyApi.parseHoldingsNotesList(
        {
          ...parsedNotes,
          items: [
            {
              snapshotId: "snap_1",
              revision: 1,
              sourceEpoch: 1,
              noteCarrier: validCarrier,
              updatedAt: "2026-12-08T12:00:00Z",
            },
            ...parsedNotes.items,
          ],
        },
        { sourceId: "source_A", vaultId: "vault_A", snapshotIds: ["snap_2", "snap_1"] },
      ),
    /invalid_response/,
  );
  const parsedSingleNote = historyApi.parseHoldingsNoteResponse(
    {
      contractVersion: historyApi.CONTRACT,
      profile: historyApi.HOLDINGS_NOTE_PROFILE,
      vaultId: "vault_A",
      sourceId: "source_A",
      resourceRef: {
        kind: "holdings",
        sourceService: "portfolio",
        resourceId: "source_A",
        incarnation: "inc_A",
      },
      snapshotId: "snap_1",
      revision: 1,
      sourceEpoch: 1,
      noteCarrier: null,
      updatedAt: null,
    },
    { sourceId: "source_A", snapshotId: "snap_1" },
  );
  assert.equal(parsedSingleNote.noteCarrier, null);
});
