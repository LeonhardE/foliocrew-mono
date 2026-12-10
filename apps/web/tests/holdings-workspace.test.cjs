const cacheContracts = require("./resource-library-helpers.cjs").compile(
  "../lib/workspace-cache.ts",
);
const assert = require("node:assert/strict");
const { webcrypto } = require("node:crypto");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { transformSync } = require("next/dist/build/swc");
const compile = (file, imports, globals = {}) => {
  const { code } = transformSync(readFileSync(path.join(__dirname, file), "utf8"), {
    filename: file,
    jsc: { parser: { syntax: "typescript" }, target: "es2022" },
    module: { type: "commonjs" },
  });
  const module = { exports: {} };
  vm.runInNewContext(code, {
    module,
    exports: module.exports,
    crypto: webcrypto,
    TextEncoder,
    Uint8Array,
    AbortController,
    require: (name) => {
      if (["@/lib/resource-display", "../resource-display"].includes(name))
        return (
          imports[name] ??
          require("./resource-library-helpers.cjs").compile("../lib/resource-display.ts")
        );
      if (name === "../display-name-contract")
        return require("./resource-library-helpers.cjs").compile("../lib/display-name-contract.ts");
      if (name === "@/lib/holdings-view") return require("./holdings-view-helpers.cjs");
      if (name === "@/lib/holdings-history") return require("./holdings-history-helpers.cjs");
      if (name === "@/lib/workspace-cache") return cacheContracts;
      if (name === "@/lib/agent-connections")
        return require("./resource-library-helpers.cjs").compile("../lib/agent-connections.ts");
      if (name === "@/lib/user-recovery-route")
        return require("./resource-library-helpers.cjs").compile("../lib/user-recovery-route.ts");
      if (name === "@/lib/holdings-facts")
        return require("./resource-library-helpers.cjs").compile("../lib/holdings-facts.ts");
      if (name === "@/lib/reference-history")
        return require("./resource-library-helpers.cjs").compile("../lib/reference-history.ts");
      assert.ok(name in imports, `Unexpected import ${name}`);
      return imports[name];
    },
    window: { setTimeout: () => 1, clearTimeout: () => {} },
    ...globals,
  });
  return module.exports;
};
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((success, failure) => {
    resolve = success;
    reject = failure;
  });
  return { promise, resolve, reject };
};
const heldJson = (value, gate, onRead = () => {}) => {
  let done = false;
  return {
    ok: true,
    status: 200,
    headers: new Headers(),
    body: {
      getReader: () => ({
        async read() {
          if (done) return { done: true };
          done = true;
          onRead();
          await gate.promise;
          return { done: false, value: new TextEncoder().encode(JSON.stringify(value)) };
        },
        async cancel() {},
        releaseLock() {},
      }),
      async cancel() {},
    },
  };
};
const settle = () => new Promise((resolve) => setImmediate(resolve));
const CONTRACT = "folioview.agent-workspace.v2.0";
const source = {
  resourceRef: {
    kind: "holdings",
    sourceService: "portfolio",
    resourceId: "holdings_a",
    incarnation: "inc_a",
  },
  sourceEpoch: 1,
};
const content = {
  state: "ready",
  coverage: { state: "unknown", issues: [] },
  sourceAsOf: null,
  fetchedAt: "2026-10-28T19:00:00Z",
  freshness: "unknown",
  data: {
    kind: "holdings",
    snapshotId: "snapshot_preview",
    accounts: [
      {
        accountId: "masked_a",
        displayName: "Synthetic · ••••4821",
        balances: [],
        positions: [
          {
            symbol: "PRIVATE_SENTINEL",
            name: "Synthetic",
            assetId: "asset_a",
            brokerAssetId: "broker_a",
            assetType: "stock",
            quantity: "2",
            currency: "CAD",
            marketValue: { currency: "CAD", amount: "20" },
            exchange: "XSYN",
          },
        ],
      },
    ],
    excludedAssets: [],
  },
};
const preview = {
  resourceContent: content,
  selectedAccountIds: ["masked_a"],
  accounts: [
    {
      accountId: "masked_a",
      displayName: "Synthetic",
      positionCount: 1,
      excludedCount: 0,
      totals: { CAD: "20" },
    },
  ],
  warnings: [],
  stats: {
    positions: 1,
    excluded: 0,
    duplicates: 0,
    accounts: 1,
    inputRows: 1,
    totals: { CAD: "20" },
  },
  reportDate: "2026-10-22",
};
const vault = {
  vaultId: "vault_a",
  version: 1,
  rootJwk: {},
  rootKeyId: "synthetic",
  registryHistory: [],
  archive: { profile: "folioview.passkey-vault.v1", ownerSubject: "a".repeat(64) },
};

