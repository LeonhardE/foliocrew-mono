/** Owner Worker only. Per-snapshot edit notes bound to owner identity, source ref, and revision. */
import { GeneralEncrypt, generalDecrypt, importJWK, base64url, calculateJwkThumbprint } from "jose";
import {
  Registry,
  canonical,
  parsed,
  bytes,
  exact,
  same,
  integer,
  identifier,
  digest,
  sign,
  verify,
  validate,
} from "../../../packages/encrypted-workspace/dist/core.mjs";
import {
  CONTRACT,
  VaultError,
  type Json,
  type RegistryBundle,
  type Vault,
} from "./encrypted-types";

export const SNAPSHOT_NOTE_PROFILE = "folioview.holdings-snapshot-note.v1";

const HEADER = {
  alg: "ECDH-ES+A256KW",
  enc: "A256GCM",
  typ: "fv-owner-snapshot-note+jwe",
  cty: "application/json",
};
const JWS_TYP = "fv-snapshot-note+jws";
const BASE = ["contractVersion", "profile", "ownerSubject", "vaultId", "rootKeyId", "ref"];
const CONTEXT = [...BASE, "snapshotId", "revision", "sourceEpoch", "purpose", "recipientKeyId"];
const CARRIER_PAYLOAD = [
  ...CONTEXT,
  "artifactType",
  "deviceSigningKeyId",
  "registrySequence",
  "checkpointDigest",
  "keyEpoch",
  "issuedAt",
  "envelope",
];

function fail(code = "binding_mismatch"): never {
  throw new VaultError(code);
}

const bounded = (v: unknown, n: number) => {
  if (canonical(v).length > n) fail("invalid_data");
};

const key = (v: unknown) => {
  if (typeof v !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(v)) fail();
};

const hex = (v: unknown) => {
  if (typeof v !== "string" || !/^[a-f0-9]{64}$/.test(v)) fail();
};

const context = (p: Json) => Object.fromEntries(CONTEXT.map((k) => [k, p[k]]));

function reference(ref: Json) {
  exact(ref, ["kind", "sourceService", "resourceId", "incarnation"]);
  if (ref.kind !== "holdings" || ref.sourceService !== "portfolio") fail();
  identifier(ref.resourceId);
  identifier(ref.incarnation);
}

export function validateSnapshotNote(value: unknown): string {
  if (typeof value !== "string") fail("invalid_data");
  const normalized = value.replace(/\r\n?/g, "\n").trim();
  if (
    value !== normalized ||
    !value.length ||
    [...value].length > 280 ||
    new TextEncoder().encode(value).length > 1120 ||
    /(?!\n)\p{C}/u.test(value)
  )
    fail("invalid_data");
  return value;
}

function envelope(e: Json, c: Json) {
  bounded(e, 8192);
  exact(e, ["protected", "aad", "iv", "ciphertext", "tag", "recipients"]);
  if (!Array.isArray(e.recipients) || e.recipients.length !== 1) fail();
  const r = e.recipients[0];
  exact(r, ["header", "encrypted_key"]);
  const h = parsed(bytes(e.protected)),
    rh = r.header;
  const protectedEpk = Object.hasOwn(h, "epk");
  exact(h, [...Object.keys(HEADER), ...(protectedEpk ? ["epk"] : [])]);
  exact(rh, ["kid", ...(protectedEpk ? [] : ["epk"])]);
  if (
    !same(Object.fromEntries(Object.keys(HEADER).map((k) => [k, h[k]])), HEADER) ||
    rh.kid !== c.recipientKeyId ||
    e.aad !== base64url.encode(canonical(c))
  )
    fail();
  validate("PublicJWK", protectedEpk ? h.epk : rh.epk);
  if (
    bytes(e.iv).length !== 12 ||
    bytes(e.tag).length !== 16 ||
    bytes(r.encrypted_key).length !== 40 ||
    bytes(e.ciphertext).length < 1 ||
    bytes(e.ciphertext).length > 2048 ||
    bytes(e.protected).length > 1024
  )
    fail();
}

type Context = {
  ownerSubject: string;
  vault: Vault;
  deviceSigningKey?: CryptoKey;
  deviceSigningKeyId?: string;
  recoveryPublic?: Json;
  now: () => number;
  reader: (ids: string[]) => Promise<CryptoKey>;
  userRegistry?: (successors: RegistryBundle[], at: number) => Promise<Registry>;
};

