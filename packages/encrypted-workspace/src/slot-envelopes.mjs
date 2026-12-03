/** Dual-envelope HKDF-SHA256 + AES-256-GCM slot key sealing helpers. */
import {
  CONTRACT,
  bytes,
  canonical,
  deny,
  digest,
  exact,
  identifier,
  jose,
  keyId,
  parsed,
  validate,
} from "./crypto.mjs";

export const PROVIDERS = Object.freeze(["muse", "chatgpt", "claude", "gemini"]);
export const EXECUTION_ROUTES = Object.freeze(["mcp", "api_key", "platform_trial"]);
export const TOKEN_SEALED_AGENT_KEYS_PROFILE = "folioview.token-sealed-agent-keys.v1";
export const SERVER_SEALED_AGENT_KEYS_PROFILE = "folioview.server-sealed-agent-keys.v1";
export const SEALED_AGENT_KEYS_KDF = "HKDF-SHA256";
export const SEALED_AGENT_KEYS_CIPHER = "AES-256-GCM";

const MAX_SEALED_BYTES = 16384;
const encoder = new TextEncoder();

export async function providerSlotId(ownerSubject, provider) {
  identifier(ownerSubject);
  if (typeof provider !== "string" || !PROVIDERS.includes(provider)) deny("invalid_provider");
  return "provider_" + (await digest([ownerSubject, provider]));
}

function requireWrappingKey(wrappingKey) {
  if (!(wrappingKey instanceof Uint8Array) || wrappingKey.length !== 32) deny("untrusted_key");
  return wrappingKey;
}

async function validatePrivateJwk(jwk, expectedKid) {
  exact(jwk, ["kty", "crv", "x", "y", "d"]);
  if (
    jwk.kty !== "EC" ||
    jwk.crv !== "P-256" ||
    bytes(jwk.x).length !== 32 ||
    bytes(jwk.y).length !== 32 ||
    bytes(jwk.d).length !== 32
  )
    deny("invalid_private_key");
  await jose.importJWK(jwk, "ES256");
  const thumbprint = await keyId({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y });
  if (thumbprint !== expectedKid) deny("recipient_binding_mismatch");
  return structuredClone(jwk);
}

async function validateSealedPayload(payload) {
  validate("SealedAgentKeysPayload", payload);
  if (payload.agentSigningKeyId === payload.agentEncryptionKeyId)
    deny("recipient_binding_mismatch");
  await validatePrivateJwk(payload.agentSigningPrivateJwk, payload.agentSigningKeyId);
  await validatePrivateJwk(payload.agentEncryptionPrivateJwk, payload.agentEncryptionKeyId);
  return structuredClone(payload);
}

function tokenAad({ ownerSubject, vaultId, connectionId, credentialFingerprint }) {
  identifier(ownerSubject);
  identifier(vaultId);
  identifier(connectionId);
  validate("Digest", credentialFingerprint);
  return {
    contractVersion: CONTRACT,
    profile: TOKEN_SEALED_AGENT_KEYS_PROFILE,
    ownerSubject,
    vaultId,
    connectionId,
    credentialFingerprint,
  };
}

async function serverAad({ ownerSubject, vaultId, provider, slotId, credentialFingerprint }) {
  const expectedSlot = await providerSlotId(ownerSubject, provider);
  identifier(vaultId);
  identifier(slotId);
  validate("Digest", credentialFingerprint);
  if (slotId !== expectedSlot) deny("recipient_binding_mismatch");
  return {
    contractVersion: CONTRACT,
    profile: SERVER_SEALED_AGENT_KEYS_PROFILE,
    ownerSubject,
    vaultId,
    provider,
    slotId,
    credentialFingerprint,
  };
}

async function deriveAesKey(wrappingKey, salt, profile, usages) {
  const keyMaterial = await crypto.subtle.importKey("raw", wrappingKey, "HKDF", false, [
    "deriveKey",
  ]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt, info: encoder.encode(profile) },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    false,
    usages,
  );
}

async function sealWithAad(payload, wrappingKey, aad, schemaName) {
  const keyBytes = requireWrappingKey(wrappingKey);
  const checked = await validateSealedPayload(payload);
  const salt = crypto.getRandomValues(new Uint8Array(32));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aesKey = await deriveAesKey(keyBytes, salt, aad.profile, ["encrypt"]);
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: canonical(aad), tagLength: 128 },
      aesKey,
      canonical(checked),
    ),
  );
  const ciphertext = sealed.slice(0, sealed.length - 16);
  const tag = sealed.slice(sealed.length - 16);
  const envelope = {
    ...aad,
    kdf: SEALED_AGENT_KEYS_KDF,
    cipher: SEALED_AGENT_KEYS_CIPHER,
    salt: jose.base64url.encode(salt),
    iv: jose.base64url.encode(iv),
    ciphertext: jose.base64url.encode(ciphertext),
    tag: jose.base64url.encode(tag),
  };
  if (canonical(envelope).length > MAX_SEALED_BYTES) deny("payload_too_large");
  validate(schemaName, envelope);
  return envelope;
}

