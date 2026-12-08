const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const facts = require("./resource-library-helpers.cjs").compile("../lib/holdings-facts.ts");
const copy = (v) => JSON.parse(JSON.stringify(v));
const at = "2026-11-14T06:00:00Z",
  later = "2026-11-14T07:00:00Z";
const instrument = {
  symbol: "AAPL",
  market: "XNAS",
  currency: "USD",
  name: "Apple",
  assetType: "stock",
};
const account = { accountId: "account_A", displayName: "Synthetic account" };
const edit = (patch = {}) => ({
  accountId: account.accountId,
  assetId: null,
  instrument,
  quantity: "2.5",
  unitCost: "10.25",
  ...patch,
});
const create = (patch = {}) =>
  facts.editHoldings({
    content: null,
    base: null,
    snapshotId: "snapshot_A",
    at,
    edit: edit(),
    newAccount: account,
    ...patch,
  });
const base = {
  snapshotId: "snapshot_A",
  sourceRevision: 1,
  sourceId: "private_source",
  sourceEpoch: 3,
  authorityVersion: 7,
  incarnation: "private_inc",
};
let shared;
test.before(async () => {
  shared = await import(
    pathToFileURL(
      path.resolve(__dirname, "../../../packages/encrypted-workspace/valuation/dist/holdings.mjs"),
    ).href
  );
});
const valid = (value, revision) =>
  shared.holdingsFacts(copy(value), { snapshotId: value.data.snapshotId, revision });
const rejects = (code, fn) => assert.throws(fn, (e) => e.code === code);