function harness({
  configured = true,
  hubConfigured = true,
  hasVault = true,
  hasSource = true,
  resultCanWrite = true,
  needsDeviceRegistration = false,
  sharedUnlock = false,
  sharedResume = false,
  userVault = false,
  userVaultSources = false,
  now = Date.now,
  viewMode = "sync_required",
  sessionOverrides,
  passkeyMaterial,
  displayModule,
  metadataIdentity = false,
} = {}) {
  let viewReply = null;
  const requests = [];
  const instances = [];
  const sharedLocks = [];
  const commits = [];
  const outboxes = new Map();
  const sourcePackets = new Map();
  const mutations = new Map();
  const sourceStates = new Map();
  let creation = null;
  let deletionPending = null,
    deletionApplied = false,
    deletionWithdrawn = false;
  let deletionFailure = null,
    withdrawalFailure = null,
    deletionCheckFault = null;
  let deletionPrepares = 0,
    deletionFinishes = 0,
    withdrawalPrepares = 0;

  let importPreview = preview;
  let metadataHook = null;
  let metadataReads = 0;
  let mutationFail = null;
  let synchronizeFail = false;
  let mutationHold = null;
  let advanceAuthoritySync = false;
  let sourceCreateFailure = null;
  let mutationPrepares = 0;
  let mutationFinishes = 0;
  let sourcePacketSequence = 0;
  const sourceState = (sourceId) => {
    if (!sourceStates.has(sourceId))
      sourceStates.set(sourceId, {
        epoch: 1,
        authorityVersion: 1,
        state: "active",
        pendingMutationId: null,
      });
    return sourceStates.get(sourceId);
  };
  const mutationReceipt = (packet, state = "pending") => ({
    contractVersion: CONTRACT,
    operationId: packet.operationId,
    action: packet.action,
    resourceRef: packet.source.resourceRef,
    sourceEpoch: packet.source.sourceEpoch + 1,
    state,
    requestedAt: "2026-11-01T00:00:00Z",
    completedAt: state === "acknowledged" ? "2026-11-01T00:00:01Z" : null,
  });
  let passkey = deferred();
  let auth = { status: "authenticated", sessionKey: "owner_a:1", profile: { uid: "owner_a" } };
  let portfolioConfigured = configured;
  let agentHubConfigured = hubConfigured;
  let bodyHold = null;
  let bodyReads = 0;
  let remoteVault = hasVault ? vault : null;
  let sources = hasSource ? [source] : [];
  let readFailure = null;
  let failCommit = false;
  let getCurrentHold = null;
  let outboxHold = null;
  let seals = 0;
  const sealedArguments = [];
  let coherentSnapshot = false;
  let passkeyCalls = 0;
  let creates = 0;
  let receiptFailure = false;
  let prepareFailure = false;
  let snapshotSwap = null;
  let receiptFound = false;
  let successfulHead = 0;
  let latestSnapshot = null;
  let forcedHead = null;
  let opens = 0;
  let snapshotOpenHold = null;
  let resultOpens = 0;
  let resultHold = null;
  let readOnlyUnlocks = 0;
  let strictUnlocks = 0;
  let deviceRegistered = !needsDeviceRegistration;
  let devicePacket = null;
  let deviceApplied = false;
  let deviceConflict = false;
  let registryFailure = null;
  let devicePrepares = 0;
  let deviceAccepts = 0;
  let deviceDiscards = 0;
  let recoveryVerifications = 0;
  let registrationPrepares = 0;
  let loseRegistrationRead = false;
  let loseNextCurrent = false;
  let archivePacket = null;
  let archiveApplied = false;
  let archiveFailure = null;
  let archivePrepares = 0;
  let archiveFinishes = 0;
  let recoveryImports = 0;
  let recoveryExports = 0;
  let replacementCalls = 0;
  let recoveryImportHold = null;
  let recoveryExportHold = null;
  let replacementHold = null;
  let archiveLifecycle = 0;
  let archiveOriginalFence = 0;
  let archiveAuthorized = false;
  let cancellationCommands = null;
  let cancellationFailure = null;
  let archiveDiscards = 0;
  let peerAvailable = () => {},
    peerLocked = () => {};
  const passkeyOptions = [];
  const passkeyArchives = [];
  let managementFault = null;
  const management = () => ({
    vaultId: "vault_a",
    rootKeyId: "synthetic",
    registrySequence: remoteVault?.version ?? 1,
    checkpointDigest: `checkpoint_${remoteVault?.version ?? 1}`,
    keyEpoch: 1,
    currentDeviceId: deviceRegistered
      ? deviceApplied && devicePacket?.action === "rotate"
        ? "device_new"
        : "device_a"
      : null,
    canManage: deviceRegistered && resultCanWrite,
    devices: [
      {
        deviceId: "device_a",
        signingKeyId: "signing_a",
        encryptionKeyId: "encryption_a",
        current: true,
        active: true,
        notBefore: 1000,
        expiresAt: 9999999999,
      },
      {
        deviceId: "device_b",
        signingKeyId: "signing_b",
        encryptionKeyId: "encryption_b",
        current: false,
        active: true,
        notBefore: 1000,
        expiresAt: 9999999999,
      },
    ],
    pendingChange: devicePacket
      ? {
          operationId: devicePacket.operationId,
          action: devicePacket.action,
          deviceId: devicePacket.deviceId,
          newDeviceId: devicePacket.newDeviceId,
          state: deviceConflict ? "conflict" : deviceApplied ? "applied" : "ready",
        }
      : null,
  });
  let index = 0;
  let dirty = false;
  const cells = [];
  const effects = [];
  const changed = (before, after) =>
    !before || after.some((value, position) => value !== before[position]);
  class Session {
    static lockSharedUnlock(uid) {
      sharedLocks.push(uid);
      sharedResume = false;
    }
    static supportsSharedUnlock() {
      return sharedUnlock;
    }
    static watchUnlock(_uid, available, locked) {
      peerAvailable = available;
      peerLocked = locked;
      return () => {
        peerAvailable = peerLocked = () => {};
      };
    }
    static async hasArchiveDeletion(uid) {
      return deletionPending?.uid === uid;
    }
    constructor(uid, options) {
      this.uid = uid;
      this.options = options;
      this.locked = false;
      instances.push(this);
      if (sessionOverrides) Object.assign(this, sessionOverrides(this));
    }
    lock() {
      this.locked = true;
    }
    release() {
      this.locked = true;
    }
    async resumeUnlock() {
      if (resultHold) await resultHold.promise;
      return sharedResume ? { canWriteState: resultCanWrite && deviceRegistered } : null;
    }
    async prepareCreate() {
      if (prepareFailure) throw { code: "untrusted_vault" };
    }
    async beginCreate() {
      return {
        operationId: "create_operation",
        vaultId: "vault_a",
        rootJwk: {},
        rootKeyId: "synthetic",
        registryBundle: {},
        archive: {},
      };
    }
    async unlock() {
      strictUnlocks++;
      return { needsDeviceRegistration: !deviceRegistered };
    }
    async unlockForResults() {
      readOnlyUnlocks++;
      return { canWriteState: resultCanWrite && deviceRegistered };
    }
    async acceptResultVault() {
      if (this.locked) throw { code: "locked" };
      return { canWriteState: resultCanWrite && deviceRegistered };
    }
    async openResult() {
      resultOpens++;
      if (resultHold) await resultHold.promise;
      return {
        title: "PRIVATE_RESULT",
        summary: "Private",
        sections: [],
        citations: [],
        limitations: [],
      };
    }
    async openTask() {
      resultOpens++;
      if (resultHold) await resultHold.promise;
      return { name: "PRIVATE_TASK" };
    }
    async ownerAgentCall() {
      resultOpens++;
      if (resultHold) await resultHold.promise;
      return { publicPacket: true };
    }
    async publicAgentAnchor() {
      return this.ownerAgentCall();
    }
    async prepareAgentRegistration() {
      return this.ownerAgentCall();
    }
    async signAgentGrants() {
      return this.ownerAgentCall();
    }
    async sealAgentPreparation() {
      return this.ownerAgentCall();
    }
    async signResultState() {
      if (!resultCanWrite) throw { code: "key_revoked" };
      return {
        operationId: "state_operation",
        authorKeyId: "author",
        command: { protected: "opaque", payload: "opaque", signature: "opaque" },
      };
    }
    async taskAuthority() {
      if (!resultCanWrite || !deviceRegistered) throw { code: "key_revoked" };
      return {
        registrySequence: 1,
        checkpointDigest: "a".repeat(64),
        keyEpoch: 1,
        recipientKeyIds: ["r".repeat(43), "s".repeat(43)],
      };
    }
    async acceptVault() {
      if (this.locked) throw { code: "locked" };
    }
    async prepareDeviceRegistration() {
      registrationPrepares++;
      return { operationId: "device_operation", expectedVersion: 1, registryBundle: {} };
    }
    async deviceManagement() {
      if (this.locked) throw { code: "locked" };
      if (managementFault) throw { code: managementFault };
      return management();
    }
    async loadDeviceChange() {
      if (this.locked) throw { code: "locked" };
      return devicePacket;
    }
    async prepareDeviceChange({ action, deviceId }) {
      if (this.locked) throw { code: "locked" };
      devicePrepares++;
      devicePacket ??= {
        operationId: `device_change_operation_${devicePrepares}`,
        expectedVersion: remoteVault.version,
        registryBundle: { synthetic: true },
        action,
        deviceId,
        replacedKeyIds: ["signing_a", "encryption_a"],
        newDeviceId: action === "rotate" ? "device_new" : null,
        newKeyIds: action === "rotate" ? ["new_signing", "new_encryption"] : [],
      };
      return devicePacket;
    }
    async acceptDeviceChange() {
      if (this.locked || !deviceApplied) throw { code: "device_change_pending" };
      deviceAccepts++;
      devicePacket = null;
      return management();
    }
    async discardDeviceChange(_vault, operationId) {
      if (this.locked || !deviceConflict || operationId !== devicePacket?.operationId)
        throw { code: "device_change_pending" };
      deviceDiscards++;
      devicePacket = null;
    }
    async verifyRecovery() {
      if (this.locked) throw { code: "locked" };
      if (resultHold) await resultHold.promise;
      recoveryVerifications++;
      return {
        vaultId: "vault_a",
        rootKeyId: "synthetic",
        registrySequence: remoteVault.version,
        recoveryKeyId: "recovery_synthetic",
        checkpointDigest: `checkpoint_${remoteVault.version}`,
        verifiedAt: 1000,
      };
    }
    async hasArchiveDeletion() {
      return deletionPending?.uid === this.uid;
    }
    async prepareArchiveDeletion(_vault, lifecycle) {
      if (this.locked) throw { code: "locked" };
      deletionPrepares++;
      const packet = {
        operationId: "synthetic_deletion_original_0001",
        body: { contractVersion: CONTRACT, command: { public: "synthetic_root_command" } },
      };
      deletionPending = {
        uid: this.uid,
        packet,
        withdrawal: null,
        lifecycleVersion: lifecycle.lifecycleVersion,
      };
      return packet;
    }
    async inspectArchiveDeletion(_vault, lifecycle) {
      if (!deletionPending) return null;
      if (this.locked || deletionPending.uid !== this.uid) throw { code: "wrong_account" };
      return {
        operationId: deletionPending.packet.operationId,
        commandFingerprint: "d".repeat(64),
        outcome: lifecycle.deletionOutcome,
        canWithdraw: lifecycle.deletionOutcome === "unresolved",
        packet: deletionPending.packet,
        withdrawal: deletionPending.withdrawal,
      };
    }
    async unlockForArchiveDeletion() {
      if (this.locked) throw { code: "locked" };
      this.withdrawalRoot = true;
    }
    async prepareArchiveWithdrawal() {
      if (!this.withdrawalRoot || this.locked) throw { code: "archive_deletion_unlock_required" };
      withdrawalPrepares++;
      deletionPending.withdrawal ??= {
        operationId: "synthetic_withdraw_original_0001",
        body: {
          contractVersion: CONTRACT,
          command: { public: "synthetic_withdrawal_command" },
          deletionCommand: deletionPending.packet.body.command,
        },
      };
      return deletionPending.withdrawal;
    }
    async finishArchiveDeletion(_vault, lifecycle) {
      if (!deletionPending || lifecycle.deletionOutcome === "unresolved")
        throw { code: "archive_deletion_unknown" };
      deletionFinishes++;
      deletionPending = null;
      return lifecycle.deletionOutcome;
    }
    async verifyLifecycle() {
      if (this.locked) throw { code: "locked" };
    }
    async createRecoveryKit() {
      if (this.locked) throw { code: "locked" };
      recoveryExports++;
      if (recoveryExportHold) await recoveryExportHold.promise;
      return {
        file: '{"ciphertext":"SYNTHETIC_ENCRYPTED_KIT"}',
        code: "R".repeat(43),
        createdAt: 1793386800,
      };
    }
    async importRecoveryKit(_vault, _lifecycle, file, code) {
      recoveryImports++;
      if (recoveryImportHold) await recoveryImportHold.promise;
      if (this.locked) throw { code: "locked" };
      if (file !== '{"ciphertext":"SYNTHETIC_ENCRYPTED_KIT"}' || code !== "R".repeat(43))
        throw { code: "unlock_failed" };
    }
    async prepareArchiveChange(_vault, _lifecycle, material, mode) {
      if (this.locked) throw { code: "locked" };
      archivePrepares++;
      archiveOriginalFence = mode === "recovery" ? archiveLifecycle + 1 : archiveLifecycle;
      archivePacket ??= {
        operationId: "archive_original_operation",
        mode,
        archive: {
          ...remoteVault.archive,
          credentialId: material.credentialId,
          prfSalt: material.prfSalt,
          ciphertext: "SYNTHETIC_NEW_CIPHER",
        },
        command: {
          protected: "public_signed_root",
          payload: "opaque_bound_digest",
          signature: "public_signature",
        },
        ...(mode === "recovery"
          ? {
              authorization: {
                operationId: "authorization_original_operation",
                command: {
                  protected: "public_root",
                  payload: "opaque_bound_approval",
                  signature: "public_signature",
                },
              },
            }
          : {}),
      };
      return archivePacket;
    }
    async getArchiveChange() {
      if (this.locked) throw { code: "locked" };
      return archivePacket
        ? {
            packet: archivePacket,
            state: archiveApplied
              ? "applied"
              : archiveLifecycle > archiveOriginalFence
                ? "conflict"
                : "ready",
          }
        : null;
    }
    async inspectArchiveChange() {
      return archivePacket
        ? {
            operationId: archivePacket.operationId,
            mode: archivePacket.mode,
            archive: archivePacket.archive,
          }
        : null;
    }
    async finishArchiveChange(_vault, _lifecycle, operationId) {
      if (this.locked || !archiveApplied || operationId !== archivePacket?.operationId)
        throw { code: "archive_change_pending" };
      archiveFinishes++;
      if (archivePacket.mode === "recovery") deviceRegistered = false;
      archivePacket = null;
    }
    async prepareArchiveCancellation() {
      if (this.locked || !archivePacket) throw { code: "locked" };
      if (archiveApplied) throw { code: "archive_change_unknown" };
      if (archiveLifecycle > archiveOriginalFence && !archiveAuthorized) return { commands: [] };
      cancellationCommands ??= [
        {
          operationId: "cancel_authorize_original",
          action: "recovery_authorize",
          authorizationId: "cancel_authorization_original",
          command: {
            protected: "public_root",
            payload: "bound_cancel_approval",
            signature: "signature",
          },
        },
        {
          operationId: "cancel_revoke_original",
          action: "recovery_revoke",
          authorizationId: "cancel_authorization_original",
          command: {
            protected: "public_root",
            payload: "bound_cancel_revoke",
            signature: "signature",
          },
        },
      ];
      return { commands: archiveAuthorized ? cancellationCommands.slice(1) : cancellationCommands };
    }
    async discardArchiveChange(_vault, _lifecycle, operationId) {
      if (
        this.locked ||
        archiveApplied ||
        archiveLifecycle <= archiveOriginalFence ||
        archiveAuthorized ||
        operationId !== archivePacket?.operationId
      )
        throw { code: "archive_change_unknown" };
      archiveDiscards++;
      archivePacket = null;
    }
    async signSource(sourceId) {
      creates++;
      return {
        operationId: "source_operation",
        command: { opaque: true },
        authorKeyId: "author_a",
        sourceId,
      };
    }
    async loadSourceCreation() {
      return creation;
    }
    async prepareSourceCreation(sourceId) {
      if (creation) throw { code: "source_creation_pending" };
      creation = await this.signSource(sourceId);
      return creation;
    }
    async finishSourceCreation(packet, selected) {
      assert.equal(packet.sourceId, selected.resourceRef.resourceId);
      assert.equal(creation?.operationId, packet.operationId);
      creation = null;
    }
    async discardSourceCreation(packet) {
      if (creation?.operationId !== packet.operationId) throw { code: "operation_conflict" };
      creation = null;
    }
    async loadSourceMutation(sourceId) {
      return sourcePackets.get(this.uid + ":" + sourceId) ?? null;
    }
    async pendingRemovedSources(current) {
      return [...sourcePackets.entries()]
        .filter(
          ([key, packet]) =>
            key.startsWith(this.uid + ":") &&
            packet.action === "delete" &&
            !current.some((s) => s.resourceRef.resourceId === packet.source.resourceRef.resourceId),
        )
        .map(([, packet]) => packet);
    }
    async finishAbsentDeletion(packet) {
      assert.equal(packet.action, "delete");
      const key = this.uid + ":" + packet.source.resourceRef.resourceId;
      assert.equal(sourcePackets.get(key)?.operationId, packet.operationId);
      sourcePackets.delete(key);
    }
    async prepareSourceMutation({ source: selected, expectedVersion, action }) {
      if (
        (await this.loadOutbox()) ||
        (await this.loadSourceMutation(selected.resourceRef.resourceId))
      )
        throw { code: "source_mutation_pending" };
      mutationPrepares++;
      const packet = {
        operationId: "synthetic_source_mutation_" + ++sourcePacketSequence,
        authorKeyId: "author_a",
        action,
        source: selected,
        body: {
          contractVersion: CONTRACT,
          expectedVersion,
          expectedSourceEpoch: selected.sourceEpoch,
          command: { opaque: true },
        },
      };
      sourcePackets.set(this.uid + ":" + selected.resourceRef.resourceId, packet);
      return packet;
    }
    async verifySourceMutationReceipt(packet, receipt) {
      if (
        receipt.operationId !== packet.operationId ||
        receipt.action !== packet.action ||
        receipt.sourceEpoch !== packet.source.sourceEpoch + 1
      )
        throw { code: "invalid_response" };
    }
    async finishSourceMutation(packet, receipt) {
      await this.verifySourceMutationReceipt(packet, receipt);
      if (receipt.state !== "acknowledged") throw { code: "invalid_response" };
      if (
        sourcePackets.get(this.uid + ":" + packet.source.resourceRef.resourceId)?.operationId !==
        packet.operationId
      )
        throw { code: "operation_conflict" };
      mutationFinishes++;
      sourcePackets.delete(this.uid + ":" + packet.source.resourceRef.resourceId);
    }
    async discardSourceMutation(packet, currentSource, signal, authorityVersion) {
      assert.ok(
        currentSource.sourceEpoch >= packet.source.sourceEpoch &&
          (currentSource.sourceEpoch > packet.source.sourceEpoch ||
            authorityVersion > packet.body.expectedVersion),
      );
      sourcePackets.delete(this.uid + ":" + packet.source.resourceRef.resourceId);
    }
    async sealSnapshot({ source: selected, expectedRevision, content: sealedContent }) {
      sealedArguments.push(
        structuredClone({ source: selected, expectedRevision, content: sealedContent }),
      );
      seals++;
      const pending = {
        snapshotId: seals === 1 ? "snapshot_encrypted" : `snapshot_encrypted_${seals}`,
        operationId: seals === 1 ? "snapshot_operation" : `snapshot_operation_${seals}`,
        authorKeyId: "author_a",
        expectedRevision,
        source: selected,
        carrier: {
          signedObject: {
            protected: "public",
            payload: "opaque_ciphertext",
            signature: "signature",
          },
        },
      };
      outboxes.set(this.uid, pending);
      return pending;
    }
    async loadOutbox() {
      if (outboxHold) return outboxHold.promise;
      return outboxes.get(this.uid) ?? null;
    }
    async clearOutbox() {
      outboxes.delete(this.uid);
    }
    async verifyReceipt(pending, receipt) {
      if (receiptFailure || receipt.stableOperationId !== pending.operationId)
        throw { code: "invalid_data" };
    }
    async openSnapshot(snapshot) {
      opens++;
      if (snapshotOpenHold) await snapshotOpenHold.promise;
      return coherentSnapshot
        ? {
            ...structuredClone(content),
            data: { ...structuredClone(content.data), snapshotId: snapshot.receipt.snapshotId },
          }
        : content;
    }
  }
  let failRetiredCleanup = false;
  const archiveState = () => ({
    contractVersion: CONTRACT,
    profile: "folioview.vault-lifecycle.v1",
    vaultId: remoteVault.vaultId,
    rootKeyId: remoteVault.rootKeyId,
    archive: remoteVault.archive,
    lifecycleVersion: archiveLifecycle,
    vaultVersion: remoteVault.version,
    archiveRevision: Number(archiveApplied) + Number(deletionApplied),
    archiveDigest: deletionApplied ? "0".repeat(64) : "a".repeat(64),
    registrySequence: remoteVault.version,
    checkpointDigest: "c".repeat(64),
    keyEpoch: 1,
    pendingAuthorization: null,
    deletionOutcome: deletionApplied ? "deleted" : deletionWithdrawn ? "withdrawn" : "unresolved",
  });
  const requestPrivate = async (service, route, owner, options = {}) => {
    requests.push({ service, route, owner, options });
    if (userVault && route === "/api/v3/private-resources/vaults/current/read")
      return Response.json({
        ...options.json,
        vault: remoteVault,
        proof: {
          archiveLifecycle: { state: archiveState(), originalCheckpoints: [] },
          sources: userVaultSources
            ? sources.map(({ resourceRef: ref, sourceEpoch }) => ({
                state: "active",
                binding: { ref, sourceEpoch },
              }))
            : [],
        },
      });
    if (
      userVault &&
      route === "/api/v3/private-resources/vaults/vault_a/archive-lifecycle/removal"
    ) {
      const { action, ...scope } = options.json;
      if (action === "delete" && !deletionApplied) {
        deletionApplied = true;
        archiveLifecycle++;
        remoteVault = { ...remoteVault, archive: null };
      }
      return Response.json({
        ...scope,
        result: {
          operationId: scope.operationId,
          commandFingerprint: "d".repeat(64),
          vaultVersion: remoteVault.version,
          lifecycleVersion: archiveLifecycle,
          outcome: archiveState().deletionOutcome,
        },
      });
    }
    if (userVault && route === "/api/v2/vaults/vault_a/retired-archive-cleanup") {
      if (failRetiredCleanup) return new Response("{}", { status: 503 });
      return Response.json({
        contractVersion: CONTRACT,
        vaultId: remoteVault.vaultId,
        remaining: 0,
      });
    }
    if (route.startsWith("/api/v3/holdings/sources/") && route.endsWith("/view/query")) {
      if (viewReply) return typeof viewReply === "function" ? viewReply(route, options) : viewReply;
      const resourceId = route.split("/")[5];
      const selected = sources.find((s) => s.resourceRef.resourceId === resourceId) ?? source;
      const meta = sourceState(resourceId);
      const metadata = {
        contractVersion: CONTRACT,
        ownerSubject: remoteVault.archive.ownerSubject,
        sourceId: resourceId,
        vaultId: remoteVault.vaultId,
        resourceRef: selected.resourceRef,
        sourceEpoch: meta.epoch,
        revision: forcedHead ?? successfulHead,
        snapshotId: forcedHead ? "snapshot_remote_newer" : latestSnapshot,
        snapshotSourceEpoch: latestSnapshot ? 1 : null,
        authorityVersion: meta.authorityVersion,
        state: meta.state,
        pendingMutationId: meta.pendingMutationId,
      };
      const signed = { protected: "opaque", payload: "opaque", signature: "A".repeat(86) };
      const snapshot =
        metadata.snapshotId === null
          ? null
          : {
              contractVersion: CONTRACT,
              carrier: { contractVersion: CONTRACT, signedObject: signed },
              keyProofs: { checkpoint: signed, certificates: [signed] },
              receipt: {
                contractVersion: CONTRACT,
                vaultId: remoteVault.vaultId,
                resourceRef: selected.resourceRef,
                snapshotId: metadata.snapshotId,
                revision: metadata.revision,
                sourceEpoch: 1,
                stableOperationId: "synthetic_view_operation_0001",
                envelopeFingerprint: "a".repeat(64),
                snapshotPath: `/api/v2/holdings/sources/${resourceId}/snapshots/${metadata.snapshotId}`,
                storedAt: "2026-10-28T19:00:00Z",
              },
            };
      return Response.json({
        contractVersion: CONTRACT,
        profile: "folioview.owner-holdings-view.v1",
        vaultId: remoteVault.vaultId,
        sourceId: resourceId,
        mode: viewMode,
        metadata: viewMode === "complete" ? metadata : null,
        snapshot: viewMode === "complete" ? snapshot : null,
      });
    }

    if (route === "/api/v2/vaults/current") {
      if (getCurrentHold) return getCurrentHold.promise;
      if (loseNextCurrent) {
        loseNextCurrent = false;
        return new Response("{}", { status: 503 });
      }
      return new Response(
        JSON.stringify({ contractVersion: CONTRACT, vault: remoteVault, sources }),
      );
    }
    if (route === "/api/v2/vaults") {
      remoteVault = vault;
      return new Response(JSON.stringify({ contractVersion: CONTRACT, vault }));
    }
    if (route === "/api/v2/vaults/vault_a/archive-deletion-checks") {
      return new Response(
        JSON.stringify({
          contractVersion: CONTRACT,
          profile: "folioview.vault-lifecycle.v1",
          operationId: deletionPending.packet.operationId,
          commandFingerprint: "d".repeat(64),
          vaultVersion: remoteVault.version,
          lifecycleVersion: archiveLifecycle,
          outcome:
            deletionCheckFault ??
            (deletionApplied ? "deleted" : deletionWithdrawn ? "withdrawn" : "unresolved"),
        }),
      );
    }
    if (route === "/api/v2/vaults/vault_a/archive-deletions") {
      if (!deletionApplied && deletionFailure !== "before") {
        deletionApplied = true;
        archiveLifecycle++;
        remoteVault = { ...remoteVault, archive: null };
      }
      if (deletionFailure) throw { code: "service_unavailable" };
      return new Response(
        JSON.stringify({
          contractVersion: CONTRACT,
          profile: "folioview.vault-lifecycle.v1",
          receipt: { operationId: options.headers["Idempotency-Key"] },
        }),
      );
    }
    if (route === "/api/v2/vaults/vault_a/archive-deletion-withdrawals") {
      if (deletionApplied) throw { code: "version_conflict" };
      if (!deletionWithdrawn && withdrawalFailure !== "before") {
        deletionWithdrawn = true;
        archiveLifecycle++;
      }
      if (withdrawalFailure) throw { code: "service_unavailable" };
      return new Response(
        JSON.stringify({
          contractVersion: CONTRACT,
          profile: "folioview.vault-lifecycle.v1",
          receipt: { operationId: options.headers["Idempotency-Key"] },
        }),
      );
    }
    if (
      route === "/api/v2/vaults/vault_a/archive" ||
      (metadataIdentity && route === `/api/v2/vaults/${remoteVault.vaultId}/archive`)
    ) {
      if (options.method === "PUT") {
        if (archiveFailure !== "before") {
          archiveApplied = true;
          archiveLifecycle++;
          remoteVault = { ...remoteVault, archive: options.json.archive };
        }
        if (archiveFailure) throw { code: "service_unavailable" };
        return new Response(
          JSON.stringify({
            contractVersion: CONTRACT,
            profile: "folioview.vault-lifecycle.v1",
            receipt: { operationId: options.headers["Idempotency-Key"] },
          }),
        );
      }
      return new Response(
        JSON.stringify({
          ...archiveState(),
        }),
      );
    }
    if (route === "/api/v2/vaults/vault_a/recovery-authorizations") {
      if (!archiveAuthorized) archiveLifecycle++;
      archiveAuthorized = true;
      return new Response(
        JSON.stringify({
          contractVersion: CONTRACT,
          profile: "folioview.vault-lifecycle.v1",
          receipt: { operationId: options.headers["Idempotency-Key"] },
        }),
      );
    }
    if (route.includes("/recovery-authorizations/") && route.endsWith("/revoke")) {
      if (cancellationFailure === "before") throw { code: "service_unavailable" };
      if (archiveAuthorized) archiveLifecycle++;
      archiveAuthorized = false;
      if (cancellationFailure === "after") throw { code: "service_unavailable" };
      return new Response(
        JSON.stringify({
          contractVersion: CONTRACT,
          profile: "folioview.vault-lifecycle.v1",
          receipt: { operationId: options.headers["Idempotency-Key"] },
        }),
      );
    }
    if (route.startsWith("/api/v2/vaults/vault_a/archive-operations/")) {
      if (archiveApplied)
        return new Response(
          JSON.stringify({
            contractVersion: CONTRACT,
            profile: "folioview.vault-lifecycle.v1",
            receipt: { operationId: route.split("/").at(-1) },
          }),
        );
      return new Response(
        JSON.stringify({
          contractVersion: CONTRACT,
          error: { code: "not_found", retryable: false, requestId: "synthetic_request" },
        }),
        { status: 404 },
      );
    }
    if (route === "/api/v2/vaults/vault_a/registry") {
      if (devicePacket) {
        if (registryFailure !== "before") {
          deviceApplied = true;
          remoteVault = { ...remoteVault, version: remoteVault.version + 1 };
        }
        if (registryFailure) throw { code: "service_unavailable" };
      } else {
        deviceRegistered = true;
        remoteVault = { ...remoteVault, version: remoteVault.version + 1 };
        if (loseRegistrationRead) loseNextCurrent = true;
      }
      return new Response(JSON.stringify({ contractVersion: CONTRACT }));
    }
    if (route.endsWith("/authority-token"))
      return new Response(
        JSON.stringify({
          contractVersion: CONTRACT,
          token: "synthetic_delegation",
          expiresAt: "2026-10-28T19:01:00Z",
        }),
      );
    if (route.endsWith("/authority-sync")) {
      const meta = sourceState(route.split("/")[5]);
      if (advanceAuthoritySync) {
        advanceAuthoritySync = false;
        meta.authorityVersion++;
      }
      return new Response(
        JSON.stringify({
          contractVersion: CONTRACT,
          sourceEpoch: meta.epoch,
          authorityVersion: meta.authorityVersion,
        }),
      );
    }
    if (route.includes("/holdings-sources/")) {
      const resourceId = route.split("/").at(-1);
      if (sourceCreateFailure === "before") throw { code: "service_unavailable" };
      if (!sources.some((s) => s.resourceRef.resourceId === resourceId))
        sources.push({ ...source, resourceRef: { ...source.resourceRef, resourceId } });
      if (sourceCreateFailure === "after") throw { code: "service_unavailable" };
      return new Response(
        JSON.stringify({
          contractVersion: CONTRACT,
          source: sources.find((s) => s.resourceRef.resourceId === resourceId),
        }),
      );
    }
    if (route.includes("/mutations/")) {
      const sourceId = route.split("/")[5];
      const meta = sourceState(sourceId);
      const operation = options.headers?.["Idempotency-Key"];
      const pathId = route.split("/").at(-1);
      if (options.method === "POST" && ["fence", "disconnect", "delete"].includes(pathId)) {
        const packet = sourcePackets.get(auth.profile.uid + ":" + sourceId);
        assert.equal(packet.operationId, operation);
        if (mutationFail === "before") throw { code: "service_unavailable" };
        mutations.set(operation, mutationReceipt(packet));
        meta.epoch++;
        meta.authorityVersion++;
        meta.state = "revoking";
        meta.pendingMutationId = operation;
        if (mutationFail === "after") throw { code: "service_unavailable" };
        return new Response(JSON.stringify(mutations.get(operation)), { status: 202 });
      }
      if (pathId === "synchronize") {
        if (mutationHold) await mutationHold.promise;
        if (synchronizeFail === true) throw { code: "service_unavailable" };
        const op = route.split("/").at(-2);
        const receipt = mutations.get(op);
        if (receipt.state !== "acknowledged") {
          receipt.state = "acknowledged";
          receipt.completedAt = "2026-11-01T00:00:01Z";
          meta.state = { fence: "active", disconnect: "disconnected", delete: "deleted" }[
            receipt.action
          ];
          meta.pendingMutationId = null;
          meta.authorityVersion++;
          sources = sources.map((s) =>
            s.resourceRef.resourceId === sourceId ? { ...s, sourceEpoch: meta.epoch } : s,
          );
          if (receipt.action === "delete") {
            sources = sources.filter((s) => s.resourceRef.resourceId !== sourceId);
            mutations.delete(op);
            if (synchronizeFail === "after") throw { code: "service_unavailable" };
          }
        }
        return new Response(JSON.stringify(receipt));
      }
      if (mutations.has(pathId)) return new Response(JSON.stringify(mutations.get(pathId)));
      return new Response(
        JSON.stringify({
          contractVersion: CONTRACT,
          error: { code: "not_found", retryable: false, requestId: "synthetic_missing" },
        }),
        { status: 404 },
      );
    }
    if (route.includes("/snapshots/") && options.method === "PUT") {
      commits.push({
        owner,
        body: JSON.stringify(options.json),
        key: options.headers["Idempotency-Key"],
      });
      if (failCommit)
        return new Response("{}", { status: typeof failCommit === "number" ? failCommit : 503 });
      successfulHead++;
      latestSnapshot = route.split("/").at(-1);
      return new Response(
        JSON.stringify({
          contractVersion: CONTRACT,
          stableOperationId: options.headers["Idempotency-Key"],
        }),
      );
    }
    if (route.includes("/snapshots/")) {
      const selected =
        sources.find((s) => s.resourceRef.resourceId === route.split("/")[5]) ?? source;
      const receipt = {
        snapshotId: route.split("/").at(-1),
        revision: forcedHead ?? successfulHead,
        sourceEpoch: 1,
        resourceRef: selected.resourceRef,
        snapshotPath: route,
      };
      if (snapshotSwap === "older") {
        receipt.snapshotId = "older_signed_snapshot";
        receipt.revision = 0;
        receipt.snapshotPath = route.replace("snapshot_encrypted", "older_signed_snapshot");
      }
      if (snapshotSwap === "revision") receipt.revision = 2;
      if (snapshotSwap === "epoch") receipt.sourceEpoch = 2;
      const text = JSON.stringify({
        contractVersion: CONTRACT,
        carrier: { opaque: true },
        receipt,
      });
      if (bodyHold) return heldJson(JSON.parse(text), bodyHold, () => bodyReads++);
      return new Response(text);
    }
    if (route.includes("/operations/")) {
      if (receiptFound)
        return new Response(
          JSON.stringify({ contractVersion: CONTRACT, stableOperationId: route.split("/").at(-1) }),
        );
      return new Response(
        JSON.stringify({
          contractVersion: CONTRACT,
          error: { code: "not_found", retryable: false, requestId: "synthetic_request" },
        }),
        { status: 404 },
      );
    }
    if (route.startsWith("/api/v2/holdings/sources/")) {
      if (readFailure) return new Response("{}", { status: readFailure });
      const selected =
        sources.find((s) => s.resourceRef.resourceId === route.split("/")[5]) ?? source;
      const meta = sourceState(selected.resourceRef.resourceId);
      metadataReads++;
      metadataHook?.(meta, metadataReads);
      return new Response(
        JSON.stringify({
          contractVersion: CONTRACT,
          resourceRef: selected.resourceRef,
          ownerSubject: metadataIdentity ? remoteVault.archive.ownerSubject : "a".repeat(64),
          sourceId: selected.resourceRef.resourceId,
          vaultId: metadataIdentity ? remoteVault.vaultId : "vault_a",
          authorityVersion: meta.authorityVersion,
          state: meta.state,
          pendingMutationId: meta.pendingMutationId,
          sourceEpoch: meta.epoch,
          snapshotSourceEpoch: latestSnapshot ? 1 : null,
          revision: forcedHead ?? successfulHead,
          snapshotId: forcedHead ? "snapshot_remote_newer" : latestSnapshot,
        }),
      );
    }
    throw new Error(`Unexpected path ${route}`);
  };
  const React = {
    useState(initial) {
      const slot = index++;
      cells[slot] ??= { state: typeof initial === "function" ? initial() : initial };
      return [
        cells[slot].state,
        (next) => {
          const value = typeof next === "function" ? next(cells[slot].state) : next;
          dirty ||= !Object.is(cells[slot].state, value);
          cells[slot].state = value;
        },
      ];
    },
    useRef(current) {
      const slot = index++;
      cells[slot] ??= { current };
      return cells[slot];
    },
    useCallback(callback, dependencies) {
      const slot = index++;
      if (!cells[slot] || changed(cells[slot].dependencies, dependencies))
        cells[slot] = { callback, dependencies };
      return cells[slot].callback;
    },
    useEffect(effect, dependencies) {
      const slot = index++;
      if (!cells[slot] || changed(cells[slot].dependencies, dependencies))
        effects.push({ slot, effect, dependencies });
    },
  };
  const visibilityListeners = new Set();
  const document = {
    visibilityState: "visible",
    addEventListener: (_event, callback) => visibilityListeners.add(callback),
    removeEventListener: (_event, callback) => visibilityListeners.delete(callback),
  };
  const { useHoldingsWorkspace } = compile(
    "../components/useHoldingsWorkspace.ts",
    {
      react: React,
      "@/lib/resource-display": displayModule,
      "@/components/AuthProvider": {
        useAuth: () => ({
          ...auth,
          portfolioConfigured,
          agentHubConfigured,
          ownerCapabilities: { userVault },
          requestPrivate,
          signIn: async () => {},
        }),
      },
      "@/lib/holdings-csv": {
        HOLDINGS_CSV_MAX_BYTES: 4194304,
        HoldingsCsvError: class HoldingsCsvError extends Error {},
        parseHoldingsCsv: async () => importPreview,
        selectHoldingsAccounts: (input) => input,
      },
      "@/lib/encrypted-vault": { EncryptedVaultSession: Session },
      "@/lib/encrypted-passkey": {
        createVaultPasskey: async (_uid, options) => {
          passkeyCalls++;
          passkeyOptions.push(options);
          return passkey.promise;
        },
        unlockVaultPasskey: async (archive, options) => {
          passkeyCalls++;
          passkeyOptions.push(options);
          passkeyArchives.push(archive);
          return passkey.promise;
        },
        replaceVaultPasskey: async (_uid, _archive, options) => {
          replacementCalls++;
          passkeyOptions.push(options);
          if (replacementHold) return replacementHold.promise;
          return {
            credentialId: "new_credential",
            prfSalt: "new_salt",
            secret: new ArrayBuffer(32),
          };
        },
      },
    },
    {
      document,
      Date: class extends Date {
        static now() {
          return now();
        }
      },
    },
  );
  function render({ flush = true, start = true } = {}) {
    let model;
    do {
      dirty = false;
      index = 0;
      model = useHoldingsWorkspace(start);
      if (flush)
        for (const { slot, effect, dependencies } of effects.splice(0)) {
          cells[slot]?.cleanup?.();
          cells[slot] = { dependencies, cleanup: effect() };
        }
    } while (flush && dirty);
    return model;
  }
  return {
    render,
    document,
    setRemoteVault(value) {
      remoteVault = structuredClone(value);
    },
    setViewReply(value) {
      viewReply = value;
    },
    requests,
    instances,
    peerUnlock() {
      sharedResume = true;
      peerAvailable();
    },
    peerLock() {
      sharedResume = false;
      peerLocked();
    },
    deletionPending: () => deletionPending,
    deletionCounts: () => ({
      prepares: deletionPrepares,
      finishes: deletionFinishes,
      withdrawals: withdrawalPrepares,
    }),
    failRetiredCleanup(value) {
      failRetiredCleanup = value;
    },
    failDeletion(value) {
      deletionFailure = value;
    },
    failWithdrawal(value) {
      withdrawalFailure = value;
    },
    misreportDeletion(value) {
      deletionCheckFault = value;
    },
    waitForPasskey() {
      passkey = deferred();
    },
    visibility(value) {
      document.visibilityState = value ? "visible" : "hidden";
      for (const callback of visibilityListeners) callback();
    },
    commits,
    sealedArguments,
    useCoherentSnapshot() {
      coherentSnapshot = true;
    },
    outboxes,
    sourcePackets,
    mutations,
    sourceState,
    metadataHook(value) {
      metadataHook = value;
      metadataReads = 0;
    },
    failMutation(value) {
      mutationFail = value;
    },
    failSynchronize(value) {
      synchronizeFail = value;
    },
    holdMutation(value) {
      mutationHold = value;
    },
    advanceAuthorityOnNextSync(value = true) {
      advanceAuthoritySync = value;
    },
    failSourceCreate(value) {
      sourceCreateFailure = value;
    },
    creation: () => creation,
    sources: () => sources,
    previewAccounts(ids) {
      importPreview = JSON.parse(JSON.stringify(preview));
      importPreview.resourceContent.data.accounts = ids.map((accountId) => ({
        ...content.data.accounts[0],
        accountId,
      }));
      importPreview.selectedAccountIds = ids;
    },
    advanceSource(epoch, state = "active") {
      const selected = sources.at(-1);
      const meta = sourceState(selected.resourceRef.resourceId);
      meta.epoch = epoch;
      meta.authorityVersion += 2;
      meta.state = state;
      meta.pendingMutationId = null;
      sources = sources.map((s) =>
        s.resourceRef.resourceId === selected.resourceRef.resourceId
          ? { ...s, sourceEpoch: epoch }
          : s,
      );
    },
    mutationCounts: () => ({ prepares: mutationPrepares, finishes: mutationFinishes }),
    auth(next) {
      auth = next;
    },
    configured(next) {
      portfolioConfigured = next;
    },
    hubConfigured(next) {
      agentHubConfigured = next;
    },
    holdBody(next) {
      bodyHold = next;
    },
    holdSnapshotOpen(next) {
      snapshotOpenHold = next;
    },
    bodyReads: () => bodyReads,
    holdCurrent(value) {
      getCurrentHold = value;
    },
    holdOutbox(value) {
      outboxHold = value;
    },
    failCommit(value) {
      failCommit = value;
    },
    failReceipt(value) {
      receiptFailure = value;
    },
    failPrepare(value) {
      prepareFailure = value;
    },
    failRead(status) {
      readFailure = status;
    },
    resolvePasskey() {
      passkey.resolve(
        passkeyMaterial
          ? passkeyMaterial()
          : { credentialId: "credential", prfSalt: "salt", secret: new ArrayBuffer(32) },
      );
    },
    rejectPasskey(code) {
      passkey.reject({ code });
    },
    counts: () => ({
      sharedLocks: [...sharedLocks],
      seals,
      passkeyCalls,
      creates,
      opens,
      resultOpens,
      readOnlyUnlocks,
      strictUnlocks,
      devicePrepares,
      deviceAccepts,
      deviceDiscards,
      recoveryVerifications,
      registrationPrepares,
      archivePrepares,
      archiveFinishes,
      recoveryImports,
      recoveryExports,
      replacementCalls,
      archiveDiscards,
    }),
    holdResult(next) {
      resultHold = next;
    },
    swapSnapshot(value) {
      snapshotSwap = value;
    },
    receiptFound(value) {
      receiptFound = value;
    },
    forceHead(value) {
      forcedHead = value;
    },
    passkeyOptions,
    passkeyArchives,
    managementFault(value) {
      managementFault = value;
    },
    loseRegistrationRead() {
      loseRegistrationRead = true;
    },
    registryFailure(value) {
      registryFailure = value;
    },
    archiveFailure(value) {
      archiveFailure = value;
    },
    cancellationFailure(value) {
      cancellationFailure = value;
    },
    holdRecoveryImport(value) {
      recoveryImportHold = value;
    },
    holdRecoveryExport(value) {
      recoveryExportHold = value;
    },
    holdReplacement(value) {
      replacementHold = value;
    },
    deviceConflict() {
      deviceConflict = true;
      remoteVault = { ...remoteVault, version: remoteVault.version + 1 };
    },
    unmount: () => cells.forEach((cell) => cell.cleanup?.()),
  };
}
async function ready(h) {
  h.render();
  await settle();
  for (let i = 0; i < 50 && h.render().phase === "checking"; i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return h.render();
}
async function unlocked(h) {
  await ready(h);
  const action = h.render().unlock();
  h.resolvePasskey();
  await action;
  return h.render();
}

test("archive deletion requires public review and backup confirmation before signing or HTTP", async () => {
  const h = harness();
  await unlocked(h);
  await h.render().reviewArchiveDeletion();
  assert(h.render().archiveDeletionReview);
  assert.equal(h.deletionCounts().prepares, 0);
  assert.equal(h.requests.filter((r) => r.route.endsWith("/archive-deletions")).length, 0);
  await h.render().confirmArchiveDeletion(false);
  assert.equal(h.deletionCounts().prepares, 0);
  assert.equal(h.render().archiveDeletionError, "archive_deletion_backup_required");
  h.unmount();
});
test("lost committed deletion reply is checked against verified history and enters recovery without a new Passkey prompt", async () => {
  const h = harness();
  await unlocked(h);
  h.failDeletion("after");
  await h.render().reviewArchiveDeletion();
  const passkeys = h.counts().passkeyCalls;
  await h.render().confirmArchiveDeletion(true);
  assert.equal(h.render().phase, "archive-deleted");
  assert.equal(h.render().keyNotice, "archive_deletion_deleted");
  assert.equal(h.deletionPending(), null);
  assert.equal(h.deletionCounts().finishes, 1);
  assert.equal(h.counts().passkeyCalls, passkeys);
  assert.equal(h.render().content, null);
  assert.equal(h.render().canWriteState, false);
  h.unmount();
});
test("User archive deletion stays retryable until Hub verifies its old copy was erased", async () => {
  const h = harness({ userVault: true, hasSource: false });
  try {
    await unlocked(h);
    await h.render().reviewArchiveDeletion();
    h.failRetiredCleanup(true);
    await h.render().confirmArchiveDeletion(true);
    assert.equal(h.render().phase, "archive-pending");
    assert.equal(h.deletionCounts().finishes, 0);
    assert(h.deletionPending());
    h.failRetiredCleanup(false);
    await h.render().resumeArchiveDeletion();
    assert.equal(h.render().phase, "archive-deleted");
    assert.equal(h.deletionPending(), null);
    assert.equal(h.deletionCounts().prepares, 1);
    assert.equal(h.requests.filter((r) => r.route.endsWith("/retired-archive-cleanup")).length, 2);
  } finally {
    h.unmount();
  }
});
test("archive deletion review cannot authorize a changed directory or survive a lock", async () => {
  const h = harness();
  await unlocked(h);
  await h.render().reviewArchiveDeletion();
  h.deviceConflict();
  await h.render().confirmArchiveDeletion(true);
  assert.equal(h.deletionCounts().prepares, 0);
  assert.equal(h.render().archiveDeletionError, "archive_deletion_review_stale");
  h.render().lock();
  assert.equal(h.render().archiveDeletionReview, null);
  await h.render().confirmArchiveDeletion(true);
  assert.equal(h.deletionCounts().prepares, 0);
  assert.equal(h.requests.filter((r) => r.route.endsWith("/archive-deletions")).length, 0);
  h.unmount();
});
test("unknown deletion survives lock/reload; check is read-only and explicit replay keeps exact original bytes", async () => {
  const h = harness();
  await unlocked(h);
  h.failDeletion("before");
  await h.render().reviewArchiveDeletion();
  await h.render().confirmArchiveDeletion(true);
  assert.equal(h.render().phase, "archive-pending");
  const pending = h.deletionPending(),
    passkeys = h.counts().passkeyCalls;
  h.render().lock();
  await h.render().reload();
  assert.equal(h.render().phase, "archive-pending");
  assert.equal(h.counts().passkeyCalls, passkeys);
  assert.equal(h.deletionCounts().prepares, 1);
  await h.render().refreshArchiveDeletion();
  assert.equal(h.deletionPending(), pending);
  assert.equal(h.requests.filter((r) => r.route.endsWith("/archive-deletions")).length, 1);
  h.failDeletion(null);
  await h.render().resumeArchiveDeletion();
  const posts = h.requests.filter((r) => r.route.endsWith("/archive-deletions"));
  assert.equal(posts.length, 2);
  assert.deepEqual(posts[0].options.json, posts[1].options.json);
  assert.deepEqual(posts[0].options.headers, posts[1].options.headers);
  assert.equal(h.deletionPending(), null);
  assert.equal(h.render().phase, "archive-deleted");
  h.unmount();
});
test("a claimed terminal check without matching verified history cannot clear the pending deletion", async () => {
  const h = harness();
  await unlocked(h);
  h.failDeletion("before");
  await h.render().reviewArchiveDeletion();
  await h.render().confirmArchiveDeletion(true);
  const pending = h.deletionPending();
  h.misreportDeletion("deleted");
  await h.render().refreshArchiveDeletion();
  assert.equal(h.deletionPending(), pending);
  assert.equal(h.deletionCounts().finishes, 0);
  assert.equal(h.render().phase, "archive-pending");
  assert.equal(h.render().archiveDeletionError, "archive_deletion_unknown");
  h.unmount();
});
test("withdrawal uses the original Passkey and remains the sole retry intent after a lost response", async () => {
  const h = harness();
  await unlocked(h);
  h.failDeletion("before");
  await h.render().reviewArchiveDeletion();
  await h.render().confirmArchiveDeletion(true);
  const original = h.deletionPending().packet;
  h.failWithdrawal("before");
  await h.render().withdrawArchiveDeletion("other");
  assert.equal(h.render().archiveDeletion.withdrawalPending, true);
  assert.deepEqual(h.deletionPending().withdrawal.body.deletionCommand, original.body.command);
  assert.equal(h.passkeyOptions.at(-1).method, "other");
  const deletions = h.requests.filter((r) => r.route.endsWith("/archive-deletions")).length;
  h.failWithdrawal(null);
  await h.render().resumeArchiveDeletion();
  assert.equal(h.requests.filter((r) => r.route.endsWith("/archive-deletions")).length, deletions);
  assert.equal(h.render().keyNotice, "archive_deletion_withdrawn");
  assert.equal(h.render().phase, "locked");
  assert(h.render().vault.archive);
  assert.equal(h.deletionPending(), null);
  h.unmount();
});
test("late Passkey withdrawal results and captured confirmations cannot cross lock or account changes", async () => {
  const h = harness();
  await unlocked(h);
  h.failDeletion("before");
  await h.render().reviewArchiveDeletion();
  await h.render().confirmArchiveDeletion(true);
  h.waitForPasskey();
  const result = h.render().withdrawArchiveDeletion();
  await settle();
  h.render().lock();
  h.resolvePasskey();
  await result;
  assert.equal(h.deletionCounts().withdrawals, 0);
  assert(h.deletionPending());
  const captured = h.render().confirmArchiveDeletion;
  h.auth({ status: "authenticated", sessionKey: "owner_b:2", profile: { uid: "owner_b" } });
  h.render();
  await captured(true);
  await settle();
  assert.equal(h.deletionCounts().prepares, 1);
  assert.equal(h.render().content, null);
  h.unmount();
});
const file = { size: 10, text: async () => "private CSV that must never reach HTTP" };

test("Passkey replacement saves only a root-signed encrypted archive and recovers a lost committed reply without recreating credentials", async () => {
  const h = harness();
  const original = await unlocked(h),
    generation = original.vaultGeneration;
  h.archiveFailure("after");
  await original.changePasskey();
  let model = h.render();
  assert.equal(model.phase, "locked");
  assert.equal(model.content, null);
  assert.equal(model.archiveChange.operationId, "archive_original_operation");
  assert.ok(model.vaultGeneration > generation);
  assert.equal(h.counts().replacementCalls, 1);
  assert.equal(h.counts().archivePrepares, 1);
  const writes = () =>
    h.requests.filter((row) => row.route.endsWith("/archive") && row.options.method === "PUT");
  assert.equal(writes().length, 1);
  assert.equal(writes()[0].options.headers["Idempotency-Key"], "archive_original_operation");
  assert.equal(writes()[0].options.headers["X-FolioView-Author-Key"], undefined);
  assert.ok(!JSON.stringify(writes()[0]).includes("PRIVATE_SENTINEL"));
  h.archiveFailure(null);
  await model.refreshArchiveChange();
  model = h.render();
  assert.equal(model.archiveChange, null);
  assert.equal(model.keyNotice, "archive_change_saved");
  assert.equal(model.phase, "locked");
  assert.equal(h.counts().archiveFinishes, 1);
  assert.equal(
    writes().length,
    1,
    "A confirmed original operation only recovers its receipt/state",
  );
  assert.equal(h.counts().replacementCalls, 1);
  assert.equal(h.counts().archivePrepares, 1);
  assert.ok(h.instances.every((instance) => instance.locked));
  h.unmount();
});

test("an archive update with an unknown uncommitted outcome replays identical ciphertext, command and operation", async () => {
  const h = harness();
  await unlocked(h);
  h.archiveFailure("before");
  await h.render().changePasskey("other");
  assert.equal(h.render().archiveChange.state, "ready");
  h.archiveFailure(null);
  await h.render().confirmArchiveChange();
  const writes = h.requests.filter(
    (row) => row.route.endsWith("/archive") && row.options.method === "PUT",
  );
  assert.equal(writes.length, 2);
  assert.equal(JSON.stringify(writes[0].options.json), JSON.stringify(writes[1].options.json));
  assert.equal(
    writes[0].options.headers["Idempotency-Key"],
    writes[1].options.headers["Idempotency-Key"],
  );
  assert.equal(h.counts().replacementCalls, 1);
  assert.equal(h.counts().archivePrepares, 1);
  assert.equal(h.render().archiveChange, null);
  assert.equal(h.passkeyOptions.at(-1).method, "other");
  h.unmount();
});

test("independent kit recovery works while locked without the old Passkey and requires separate browser registration afterward", async () => {
  const h = harness();
  await ready(h);
  await h.render().recoverWithKit('{"ciphertext":"SYNTHETIC_ENCRYPTED_KIT"}', "R".repeat(43));
  let model = h.render();
  assert.equal(h.counts().recoveryImports, 1);
  const recovery = h.instances.at(-1);
  assert.equal(recovery.options.sharedUnlock, false);
  assert.equal(typeof recovery.options.readOriginalRegistryHead, "function");
  assert.equal(typeof recovery.options.readOriginalRegistryPage, "function");
  assert.equal(h.counts().passkeyCalls, 0, "Recovery must not request the missing old credential");
  assert.equal(h.counts().replacementCalls, 1);
  assert.equal(model.phase, "locked");
  assert.equal(model.keyNotice, "archive_change_saved");
  const writes = h.requests.filter((row) => ["PUT", "POST"].includes(row.options.method));
  assert.deepEqual(
    writes.map((row) => row.route),
    ["/api/v2/vaults/vault_a/recovery-authorizations", "/api/v2/vaults/vault_a/archive"],
  );
  for (const row of writes) {
    assert.ok(row.options.headers["Idempotency-Key"]);
    assert.equal(row.options.headers["X-FolioView-Author-Key"], undefined);
    assert.ok(!JSON.stringify(row.options.json).includes("R".repeat(43)));
    assert.ok(!JSON.stringify(row.options.json).includes("SYNTHETIC_ENCRYPTED_KIT"));
  }
  const job = model.unlock({ forResults: true, enableState: true });
  h.resolvePasskey();
  await job;
  model = h.render();
  assert.equal(model.phase, "needs-device");
  assert.equal(model.needsDeviceApproval, true);
  assert.equal(h.counts().registrationPrepares, 0);
  assert.ok(!h.requests.some((row) => row.route.endsWith("/registry")));
  h.unmount();
});

test("a wrong independent recovery code never creates a Passkey or submits recovery authority", async () => {
  const h = harness();
  await ready(h);
  await h.render().recoverWithKit('{"ciphertext":"SYNTHETIC_ENCRYPTED_KIT"}', "wrong-code");
  assert.equal(h.render().error, "unlock_failed");
  assert.equal(h.counts().replacementCalls, 0);
  assert.ok(!h.requests.some((row) => ["PUT", "POST"].includes(row.options.method)));
  assert.ok(h.instances.every((instance) => instance.locked));
  h.unmount();
});

test("a recovered browser reads its saved holdings immediately after explicit device approval", async () => {
  const h = harness();
  await ready(h);
  h.forceHead(1);
  await h.render().recoverWithKit('{"ciphertext":"SYNTHETIC_ENCRYPTED_KIT"}', "R".repeat(43));
  const unlocking = h.render().unlock();
  h.resolvePasskey();
  await unlocking;
  assert.equal(h.render().phase, "needs-device");
  assert.equal(h.render().content, null);
  assert.equal(h.counts().opens, 0);
  assert.ok(!h.requests.some((row) => row.service === "portfolio"));
  await h.render().confirmDeviceRegistration();
  const model = h.render();
  assert.equal(model.phase, "unlocked");
  assert.equal(model.keyNotice, "device_registered");
  assert.equal(model.content.data.accounts[0].positions[0].symbol, "PRIVATE_SENTINEL");
  assert.equal(h.counts().opens, 1);
  assert.equal(h.counts().registrationPrepares, 1);
  assert.equal(h.commits.length, 0, "Recovery reads the original snapshot without reimporting it");
  h.unmount();
});

test("device approval auto-read cannot reveal a late snapshot body or decryption after lock, logout or account switch", async () => {
  for (const stage of ["body", "decryption"])
    for (const transition of ["lock", "logout", "switch"]) {
      const h = harness({ needsDeviceRegistration: true });
      await ready(h);
      h.forceHead(1);
      const unlocking = h.render().unlock();
      h.resolvePasskey();
      await unlocking;
      h.render();
      const gate = deferred();
      if (stage === "body") h.holdBody(gate);
      else h.holdSnapshotOpen(gate);
      const approving = h.render().confirmDeviceRegistration();
      await settle();
      assert.equal(stage === "body" ? h.bodyReads() : h.counts().opens, 1);
      assert.equal(h.render().content, null);
      if (transition === "lock") h.render().lock();
      else
        h.auth(
          transition === "switch"
            ? { status: "authenticated", sessionKey: "owner_b:1", profile: { uid: "owner_b" } }
            : { status: "anonymous", sessionKey: null, profile: null },
        );
      assert.equal(h.render({ flush: false }).content, null);
      h.render();
      gate.resolve();
      await approving;
      const model = h.render();
      assert.equal(model.content, null);
      assert.equal(model.preview, null);
      assert.equal(h.counts().opens, stage === "body" ? 0 : 1);
      assert.ok(h.instances.every((instance) => instance.locked));
      h.unmount();
    }
});

test("Inbox-only device approval never prefetches holdings even when Portfolio is available", async () => {
  const h = harness({ needsDeviceRegistration: true });
  await ready(h);
  h.forceHead(1);
  const unlocking = h.render().unlock({ forResults: true, enableState: true });
  h.resolvePasskey();
  await unlocking;
  h.render();
  await h.render().confirmDeviceRegistration();
  assert.equal(h.render().phase, "unlocked");
  assert.equal(h.counts().opens, 0);
  assert.equal(h.render().content, null);
  assert.ok(h.requests.every((row) => row.service === "agent-hub"));
  h.unmount();
});

test("a locked fresh Worker resumes a staged recovery with the new Passkey even while the server archive is still old", async () => {
  const h = harness();
  await ready(h);
  h.archiveFailure("before");
  await h.render().recoverWithKit('{"ciphertext":"SYNTHETIC_ENCRYPTED_KIT"}', "R".repeat(43));
  assert.equal(h.render().archiveChange.mode, "recovery");
  const originalWorker = h.instances.at(-1);
  h.render().lock();
  assert.equal(originalWorker.locked, true);
  assert.equal(
    h.render().archiveChange.operationId,
    "archive_original_operation",
    "A public pending-operation summary may survive locking",
  );
  h.archiveFailure(null);
  const job = h.render().resumeArchiveWithNewPasskey();
  await settle();
  assert.equal(h.passkeyArchives.at(-1).credentialId, "new_credential");
  assert.equal(h.passkeyArchives.at(-1).prfSalt, "new_salt");
  h.resolvePasskey();
  await job;
  assert.equal(h.render().keyNotice, "archive_change_saved");
  assert.equal(h.render().archiveChange, null);
  assert.equal(h.counts().recoveryImports, 1);
  assert.equal(h.counts().replacementCalls, 1);
  assert.equal(h.counts().archivePrepares, 1);
  assert.equal(h.counts().archiveFinishes, 1);
  const writes = h.requests.filter(
    (row) => row.route.endsWith("/archive") && row.options.method === "PUT",
  );
  assert.equal(writes.length, 2);
  assert.equal(JSON.stringify(writes[0].options.json), JSON.stringify(writes[1].options.json));
  assert.ok(h.instances.every((instance) => instance.locked));
  h.unmount();
});

test("safe cancellation establishes an authorization/revocation fence before discarding an unknown archive candidate", async () => {
  const h = harness();
  const original = await unlocked(h),
    originalArchive = JSON.stringify(original.vault.archive);
  h.archiveFailure("before");
  await original.changePasskey();
  assert.equal(h.counts().archiveDiscards, 0);
  await h.render().cancelArchiveChange();
  const model = h.render(),
    controls = h.requests.filter(
      (row) => row.options.method === "POST" && row.route.includes("recovery-authorizations"),
    );
  assert.deepEqual(
    controls.map((row) => row.route),
    [
      "/api/v2/vaults/vault_a/recovery-authorizations",
      "/api/v2/vaults/vault_a/recovery-authorizations/cancel_authorization_original/revoke",
    ],
  );
  assert.deepEqual(
    controls.map((row) => row.options.headers["Idempotency-Key"]),
    ["cancel_authorize_original", "cancel_revoke_original"],
  );
  assert.equal(h.counts().archiveDiscards, 1);
  assert.equal(h.counts().archiveFinishes, 0);
  assert.equal(h.counts().archivePrepares, 1);
  assert.equal(model.archiveChange, null);
  assert.equal(model.phase, "locked");
  assert.equal(model.keyNotice, "archive_change_cancelled");
  assert.equal(JSON.stringify(model.vault.archive), originalArchive);
  assert.equal(
    h.requests.filter((row) => row.options.method === "PUT" && row.route.endsWith("/archive"))
      .length,
    1,
    "Cancellation never writes another archive",
  );
  assert.ok(h.instances.every((instance) => instance.locked));
  h.unmount();
});

test("lost cancellation replies retain the original archive candidate until fresh state proves a completed fence", async () => {
  for (const failure of ["before", "after"]) {
    const h = harness();
    await unlocked(h);
    h.archiveFailure("before");
    await h.render().changePasskey();
    h.cancellationFailure(failure);
    await h.render().cancelArchiveChange();
    assert.equal(h.counts().archiveDiscards, 0);
    assert.equal(h.render().archiveChange.operationId, "archive_original_operation");
    h.cancellationFailure(null);
    await h.render().cancelArchiveChange();
    assert.equal(h.counts().archiveDiscards, 1);
    assert.equal(h.render().keyNotice, "archive_change_cancelled");
    const revoke = h.requests.filter((row) => row.route.endsWith("/revoke"));
    assert.equal(revoke.length, failure === "before" ? 2 : 1);
    if (revoke.length === 2) {
      assert.equal(JSON.stringify(revoke[0].options.json), JSON.stringify(revoke[1].options.json));
      assert.equal(
        revoke[0].options.headers["Idempotency-Key"],
        revoke[1].options.headers["Idempotency-Key"],
      );
    }
    assert.equal(
      h.requests.filter((row) => row.route.endsWith("/recovery-authorizations")).length,
      1,
    );
    assert.equal(h.counts().replacementCalls, 1);
    h.unmount();
  }
});

test("canceling a candidate already confirmed as applied adopts that update instead of discarding its active keys", async () => {
  const h = harness();
  await unlocked(h);
  h.archiveFailure("after");
  await h.render().changePasskey();
  await h.render().cancelArchiveChange();
  assert.equal(h.counts().archiveDiscards, 0);
  assert.equal(h.counts().archiveFinishes, 1);
  assert.equal(h.render().keyNotice, "archive_change_saved");
  assert.ok(!h.requests.some((row) => row.route.includes("recovery-authorizations")));
  h.unmount();
});

test("exported recovery codes disappear on lock, logout and same-render account change; late exports cannot restore them", async () => {
  for (const transition of ["lock", "logout", "switch", "late-lock"]) {
    const h = harness();
    await unlocked(h);
    let job;
    const gate = deferred();
    if (transition === "late-lock") h.holdRecoveryExport(gate);
    job = h.render().exportRecoveryKit();
    if (transition === "late-lock") await settle();
    else await job;
    if (transition !== "late-lock") assert.equal(h.render().recoveryExport.code, "R".repeat(43));
    if (["lock", "late-lock"].includes(transition)) h.render().lock();
    else
      h.auth(
        transition === "logout"
          ? { status: "anonymous", sessionKey: null, profile: null }
          : { status: "authenticated", sessionKey: "owner_b:1", profile: { uid: "owner_b" } },
      );
    assert.equal(h.render({ flush: false }).recoveryExport, null);
    h.render();
    gate.resolve();
    await job;
    assert.equal(h.render().recoveryExport, null);
    assert.ok(h.instances.every((instance) => instance.locked));
    h.unmount();
  }
});

test("late kit imports and native replacement responses are fenced by lock, logout and owner changes", async () => {
  for (const stage of ["import", "passkey"]) {
    for (const transition of ["lock", "logout", "switch"]) {
      const h = harness(),
        gate = deferred();
      await ready(h);
      if (stage === "import") h.holdRecoveryImport(gate);
      else h.holdReplacement(gate);
      const job = h
        .render()
        .recoverWithKit('{"ciphertext":"SYNTHETIC_ENCRYPTED_KIT"}', "R".repeat(43));
      await settle();
      if (transition === "lock") h.render().lock();
      else
        h.auth(
          transition === "logout"
            ? { status: "anonymous", sessionKey: null, profile: null }
            : { status: "authenticated", sessionKey: "owner_b:1", profile: { uid: "owner_b" } },
        );
      h.render();
      const secret = new Uint8Array(32).fill(19);
      gate.resolve(
        stage === "passkey"
          ? { credentialId: "late_new", prfSalt: "late_salt", secret: secret.buffer }
          : undefined,
      );
      await job;
      assert.equal(h.counts().archivePrepares, 0);
      assert.equal(h.counts().replacementCalls, stage === "passkey" ? 1 : 0);
      assert.ok(!h.requests.some((row) => ["PUT", "POST"].includes(row.options.method)));
      assert.ok(h.instances.every((instance) => instance.locked));
      if (stage === "passkey") assert.ok(secret.every((byte) => byte === 0));
      h.unmount();
    }
  }
});

test("new-device cancellation never uploads public keys or authorizes the browser implicitly", async () => {
  const h = harness({ needsDeviceRegistration: true });
  await ready(h);
  const job = h.render().unlock();
  h.resolvePasskey();
  await job;
  let model = h.render();
  assert.equal(model.phase, "needs-device");
  assert.equal(model.needsDeviceApproval, true);
  const staleConfirm = model.confirmDeviceRegistration;
  model.cancelOperation();
  await staleConfirm();
  model = h.render();
  assert.equal(model.phase, "locked");
  assert.equal(model.keyManagement, null);
  assert.equal(model.needsDeviceApproval, false);
  assert.ok(h.instances.every((instance) => instance.locked));
  assert.equal(h.requests.filter((row) => row.options.method === "PUT").length, 0);
  h.unmount();
});

test("explicit alternate Passkey choices pass the same cancellable operation signal without fallback", async () => {
  for (const create of [true, false]) {
    const h = harness({ hasVault: !create, hasSource: false });
    await ready(h);
    const model = h.render();
    const job = create ? model.create({ method: "other" }) : model.unlock({ method: "other" });
    await settle();
    assert.equal(h.passkeyOptions.length, 1);
    assert.equal(h.passkeyOptions[0].method, "other");
    assert.equal(h.passkeyOptions[0].signal.aborted, false);
    h.render().cancelOperation();
    assert.equal(h.passkeyOptions[0].signal.aborted, true);
    h.resolvePasskey();
    await job;
    assert.equal(h.counts().passkeyCalls, 1);
    assert.ok(
      !h.requests.some((row) => row.options.method === "PUT" || row.options.method === "POST"),
    );
    assert.ok(h.instances.every((instance) => instance.locked));
    h.unmount();
  }
});

test("device review generates no candidate until confirmation and confirmed changes invalidate consumer generations", async () => {
  const h = harness();
  let model = await unlocked(h);
  const generation = model.vaultGeneration;
  await model.reviewDeviceChange("rotate", "device_a");
  model = h.render();
  assert.equal(model.deviceReview.deviceId, "device_a");
  assert.equal(h.counts().devicePrepares, 0);
  assert.ok(!h.requests.some((row) => row.options.method === "PUT"));
  await model.discardDeviceChange();
  assert.equal(h.render().deviceReview, null);
  assert.equal(h.counts().devicePrepares, 0);
  await h.render().reviewDeviceChange("rotate", "device_a");
  await h.render().confirmDeviceChange();
  model = h.render();
  assert.equal(h.counts().devicePrepares, 1);
  assert.equal(h.counts().deviceAccepts, 1);
  assert.equal(model.deviceChange, null);
  assert.ok(model.vaultGeneration > generation);
  assert.equal(model.keyNotice, "device_change_saved");
  assert.equal(model.notice, "", "A key change must not masquerade as holdings saved");
  assert.equal(model.content, null);
  const [write] = h.requests.filter((row) => row.options.method === "PUT");
  assert.deepEqual(Object.keys(write.options.json).sort(), [
    "contractVersion",
    "expectedVersion",
    "registryBundle",
  ]);
  assert.equal(write.options.headers["Idempotency-Key"], "device_change_operation_1");
  h.unmount();
});

test("a changed directory or a captured confirmation cannot authorize a different device review", async () => {
  for (const transition of ["directory", "selection"]) {
    const h = harness();
    let model = await unlocked(h);
    await model.reviewDeviceChange("rotate", "device_a");
    model = h.render();
    const stale = model.confirmDeviceChange;
    if (transition === "directory") h.deviceConflict();
    else {
      await model.reviewDeviceChange("revoke", "device_b");
      h.render();
    }
    await stale();
    model = h.render();
    assert.equal(model.error, "version_conflict");
    assert.equal(h.counts().devicePrepares, 0);
    assert.ok(!h.requests.some((row) => row.options.method === "PUT"));
    h.unmount();
  }
});

test("a lost registry acknowledgement recovers the applied candidate without a second PUT or new signature", async () => {
  const h = harness();
  let model = await unlocked(h);
  await model.reviewDeviceChange("rotate", "device_a");
  h.registryFailure("lost-after-apply");
  await h.render().confirmDeviceChange();
  model = h.render();
  assert.equal(model.error, "service_unavailable");
  const original = JSON.stringify(model.deviceChange);
  assert.equal(h.counts().deviceAccepts, 0);
  await model.refreshKeyManagement();
  model = h.render();
  assert.equal(model.keyManagement.pendingChange.state, "applied");
  assert.equal(JSON.stringify(model.deviceChange), original);
  await model.confirmDeviceChange();
  model = h.render();
  assert.equal(model.deviceChange, null);
  assert.equal(h.counts().devicePrepares, 1);
  assert.equal(h.counts().deviceAccepts, 1);
  assert.equal(h.requests.filter((row) => row.options.method === "PUT").length, 1);
  h.unmount();
});

test("ready registry operations retain candidate keys and explicitly replay the exact original bytes", async () => {
  const h = harness();
  await unlocked(h);
  await h.render().reviewDeviceChange("rotate", "device_a");
  h.registryFailure("before");
  await h.render().confirmDeviceChange();
  let model = h.render();
  const original = JSON.stringify(model.deviceChange);
  await model.discardDeviceChange();
  model = h.render();
  assert.equal(model.error, "device_change_pending");
  assert.equal(JSON.stringify(model.deviceChange), original);
  assert.equal(h.counts().deviceDiscards, 0);
  h.registryFailure(null);
  await model.confirmDeviceChange();
  model = h.render();
  assert.equal(model.deviceChange, null);
  const writes = h.requests.filter((row) => row.options.method === "PUT");
  assert.equal(writes.length, 2);
  assert.equal(JSON.stringify(writes[0].options.json), JSON.stringify(writes[1].options.json));
  assert.equal(
    writes[0].options.headers["Idempotency-Key"],
    writes[1].options.headers["Idempotency-Key"],
  );
  assert.equal(h.counts().devicePrepares, 1);
  h.unmount();
});

test("discard is allowed only after a higher authoritative version fences an unapplied old operation", async () => {
  const h = harness();
  await unlocked(h);
  await h.render().reviewDeviceChange("revoke", "device_b");
  h.registryFailure("before");
  await h.render().confirmDeviceChange();
  h.render();
  h.deviceConflict();
  await h.render().refreshKeyManagement();
  let model = h.render();
  assert.equal(model.keyManagement.pendingChange.state, "conflict");
  await model.discardDeviceChange();
  model = h.render();
  assert.equal(model.deviceChange, null);
  assert.equal(h.counts().deviceDiscards, 1);
  assert.equal(h.requests.filter((row) => row.options.method === "PUT").length, 1);
  h.unmount();
});

test("recovery checks use a separate short-lived read-only Worker and never register or mutate a directory", async () => {
  const h = harness();
  let model = await unlocked(h);
  const original = h.instances[0];
  const before = h.requests.length;
  await model.verifyRecovery("other");
  model = h.render();
  assert.equal(model.recoveryCheck.rootKeyId, "synthetic");
  assert.equal(model.keyNotice, "recovery_verified");
  assert.equal(h.counts().recoveryVerifications, 1);
  assert.equal(h.instances.length, 2);
  assert.equal(original.locked, false);
  assert.equal(h.instances[1].locked, true);
  assert.equal(h.passkeyOptions.at(-1).method, "other");
  assert.ok(h.requests.slice(before).every((row) => !row.options.method));
  h.unmount();
});

test("late recovery proofs and captured management callbacks cannot survive lock or account changes", async () => {
  for (const transition of ["lock", "switch"]) {
    const h = harness();
    let model = await unlocked(h);
    const held = deferred();
    h.holdResult(held);
    const checking = model.verifyRecovery();
    await settle();
    const staleReview = model.reviewDeviceChange;
    if (transition === "lock") h.render().lock();
    else h.auth({ status: "authenticated", sessionKey: "owner_b:2", profile: { uid: "owner_b" } });
    model = h.render();
    held.resolve();
    await checking;
    await staleReview("rotate", "device_a");
    model = h.render();
    assert.equal(model.recoveryCheck, null);
    assert.equal(model.keyManagement, null);
    assert.equal(model.deviceChange, null);
    assert.equal(h.counts().devicePrepares, 0);
    assert.ok(h.instances.every((instance) => instance.locked));
    h.unmount();
  }
});

test("a current Passkey recovery proof advances displayed directory facts without implicitly enabling state changes", async () => {
  const h = harness({ resultCanWrite: false });
  await ready(h);
  const unlock = h.render().unlock({ forResults: true });
  h.resolvePasskey();
  await unlock;
  h.render();
  h.deviceConflict();
  await h.render().verifyRecovery();
  const model = h.render();
  assert.equal(model.keyManagement.registrySequence, 2);
  assert.equal(model.recoveryCheck.registrySequence, 2);
  assert.equal(model.canWriteState, false);
  assert.equal(h.requests.filter((row) => row.options.method === "PUT").length, 0);
  h.unmount();
});

test("a management trust or high-water failure locks all private consumers instead of leaving an unlocked badge", async () => {
  for (const error of ["rollback_detected", "registry_conflict", "key_revoked"]) {
    const h = harness();
    let model = await unlocked(h);
    const generation = model.vaultGeneration;
    h.managementFault(error);
    await model.refreshKeyManagement();
    model = h.render();
    assert.equal(model.phase, "locked");
    assert.equal(model.keyManagement, null);
    assert.equal(model.recoveryCheck, null);
    assert.equal(model.canWriteState, false);
    assert.ok(model.vaultGeneration > generation);
    assert.ok(h.instances.every((instance) => instance.locked));
    h.unmount();
  }
});

test("same-session device enrollment recovers a committed registration after the follow-up read is lost", async () => {
  const h = harness({ configured: false, needsDeviceRegistration: true });
  await ready(h);
  const unlock = h.render().unlock({ forResults: true, enableState: true });
  h.resolvePasskey();
  await unlock;
  h.render();
  h.loseRegistrationRead();
  await h.render().confirmDeviceRegistration();
  let model = h.render();
  assert.equal(model.phase, "needs-device");
  assert.equal(model.error, "service_unavailable");
  assert.equal(h.counts().registrationPrepares, 1);
  await model.confirmDeviceRegistration();
  model = h.render();
  assert.equal(model.phase, "unlocked");
  assert.equal(model.needsDeviceApproval, false);
  assert.equal(model.canWriteState, true);
  assert.equal(h.counts().registrationPrepares, 1, "Never mint or re-sign a second registration");
  assert.equal(h.requests.filter((row) => row.options.method === "PUT").length, 1);
  h.unmount();
});

test("configured owner unlocks, previews locally, saves only ciphertext and verifies receipt", async () => {
  const h = harness();
  let model = await unlocked(h);
  assert.equal(model.phase, "unlocked");
  await model.importFile(file);
  model = h.render();
  assert.equal(
    model.preview.resourceContent.data.accounts[0].positions[0].symbol,
    "PRIVATE_SENTINEL",
  );
  await model.save();
  model = h.render();
  assert.equal(model.notice, "saved");
  assert.equal(model.hasPending, false);
  assert.equal(h.counts().seals, 1);
  assert.equal(h.commits.length, 1);
  assert.ok(h.commits[0].body.includes("opaque_ciphertext"));
  assert.ok(
    !h.requests.some((request) =>
      JSON.stringify(request.options.json ?? {}).includes("PRIVATE_SENTINEL"),
    ),
  );
  assert.equal(model.content.data.accounts[0].positions[0].symbol, "PRIVATE_SENTINEL");
  h.unmount();
});

test("failed save retry reuses the exact carrier and operation instead of encrypting again", async () => {
  const h = harness();
  let model = await unlocked(h);
  await model.importFile(file);
  model = h.render();
  h.failCommit(true);
  await model.save();
  model = h.render();
  assert.equal(model.hasPending, true);
  assert.equal(model.error, "service_unavailable");
  h.failCommit(false);
  await model.save();
  model = h.render();
  assert.equal(h.counts().seals, 1);
  assert.equal(h.commits.length, 2);
  assert.equal(h.commits[0].body, h.commits[1].body);
  assert.equal(h.commits[0].key, h.commits[1].key);
  assert.equal(model.hasPending, false);
  h.unmount();
});

test("unverified receipt leaves encrypted outbox pending and never reports saved", async () => {
  const h = harness();
  let model = await unlocked(h);
  await model.importFile(file);
  model = h.render();
  h.failReceipt(true);
  await model.save();
  model = h.render();
  assert.equal(model.hasPending, true);
  assert.equal(model.notice, "");
  assert.equal(model.error, "invalid_data");
  assert.ok(h.outboxes.has("owner_a"));
  h.unmount();
});

test("account switch masks private state in the same render before cleanup effects", async () => {
  const h = harness();
  let model = await unlocked(h);
  await model.importFile(file);
  model = h.render();
  assert.ok(model.preview);
  h.auth({ status: "authenticated", sessionKey: "owner_b:1", profile: { uid: "owner_b" } });
  model = h.render({ flush: false });
  assert.equal(model.preview, null);
  assert.equal(model.content, null);
  h.render();
  await settle();
  h.render();
  assert.ok(h.instances[0].locked);
  h.unmount();
});

test("late native passkey response after logout cannot create a vault or keep a worker", async () => {
  const h = harness({ hasVault: false, hasSource: false });
  await ready(h);
  const action = h.render().create();
  await settle();
  assert.equal(h.counts().passkeyCalls, 1);
  h.auth({ status: "anonymous", sessionKey: null, profile: null });
  h.render();
  h.resolvePasskey();
  await action;
  const model = h.render();
  assert.equal(model.authenticated, false);
  assert.equal(model.preview, null);
  assert.ok(h.instances[0].locked);
  assert.equal(h.requests.filter((request) => request.route === "/api/v2/vaults").length, 0);
  h.unmount();
});

test("late outbox restore after an account transition cannot seed another owner's save", async () => {
  const h = harness();
  await ready(h);
  const held = deferred();
  h.holdOutbox(held);
  const action = h.render().unlock();
  h.resolvePasskey();
  await settle();
  h.auth({ status: "authenticated", sessionKey: "owner_b:1", profile: { uid: "owner_b" } });
  h.render();
  await settle();
  h.render();
  held.resolve({ operationId: "owner_a_private_operation", carrier: { opaque: true } });
  await action;
  h.holdOutbox(null);
  let model = h.render();
  await model.unlock();
  model = h.render();
  await model.importFile(file);
  model = h.render();
  await model.save();
  assert.equal(h.counts().seals, 1);
  assert.equal(h.commits[0].key, "snapshot_operation");
  assert.ok(!h.commits[0].body.includes("owner_a_private_operation"));
  h.unmount();
});

test("lock drops plaintext, cancels work, terminates the worker and requires unlocking", async () => {
  const h = harness();
  let model = await unlocked(h);
  await model.importFile(file);
  model = h.render();
  model.lock();
  model = h.render();
  assert.equal(model.phase, "locked");
  assert.equal(model.preview, null);
  assert.equal(model.content, null);
  assert.ok(h.instances[0].locked);
  await model.save();
  assert.equal(h.render().error, "unlock_required");
  h.unmount();
});

test("missing origins and unsupported passkeys never fall back to plaintext uploads", async () => {
  const closed = harness({ configured: false, hubConfigured: false });
  const model = await ready(closed);
  await model.create();
  await model.unlock();
  assert.equal(closed.requests.length, 0);
  assert.equal(closed.counts().passkeyCalls, 0);
  closed.unmount();
  const unsupported = harness();
  await ready(unsupported);
  const action = unsupported.render().unlock();
  unsupported.rejectPasskey("passkey_unsupported");
  await action;
  assert.equal(unsupported.render().error, "passkey_unsupported");
  assert.ok(unsupported.instances[0].locked);
  assert.equal(unsupported.commits.length, 0);
  unsupported.unmount();
});

test("source creation is server backed and existing first source is reused on subsequent saves", async () => {
  const h = harness({ hasSource: false });
  let model = await unlocked(h);
  await model.importFile(file);
  model = h.render();
  await model.save();
  model = h.render();
  assert.equal(h.counts().creates, 1);
  assert.equal(model.sources.length, 1);
  await model.importFile(file);
  model = h.render();
  await model.save();
  assert.equal(h.counts().creates, 1);
  h.unmount();
});

test("known local vault pin prevents a replacement passkey prompt when the server claims no vault", async () => {
  const h = harness({ hasVault: false, hasSource: false });
  await ready(h);
  h.failPrepare(true);
  await h.render().create();
  assert.equal(h.render().error, "untrusted_vault");
  assert.equal(h.counts().passkeyCalls, 0);
  assert.ok(h.instances[0].locked);
  h.unmount();
});

test("a self-consistent older snapshot reply cannot satisfy a different requested latest identity", async () => {
  const h = harness();
  let model = await unlocked(h);
  await model.importFile(file);
  model = h.render();
  h.swapSnapshot("older");
  await model.save();
  model = h.render();
  assert.equal(model.error, "invalid_response");
  assert.equal(model.content, null);
  assert.equal(h.counts().opens, 0);
  h.unmount();
});

test("requested latest revision and known snapshot epoch are checked before local decryption", async () => {
  for (const mismatch of ["revision", "epoch"]) {
    const h = harness();
    let model = await unlocked(h);
    await model.importFile(file);
    model = h.render();
    h.swapSnapshot(mismatch);
    await model.save();
    model = h.render();
    assert.equal(model.error, "invalid_response", mismatch);
    assert.equal(model.content, null);
    assert.equal(h.counts().opens, 0);
    h.unmount();
  }
});

test("stale cross-device CAS can discard only a confirmed local retry then import with a fresh operation", async () => {
  const h = harness();
  let model = await unlocked(h);
  await model.importFile(file);
  model = h.render();
  h.failCommit(409);
  await model.save();
  model = h.render();
  assert.equal(model.error, "version_conflict");
  assert.equal(model.hasPending, true);
  h.forceHead(1);
  await model.recoverPending();
  model = h.render();
  assert.equal(model.discardOperationId, "snapshot_operation");
  assert.ok(h.outboxes.has("owner_a"));
  await model.discardPending();
  model = h.render();
  assert.equal(model.hasPending, false);
  assert.equal(model.preview, null);
  assert.equal(model.notice, "retry_discarded");
  assert.equal(h.outboxes.has("owner_a"), false);
  h.failCommit(false);
  await model.importFile(file);
  model = h.render();
  await model.save();
  assert.equal(h.counts().seals, 2);
  assert.notEqual(h.commits[0].key, h.commits[1].key);
  assert.ok(h.requests.every((request) => request.options.method !== "DELETE"));
  h.unmount();
});

test("a found valid receipt recovers the commit instead of offering a discard of server history", async () => {
  const h = harness();
  let model = await unlocked(h);
  await model.importFile(file);
  model = h.render();
  h.failCommit(true);
  await model.save();
  model = h.render();
  h.receiptFound(true);
  await model.recoverPending();
  model = h.render();
  assert.equal(model.hasPending, false);
  assert.equal(model.discardOperationId, null);
  assert.equal(model.notice, "receipt_recovered");
  assert.equal(h.counts().seals, 1);
  assert.equal(h.outboxes.has("owner_a"), false);
  assert.ok(h.requests.every((request) => request.options.method !== "DELETE"));
  h.unmount();
});

test("unverified recovery receipts never clear the exact encrypted retry packet", async () => {
  const h = harness();
  let model = await unlocked(h);
  await model.importFile(file);
  model = h.render();
  h.failCommit(true);
  await model.save();
  model = h.render();
  h.receiptFound(true);
  h.failReceipt(true);
  await model.recoverPending();
  model = h.render();
  assert.equal(model.error, "invalid_data");
  assert.equal(model.hasPending, true);
  assert.ok(h.outboxes.has("owner_a"));
  h.unmount();
});

test("Portfolio availability gates holdings while the shared Hub vault remains available", async () => {
  const h = harness({ configured: false });
  let model = await ready(h);
  assert.equal(model.configured, false);
  assert.ok(h.requests.every((request) => request.service === "agent-hub"));
  h.configured(true);
  model = await unlocked(h);
  await model.importFile(file);
  await h.render().save();
  model = h.render();
  assert.equal(model.content.data.accounts[0].positions[0].symbol, "PRIVATE_SENTINEL");
  h.configured(false);
  model = h.render({ flush: false });
  assert.equal(model.configured, false);
  assert.equal(model.content, null);
  assert.equal(model.preview, null);
  h.render();
  assert.ok(h.instances.every((instance) => instance.locked));
  const count = h.requests.length;
  await h.render().save();
  assert.equal(h.requests.length, count);
  h.unmount();
});

test("late encrypted response body after account switch or logout cannot decrypt or restore holdings", async () => {
  for (const transition of ["switch", "logout"]) {
    const h = harness();
    let model = await unlocked(h);
    await model.importFile(file);
    await h.render().save();
    const opened = h.counts().opens;
    const body = deferred();
    h.holdBody(body);
    const reading = h.render().readStored();
    await settle();
    assert.equal(h.bodyReads(), 1);
    h.auth(
      transition === "switch"
        ? { status: "authenticated", sessionKey: "owner_b:1", profile: { uid: "owner_b" } }
        : { status: "anonymous", sessionKey: null, profile: null },
    );
    model = h.render({ flush: false });
    assert.equal(model.content, null);
    h.render();
    body.resolve();
    await reading;
    model = h.render();
    assert.equal(model.content, null);
    assert.equal(model.preview, null);
    assert.equal(h.counts().opens, opened);
    assert.ok(h.instances.every((instance) => instance.locked));
    h.unmount();
  }
});

test("Hub availability independently blocks loading and locks an already open holdings workspace", async () => {
  const h = harness({ hubConfigured: false });
  let model = await ready(h);
  assert.equal(model.configured, false);
  assert.equal(h.requests.length, 0);
  h.hubConfigured(true);
  model = await unlocked(h);
  await model.importFile(file);
  assert.ok(h.render().preview);
  h.hubConfigured(false);
  model = h.render({ flush: false });
  assert.equal(model.configured, false);
  assert.equal(model.preview, null);
  assert.equal(model.content, null);
  h.render();
  assert.ok(h.instances.every((instance) => instance.locked));
  const calls = h.requests.length;
  await h.render().reload();
  assert.equal(h.requests.length, calls);
  h.unmount();
});

test("late Hub vault response body cannot restore a switched or logged-out owner's workspace", async () => {
  for (const transition of ["switch", "logout"]) {
    const h = harness();
    let model = await unlocked(h);
    await model.importFile(file);
    const body = deferred();
    let reads = 0;
    h.holdCurrent({
      promise: Promise.resolve(
        heldJson({ contractVersion: CONTRACT, vault, sources: [source] }, body, () => reads++),
      ),
    });
    const loading = h.render().reload();
    await settle();
    assert.equal(reads, 1);
    h.auth(
      transition === "switch"
        ? { status: "authenticated", sessionKey: "owner_b:1", profile: { uid: "owner_b" } }
        : { status: "anonymous", sessionKey: null, profile: null },
    );
    model = h.render({ flush: false });
    assert.equal(model.preview, null);
    assert.equal(model.content, null);
    assert.equal(model.vault, null);
    body.resolve();
    await loading;
    model = h.render();
    assert.equal(model.preview, null);
    assert.equal(model.content, null);
    assert.ok(h.instances.every((instance) => instance.locked));
    h.unmount();
  }
});

test("Hub-only Inbox unlock reuses one Passkey worker without Portfolio or implicit device registration", async () => {
  const h = harness({ configured: false, resultCanWrite: false });
  let model = await ready(h);
  assert.equal(model.configured, false);
  assert.equal(model.vaultConfigured, true);
  const unlocking = model.unlock({ forResults: true });
  h.resolvePasskey();
  await unlocking;
  model = h.render();
  assert.equal(model.phase, "unlocked");
  assert.equal(model.canWriteState, false);
  assert.equal(h.instances.length, 1);
  assert.equal(h.counts().readOnlyUnlocks, 1);
  assert.equal(h.counts().strictUnlocks, 0);
  assert.ok(h.requests.every((request) => request.service === "agent-hub"));
  assert.ok(!h.requests.some((request) => request.route.endsWith("/registry")));
  const value = await model.openResult({});
  assert.equal(value.title, "PRIVATE_RESULT");
  assert.equal(h.counts().resultOpens, 1);
  await model.refreshVault(new AbortController().signal);
  assert.equal(h.instances.length, 1);
  h.unmount();
});

test("action-bound vault refresh preserves validation and reuses the unlocked Worker", async () => {
  const h = harness();
  const model = await unlocked(h);
  const previousRequests = h.requests.length;
  let reads = 0;
  const refreshed = await model.refreshVault(new AbortController().signal, true, async () => {
    reads++;
    return new Response(JSON.stringify({ contractVersion: CONTRACT, vault, sources: [source] }));
  });
  assert.equal(refreshed.vaultId, vault.vaultId);
  assert.equal(reads, 1);
  assert.equal(h.requests.length, previousRequests, "do not issue a second unguarded read");
  assert.equal(h.instances.length, 1);
  assert.equal(h.render().phase, "unlocked");
  for (const invalid of [
    JSON.stringify({ contractVersion: "unknown", vault, sources: [source] }),
    " ".repeat(1_048_577),
  ])
    await assert.rejects(
      model.refreshVault(new AbortController().signal, true, async () => new Response(invalid)),
      (e) => e.code === "invalid_response",
    );
  h.unmount();
});

test("action-bound refresh cannot accept a late response after account change", async () => {
  const h = harness();
  const model = await unlocked(h);
  const response = deferred();
  const refreshing = model.refreshVault(new AbortController().signal, true, () => response.promise);
  const rejected = assert.rejects(refreshing, (e) => e.code === "cancelled");
  await settle();
  h.auth({ status: "anonymous", sessionKey: null, profile: null });
  h.render();
  response.resolve(
    new Response(JSON.stringify({ contractVersion: CONTRACT, vault, sources: [source] })),
  );
  await rejected;
  assert.equal(h.render().vault, null);
  h.unmount();
});

test("new Inbox device enablement pauses for explicit review before strict registration without Portfolio", async () => {
  const h = harness({ configured: false, needsDeviceRegistration: true });
  let model = await ready(h);
  const unlocking = model.unlock({ forResults: true, enableState: true });
  h.resolvePasskey();
  await unlocking;
  model = h.render();
  assert.equal(model.phase, "needs-device");
  assert.equal(model.needsDeviceApproval, true);
  assert.equal(model.canWriteState, false);
  assert.equal(h.requests.filter((request) => request.route.endsWith("/registry")).length, 0);
  await model.confirmDeviceRegistration();
  model = h.render();
  assert.equal(model.phase, "unlocked");
  assert.equal(model.needsDeviceApproval, false);
  assert.equal(model.canWriteState, true);
  assert.equal(h.counts().strictUnlocks, 0);
  assert.equal(h.counts().readOnlyUnlocks, 1);
  assert.equal(h.requests.filter((request) => request.route.endsWith("/registry")).length, 1);
  assert.ok(h.requests.every((request) => request.service === "agent-hub"));
  h.unmount();
});

test("late shared result decryption and captured private methods cannot cross lock or owner changes", async () => {
  for (const transition of ["lock", "switch"]) {
    const h = harness();
    let model = await ready(h);
    const unlocking = model.unlock({ forResults: true });
    h.resolvePasskey();
    await unlocking;
    model = h.render();
    const old = model,
      gate = deferred();
    h.holdResult(gate);
    const opening = model.openResult({});
    await settle();
    if (transition === "lock") model.lock();
    else h.auth({ status: "authenticated", sessionKey: "owner_b:1", profile: { uid: "owner_b" } });
    model = h.render();
    gate.resolve();
    await assert.rejects(opening);
    const opens = h.counts().resultOpens;
    await assert.rejects(old.openResult({}));
    assert.equal(h.counts().resultOpens, opens);
    assert.equal(model.content, null);
    h.unmount();
  }
});

test("task Worker wrappers fence late replies and reject captured prior unlock generations", async () => {
  const h = harness({ configured: false });
  let model = await ready(h);
  const unlocking = model.unlock({ forResults: true, enableState: true });
  h.resolvePasskey();
  await unlocking;
  model = h.render();
  const old = model,
    gate = deferred();
  h.holdResult(gate);
  const opening = model.openTask({});
  await settle();
  model.lock();
  h.render();
  gate.resolve();
  await assert.rejects(opening);
  const again = h.render().unlock({ forResults: true, enableState: true });
  await again;
  model = h.render();
  assert.equal(model.phase, "unlocked");
  const count = h.counts().resultOpens;
  await assert.rejects(old.openTask({}));
  assert.equal(h.counts().resultOpens, count);
  assert.equal(Object.hasOwn(model, "worker"), false);
  assert.ok(h.requests.every((request) => request.service === "agent-hub"));
  h.unmount();
});

test("owner agent crypto wrappers reject late replies and captured methods across lock and account switches", async () => {
  for (const method of [
    "publicAgentAnchor",
    "prepareAgentRegistration",
    "signAgentGrants",
    "sealAgentPreparation",
  ]) {
    for (const change of ["lock", "owner"]) {
      const h = harness({ configured: false });
      let model = await ready(h);
      const unlocking = model.unlock({ forResults: true, enableState: true });
      h.resolvePasskey();
      await unlocking;
      model = h.render();
      const old = model,
        gate = deferred();
      h.holdResult(gate);
      const pending = model[method]({});
      await settle();
      if (change === "lock") model.lock();
      else
        h.auth({ status: "authenticated", sessionKey: "owner_b:1", profile: { uid: "owner_b" } });
      h.render();
      gate.resolve();
      await assert.rejects(pending);
      const count = h.counts().resultOpens;
      await assert.rejects(old[method]({}));
      assert.equal(h.counts().resultOpens, count);
      assert.ok(h.requests.every((request) => request.service === "agent-hub"));
      h.unmount();
    }
  }
});

test("source change review and cancellation do not sign or send a mutation", async () => {
  const h = harness();
  await unlocked(h);
  await h.render().reviewSourceChange("fence");
  assert.equal(h.render().sourceReview.action, "fence");
  assert.equal(h.mutationCounts().prepares, 0);
  assert.equal(h.requests.filter((r) => r.route.includes("/mutations/")).length, 0);
  h.render().cancelSourceReview();
  assert.equal(h.render().sourceReview, null);
});

test("confirmed fence automatically acknowledges and retains account preview for explicit resave", async () => {
  const h = harness();
  await unlocked(h);
  await h.render().importFile(file);
  const original = h.render().preview;
  await h.render().reviewSourceChange("fence");
  await h.render().confirmSourceChange();
  const model = h.render();
  assert.equal(model.sourceMetadata.state, "active");
  assert.equal(model.sourceMetadata.source.sourceEpoch, 2);
  assert.equal(model.sourceMutation, null);
  assert.equal(model.preview, original);
  assert.equal(model.notice, "source_change_acknowledged");
  assert.deepEqual(h.mutationCounts(), { prepares: 1, finishes: 1 });
  assert.equal(h.commits.length, 0);
  const sync = h.requests.find((r) => r.route.endsWith("/synchronize"));
  assert.deepEqual(JSON.parse(JSON.stringify(sync.options.json)), { contractVersion: CONTRACT });
  assert.equal(sync.options.headers["Idempotency-Key"], undefined);
});

test("disconnect retains readable history and acknowledged erasure removes the source", async () => {
  const h = harness();
  await unlocked(h);
  await h.render().importFile(file);
  await h.render().save();
  await h.render().reviewSourceChange("disconnect");
  await h.render().confirmSourceChange();
  assert.equal(h.render().sourceMetadata.state, "disconnected");
  assert.ok(h.render().content);
  const count = h.commits.length;
  await h.render().importFile(file);
  assert.equal(h.render().error, "source_change_blocked");
  assert.equal(h.commits.length, count);
  await h.render().reviewSourceChange("delete");
  await h.render().confirmSourceChange();
  assert.equal(h.render().sourceMetadata, null);
  assert.equal(h.render().content, null);
  assert.equal(h.render().notice, "source_deleted");
  assert.equal(h.sources().length, 0);
});

test("deletion with lost acknowledgement retires the original retry without recreating the source", async () => {
  for (const relock of [false, true]) {
    const h = harness();
    await unlocked(h);
    h.failSynchronize("after");
    await h.render().reviewSourceChange("delete");
    await h.render().confirmSourceChange();
    assert.equal(h.sources().length, 0);
    assert.equal(h.sourcePackets.size, 1);
    if (relock) {
      h.render().lock();
      await h.render().unlock();
    } else {
      await h.render().resumeSourceChange();
      assert.equal(h.render().notice, "source_deleted");
    }
    assert.equal(h.sourcePackets.size, 0);
    assert.equal(h.render().sourceMutation, null);
    assert.equal(h.requests.filter((r) => r.route.endsWith("/mutations/delete")).length, 1);
    h.unmount();
  }
});

test("unacknowledged fence reload reads Portfolio before sync and retries the exact original operation", async () => {
  const h = harness();
  await unlocked(h);
  h.failSynchronize(true);
  await h.render().reviewSourceChange("fence");
  await h.render().confirmSourceChange();
  assert.equal(h.render().sourceMutation.state, "pending");
  assert.equal(h.sources()[0].sourceEpoch, 1);
  const before = h.requests.length;
  await h.render().readStored();
  assert.equal(h.render().sourceMetadata.state, "revoking");
  assert.equal(h.render().sourceMetadata.source.sourceEpoch, 2);
  assert.equal(
    h.requests.slice(before).some((r) => r.route.endsWith("/authority-sync")),
    false,
  );
  h.failSynchronize(false);
  await h.render().resumeSourceChange();
  assert.equal(h.render().sourceMutation, null);
  assert.equal(h.sources()[0].sourceEpoch, 2);
  assert.equal(h.requests.filter((r) => /\/mutations\/fence$/.test(r.route)).length, 1);
  assert.deepEqual(h.mutationCounts(), { prepares: 1, finishes: 1 });
});

test("lost initial reply recovers the accepted mutation after relock without resigning", async () => {
  const h = harness();
  await unlocked(h);
  h.failMutation("after");
  await h.render().reviewSourceChange("disconnect");
  await h.render().confirmSourceChange();
  const original = h.render().sourceMutation.operationId;
  h.render().lock();
  await h.render().unlock();
  assert.equal(h.render().sourceMutation.operationId, original);
  h.failMutation(null);
  await h.render().resumeSourceChange();
  assert.equal(h.render().sourceMetadata.state, "disconnected");
  assert.equal(h.mutationCounts().prepares, 1);
  assert.equal(h.requests.filter((r) => /\/mutations\/disconnect$/.test(r.route)).length, 1);
});

test("a server pending operation can complete after local public retry data is absent", async () => {
  const h = harness();
  await unlocked(h);
  h.failSynchronize(true);
  await h.render().reviewSourceChange("fence");
  await h.render().confirmSourceChange();
  h.sourcePackets.clear();
  h.render().lock();
  await h.render().unlock();
  assert.equal(h.render().sourceMetadata.state, "revoking");
  h.failSynchronize(false);
  await h.render().resumeSourceChange();
  assert.equal(h.render().sourceMetadata.state, "active");
  assert.equal(h.render().sourceMutation, null);
  assert.deepEqual(h.mutationCounts(), { prepares: 1, finishes: 0 });
});

test("changed authority after review requires a new review before signing", async () => {
  const h = harness();
  await unlocked(h);
  await h.render().reviewSourceChange("delete");
  h.sourceState(source.resourceRef.resourceId).authorityVersion++;
  await h.render().confirmSourceChange();
  assert.equal(h.render().error, "version_conflict");
  assert.equal(h.mutationCounts().prepares, 0);
  assert.equal(h.render().sourceReview, null);
});

test("pending delete hides plaintext immediately even if the Hub acknowledgement is unavailable", async () => {
  const h = harness();
  await unlocked(h);
  await h.render().importFile(file);
  await h.render().save();
  h.failSynchronize(true);
  await h.render().reviewSourceChange("delete");
  await h.render().confirmSourceChange();
  assert.equal(h.render().content, null);
  await h.render().readStored();
  assert.equal(h.render().content, null);
  assert.equal(h.render().sourceMutation.action, "delete");
});

test("owner switch during acknowledgement leaves the original retry row and hides prior state", async () => {
  const h = harness();
  await unlocked(h);
  const hold = deferred();
  h.holdMutation(hold);
  await h.render().reviewSourceChange("fence");
  const action = h.render().confirmSourceChange();
  for (let i = 0; i < 30 && !h.requests.some((r) => r.route.endsWith("/synchronize")); i++)
    await settle();
  h.auth({ status: "authenticated", sessionKey: "owner_b:2", profile: { uid: "owner_b" } });
  h.render();
  hold.resolve();
  await action;
  await settle();
  assert.equal(h.render().sourceMutation, null);
  assert.equal(h.render().content, null);
  assert.equal(h.mutationCounts().finishes, 0);
  assert.equal(h.sourcePackets.size, 1);
});

test("a never-accepted original mutation can be explicitly cleared only after the epoch advanced", async () => {
  const h = harness();
  await unlocked(h);
  h.failMutation("before");
  await h.render().reviewSourceChange("fence");
  await h.render().confirmSourceChange();
  assert.equal(h.sourcePackets.size, 1);
  h.advanceSource(2);
  h.failMutation(null);
  await h.render().readStored();
  await h.render().resumeSourceChange();
  assert.equal(h.render().staleSourceMutation, true);
  await h.render().discardStaleSourceChange();
  assert.equal(h.render().sourceMutation, null);
  assert.equal(h.sourcePackets.size, 0);
  assert.equal(h.render().sourceMetadata.source.sourceEpoch, 2);
});

test("lost source creation response is resolved by the original ID without a second creation", async () => {
  const h = harness({ hasSource: false });
  await unlocked(h);
  await h.render().importFile(file);
  h.failSourceCreate("after");
  await h.render().save();
  const original = h.creation();
  assert.ok(original);
  assert.equal(h.sources().length, 1);
  h.failSourceCreate(null);
  await h.render().resumeSourceCreation();
  assert.equal(h.creation(), null);
  assert.equal(h.render().selectedSourceId, original.sourceId);
  assert.equal(h.requests.filter((r) => r.route.includes("/holdings-sources/")).length, 1);
  assert.equal(h.counts().creates, 1);
});

test("account scope changes require explicit invalidation while retaining the reviewed preview", async () => {
  const h = harness();
  await unlocked(h);
  await h.render().importFile(file);
  await h.render().save();
  const originalCommits = h.commits.length;
  h.previewAccounts(["masked_b"]);
  await h.render().importFile(file);
  await h.render().save();
  assert.equal(h.render().error, "scope_change_requires_fence");
  assert.equal(h.commits.length, originalCommits);
  const retained = h.render().preview;
  await h.render().reviewSourceChange("fence");
  await h.render().confirmSourceChange();
  assert.equal(h.render().preview, retained);
  await h.render().save();
  assert.equal(h.commits.length, originalCommits + 1);
});

test("new independent data uses a new source and cannot reconnect the disconnected source", async () => {
  const h = harness();
  await unlocked(h);
  await h.render().reviewSourceChange("disconnect");
  await h.render().confirmSourceChange();
  const old = h.sources()[0].resourceRef.resourceId;
  h.render().beginNewSource();
  assert.equal(h.render().newSource, true);
  await h.render().importFile(file);
  await h.render().save();
  assert.equal(h.sources().length, 2);
  assert.notEqual(h.render().selectedSourceId, old);
  assert.equal(h.sourceState(old).state, "disconnected");
});

test("an unaccepted mutation with the same epoch can be cleared after an authoritative version advance", async () => {
  const h = harness();
  await unlocked(h);
  h.failMutation("before");
  await h.render().reviewSourceChange("fence");
  await h.render().confirmSourceChange();
  h.sourceState(source.resourceRef.resourceId).authorityVersion++;
  h.failMutation(null);
  await h.render().readStored();
  await h.render().resumeSourceChange();
  assert.equal(h.render().staleSourceMutation, true);
  await h.render().discardStaleSourceChange();
  assert.equal(h.render().sourceMutation, null);
  assert.equal(h.sourcePackets.size, 0);
  assert.equal(h.render().sourceMetadata.source.sourceEpoch, 1);
});

test("failed metadata refresh clears a previously active state instead of advertising writes", async () => {
  const h = harness();
  await unlocked(h);
  assert.equal(h.render().sourceMetadata.state, "active");
  h.failRead(503);
  await h.render().readStored();
  assert.equal(h.render().sourceMetadata, null);
  assert.equal(h.render().content, null);
  assert.equal(h.render().error, "service_unavailable");
});

test("scope review that observes a racing pending fence never seals or uploads a new snapshot", async () => {
  const h = harness();
  await unlocked(h);
  await h.render().importFile(file);
  await h.render().save();
  await h.render().importFile(file);
  const before = { seals: h.counts().seals, commits: h.commits.length };
  const other = "synthetic_other_device_fence_0001";
  h.metadataHook((meta, reads) => {
    if (reads !== 3) return;
    meta.epoch = 2;
    meta.authorityVersion++;
    meta.state = "revoking";
    meta.pendingMutationId = other;
    h.mutations.set(other, {
      contractVersion: CONTRACT,
      operationId: other,
      action: "fence",
      resourceRef: source.resourceRef,
      sourceEpoch: 2,
      state: "pending",
      requestedAt: "2026-11-01T00:00:00Z",
      completedAt: null,
    });
  });
  await h.render().save();
  assert.equal(h.counts().seals, before.seals);
  assert.equal(h.commits.length, before.commits);
  assert.equal(h.outboxes.size, 0);
  assert.equal(h.render().sourceMutation.operationId, other);
  assert.equal(h.render().error, "version_conflict");
});

test("ordinary refresh and switching read/write consumers retain one unlocked owner Worker", async () => {
  const h = harness();
  let model = await unlocked(h);
  const generation = model.vaultGeneration;
  await model.importFile(file);
  await h.render().reload();
  model = h.render();
  assert.equal(model.phase, "unlocked");
  assert.ok(model.preview, "refresh retains the local unsaved import");
  assert.equal(model.vaultGeneration, generation);
  for (const options of [
    { forResults: true },
    { forResults: true, enableState: true },
    undefined,
  ]) {
    await h.render().unlock(options);
    model = h.render();
    assert.equal(model.phase, "unlocked");
    assert.equal(model.canWriteState, true);
    assert.equal(model.vaultGeneration, generation);
  }
  assert.equal(h.counts().passkeyCalls, 1);
  assert.equal(h.counts().strictUnlocks, 1);
  assert.equal(h.instances.length, 1);
  assert.equal(h.instances[0].locked, false);
  h.unmount();
});

test("enabling changes from a read-only owner session reuses unlock but still requires device review", async () => {
  const h = harness({ configured: false, needsDeviceRegistration: true });
  let model = await ready(h);
  const first = model.unlock({ forResults: true });
  h.resolvePasskey();
  await first;
  model = h.render();
  assert.equal(model.phase, "unlocked");
  assert.equal(model.canWriteState, false);
  await model.unlock({ forResults: true, enableState: true });
  model = h.render();
  assert.equal(model.phase, "needs-device");
  assert.equal(model.needsDeviceApproval, true);
  assert.equal(model.canWriteState, false);
  assert.equal(h.counts().passkeyCalls, 1);
  assert.equal(h.counts().registrationPrepares, 0);
  assert.equal(h.requests.filter((request) => request.route.endsWith("/registry")).length, 0);
  assert.equal(h.instances.length, 1);
  h.unmount();
});

test("refresh trust failure drops shared keys while a transient read failure retains the unlock", async () => {
  for (const trustFailure of [false, true]) {
    const h = harness();
    await unlocked(h);
    if (trustFailure) h.managementFault("key_revoked");
    else h.holdCurrent({ promise: Promise.resolve(new Response("{}", { status: 503 })) });
    await h.render().reload();
    const model = h.render();
    assert.equal(model.phase, trustFailure ? "locked" : "unlocked");
    assert.equal(model.error, trustFailure ? "key_revoked" : "service_unavailable");
    assert.equal(h.instances[0].locked, trustFailure);
    assert.equal(h.counts().passkeyCalls, 1);
    h.unmount();
  }
});

test("explicit locking ends reuse and the next unlock requests a new Passkey", async () => {
  const h = harness();
  let model = await unlocked(h);
  model.lock();
  h.render();
  const next = h.render().unlock({ forResults: true });
  await next;
  model = h.render();
  assert.equal(model.phase, "unlocked");
  assert.equal(h.counts().passkeyCalls, 2);
  assert.equal(h.instances.length, 2);
  assert.equal(h.instances[0].locked, true);
  h.unmount();
});

test("a deferred private session issues no vault request and still locks the owner's peer on sign-out", async () => {
  const h = harness({ sharedUnlock: true, sharedResume: true });
  try {
    assert.equal(h.render({ start: false }).peerUnlocked, false);
    h.peerUnlock();
    const model = h.render({ start: false });
    assert.equal(model.peerUnlocked, true);
    assert.equal(h.requests.length, 0);
    model.lock();
    assert.equal(h.render({ start: false }).peerUnlocked, false);
    h.auth({ status: "anonymous", sessionKey: null, profile: null });
    assert.equal(h.render({ start: false }).authenticated, false);
    assert.deepEqual(h.counts().sharedLocks, ["owner_a", "owner_a"]);
  } finally {
    h.unmount();
  }
});

test("returning to a tab retries a cancelled initial vault check without opening a Passkey", async () => {
  const h = harness();
  const gate = deferred();
  try {
    h.holdCurrent(gate);
    h.render();
    await settle();
    const reads = () => h.requests.filter((r) => r.route === "/api/v2/vaults/current");
    assert.equal(reads().length, 1);
    h.visibility(false);
    h.render();
    assert.equal(reads()[0].options.signal.aborted, true);
    h.holdCurrent(null);
    h.visibility(true);
    await settle();
    assert.equal(h.render().phase, "locked");
    assert.equal(reads().length, 2);
    assert.equal(h.counts().passkeyCalls, 0);
    gate.resolve(new Response("{}", { status: 500 }));
    await settle();
    assert.equal(h.render().error, "");
  } finally {
    h.unmount();
  }
});

test("first automatic Agent display can reuse verified User authority after an explicit unlock", async () => {
  const route = "/api/v3/private-resources/vaults/current/read";
  const h = harness({
    userVault: true,
    sessionOverrides: () => ({ hasPendingArchiveWork: async () => false }),
  });
  try {
    let model = await ready(h);
    for (let i = 0; model.phase === "checking" && i < 50; i++) {
      await new Promise((resolve) => setTimeout(resolve, 1));
      model = h.render();
    }
    assert.equal(model.phase, "locked");
    const action = model.unlock({ forResults: true, enableState: true });
    h.resolvePasskey();
    await action;
    model = h.render();
    assert.equal(model.phase, "unlocked");
    const reads = () => h.requests.filter((r) => r.route === route).length;
    const count = reads();
    await model.refreshVault(new AbortController().signal, false, undefined, true);
    assert.equal(reads(), count);
    await h.render().refreshVault(new AbortController().signal, false, undefined, true);
    assert.equal(reads(), count + 1);
  } finally {
    h.unmount();
  }
});

test("a fresh page resumes its verified owner's shared unlock without a Passkey", async () => {
  const h = harness({ sharedUnlock: true, sharedResume: true });
  const model = await ready(h);
  assert.equal(model.phase, "unlocked");
  assert.equal(model.canWriteState, true);
  assert.equal(h.counts().passkeyCalls, 0);
  assert.equal(h.instances.length, 1);
  assert.equal((await model.openResult({})).title, "PRIVATE_RESULT");
  h.peerLock();
  assert.equal(h.render().phase, "locked");
  assert.ok(h.instances.every((instance) => instance.locked));
  h.unmount();
});

test("only the first automatic display can use a recent verified User shared resume", async () => {
  const route = "/api/v3/private-resources/vaults/current/read";
  for (const attempt of ["automatic", "expire", "explicit"]) {
    let clock = 100000;
    const h = harness({
      sharedUnlock: true,
      sharedResume: true,
      userVault: true,
      now: () => clock,
      sessionOverrides: () => ({ hasPendingArchiveWork: async () => false }),
    });
    try {
      let model = await ready(h);
      for (let i = 0; model.phase === "checking" && i < 50; i++) {
        await new Promise((resolve) => setTimeout(resolve, 1));
        model = h.render();
      }
      assert.equal(model.phase, "unlocked");
      assert.ok(model.vault.userAuthority);
      const reads = () => h.requests.filter((r) => r.route === route);
      assert.equal(reads().length, 1);
      if (attempt === "expire") clock += 5000;
      const signal = new AbortController().signal;
      await model.refreshVault(signal, false, undefined, attempt !== "explicit");
      assert.equal(reads().length, attempt === "automatic" ? 1 : 2);
      await h.render().refreshVault(signal, false, undefined, true);
      assert.equal(reads().length, attempt === "automatic" ? 2 : 3);
      assert.equal(new Set(reads().map((r) => r.options.json.nonce)).size, reads().length);
    } finally {
      h.unmount();
    }
  }
});

test("the first automatic holdings read reuses startup authority only for a compatible Portfolio view", async () => {
  const route = "/api/v3/private-resources/vaults/current/read";
  for (const mode of ["complete", "sync_required", "expired"]) {
    let clock = 100000;
    const h = harness({
      sharedUnlock: true,
      sharedResume: true,
      userVault: true,
      userVaultSources: true,
      viewMode: mode === "sync_required" ? mode : "complete",
      now: () => clock,
      sessionOverrides: () => ({ hasPendingArchiveWork: async () => false }),
    });
    try {
      let model = await ready(h);
      for (let i = 0; model.phase === "checking" && i < 50; i++) {
        await new Promise((resolve) => setTimeout(resolve, 1));
        model = h.render();
      }
      assert.equal(model.phase, "unlocked");
      if (mode === "expired") clock += 5000;
      const start = h.requests.length;
      await model.readStored(true);
      const reads = h.requests.slice(start).map((r) => r.route);
      const view = "/api/v3/holdings/sources/holdings_a/view/query";
      if (mode === "complete") assert.deepEqual(reads, [view]);
      else if (mode === "expired") assert.deepEqual(reads, [route, view]);
      else assert.deepEqual(reads.slice(0, 3), [view, route, view]);
      assert.equal(h.counts().passkeyCalls, 0);
    } finally {
      h.unmount();
    }
  }
});

test("a locked peer adopts an unlock notification, but a new login cannot invent an unlocked session", async () => {
  const h = harness({ sharedUnlock: true });
  let model = await ready(h);
  assert.equal(model.phase, "locked");
  assert.equal(h.counts().passkeyCalls, 0);
  h.peerUnlock();
  await settle();
  model = h.render();
  assert.equal(model.phase, "unlocked");
  assert.equal(h.counts().passkeyCalls, 0);
  h.peerLock();
  model = h.render();
  assert.equal(model.phase, "locked");
  await model.reload();
  assert.equal(h.render().phase, "locked");
  assert.equal(h.counts().passkeyCalls, 0);
  h.unmount();
});

test("a shared resume cannot restore private state after logout, account switch or explicit lock", async () => {
  for (const change of ["logout", "owner", "lock"]) {
    const h = harness({ sharedUnlock: true });
    await ready(h);
    const gate = deferred();
    h.holdResult(gate);
    h.peerUnlock();
    await settle();
    if (change === "lock") h.render().lock();
    else
      h.auth(
        change === "logout"
          ? { status: "anonymous", sessionKey: null, profile: null }
          : { status: "authenticated", sessionKey: "owner_b:1", profile: { uid: "owner_b" } },
      );
    h.render();
    gate.resolve();
    await settle();
    const model = h.render();
    assert.equal(model.content, null);
    assert.equal(model.preview, null);
    assert.equal(h.counts().passkeyCalls, 0);
    assert.ok(
      h.instances
        .filter((instance) => instance.uid === "owner_a")
        .every((instance) => instance.locked),
    );
    h.unmount();
  }
});

test("logout while the initial vault read is pending invalidates the owner's broker without an attached facade", async () => {
  const h = harness({ sharedUnlock: true, sharedResume: true });
  const gate = deferred();
  h.holdCurrent(gate);
  h.render();
  await settle();
  assert.equal(h.instances.length, 0);
  h.auth({ status: "anonymous", sessionKey: null, profile: null });
  assert.equal(h.render().authenticated, false);
  assert.deepEqual(h.counts().sharedLocks, ["owner_a"]);
  gate.resolve(
    new Response(JSON.stringify({ contractVersion: CONTRACT, vault, sources: [source] })),
  );
  await settle();
  assert.equal(h.render().phase, "checking");
  assert.equal(h.instances.length, 0);
  assert.equal(h.counts().passkeyCalls, 0);
  h.unmount();
});

test("same-version holdings selection shows the correct cached source before a delayed refresh", async () => {
  const h = harness();
  await unlocked(h);
  await h.render().importFile(file);
  await h.render().save();
  const second = {
    ...source,
    resourceRef: { ...source.resourceRef, resourceId: "holdings_b", incarnation: "inc_b" },
  };
  h.sources().push(second);
  await h.render().refreshVault(new AbortController().signal);
  await h.render().selectHoldingsSource("holdings_b");
  assert.equal(h.render().error, "", "second source must verify");
  assert.equal(h.render().displayCache.holdings.size, 2, "both immutable sources retained");
  await h.render().selectHoldingsSource("holdings_a");
  let model = h.render();
  assert.equal(model.displayCache.holdings.size, 2);
  const opens = h.counts().opens;
  const gate = deferred();
  h.holdCurrent(gate);
  const waiting = model.selectHoldingsSource("holdings_b");
  model = h.render();
  assert.equal(model.selectedSourceId, "holdings_b");
  assert.equal(model.sourceMetadata.source.resourceRef.resourceId, "holdings_b");
  assert.ok(model.content);
  assert.equal(model.contentRefreshing, true);
  h.holdCurrent(null);
  gate.resolve(
    new Response(JSON.stringify({ contractVersion: CONTRACT, vault, sources: h.sources() }), {
      headers: { "content-type": "application/json" },
    }),
  );
  await waiting;
  model = h.render();
  assert.equal(model.error, "");
  assert.equal(h.counts().opens, opens);
  h.visibility(false);
  model = h.render();
  assert.equal(model.content, null);
  assert.equal(model.displayCache.holdings.size, 2);
  h.unmount();
});

test("holdings version and revocation changes cannot reuse the old plaintext", async () => {
  const h = harness();
  await unlocked(h);
  await h.render().importFile(file);
  await h.render().save();
  const count = h.counts().opens;
  h.sourceState("holdings_a").authorityVersion++;
  await h.render().selectHoldingsSource("holdings_a");
  assert.equal(h.counts().opens, count + 1);
  h.sourceState("holdings_a").state = "deleted";
  await h.render().selectHoldingsSource("holdings_a");
  assert.equal(h.render().content, null);
  assert.equal(h.render().displayCache.holdings.size, 0);
  h.unmount();
});

test("first-import name callback follows verified source creation and precedes any financial upload", async () => {
  const h = harness({ hasSource: false });
  await unlocked(h);
  await h.render().importFile(file);
  let chosen;
  await h.render().save(async (source) => {
    chosen = source;
    assert.equal(h.counts().creates, 1);
    assert.equal(h.counts().seals, 0);
    throw Error("name unconfirmed");
  });
  assert.ok(chosen?.resourceRef.resourceId);
  assert.equal(h.counts().creates, 1);
  assert.equal(h.counts().seals, 0);
  assert.ok(h.render().preview);
  await h
    .render()
    .save(async (source) =>
      assert.equal(source.resourceRef.resourceId, chosen.resourceRef.resourceId),
    );
  assert.equal(h.counts().creates, 1);
  assert.equal(h.counts().seals, 1);
  h.unmount();
});

test("rapid A to B to A selection rejects a late B read and keeps cached A", async () => {
  const h = harness();
  await unlocked(h);
  await h.render().importFile(file);
  await h.render().save();
  const second = {
    ...source,
    resourceRef: { ...source.resourceRef, resourceId: "holdings_b", incarnation: "inc_b" },
  };
  h.sources().push(second);
  await h.render().refreshVault(new AbortController().signal);
  const gate = deferred();
  h.holdCurrent(gate);
  const b = h.render().selectHoldingsSource("holdings_b");
  assert.equal(h.render().selectedSourceId, "holdings_b");
  assert.equal(h.render().content, null);
  h.holdCurrent(null);
  await h.render().selectHoldingsSource("holdings_a");
  assert.equal(h.render().selectedSourceId, "holdings_a");
  assert.ok(h.render().content);
  gate.resolve(
    new Response(JSON.stringify({ contractVersion: CONTRACT, vault, sources: h.sources() }), {
      headers: { "content-type": "application/json" },
    }),
  );
  await b;
  assert.equal(h.render().selectedSourceId, "holdings_a");
  assert.equal(h.render().sourceMetadata.source.resourceRef.resourceId, "holdings_a");
  assert.ok(h.render().content);
  h.unmount();
});

test("manual position preparation is local and unknown saves replay the exact sealed original", async () => {
  const h = harness();
  const model = await unlocked(h),
    before = h.requests.length;
  const edit = {
    accountId: "manual_account",
    assetId: null,
    instrument: {
      symbol: "TEST",
      market: "XNAS",
      currency: "USD",
      name: "Synthetic",
      assetType: "stock",
    },
    quantity: "2.5",
    unitCost: "10.25",
  };
  assert.equal(
    model.stagePositionEdit(
      edit,
      null,
      { accountId: "manual_account", displayName: "Manual" },
      model.editScope,
    ),
    true,
  );
  assert.equal(h.requests.length, before);
  assert.equal(h.counts().seals, 0);
  assert.equal(h.render().preview.resourceContent.data.profile, "folioview.holdings-facts.v2");
  h.failCommit(true);
  await h.render().save();
  assert.equal(h.render().hasPending, true);
  assert.equal(h.render().stagePositionEdit(edit, null, undefined, h.render().editScope), false);
  assert.equal(h.sealedArguments.length, 1);
  assert.equal(
    h.sealedArguments[0].content.data.accounts[0].positions[0].bookCost.amount,
    "25.625",
  );
  h.failCommit(false);
  await h.render().save();
  assert.equal(h.counts().seals, 1);
  assert.equal(h.commits.length, 2);
  assert.equal(h.commits[0].body, h.commits[1].body);
  h.unmount();
});
test("an intervening stored revision rejects a prepared position edit before creating another ciphertext", async () => {
  const h = harness();
  await unlocked(h);
  h.useCoherentSnapshot();
  await h.render().importFile(file);
  await h.render().save();
  const model = h.render(),
    current = model.content;
  assert.ok(current);
  const p = current.data.accounts[0].positions[0];
  assert.equal(
    model.stagePositionEdit(
      {
        accountId: current.data.accounts[0].accountId,
        assetId: p.assetId,
        instrument: null,
        quantity: "3",
        unitCost: "",
      },
      current.data.snapshotId,
      undefined,
      model.editScope,
    ),
    true,
  );
  assert.equal(h.render().preview.base.sourceRevision, 1);
  const seals = h.counts().seals,
    writes = h.commits.length;
  h.forceHead(2);
  await h.render().save();
  assert.equal(h.render().error, "version_conflict");
  assert.equal(h.counts().seals, seals);
  assert.equal(h.commits.length, writes);
  assert.ok(h.render().preview, "draft is retained for explicit review/cancel");
  h.render().lock();
  assert.equal(h.render().preview, null);
  assert.equal(h.render().importPreview, null);
  h.unmount();
});
test("position drafts reject a changed snapshot/account and cannot be created while locked", async () => {
  const h = harness();
  await unlocked(h);
  const oldScope = h.render().editScope;
  const edit = {
    accountId: "manual_account",
    assetId: null,
    instrument: {
      symbol: "TEST",
      market: "XNAS",
      currency: "USD",
      name: "Synthetic",
      assetType: "stock",
    },
    quantity: "2",
    unitCost: "0",
  };
  assert.equal(
    h.render().stagePositionEdit(
      edit,
      "stale_snapshot",
      {
        accountId: "manual_account",
        displayName: "Manual",
      },
      h.render().editScope,
    ),
    false,
  );
  assert.equal(h.render().error, "version_conflict");
  assert.equal(h.counts().seals, 0);
  h.render().lock();
  assert.equal(
    h
      .render()
      .stagePositionEdit(
        edit,
        null,
        { accountId: "manual_account", displayName: "Manual" },
        h.render().editScope,
      ),
    false,
  );
  assert.equal(h.render().preview, null);
  const unlocking = h.render().unlock();
  h.resolvePasskey();
  await unlocking;
  assert.notEqual(h.render().editScope, oldScope);
  assert.equal(
    h
      .render()
      .stagePositionEdit(
        edit,
        null,
        { accountId: "manual_account", displayName: "Manual" },
        oldScope,
      ),
    false,
    "an old form cannot adopt a later unlock even with the same account and empty head",
  );
  assert.equal(h.render().preview, null);
  h.unmount();
});

test("staged cash edits form a local preview, save and retry the identical ciphertext, and reject stale state", async () => {
  const h = harness();
  h.useCoherentSnapshot();
  const model = await unlocked(h),
    before = h.requests.length;
  const cashEdit = {
    accountId: "manual_account",
    balances: [
      { currency: "CAD", cashBalance: "404.83" },
      { currency: "USD", cashBalance: "-25.5" },
    ],
  };
  assert.equal(
    model.stageCashEdit(
      cashEdit,
      null,
      { accountId: "manual_account", displayName: "Manual" },
      model.editScope,
    ),
    true,
  );
  assert.equal(h.requests.length, before);
  assert.equal(h.counts().seals, 0);
  assert.equal(h.render().preview.resourceContent.data.profile, "folioview.holdings-facts.v2");
  assert.equal(h.render().preview.changes[0].entryKind, "cash");
  h.failCommit(true);
  await h.render().save();
  assert.equal(h.render().hasPending, true);
  assert.equal(h.render().stageCashEdit(cashEdit, null, undefined, h.render().editScope), false);
  assert.equal(h.sealedArguments.length, 1);
  assert.deepEqual(
    JSON.parse(JSON.stringify(h.sealedArguments[0].content.data.accounts[0].balances)),
    [
      { currency: "CAD", cashBalance: "404.83", buyingPower: null },
      { currency: "USD", cashBalance: "-25.5", buyingPower: null },
    ],
  );
  h.failCommit(false);
  await h.render().save();
  assert.equal(h.counts().seals, 1);
  assert.equal(h.commits.length, 2);
  assert.equal(h.commits[0].body, h.commits[1].body);

  // Submitting identical empty cash against saved snapshot rejects with no_changes; stale snapshot rejects with version_conflict.
  const current = h.render().content;
  assert.equal(
    h
      .render()
      .stageCashEdit(
        { accountId: current.data.accounts[0].accountId, balances: [] },
        current.data.snapshotId,
        undefined,
        h.render().editScope,
      ),
    false,
  );
  assert.equal(h.render().error, "no_changes");
  assert.equal(
    h.render().stageCashEdit(
      {
        accountId: current.data.accounts[0].accountId,
        balances: [{ currency: "CAD", cashBalance: "500" }],
      },
      "stale_snapshot",
      undefined,
      h.render().editScope,
    ),
    false,
  );
  assert.equal(h.render().error, "version_conflict");
  h.unmount();
});

test("retrying an unlocked failed holdings read actually contacts Portfolio and retains failure until a successful read", async () => {
  const h = harness();
  await unlocked(h);
  h.failRead(503);
  await h.render().readStored();
  assert.equal(h.render().phase, "unlocked");
  assert.equal(h.render().error, "service_unavailable");
  const start = h.requests.length;
  await h.render().readStored();
  assert.ok(h.requests.slice(start).some((r) => r.service === "portfolio"));
  assert.equal(h.render().error, "service_unavailable");
  assert.equal(h.render().sourceMetadata, null);
  h.failRead(null);
  const retry = h.requests.length;
  await h.render().readStored();
  assert.ok(h.requests.slice(retry).some((r) => r.service === "portfolio"));
  assert.equal(h.render().error, "");
  assert.equal(h.render().sourceMetadata.state, "active");
  assert.equal(h.render().phase, "unlocked");
  h.unmount();
});

function sharedResourceView(h) {
  const { hooks, jsx } = require("./resource-ui-harness.cjs"),
    ui = hooks();
  const { compile: component } = require("./resource-library-helpers.cjs");
  const { default: ResourcesPanel } = component(
    "../components/ResourcesPanel.tsx",
    {
      react: ui.react,
      "react/jsx-runtime": { jsx, jsxs: jsx },
      "next-intl": { useTranslations: () => (key) => key },
      "next/dynamic": { __esModule: true, default: () => () => null },
      "@/components/useHoldingsWorkspace": {},
      "@/lib/holdings-facts": component("../lib/holdings-facts.ts"),
      "./HoldingsEditor": { __esModule: true, default: () => null },
      "./HoldingsValuation": { __esModule: true, default: () => null },
      "./ResourceLibrary": { __esModule: true, default: () => null },
      "./PasskeyHelp": {},
      "./HoldingsSourceBar": {},
      "./useDisplayNames": { useDisplayNames: () => ({ scope: "names" }) },
      "./ResourcesPanel.module.css": { __esModule: true, default: {} },
    },
    { document: h.document },
  );
  return {
    render: (active = true) =>
      ui.render(() => {
        const panel = ResourcesPanel({ workspace: h.render(), active });
        return panel.type(panel.props);
      }),
    close: () => ui.close(),
  };
}

async function pumpResourceView(view, active = true, turns = 6) {
  for (let i = 0; i < turns; i++) {
    view.render(active);
    await settle();
  }
}

test("a fresh workspace tab return does not reload the vault or prompt for a Passkey", async () => {
  let now = Date.now();
  const h = harness({
    sharedUnlock: true,
    sharedResume: true,
    now: () => now,
  });
  await ready(h);
  const before = h.requests.length;
  h.visibility(false);
  now += 29 * 60 * 1000;
  h.visibility(true);
  await settle();
  assert.equal(h.requests.length, before);
  assert.equal(h.render().phase, "unlocked");
  h.visibility(false);
  now += 60 * 1000;
  h.visibility(true);
  await settle();
  assert.ok(h.requests.length > before);
  assert.equal(h.counts().passkeyCalls, 0);
  h.unmount();
});

test("a fresh Resources tab restores the selected saved snapshot without any reads", async () => {
  let now = Date.now();
  const h = harness({ sharedUnlock: true, sharedResume: true, now: () => now });
  await ready(h);
  const view = sharedResourceView(h);
  await pumpResourceView(view);
  assert.equal(h.render().sourceMetadata.snapshotId, null);
  await h.render().importFile(file);
  await h.render().save();
  const saved = JSON.stringify(h.render().content),
    selected = h.render().selectedSourceId,
    snapshotReads = () =>
      h.requests.filter((r) => r.route.includes("/snapshots/") && !r.options.method).length;
  assert.ok(h.render().content);
  const before = snapshotReads();
  h.visibility(false);
  await pumpResourceView(view);
  assert.equal(h.render().content, null, "hidden plaintext cleanup remains intact");
  assert.equal(h.render().displayCache.holdings.size, 1);
  assert.equal(snapshotReads(), before, "hidden Resources must not start a Portfolio read");
  const requestsBeforeReturn = h.requests.length;
  now += 29 * 60 * 1000;
  h.visibility(true);
  await pumpResourceView(view);
  assert.equal(h.render().selectedSourceId, selected);
  assert.equal(
    JSON.stringify(h.render().content),
    saved,
    "focus restores data without pressing Refresh",
  );
  assert.equal(snapshotReads(), before, "fresh return does not reread the encrypted snapshot");
  assert.equal(h.requests.length, requestsBeforeReturn, "no vault or Portfolio read");
  const complete = h.requests.length;
  await pumpResourceView(view);
  assert.equal(h.requests.length, complete, "settled renders do not loop or reload catalogue");
  for (let i = 0; i < 3; i++) {
    h.visibility(true);
    await pumpResourceView(view);
  }
  assert.equal(snapshotReads(), before, "a visible-event storm cannot reread the same generation");
  assert.equal(h.counts().passkeyCalls, 0);
  view.close();
  h.unmount();
});

test("visibility-hidden unresolved source waits for visible active Resources before automatic reading", async () => {
  const h = harness({ sharedUnlock: true, sharedResume: true });
  await ready(h);
  const view = sharedResourceView(h);
  h.visibility(false);
  await pumpResourceView(view);
  assert.equal(h.requests.filter((r) => r.service === "portfolio").length, 0);
  h.visibility(true);
  await pumpResourceView(view, false);
  assert.equal(h.requests.filter((r) => r.service === "portfolio").length, 0);
  await pumpResourceView(view);
  assert.equal(
    h.render().sourceMetadata.snapshotId,
    null,
    "a successful empty head remains confirmed empty",
  );
  const complete = h.requests.length;
  await pumpResourceView(view);
  assert.equal(h.requests.length, complete);
  view.close();
  h.unmount();
});

test("a formerly empty source reads a new head written while hidden without a duplicate initial empty read", async () => {
  let now = Date.now();
  const h = harness({ now: () => now });
  await unlocked(h);
  assert.equal(h.render().sourceMetadata.snapshotId, null);
  const view = sharedResourceView(h),
    before = h.requests.length;
  await pumpResourceView(view);
  assert.equal(h.requests.length, before, "unlock already confirmed this generation's empty head");
  h.visibility(false);
  h.forceHead(1); // Another device stores the first snapshot while this document is hidden.
  await pumpResourceView(view);
  now += 30 * 60 * 1000;
  h.visibility(true);
  await pumpResourceView(view);
  assert.equal(h.render().sourceMetadata.snapshotId, "snapshot_remote_newer");
  assert.ok(h.render().content);
  const loaded = h.requests.length;
  await pumpResourceView(view);
  assert.equal(h.requests.length, loaded);
  view.close();
  h.unmount();
});

test("failed visibility restoration stays an error until explicit retry instead of becoming empty or looping", async () => {
  let now = Date.now();
  const h = harness({ now: () => now });
  await unlocked(h);
  await h.render().importFile(file);
  await h.render().save();
  const view = sharedResourceView(h);
  h.visibility(false);
  h.failRead(503);
  now += 30 * 60 * 1000;
  h.visibility(true);
  await pumpResourceView(view);
  assert.equal(h.render().error, "service_unavailable");
  assert.equal(h.render().content, null);
  assert.equal(h.render().sourceMetadata, null, "failed metadata is not confirmed empty");
  const failed = h.requests.length;
  await pumpResourceView(view);
  view.render(false);
  await pumpResourceView(view);
  assert.equal(h.requests.length, failed, "error is not an automatic retry storm");
  h.failRead(null);
  await h.render().readStored();
  await pumpResourceView(view);
  assert.equal(h.render().error, "");
  assert.ok(h.render().content);
  view.close();
  h.unmount();
});

test("visibility restoration never resaves an unknown-ack outbox or bypasses its pending guard", async () => {
  const h = harness();
  await unlocked(h);
  await h.render().importFile(file);
  h.failCommit(true);
  await h.render().save();
  assert.equal(h.render().hasPending, true);
  const pending = JSON.stringify([...h.outboxes]),
    commits = h.commits.length,
    seals = h.counts().seals;
  const view = sharedResourceView(h);
  h.visibility(false);
  h.visibility(true);
  const start = h.requests.length;
  await pumpResourceView(view);
  assert.equal(h.render().hasPending, true);
  assert.equal(JSON.stringify([...h.outboxes]), pending);
  assert.equal(h.commits.length, commits);
  assert.equal(h.counts().seals, seals);
  assert.ok(!h.requests.slice(start).some((r) => r.service === "portfolio"));
  view.close();
  h.unmount();
});

test("visibility recovery neither submits an unsaved preview nor bypasses a pending source mutation", async () => {
  const preview = harness();
  await unlocked(preview);
  await preview.render().importFile(file);
  assert.ok(preview.render().preview);
  const previewView = sharedResourceView(preview);
  preview.visibility(false);
  preview.visibility(true);
  await pumpResourceView(previewView);
  assert.ok(preview.render().preview, "a fresh return restores the unsaved preview");
  assert.equal(preview.commits.length, 0);
  assert.equal(preview.counts().seals, 0);
  previewView.close();
  preview.unmount();

  const mutation = harness();
  await unlocked(mutation);
  mutation.failMutation("after");
  await mutation.render().reviewSourceChange("disconnect");
  await mutation.render().confirmSourceChange();
  assert.ok(mutation.render().sourceMutation);
  const journal = JSON.stringify([...mutation.sourcePackets]),
    operation = mutation.render().sourceMutation.operationId,
    counts = mutation.mutationCounts(),
    view = sharedResourceView(mutation);
  mutation.visibility(false);
  mutation.visibility(true);
  const start = mutation.requests.length;
  await pumpResourceView(view);
  assert.equal(mutation.render().sourceMutation.operationId, operation);
  assert.equal(JSON.stringify([...mutation.sourcePackets]), journal);
  assert.deepEqual(mutation.mutationCounts(), counts);
  assert.ok(!mutation.requests.slice(start).some((r) => r.service === "portfolio"));
  view.close();
  mutation.unmount();
});

test("late restored snapshot cannot cross explicit lock logout or another owner", async () => {
  for (const change of ["lock", "logout", "owner"]) {
    let now = Date.now();
    const h = harness({ now: () => now });
    await unlocked(h);
    await h.render().importFile(file);
    await h.render().save();
    const view = sharedResourceView(h),
      held = deferred();
    h.visibility(false);
    h.holdBody(held);
    now += 30 * 60 * 1000;
    h.visibility(true);
    await pumpResourceView(view);
    assert.ok(h.bodyReads() > 0);
    if (change === "lock") h.render().lock();
    else
      h.auth(
        change === "logout"
          ? { status: "anonymous", sessionKey: null, profile: null }
          : { status: "authenticated", sessionKey: "owner_b:1", profile: { uid: "owner_b" } },
      );
    h.render();
    held.resolve();
    await pumpResourceView(view);
    assert.equal(h.render().content, null, change);
    assert.equal(h.render().preview, null, change);
    assert.equal(h.render().displayCache.holdings.size, 0, change);
    view.close();
    h.unmount();
  }
});

test("shared unlock restores missing Portfolio metadata only after visible resource entry, through the real readStored path", async () => {
  const h = harness({ sharedUnlock: true, sharedResume: true });
  let model = await ready(h);
  assert.equal(model.phase, "unlocked");
  assert.equal(model.sourceMetadata, null, "shared resume alone has not loaded Portfolio");
  assert.equal(model.content, null);
  assert.equal(model.error, "");
  assert.equal(h.requests.filter((r) => r.service === "portfolio").length, 0);
  const view = sharedResourceView(h);
  view.render(false);
  await settle();
  assert.equal(h.requests.filter((r) => r.service === "portfolio").length, 0);
  view.render();
  await settle();
  view.render();
  model = h.render();
  assert.equal(model.sourceMetadata.state, "active");
  assert.ok(
    h.requests.some((r) => r.service === "portfolio" && r.route.endsWith("/authority-sync")),
  );
  assert.equal(h.counts().passkeyCalls, 0);
  assert.equal(h.instances.length, 1);
  const requests = h.requests.length;
  view.render();
  view.render(false);
  view.render();
  await settle();
  assert.equal(h.requests.length, requests, "known metadata and same generation do not reread");
  view.close();
  h.unmount();
});

test("failed shared resource recovery stays explicit and read-only shared unlock never starts an automatic Portfolio read", async () => {
  const h = harness({ sharedUnlock: true, sharedResume: true });
  await ready(h);
  h.failRead(503);
  const view = sharedResourceView(h);
  view.render();
  await settle();
  view.render();
  assert.equal(h.render().error, "service_unavailable");
  assert.equal(h.render().sourceMetadata, null);
  const requests = h.requests.length;
  view.render(false);
  view.render();
  await settle();
  assert.equal(h.requests.length, requests, "failure cannot turn into an automatic retry loop");
  h.failRead(null);
  await h.render().readStored();
  view.render();
  assert.equal(h.render().error, "");
  assert.equal(h.render().sourceMetadata.state, "active");
  view.close();
  h.unmount();
  const readOnly = harness({ sharedUnlock: true, sharedResume: true, resultCanWrite: false });
  await ready(readOnly);
  const readonlyView = sharedResourceView(readOnly);
  readonlyView.render();
  await settle();
  assert.equal(readOnly.render().canWriteState, false);
  assert.equal(readOnly.render().sourceMetadata, null);
  assert.equal(readOnly.requests.filter((r) => r.service === "portfolio").length, 0);
  readonlyView.close();
  readOnly.unmount();
});

test("display-bound forState=false vault refresh invokes the existing result-vault verifier and parser without another GET", async () => {
  const h = harness({ sharedUnlock: true, sharedResume: true, resultCanWrite: false });
  const model = await ready(h),
    instance = h.instances[0];
  const original = instance.acceptResultVault.bind(instance),
    accepted = [];
  instance.acceptResultVault = async (value) => {
    accepted.push(value);
    return original(value);
  };
  const requests = h.requests.length;
  let reads = 0;
  const result = await model.refreshVault(new AbortController().signal, false, async () => {
    reads++;
    return Response.json({ contractVersion: CONTRACT, vault, sources: [source] });
  });
  assert.equal(result.vaultId, vault.vaultId);
  assert.equal(reads, 1);
  assert.equal(accepted.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(accepted[0])), vault);
  assert.equal(h.requests.length, requests, "the display aggregate supplies the only GET response");
  assert.equal(h.instances.length, 1);
  assert.equal(h.render().canWriteState, false, "result display cannot grant state authority");
  for (const invalid of [
    JSON.stringify({ contractVersion: "unknown", vault, sources: [source] }),
    " ".repeat(1_048_577),
  ]) {
    await assert.rejects(
      model.refreshVault(new AbortController().signal, false, async () => new Response(invalid)),
      (e) => e.code === "invalid_response",
    );
    assert.equal(accepted.length, 1, "invalid aggregate must not reach the result-vault verifier");
  }
  assert.equal(h.requests.length, requests);
  h.unmount();
});

