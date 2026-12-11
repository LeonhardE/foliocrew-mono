const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const { readFileSync } = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");
const vm = require("node:vm");
const { MessageChannel } = require("node:worker_threads");
const { transformSync } = require("next/dist/build/swc");
const fake = require("fake-indexeddb");

let core, bridge, nativeStorage, engine, directory;

test.before(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), "folioview-unlock-cache-"));
  await fs.symlink(
    path.resolve(__dirname, "../../../node_modules"),
    path.join(directory, "node_modules"),
    "dir",
  );
  for (const name of [
    "encrypted-types",
    "encrypted-core",
    "encrypted-display-names",
    "encrypted-snapshot-notes",
    "reference-history",
    "encrypted-persistent",
    "encrypted-storage",
    "encrypted-vault-engine",
    "encrypted-vault",
  ]) {
    const file = path.resolve(__dirname, "../lib/" + name + ".ts");
    let { code } = transformSync(readFileSync(file, "utf8"), {
      filename: file,
      jsc: { parser: { syntax: "typescript" }, target: "es2022" },
      module: { type: "es6" },
    });
    code = code
      .replace(/from "\.\/(encrypted-[^"]+)"/g, (_, dep) =>
        dep.endsWith(".json") ? `from "./${dep}" with { type: "json" }` : `from "./${dep}.mjs"`,
      )
      .replace(/from "\.\/reference-history"/g, 'from "./reference-history.mjs"');
    code = code.replace('"ajv/dist/2020"', '"ajv/dist/2020.js"');
    code = code.replace(
      /(["'])\.\.\/\.\.\/\.\.\/packages\/encrypted-workspace\/dist\/core\.mjs\1/g,
      JSON.stringify(
        pathToFileURL(
          path.resolve(__dirname, "../../../packages/encrypted-workspace/dist/core.mjs"),
        ).href,
      ),
    );
    code = require("./shared-contract-imports.cjs").rewrite(code);
    await fs.writeFile(path.join(directory, name + ".mjs"), code);
  }
  await fs.copyFile(
    path.resolve(__dirname, "../lib/encrypted-schemas.json"),
    path.join(directory, "encrypted-schemas.json"),
  );
  core = await import(pathToFileURL(path.join(directory, "encrypted-core.mjs")).href);
  bridge = await import(pathToFileURL(path.join(directory, "encrypted-vault.mjs")).href);
  engine = await import(pathToFileURL(path.join(directory, "encrypted-vault-engine.mjs")).href);
  nativeStorage = await import(pathToFileURL(path.join(directory, "encrypted-storage.mjs")).href);
});

test.after(async () => {
  if (directory) await fs.rm(directory, { recursive: true, force: true });
});

function createSessionStorageShim() {
  const map = new Map();
  return {
    get length() {
      return map.size;
    },
    key(index) {
      return [...map.keys()][index] ?? null;
    },
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(String(k), String(v));
    },
    removeItem(k) {
      map.delete(String(k));
    },
    clear() {
      map.clear();
    },
    _keys() {
      return [...map.keys()];
    },
  };
}

async function readAllUnlockKeys(idbFactory) {
  return new Promise((resolve, reject) => {
    const req = idbFactory.open(nativeStorage.UNLOCK_IDB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(nativeStorage.UNLOCK_IDB_STORE))
        req.result.createObjectStore(nativeStorage.UNLOCK_IDB_STORE);
    };
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction(nativeStorage.UNLOCK_IDB_STORE, "readonly");
      const store = tx.objectStore(nativeStorage.UNLOCK_IDB_STORE);
      const getAll = store.getAll();
      const getKeys = store.getAllKeys();
      tx.oncomplete = () => {
        db.close();
        resolve(getKeys.result.map((k, idx) => ({ key: k, value: getAll.result[idx] })));
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    };
    req.onerror = () => reject(req.error);
  });
}