test("manual facts preserve exact decimals and zero cost, without a fictitious import or cash transaction", () => {
  const value = create({ edit: edit({ unitCost: "0", quantity: "9007199254740993.125" }) });
  valid(value, 1);
  const position = value.data.accounts[0].positions[0];
  assert.equal(position.quantity, "9007199254740993.125");
  assert.equal(position.bookCost.amount, "0");
  assert.equal(value.data.importSnapshot, null);
  assert.deepEqual(copy(value.data.accounts[0].balances), []);
  assert.equal(position.provenance.quantity.origin, "manual");
  assert.equal(position.provenance.quantity.lastEditedAt, at);
  assert.equal(position.reportedValues, null);
  assert.equal(facts.multiplyCost("9007199254740993.01", "2"), "18014398509481986.02");
  assert.equal(facts.divideCost("1", "3"), "0.333333333333333333");
});
test("non-finite, negative, exponential, oversized and excess-precision inputs fail before a snapshot", () => {
  for (const value of ["-1", "NaN", "Infinity", "1e3", "+1", "", " 1", "1.", "0x10"])
    rejects("invalid_number", () => facts.inputDecimal(value));
  for (const value of ["1".repeat(21), "0." + "1".repeat(19)])
    rejects("number_out_of_range", () => facts.inputDecimal(value));
  rejects("number_out_of_range", () => create({ edit: edit({ quantity: "0.1234567890123" }) }));
  rejects("number_out_of_range", () => facts.multiplyCost("99999999999999999999", "2"));
});
test("editing is immutable, changes exact field provenance and strips display preconditions from private references", () => {
  const original = create(),
    saved = copy(original),
    p = original.data.accounts[0].positions[0];
  const result = facts.editHoldings({
    content: original,
    base,
    snapshotId: "snapshot_B",
    at: later,
    edit: edit({ assetId: p.assetId, instrument: null, quantity: "3" }),
  });
  valid(result, 2);
  assert.deepEqual(copy(original), saved);
  assert.equal(result.data.accounts[0].positions[0].bookCost.amount, "30.75");
  assert.equal(result.data.accounts[0].positions[0].provenance.quantity.lastEditedAt, later);
  assert.equal(result.data.accounts[0].positions[0].provenance.unitCost.lastEditedAt, at);
  assert.deepEqual(copy(result.data.previousSnapshot), {
    snapshotId: "snapshot_A",
    sourceRevision: 1,
  });
  assert.ok(!JSON.stringify(result).includes("private_source"));
  assert.equal(facts.holdingsChanges(original, result)[0].kind, "changed");
});
test("duplicates are keyed by canonical market/symbol/currency rather than object key order, per account", () => {
  const original = create();
  const reordered = { ...instrument, currency: "USD", market: "XNAS", symbol: "AAPL" };
  original.data.accounts[0].positions[0].instrument = {
    currency: "USD",
    market: "XNAS",
    symbol: "AAPL",
  };
  rejects("duplicate_position", () =>
    facts.editHoldings({
      content: original,
      base,
      snapshotId: "snapshot_B",
      at: later,
      edit: edit({ instrument: reordered }),
    }),
  );
  original.data.accounts.push({
    accountId: "account_B",
    displayName: "Other",
    balances: [],
    positions: [],
  });
  const next = facts.editHoldings({
    content: original,
    base,
    snapshotId: "snapshot_B",
    at: later,
    edit: edit({ accountId: "account_B" }),
  });
  valid(next, 2);
  assert.equal(next.data.accounts.length, 2);
  assert.equal(next.data.accounts[0].positions.length, 1);
  assert.equal(next.data.accounts[1].positions.length, 1);
});
test("zero quantity needs explicit removal, and removal keeps the original snapshot intact", () => {
  const original = create(),
    p = original.data.accounts[0].positions[0];
  const args = {
    content: original,
    base,
    snapshotId: "snapshot_B",
    at: later,
    edit: edit({ assetId: p.assetId, quantity: "0.00" }),
  };
  rejects("confirm_position_removal", () => facts.editHoldings(args));
  const removed = facts.editHoldings({ ...args, edit: { ...args.edit, removeConfirmed: true } });
  valid(removed, 2);
  assert.equal(removed.state, "empty");
  assert.equal(removed.data.accounts[0].positions.length, 0);
  assert.equal(original.data.accounts[0].positions.length, 1);
});
test("unknown legacy cost stays null and ticker changes do not label an old reported value as the new security", () => {
  const legacy = {
    state: "ready",
    coverage: { state: "unknown", issues: [] },
    sourceAsOf: null,
    fetchedAt: at,
    freshness: "unknown",
    data: {
      kind: "holdings",
      snapshotId: "snapshot_A",
      excludedAssets: [],
      accounts: [
        {
          ...account,
          balances: [],
          positions: [
            {
              assetId: "old_A",
              brokerAssetId: "broker_A",
              symbol: "AAPL",
              exchange: "XNAS",
              currency: "USD",
              name: "Apple",
              assetType: "stock",
              quantity: "2",
              marketValue: { currency: "USD", amount: "100" },
            },
          ],
        },
      ],
    },
  };
  assert.equal(facts.importedMarket("NYSE"), "XNYS");
  assert.equal(facts.importedMarket("XNAS"), "XNAS");
  assert.equal(facts.importedMarket("unknown exchange"), "UNKNOWN");
  const current = facts.asFacts(legacy);
  assert.equal(current.data.accounts[0].positions[0].unitCost, null);
  assert.equal(current.data.accounts[0].positions[0].provenance.unitCost.origin, "unknown");
  const result = facts.editHoldings({
    content: legacy,
    base,
    snapshotId: "snapshot_B",
    at: later,
    edit: edit({ assetId: "old_A", instrument: null, quantity: "3", unitCost: "" }),
  });
  valid(result, 2);
  assert.equal(result.data.accounts[0].positions[0].bookCost, null);
  assert.equal(result.data.accounts[0].positions[0].reportedValues.marketValue.amount, "100");
  const changed = facts.editHoldings({
    content: legacy,
    base,
    snapshotId: "snapshot_C",
    at: later,
    edit: edit({ assetId: "old_A", instrument: { ...instrument, symbol: "MSFT" }, quantity: "3" }),
  });
  assert.equal(changed.data.accounts[0].positions[0].reportedValues, null);
  valid(changed, 2);
});
function imported() {
  const value = create({
    snapshotId: "snapshot_IMPORT",
    at: later,
    edit: edit({ quantity: "7", unitCost: "20" }),
  });
  value.data.editKind = "import";
  value.data.importSnapshot = { snapshotId: "snapshot_IMPORT", sourceRevision: 1 };
  for (const p of value.data.accounts[0].positions)
    for (const field of Object.keys(p.provenance))
      if (p.provenance[field].origin !== "unknown")
        p.provenance[field] = facts.provenance("import", later);
  return value;
}
test("reimport replace requires explicit manual overwrite; merge keeps manual edits and absent positions", () => {
  const current = create(),
    incoming = imported();
  rejects("confirm_manual_overwrite", () =>
    facts.importHoldings({ incoming, current, base, mode: "replace", overwriteManual: false }),
  );
  const merged = facts.bindFacts(
    facts.importHoldings({ incoming, current, base, mode: "merge", overwriteManual: false }),
    2,
    base,
  );
  valid(merged, 2);
  assert.equal(merged.data.accounts[0].positions[0].quantity, "2.5");
  const overwritten = facts.bindFacts(
    facts.importHoldings({ incoming, current, base, mode: "merge", overwriteManual: true }),
    2,
    base,
  );
  valid(overwritten, 2);
  assert.equal(overwritten.data.accounts[0].positions[0].quantity, "7");
  const replaced = facts.bindFacts(
    facts.importHoldings({ incoming, current, base, mode: "replace", overwriteManual: true }),
    2,
    base,
  );
  valid(replaced, 2);
  assert.deepEqual(copy(replaced.data.importSnapshot), {
    snapshotId: "snapshot_IMPORT",
    sourceRevision: 2,
  });
  assert.equal(current.data.accounts[0].positions[0].quantity, "2.5");
});
test("stale base, absent account and snapshot limits reject without altering the original", () => {
  const value = create();
  rejects("version_conflict", () =>
    facts.editHoldings({
      content: value,
      base: { ...base, snapshotId: "other" },
      snapshotId: "snapshot_B",
      at: later,
      edit: edit(),
    }),
  );
  rejects("invalid_account_selection", () =>
    facts.editHoldings({
      content: value,
      base,
      snapshotId: "snapshot_B",
      at: later,
      edit: edit({ accountId: "absent" }),
    }),
  );
  rejects("resource_too_large", () =>
    facts.boundedFacts({ ...value, largeUnknown: "x".repeat(200000) }),
  );
});