test("display-bound result-vault refresh rejects an Owner change before verification and state adoption", async () => {
  const h = harness(),
    model = await unlocked(h),
    instance = h.instances[0];
  const original = instance.acceptResultVault.bind(instance),
    accepted = [];
  instance.acceptResultVault = async (value) => {
    accepted.push(value);
    return original(value);
  };
  const gate = deferred();
  const refresh = model.refreshVault(new AbortController().signal, false, () => gate.promise);
  const rejected = assert.rejects(refresh, (e) => e.code === "cancelled");
  await settle();
  h.auth({ status: "anonymous", sessionKey: null, profile: null });
  h.render();
  gate.resolve(Response.json({ contractVersion: CONTRACT, vault, sources: [source] }));
  await rejected;
  assert.equal(accepted.length, 0);
  assert.equal(h.render().vault, null);
  assert.equal(h.render().canWriteState, false);
  h.unmount();
});

function agentUnlockView(h) {
  const { hooks, jsx, all } = require("./resource-ui-harness.cjs"),
    ui = hooks();
  const { compile: component } = require("./resource-library-helpers.cjs");
  let action;
  const { PersistentAgentsPanel } = component(
    "../components/PersistentAgentsPanel.tsx",
    {
      react: ui.react,
      "react/jsx-runtime": { jsx, jsxs: jsx },
      "next-intl": { useTranslations: () => (key) => key, useLocale: () => "en" },
      "@/lib/provider-groups": component("../lib/provider-groups.ts"),
      "@/lib/agent-connections": component("../lib/agent-connections.ts"),
      "./ProviderMark": { ProviderMark: () => null },
      "./ReportDialog": { ReportDialog: () => null },
      "./useWorkSubscription": { useWorkSubscription: () => ({ state: "ready" }) },
      "./WorkspaceFeedback": { LoadingIndicator: () => null, InlineError: () => null },
      "./AuthProvider": { useAuth: () => ({}) },
      "@/lib/native-owner-bridge": {},
      "@/lib/agent-authorization": {},
      "@/lib/persistent-experience-controller": {
        DEFAULT_CONNECTION_SECONDS: 7776000,
        TEMPORARY_CONNECTION_SECONDS: 900,
      },
      "./AgentsPanel.module.css": { __esModule: true, default: {} },
    },
    { Intl, setInterval: () => 0, clearInterval() {} },
  );
  return {
    click() {
      const workspace = h.render();
      const tree = ui.render(() =>
        PersistentAgentsPanel({
          workspace: {
            ...workspace,
            unlock(options) {
              action = workspace.unlock(options);
              return action;
            },
          },
          model: {
            owner: workspace.owner,
            unlocked: false,
            loading: false,
            loaded: false,
            loadError: false,
            displayState: "locked",
            error: "",
            busy: false,
            enabled: false,
            providerStates: {},
            views: [],
          },
          origin: "https://agent-hub-api-123456789.northamerica-northeast2.run.app",
          active: false,
        }),
      );
      const button = all(
        tree,
        (node) => node.type === "button" && node.props.children === "unlock",
      )[0];
      assert.ok(button, "real Agent panel exposes its unlock action");
      assert.equal(Boolean(button.props.disabled), false);
      button.props.onClick();
      assert.ok(action, "button invokes the original workspace unlock");
      return action;
    },
    close: () => ui.close(),
  };
}

