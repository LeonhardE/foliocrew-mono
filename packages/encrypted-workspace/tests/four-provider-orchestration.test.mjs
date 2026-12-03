import assert from "node:assert/strict";
import test from "node:test";
import {
  PROVIDERS,
  Registry,
  digest,
  keyId,
  localImportResultId,
  openLocalReportImport,
  providerSlotId,
  sealLocalReportImport,
  sealServerAgentKeys,
  sealTokenAgentKeys,
  sign,
  unsealServerAgentKeys,
  unsealTokenAgentKeys,
  validate,
  validateServerSealedAgentKeys,
  validateTokenSealedAgentKeys,
  verifyLocalReportImportCarrier,
} from "../dist/core.mjs";

async function ecPair(name = "ECDSA") {
  const pair = await crypto.subtle.generateKey(
    { name, namedCurve: "P-256" },
    true,
    name === "ECDSA" ? ["sign", "verify"] : ["deriveBits"],
  );
  const full = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const pub = { kty: full.kty, crv: full.crv, x: full.x, y: full.y };
  const priv = { kty: full.kty, crv: full.crv, x: full.x, y: full.y, d: full.d };
  return {
    privateKey: pair.privateKey,
    publicJwk: pub,
    privateJwk: priv,
    kid: await keyId(pub),
  };
}

async function buildRegistryFixture({
  agentSigCaps = ["run_request", "result_write", "task_orchestrate"],
} = {}) {
  const ownerSubject = "owner_A";
  const vaultId = "vault_A";
  const root = await ecPair("ECDSA");
  const deviceSig = await ecPair("ECDSA");
  const deviceEnc = await ecPair("ECDH");
  const recoveryEnc = await ecPair("ECDH");
  const agentSig = await ecPair("ECDSA");
  const agentEnc = await ecPair("ECDH");

  const specs = [
    [
      "cert_dev_sig",
      "device_sig",
      "device_A",
      null,
      ["object_write", "task_grant", "control_write"],
      deviceSig,
    ],
    ["cert_dev_enc", "device_enc", "device_A", null, [], deviceEnc],
    ["cert_rec_enc", "recovery_enc", "recovery_A", null, [], recoveryEnc],
    ["cert_agt_sig", "agent_sig", "agent_A", "connection_A1", agentSigCaps, agentSig],
    ["cert_agt_enc", "agent_enc", "agent_A", "connection_A1", [], agentEnc],
  ];

  const entries = [];
  const descriptions = [];
  for (const [certId, role, principal, connectionId, capabilities, kp] of specs) {
    const payload = {
      artifactType: "key_certificate",
      contractVersion: "folioview.agent-workspace.v2.0",
      vaultId,
      ownerSubject,
      certificateId: certId,
      keyId: kp.kid,
      role,
      publicJwk: kp.publicJwk,
      principalId: principal,
      connectionId,
      keyEpoch: 1,
      issuerKeyId: root.kid,
      notBefore: 100,
      expiresAt: 5000,
      capabilities,
    };
    entries.push({
      certificate: await sign(payload, root.privateKey, root.kid, "fv-control+jws"),
      active: true,
    });
    descriptions.push({
      certificateId: certId,
      payloadDigest: await digest(payload),
      active: true,
    });
  }
  descriptions.sort((a, b) => (a.certificateId < b.certificateId ? -1 : 1));
  const checkpoint = {
    artifactType: "registry_checkpoint",
    contractVersion: "folioview.agent-workspace.v2.0",
    vaultId,
    ownerSubject,
    rootKeyId: root.kid,
    rootEpoch: 1,
    registrySequence: 1,
    previousDigest: null,
    entriesDigest: await digest(descriptions),
    keyEpoch: 1,
    revokedKeyIds: [],
    issuedAt: 500,
  };
  const checkpointDigest = await digest(checkpoint);
  const bundle = {
    contractVersion: "folioview.agent-workspace.v2.0",
    checkpoint: await sign(checkpoint, root.privateKey, root.kid, "fv-control+jws"),
    entries,
  };
  const registry = await new Registry({
    rootJwk: root.publicJwk,
    rootKeyId: root.kid,
    ownerSubject,
    vaultId,
    rootEpoch: 1,
    registrySequence: 1,
    checkpointDigest,
  }).load([bundle], 1000);
  return {
    ownerSubject,
    vaultId,
    root,
    deviceSig,
    deviceEnc,
    recoveryEnc,
    agentSig,
    agentEnc,
    checkpointDigest,
    bundle,
    registry,
  };
}