async function seedFixture(uid = "mobile_user_A") {
  const secret = crypto.getRandomValues(new Uint8Array(32));
  const salt = crypto.getRandomValues(new Uint8Array(32));
  const material = () => ({
    credentialId: core.b64(new TextEncoder().encode("mobile-credential")),
    prfSalt: core.b64(salt),
    secret: secret.slice().buffer,
  });
  const session = new core.VaultCore(uid, () => 1000);
  const created = await session.beginCreate(material());
  const vault = {
    vaultId: created.vaultId,
    rootJwk: created.rootJwk,
    rootKeyId: created.rootKeyId,
    registryHistory: [created.registryBundle],
    archive: created.archive,
    version: 1,
  };
  const local = await session.acceptVault(vault);
  const source = {
    resourceRef: {
      kind: "holdings",
      sourceService: "portfolio",
      resourceId: "holdings_mobile",
      incarnation: "inc_mobile",
    },
    sourceEpoch: 1,
  };
  const content = {
    state: "empty",
    coverage: { state: "unknown", issues: ["Synthetic mobile input"] },
    sourceAsOf: null,
    fetchedAt: "2026-10-28T00:00:00Z",
    freshness: "unknown",
    data: { kind: "holdings", snapshotId: "snap_mobile", accounts: [], excludedAssets: [] },
  };
  const pending = await session.sealSnapshot({ content, source, expectedRevision: 0 });
  const stored = {
    contractVersion: core.CONTRACT,
    carrier: pending.carrier,
    keyProofs: {
      checkpoint: vault.registryHistory.at(-1).checkpoint,
      certificates: vault.registryHistory.at(-1).entries.map((x) => x.certificate),
    },
    receipt: {
      contractVersion: core.CONTRACT,
      vaultId: vault.vaultId,
      resourceRef: source.resourceRef,
      snapshotId: pending.snapshotId,
      revision: 1,
      sourceEpoch: source.sourceEpoch,
      stableOperationId: pending.operationId,
      envelopeFingerprint: await core.signingFingerprint(pending.carrier.signedObject),
      snapshotPath: `/api/v2/holdings/sources/${source.resourceRef.resourceId}/snapshots/${pending.snapshotId}`,
      storedAt: "2026-10-28T00:00:00Z",
    },
  };
  return { uid, vault, material, local, source, stored };
}