test("Agent unlock button keeps current vault/archive/Worker authority checks and writable access without reading holdings", async () => {
  const h = harness();
  let view;
  try {
    await ready(h);
    view = agentUnlockView(h);
    const start = h.requests.length;
    const unlocking = view.click();
    h.resolvePasskey();
    await unlocking;
    const model = h.render();
    assert.equal(model.phase, "unlocked");
    assert.equal(model.canWriteState, true);
    assert.equal(model.needsDeviceApproval, false);
    assert.equal(model.content, null);
    assert.equal(model.sourceMetadata, null);
    assert.equal(h.counts().passkeyCalls, 1);
    assert.equal(h.counts().readOnlyUnlocks, 1);
    assert.equal(h.counts().strictUnlocks, 0);
    assert.equal(h.instances.length, 1);
    assert.deepEqual(
      h.requests.slice(start).map((r) => [r.service, r.route]),
      [
        ["agent-hub", "/api/v2/vaults/current"],
        ["agent-hub", "/api/v2/vaults/vault_a/archive"],
        ["agent-hub", "/api/v2/vaults/current"],
      ],
    );
    assert.equal(h.requests.filter((r) => r.service === "portfolio").length, 0);
    // Entering Resources can still explicitly read the existing source through its full authority path.
    await model.readStored();
    assert.equal(h.render().sourceMetadata.state, "active");
    assert.ok(
      h.requests.some((r) => r.service === "portfolio" && r.route.endsWith("/authority-sync")),
    );
    assert.equal(h.counts().passkeyCalls, 1);
  } finally {
    view?.close();
    h.unmount();
  }
});