test("providerSlotId supports all four providers, preserves legacy digests, and rejects unknown", async () => {
  assert.deepEqual(PROVIDERS, ["muse", "chatgpt", "claude", "gemini"]);
  assert.equal(
    await providerSlotId("owner_A", "muse"),
    "provider_139e31ccc49ee153e7d6c79365cd391435775563e5bc8e749eb60cd58729a00f",
  );
  assert.equal(
    await providerSlotId("owner_A", "chatgpt"),
    "provider_ddd9883efd2470a8d42063e8ee7672fec64a8a65b7fdccbc98d3b8fa2107a18f",
  );
  const claude = await providerSlotId("owner_A", "claude");
  const gemini = await providerSlotId("owner_A", "gemini");
  assert.notEqual(claude, gemini);
  assert.match(claude, /^provider_[a-f0-9]{64}$/);
  assert.match(gemini, /^provider_[a-f0-9]{64}$/);
  await assert.rejects(() => providerSlotId("owner_A", "other"));
});

test("Registry accepts task_orchestrate on agent_sig and schemas enforce four-provider bounds", async () => {
  const fx = await buildRegistryFixture();
  assert.ok(
    fx.registry
      .cert(fx.agentSig.kid, "agent_sig", "connection_A1", 1000)
      .capabilities.includes("task_orchestrate"),
  );
  await assert.rejects(() =>
    buildRegistryFixture({ agentSigCaps: ["run_request", "control_write"] }),
  );

  const slotId = await providerSlotId(fx.ownerSubject, "gemini");
  const credential = {
    connectionId: "connection_A1",
    clientId: "gemini_synthetic",
    credentialGeneration: 1,
    credentialFingerprint: "a".repeat(64),
  };
  const assignment = {
    contractVersion: "folioview.agent-workspace.v2.0",
    profile: "folioview.task-center.v1",
    ownerSubject: fx.ownerSubject,
    vaultId: fx.vaultId,
    taskId: "task_A",
    taskVersion: 1,
    executionEpoch: 1,
    ruleVersion: 1,
    lifecycleEpoch: 1,
    assignmentId: "assignment_A",
    assignmentVersion: 1,
    slotId,
    provider: "gemini",
    slotGeneration: 1,
    credential,
    agentId: "agent_A",
    authorityFingerprint: "b".repeat(64),
    status: "active",
    executionRoute: "api_key",
    modelId: "gemini-4-carbon",
  };
  validate("CenterAssignment", assignment);
  const { executionRoute: _r, modelId: _m, ...legacyAssignment } = assignment;
  validate("CenterAssignment", legacyAssignment);

  const intent = {
    expiresAt: 1500,
    assignments: [
      {
        assignmentId: "assignment_A",
        assignmentVersion: 1,
        executionRoute: "mcp",
        modelId: "claude-opus-5-5",
      },
    ],
  };
  validate("CenterIntentTarget", intent);

  const orchControl = {
    contractVersion: "folioview.agent-workspace.v2.0",
    profile: "folioview.task-center.v1",
    ownerSubject: fx.ownerSubject,
    vaultId: fx.vaultId,
    taskId: "task_A",
    artifactType: "task_center_agent_orchestration",
    action: "set_assignment",
    rootKeyId: fx.root.kid,
    connectionId: "connection_A1",
    agentId: "agent_A",
    agentSigningKeyId: fx.agentSig.kid,
    registrySequence: 1,
    checkpointDigest: fx.checkpointDigest,
    keyEpoch: 1,
    issuedAt: 1000,
    stableOperationId: "orch_node_operation_0001",
    expectedDefinitionVersion: 1,
    expectedAssignmentVersion: 0,
    assignmentId: "assignment_A",
    schedule: null,
    assignment: {
      slotId,
      provider: "gemini",
      slotGeneration: 1,
      credential,
      agentId: "agent_A",
      authorityFingerprint: "b".repeat(64),
      executionRoute: "api_key",
      modelId: "gemini-4-neon",
    },
    resourceBindings: null,
    intent: null,
    taskVersion: 1,
    executionEpoch: 1,
  };
  validate("CenterAgentOrchestrationControl", orchControl);
  assert.throws(() =>
    validate("CenterAgentOrchestrationControl", { ...orchControl, action: "purge" }),
  );
});

