const test = require("node:test"),
  assert = require("node:assert/strict");
const fixture = require("./full-flow-crypto-fixture.cjs");

const ref = () => fixture.bindings()[0].ref;

test("Owner Worker seals, decrypts, and isolates per-snapshot edit notes without leaking plaintext", async () => {
  const h = await fixture.createHarness();
  try {
    const f = await fixture.createOwner(h);
    const before = structuredClone(f.vault);
    const noteText = "Rebalanced after dividend payout\nKept CAD buffer";

    const sealed = await f.session.sealSnapshotNote({
      ref: ref(),
      snapshotId: "snap_1",
      revision: 1,
      sourceEpoch: 1,
      note: noteText,
    });
    assert.ok(sealed.noteCarrier);
    assert.deepEqual(Object.keys(sealed.noteCarrier).sort(), ["payload", "protected", "signature"]);
    assert.ok(!JSON.stringify(sealed).includes("Rebalanced after dividend payout"));
    assert.deepEqual(f.vault, before);

    const opened = await f.session.openSnapshotNotes({
      ref: ref(),
      items: [
        {
          snapshotId: "snap_1",
          revision: 1,
          sourceEpoch: 1,
          noteCarrier: sealed.noteCarrier,
          updatedAt: "2026-12-08T12:00:00Z",
        },
      ],
    });
    assert.deepEqual(opened, [
      {
        snapshotId: "snap_1",
        status: "ready",
        note: noteText,
        updatedAt: "2026-12-08T12:00:00Z",
        errorCode: null,
      },
    ]);

    // Swapping snapshotId, revision, sourceEpoch, or corrupting signature yields undecryptable only for that item.
    const valid2 = await f.session.sealSnapshotNote({
      ref: ref(),
      snapshotId: "snap_2",
      revision: 2,
      sourceEpoch: 1,
      note: "Second revision note",
    });
    const tamperedSig = structuredClone(sealed.noteCarrier);
    tamperedSig.signature = "A".repeat(86);

    const batch = await f.session.openSnapshotNotes({
      ref: ref(),
      items: [
        {
          snapshotId: "snap_1",
          revision: 2, // wrong revision
          sourceEpoch: 1,
          noteCarrier: sealed.noteCarrier,
          updatedAt: "2026-12-08T12:00:00Z",
        },
        {
          snapshotId: "snap_1",
          revision: 1,
          sourceEpoch: 1,
          noteCarrier: tamperedSig,
          updatedAt: "2026-12-08T12:00:00Z",
        },
        {
          snapshotId: "snap_2",
          revision: 2,
          sourceEpoch: 1,
          noteCarrier: valid2.noteCarrier,
          updatedAt: "2026-12-08T12:05:00Z",
        },
      ],
    });
    assert.equal(batch[0].status, "undecryptable");
    assert.equal(batch[0].note, null);
    assert.equal(batch[1].status, "undecryptable");
    assert.equal(batch[1].note, null);
    assert.equal(batch[2].status, "ready");
    assert.equal(batch[2].note, "Second revision note");

    // Cross-source ref binding fails closed.
    const wrongRefBatch = await f.session.openSnapshotNotes({
      ref: { ...ref(), resourceId: "other_source" },
      items: [
        {
          snapshotId: "snap_2",
          revision: 2,
          sourceEpoch: 1,
          noteCarrier: valid2.noteCarrier,
          updatedAt: "2026-12-08T12:05:00Z",
        },
      ],
    });
    assert.equal(wrongRefBatch[0].status, "undecryptable");
    assert.equal(wrongRefBatch[0].note, null);

    // Rejects invalid note strings (empty / whitespace / oversized) and locked sessions.
    await assert.rejects(
      f.session.sealSnapshotNote({
        ref: ref(),
        snapshotId: "snap_1",
        revision: 1,
        sourceEpoch: 1,
        note: "   ",
      }),
      /invalid_data/,
    );
    const locked = new h.core.VaultCore(f.uid, f.now);
    await assert.rejects(
      locked.sealSnapshotNote({
        ref: ref(),
        snapshotId: "snap_1",
        revision: 1,
        sourceEpoch: 1,
        note: "After lock",
      }),
      /locked/,
    );
  } finally {
    await h.close();
  }
});
