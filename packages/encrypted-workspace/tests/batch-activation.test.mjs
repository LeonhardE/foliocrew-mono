import assert from "node:assert/strict";
import test from "node:test";
import {
  CONTRACT,
  EXECUTOR_READINESS_PROFILE,
  PERSISTENT_ACTIVATION_CONTEXT_BATCH_PROFILE,
  READINESS_AUTHORITY,
  TASK_CENTER_BATCH_ACTIVATION_PROFILE,
  digest,
  evaluateExecutorReadinessAck,
  providerSlotId,
  sealServerAgentKeys,
  sign,
  keyId,
  validateActivationContextBatchRequest,
  validateActivationContextBatchResponse,
  validateBatchActivationRequest,
  validateBatchActivationResponse,
  validateExecutorReadinessAck,
  validateExecutorReadinessAckRequest,
  validateExecutorReadinessState,
} from "../dist/core.mjs";

async function sampleCarrier(ownerSubject, vaultId, connectionId, operationId) {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ]);
  const full = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const pub = { kty: full.kty, crv: full.crv, x: full.x, y: full.y };
  const kid = await keyId(pub);
  const resourceRef = {
    kind: "watchlist",
    sourceService: "user",
    resourceId: "res_watchlist_01",
    incarnation: "inc_01",
  };
  const context = {
    contractVersion: CONTRACT,
    profile: "folioview.persistent-content.v1",
    ownerSubject,
    vaultId,
    connectionId,
    agentId: "agent_A",
    clientId: "client_A",
    rootKeyId: kid,
    agentSigningKeyId: kid,
    agentEncryptionKeyId: kid,
    identityEpoch: 1,
    bindingFingerprint: "a".repeat(64),
    registrySequence: 1,
    checkpointDigest: "b".repeat(64),
    keyEpoch: 1,
    stableOperationId: operationId,
    issuedAt: 1000,
    objectId: "obj_watchlist_01",
    revision: 1,
    expectedRevision: 0,
    recipients: [{ keyId: kid, role: "device_enc" }],
    objectType: "watchlist_evidence",
    purpose: "analysis",
    ref: resourceRef,
    sourceEpoch: 1,
    sourceRevision: 1,
    permissionId: "perm_01",
    permissionEpoch: 1,
    ownerEnvelopeFingerprint: "c".repeat(64),
  };
  const jwe = {
    protected: "eyJhbGciOiJFQ0RILUVTK0EyNTZLVyIsImVuYyI6IkEyNTZHQ00ifQ",
    aad: "e30",
    iv: "AAAAAAAAAAAAAAAA",
    ciphertext: "Zm9v",
    tag: "AAAAAAAAAAAAAAAAAAAAAA",
    recipients: [
      {
        header: { kid, epk: pub },
        encrypted_key: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      },
    ],
  };
  const payload = { contextDigest: await digest(context), ciphertextDigest: await digest(jwe) };
  const proof = await sign(payload, pair.privateKey, kid, "fv-control+jws");
  return { contractVersion: CONTRACT, profile: "folioview.persistent-content.v1", proof, jwe };
}