export class SnapshotNoteOwner {
  constructor(private readonly ctx: Context) {}

  private async registry() {
    const v = this.ctx.vault,
      bundles = v.registryHistory;
    if (!bundles.length) fail();
    const now = this.ctx.now();
    if (this.ctx.userRegistry) return this.ctx.userRegistry(bundles.slice(1), now);
    if (bundles.length > 32) fail();
    const last = parsed(bytes(bundles.at(-1)!.checkpoint.payload), true);
    return new Registry({
      rootJwk: v.rootJwk,
      rootKeyId: v.rootKeyId,
      ownerSubject: this.ctx.ownerSubject,
      vaultId: v.vaultId,
      rootEpoch: 1,
      registrySequence: bundles.length,
      checkpointDigest: await digest(last),
    }).load(bundles, now);
  }

  private scope(p: Json, ref: Json) {
    reference(ref);
    if (
      p.contractVersion !== CONTRACT ||
      p.profile !== SNAPSHOT_NOTE_PROFILE ||
      p.ownerSubject !== this.ctx.ownerSubject ||
      p.vaultId !== this.ctx.vault.vaultId ||
      p.rootKeyId !== this.ctx.vault.rootKeyId ||
      !same(p.ref, ref)
    )
      fail();
  }

  async seal(args: Json) {
    exact(args, ["ref", "snapshotId", "revision", "sourceEpoch", "note"]);
    reference(args.ref);
    identifier(args.snapshotId);
    integer(args.revision, 1);
    integer(args.sourceEpoch, 1);
    const note = validateSnapshotNote(args.note);
    const registry = await this.registry(),
      now = this.ctx.now(),
      kid = this.ctx.deviceSigningKeyId;
    if (!kid || !this.ctx.deviceSigningKey || !this.ctx.recoveryPublic) fail("unlock_required");
    const certificate = registry.cert(kid, "device_sig", null, now);
    if (!certificate.capabilities.includes("object_write")) fail();
    const recovery = await importJWK(this.ctx.recoveryPublic, "ECDH-ES+A256KW");
    const recipientKeyId = await calculateJwkThumbprint(this.ctx.recoveryPublic);
    registry.cert(recipientKeyId, "recovery_enc", null, now);

    const c = {
      contractVersion: CONTRACT,
      profile: SNAPSHOT_NOTE_PROFILE,
      ownerSubject: this.ctx.ownerSubject,
      vaultId: this.ctx.vault.vaultId,
      rootKeyId: this.ctx.vault.rootKeyId,
      ref: args.ref,
      snapshotId: args.snapshotId,
      revision: args.revision,
      sourceEpoch: args.sourceEpoch,
      purpose: "owner_snapshot_note",
      recipientKeyId,
    };
    const privateValue = {
      contractVersion: CONTRACT,
      profile: SNAPSHOT_NOTE_PROFILE,
      purpose: "owner_snapshot_note",
      contextDigest: await digest(c),
      note,
    };
    const encrypted = await new GeneralEncrypt(canonical(privateValue))
      .setProtectedHeader(HEADER)
      .setAdditionalAuthenticatedData(canonical(c))
      .addRecipient(recovery)
      .setUnprotectedHeader({ kid: recipientKeyId })
      .encrypt();
    envelope(encrypted, c);
    const payload = {
      ...c,
      artifactType: "holdings_snapshot_note",
      deviceSigningKeyId: kid,
      registrySequence: registry.sequence,
      checkpointDigest: registry.current.digest,
      keyEpoch: registry.current.keyEpoch,
      issuedAt: now,
      envelope: encrypted,
    };
    const noteCarrier = await sign(payload, this.ctx.deviceSigningKey, kid, JWS_TYP);
    bounded(noteCarrier, 8192);
    return { noteCarrier };
  }