function installBrowserEnv({ withSharedWorker = false } = {}) {
  const sessionStorage = createSessionStorageShim();
  const idbFactory = new fake.IDBFactory();
  const workers = [];
  const ports = [];
  const hosts = new Map();
  const broadcasts = new Map();

  class CryptoWorker {
    constructor(post) {
      workers.push(this);
      this.stopped = false;
      this.kernel = engine.createVaultKernel(post, (uid) => new core.VaultCore(uid, () => 1000));
    }
    postMessage(message) {
      Promise.resolve().then(() => {
        if (!this.stopped) this.kernel.postMessage(message);
      });
    }
    terminate() {
      this.stopped = true;
      this.kernel.terminate();
    }
  }

  class DedicatedWorkerShim {
    constructor() {
      this.onmessage = null;
      this.onerror = null;
      this.inner = new CryptoWorker((reply) => {
        if (!this.inner.stopped) this.onmessage?.({ data: structuredClone(reply) });
      });
    }
    postMessage(message, transfer = []) {
      const cloned = structuredClone(message, { transfer });
      this.inner.postMessage(cloned);
    }
    terminate() {
      this.inner.terminate();
    }
  }

  class BroadcastChannelShim {
    constructor(name) {
      this.name = name;
      this.onmessage = null;
      if (!broadcasts.has(name)) broadcasts.set(name, new Set());
      broadcasts.get(name).add(this);
    }
    postMessage(data) {
      const payload = structuredClone(data);
      for (const peer of broadcasts.get(this.name) ?? []) {
        if (peer !== this) peer.onmessage?.({ data: payload });
      }
    }
    close() {
      broadcasts.get(this.name)?.delete(this);
    }
  }

  const sharedFile = path.resolve(__dirname, "../lib/encrypted-vault.shared.ts");
  const { code: sharedCode } = transformSync(
    readFileSync(sharedFile, "utf8").replaceAll(
      "import.meta.url",
      '"file:///synthetic/shared.mjs"',
    ),
    {
      filename: sharedFile,
      jsc: { parser: { syntax: "typescript" }, target: "es2022" },
      module: { type: "commonjs" },
    },
  );

  class SharedWorkerShim {
    constructor(_url, options) {
      if (!hosts.has(options.name)) {
        const module = { exports: {} };
        const host = vm.createContext({
          module,
          exports: module.exports,
          require: (name) => {
            assert.equal(name, "./encrypted-vault-engine");
            return { createVaultKernel: (post) => new CryptoWorker(post) };
          },
          close: () => hosts.delete(options.name),
          URL,
          Error,
          Promise,
          Map,
          Set,
        });
        vm.runInContext(sharedCode, host);
        hosts.set(options.name, host);
      }
      const channel = new MessageChannel();
      ports.push(channel.port1, channel.port2);
      this.port = channel.port1;
      hosts.get(options.name).onconnect({ ports: [channel.port2] });
    }
  }

  const prev = new Map();
  const overrides = [
    ["window", { sessionStorage }],
    ["indexedDB", idbFactory],
    ["IDBKeyRange", fake.IDBKeyRange],
    ["Worker", DedicatedWorkerShim],
    ["BroadcastChannel", BroadcastChannelShim],
    [
      "ErrorEvent",
      class {
        constructor(type) {
          this.type = type;
        }
      },
    ],
    ["SharedWorker", withSharedWorker ? SharedWorkerShim : undefined],
  ];
  for (const [k, v] of overrides) {
    prev.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
    if (v === undefined) delete globalThis[k];
    else Object.defineProperty(globalThis, k, { configurable: true, value: v });
  }

  return {
    sessionStorage,
    idbFactory,
    simulateIosWorkerEviction() {
      // Simulate iOS WebKit terminating the single-tab SharedWorker during page reload.
      for (const w of workers) w.terminate();
      hosts.clear();
    },
    cleanup() {
      for (const w of workers) w.terminate();
      for (const p of ports) p.close();
      for (const [k, desc] of prev) {
        if (desc) Object.defineProperty(globalThis, k, desc);
        else delete globalThis[k];
      }
    },
  };
}