test("activation-context batch request and response enforce closed four-provider contracts", async () => {
  const req = {
    contractVersion: CONTRACT,
    profile: PERSISTENT_ACTIVATION_CONTEXT_BATCH_PROFILE,
    providers: ["muse", "chatgpt", "claude", "gemini"],
  };
  assert.deepEqual(validateActivationContextBatchRequest(req), req);
  assert.throws(() =>
    validateActivationContextBatchRequest({ ...req, providers: ["muse", "muse"] }),
  );
  assert.throws(() => validateActivationContextBatchRequest({ ...req, extra: true }));

  const slotId = await providerSlotId("owner_A", "muse");
  const resp = {
    contractVersion: CONTRACT,
    profile: PERSISTENT_ACTIVATION_CONTEXT_BATCH_PROFILE,
    items: [
      {
        provider: "muse",
        connectionId: "conn_muse_1",
        slot: {
          contractVersion: CONTRACT,
          profile: "folioview.provider-connection-slot.v1",
          ownerSubject: "owner_A",
          vaultId: "vault_A",
          provider: "muse",
          slotId,
          slotVersion: 1,
          slotGeneration: 1,
          currentCredential: {
            connectionId: "conn_muse_1",
            clientId: "muse_web",
            credentialGeneration: 1,
            credentialFingerprint: "a".repeat(64),
          },
          lastCredential: {
            connectionId: "conn_muse_1",
            clientId: "muse_web",
            credentialGeneration: 1,
            credentialFingerprint: "a".repeat(64),
          },
        },
        identityState: { ok: true },
        resourceState: { consent: null, operations: [] },
        receipts: [],
        publishedResources: [],
      },
    ],
  };
  assert.deepEqual(validateActivationContextBatchResponse(resp), resp);
  assert.throws(() =>
    validateActivationContextBatchResponse({
      ...resp,
      items: [resp.items[0], resp.items[0]],
    }),
  );
});

test("batch activation request and response enforce closed schemas and unique operationIds", async () => {
  const signedPair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ]);
  const full = await crypto.subtle.exportKey("jwk", signedPair.privateKey);
  const kid = await keyId({ kty: full.kty, crv: full.crv, x: full.x, y: full.y });
  const encPair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ]);
  const encFull = await crypto.subtle.exportKey("jwk", encPair.privateKey);
  const encPub = { kty: encFull.kty, crv: encFull.crv, x: encFull.x, y: encFull.y };
  const encKid = await keyId(encPub);
  const envelope = await sealServerAgentKeys(
    {
      privateSchemaVersion: 1,
      agentSigningKeyId: kid,
      agentEncryptionKeyId: encKid,
      agentSigningPrivateJwk: {
        kty: full.kty,
        crv: full.crv,
        x: full.x,
        y: full.y,
        d: full.d,
      },
      agentEncryptionPrivateJwk: { ...encPub, d: encFull.d },
    },
    {
      wrappingKey: crypto.getRandomValues(new Uint8Array(32)),
      ownerSubject: "owner_A",
      vaultId: "vault_A",
      provider: "gemini",
      slotId: await providerSlotId("owner_A", "gemini"),
      credentialFingerprint: "d".repeat(64),
    },
  );
  const cmd = await sign({ action: "set_rules" }, signedPair.privateKey, kid, "fv-control+jws");
  const carrier = await sampleCarrier("owner_A", "vault_A", "conn_gem_1", "batch_pub_op_00000001");
  const req = {
    contractVersion: CONTRACT,
    profile: TASK_CENTER_BATCH_ACTIVATION_PROFILE,
    setRules: { operationId: "batch_rules_op_0000000001", command: cmd },
    removeAssignments: [
      {
        operationId: "batch_rem_op_00000000001",
        command: cmd,
        deleteServerSealedKeys: false,
      },
    ],
    providers: [
      {
        provider: "gemini",
        connectionId: "conn_gem_1",
        resourceConsent: { operationId: "batch_consent_op_0000001", command: cmd },
        publications: [
          {
            kind: "resource",
            operationId: "batch_pub_op_00000000001",
            carrier,
            resolveResource: true,
          },
        ],
        setAssignment: { operationId: "batch_assign_op_00000001", command: cmd },
        serverSealedAgentKeys: { action: "upsert", envelope },
      },
    ],
  };
  assert.deepEqual(validateBatchActivationRequest(req), req);
  assert.throws(() =>
    validateBatchActivationRequest({
      contractVersion: CONTRACT,
      profile: TASK_CENTER_BATCH_ACTIVATION_PROFILE,
      setRules: null,
      removeAssignments: [],
      providers: [],
    }),
  );
  assert.throws(() =>
    validateBatchActivationRequest({
      ...req,
      removeAssignments: [
        {
          operationId: "batch_rules_op_0000000001",
          command: cmd,
          deleteServerSealedKeys: true,
        },
      ],
    }),
  );

  const resp = {
    contractVersion: CONTRACT,
    profile: TASK_CENTER_BATCH_ACTIVATION_PROFILE,
    rulesReceipt: { operationId: "batch_rules_op_0000000001" },
    removedAssignmentReceipts: [
      { operationId: "batch_rem_op_00000000001", assignmentId: "assign_1", receipt: {} },
    ],
    providerReceipts: [
      {
        provider: "gemini",
        connectionId: "conn_gem_1",
        consentReceipt: null,
        publicationReceipts: [
          { operationId: "batch_pub_op_00000000001", kind: "resource", receipt: {} },
        ],
        assignmentReceipt: { assignment: { assignmentId: "assign_2" } },
        serverSealedKeysStatus: "upserted",
      },
    ],
    detail: { state: { taskId: "task_A" } },
  };
  assert.deepEqual(validateBatchActivationResponse(resp), resp);
});