test("Agent unlock button cannot enable an unapproved device or invent writable access", async () => {
  for (const options of [{ needsDeviceRegistration: true }, { resultCanWrite: false }]) {
    const h = harness(options);
    let view;
    try {
      await ready(h);
      view = agentUnlockView(h);
      const unlocking = view.click();
      h.resolvePasskey();
      await unlocking;
      const model = h.render();
      assert.equal(model.phase, "needs-device");
      assert.equal(model.needsDeviceApproval, true);
      assert.equal(model.canWriteState, false);
      assert.equal(h.counts().readOnlyUnlocks, 1);
      assert.equal(h.counts().strictUnlocks, 0);
      assert.equal(h.requests.filter((r) => r.route.endsWith("/registry")).length, 0);
      assert.equal(h.requests.filter((r) => r.service === "portfolio").length, 0);
    } finally {
      view?.close();
      h.unmount();
    }
  }
});

test("Agent unlock late Passkey completion cannot restore the previous Owner", async () => {
  const h = harness();
  let view;
  try {
    await ready(h);
    view = agentUnlockView(h);
    const unlocking = view.click();
    await settle();
    h.auth({ status: "authenticated", sessionKey: "owner_b", profile: { uid: "uid_b" } });
    h.render();
    h.resolvePasskey();
    await unlocking;
    const model = h.render();
    assert.notEqual(model.phase, "unlocked");
    assert.equal(model.canWriteState, false);
    assert.equal(model.content, null);
    assert.equal(h.requests.filter((r) => r.service === "portfolio").length, 0);
  } finally {
    view?.close();
    h.unmount();
  }
});