test("mobile single-tab reload restores unlock without SharedWorker (Android) and after SharedWorker eviction (iOS)", async () => {
  const f = await seedFixture("mobile_android_ios");

  // 1. Android Chrome: SharedWorker is undefined.
  const androidEnv = installBrowserEnv({ withSharedWorker: false });
  try {
    assert.equal(bridge.EncryptedVaultSession.supportsSharedUnlock(), true);
    const storage = new nativeStorage.BrowserEncryptedStorage();
    await storage.commitVault(await f.local.pin.ownerSubject, f.local);

    const first = new bridge.EncryptedVaultSession(f.uid, { storage, sharedUnlock: true });
    assert.equal(first.sharedUnlock, true);
    assert.equal(await first.resumeUnlock(f.vault), null);
    await first.unlock(f.vault, f.material());
    await first.acceptVault(f.vault);

    // Check sessionStorage & IndexedDB split: 1 ciphertext record, 1 non-extractable key, zero secrets.
    assert.deepEqual(androidEnv.sessionStorage._keys(), [nativeStorage.SESSION_STORAGE_KEY]);
    const rawSession = androidEnv.sessionStorage.getItem(nativeStorage.SESSION_STORAGE_KEY);
    assert.ok(rawSession);
    for (const secretMarker of ['"d":', "PrivateJwk", '"secret"']) {
      assert.equal(rawSession.includes(secretMarker), false);
    }
    const idbRows = await readAllUnlockKeys(androidEnv.idbFactory);
    assert.equal(idbRows.length, 1);
    assert.equal(idbRows[0].key, nativeStorage.UNLOCK_IDB_SLOT_KEY);
    assert.equal(idbRows[0].value.key.extractable, false);
    await assert.rejects(() => crypto.subtle.exportKey("raw", idbRows[0].value.key));

    // Unload old tab -> reload new tab -> resumeUnlock restores read/write session!
    first.release();
    const afterReload = new bridge.EncryptedVaultSession(f.uid, { storage, sharedUnlock: true });
    const resumed = await afterReload.resumeUnlock(f.vault);
    assert.equal(resumed.canWriteState, true);
    const opened = await afterReload.openSnapshot(f.stored, f.source);
    assert.equal(opened.data.snapshotId, f.stored.receipt.snapshotId);
    assert.equal(opened.coverage.issues[0], "Synthetic mobile input");

    // Repeated unlocks overwrite the single slot in-place (zero garbage accumulation).
    await afterReload.unlock(f.vault, f.material());
    assert.equal(androidEnv.sessionStorage._keys().length, 1);
    assert.equal((await readAllUnlockKeys(androidEnv.idbFactory)).length, 1);

    // Isolated probe session (sharedUnlock: false) lock must NOT wipe the active shared cache.
    const probe = new bridge.EncryptedVaultSession(f.uid, { storage, sharedUnlock: false });
    probe.lock();
    assert.equal(androidEnv.sessionStorage._keys().length, 1);

    // Explicit main lock() wipes both sessionStorage and IndexedDB immediately.
    afterReload.lock();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(androidEnv.sessionStorage._keys().length, 0);
    assert.equal((await readAllUnlockKeys(androidEnv.idbFactory)).length, 0);
    await storage.close();
  } finally {
    androidEnv.cleanup();
  }

  // 2. iOS Safari: SharedWorker exists, but WebKit terminates it on single-tab reload.
  const iosEnv = installBrowserEnv({ withSharedWorker: true });
  try {
    const storage = new nativeStorage.BrowserEncryptedStorage();
    await storage.commitVault(await f.local.pin.ownerSubject, f.local);
    const first = new bridge.EncryptedVaultSession(f.uid, { storage, sharedUnlock: true });
    await first.unlock(f.vault, f.material());
    await first.acceptVault(f.vault);
    first.release();

    // Simulate WebKit killing the single-tab SharedWorker when reloading.
    iosEnv.simulateIosWorkerEviction();

    const afterReload = new bridge.EncryptedVaultSession(f.uid, { storage, sharedUnlock: true });
    const resumed = await afterReload.resumeUnlock(f.vault);
    assert.equal(resumed.canWriteState, true);
    const opened = await afterReload.openSnapshot(f.stored, f.source);
    assert.equal(opened.data.snapshotId, f.stored.receipt.snapshotId);
    assert.equal(opened.coverage.issues[0], "Synthetic mobile input");
    afterReload.lock();
    await storage.close();
  } finally {
    iosEnv.cleanup();
  }
});

