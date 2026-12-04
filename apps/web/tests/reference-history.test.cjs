const assert = require("node:assert/strict");
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");
const { transformSync } = require("next/dist/build/swc");

const CONTRACT = "folioview.agent-workspace.v2.0";

function b64uJson(value) {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

function signed(tag, payloadFill = "") {
  return {
    protected: b64uJson({ alg: "ES256", kid: `k_${tag}` }),
    payload: b64uJson({ tag, fill: payloadFill }),
    signature: "s".repeat(86),
  };
}

function makeCompactValid(format) {
  const c0 = signed("c0");
  const c1 = signed("c1");
  const c2 = signed("c2");
  const b0 = { contractVersion: CONTRACT, checkpoint: signed("cp0") };
  const b1 = { contractVersion: CONTRACT, checkpoint: signed("cp1") };
  return {
    c0,
    c1,
    c2,
    b0,
    b1,
    compact: {
      format,
      certificates: [c0, c1, c2],
      bundles: [
        {
          bundle: b0,
          entries: [
            [0, true],
            [1, false],
          ],
        },
        {
          bundle: b1,
          entries: [
            [0, true],
            [2, true],
          ],
        },
      ],
    },
  };
}

async function loadModule() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "folioview-ref-history-"));
  const file = path.resolve(__dirname, "../lib/reference-history.ts");
  const { code } = transformSync(readFileSync(file, "utf8"), {
    filename: file,
    jsc: { parser: { syntax: "typescript" }, target: "es2022" },
    module: { type: "es6" },
  });
  const out = path.join(dir, "reference-history.mjs");
  writeFileSync(out, code);
  const mod = await import(pathToFileURL(out).href);
  return { mod, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("transport history validates and decodes deduplicated multi-bundle history without aliasing", async () => {
  const { mod, cleanup } = await loadModule();
  try {
    const { c0, c1, c2, b0, b1, compact } = makeCompactValid(mod.TRANSPORT_HISTORY_FORMAT);
    assert.equal(mod.isTransportHistory(compact), true);
    assert.equal(mod.validTransportHistory(compact), true);

    const decoded = mod.decodeTransportHistory(compact);
    assert.deepEqual(decoded, [
      {
        ...b0,
        entries: [
          { certificate: c0, active: true },
          { certificate: c1, active: false },
        ],
      },
      {
        ...b1,
        entries: [
          { certificate: c0, active: true },
          { certificate: c2, active: true },
        ],
      },
    ]);

    assert.notEqual(decoded[0].entries[0].certificate, decoded[1].entries[0].certificate);
    assert.notEqual(decoded[0], b0);
  } finally {
    cleanup();
  }
});

test("decodeTransportHistory passes through plain array history unchanged", async () => {
  const { mod, cleanup } = await loadModule();
  try {
    const raw = [{ contractVersion: CONTRACT, checkpoint: signed("cp"), entries: [] }];
    assert.equal(mod.isTransportHistory(raw), false);
    assert.equal(mod.decodeTransportHistory(raw), raw);
  } finally {
    cleanup();
  }
});

test("transport history rejects structural, ordering, duplication, and budget violations", async () => {
  const { mod, cleanup } = await loadModule();
  try {
    const valid = () => makeCompactValid(mod.TRANSPORT_HISTORY_FORMAT).compact;

    const wrongFormat = valid();
    wrongFormat.format = "folioview.reference-history.transport.v2";
    assert.equal(mod.isTransportHistory(wrongFormat), false);

    const extraTop = valid();
    extraTop.extra = true;

    const extraBundleKey = valid();
    extraBundleKey.bundles[0].extra = true;

    const templateEntries = valid();
    templateEntries.bundles[0].bundle.entries = [];

    const wrongContract = valid();
    wrongContract.bundles[0].bundle.contractVersion = "folioview.agent-workspace.v1.0";

    const badCheckpoint = valid();
    badCheckpoint.bundles[0].bundle.checkpoint = { bad: true };

    const duplicateCert = valid();
    duplicateCert.certificates[1] = { ...duplicateCert.certificates[0] };
    duplicateCert.bundles[0].entries[1] = [1, false];

    const outOfOrderFirstUse = valid();
    outOfOrderFirstUse.bundles[0].entries = [
      [1, true],
      [0, false],
    ];

    const unusedCert = valid();
    unusedCert.bundles[1].entries = [[0, true]];

    const outOfRangeIndex = valid();
    outOfRangeIndex.bundles[1].entries.push([3, true]);

    const floatIndex = valid();
    floatIndex.bundles[0].entries[0] = [0.5, true];

    const negativeIndex = valid();
    negativeIndex.bundles[0].entries[0] = [-1, true];

    const nonBoolActive = valid();
    nonBoolActive.bundles[0].entries[0] = [0, 1];

    const emptyEntries = valid();
    emptyEntries.bundles[0].entries = [];

    const emptyCerts = {
      format: mod.TRANSPORT_HISTORY_FORMAT,
      certificates: [],
      bundles: [{ bundle: valid().bundles[0].bundle, entries: [[0, true]] }],
    };

    const tooManyBundles = {
      format: mod.TRANSPORT_HISTORY_FORMAT,
      certificates: [signed("single")],
      bundles: Array.from({ length: 33 }, (_, i) => ({
        bundle: { contractVersion: CONTRACT, checkpoint: signed(`cp_${i}`) },
        entries: [[0, true]],
      })),
    };

    const tooManyEntries = {
      format: mod.TRANSPORT_HISTORY_FORMAT,
      certificates: Array.from({ length: 65 }, (_, i) => signed(`e_${i}`)),
      bundles: [
        {
          bundle: { contractVersion: CONTRACT, checkpoint: signed("cp_65") },
          entries: Array.from({ length: 65 }, (_, i) => [i, true]),
        },
      ],
    };

    for (const bad of [
      wrongFormat,
      extraTop,
      extraBundleKey,
      templateEntries,
      wrongContract,
      badCheckpoint,
      duplicateCert,
      outOfOrderFirstUse,
      unusedCert,
      outOfRangeIndex,
      floatIndex,
      negativeIndex,
      nonBoolActive,
      emptyEntries,
      emptyCerts,
      tooManyBundles,
      tooManyEntries,
    ]) {
      assert.equal(mod.validTransportHistory(bad), false);
      assert.throws(() => mod.decodeTransportHistory(bad));
    }

    // Per-bundle expanded budget > 131_072 bytes: 1 bundle referencing a large cert multiple times.
    const largeCert = signed("large", "a".repeat(25_000));
    const oversizedBundle = {
      format: mod.TRANSPORT_HISTORY_FORMAT,
      certificates: [largeCert],
      bundles: [
        {
          bundle: { contractVersion: CONTRACT, checkpoint: signed("cp_big") },
          entries: Array.from({ length: 5 }, () => [0, true]),
        },
      ],
    };
    assert.equal(mod.validTransportHistory(oversizedBundle), false);
    assert.throws(() => mod.decodeTransportHistory(oversizedBundle), /payload_too_large/);

    // Compact stored document budget > 786_432 bytes.
    const bigUniqueCerts = Array.from({ length: 9 }, (_, i) =>
      signed(`big_${i}`, "b".repeat(70_000)),
    );
    const oversizedCompact = {
      format: mod.TRANSPORT_HISTORY_FORMAT,
      certificates: bigUniqueCerts,
      bundles: bigUniqueCerts.map((_, i) => ({
        bundle: { contractVersion: CONTRACT, checkpoint: signed(`cp_c_${i}`) },
        entries: [[i, true]],
      })),
    };
    assert.equal(mod.validTransportHistory(oversizedCompact), false);
    assert.throws(() => mod.decodeTransportHistory(oversizedCompact), /payload_too_large/);

    // Expanded history budget > 4_198_400 bytes while compact < 786_432 and each bundle < 131_072.
    const mediumCert0 = signed("m0", "c".repeat(45_000));
    const mediumCert1 = signed("m1", "d".repeat(45_000));
    const overExpanded = {
      format: mod.TRANSPORT_HISTORY_FORMAT,
      certificates: [mediumCert0, mediumCert1],
      bundles: Array.from({ length: 32 }, (_, i) => ({
        bundle: { contractVersion: CONTRACT, checkpoint: signed(`cp_exp_${i}`) },
        entries:
          i === 0
            ? [
                [0, true],
                [1, true],
              ]
            : [
                [0, true],
                [1, true],
                [0, false],
              ],
      })),
    };
    assert.equal(mod.validTransportHistory(overExpanded), false);
    assert.throws(() => mod.decodeTransportHistory(overExpanded), /payload_too_large/);
  } finally {
    cleanup();
  }
});