test("formatFixedAmount rounds half-even without JS Number precision loss", () => {
  assert.equal(facts.formatFixedAmount("208.323569307271411"), "208.32");
  assert.equal(facts.formatFixedAmount("208.325"), "208.32");
  assert.equal(facts.formatFixedAmount("208.335"), "208.34");
  assert.equal(facts.formatFixedAmount("264"), "264.00");
  assert.equal(facts.formatFixedAmount("-1234.5"), "-1,234.50");
  assert.equal(facts.formatFixedAmount("-0.001"), "0.00");
  assert.equal(facts.formatFixedAmount("1234.6", 0), "1,235");
  assert.equal(facts.formatFixedAmount("9007199254740993.125"), "9,007,199,254,740,993.12");
});

test("inputSignedDecimal normalizes signed cash numbers and rejects invalid inputs", () => {
  assert.equal(facts.inputSignedDecimal("0"), "0");
  assert.equal(facts.inputSignedDecimal("-0.00"), "0");
  assert.equal(facts.inputSignedDecimal("-50.2500"), "-50.25");
  assert.equal(facts.inputSignedDecimal("00123.40"), "123.4");
  for (const bad of ["", "abc", "+1", "1.", "1e2", " 1"])
    rejects("invalid_cash_number", () => facts.inputSignedDecimal(bad));
  for (const huge of ["1".repeat(21), "-0." + "1".repeat(19)])
    rejects("number_out_of_range", () => facts.inputSignedDecimal(huge));
});