async function unsealWithAad(envelope, wrappingKey, aad, schemaName) {
  const keyBytes = requireWrappingKey(wrappingKey);
  if (canonical(envelope).length > MAX_SEALED_BYTES) deny("payload_too_large");
  validate(schemaName, envelope);
  for (const [field, expected] of Object.entries(aad))
    if (envelope[field] !== expected) deny("recipient_binding_mismatch");
  const salt = bytes(envelope.salt);
  const iv = bytes(envelope.iv);
  const ciphertext = bytes(envelope.ciphertext);
  const tag = bytes(envelope.tag);
  if (salt.length !== 32 || iv.length !== 12 || tag.length !== 16) deny("invalid_envelope");
  const combined = new Uint8Array(ciphertext.length + 16);
  combined.set(ciphertext, 0);
  combined.set(tag, ciphertext.length);
  const aesKey = await deriveAesKey(keyBytes, salt, aad.profile, ["decrypt"]);
  let plaintext;
  try {
    plaintext = new Uint8Array(
      await crypto.subtle.decrypt(
        { name: "AES-GCM", iv, additionalData: canonical(aad), tagLength: 128 },
        aesKey,
        combined,
      ),
    );
  } catch {
    deny("decryption_failed");
  }
  try {
    return await validateSealedPayload(parsed(plaintext, true));
  } catch {
    deny("decryption_failed");
  }
}

export function validateTokenSealedAgentKeys(envelope, binding) {
  const aad = tokenAad(binding);
  if (canonical(envelope).length > MAX_SEALED_BYTES) deny("payload_too_large");
  validate("TokenSealedAgentKeysEnvelope", envelope);
  for (const [field, expected] of Object.entries(aad))
    if (envelope[field] !== expected) deny("recipient_binding_mismatch");
  if (
    bytes(envelope.salt).length !== 32 ||
    bytes(envelope.iv).length !== 12 ||
    bytes(envelope.tag).length !== 16
  )
    deny("invalid_envelope");
  bytes(envelope.ciphertext);
  return structuredClone(envelope);
}

export async function validateServerSealedAgentKeys(envelope, binding) {
  const aad = await serverAad(binding);
  if (canonical(envelope).length > MAX_SEALED_BYTES) deny("payload_too_large");
  validate("ServerSealedAgentKeysEnvelope", envelope);
  for (const [field, expected] of Object.entries(aad))
    if (envelope[field] !== expected) deny("recipient_binding_mismatch");
  if (
    bytes(envelope.salt).length !== 32 ||
    bytes(envelope.iv).length !== 12 ||
    bytes(envelope.tag).length !== 16
  )
    deny("invalid_envelope");
  bytes(envelope.ciphertext);
  return structuredClone(envelope);
}

export async function sealTokenAgentKeys(
  payload,
  { wrappingKey, ownerSubject, vaultId, connectionId, credentialFingerprint },
) {
  return sealWithAad(
    payload,
    wrappingKey,
    tokenAad({ ownerSubject, vaultId, connectionId, credentialFingerprint }),
    "TokenSealedAgentKeysEnvelope",
  );
}

export async function unsealTokenAgentKeys(
  envelope,
  { wrappingKey, ownerSubject, vaultId, connectionId, credentialFingerprint },
) {
  return unsealWithAad(
    envelope,
    wrappingKey,
    tokenAad({ ownerSubject, vaultId, connectionId, credentialFingerprint }),
    "TokenSealedAgentKeysEnvelope",
  );
}

export async function sealServerAgentKeys(
  payload,
  { wrappingKey, ownerSubject, vaultId, provider, slotId, credentialFingerprint },
) {
  const aad = await serverAad({ ownerSubject, vaultId, provider, slotId, credentialFingerprint });
  return sealWithAad(payload, wrappingKey, aad, "ServerSealedAgentKeysEnvelope");
}

export async function unsealServerAgentKeys(
  envelope,
  { wrappingKey, ownerSubject, vaultId, provider, slotId, credentialFingerprint },
) {
  const aad = await serverAad({ ownerSubject, vaultId, provider, slotId, credentialFingerprint });
  return unsealWithAad(envelope, wrappingKey, aad, "ServerSealedAgentKeysEnvelope");
}
