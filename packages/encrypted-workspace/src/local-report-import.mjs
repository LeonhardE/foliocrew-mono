/** Owner-encrypted manual local report import contract (ChatGPT Free fallback). */
import {
  CONTRACT,
  bytes,
  canonical,
  deny,
  digest,
  exact,
  fingerprint,
  identifier,
  integer,
  jose,
  keyId,
  parsed,
  resultContent,
  same,
  sign,
  unique,
  validate,
  verify,
} from "./crypto.mjs";

export const LOCAL_REPORT_IMPORT_PROFILE = "folioview.local-report-import.v1";
export const LOCAL_REPORT_IMPORT_PROVIDER = "chatgpt";
export const LOCAL_REPORT_IMPORT_TRIGGER_KIND = "manual_local_import";
export const LOCAL_IMPORT_JWE_HEADER = Object.freeze({
  alg: "ECDH-ES+A256KW",
  enc: "A256GCM",
  typ: "fv-local-import+jwe",
  cty: "application/json",
});

const MAX_CARRIER = 524288;
const MAX_CONTEXT = 16384;
const MAX_RESULT_BYTES = 65536;

function equalBytes(a, b) {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

export async function localImportResultId(ownerSubject, vaultId, taskId, stableOperationId) {
  identifier(ownerSubject);
  identifier(vaultId);
  identifier(taskId);
  validate("OperationIdentifier", stableOperationId);
  return "lresult_" + (await digest([ownerSubject, vaultId, taskId, stableOperationId]));
}

export async function validateLocalReportImportContext(value) {
  if (canonical(value).length > MAX_CONTEXT) deny("payload_too_large");
  validate("LocalReportImportContext", value);
  const expectedId = await localImportResultId(
    value.ownerSubject,
    value.vaultId,
    value.taskId,
    value.stableOperationId,
  );
  if (value.objectId !== expectedId) deny("recipient_binding_mismatch");
  const ids = value.recipients.map((r) => r.keyId);
  unique(ids);
  if (!same(ids, [...ids].sort())) deny("recipient_binding_mismatch");
  const roles = new Set(value.recipients.map((r) => r.role));
  if (roles.size !== 2 || !roles.has("device_enc") || !roles.has("recovery_enc"))
    deny("recipient_binding_mismatch");
  return structuredClone(value);
}

function validateLocalImportJwe(encrypted, c) {
  exact(encrypted, ["protected", "aad", "iv", "ciphertext", "tag", "recipients"]);
  if (
    !same(parsed(bytes(encrypted.protected)), LOCAL_IMPORT_JWE_HEADER) ||
    !equalBytes(bytes(encrypted.aad), canonical(c)) ||
    bytes(encrypted.iv).length !== 12 ||
    bytes(encrypted.tag).length !== 16 ||
    bytes(encrypted.ciphertext).length > MAX_RESULT_BYTES
  )
    deny("recipient_binding_mismatch");
  if (
    !same(
      encrypted.recipients.map((r) => r.header.kid),
      c.recipients.map((r) => r.keyId),
    )
  )
    deny("recipient_binding_mismatch");
  for (const r of encrypted.recipients) {
    exact(r, ["header", "encrypted_key"]);
    exact(r.header, ["kid", "epk"]);
    validate("PublicJWK", r.header.epk);
    if (bytes(r.encrypted_key).length !== 40) deny("invalid_envelope");
  }
}

export async function inspectLocalReportImportCarrier(carrier) {
  if (canonical(carrier).length > MAX_CARRIER) deny("payload_too_large");
  validate("LocalReportImportCarrier", carrier);
  const payload = parsed(bytes(carrier.proof.payload), true);
  validate("LocalReportImportProofPayload", payload);
  const c = await validateLocalReportImportContext(payload.context);
  if (payload.ciphertextDigest !== (await digest(carrier.jwe))) deny("recipient_binding_mismatch");
  validateLocalImportJwe(carrier.jwe, c);
  return {
    carrier: structuredClone(carrier),
    context: c,
    payload: structuredClone(payload),
  };
}

export async function sealLocalReportImport(
  payload,
  ctx,
  recipientPublicKeys,
  deviceSigningPrivateKey,
) {
  const c = await validateLocalReportImportContext(ctx);
  const wrapper = {
    privateSchemaVersion: 1,
    profile: LOCAL_REPORT_IMPORT_PROFILE,
    objectId: c.objectId,
    objectType: "result_revision",
    revision: 1,
    payload,
  };
  validate("LocalReportImportPrivatePayload", wrapper);
  if (canonical(wrapper).length > MAX_RESULT_BYTES) deny("payload_too_large");
  resultContent(payload, { sections: payload.sections });
  const expectedIds = c.recipients.map((r) => r.keyId);
  if (!same(Object.keys(recipientPublicKeys).sort(), expectedIds))
    deny("recipient_binding_mismatch");
  const encrypt = new jose.GeneralEncrypt(canonical(wrapper))
    .setProtectedHeader(LOCAL_IMPORT_JWE_HEADER)
    .setAdditionalAuthenticatedData(canonical(c));
  for (const r of c.recipients) {
    const pub = recipientPublicKeys[r.keyId];
    if ((await keyId(pub)) !== r.keyId) deny("recipient_binding_mismatch");
    encrypt.addRecipient(await jose.importJWK(pub, "ECDH-ES+A256KW")).setUnprotectedHeader({
      kid: r.keyId,
    });
  }
  const encrypted = await encrypt.encrypt();
  const proof = await sign(
    {
      contractVersion: CONTRACT,
      profile: LOCAL_REPORT_IMPORT_PROFILE,
      artifactType: "local_report_import",
      context: c,
      ciphertextDigest: await digest(encrypted),
    },
    deviceSigningPrivateKey,
    c.deviceSigningKeyId,
    "fv-control+jws",
  );
  const carrier = {
    contractVersion: CONTRACT,
    profile: LOCAL_REPORT_IMPORT_PROFILE,
    proof,
    jwe: encrypted,
  };
  await inspectLocalReportImportCarrier(carrier);
  return carrier;
}

export async function verifyLocalReportImportCarrier(
  carrier,
  { registry, expected, now, purpose = "new_import" },
) {
  if (!["new_import", "owner_history"].includes(purpose)) deny("key_authorization_required");
  integer(now);
  const { context: c } = await inspectLocalReportImportCarrier(carrier);
  if (
    c.ownerSubject !== registry.anchor.ownerSubject ||
    c.vaultId !== registry.anchor.vaultId ||
    c.rootKeyId !== registry.anchor.rootKeyId ||
    c.ownerSubject !== expected.ownerSubject ||
    c.vaultId !== expected.vaultId ||
    c.taskId !== expected.taskId ||
    c.taskVersion !== expected.taskVersion ||
    c.executionEpoch !== expected.executionEpoch ||
    !same(
      c.recipients.map((r) => r.keyId),
      expected.recipientKeyIds,
    )
  )
    deny("recipient_binding_mismatch");
  const cp = registry.snapshots.get(c.registrySequence);
  if (!cp || cp.digest !== c.checkpointDigest || c.keyEpoch > registry.current.keyEpoch)
    deny("registry_conflict");
  if (c.issuedAt > now) deny("key_authorization_required");
  if (
    purpose === "new_import" &&
    (c.registrySequence !== registry.sequence ||
      c.checkpointDigest !== registry.current.digest ||
      c.keyEpoch !== registry.current.keyEpoch ||
      c.issuedAt < Math.max(registry.current.issuedAt, now - 300))
  )
    deny("registry_conflict");
  const when = purpose === "owner_history" ? c.issuedAt : now;
  const device = registry.cert(c.deviceSigningKeyId, "device_sig", null, when);
  if (!device.capabilities.includes("object_write") || c.issuedAt < device.notBefore)
    deny("key_authorization_required");
  for (const r of c.recipients) registry.cert(r.keyId, r.role, null, when);
  await verify(carrier.proof, device.publicJwk, "fv-control+jws");
  const fp = await fingerprint(carrier.proof);
  const attribution = {
    contractVersion: CONTRACT,
    profile: LOCAL_REPORT_IMPORT_PROFILE,
    ownerSubject: c.ownerSubject,
    vaultId: c.vaultId,
    taskId: c.taskId,
    taskVersion: c.taskVersion,
    executionEpoch: c.executionEpoch,
    resultId: c.objectId,
    provider: LOCAL_REPORT_IMPORT_PROVIDER,
    triggerKind: LOCAL_REPORT_IMPORT_TRIGGER_KIND,
    stableOperationId: c.stableOperationId,
    deviceSigningKeyId: c.deviceSigningKeyId,
    envelopeFingerprint: fp,
    importedAt: c.issuedAt,
  };
  validate("LocalReportImportAttribution", attribution);
  return { context: c, fingerprint: fp, attribution };
}

export async function openLocalReportImport(carrierOrJwe, recipientPrivateKey, expectedContext) {
  const c = await validateLocalReportImportContext(expectedContext);
  const encrypted = carrierOrJwe?.jwe ?? carrierOrJwe;
  validateLocalImportJwe(encrypted, c);
  const out = await jose.generalDecrypt(encrypted, recipientPrivateKey, {
    keyManagementAlgorithms: ["ECDH-ES+A256KW"],
    contentEncryptionAlgorithms: ["A256GCM"],
  });
  if (
    !same(out.protectedHeader, LOCAL_IMPORT_JWE_HEADER) ||
    !equalBytes(out.additionalAuthenticatedData, canonical(c))
  )
    deny("recipient_binding_mismatch");
  const wrapped = parsed(out.plaintext, true);
  validate("LocalReportImportPrivatePayload", wrapped);
  if (wrapped.objectId !== c.objectId || canonical(wrapped).length > MAX_RESULT_BYTES)
    deny("private_binding_mismatch");
  resultContent(wrapped.payload, { sections: wrapped.payload.sections });
  return wrapped.payload;
}