test("editCash updates signed balances, preserves unknown currencies, and reports cash changes", () => {
  const initial = facts.editCash({
    content: null,
    base: null,
    snapshotId: "snapshot_CASH_1",
    at,
    newAccount: account,
    edit: {
      accountId: account.accountId,
      balances: [{ currency: "CAD", cashBalance: "404.830" }],
    },
  });
  valid(initial, 1);
  assert.equal(initial.state, "ready");
  assert.equal(initial.data.editKind, "manual");
  assert.deepEqual(copy(initial.data.accounts[0].balances), [
    { currency: "CAD", cashBalance: "404.83", buyingPower: null },
  ]);
  const initialDiffs = facts.holdingsChanges(
    { ...initial, data: { ...initial.data, accounts: [] } },
    initial,
  );
  assert.deepEqual(copy(initialDiffs), [
    {
      entryKind: "cash",
      account: account.displayName,
      symbol: "CAD",
      kind: "added",
      before: null,
      after: { cashBalance: "404.83", currency: "CAD" },
      manualConflict: false,
    },
  ]);

  // Preserve an existing unknown currency balance while sorting and updating CAD + USD.
  initial.data.accounts[0].balances.push({
    currency: "EUR",
    cashBalance: null,
    buyingPower: null,
  });
  assert.equal(
    facts.holdingsChanges(initial, initial).length,
    0,
    "untouched null balances never emit phantom changes",
  );

  const updated = facts.editCash({
    content: initial,
    base: { ...base, snapshotId: "snapshot_CASH_1" },
    snapshotId: "snapshot_CASH_2",
    at: later,
    edit: {
      accountId: account.accountId,
      balances: [
        { currency: "USD", cashBalance: "-50.25" },
        { currency: "CAD", cashBalance: "1000.00" },
      ],
    },
  });
  valid(updated, 2);
  assert.deepEqual(
    copy(updated.data.accounts[0].balances.map((b) => [b.currency, b.cashBalance])),
    [
      ["CAD", "1000"],
      ["EUR", null],
      ["USD", "-50.25"],
    ],
  );
  const updateDiffs = facts.holdingsChanges(initial, updated);
  assert.deepEqual(copy(updateDiffs), [
    {
      entryKind: "cash",
      account: account.displayName,
      symbol: "CAD",
      kind: "changed",
      before: { cashBalance: "404.83", currency: "CAD" },
      after: { cashBalance: "1000", currency: "CAD" },
      manualConflict: false,
    },
    {
      entryKind: "cash",
      account: account.displayName,
      symbol: "USD",
      kind: "added",
      before: null,
      after: { cashBalance: "-50.25", currency: "USD" },
      manualConflict: false,
    },
  ]);

  const cleared = facts.editCash({
    content: updated,
    base: { ...base, snapshotId: "snapshot_CASH_2", sourceRevision: 2 },
    snapshotId: "snapshot_CASH_3",
    at: later,
    edit: { accountId: account.accountId, balances: [] },
  });
  valid(cleared, 3);
  assert.equal(cleared.state, "empty");
  assert.deepEqual(copy(cleared.data.accounts[0].balances), [
    { currency: "EUR", cashBalance: null, buyingPower: null },
  ]);
  const removedDiffs = facts.holdingsChanges(updated, cleared);
  assert.equal(removedDiffs.length, 2);
  assert.ok(removedDiffs.every((d) => d.kind === "removed" && d.entryKind === "cash"));

  rejects("duplicate_cash_currency", () =>
    facts.editCash({
      content: updated,
      base: { ...base, snapshotId: "snapshot_CASH_2", sourceRevision: 2 },
      snapshotId: "snapshot_CASH_BAD",
      at: later,
      edit: {
        accountId: account.accountId,
        balances: [
          { currency: "CAD", cashBalance: "10" },
          { currency: "CAD", cashBalance: "20" },
        ],
      },
    }),
  );
  rejects("version_conflict", () =>
    facts.editCash({
      content: updated,
      base: { ...base, snapshotId: "wrong_snapshot" },
      snapshotId: "snapshot_CASH_BAD",
      at: later,
      edit: { accountId: account.accountId, balances: [] },
    }),
  );
});

test("restoreHoldings restores a historical snapshot as edit revision N+1 linking to current head", () => {
  const rev1 = create();
  valid(rev1, 1);
  const rev2 = facts.editHoldings({
    content: rev1,
    base,
    snapshotId: "snapshot_B",
    at: later,
    edit: edit({
      assetId: rev1.data.accounts[0].positions[0].assetId,
      quantity: "10",
      unitCost: "15.5",
    }),
  });
  valid(rev2, 2);

  const rev3 = facts.restoreHoldings({
    current: rev2,
    base: { ...base, snapshotId: "snapshot_B", sourceRevision: 2 },
    target: rev1,
    snapshotId: "snapshot_C",
    at: "2026-11-14T08:00:00Z",
  });
  valid(rev3, 3);
  assert.equal(rev3.data.snapshotId, "snapshot_C");
  assert.equal(rev3.data.editKind, "edit");
  assert.deepEqual(copy(rev3.data.previousSnapshot), {
    snapshotId: "snapshot_B",
    sourceRevision: 2,
  });
  assert.equal(rev3.data.accounts[0].positions[0].quantity, "2.5");
  assert.equal(rev3.data.accounts[0].positions[0].unitCost.amount, "10.25");

  const reverseDiffs = facts.holdingsChanges(rev2, rev3);
  assert.equal(reverseDiffs.length, 1);
  assert.equal(reverseDiffs[0].kind, "changed");
  assert.equal(reverseDiffs[0].before.quantity, "10");
  assert.equal(reverseDiffs[0].after.quantity, "2.5");

  rejects("version_conflict", () =>
    facts.restoreHoldings({
      current: rev2,
      base: { ...base, snapshotId: "stale_head", sourceRevision: 1 },
      target: rev1,
      snapshotId: "snapshot_BAD",
      at: "2026-11-14T08:00:00Z",
    }),
  );
});