test("dual-envelope sealed agent keys seal, validate, unseal, and reject tampering", async () => {
  const sig = await ecPair("ECDSA");
  const enc = await ecPair("ECDH");
  const wrappingKey = crypto.getRandomValues(new Uint8Array(32));
  const payload = {
    privateSchemaVersion: 1,
    agentSigningKeyId: sig.kid,
    agentEncryptionKeyId: enc.kid,
    agentSigningPrivateJwk: sig.privateJwk,
    agentEncryptionPrivateJwk: enc.privateJwk,
  };
  const fingerprint = "c".repeat(64);
  const tokenEnv = await sealTokenAgentKeys(payload, {
    wrappingKey,
    ownerSubject: "owner_A",
    vaultId: "vault_A",
    connectionId: "connection_A1",
    credentialFingerprint: fingerprint,
  });
  validateTokenSealedAgentKeys(tokenEnv, {
    ownerSubject: "owner_A",
    vaultId: "vault_A",
    connectionId: "connection_A1",
    credentialFingerprint: fingerprint,
  });
  assert.deepEqual(
    await unsealTokenAgentKeys(tokenEnv, {
      wrappingKey,
      ownerSubject: "owner_A",
      vaultId: "vault_A",
      connectionId: "connection_A1",
      credentialFingerprint: fingerprint,
    }),
    payload,
  );
  await assert.rejects(() =>
    unsealTokenAgentKeys(tokenEnv, {
      wrappingKey: crypto.getRandomValues(new Uint8Array(32)),
      ownerSubject: "owner_A",
      vaultId: "vault_A",
      connectionId: "connection_A1",
      credentialFingerprint: fingerprint,
    }),
  );
  await assert.rejects(() =>
    unsealTokenAgentKeys(tokenEnv, {
      wrappingKey,
      ownerSubject: "owner_B",
      vaultId: "vault_A",
      connectionId: "connection_A1",
      credentialFingerprint: fingerprint,
    }),
  );

  const slotId = await providerSlotId("owner_A", "muse");
  const serverEnv = await sealServerAgentKeys(payload, {
    wrappingKey,
    ownerSubject: "owner_A",
    vaultId: "vault_A",
    provider: "muse",
    slotId,
    credentialFingerprint: fingerprint,
  });
  await validateServerSealedAgentKeys(serverEnv, {
    ownerSubject: "owner_A",
    vaultId: "vault_A",
    provider: "muse",
    slotId,
    credentialFingerprint: fingerprint,
  });
  assert.deepEqual(
    await unsealServerAgentKeys(serverEnv, {
      wrappingKey,
      ownerSubject: "owner_A",
      vaultId: "vault_A",
      provider: "muse",
      slotId,
      credentialFingerprint: fingerprint,
    }),
    payload,
  );
  await assert.rejects(() =>
    unsealServerAgentKeys(tokenEnv, {
      wrappingKey,
      ownerSubject: "owner_A",
      vaultId: "vault_A",
      provider: "muse",
      slotId,
      credentialFingerprint: fingerprint,
    }),
  );
});

test("local report import seals, verifies, attributes chatgpt manual_local_import, and enforces safety", async () => {
  const fx = await buildRegistryFixture();
  const op = "local_import_node_op_0001";
  const recipients = [
    { keyId: fx.deviceEnc.kid, role: "device_enc" },
    { keyId: fx.recoveryEnc.kid, role: "recovery_enc" },
  ].sort((a, b) => (a.keyId < b.keyId ? -1 : 1));
  const context = {
    contractVersion: "folioview.agent-workspace.v2.0",
    profile: "folioview.local-report-import.v1",
    objectType: "result_revision",
    purpose: "local_report_import",
    provider: "chatgpt",
    triggerKind: "manual_local_import",
    ownerSubject: fx.ownerSubject,
    vaultId: fx.vaultId,
    taskId: "task_free_chatgpt",
    taskVersion: 1,
    executionEpoch: 1,
    objectId: await localImportResultId(fx.ownerSubject, fx.vaultId, "task_free_chatgpt", op),
    revision: 1,
    expectedRevision: 0,
    rootKeyId: fx.root.kid,
    deviceSigningKeyId: fx.deviceSig.kid,
    registrySequence: 1,
    checkpointDigest: fx.checkpointDigest,
    keyEpoch: 1,
    stableOperationId: op,
    issuedAt: 1000,
    recipients,
  };
  const report = {
    title: "Local ChatGPT Brief",
    summary: "Imported locally.",
    sections: [{ sectionId: "summary", markdown: "## Summary\n\nAll synthetic." }],
    citations: [],
    limitations: [],
  };
  const carrier = await sealLocalReportImport(
    report,
    context,
    {
      [fx.deviceEnc.kid]: fx.deviceEnc.publicJwk,
      [fx.recoveryEnc.kid]: fx.recoveryEnc.publicJwk,
    },
    fx.deviceSig.privateKey,
  );
  const verified = await verifyLocalReportImportCarrier(carrier, {
    registry: fx.registry,
    expected: {
      ownerSubject: fx.ownerSubject,
      vaultId: fx.vaultId,
      taskId: "task_free_chatgpt",
      taskVersion: 1,
      executionEpoch: 1,
      recipientKeyIds: recipients.map((r) => r.keyId),
    },
    now: 1000,
  });
  assert.equal(verified.attribution.provider, "chatgpt");
  assert.equal(verified.attribution.triggerKind, "manual_local_import");
  assert.deepEqual(
    await openLocalReportImport(carrier, fx.recoveryEnc.privateKey, verified.context),
    report,
  );

  // Reject unsafe Markdown HTML
  await assert.rejects(() =>
    sealLocalReportImport(
      {
        ...report,
        sections: [{ sectionId: "summary", markdown: "<div>unsafe</div>" }],
      },
      context,
      {
        [fx.deviceEnc.kid]: fx.deviceEnc.publicJwk,
        [fx.recoveryEnc.kid]: fx.recoveryEnc.publicJwk,
      },
      fx.deviceSig.privateKey,
    ),
  );
});