  async open(args: Json, loadedRegistry?: Registry) {
    exact(
      args,
      Object.hasOwn(args, "updatedAt")
        ? ["ref", "snapshotId", "revision", "sourceEpoch", "noteCarrier", "updatedAt"]
        : ["ref", "snapshotId", "revision", "sourceEpoch", "noteCarrier"],
    );
    reference(args.ref);
    identifier(args.snapshotId);
    integer(args.revision, 1);
    integer(args.sourceEpoch, 1);
    bounded(args.noteCarrier, 8192);
    exact(args.noteCarrier, ["protected", "payload", "signature"]);
    if (bytes(args.noteCarrier.signature).length !== 64) fail("invalid_signature");

    const registry = loadedRegistry ?? (await this.registry());
    const p = parsed(bytes(args.noteCarrier.payload), true);
    exact(p, CARRIER_PAYLOAD);
    this.scope(p, args.ref);
    if (
      p.artifactType !== "holdings_snapshot_note" ||
      p.purpose !== "owner_snapshot_note" ||
      p.snapshotId !== args.snapshotId ||
      p.revision !== args.revision ||
      p.sourceEpoch !== args.sourceEpoch
    )
      fail();
    integer(p.registrySequence, 1);
    integer(p.keyEpoch, 1);
    integer(p.issuedAt, 0);
    key(p.deviceSigningKeyId);
    key(p.recipientKeyId);
    hex(p.checkpointDigest);
    if (p.issuedAt > this.ctx.now() + 300) fail();

    const snapshot = registry.snapshots.get(p.registrySequence);
    if (
      !snapshot ||
      registry.history.get(p.registrySequence) !== p.checkpointDigest ||
      snapshot.keyEpoch !== p.keyEpoch ||
      p.issuedAt < snapshot.issuedAt
    )
      fail();
    const cert = registry.cert(
      p.deviceSigningKeyId,
      "device_sig",
      null,
      p.issuedAt,
      p.registrySequence,
    );
    registry.cert(p.recipientKeyId, "recovery_enc", null, p.issuedAt, p.registrySequence);
    if (!cert.capabilities.includes("object_write") || p.issuedAt < cert.notBefore)
      fail("invalid_signature");
    if (!same(await verify(args.noteCarrier, cert.publicJwk, JWS_TYP), p))
      fail("invalid_signature");

    const c = context(p);
    envelope(p.envelope, c);
    const reader = await this.ctx.reader([p.recipientKeyId]);
    const { plaintext } = await generalDecrypt(p.envelope, reader, {
      keyManagementAlgorithms: ["ECDH-ES+A256KW"],
      contentEncryptionAlgorithms: ["A256GCM"],
    });
    if (plaintext.length > 2048) fail("invalid_data");
    const value = parsed(plaintext, true);
    exact(value, ["contractVersion", "profile", "purpose", "contextDigest", "note"]);
    if (
      value.contractVersion !== CONTRACT ||
      value.profile !== SNAPSHOT_NOTE_PROFILE ||
      value.purpose !== "owner_snapshot_note" ||
      value.contextDigest !== (await digest(c))
    )
      fail();

    return {
      snapshotId: args.snapshotId,
      note: validateSnapshotNote(value.note),
      updatedAt: typeof args.updatedAt === "string" ? args.updatedAt : null,
    };
  }

  async readMany(args: Json) {
    exact(args, ["ref", "items"]);
    reference(args.ref);
    if (!Array.isArray(args.items) || args.items.length > 20) fail("invalid_data");
    const registry = await this.registry();
    const results = [];
    for (const item of args.items) {
      if (!item || typeof item !== "object" || Array.isArray(item) || !identifier(item.snapshotId))
        fail("invalid_data");
      try {
        const opened = await this.open(
          {
            ref: args.ref,
            snapshotId: item.snapshotId,
            revision: item.revision,
            sourceEpoch: item.sourceEpoch,
            noteCarrier: item.noteCarrier,
            updatedAt: item.updatedAt,
          },
          registry,
        );
        results.push({
          snapshotId: opened.snapshotId,
          status: "ready" as const,
          note: opened.note,
          updatedAt: opened.updatedAt,
          errorCode: null,
        });
      } catch (error) {
        results.push({
          snapshotId: item.snapshotId,
          status: "undecryptable" as const,
          note: null,
          updatedAt: typeof item.updatedAt === "string" ? item.updatedAt : null,
          errorCode: error instanceof VaultError ? error.code : "decryption_failed",
        });
      }
    }
    return results;
  }
}