test("unlock session cache enforces 2h idle / 8h hard TTL, closed-tab orphan sweep, and BroadcastChannel lock", async () => {
  const env = installBrowserEnv({ withSharedWorker: false });
  try {
    const baseArgs = {
      ownerSubject: "owner_sub_1",
      vaultId: "vault_1",
      rootKeyId: "root_1",
      credentialId: "cred_1",
      prfSalt: "salt_1",
      archiveIv: "iv_1",
    };
    const secret = crypto.getRandomValues(new Uint8Array(32));
    const t0 = 1_700_000_000_000;

    // Save at t0, restore at t0 + 1h -> succeeds and extends idle TTL.
    await nativeStorage.saveUnlockSessionCache({
      ...baseArgs,
      secretBytes: secret.slice(),
      nowMs: t0,
    });
    const r1 = await nativeStorage.restoreUnlockSessionCache({
      ...baseArgs,
      nowMs: t0 + 60 * 60 * 1000,
    });
    assert.ok(r1 instanceof ArrayBuffer);
    assert.deepEqual(new Uint8Array(r1), secret);

    // Idle > 2h after last activity -> returns null and wipes both sessionStorage and IDB.
    const rIdleExpired = await nativeStorage.restoreUnlockSessionCache({
      ...baseArgs,
      nowMs: t0 + 3 * 60 * 60 * 1000 + 1,
    });
    assert.equal(rIdleExpired, null);
    assert.equal(env.sessionStorage._keys().length, 0);
    assert.equal((await readAllUnlockKeys(env.idbFactory)).length, 0);

    // Save at t0, keep sliding every 1h -> expires strictly at 8h hard max TTL.
    await nativeStorage.saveUnlockSessionCache({
      ...baseArgs,
      secretBytes: secret.slice(),
      nowMs: t0,
    });
    for (let h = 1; h <= 7; h++) {
      const ok = await nativeStorage.restoreUnlockSessionCache({
        ...baseArgs,
        nowMs: t0 + h * 60 * 60 * 1000,
      });
      assert.ok(ok instanceof ArrayBuffer, `hour ${h} should still be valid`);
    }
    const rHardExpired = await nativeStorage.restoreUnlockSessionCache({
      ...baseArgs,
      nowMs: t0 + 8 * 60 * 60 * 1000,
    });
    assert.equal(rHardExpired, null);
    assert.equal(env.sessionStorage._keys().length, 0);
    assert.equal((await readAllUnlockKeys(env.idbFactory)).length, 0);

    // Closed-tab orphan sweep: sessionStorage wiped by browser tab close -> next restore sweeps IDB.
    await nativeStorage.saveUnlockSessionCache({
      ...baseArgs,
      secretBytes: secret.slice(),
      nowMs: t0,
    });
    assert.equal((await readAllUnlockKeys(env.idbFactory)).length, 1);
    env.sessionStorage.clear();
    const rOrphan = await nativeStorage.restoreUnlockSessionCache({
      ...baseArgs,
      nowMs: t0 + 1000,
    });
    assert.equal(rOrphan, null);
    assert.equal((await readAllUnlockKeys(env.idbFactory)).length, 0);

    // BroadcastChannel notifies peer views when lockSharedUnlock runs without SharedWorker.
    let availableCalls = 0;
    let lockedCalls = 0;
    const stopWatch = bridge.EncryptedVaultSession.watchUnlock(
      "uid_bc",
      () => availableCalls++,
      () => lockedCalls++,
    );
    nativeStorage.notifyUnlockBroadcast("uid_bc", "available");
    assert.equal(availableCalls, 1);
    bridge.EncryptedVaultSession.lockSharedUnlock("uid_bc");
    assert.equal(lockedCalls, 1);
    stopWatch();

    // hasActiveUnlockSessionCache + watchUnlock immediately surface an active cache on reload (/market).
    const secret2 = crypto.getRandomValues(new Uint8Array(32));
    const tSave = Date.now();
    await nativeStorage.saveUnlockSessionCache({
      ...baseArgs,
      secretBytes: secret2,
      nowMs: tSave,
    });
    assert.equal(
      nativeStorage.hasActiveUnlockSessionCache(baseArgs.ownerSubject, tSave + 1000),
      true,
    );
    assert.equal(nativeStorage.hasActiveUnlockSessionCache("other_owner", tSave + 1000), false);
    const uidDigest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("uid_market"));
    const uidOwner = [...new Uint8Array(uidDigest)]
      .map((v) => v.toString(16).padStart(2, "0"))
      .join("");
    await nativeStorage.saveUnlockSessionCache({
      ...baseArgs,
      ownerSubject: uidOwner,
      secretBytes: crypto.getRandomValues(new Uint8Array(32)),
      nowMs: Date.now(),
    });
    let marketAvailable = 0;
    const stopMarketWatch = bridge.EncryptedVaultSession.watchUnlock(
      "uid_market",
      () => marketAvailable++,
      () => {},
    );
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(marketAvailable, 1);
    stopMarketWatch();
    bridge.EncryptedVaultSession.lockSharedUnlock("uid_market");
    assert.equal(nativeStorage.hasActiveUnlockSessionCache(uidOwner), false);
  } finally {
    env.cleanup();
  }
});