test("fresh writable holdings view uses only current plus one view and publishes the original verified snapshot", async () => {
  const h = harness({ viewMode: "complete" });
  try {
    await unlocked(h);
    await h.render().importFile(file);
    await h.render().save();
    const start = h.requests.length,
      passkeys = h.counts().passkeyCalls;
    await h.render().readStored();
    const reads = h.requests.slice(start);
    assert.deepEqual(
      reads.map((r) => [r.service, r.route]),
      [
        ["agent-hub", "/api/v2/vaults/current"],
        ["portfolio", "/api/v3/holdings/sources/holdings_a/view/query"],
      ],
    );
    assert.equal(h.render().error, "");
    assert.equal(h.render().sourceMetadata.revision, 1);
    assert.ok(h.render().content);
    assert.equal(h.counts().passkeyCalls, passkeys);
    const expected = reads[1].options.json.expected;
    assert.equal(expected.registrySequence, 1);
    assert.equal(expected.sourceEpoch, 1);
    assert.deepEqual([...expected.recipientKeyIds], ["r".repeat(43), "s".repeat(43)]);
  } finally {
    h.unmount();
  }
});
test("selecting another holdings source uses one exact combined Portfolio view", async () => {
  const h = harness({ viewMode: "complete" });
  try {
    await unlocked(h);
    const second = {
      ...source,
      resourceRef: { ...source.resourceRef, resourceId: "holdings_b", incarnation: "inc_b" },
    };
    h.sources().push(second);
    await h.render().refreshVault(new AbortController().signal);
    const start = h.requests.length;
    await h.render().selectHoldingsSource("holdings_b");
    const reads = h.requests.slice(start);
    assert.deepEqual(
      reads.map((request) => [request.service, request.route]),
      [
        ["agent-hub", "/api/v2/vaults/current"],
        ["portfolio", "/api/v3/holdings/sources/holdings_b/view/query"],
      ],
    );
    assert.equal(reads[1].options.json.expected.resourceRef.incarnation, "inc_b");
    assert.equal(h.render().sourceMetadata.source.resourceRef.resourceId, "holdings_b");
    assert.equal(h.render().error, "");
  } finally {
    h.unmount();
  }
});