test("executor readiness contracts enforce isolation, route rules, and exact staleness checks", () => {
  const ackReq = {
    contractVersion: CONTRACT,
    profile: EXECUTOR_READINESS_PROFILE,
    assignmentId: "assignment_claude_1",
    provider: "claude",
    confirmedTaskVersion: 2,
    confirmedExecutionEpoch: 1,
    confirmedRuleVersion: 3,
    confirmedAssignmentVersion: 4,
    confirmedRoute: "mcp",
    confirmedConnectionId: "conn_claude_1",
    confirmationKind: "external_schedule",
  };
  assert.deepEqual(validateExecutorReadinessAckRequest(ackReq), ackReq);
  assert.throws(() =>
    validateExecutorReadinessAckRequest({ ...ackReq, confirmedRoute: "platform_trial" }),
  );
  assert.throws(() => validateExecutorReadinessAckRequest({ ...ackReq, authority: "task_grant" }));

  const ack = {
    ...ackReq,
    vaultId: "vault_A",
    taskId: "task_A",
    confirmedAt: 1700000000,
    authority: READINESS_AUTHORITY,
  };
  assert.deepEqual(validateExecutorReadinessAck(ack), ack);
  assert.throws(() => validateExecutorReadinessAck({ ...ack, authority: "task_authority" }));

  const assignment = {
    assignmentId: "assignment_claude_1",
    provider: "claude",
    status: "active",
    taskVersion: 2,
    executionEpoch: 1,
    ruleVersion: 3,
    assignmentVersion: 4,
    executionRoute: "mcp",
    credential: { connectionId: "conn_claude_1" },
  };
  assert.deepEqual(evaluateExecutorReadinessAck(ack, assignment), {
    stale: false,
    staleReasons: [],
  });
  assert.deepEqual(evaluateExecutorReadinessAck(ack, { ...assignment, ruleVersion: 4 }), {
    stale: true,
    staleReasons: ["rule_version"],
  });
  assert.deepEqual(
    evaluateExecutorReadinessAck(ack, {
      ...assignment,
      executionRoute: "api_key",
      credential: { connectionId: "conn_claude_2" },
    }),
    { stale: true, staleReasons: ["route", "connection"] },
  );
  assert.deepEqual(evaluateExecutorReadinessAck(ack, { ...assignment, status: "removed" }), {
    stale: true,
    staleReasons: ["assignment_inactive"],
  });

  const state = {
    contractVersion: CONTRACT,
    profile: EXECUTOR_READINESS_PROFILE,
    taskId: "task_A",
    items: [{ ack, stale: false, staleReasons: [] }],
  };
  assert.deepEqual(validateExecutorReadinessState(state), state);
  assert.throws(() =>
    validateExecutorReadinessState({
      ...state,
      items: [{ ack: { ...ack, taskId: "task_other" }, stale: false, staleReasons: [] }],
    }),
  );
});