test("combined holdings hints are only transport hints and preserve the original metadata-first five-step chain", async () => {
  for (const viewMode of ["sync_required", "separate"]) {
    const h = harness({ viewMode });
    try {
      await unlocked(h);
      await h.render().importFile(file);
      await h.render().save();
      const start = h.requests.length;
      await h.render().readStored();
      assert.deepEqual(
        h.requests.slice(start).map((r) => r.route),
        [
          "/api/v2/vaults/current",
          "/api/v3/holdings/sources/holdings_a/view/query",
          "/api/v2/holdings/sources/holdings_a",
          "/api/v2/vaults/current/authority-token",
          "/api/v2/holdings/sources/holdings_a/authority-sync",
          "/api/v2/holdings/sources/holdings_a",
          "/api/v2/holdings/sources/holdings_a/snapshots/snapshot_encrypted",
        ],
      );
      assert.equal(h.render().error, "");
    } finally {
      h.unmount();
    }
  }
});
test("genuine empty combined source remains empty without opening ciphertext or inventing source data", async () => {
  const h = harness({ viewMode: "complete" });
  try {
    await unlocked(h);
    const start = h.requests.length,
      opens = h.counts().opens;
    await h.render().readStored();
    assert.equal(h.requests.length - start, 2);
    assert.equal(h.counts().opens, opens);
    assert.equal(h.render().sourceMetadata.snapshotId, null);
    assert.equal(h.render().sourceMetadata.revision, 0);
    assert.equal(h.render().content, null);
    assert.equal(h.render().error, "");
  } finally {
    h.unmount();
  }
});
test("404 and malformed combined holdings replies never trigger implicit legacy reads or a partial success", async () => {
  for (const response of [
    new Response("{}", { status: 404 }),
    Response.json({
      contractVersion: CONTRACT,
      profile: "folioview.owner-holdings-view.v1",
      vaultId: "vault_a",
      sourceId: "holdings_a",
      mode: "separate",
      metadata: { state: "active" },
      snapshot: null,
    }),
  ]) {
    const h = harness({ viewMode: "complete" });
    try {
      await unlocked(h);
      h.setViewReply(response);
      const start = h.requests.length;
      await h.render().readStored();
      assert.equal(h.requests.length - start, 2);
      assert.notEqual(h.render().error, "");
      assert.equal(h.render().sourceMetadata, null);
    } finally {
      h.unmount();
    }
  }
});
test("an actual hidden local outbox prevents the fast read even when the UI hasPending flag is false", async () => {
  const h = harness({ viewMode: "complete" });
  try {
    await unlocked(h);
    assert.equal(h.render().hasPending, false);
    const original = {
      operationId: "original_unknown_upload_0001",
      snapshotId: "snapshot_unknown",
    };
    h.outboxes.set("owner_a", original);
    const start = h.requests.length;
    await h.render().readStored();
    assert.equal(
      h.requests.slice(start).some((r) => r.route.endsWith("/view/query")),
      false,
    );
    assert.equal(h.requests[start + 1].route, "/api/v2/holdings/sources/holdings_a");
    assert.equal(h.render().hasPending, true);
    assert.equal(h.outboxes.get("owner_a"), original);
    assert.equal(h.requests.slice(start).filter((r) => r.options.method === "PUT").length, 0);
  } finally {
    h.unmount();
  }
});
test("a local journal appearing while the view is in flight discards the prepared DTO and resumes legacy recovery", async () => {
  const h = harness({ viewMode: "complete" }),
    gate = deferred();
  try {
    await unlocked(h);
    h.setViewReply(() => gate.promise);
    const start = h.requests.length,
      reading = h.render().readStored();
    await settle();
    assert.equal(h.requests.at(-1).route.endsWith("/view/query"), true);
    h.outboxes.set("owner_a", { operationId: "late_unknown_upload_0001" });
    gate.resolve(
      Response.json({
        contractVersion: CONTRACT,
        profile: "folioview.owner-holdings-view.v1",
        vaultId: "vault_a",
        sourceId: "holdings_a",
        mode: "complete",
        metadata: {
          contractVersion: CONTRACT,
          ownerSubject: "a".repeat(64),
          sourceId: "holdings_a",
          vaultId: "vault_a",
          resourceRef: source.resourceRef,
          sourceEpoch: 1,
          revision: 0,
          snapshotId: null,
          snapshotSourceEpoch: null,
          authorityVersion: 1,
          state: "active",
          pendingMutationId: null,
        },
        snapshot: null,
      }),
    );
    await reading;
    assert.ok(
      h.requests.slice(start).some((r) => r.route === "/api/v2/holdings/sources/holdings_a"),
    );
    assert.ok(h.requests.slice(start).some((r) => r.route.endsWith("/authority-sync")));
    assert.equal(h.render().hasPending, true);
  } finally {
    gate.resolve(Response.json({}));
    h.unmount();
  }
});
test("combined snapshot metadata is not published before the original Worker finishes and late Owner changes cannot publish it", async () => {
  const h = harness({ viewMode: "complete" }),
    gate = deferred();
  try {
    await unlocked(h);
    await h.render().importFile(file);
    await h.render().save();
    h.holdSnapshotOpen(gate);
    const reading = h.render().readStored();
    await settle();
    assert.equal(h.render().content, null);
    h.auth({ status: "authenticated", sessionKey: "other_owner", profile: { uid: "other_owner" } });
    h.render();
    gate.resolve();
    await reading;
    assert.equal(h.render().content, null);
    assert.equal(h.render().sourceMetadata, null);
  } finally {
    gate.resolve();
    h.unmount();
  }
});

test("fresh view expectation and decryption delegate to the actual production Worker with retained epoch-one owner snapshots", async () => {
  const real = await require("./full-flow-crypto-fixture.cjs").createHarness(),
    h = harness({ hasSource: false, viewMode: "complete" });
  let worker;
  try {
    const f = await require("./full-flow-crypto-fixture.cjs").createOwner(real, "owner_a"),
      saved = await require("./full-flow-crypto-fixture.cjs").importHoldings(real, f);
    await unlocked(h);
    h.setRemoteVault(f.vault);
    const selected = { ...saved.source, sourceEpoch: 2 };
    h.sources().push(selected);
    const { compile: component } = require("./resource-library-helpers.cjs"),
      kernel = component("../lib/encrypted-vault-engine.ts", {
        "./encrypted-core": real.core,
        "./encrypted-types": real.types,
      });
    const waiters = new Map(),
      methods = [];
    let id = 0;
    worker = kernel.createVaultKernel(
      (r) => {
        waiters.get(r.id)?.(r);
        waiters.delete(r.id);
      },
      () => f.session,
    );
    const call = (method, args) =>
      new Promise((resolve, reject) => {
        const n = ++id;
        methods.push(method);
        waiters.set(n, (r) => (r.ok ? resolve(r.result) : reject({ code: r.error })));
        worker.postMessage({ id: n, method, args });
      });
    await call("init", { uid: f.uid });
    h.instances[0].acceptVault = (value) => call("acceptVault", { vault: value });
    h.instances[0].taskAuthority = (current) => call("taskAuthority", { current });
    h.instances[0].openSnapshot = (value, source) => call("openSnapshot", { value, source });
    h.setViewReply((_route, options) => {
      assert.equal(
        require("./holdings-view-helpers.cjs").holdingsViewRequest(
          options.json,
          selected.resourceRef.resourceId,
        ),
        true,
      );
      return Response.json({
        contractVersion: CONTRACT,
        profile: "folioview.owner-holdings-view.v1",
        vaultId: f.vault.vaultId,
        sourceId: selected.resourceRef.resourceId,
        mode: "complete",
        metadata: {
          contractVersion: CONTRACT,
          ownerSubject: f.owner,
          sourceId: selected.resourceRef.resourceId,
          vaultId: f.vault.vaultId,
          resourceRef: selected.resourceRef,
          sourceEpoch: 2,
          revision: 1,
          snapshotId: saved.response.receipt.snapshotId,
          snapshotSourceEpoch: 1,
          authorityVersion: 2,
          state: "active",
          pendingMutationId: null,
        },
        snapshot: saved.response,
      });
    });
    const start = h.requests.length;
    await h.render().readStored();
    assert.equal(h.render().error, "");
    assert.equal(h.requests.length - start, 2);
    assert.equal(h.render().sourceMetadata.source.sourceEpoch, 2);
    assert.equal(h.render().sourceMetadata.snapshotSourceEpoch, 1);
    assert.equal(h.render().content.data.snapshotId, saved.response.receipt.snapshotId);
    assert.deepEqual(methods, ["init", "acceptVault", "taskAuthority", "openSnapshot"]);
    const acceptedMetadata = h.render().sourceMetadata;
    h.setViewReply(() => {
      const bad = structuredClone(saved.response);
      const signature = bad.carrier.signedObject.signature;
      bad.carrier.signedObject.signature = (signature[0] === "A" ? "B" : "A") + signature.slice(1);
      return Response.json({
        contractVersion: CONTRACT,
        profile: "folioview.owner-holdings-view.v1",
        vaultId: f.vault.vaultId,
        sourceId: selected.resourceRef.resourceId,
        mode: "complete",
        metadata: {
          contractVersion: CONTRACT,
          ownerSubject: f.owner,
          sourceId: selected.resourceRef.resourceId,
          vaultId: f.vault.vaultId,
          resourceRef: selected.resourceRef,
          sourceEpoch: 2,
          revision: 1,
          snapshotId: saved.response.receipt.snapshotId,
          snapshotSourceEpoch: 1,
          authorityVersion: 3,
          state: "active",
          pendingMutationId: null,
        },
        snapshot: bad,
      });
    });
    const badStart = h.requests.length;
    await h.render().readStored();
    assert.notEqual(h.render().error, "");
    assert.equal(h.render().content, null);
    assert.deepEqual(h.render().sourceMetadata, acceptedMetadata);
    assert.equal(h.render().sourceMetadata.authorityVersion, 2);
    assert.equal(h.requests.length - badStart, 2); // Crypto failure is never a transport hint.
  } finally {
    worker?.terminate();
    h.unmount();
    await real.close();
  }
});

test("view journal fallback retains the same fresh vault version even when React has not rendered it", async () => {
  const h = harness({ viewMode: "complete" });
  try {
    await unlocked(h);
    await h.render().importFile(file);
    await h.render().save();
    const before = h.render();
    before.displayCache.holdings.clear();
    assert.equal(before.vault.version, 1);
    h.setRemoteVault({ ...vault, version: 2 });
    const value = require("./holdings-view-fixtures.cjs").view();
    value.vaultId = "vault_a";
    value.sourceId = "holdings_a";
    Object.assign(value.metadata, {
      vaultId: "vault_a",
      sourceId: "holdings_a",
      resourceRef: source.resourceRef,
      sourceEpoch: 1,
      snapshotId: "snapshot_encrypted",
      snapshotSourceEpoch: 1,
    });
    Object.assign(value.snapshot.receipt, {
      vaultId: "vault_a",
      resourceRef: source.resourceRef,
      snapshotId: "snapshot_encrypted",
      snapshotPath: "/api/v2/holdings/sources/holdings_a/snapshots/snapshot_encrypted",
    });
    h.setViewReply(() => {
      h.outboxes.set("owner_a", { operationId: "late_journal_operation_0001" });
      return Response.json(value);
    });
    const start = h.requests.length;
    await before.readStored(); // Deliberately no render while the fresh read and fallback run.
    const cacheKeys = [...before.displayCache.holdings.keys()].map(JSON.parse);
    assert.equal(cacheKeys.length, 1);
    assert.equal(cacheKeys[0][3], 2);
    const model = h.render();
    assert.equal(model.vault.version, 2);
    assert.equal(model.hasPending, true);
    assert.equal(model.error, "");
    assert.equal(h.requests.slice(start).filter((r) => r.route.endsWith("/view/query")).length, 1);
    assert.ok(h.requests.slice(start).some((r) => r.route.endsWith("/authority-sync")));
  } finally {
    h.unmount();
  }
});

test("actual source-mutation journals before or during a view preserve the original recovery read without replaying writes", async () => {
  for (const late of [false, true]) {
    const h = harness({ viewMode: "complete" });
    try {
      await unlocked(h);
      const prepare = () =>
        h.instances[0].prepareSourceMutation({ source, expectedVersion: 1, action: "fence" });
      let packet;
      if (!late) packet = await prepare();
      else
        h.setViewReply(async () => {
          packet = await prepare();
          const value = require("./holdings-view-fixtures.cjs").view("complete", true);
          value.vaultId = "vault_a";
          value.sourceId = "holdings_a";
          Object.assign(value.metadata, {
            vaultId: "vault_a",
            sourceId: "holdings_a",
            resourceRef: source.resourceRef,
            sourceEpoch: 1,
          });
          return Response.json(value);
        });
      assert.equal(h.render().sourceMutation, null);
      const start = h.requests.length;
      await h.render().readStored();
      const reads = h.requests.slice(start);
      assert.equal(reads.filter((r) => r.route.endsWith("/view/query")).length, late ? 1 : 0);
      assert.equal(h.render().error, "");
      assert.equal(h.render().sourceMutation.operationId, packet.operationId);
      assert.equal(h.render().sourceMutation.state, "prepared");
      assert.equal(h.sourcePackets.get("owner_a:holdings_a"), packet);
      assert.ok(
        reads.some(
          (r) => r.route === `/api/v2/holdings/sources/holdings_a/mutations/${packet.operationId}`,
        ),
      );
      assert.ok(reads.some((r) => r.route.endsWith("/authority-sync")));
      assert.equal(reads.filter((r) => ["PUT", "DELETE"].includes(r.options.method)).length, 0);
    } finally {
      h.unmount();
    }
  }
});

async function displayControllerFixture({ shared = false, readonly = false, displayModule } = {}) {
  const fixture = await require("./resource-display-fixtures.cjs").fixture("owner_a"),
    { runtime, owner } = fixture;
  if (readonly) {
    const summary = (await owner.session.deviceManagement(owner.vault)).summary;
    owner.time(Math.max(...summary.devices.map((d) => d.expiresAt)) + 1);
    assert.equal((await owner.session.acceptResultVault(owner.vault)).canWriteState, false);
  }
  const component = require("./resource-library-helpers.cjs").compile;
  const { createVaultKernel } = component("../lib/encrypted-vault-engine.ts", {
    "./encrypted-core": runtime.core,
    "./encrypted-types": runtime.types,
  });
  const waiters = new Map(),
    methods = [],
    accepted = [];
  let id = 0;
  const kernel = createVaultKernel(
    (reply) => {
      waiters.get(reply.id)?.(reply);
      waiters.delete(reply.id);
    },
    () => owner.session,
  );
  const call = (method, args = {}) =>
    new Promise((resolve, reject) => {
      const n = ++id;
      methods.push(method);
      waiters.set(n, (r) => (r.ok ? resolve(r.result) : reject({ code: r.error })));
      kernel.postMessage(structuredClone({ id: n, method, args }));
    });
  await call("init", { uid: owner.uid });
  methods.length = 0;
  const h = harness({
    hasSource: false,
    sharedUnlock: shared,
    sharedResume: shared,
    resultCanWrite: !readonly,
    displayModule,
    metadataIdentity: true,
    passkeyMaterial: owner.material,
    sessionOverrides: () => ({
      acceptVault: async (vault) => {
        accepted.push(vault);
        return call("acceptVault", { vault });
      },
      acceptResultVault: async (vault) => {
        accepted.push(vault);
        return call("acceptResultVault", { vault });
      },
      unlockForResults: async (vault, material) =>
        call("unlockForResults", { vault, material, local: owner.local }),
      resumeUnlock: async (vault) => {
        accepted.push(vault);
        return call("acceptResultVault", { vault });
      },
      deviceManagement: async (vault) => (await call("deviceManagement", { vault })).summary,
    }),
  });
  h.setRemoteVault(owner.vault);
  return {
    fixture,
    h,
    methods,
    accepted,
    close: async () => {
      h.unmount();
      kernel.terminate();
      await fixture.close();
    },
  };
}
for (const [shared, readonly] of [
  [false, false],
  [false, true],
  [true, false],
  [true, true],
])
  test(`actual original Worker acceptance publishes atomic compound context (${shared ? "shared resume" : "normal unlock"}, ${readonly ? "read only" : "writer"})`, async () => {
    const x = await displayControllerFixture({ shared, readonly });
    try {
      const { h, methods } = x;
      if (shared) {
        await ready(h);
        for (let i = 0; i < 100 && h.render().phase !== "unlocked"; i++)
          await new Promise((r) => setTimeout(r, 1));
      } else {
        await ready(h);
        const unlocking = h.render().unlock({ forResults: true });
        h.resolvePasskey();
        await unlocking;
      }
      const model = h.render();
      assert.equal(model.phase, "unlocked", model.error);
      assert.equal(model.canWriteState, !readonly);
      assert.ok(
        model.resourceDisplay?.readKey,
        "Unlocked publication must include its verified display context",
      );
      const body = x.fixture.body();
      body.displayNames.items = [];
      body.catalogue.groups[0].items = [];
      body.catalogue.groups[0].status = "uninitialized";
      assert.equal(
        model.resourceDisplay.prepare().read(body).scope.checkpointDigest,
        x.fixture.scope.checkpointDigest,
      );
      assert.equal(Object.hasOwn(model, "verifiedDisplay"), false);
      assert.equal(h.counts().passkeyCalls, shared ? 0 : 1);
      assert.deepEqual(
        methods,
        shared
          ? ["acceptResultVault", "deviceManagement"]
          : ["unlockForResults", "acceptResultVault", "deviceManagement"],
      );
      assert.notEqual(
        x.accepted.at(-1),
        x.fixture.owner.vault,
        "Original RPC received its private snapshot",
      );
      const previous = model.resourceDisplay.prepare(),
        before = methods.length;
      await model.refreshVault(new AbortController().signal);
      assert.doesNotThrow(() => previous.assertCurrent());
      assert.equal(methods.length, before + 1, "Optimization adds no verification RPC");
      assert.equal(methods.at(-1), "acceptResultVault");
    } finally {
      await x.close();
    }
  });
test("deferred optional SHA never publishes unlocked without its initial association, and Owner cancellation fences late completion", async () => {
  for (const changeOwner of [false, true]) {
    const gate = deferred(),
      started = deferred();
    const module = require("./resource-library-helpers.cjs").compile(
      "../lib/resource-display.ts",
      {},
      {
        crypto: {
          subtle: {
            digest: async (...args) => {
              started.resolve();
              await gate.promise;
              return webcrypto.subtle.digest(...args);
            },
          },
        },
      },
    );
    const x = await displayControllerFixture({ displayModule: module });
    try {
      await ready(x.h);
      const action = x.h.render().unlock({ forResults: true });
      x.h.resolvePasskey();
      await started.promise;
      assert.notEqual(x.h.render().phase, "unlocked");
      assert.equal(x.h.render().resourceDisplay.readKey, null);
      if (changeOwner) {
        x.h.auth({ status: "authenticated", sessionKey: "owner_b:2", profile: { uid: "owner_b" } });
        x.h.render();
      }
      gate.resolve();
      await action;
      const model = x.h.render();
      if (changeOwner) {
        assert.equal(model.owner, "owner_b:2");
        assert.equal(model.resourceDisplay.readKey, null);
        assert.notEqual(model.phase, "unlocked");
      } else {
        assert.equal(model.phase, "unlocked");
        assert.ok(
          model.resourceDisplay?.readKey,
          "Unlocked publication must include its verified display context",
        );
      }
    } finally {
      gate.resolve();
      await x.close();
    }
  }
});
test("optional association failure or after-RPC nested mutation keeps original successful unlock through safe legacy reads", async () => {
  for (const mutate of [false, true]) {
    const gate = deferred(),
      started = deferred();
    const module = require("./resource-library-helpers.cjs").compile(
      "../lib/resource-display.ts",
      {},
      {
        crypto: {
          subtle: {
            digest: async (...args) => {
              started.resolve();
              await gate.promise;
              if (!mutate) throw Error("unsupported");
              return webcrypto.subtle.digest(...args);
            },
          },
        },
      },
    );
    const x = await displayControllerFixture({ displayModule: module });
    try {
      await ready(x.h);
      const action = x.h.render().unlock({ forResults: true });
      x.h.resolvePasskey();
      await started.promise;
      if (mutate) x.accepted.at(-1).registryHistory[0].checkpoint.payload = "e30";
      gate.resolve();
      await action;
      const model = x.h.render();
      assert.equal(model.phase, "unlocked", model.error);
      assert.equal(model.error, "");
      assert.equal(model.resourceDisplay.readKey, null);
      assert.equal(model.resourceDisplay.prepare(), null);
    } finally {
      gate.resolve();
      await x.close();
    }
  }
});
test("revoking freshSource publishes no optimization proof for its unaccepted current Vault and performs no hidden acceptance", async () => {
  const x = await displayControllerFixture();
  try {
    await ready(x.h);
    const action = x.h.render().unlock({ forResults: true });
    x.h.resolvePasskey();
    await action;
    assert.ok(x.h.render().resourceDisplay.readKey);
    x.h.sources().push(...structuredClone(x.fixture.state.sources));
    const selected = x.h.sources()[0];
    const state = x.h.sourceState(selected.resourceRef.resourceId);
    state.state = "revoking";
    state.epoch = selected.sourceEpoch + 1;
    state.pendingMutationId = "source_mutation_012345678901234567890";
    x.h.setRemoteVault({ ...x.fixture.owner.vault, version: 2 });
    const before = x.methods.length;
    await x.h.render().reviewSourceChange("disconnect");
    const model = x.h.render();
    assert.equal(model.vault.version, 2);
    assert.equal(model.resourceDisplay.prepare(), null);
    assert.equal(x.methods.length, before);
  } finally {
    await x.close();
  }
});

test("source creation journal recovery keeps an unaccepted current Vault in legacy mode without another acceptance", async () => {
  const x = await displayControllerFixture();
  try {
    await ready(x.h);
    const action = x.h.render().unlock({ forResults: true });
    x.h.resolvePasskey();
    await action;
    assert.ok(x.h.render().resourceDisplay.readKey);
    await x.h.render().importFile(file);
    x.h.failSourceCreate("after");
    await x.h.render().save();
    const original = x.h.creation();
    assert.ok(original);
    assert.equal(x.h.sources().length, 1);
    x.h.failSourceCreate(null);
    const before = x.methods.length;
    await x.h.render().resumeSourceCreation();
    const model = x.h.render();
    assert.equal(x.h.creation(), null);
    assert.equal(model.selectedSourceId, original.sourceId);
    assert.equal(model.resourceDisplay.prepare(), null);
    assert.equal(x.methods.length, before);
    assert.equal(x.h.requests.filter((r) => r.route.includes("/holdings-sources/")).length, 1);
  } finally {
    await x.close();
  }
});

test("unlock overlaps synchronous Passkey prompt with readCurrent and completes with one prompt when archive matches", async () => {
  const h = harness();
  const model = await ready(h);
  const gate = deferred();
  h.holdCurrent(gate);
  const job = model.unlock();
  assert.equal(h.counts().passkeyCalls, 1);
  h.holdCurrent(null);
  gate.resolve(
    new Response(
      JSON.stringify({ contractVersion: CONTRACT, vault: model.vault, sources: [source] }),
    ),
  );
  h.resolvePasskey();
  await job;
  assert.equal(h.render().phase, "unlocked");
  assert.equal(h.counts().passkeyCalls, 1);
  h.unmount();
});

test("unlock invokes Passkey before waiting on readCurrent and aborts/zeros stale secret if archive rotated", async () => {
  const gate = deferred();
  const staleSecret = new Uint8Array(32).fill(42).buffer;
  const freshSecret = new Uint8Array(32).fill(9).buffer;
  let calls = 0;
  const h = harness({
    passkeyMaterial: () => {
      calls += 1;
      return {
        credentialId: calls === 1 ? "credential" : "rotated_credential",
        prfSalt: calls === 1 ? "salt" : "rotated_salt",
        secret: calls === 1 ? staleSecret : freshSecret,
      };
    },
  });
  const model = await ready(h);
  assert.equal(model.phase, "locked");
  const rotatedVault = {
    ...model.vault,
    archive: {
      ...model.vault.archive,
      credentialId: "rotated_credential",
      prfSalt: "rotated_salt",
    },
  };
  h.setRemoteVault(rotatedVault);
  h.holdCurrent(gate);
  const job = model.unlock();
  assert.equal(h.counts().passkeyCalls, 1);
  assert.equal(h.passkeyArchives[0].credentialId, model.vault.archive.credentialId);
  const earlySignal = h.passkeyOptions[0].signal;
  assert.equal(earlySignal.aborted, false);
  h.resolvePasskey();
  h.waitForPasskey();
  h.holdCurrent(null);
  gate.resolve(
    new Response(
      JSON.stringify({ contractVersion: CONTRACT, vault: rotatedVault, sources: [source] }),
    ),
  );
  await settle();
  assert.equal(earlySignal.aborted, true);
  assert.ok(new Uint8Array(staleSecret).every((b) => b === 0));
  assert.equal(h.counts().passkeyCalls, 2);
  assert.equal(h.passkeyArchives[1].credentialId, "rotated_credential");
  h.resolvePasskey();
  await job;
  assert.equal(h.render().phase, "unlocked");
  assert.equal(h.counts().passkeyCalls, 2);
  h.unmount();
});

test("save succeeds when its own authority-sync advances authorityVersion, while pre-existing external authority bumps still reject with version_conflict", async () => {
  const h = harness();
  h.useCoherentSnapshot();
  await unlocked(h);
  await h.render().importFile(file);
  await h.render().save();
  const model = h.render();
  const current = model.content;
  assert.ok(current);
  const accountId = current.data.accounts[0].accountId;

  // 1. Own authority-sync advancing authorityVersion from V to V + 1 during save() succeeds.
  assert.equal(
    model.stageCashEdit(
      { accountId, balances: [{ currency: "CAD", cashBalance: "123.45" }] },
      current.data.snapshotId,
      undefined,
      model.editScope,
    ),
    true,
  );
  const commitsBefore = h.commits.length;
  const sealsBefore = h.counts().seals;
  h.advanceAuthorityOnNextSync();
  await h.render().save();
  assert.equal(h.render().error, "");
  assert.equal(h.render().preview, null);
  assert.equal(h.commits.length, commitsBefore + 1);
  assert.equal(h.counts().seals, sealsBefore + 1);

  // 2. External authorityVersion bump before save() still fails closed with version_conflict.
  const latest = h.render();
  assert.ok(latest.content);
  assert.equal(
    latest.stageCashEdit(
      { accountId, balances: [{ currency: "CAD", cashBalance: "456.78" }] },
      latest.content.data.snapshotId,
      undefined,
      latest.editScope,
    ),
    true,
  );
  const commitsBeforeConflict = h.commits.length;
  const sealsBeforeConflict = h.counts().seals;
  h.sourceState(latest.selectedSourceId).authorityVersion++;
  await h.render().save();
  assert.equal(h.render().error, "version_conflict");
  assert.equal(h.commits.length, commitsBeforeConflict);
  assert.equal(h.counts().seals, sealsBeforeConflict);
  assert.ok(h.render().preview);
  h.unmount();
});

test("save uses combined view/query and cached snapshot when complete, enforces fence/conflict, and falls back on sync_required or hidden outbox", async () => {
  const h = harness({ viewMode: "complete" });
  h.useCoherentSnapshot();
  await unlocked(h);
  await h.render().importFile(file);
  await h.render().save();

  // 1. Steady-state cash edit uses 4 serial requests and reuses the cached snapshot pre-write.
  const model = h.render();
  const current = model.content;
  assert.ok(current);
  const accountId = current.data.accounts[0].accountId;
  assert.equal(
    model.stageCashEdit(
      { accountId, balances: [{ currency: "CAD", cashBalance: "321.00" }] },
      current.data.snapshotId,
      undefined,
      model.editScope,
    ),
    true,
  );
  const fastStart = h.requests.length;
  const opensBefore = h.counts().opens;
  const commitsBefore = h.commits.length;
  await h.render().save();
  assert.equal(h.render().error, "");
  assert.equal(h.render().notice, "saved");
  assert.equal(h.commits.length, commitsBefore + 1);
  assert.equal(h.counts().opens, opensBefore + 1);
  const committedSnapshotId = h.render().content.data.snapshotId;
  assert.deepEqual(
    h.requests.slice(fastStart).map((r) => `${r.options.method ?? "GET"} ${r.route}`),
    [
      "GET /api/v2/vaults/current",
      "POST /api/v3/holdings/sources/holdings_a/view/query",
      `PUT /api/v2/holdings/sources/holdings_a/snapshots/${committedSnapshotId}`,
      "POST /api/v3/holdings/sources/holdings_a/view/query",
    ],
  );
  assert.equal(
    h.requests
      .slice(fastStart)
      .filter((r) => r.route.includes("authority-token") || r.route.includes("authority-sync"))
      .length,
    0,
  );

  // 2. Server returning sync_required on view/query falls back cleanly to GET /sources + authority-sync.
  const aligned = h.render();
  assert.ok(aligned.content);
  assert.equal(
    aligned.stageCashEdit(
      { accountId, balances: [{ currency: "CAD", cashBalance: "777.00" }] },
      aligned.content.data.snapshotId,
      undefined,
      aligned.editScope,
    ),
    true,
  );
  h.setViewReply(() =>
    Response.json({
      contractVersion: CONTRACT,
      profile: "folioview.owner-holdings-view.v1",
      vaultId: "vault_a",
      sourceId: "holdings_a",
      mode: "sync_required",
      metadata: null,
      snapshot: null,
    }),
  );
  const fallbackStart = h.requests.length;
  const fallbackCommitsBefore = h.commits.length;
  await h.render().save();
  assert.equal(h.render().error, "");
  assert.equal(h.commits.length, fallbackCommitsBefore + 1);
  assert.ok(h.requests.slice(fallbackStart).some((r) => r.route.endsWith("/authority-sync")));

  // 3. A hidden Worker outbox skips pre-write view/query and completes via authority-sync + upload.
  h.setViewReply(null);
  const beforeOutbox = h.render();
  assert.ok(beforeOutbox.content);
  assert.equal(
    beforeOutbox.stageCashEdit(
      { accountId, balances: [{ currency: "CAD", cashBalance: "888.00" }] },
      beforeOutbox.content.data.snapshotId,
      undefined,
      beforeOutbox.editScope,
    ),
    true,
  );
  h.failCommit(true);
  await h.render().save();
  const savedOutbox = structuredClone(h.outboxes.get("owner_a"));
  assert.ok(savedOutbox);
  h.outboxes.delete("owner_a");
  h.failCommit(false);
  await h.render().lock();
  await unlocked(h);
  assert.equal(h.render().hasPending, false);
  h.outboxes.set("owner_a", savedOutbox);
  const outboxStart = h.requests.length;
  const outboxCommitsBefore = h.commits.length;
  await h.render().save();
  assert.equal(h.render().error, "");
  assert.equal(h.commits.length, outboxCommitsBefore + 1);
  assert.equal(h.outboxes.size, 0);
  const outboxRequests = h.requests.slice(outboxStart);
  const putIndex = outboxRequests.findIndex((r) => r.options.method === "PUT");
  assert.ok(putIndex > 0);
  assert.equal(
    outboxRequests.slice(0, putIndex).some((r) => r.route.endsWith("/view/query")),
    false,
  );
  assert.ok(outboxRequests.slice(0, putIndex).some((r) => r.route.endsWith("/authority-sync")));

  // 4. Scope changes still fail closed with scope_change_requires_fence on the fast path.
  h.previewAccounts(["masked_b"]);
  await h.render().importFile(file);
  const fenceCommitsBefore = h.commits.length;
  await h.render().save();
  assert.equal(h.render().error, "scope_change_requires_fence");
  assert.equal(h.commits.length, fenceCommitsBefore);

  // 5. Stale authorityVersion on the server still fails closed with version_conflict.
  await h.render().lock();
  await unlocked(h);
  const refreshedModel = h.render();
  const refreshedContent = refreshedModel.content;
  assert.ok(refreshedContent);
  assert.equal(
    refreshedModel.stageCashEdit(
      { accountId, balances: [{ currency: "CAD", cashBalance: "654.00" }] },
      refreshedContent.data.snapshotId,
      undefined,
      refreshedModel.editScope,
    ),
    true,
  );
  h.sourceState(refreshedModel.selectedSourceId).authorityVersion++;
  await h.render().save();
  assert.equal(h.render().error, "version_conflict");
  h.unmount();
});
