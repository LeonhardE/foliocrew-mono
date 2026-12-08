/** Trusted owner Worker composition. Root/reader handles never leave this module's caller. */
import {
  Registry,
  CONTRACT,
  PROFILE,
  CONSENT_PROFILE,
  BINDING,
  canonical,
  parsed,
  bytes,
  exact,
  same,
  integer,
  identifier,
  keyId,
  publicKey,
  providerSlotId,
  EXECUTION_ROUTES,
  sealTokenAgentKeys,
  sealServerAgentKeys,
  LOCAL_REPORT_IMPORT_PROFILE,
  LOCAL_REPORT_IMPORT_PROVIDER,
  LOCAL_REPORT_IMPORT_TRIGGER_KIND,
  localImportResultId,
  sealLocalReportImport,
  inspectLocalReportImportCarrier,
  verifyLocalReportImportCarrier,
  openLocalReportImport,
  digest,
  fingerprint,
  sign,
  verify,
  validate,
  resultContent,
  verifyConsentChain,
  applyConsent,
  shape,
  permissionFor,
  inspect,
  verifyEnvelope,
  open,
  seal,
  privatePayload,
  matchBinding,
  approveCredential,
  credentialStatus,
  DEFAULT_CREDENTIAL_SECONDS,
  CREDENTIAL_NOTICE_SECONDS,
  TASK_CENTER_BATCH_ACTIVATION_PROFILE,
  validateBatchActivationRequest,
} from "../../../packages/encrypted-workspace/dist/core.mjs";
import { VaultError, type Json, type Vault, type RegistryBundle } from "./encrypted-types";
import { decodeTransportHistory } from "./reference-history";
import { sealHoldingsFacts } from "../../../packages/encrypted-workspace/valuation/dist/holdings.mjs";
const ALL_PROVIDERS = ["muse", "chatgpt", "claude", "gemini"] as const;
const b64url = (value: Uint8Array) =>
  btoa(String.fromCharCode(...value))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
const randomId = (prefix: string, byteLength = 16) =>
  prefix + b64url(crypto.getRandomValues(new Uint8Array(byteLength)));
async function generateAgentKeyPair(signing: boolean) {
  const pair = await crypto.subtle.generateKey(
    signing ? { name: "ECDSA", namedCurve: "P-256" } : { name: "ECDH", namedCurve: "P-256" },
    true,
    signing ? ["sign", "verify"] : ["deriveBits"],
  );
  const exported = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as Json;
  const pub = await publicKey({
    kty: exported.kty,
    crv: exported.crv,
    x: exported.x,
    y: exported.y,
  });
  const kid = await keyId(pub);
  return { kid, publicJwk: pub, privateJwk: { ...pub, d: exported.d } };
}
const AGENT = "folioview.persistent-agent-identity.v1";
function fail(code = "binding_mismatch"): never {
  throw new VaultError(code);
}
const copy = <T>(v: T): T => structuredClone(v);
const buffer = (value: Uint8Array): ArrayBuffer => new Uint8Array(value).buffer;
const op = (prefix: string, parts: unknown[]) => digest(parts).then((d) => prefix + d);
export type PersistentActor = { connectionId: string; clientId: string };
type Context = {
  actor?: PersistentActor;
  ownerSubject: string;
  vault: Vault;
  root: CryptoKey;
  deviceSigningKey: CryptoKey;
  deviceSigningKeyId: string;
  now: () => number;
  reader: (ids: string[]) => Promise<CryptoKey>;
  userRegistry?: (successors: RegistryBundle[], at: number) => Promise<Registry>;
};
export class PersistentOwner {
  constructor(private readonly ctx: Context) {}
  private async registry(
    bundles: RegistryBundle[] = this.ctx.vault.registryHistory,
    at = this.ctx.now(),
  ) {
    if (!bundles.length) fail();
    const v = this.ctx.vault;
    if (this.ctx.userRegistry && same(bundles[0], v.registryHistory[0]))
      return this.ctx.userRegistry(bundles.slice(1), at);
    const last = parsed(bytes(bundles.at(-1)!.checkpoint.payload), true);
    if (bundles.length > 32 || last.registrySequence !== bundles.length) fail();
    return new Registry({
      rootJwk: v.rootJwk,
      rootKeyId: v.rootKeyId,
      ownerSubject: this.ctx.ownerSubject,
      vaultId: v.vaultId,
      rootEpoch: 1,
      registrySequence: last.registrySequence,
      checkpointDigest: await digest(last),
    }).load(bundles, at);
  }
  private through(sequence: number) {
    const vault = this.ctx.vault;
    const start = vault.userAuthority?.registryStart.registrySequence ?? 1;
    if (
      !Number.isSafeInteger(sequence) ||
      sequence < start ||
      sequence >= start + vault.registryHistory.length
    )
      fail();
    return vault.registryHistory.slice(0, sequence - start + 1);
  }
  private async actor(identity: Json, binding: Json, registry: Registry, at = this.ctx.now()) {
    validate("PersistentAgentIdentity", identity);
    if (
      !this.ctx.actor ||
      identity.connectionId !== this.ctx.actor.connectionId ||
      identity.clientId !== this.ctx.actor.clientId ||
      identity.ownerSubject !== this.ctx.ownerSubject ||
      identity.vaultId !== this.ctx.vault.vaultId ||
      identity.rootKeyId !== this.ctx.vault.rootKeyId
    )
      fail();
    await registry.binding(binding, identity, identity, at);
    return identity;
  }
  private async centerControlProof(signed: Json, taskId: string, cachedRegistry?: Registry) {
    const p = parsed(bytes(signed.payload), true),
      registry = cachedRegistry ?? (await this.registry());
    if (p?.artifactType === "task_center_agent_orchestration") {
      exact(p, [
        "contractVersion",
        "profile",
        "ownerSubject",
        "vaultId",
        "taskId",
        "artifactType",
        "rootKeyId",
        "connectionId",
        "agentId",
        "agentSigningKeyId",
        "stableOperationId",
        "action",
        "taskVersion",
        "executionEpoch",
        "expectedDefinitionVersion",
        "registrySequence",
        "checkpointDigest",
        "keyEpoch",
        "issuedAt",
        "schedule",
        "assignment",
        "assignmentId",
        "expectedAssignmentVersion",
        "resourceBindings",
        "intent",
      ]);
      if (
        p.contractVersion !== CONTRACT ||
        p.profile !== "folioview.task-center.v1" ||
        p.ownerSubject !== this.ctx.ownerSubject ||
        p.vaultId !== this.ctx.vault.vaultId ||
        p.taskId !== taskId ||
        p.rootKeyId !== this.ctx.vault.rootKeyId ||
        p.action === "purge"
      )
        fail();
      const snapshot = registry.snapshots.get(p.registrySequence);
      if (
        !snapshot ||
        snapshot.digest !== p.checkpointDigest ||
        snapshot.keyEpoch !== p.keyEpoch ||
        p.issuedAt < snapshot.issuedAt
      )
        fail();
      const cert = registry.cert(
        p.agentSigningKeyId,
        "agent_sig",
        p.connectionId,
        p.issuedAt,
        p.registrySequence,
      );
      if (!cert.capabilities.includes("task_orchestrate")) fail();
      await verify(signed, cert.publicJwk, "fv-control+jws");
      return p;
    }
    exact(p, [
      "contractVersion",
      "profile",
      "ownerSubject",
      "vaultId",
      "taskId",
      "taskVersion",
      "executionEpoch",
      "artifactType",
      "action",
      "rootKeyId",
      "deviceSigningKeyId",
      "registrySequence",
      "checkpointDigest",
      "keyEpoch",
      "issuedAt",
      "stableOperationId",
      "expectedDefinitionVersion",
      "expectedAssignmentVersion",
      "assignmentId",
      "schedule",
      "assignment",
      "intent",
    ]);
    if (
      p.contractVersion !== CONTRACT ||
      p.profile !== "folioview.task-center.v1" ||
      p.artifactType !== "task_center_control" ||
      p.ownerSubject !== this.ctx.ownerSubject ||
      p.vaultId !== this.ctx.vault.vaultId ||
      p.taskId !== taskId ||
      p.rootKeyId !== this.ctx.vault.rootKeyId
    )
      fail();
    const snapshot = registry.snapshots.get(p.registrySequence);
    if (
      !snapshot ||
      snapshot.digest !== p.checkpointDigest ||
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
    if (
      !cert.capabilities.includes("control_write") ||
      (["set_assignment", "manual_intent"].includes(p.action) &&
        !cert.capabilities.includes("task_grant"))
    )
      fail();
    await verify(signed, cert.publicJwk, "fv-control+jws");
    return p;
  }
  async taskCenterState(state: Json, cachedRegistry?: Registry) {
    exact(state, [
      "contractVersion",
      "profile",
      "taskId",
      "taskVersion",
      "executionEpoch",
      "rules",
      "assignments",
      "dispatchSupported",
      "nativeScheduleAttested",
    ]);
    validate("Identifier", state.taskId);
    integer(state.taskVersion, 1);
    integer(state.executionEpoch, 1);
    if (
      state.contractVersion !== CONTRACT ||
      state.profile !== "folioview.task-center.v1" ||
      state.dispatchSupported !== false ||
      state.nativeScheduleAttested !== false ||
      !Array.isArray(state.assignments) ||
      state.assignments.length > 32
    )
      fail();
    if (state.rules === null) {
      if (state.assignments.length) fail();
      return copy(state);
    }
    const d = state.rules.definition;
    if (
      !d ||
      d.ownerSubject !== this.ctx.ownerSubject ||
      d.vaultId !== this.ctx.vault.vaultId ||
      d.taskId !== state.taskId ||
      !["active", "trashed", "purged"].includes(d.status) ||
      d.definitionVersion !== d.ruleVersion + d.lifecycleEpoch - 1
    )
      fail();
    for (const key of [
      "taskVersion",
      "executionEpoch",
      "ruleVersion",
      "lifecycleEpoch",
      "definitionVersion",
    ])
      integer(d[key], 1);
    const registry = cachedRegistry ?? (await this.registry());
    const rule = await this.centerControlProof(state.rules.control, state.taskId, registry);
    if (
      rule.action !== "set_rules" ||
      rule.expectedDefinitionVersion + 1 > d.definitionVersion ||
      rule.taskVersion !== d.taskVersion ||
      rule.executionEpoch !== d.executionEpoch ||
      (d.status !== "purged" && !same(rule.schedule, d.schedule))
    )
      fail();
    const history = state.rules.lifecycleControls ?? [];
    if (!Array.isArray(history) || history.length > 50 || history.length + 1 !== d.lifecycleEpoch)
      fail();
    let previous = 0,
      status = "active",
      deletedAt = 0;
    for (const signed of history) {
      const c = await this.centerControlProof(signed, state.taskId, registry);
      if (
        c.expectedDefinitionVersion <= previous ||
        c.expectedDefinitionVersion >= d.definitionVersion
      )
        fail();
      previous = c.expectedDefinitionVersion;
      if (c.action === "trash" && status === "active") {
        status = "trashed";
        deletedAt = c.issuedAt;
      } else if (
        c.action === "restore" &&
        status === "trashed" &&
        c.issuedAt >= deletedAt &&
        c.issuedAt < deletedAt + 2592000
      ) {
        status = "active";
      } else if (c.action === "purge" && status === "trashed" && c.issuedAt >= deletedAt) {
        status = "purged";
      } else fail();
    }
    if (
      status !== d.status ||
      Math.max(rule.expectedDefinitionVersion + 1, previous + 1) !== d.definitionVersion
    )
      fail();
    const ids = new Set();
    for (const row of state.assignments) {
      const a = row.assignment,
        p = await this.centerControlProof(row.control, state.taskId, registry);
      if (
        ids.has(a.assignmentId) ||
        a.ownerSubject !== this.ctx.ownerSubject ||
        a.vaultId !== this.ctx.vault.vaultId ||
        a.taskId !== state.taskId ||
        !ALL_PROVIDERS.includes(a.provider)
      )
        fail();
      ids.add(a.assignmentId);
      const target: Json = Object.fromEntries(
        [
          "slotId",
          "provider",
          "slotGeneration",
          "credential",
          "agentId",
          "authorityFingerprint",
        ].map((k) => [k, a[k]]),
      );
      if (a.executionRoute !== undefined) target.executionRoute = a.executionRoute;
      if (a.modelId !== undefined) target.modelId = a.modelId;
      if (
        p.assignmentId !== a.assignmentId ||
        p.expectedAssignmentVersion + 1 !== a.assignmentVersion ||
        (a.status === "active"
          ? p.action !== "set_assignment" || !same(p.assignment, target)
          : p.action !== "remove_assignment")
      )
        fail();
    }
    return copy(state);
  }
  async taskCenterControl(args: Json) {
    exact(args, ["state", "action", "value"]);
    const state = await this.taskCenterState(args.state);
    return this._taskCenterControlWithState(state, args.action, args.value);
  }
  private async _taskCenterControlWithState(
    state: Json,
    action: string,
    value: unknown,
    cachedRegistry?: Registry,
  ) {
    const d = state.rules?.definition ?? null;
    if (
      ![
        "set_rules",
        "set_assignment",
        "remove_assignment",
        "trash",
        "restore",
        "purge",
        "manual_intent",
      ].includes(action)
    )
      fail();
    const registry = cachedRegistry ?? (await this.registry()),
      now = this.ctx.now();
    const cert = registry.cert(this.ctx.deviceSigningKeyId, "device_sig", null, now);
    if (
      !cert.capabilities.includes("control_write") ||
      (["set_assignment", "manual_intent"].includes(action) &&
        !cert.capabilities.includes("task_grant"))
    )
      fail();
    const operationId = "center_" + crypto.randomUUID().replaceAll("-", "");
    const payload: Json = {
      contractVersion: CONTRACT,
      profile: "folioview.task-center.v1",
      ownerSubject: this.ctx.ownerSubject,
      vaultId: this.ctx.vault.vaultId,
      taskId: state.taskId,
      taskVersion: state.taskVersion,
      executionEpoch: state.executionEpoch,
      artifactType: "task_center_control",
      action,
      rootKeyId: this.ctx.vault.rootKeyId,
      deviceSigningKeyId: this.ctx.deviceSigningKeyId,
      registrySequence: registry.sequence,
      checkpointDigest: registry.current.digest,
      keyEpoch: registry.current.keyEpoch,
      issuedAt: now,
      stableOperationId: operationId,
      expectedDefinitionVersion: d?.definitionVersion ?? 0,
      expectedAssignmentVersion: null,
      assignmentId: null,
      schedule: null,
      assignment: null,
      intent: null,
    };
    if (action === "set_rules") {
      const v = value as Json;
      if (v !== null) {
        exact(v, ["frequency", "days", "localTime", "timeZone"]);
        if (
          !["daily", "weekly"].includes(v.frequency) ||
          !Array.isArray(v.days) ||
          v.days.length > 7 ||
          !same(
            v.days,
            [...new Set(v.days)].sort((a: any, b: any) => a - b),
          ) ||
          v.days.some((n: any) => !Number.isInteger(n) || n < 1 || n > 7) ||
          (v.frequency === "daily" ? v.days.length !== 0 : v.days.length === 0) ||
          !/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(v.localTime)
        )
          fail();
        try {
          new Intl.DateTimeFormat("en", { timeZone: v.timeZone });
        } catch {
          fail();
        }
        payload.schedule = {
          ...copy(v),
          effectiveFrom: now,
          graceMinutes: 60,
          dstGap: "skip",
          dstFold: "first",
        };
      }
    } else if (action === "set_assignment") {
      const val = value as Json;
      if (!val || typeof val !== "object" || Array.isArray(val)) fail();
      const allowedKeys = [
        "slot",
        "identityState",
        "authorityFingerprint",
        "executionRoute",
        "modelId",
      ];
      if (
        !["slot", "identityState", "authorityFingerprint"].every((k) => Object.hasOwn(val, k)) ||
        Object.keys(val).some((k) => !allowedKeys.includes(k))
      )
        fail();
      const slot = val.slot,
        identity = val.identityState.identity;
      if (
        !identity ||
        slot.ownerSubject !== this.ctx.ownerSubject ||
        slot.vaultId !== this.ctx.vault.vaultId ||
        !ALL_PROVIDERS.includes(slot.provider) ||
        slot.slotId !== "provider_" + (await digest([this.ctx.ownerSubject, slot.provider])) ||
        !slot.currentCredential ||
        slot.currentCredential.connectionId !== identity.connectionId ||
        slot.currentCredential.clientId !== identity.clientId ||
        identity.ownerSubject !== this.ctx.ownerSubject ||
        identity.vaultId !== this.ctx.vault.vaultId ||
        val.identityState.connectionRevoked
      )
        fail();
      await registry.binding(val.identityState.binding, identity, identity, now);
      validate("Digest", val.authorityFingerprint);
      const route = val.executionRoute;
      if (
        route !== undefined &&
        route !== null &&
        !EXECUTION_ROUTES.includes(route as (typeof EXECUTION_ROUTES)[number])
      )
        fail();
      const modelId = val.modelId;
      if (
        modelId !== undefined &&
        modelId !== null &&
        (typeof modelId !== "string" || modelId.length < 1 || modelId.length > 128)
      )
        fail();
      const context = {
        contractVersion: CONTRACT,
        profile: payload.profile,
        ownerSubject: this.ctx.ownerSubject,
        vaultId: this.ctx.vault.vaultId,
        taskId: state.taskId,
      };
      payload.assignmentId = "assignment_" + (await digest([context, slot.slotId]));
      payload.expectedAssignmentVersion =
        state.assignments.find((r: Json) => r.assignment.assignmentId === payload.assignmentId)
          ?.assignment.assignmentVersion ?? 0;
      payload.assignment = {
        slotId: slot.slotId,
        provider: slot.provider,
        slotGeneration: slot.slotGeneration,
        credential: copy(slot.currentCredential),
        agentId: identity.agentId,
        authorityFingerprint: val.authorityFingerprint,
        ...(route !== undefined ? { executionRoute: route } : {}),
        ...(modelId !== undefined ? { modelId } : {}),
      };
    } else if (action === "remove_assignment") {
      const a = state.assignments.find(
        (r: Json) => r.assignment.assignmentId === value,
      )?.assignment;
      if (!a) fail();
      payload.assignmentId = a.assignmentId;
      payload.expectedAssignmentVersion = a.assignmentVersion;
    } else if (action === "manual_intent") {
      if (
        !d ||
        d.status !== "active" ||
        !Array.isArray(value) ||
        !value.length ||
        value.length > 32
      )
        fail();
      const normalized = value.map((entry: unknown) => {
        if (typeof entry === "string") return { assignmentId: entry };
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) fail();
        const obj = entry as Json;
        if (
          typeof obj.assignmentId !== "string" ||
          Object.keys(obj).some((k) => !["assignmentId", "executionRoute", "modelId"].includes(k))
        )
          fail();
        if (
          obj.executionRoute !== undefined &&
          obj.executionRoute !== null &&
          !EXECUTION_ROUTES.includes(obj.executionRoute)
        )
          fail();
        if (
          obj.modelId !== undefined &&
          obj.modelId !== null &&
          (typeof obj.modelId !== "string" || obj.modelId.length < 1 || obj.modelId.length > 128)
        )
          fail();
        return obj as {
          assignmentId: string;
          executionRoute?: string | null;
          modelId?: string | null;
        };
      });
      if (
        new Set(normalized.map((e: { assignmentId: string }) => e.assignmentId)).size !==
        normalized.length
      )
        fail();
      const refs = [...normalized]
        .sort((x, y) =>
          x.assignmentId < y.assignmentId ? -1 : x.assignmentId > y.assignmentId ? 1 : 0,
        )
        .map((entry) => {
          const a = state.assignments.find(
            (r: Json) => r.assignment.assignmentId === entry.assignmentId,
          )?.assignment;
          if (
            !a ||
            a.status !== "active" ||
            ["taskVersion", "executionEpoch", "ruleVersion", "lifecycleEpoch"].some(
              (k) => a[k] !== d[k],
            )
          )
            fail();
          return {
            assignmentId: entry.assignmentId,
            assignmentVersion: a.assignmentVersion,
            ...(entry.executionRoute !== undefined ? { executionRoute: entry.executionRoute } : {}),
            ...(entry.modelId !== undefined ? { modelId: entry.modelId } : {}),
          };
        });
      payload.intent = { expiresAt: now + 600, assignments: refs };
    } else if (value !== null) fail();
    const command = await sign(
      payload,
      this.ctx.deviceSigningKey,
      this.ctx.deviceSigningKeyId,
      "fv-control+jws",
    );
    return {
      kind: "task_center",
      taskId: state.taskId,
      operationId,
      action,
      definition: d,
      body: { contractVersion: CONTRACT, command },
    };
  }
  async taskCenterReceipt(packet: Json, receipt: Json): Promise<Json> {
    exact(packet, ["kind", "taskId", "operationId", "action", "definition", "body"]);
    const p = await this.centerControlProof(packet.body.command, packet.taskId);
    if (receipt.state !== undefined) {
      exact(receipt, [
        "contractVersion",
        "taskId",
        "operationId",
        "fingerprint",
        "state",
        "receipt",
      ]);
      if (
        receipt.contractVersion !== CONTRACT ||
        receipt.taskId !== packet.taskId ||
        receipt.operationId !== packet.operationId ||
        receipt.fingerprint !== (await fingerprint(packet.body.command))
      )
        fail();
      if (receipt.state === "committed") return this.taskCenterReceipt(packet, receipt.receipt);
      if (receipt.state !== "cancelled" || receipt.receipt !== null) fail();
      return { operationId: packet.operationId };
    }
    if (
      packet.kind !== "task_center" ||
      p.stableOperationId !== packet.operationId ||
      p.action !== packet.action ||
      receipt.contractVersion !== CONTRACT ||
      receipt.taskId !== packet.taskId ||
      receipt.fingerprint !== (await fingerprint(packet.body.command)) ||
      receipt.nativeScheduleAttested !== false ||
      (p.action === "manual_intent" ? receipt.requestId : receipt.operationId) !==
        packet.operationId
    )
      fail();
    if (p.action === "manual_intent") {
      if (
        receipt.expiresAt !== p.intent.expiresAt ||
        receipt.dispatchSupported !== false ||
        receipt.continuation !== "open_agent"
      )
        fail();
    } else {
      if (receipt.profile !== "folioview.task-center.v1") fail();
      const d = receipt.definition,
        old = packet.definition;
      if (
        !d ||
        d.ownerSubject !== this.ctx.ownerSubject ||
        d.vaultId !== this.ctx.vault.vaultId ||
        d.taskId !== packet.taskId
      )
        fail();
      if (["set_assignment", "remove_assignment"].includes(p.action)) {
        if (!same(d, old)) fail();
        const a = receipt.assignment;
        if (
          !a ||
          a.assignmentId !== p.assignmentId ||
          a.assignmentVersion !== p.expectedAssignmentVersion + 1 ||
          a.status !== (p.action === "set_assignment" ? "active" : "removed")
        )
          fail();
        if (
          p.action === "set_assignment" &&
          Object.keys(p.assignment).some((k) => !same(a[k], p.assignment[k]))
        )
          fail();
      } else {
        if (
          d.definitionVersion !== p.expectedDefinitionVersion + 1 ||
          d.taskVersion !== p.taskVersion ||
          d.executionEpoch !== p.executionEpoch
        )
          fail();
        if (
          p.action === "set_rules" &&
          (!same(d.schedule, p.schedule) || d.ruleVersion !== (old?.ruleVersion ?? 0) + 1)
        )
          fail();
        if (
          p.action !== "set_rules" &&
          (d.lifecycleEpoch !== old.lifecycleEpoch + 1 ||
            d.status !==
              ({ trash: "trashed", restore: "active", purge: "purged" } as Json)[p.action])
        )
          fail();
      }
    }
    return { operationId: packet.operationId };
  }
  async identity(state: Json, cachedRegistry?: Registry) {
    exact(state, [
      "contractVersion",
      "profile",
      "identity",
      "binding",
      "revocation",
      "connectionRevoked",
    ]);
    if (
      state.contractVersion !== CONTRACT ||
      state.profile !== AGENT ||
      state.connectionRevoked ||
      !state.identity
    )
      fail("agent_unavailable");
    const registry = cachedRegistry ?? (await this.registry());
    return { identity: await this.actor(state.identity, state.binding, registry), registry };
  }
  private async certifyAgent(p: Json, options?: { orchestrate?: boolean }) {
    const v = this.ctx.vault,
      registry = await this.registry();
    const bundle = copy(v.registryHistory.at(-1)!);
    const known = [...registry.current.keys.values()].filter(
      (c) => c.connectionId === p.connectionId && ["agent_sig", "agent_enc"].includes(c.role),
    );
    const sig = await keyId(p.signingPublicJwk),
      enc = await keyId(p.encryptionPublicJwk),
      now = this.ctx.now();
    const registered =
      known.filter((c) => c.principalId === p.agentId && [sig, enc].includes(c.keyId)).length === 2;
    let registryUpdate: Json | null = null,
      accepted = registry;
    if (!registered) {
      // Expired Agent keys cannot authorize a request at this checkpoint's
      // issuance time. Keep their signed historical bundles for old reports,
      // while avoiding another copy in every subsequent current directory.
      // Never remove a still-valid key before the replacement lease commits.
      bundle.entries = bundle.entries.filter((entry) => {
        const certificate = parsed(bytes(entry.certificate.payload), true);
        return (
          !["agent_sig", "agent_enc"].includes(certificate.role) || certificate.expiresAt > now
        );
      });
      if (bundle.entries.length + 2 > 64 || v.registryHistory.length >= 32) fail("device_limit");
      for (const [role, jwk, kid] of [
        ["agent_sig", p.signingPublicJwk, sig],
        ["agent_enc", p.encryptionPublicJwk, enc],
      ] as [string, Json, string][]) {
        if (registry.current.keys.has(kid)) fail();
        const certificate = {
          contractVersion: CONTRACT,
          artifactType: "key_certificate",
          ownerSubject: this.ctx.ownerSubject,
          vaultId: v.vaultId,
          certificateId: await op("cert_", [p.intentId, role, kid]),
          keyId: kid,
          role,
          publicJwk: jwk,
          principalId: p.agentId,
          connectionId: p.connectionId,
          keyEpoch: 1,
          issuerKeyId: v.rootKeyId,
          notBefore: now,
          expiresAt: now + DEFAULT_CREDENTIAL_SECONDS,
          capabilities:
            role === "agent_sig"
              ? options?.orchestrate
                ? ["run_request", "result_write", "task_orchestrate"]
                : ["run_request", "result_write"]
              : [],
        };
        validate("KeyCertificatePayload", certificate);
        bundle.entries.push({
          certificate: await sign(certificate, this.ctx.root, v.rootKeyId, "fv-control+jws"),
          active: true,
        });
      }
      const descriptions = [];
      for (const entry of bundle.entries) {
        const c = parsed(bytes(entry.certificate.payload), true);
        descriptions.push({
          certificateId: c.certificateId,
          payloadDigest: await digest(c),
          active: entry.active,
        });
      }
      descriptions.sort((a, b) => (a.certificateId < b.certificateId ? -1 : 1));
      const cp = {
        ...parsed(bytes(bundle.checkpoint.payload), true),
        registrySequence: registry.sequence + 1,
        previousDigest: registry.current.digest,
        entriesDigest: await digest(descriptions),
        issuedAt: now,
      };
      bundle.checkpoint = await sign(cp, this.ctx.root, v.rootKeyId, "fv-control+jws");
      accepted = await this.registry([...v.registryHistory, bundle]);
      registryUpdate = {
        contractVersion: CONTRACT,
        expectedVersion: v.version,
        registryBundle: bundle,
      };
    }
    const command = {
      contractVersion: CONTRACT,
      profile: AGENT,
      artifactType: "persistent_agent_binding",
      ownerSubject: this.ctx.ownerSubject,
      vaultId: v.vaultId,
      rootKeyId: v.rootKeyId,
      connectionId: p.connectionId,
      agentId: p.agentId,
      clientId: p.clientId,
      identityEpoch: 1,
      agentSigningKeyId: sig,
      agentEncryptionKeyId: enc,
      deviceSigningKeyId: this.ctx.deviceSigningKeyId,
      stableOperationId: await op("identity_", [
        this.ctx.ownerSubject,
        v.vaultId,
        p.connectionId,
        p.agentId,
        sig,
        enc,
      ]),
      registrySequence: accepted.sequence,
      checkpointDigest: accepted.current.digest,
      keyEpoch: accepted.current.keyEpoch,
      issuedAt: now,
    };
    validate("PersistentAgentBindingPayload", command);
    const binding = await sign(
      command,
      this.ctx.deviceSigningKey,
      this.ctx.deviceSigningKeyId,
      "fv-control+jws",
    );
    const identity = {
      contractVersion: CONTRACT,
      profile: AGENT,
      ...Object.fromEntries(
        BINDING.filter((k) => k !== "bindingFingerprint").map((k) => [
          k,
          command[k as keyof typeof command],
        ]),
      ),
      bindingFingerprint: await fingerprint(binding),
      status: "active",
      registeredAt: now,
      revokedAt: null,
    };
    validate("PersistentAgentIdentity", identity);
    await accepted.binding(binding, identity, identity, now);
    return {
      kind: "identity",
      connectionId: p.connectionId,
      operationId: command.stableOperationId,
      setupIntentId: p.intentId,
      registryUpdate,
      body: { contractVersion: CONTRACT, command: binding },
      identity,
    };
  }
  /** Read-only verification also works after Agent expiry; no old Agent secret is used. */
  async credentialState(state: Json, hubOrigin: string) {
    exact(state, [
      "contractVersion",
      "profile",
      "identity",
      "binding",
      "lease",
      "approval",
      "status",
      "defaultValiditySeconds",
      "noticeSeconds",
    ]);
    if (
      state.contractVersion !== CONTRACT ||
      state.profile !== "folioview.agent-credential.v1" ||
      state.defaultValiditySeconds !== DEFAULT_CREDENTIAL_SECONDS ||
      state.noticeSeconds !== CREDENTIAL_NOTICE_SECONDS
    )
      fail();
    if (state.lease === null) return { status: "reauthorization_required", expiresAt: null };
    validate("AgentCredentialLease", state.lease);
    validate("PersistentAgentIdentity", state.identity);
    const payload = parsed(bytes(state.approval.payload), true);
    validate("AgentCredentialApproval", payload);
    const registry = await this.registry(this.through(payload.registrySequence), payload.issuedAt);
    const identity = { ...state.identity, identityEpoch: 1, status: "active", revokedAt: null };
    await this.actor(identity, state.binding, registry, payload.issuedAt);
    const author = registry.cert(payload.deviceSigningKeyId, "device_sig", null, payload.issuedAt);
    await verify(state.approval, author.publicJwk, "fv-control+jws");
    if (
      !author.capabilities.includes("control_write") ||
      payload.audience !== hubOrigin ||
      payload.registrySequence !== registry.sequence ||
      payload.checkpointDigest !== registry.current.digest ||
      payload.keyEpoch !== registry.current.keyEpoch ||
      payload.issuedAt < Math.max(author.notBefore, registry.current.issuedAt) ||
      payload.issuedAt < identity.registeredAt ||
      payload.issuedAt > this.ctx.now()
    )
      fail();
    for (const k of BINDING) if (!same(payload[k], identity[k])) fail();
    const { sig, enc } = registry.agent(identity, payload.issuedAt);
    if (
      payload.expiresAt <= payload.issuedAt ||
      payload.expiresAt >
        Math.min(payload.issuedAt + DEFAULT_CREDENTIAL_SECONDS, sig.expiresAt, enc.expiresAt)
    )
      fail();
    const omitted = new Set([
      "artifactType",
      "deviceSigningKeyId",
      "stableOperationId",
      "registrySequence",
      "checkpointDigest",
      "keyEpoch",
    ]);
    const derived = {
      ...Object.fromEntries(Object.entries(payload).filter(([k]) => !omitted.has(k))),
      credentialFingerprint: await fingerprint(state.approval),
      status: state.lease.status,
    };
    if (!same(derived, state.lease)) fail();
    const status =
      state.identity.status !== "active" || state.status === "revoked"
        ? "revoked"
        : credentialStatus(state.lease, this.ctx.now());
    return { status, expiresAt: state.lease.expiresAt };
  }
  private async credentialOffer(args: Json) {
    exact(args, ["handoff", "setup", "current", "hubOrigin"]);
    const h = args.handoff,
      s = args.setup;
    exact(h, ["version", "issuer", "vaultId", "connectionId", "setupIntentId", "secret"]);
    exact(s, [
      "setupIntentId",
      "ownerSubject",
      "vaultId",
      "connectionId",
      "clientId",
      "authorizationId",
      "issuedAt",
      "expiresAt",
      "expectedGeneration",
      "expectedCredentialFingerprint",
      "offer",
      "consumedBy",
      "issuer",
      "provider",
      "predecessorConnectionId",
    ]);
    if (
      h.version !== 1 ||
      h.issuer !== args.hubOrigin ||
      s.issuer !== args.hubOrigin ||
      h.vaultId !== this.ctx.vault.vaultId ||
      h.connectionId !== this.ctx.actor?.connectionId ||
      s.connectionId !== h.connectionId ||
      s.clientId !== this.ctx.actor?.clientId ||
      s.ownerSubject !== this.ctx.ownerSubject ||
      s.vaultId !== h.vaultId ||
      s.setupIntentId !== h.setupIntentId ||
      !ALL_PROVIDERS.includes(s.provider) ||
      !s.offer ||
      s.consumedBy !== null ||
      !Number.isSafeInteger(s.issuedAt) ||
      s.expiresAt !== s.issuedAt + 600 ||
      s.issuedAt > this.ctx.now() ||
      s.expiresAt <= this.ctx.now() ||
      !Number.isSafeInteger(s.expectedGeneration) ||
      s.expectedGeneration < 0 ||
      bytes(h.secret).length !== 32
    )
      fail("agent_unavailable");
    identifier(s.setupIntentId);
    identifier(s.authorizationId);
    if (s.predecessorConnectionId !== null) identifier(s.predecessorConnectionId);
    await this.credentialState(args.current, args.hubOrigin);
    const current = args.current.lease;
    if (
      s.expectedGeneration !== (current?.generation ?? 0) ||
      s.expectedCredentialFingerprint !== (current?.credentialFingerprint ?? null)
    )
      fail("version_conflict");
    const fields = [
      "setupIntentId",
      "ownerSubject",
      "vaultId",
      "connectionId",
      "clientId",
      "authorizationId",
      "issuedAt",
      "expiresAt",
      "expectedGeneration",
      "expectedCredentialFingerprint",
    ];
    const context = {
      profile: "folioview.agent-pairing.v1",
      issuer: s.issuer,
      provider: s.provider,
      ...Object.fromEntries(fields.map((k) => [k, s[k]])),
    };
    exact(s.offer, ["version", "iv", "ciphertext"]);
    if (
      s.offer.version !== 1 ||
      bytes(s.offer.iv).length !== 12 ||
      bytes(s.offer.ciphertext).length > 8192
    )
      fail();
    const key = await crypto.subtle.importKey(
      "raw",
      buffer(bytes(h.secret)),
      { name: "AES-GCM" },
      false,
      ["decrypt", "encrypt"],
    );
    let signed: Json;
    try {
      signed = parsed(
        new Uint8Array(
          await crypto.subtle.decrypt(
            {
              name: "AES-GCM",
              iv: buffer(bytes(s.offer.iv)),
              additionalData: buffer(canonical({ ...context, phase: "offer" })),
            },
            key,
            buffer(bytes(s.offer.ciphertext)),
          ),
        ),
      );
    } catch {
      fail("agent_unavailable");
    }
    const offer = parsed(bytes(signed.payload), true);
    exact(offer, [
      "contractVersion",
      "profile",
      "artifactType",
      "issuer",
      "provider",
      ...fields,
      "agentId",
      "signingPublicJwk",
      "encryptionPublicJwk",
    ]);
    const sig = await keyId(offer.signingPublicJwk),
      enc = await keyId(offer.encryptionPublicJwk);
    await verify(signed, offer.signingPublicJwk, "fv-control+jws");
    if (
      offer.contractVersion !== CONTRACT ||
      offer.profile !== "folioview.agent-key-offer.v1" ||
      offer.artifactType !== "agent_key_offer" ||
      offer.issuer !== s.issuer ||
      offer.provider !== s.provider ||
      offer.agentId !== "agent_" + sig ||
      sig === enc
    )
      fail();
    for (const k of fields) if (!same(offer[k], s[k])) fail();
    return { offer, context, key, current };
  }
  async inspectCredentialSetup(args: Json) {
    const { offer } = await this.credentialOffer(args);
    return {
      provider: offer.provider,
      expiresAt: args.setup.expiresAt,
      reviewDigest: await digest([args.setup, args.current]),
    };
  }
  async supersededPublicationPending(args: Json) {
    exact(args, ["packet", "current", "hubOrigin"]);
    const { packet, current } = args,
      status = await this.credentialState(current, args.hubOrigin),
      registry = await this.registry();
    if (!["active", "expiring"].includes(status.status)) fail("agent_unavailable");
    await this.actor(current.identity, current.binding, registry);
    if (
      packet?.kind !== "publication" ||
      packet.connectionId !== this.ctx.actor?.connectionId ||
      canonical(packet.body?.envelope).length > 524288 ||
      packet.body?.contractVersion !== CONTRACT
    )
      fail();
    const { context, payload } = inspect(packet.body.envelope);
    validate("PersistentAgentIdentity", packet.identity);
    if (
      !["task", "holdings_snapshot", "watchlist_evidence", "channel_follows_evidence"].includes(
        context.objectType,
      ) ||
      context.ownerSubject !== this.ctx.ownerSubject ||
      context.vaultId !== this.ctx.vault.vaultId ||
      context.rootKeyId !== this.ctx.vault.rootKeyId ||
      context.connectionId !== this.ctx.actor?.connectionId ||
      context.clientId !== this.ctx.actor?.clientId ||
      packet.operationId !== context.stableOperationId ||
      packet.fingerprint !== (await fingerprint(packet.body.envelope.proof)) ||
      !same(packet.context, context) ||
      payload.ciphertextDigest !== (await digest(packet.body.envelope.jwe))
    )
      fail();
    const checkpoint = registry.snapshots.get(context.registrySequence);
    if (
      !checkpoint ||
      checkpoint.digest !== context.checkpointDigest ||
      checkpoint.keyEpoch !== context.keyEpoch
    )
      fail();
    // Verify the original at its authenticated historical directory, including
    // bindings and Root signature. Never reinterpret it under replacement keys.
    const historical = await this.registry(
      this.through(context.registrySequence),
      context.issuedAt,
    );
    await verifyEnvelope(packet.body.envelope, {
      registry: historical,
      identity: packet.identity,
      expected: context,
      now: this.ctx.now(),
      purpose: "owner_history",
    });
    return {
      operationId: packet.operationId,
      fingerprint: packet.fingerprint,
      superseded: context.registrySequence < registry.sequence,
    };
  }
  async expiredCredentialPending(args: Json) {
    const { packet, previousSetup, ...replacement } = args;
    await this.credentialOffer(replacement);
    const p = parsed(bytes(packet?.body?.command?.approval?.payload), true);
    const previous = previousSetup;
    if (
      packet.kind !== "credential" ||
      packet.connectionId !== this.ctx.actor?.connectionId ||
      packet.setupIntentId !== previous.setupIntentId ||
      p.setupIntentId !== previous.setupIntentId ||
      p.stableOperationId !== packet.operationId ||
      p.ownerSubject !== this.ctx.ownerSubject ||
      p.vaultId !== this.ctx.vault.vaultId ||
      p.clientId !== this.ctx.actor?.clientId ||
      previous.ownerSubject !== p.ownerSubject ||
      previous.vaultId !== p.vaultId ||
      previous.connectionId !== p.connectionId ||
      previous.clientId !== p.clientId ||
      previous.setupIntentId === args.setup.setupIntentId ||
      previous.consumedBy !== null ||
      !Number.isSafeInteger(previous.issuedAt) ||
      previous.expiresAt !== previous.issuedAt + 600 ||
      previous.expiresAt > args.setup.issuedAt ||
      previous.expiresAt > this.ctx.now()
    )
      fail("persistent_operation_pending");
    return { operationId: packet.operationId };
  }
  async credentialEnrollment(args: Json) {
    const lifetimeSeconds = Object.hasOwn(args, "lifetimeSeconds")
      ? args.lifetimeSeconds
      : DEFAULT_CREDENTIAL_SECONDS;
    if (![900, DEFAULT_CREDENTIAL_SECONDS].includes(lifetimeSeconds)) fail("invalid_data");
    const { lifetimeSeconds: _selectedLifetime, providerState, ...offerArgs } = args;
    const { offer, context, key, current } = await this.credentialOffer(offerArgs);
    const prepared = await this.certifyAgent({ ...offer, intentId: offer.setupIntentId });
    const binding = prepared.body.command;
    const accepted = await this.registry(
      prepared.registryUpdate
        ? [...this.ctx.vault.registryHistory, prepared.registryUpdate.registryBundle]
        : this.ctx.vault.registryHistory,
    );
    const bindingPayload = parsed(bytes(binding.payload), true);
    const payload = {
      ...bindingPayload,
      profile: "folioview.agent-credential.v1",
      artifactType: "agent_credential_approve",
      bindingFingerprint: prepared.identity.bindingFingerprint,
      generation: (current?.generation ?? 0) + 1,
      previousCredentialFingerprint: current?.credentialFingerprint ?? null,
      setupIntentId: offer.setupIntentId,
      audience: args.hubOrigin,
      expiresAt: bindingPayload.issuedAt + lifetimeSeconds,
    };
    const { sig, enc } = accepted.agent(prepared.identity, this.ctx.now());
    payload.expiresAt = Math.min(payload.expiresAt, sig.expiresAt, enc.expiresAt);
    const approval = await sign(
      payload,
      this.ctx.deviceSigningKey,
      this.ctx.deviceSigningKeyId,
      "fv-control+jws",
    );
    const lease = await approveCredential(approval, {
      registry: accepted,
      identity: prepared.identity,
      currentLease: current,
      setupIntentId: offer.setupIntentId,
      audience: args.hubOrigin,
      now: this.ctx.now(),
    });
    const activation = {
      contractVersion: CONTRACT,
      profile: "folioview.agent-activation.v1",
      setupIntentId: offer.setupIntentId,
      issuer: args.hubOrigin,
      provider: offer.provider,
      actor: Object.fromEntries(
        ["ownerSubject", "vaultId", "connectionId", "clientId"].map((k) => [k, offer[k]]),
      ),
      rootJwk: this.ctx.vault.rootJwk,
      rootKeyId: this.ctx.vault.rootKeyId,
      anchor: accepted.pin(),
      identity: prepared.identity,
      binding,
      lease,
      approval,
      previousLease: current,
    };
    const iv = crypto.getRandomValues(new Uint8Array(12)),
      clear = canonical(activation);
    if (clear.length + 16 > 8192) fail("invalid_data");
    const encrypted = new Uint8Array(
      await crypto.subtle.encrypt(
        {
          name: "AES-GCM",
          iv,
          additionalData: buffer(canonical({ ...context, phase: "activation" })),
        },
        key,
        buffer(clear),
      ),
    );
    const b64 = (v: Uint8Array) =>
      btoa(String.fromCharCode(...v))
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, "");
    const packet: Json = {
      ...prepared,
      kind: "credential",
      credentialLifetimeSeconds: lifetimeSeconds,
      setupIntentId: offer.setupIntentId,
      body: {
        contractVersion: CONTRACT,
        command: {
          binding,
          approval,
          activation: { version: 1, iv: b64(iv), ciphertext: b64(encrypted) },
        },
      },
      expectedLease: lease,
    };
    if (providerState !== undefined) {
      const state = providerState,
        provider = offer.provider,
        slot = state.slot;
      exact(state, [
        "contractVersion",
        "profile",
        "slot",
        "retainedSelections",
        "retirementCandidates",
        "legacyBlockers",
        "requiresFreshGrants",
      ]);
      if (
        state.contractVersion !== CONTRACT ||
        state.profile !== "folioview.provider-connection-slot.v1" ||
        state.requiresFreshGrants !== true ||
        !Array.isArray(state.legacyBlockers) ||
        state.legacyBlockers.length ||
        !Array.isArray(state.retirementCandidates) ||
        state.retirementCandidates.length > 32 ||
        !ALL_PROVIDERS.includes(provider)
      )
        fail("review_required");
      const scope = {
        contractVersion: CONTRACT,
        profile: state.profile,
        ownerSubject: this.ctx.ownerSubject,
        vaultId: this.ctx.vault.vaultId,
        provider,
        slotId: "provider_" + (await digest([this.ctx.ownerSubject, provider])),
      };
      if (slot) {
        exact(slot, [
          ...Object.keys(scope),
          "slotVersion",
          "slotGeneration",
          "currentCredential",
          "lastCredential",
        ]);
        if (Object.keys(scope).some((k) => !same(slot[k], (scope as Json)[k]))) fail();
        integer(slot.slotVersion, 1);
        integer(slot.slotGeneration, 1);
      }
      for (const ref of state.retirementCandidates) {
        exact(ref, ["connectionId", "clientId", "credentialGeneration", "credentialFingerprint"]);
        validate("Identifier", ref.connectionId);
        validate("Identifier", ref.clientId);
        integer(ref.credentialGeneration, 1);
        validate("Digest", ref.credentialFingerprint);
      }
      const ids = state.retirementCandidates.map((r: Json) => r.connectionId);
      if (!same(ids, [...new Set(ids)].sort())) fail();
      const review = { ...scope, retiredCredentials: copy(state.retirementCandidates), tasks: [] };
      const control = {
        ...scope,
        artifactType: "provider_connection_update",
        action: "activate",
        rootKeyId: this.ctx.vault.rootKeyId,
        expectedSlotVersion: slot?.slotVersion ?? 0,
        expectedSlotGeneration: slot?.slotGeneration ?? 0,
        previousCredentialFingerprint: slot?.lastCredential.credentialFingerprint ?? null,
        candidateCredentialFingerprint: lease.credentialFingerprint,
        reviewDigest: await digest(review),
        setupIntentId: offer.setupIntentId,
        deviceSigningKeyId: this.ctx.deviceSigningKeyId,
        stableOperationId: packet.operationId,
        registrySequence: accepted.sequence,
        checkpointDigest: accepted.current.digest,
        keyEpoch: accepted.current.keyEpoch,
        issuedAt: this.ctx.now(),
      };
      const proof = await sign(
        control,
        this.ctx.deviceSigningKey,
        this.ctx.deviceSigningKeyId,
        "fv-control+jws",
      );
      packet.providerActivation = {
        provider,
        expectedVersion: control.expectedSlotVersion + 1,
        expectedGeneration: control.expectedSlotGeneration + 1,
        body: {
          contractVersion: CONTRACT,
          command: { approval: proof, review, credential: copy(packet.body.command) },
        },
      };
    }
    return packet;
  }
  async historicalPolicy(state: Json, resourceState: Json, receipts: Json[]) {
    const p = parsed(bytes(state.binding.payload), true);
    const registry = await this.registry();
    const historical = await this.registry(this.through(p.registrySequence), p.issuedAt);
    const identity = { ...state.identity, identityEpoch: 1, status: "active", revokedAt: null };
    await this.actor(identity, state.binding, historical, p.issuedAt);
    if (
      resourceState.contractVersion !== CONTRACT ||
      resourceState.profile !== CONSENT_PROFILE ||
      !same(
        resourceState.operations,
        receipts.map((r) => r.operationId),
      )
    )
      fail();
    return verifyConsentChain({
      consent: resourceState.consent,
      receipts,
      identity,
      registry,
    });
  }
  async restoration(args: {
    current: Json;
    sources: Json[];
    hubOrigin: string;
    legacyConnectionId: string | null;
  }) {
    if (!this.ctx.actor || !Array.isArray(args.sources) || args.sources.length > 32) fail();
    await this.credentialState(args.current, args.hubOrigin);
    let expected: Json | null = args.current.identity
      ? {
          connectionId: args.current.identity.connectionId,
          bindingFingerprint: args.current.identity.bindingFingerprint,
          credentialFingerprint: args.current.lease?.credentialFingerprint ?? null,
          generation: args.current.lease?.generation ?? 0,
        }
      : null;
    if (!expected && args.legacyConnectionId !== null) {
      identifier(args.legacyConnectionId);
      expected = args.sources[0]?.state?.source;
      if (
        !expected ||
        expected.connectionId !== args.legacyConnectionId ||
        expected.generation !== 0
      )
        fail();
    }
    const seen = new Set<string>(),
      decided = new Set<string>(),
      permissions: Json[] = [],
      identities: Json[] = [];
    for (const entry of args.sources) {
      exact(entry, ["state", "receipts"]);
      const value = entry.state;
      exact(value, [
        "contractVersion",
        "profile",
        "source",
        "historical",
        "identityState",
        "credential",
        "resourceState",
        "predecessor",
      ]);
      if (
        value.contractVersion !== CONTRACT ||
        value.profile !== "folioview.agent-restoration.v1" ||
        typeof value.historical !== "boolean" ||
        !expected ||
        !same(expected, value.source)
      )
        fail();
      const ref = value.source;
      exact(ref, ["connectionId", "bindingFingerprint", "credentialFingerprint", "generation"]);
      identifier(ref.connectionId);
      validate("Digest", ref.bindingFingerprint);
      integer(ref.generation, 0);
      if (ref.credentialFingerprint !== null) validate("Digest", ref.credentialFingerprint);
      const key = ref.connectionId + ":" + ref.bindingFingerprint;
      if (seen.has(key)) fail("version_conflict");
      seen.add(key);
      const state = value.identityState;
      exact(state, [
        "contractVersion",
        "profile",
        "identity",
        "binding",
        "revocation",
        "connectionRevoked",
      ]);
      if (
        state.contractVersion !== CONTRACT ||
        state.profile !== AGENT ||
        state.identity.clientId !== this.ctx.actor.clientId ||
        state.identity.connectionId !== ref.connectionId ||
        state.identity.bindingFingerprint !== ref.bindingFingerprint
      )
        fail();
      const sourceOwner = new PersistentOwner({
        ...this.ctx,
        actor: { connectionId: ref.connectionId, clientId: this.ctx.actor.clientId },
      });
      if (value.credential !== null) {
        exact(value.credential, ["lease", "approval"]);
        await sourceOwner.credentialState(
          {
            contractVersion: CONTRACT,
            profile: "folioview.agent-credential.v1",
            identity: state.identity,
            binding: state.binding,
            lease: value.credential.lease,
            approval: value.credential.approval,
            status: state.identity.status === "revoked" ? "revoked" : "active",
            defaultValiditySeconds: DEFAULT_CREDENTIAL_SECONDS,
            noticeSeconds: CREDENTIAL_NOTICE_SECONDS,
          },
          args.hubOrigin,
        );
        if (
          ref.generation !== value.credential.lease.generation ||
          ref.credentialFingerprint !== value.credential.lease.credentialFingerprint
        )
          fail();
      } else if (ref.generation !== 0 || ref.credentialFingerprint !== null) fail();
      const policy = await sourceOwner.historicalPolicy(state, value.resourceState, entry.receipts);
      identities.push({ ...state.identity, identityEpoch: 1, status: "active", revokedAt: null });
      const refs = new Map<string, Json[]>();
      for (const permission of policy?.permissions ?? []) {
        const token = JSON.stringify([
          permission.ref.kind,
          permission.ref.sourceService,
          permission.ref.resourceId,
          permission.ref.incarnation,
        ]);
        refs.set(token, [...(refs.get(token) ?? []), permission]);
      }
      for (const [token, items] of refs) {
        if (decided.has(token)) continue;
        decided.add(token);
        const active = items.find(
          (v) => v.status === "active" && v.versionPolicy === "current_and_future",
        );
        if (active) permissions.push(copy(active));
      }
      expected = value.predecessor;
      if (expected !== null) {
        exact(expected, [
          "connectionId",
          "bindingFingerprint",
          "credentialFingerprint",
          "generation",
        ]);
        if (ref.generation > 1) {
          if (
            expected.connectionId !== ref.connectionId ||
            expected.generation + 1 !== ref.generation ||
            expected.credentialFingerprint !== value.credential?.lease.previousCredentialFingerprint
          )
            fail();
        } else if (
          ref.generation !== 1 ||
          expected.generation !== 0 ||
          expected.credentialFingerprint !== null ||
          expected.connectionId === ref.connectionId
        )
          fail();
      } else if (ref.generation > 1) fail();
    }
    if (expected !== null) fail("version_conflict");
    return {
      permissions,
      identities,
      reviewDigest: await digest([
        args.current.identity,
        args.sources.map((v) => [v.state.source, v.state.resourceState.consent]),
      ]),
    };
  }
  private async restorationControl(args: Json) {
    const current = args.credentialState;
    const status = await this.credentialState(current, args.hubOrigin);
    if (
      !["active", "expiring"].includes(status.status) ||
      !same(current.identity, args.identityState.identity) ||
      !same(current.binding, args.identityState.binding)
    )
      fail("agent_unavailable");
    const scope = await this.restoration({
      current,
      sources: args.sources,
      hubOrigin: args.hubOrigin,
      legacyConnectionId: null,
    });
    const { consent } = await this.policy(args.identityState, args.resourceState, args.receipts);
    const blocked = (consent?.permissions ?? []).filter(
      (p: Json) =>
        p.status === "revoked" &&
        !(consent?.permissions ?? []).some(
          (v: Json) => v.status === "active" && same(v.ref, p.ref),
        ),
    );
    return {
      ...scope,
      permissions: scope.permissions.filter((p) => !blocked.some((v: Json) => same(v.ref, p.ref))),
    };
  }
  async restoredConsent(args: Json) {
    const scope = await this.restorationControl(args);
    for (const resource of args.resources) {
      const allowed = scope.permissions.find(
        (p) => same(p.ref, resource.ref) && p.sourceEpoch === resource.sourceEpoch,
      );
      if (!allowed || resource.revision < allowed.fromRevision) fail("resource_not_approved");
    }
    return this.approve(args as any);
  }
  async restoredTask(args: Json) {
    const scope = await this.restorationControl(args),
      authority = args.authority.authority;
    if (
      !authority ||
      !scope.identities.some((identity) =>
        BINDING.every((k) => same(authority.context[k], identity[k])),
      )
    )
      fail("replacement_review_required");
    for (const binding of args.metadata.resourceBindings)
      if (
        !scope.permissions.some(
          (p) => same(p.ref, binding.ref) && p.sourceEpoch === binding.sourceEpoch,
        )
      )
        fail("resource_not_approved");
    return this.task({ ...args, allowReassign: true } as any);
  }
  async policy(
    state: Json,
    resourceState: Json,
    receipts: Json[],
    pin: { version: number; digest: string } | null = null,
    cachedRegistry?: Registry,
  ) {
    const { identity, registry } = await this.identity(state, cachedRegistry);
    exact(resourceState, ["contractVersion", "profile", "consent", "operations", "parentRevoked"]);
    if (
      resourceState.contractVersion !== CONTRACT ||
      resourceState.profile !== CONSENT_PROFILE ||
      resourceState.parentRevoked ||
      !same(
        resourceState.operations,
        receipts.map((r) => r.operationId),
      )
    )
      fail("agent_unavailable");
    return {
      identity,
      registry,
      consent: await verifyConsentChain({
        consent: resourceState.consent,
        receipts,
        identity,
        registry,
        pin,
      }),
    };
  }
  async approve(args: {
    identityState: Json;
    resourceState: Json;
    receipts: Json[];
    resources: Json[];
  }) {
    const { identity, registry, consent } = await this.policy(
      args.identityState,
      args.resourceState,
      args.receipts,
    );
    return this._approveWithPolicy(identity, registry, consent, args.resources);
  }
  private async _approveWithPolicy(
    identity: Json,
    registry: Registry,
    consent: Json | null,
    resources: Json[],
  ) {
    if (!Array.isArray(resources) || resources.length < 1 || resources.length > 10)
      fail("invalid_data");
    const proposals = [],
      sources = [];
    for (const source of resources) {
      exact(source, ["ref", "sourceEpoch", "revision", "state"]);
      validate("ResourceRef", source.ref);
      integer(source.sourceEpoch, 1);
      integer(source.revision, 1);
      if (source.state !== "active") fail("resource_unavailable");
      const current = consent?.permissions.find(
        (p: Json) =>
          p.status === "active" && same(p.ref, source.ref) && p.sourceEpoch === source.sourceEpoch,
      );
      if (current) continue;
      proposals.push({
        permissionId: await op("permission_", [
          identity.bindingFingerprint,
          source.ref,
          source.sourceEpoch,
          consent?.version ?? 0,
        ]),
        ref: source.ref,
        sourceEpoch: source.sourceEpoch,
        fromRevision: source.revision,
        versionPolicy: "current_and_future",
        selectedHistory: [],
        expectedPermissionEpoch: 0,
      });
      sources.push({
        ownerSubject: identity.ownerSubject,
        vaultId: identity.vaultId,
        ref: source.ref,
        sourceEpoch: source.sourceEpoch,
        currentRevision: source.revision,
        state: "active",
      });
    }
    if (!proposals.length) return { kind: "no_change", consent };
    const payload = {
      contractVersion: CONTRACT,
      profile: CONSENT_PROFILE,
      ...Object.fromEntries(BINDING.map((k) => [k, identity[k]])),
      artifactType: "persistent_resource_approval",
      consentId:
        consent?.consentId ??
        (await op("consent_", [identity.ownerSubject, identity.vaultId, identity.connectionId])),
      purpose: "analysis",
      authorKeyId: identity.rootKeyId,
      stableOperationId: await op("consent_op_", [
        identity.bindingFingerprint,
        consent?.version ?? 0,
        proposals,
      ]),
      expectedVersion: consent?.version ?? 0,
      expectedConsentDigest: consent ? await digest(consent) : null,
      issuedAt: this.ctx.now(),
      registrySequence: registry.sequence,
      checkpointDigest: registry.current.digest,
      keyEpoch: registry.current.keyEpoch,
      resources: proposals,
    };
    validate("PersistentResourceApprovalPayload", payload);
    const command = await sign(payload, this.ctx.root, identity.rootKeyId, "fv-control+jws");
    const expected = await applyConsent(command, consent, identity, registry, sources);
    return {
      kind: "consent",
      connectionId: identity.connectionId,
      operationId: payload.stableOperationId,
      body: { contractVersion: CONTRACT, command },
      expected,
    };
  }
  async revoke(args: {
    identityState: Json;
    resourceState: Json;
    receipts: Json[];
    permissionIds: string[];
  }) {
    const { identity, registry, consent } = await this.policy(
      args.identityState,
      args.resourceState,
      args.receipts,
    );
    if (!consent) fail("not_found");
    if (
      !Array.isArray(args.permissionIds) ||
      !args.permissionIds.length ||
      new Set(args.permissionIds).size !== args.permissionIds.length
    )
      fail();
    const targets = args.permissionIds.map((id) => {
      const p = consent.permissions.find(
        (p: Json) => p.permissionId === id && p.status === "active",
      );
      if (!p) fail("not_found");
      return { permissionId: id, ref: p.ref, expectedPermissionEpoch: p.permissionEpoch };
    });
    const payload = {
      contractVersion: CONTRACT,
      profile: CONSENT_PROFILE,
      ...Object.fromEntries(BINDING.map((k) => [k, identity[k]])),
      artifactType: "persistent_resource_revocation",
      consentId: consent.consentId,
      purpose: "analysis",
      authorKeyId: this.ctx.deviceSigningKeyId,
      stableOperationId: await op("consent_revoke_", [
        identity.bindingFingerprint,
        consent.version,
        targets,
      ]),
      expectedVersion: consent.version,
      expectedConsentDigest: await digest(consent),
      issuedAt: this.ctx.now(),
      registrySequence: registry.sequence,
      checkpointDigest: registry.current.digest,
      keyEpoch: registry.current.keyEpoch,
      targets,
    };
    validate("PersistentResourceRevocationPayload", payload);
    const command = await sign(
      payload,
      this.ctx.deviceSigningKey,
      this.ctx.deviceSigningKeyId,
      "fv-control+jws",
    );
    return {
      kind: "revocation",
      connectionId: identity.connectionId,
      operationId: payload.stableOperationId,
      body: { contractVersion: CONTRACT, command },
      expected: await applyConsent(command, consent, identity, registry, []),
    };
  }
  private async publication(
    identity: Json,
    registry: Registry,
    objectType: string,
    objectId: string,
    revision: number,
    business: Json,
    payload: Json,
    operationId: string,
  ) {
    const recovery = [...registry.current.keys.values()]
      .filter((c) => c.role === "recovery_enc")
      .filter((c) => {
        try {
          registry.cert(c.keyId, "recovery_enc", null, this.ctx.now());
          return true;
        } catch {
          return false;
        }
      });
    if (recovery.length !== 1) fail("missing_key");
    const recipients = [
      { keyId: identity.agentEncryptionKeyId, role: "agent_enc" },
      { keyId: recovery[0].keyId, role: "recovery_enc" },
    ].sort((a, b) => (a.keyId < b.keyId ? -1 : 1));
    const context = {
      contractVersion: CONTRACT,
      profile: PROFILE,
      ...Object.fromEntries(BINDING.map((k) => [k, identity[k]])),
      registrySequence: registry.sequence,
      checkpointDigest: registry.current.digest,
      keyEpoch: registry.current.keyEpoch,
      stableOperationId: operationId,
      issuedAt: this.ctx.now(),
      objectType,
      objectId,
      revision,
      expectedRevision: revision - 1,
      purpose: objectType === "task" ? "execute_task" : "analysis",
      recipients,
      ...business,
    };
    const publicKeys = Object.fromEntries(
      recipients.map((r) => [r.keyId, registry.current.keys.get(r.keyId)!.publicJwk]),
    );
    const envelope =
      objectType === "holdings_snapshot" && payload.data?.profile === "folioview.holdings-facts.v2"
        ? await sealHoldingsFacts(payload as any, context, publicKeys, this.ctx.root)
        : await seal(payload, context, publicKeys, this.ctx.root);
    await verifyEnvelope(envelope, {
      registry,
      identity,
      expected: context,
      now: this.ctx.now(),
      purpose: "new_publication",
    });
    return {
      kind: "publication",
      identity,
      connectionId: identity.connectionId,
      operationId,
      body: { contractVersion: CONTRACT, envelope },
      fingerprint: await fingerprint(envelope.proof),
      context,
    };
  }
  async resource(args: {
    identityState: Json;
    resourceState: Json;
    receipts: Json[];
    ref: Json;
    sourceEpoch: number;
    revision: number;
    objectId: string;
    ownerEnvelopeFingerprint: string;
    content: Json;
  }) {
    const { identity, registry, consent } = await this.policy(
      args.identityState,
      args.resourceState,
      args.receipts,
    );
    return this._resourceWithPolicy(identity, registry, consent, args);
  }
  private async _resourceWithPolicy(
    identity: Json,
    registry: Registry,
    consent: Json | null,
    args: {
      ref: Json;
      sourceEpoch: number;
      revision: number;
      objectId: string;
      ownerEnvelopeFingerprint: string;
      content: Json;
    },
  ) {
    const permission = consent?.permissions.find(
      (p: Json) =>
        p.status === "active" && same(p.ref, args.ref) && p.sourceEpoch === args.sourceEpoch,
    );
    if (!permission) fail("resource_not_approved");
    const c = {
      ref: args.ref,
      sourceEpoch: args.sourceEpoch,
      sourceRevision: args.revision,
      permissionId: permission.permissionId,
      permissionEpoch: permission.permissionEpoch,
      ownerEnvelopeFingerprint: args.ownerEnvelopeFingerprint,
    };
    permissionFor(consent, c);
    validate("Digest", args.ownerEnvelopeFingerprint);
    identifier(args.objectId);
    const kind = {
      holdings: "holdings_snapshot",
      watchlist: "watchlist_evidence",
      channel_follows: "channel_follows_evidence",
    }[args.ref.kind as string];
    if (!kind) fail();
    const operationId = await op("resource_pub_", [
      identity.bindingFingerprint,
      args.ref,
      args.sourceEpoch,
      args.revision,
      permission.permissionId,
      permission.permissionEpoch,
      args.ownerEnvelopeFingerprint,
    ]);
    return this.publication(
      identity,
      registry,
      kind,
      args.objectId,
      args.revision,
      c,
      args.content,
      operationId,
    );
  }
  async task(args: {
    identityState: Json;
    resourceState: Json;
    receipts: Json[];
    authority: Json;
    metadata: Json;
    content: Json;
    resultPolicy: "none" | "owner_inbox";
    allowReassign: boolean;
  }) {
    const { identity, registry, consent } = await this.policy(
      args.identityState,
      args.resourceState,
      args.receipts,
    );
    return this._taskWithPolicy(identity, registry, consent, args);
  }
  private async _taskWithPolicy(
    identity: Json,
    registry: Registry,
    consent: Json | null,
    args: {
      authority: Json;
      metadata: Json;
      content: Json;
      resultPolicy: "none" | "owner_inbox";
      allowReassign: boolean;
    },
  ) {
    const meta = args.metadata;
    validate("TaskMetadata", meta);
    if (meta.status !== "active") fail("task_unavailable");
    if (!["none", "owner_inbox"].includes(args.resultPolicy)) fail();
    for (const b of meta.resourceBindings)
      if (
        !consent?.permissions.some(
          (p: Json) =>
            p.status === "active" && same(p.ref, b.ref) && p.sourceEpoch === b.sourceEpoch,
        )
      )
        fail("resource_not_approved");
    const a = args.authority;
    exact(a, ["contractVersion", "profile", "authority", "envelope"]);
    if (a.contractVersion !== CONTRACT || a.profile !== PROFILE) fail();
    let old: Json | null = null;
    if (a.authority) {
      const c = inspect(a.envelope).context;
      // Existing task assignment is Root-authenticated even when its previous Agent is inactive.
      await verify(a.envelope.proof, this.ctx.vault.rootJwk, "fv-control+jws");
      if (
        c.objectType !== "task" ||
        c.taskId !== meta.taskId ||
        c.ownerSubject !== identity.ownerSubject ||
        c.vaultId !== identity.vaultId ||
        c.rootKeyId !== identity.rootKeyId ||
        a.authority.fingerprint !== (await fingerprint(a.envelope.proof)) ||
        !same(a.authority.context, c) ||
        a.authority.publicationId !== c.stableOperationId ||
        inspect(a.envelope).payload.ciphertextDigest !== (await digest(a.envelope.jwe))
      )
        fail();
      const cp = registry.snapshots.get(c.registrySequence);
      if (!cp || cp.digest !== c.checkpointDigest) fail();
      if (c.connectionId !== identity.connectionId && !args.allowReassign)
        fail("replacement_review_required");
      if (c.taskVersion > meta.taskVersion) fail("version_conflict");
      old = a.authority;
      if (
        BINDING.every((k) => same(c[k], identity[k])) &&
        c.taskVersion === meta.taskVersion &&
        c.executionEpoch === meta.executionEpoch &&
        c.ownerTaskFingerprint === meta.envelopeFingerprint &&
        c.resultPolicy === args.resultPolicy &&
        same(c.resourceBindings, meta.resourceBindings)
      )
        return { kind: "no_change", authority: old };
    }
    const business = {
      taskId: meta.taskId,
      taskVersion: meta.taskVersion,
      executionEpoch: meta.executionEpoch,
      authorityId:
        old?.context.authorityId ??
        (await op("task_authority_", [identity.ownerSubject, identity.vaultId, meta.taskId])),
      authorityVersion: (old?.context.authorityVersion ?? 0) + 1,
      expectedAuthorityVersion: old?.context.authorityVersion ?? 0,
      expectedAuthorityDigest: old ? await digest(old) : null,
      resultPolicy: args.resultPolicy,
      ownerTaskFingerprint: meta.envelopeFingerprint,
      resourceBindings: meta.resourceBindings,
    };
    const operationId = await op("task_pub_", [
      identity.bindingFingerprint,
      meta.taskId,
      meta.taskVersion,
      meta.executionEpoch,
      meta.envelopeFingerprint,
      business.authorityVersion,
      args.resultPolicy,
    ]);
    return this.publication(
      identity,
      registry,
      "task",
      meta.taskId,
      meta.taskVersion,
      business,
      args.content,
      operationId,
    );
  }
  async batchTaskActivation(args: {
    state: Json;
    updateRules: boolean;
    setRules: Json | null;
    removeAssignments: Array<{ assignmentId: string; deleteServerSealedKeys: boolean }>;
    providers: Array<{
      provider: string;
      connectionId: string;
      clientId: string;
      identityState: Json;
      resourceState: Json;
      receipts: Json[];
      slot: Json;
      authority: Json;
      resourcesToApprove: Json[];
      resourceSources: Array<{
        ref: Json;
        sourceEpoch: number;
        revision: number;
        objectId: string;
        ownerEnvelopeFingerprint: string;
        content: Json;
      }>;
      taskMetadata: Json;
      taskContent: Json;
      resultPolicy: "none" | "owner_inbox";
      allowReassign: boolean;
      executionRoute?: string;
      modelId?: string | null;
      multiTrack?: boolean;
      includeModel?: boolean;
      serverSealedAgentKeysAction: "upsert" | "delete" | null;
      agentKeysPayload?: Json | null;
    }>;
  }) {
    const registry = await this.registry();
    let projectedState = await this.taskCenterState(args.state, registry);
    let setRules: { operationId: string; command: Json } | null = null;
    if (args.updateRules) {
      const rulesPacket = await this._taskCenterControlWithState(
        projectedState,
        "set_rules",
        args.setRules,
        registry,
      );
      setRules = { operationId: rulesPacket.operationId, command: rulesPacket.body.command };
      const rulePayload = parsed(bytes(rulesPacket.body.command.payload), true);
      const oldDef = projectedState.rules?.definition ?? null;
      projectedState = {
        ...projectedState,
        rules: {
          definition: {
            ownerSubject: this.ctx.ownerSubject,
            vaultId: this.ctx.vault.vaultId,
            taskId: projectedState.taskId,
            taskVersion: projectedState.taskVersion,
            executionEpoch: projectedState.executionEpoch,
            definitionVersion: (oldDef?.definitionVersion ?? 0) + 1,
            ruleVersion: (oldDef?.ruleVersion ?? 0) + 1,
            lifecycleEpoch: oldDef?.lifecycleEpoch ?? 1,
            status: oldDef?.status ?? "active",
            schedule: rulePayload.schedule,
          },
          control: rulesPacket.body.command,
          lifecycleControls: projectedState.rules?.lifecycleControls ?? [],
        },
      };
    }
    const removeAssignments: Array<{
      operationId: string;
      command: Json;
      deleteServerSealedKeys: boolean;
    }> = [];
    for (const removal of args.removeAssignments) {
      const rmPacket = await this._taskCenterControlWithState(
        projectedState,
        "remove_assignment",
        removal.assignmentId,
        registry,
      );
      removeAssignments.push({
        operationId: rmPacket.operationId,
        command: rmPacket.body.command,
        deleteServerSealedKeys: removal.deleteServerSealedKeys,
      });
      projectedState = {
        ...projectedState,
        assignments: projectedState.assignments.map((row: Json) =>
          row.assignment.assignmentId === removal.assignmentId
            ? {
                ...row,
                assignment: {
                  ...row.assignment,
                  assignmentVersion: row.assignment.assignmentVersion + 1,
                  status: "removed",
                },
                control: rmPacket.body.command,
              }
            : row,
        ),
      };
    }
    const providerEntries: Json[] = [];
    for (const entry of args.providers) {
      if (!ALL_PROVIDERS.includes(entry.provider as (typeof ALL_PROVIDERS)[number])) fail();
      if (!projectedState.rules?.definition) fail();
      if (
        !entry.slot?.currentCredential ||
        entry.slot.provider !== entry.provider ||
        entry.slot.currentCredential.connectionId !== entry.connectionId ||
        entry.slot.currentCredential.clientId !== entry.clientId
      )
        fail("connection_unavailable");
      const actorOwner = new PersistentOwner({
        ...this.ctx,
        actor: { connectionId: entry.connectionId, clientId: entry.clientId },
      });
      const {
        identity,
        registry: actorRegistry,
        consent,
      } = await actorOwner.policy(
        entry.identityState,
        entry.resourceState,
        entry.receipts,
        null,
        registry,
      );
      let activeConsent = consent;
      let resourceConsent: { operationId: string; command: Json } | null = null;
      if (entry.resourcesToApprove.length > 0) {
        const consentPacket: Json = await actorOwner._approveWithPolicy(
          identity,
          actorRegistry,
          activeConsent,
          entry.resourcesToApprove,
        );
        if (consentPacket.kind === "consent") {
          resourceConsent = {
            operationId: consentPacket.operationId,
            command: consentPacket.body.command,
          };
          activeConsent = consentPacket.expected;
        }
      }
      const publications: Json[] = [];
      for (const src of entry.resourceSources) {
        const pub = await actorOwner._resourceWithPolicy(
          identity,
          actorRegistry,
          activeConsent,
          src,
        );
        publications.push({
          kind: "resource",
          operationId: pub.operationId,
          carrier: pub.body.envelope,
          resolveResource: true,
        });
      }
      const taskPub: Json = await actorOwner._taskWithPolicy(
        identity,
        actorRegistry,
        activeConsent,
        {
          authority: entry.authority,
          metadata: entry.taskMetadata,
          content: entry.taskContent,
          resultPolicy: entry.resultPolicy,
          allowReassign: entry.allowReassign,
        },
      );
      let authorityFingerprint: string;
      if (taskPub.kind === "no_change") {
        authorityFingerprint = taskPub.authority.fingerprint;
      } else {
        publications.push({
          kind: "task",
          operationId: taskPub.operationId,
          carrier: taskPub.body.envelope,
          resolveResource: false,
        });
        authorityFingerprint = taskPub.fingerprint;
      }
      const existingRow = projectedState.assignments.find(
        (r: Json) => r.assignment.provider === entry.provider,
      )?.assignment;
      const desiredRoute = entry.executionRoute ?? "mcp";
      const currentRoute = existingRow?.executionRoute ?? "mcp";
      const desiredModel = entry.executionRoute === "api_key" ? (entry.modelId ?? null) : null;
      const currentModel = existingRow?.modelId ?? null;
      const def = projectedState.rules.definition;
      const unchangedAssignment = Boolean(
        existingRow &&
        existingRow.status === "active" &&
        existingRow.credential.connectionId === entry.connectionId &&
        ["taskVersion", "executionEpoch", "ruleVersion", "lifecycleEpoch"].every(
          (k) => existingRow[k] === def[k],
        ) &&
        existingRow.authorityFingerprint === authorityFingerprint &&
        Object.keys(entry.slot.currentCredential).every(
          (k) => existingRow.credential[k] === entry.slot.currentCredential[k],
        ) &&
        !(entry.multiTrack && currentRoute !== desiredRoute) &&
        !(entry.includeModel && currentModel !== desiredModel),
      );
      let setAssignment: { operationId: string; command: Json } | null = null;
      if (!unchangedAssignment) {
        const assignPacket = await this._taskCenterControlWithState(
          projectedState,
          "set_assignment",
          {
            slot: entry.slot,
            identityState: entry.identityState,
            authorityFingerprint,
            ...(entry.multiTrack ? { executionRoute: desiredRoute } : {}),
            ...(entry.includeModel ? { modelId: entry.modelId } : {}),
          },
          registry,
        );
        setAssignment = {
          operationId: assignPacket.operationId,
          command: assignPacket.body.command,
        };
      }
      let serverSealedAgentKeys: Json | null = null;
      if (entry.serverSealedAgentKeysAction === "delete") {
        serverSealedAgentKeys = { action: "delete" };
      } else if (entry.serverSealedAgentKeysAction === "upsert") {
        if (!entry.agentKeysPayload) fail("agent_keys_unavailable");
        const sealed = await this.buildServerSealedAgentKeys({
          provider: entry.provider,
          slot: entry.slot,
          agentKeysPayload: entry.agentKeysPayload,
        });
        serverSealedAgentKeys = {
          action: "upsert",
          envelope: sealed.envelope,
          serverWrappingKey: sealed.serverWrappingKey,
        };
      }
      providerEntries.push({
        provider: entry.provider,
        connectionId: entry.connectionId,
        resourceConsent,
        publications,
        setAssignment,
        serverSealedAgentKeys,
      });
    }
    const body = {
      contractVersion: CONTRACT,
      profile: TASK_CENTER_BATCH_ACTIVATION_PROFILE,
      setRules,
      removeAssignments,
      providers: providerEntries,
    };
    return {
      operationId: randomId("batch_"),
      body: validateBatchActivationRequest(body),
    };
  }
  async publicationReceipt(packet: Json, receipt: Json) {
    const hasEnvelope = Object.hasOwn(receipt, "envelope");
    exact(receipt, [
      "contractVersion",
      "profile",
      "publicationId",
      "fingerprint",
      "context",
      ...(hasEnvelope ? ["envelope"] : []),
    ]);
    if (
      receipt.contractVersion !== CONTRACT ||
      receipt.profile !== PROFILE ||
      receipt.publicationId !== packet.operationId
    )
      fail();
    if (hasEnvelope) {
      const c = inspect(receipt.envelope).context;
      const omit = new Set([
        "issuedAt",
        "registrySequence",
        "checkpointDigest",
        "keyEpoch",
        "recipients",
      ]);
      const logical = (context: Json) =>
        Object.fromEntries(Object.entries(context).filter(([key]) => !omit.has(key)));
      if (
        !same(logical(c), logical(packet.context)) ||
        !same(c, receipt.context) ||
        c.issuedAt > this.ctx.now()
      )
        fail();
      const registry = await this.registry(this.through(c.registrySequence), c.issuedAt);
      const verified = await verifyEnvelope(receipt.envelope, {
        registry,
        identity: packet.identity,
        expected: c,
        now: c.issuedAt,
        purpose: "owner_history",
      });
      if (verified.fingerprint !== receipt.fingerprint) fail();
    } else if (receipt.fingerprint !== packet.fingerprint || !same(receipt.context, packet.context))
      fail();
    return { operationId: packet.operationId };
  }
  async controlReceipt(packet: Json, receipt: Json): Promise<Json> {
    if (packet.kind === "credential" && packet.providerActivation) {
      const a = packet.providerActivation,
        c = a.body.command;
      exact(receipt, [
        "contractVersion",
        "profile",
        "slot",
        "operation",
        "credentialReceipt",
        "retainedSelections",
        "requiresFreshGrants",
      ]);
      const slot = receipt.slot,
        o = receipt.operation,
        ref = {
          connectionId: packet.connectionId,
          clientId: packet.identity.clientId,
          credentialGeneration: packet.expectedLease.generation,
          credentialFingerprint: packet.expectedLease.credentialFingerprint,
        };
      const scope = c.review;
      if (slot)
        exact(slot, [
          "contractVersion",
          "profile",
          "ownerSubject",
          "vaultId",
          "provider",
          "slotId",
          "slotVersion",
          "slotGeneration",
          "currentCredential",
          "lastCredential",
        ]);
      if (o)
        exact(o, [
          "contractVersion",
          "profile",
          "ownerSubject",
          "vaultId",
          "provider",
          "slotId",
          "stableOperationId",
          "operationFingerprint",
          "slotVersion",
          "slotGeneration",
          "currentCredentialFingerprint",
          "acceptedAt",
        ]);
      if (o) integer(o.acceptedAt, 0);
      if (
        receipt.contractVersion !== CONTRACT ||
        receipt.profile !== scope.profile ||
        receipt.requiresFreshGrants !== true ||
        !same(receipt.retainedSelections, []) ||
        !slot ||
        !o
      )
        fail();
      for (const k of [
        "contractVersion",
        "profile",
        "ownerSubject",
        "vaultId",
        "provider",
        "slotId",
      ])
        if (slot[k] !== scope[k] || o[k] !== scope[k]) fail();
      if (
        slot.slotVersion !== a.expectedVersion ||
        slot.slotGeneration !== a.expectedGeneration ||
        !same(slot.currentCredential, ref) ||
        !same(slot.lastCredential, ref) ||
        o.stableOperationId !== packet.operationId ||
        o.operationFingerprint !== (await fingerprint(c.approval)) ||
        o.slotVersion !== slot.slotVersion ||
        o.slotGeneration !== slot.slotGeneration ||
        o.currentCredentialFingerprint !== ref.credentialFingerprint
      )
        fail();
      return this.controlReceipt(
        { ...packet, providerActivation: undefined },
        receipt.credentialReceipt,
      );
    }
    if (packet.kind === "credential") {
      exact(receipt, [
        "contractVersion",
        "profile",
        "operationId",
        "fingerprint",
        "identity",
        "binding",
        "lease",
        "approval",
      ]);
      if (
        receipt.contractVersion !== CONTRACT ||
        receipt.profile !== "folioview.agent-credential.v1" ||
        receipt.operationId !== packet.operationId ||
        receipt.fingerprint !== (await fingerprint(packet.body.command.approval)) ||
        !same(receipt.identity, packet.identity) ||
        !same(receipt.binding, packet.body.command.binding) ||
        !same(receipt.approval, packet.body.command.approval) ||
        !same(receipt.lease, packet.expectedLease)
      )
        fail();
      return { operationId: packet.operationId };
    }
    if (
      receipt.contractVersion !== CONTRACT ||
      receipt.operationId !== packet.operationId ||
      receipt.fingerprint !== (await fingerprint(packet.body.command))
    )
      fail();
    if (packet.kind === "identity") {
      if (receipt.profile !== AGENT || !same(receipt.identity, packet.identity)) fail();
    } else if (
      receipt.profile !== CONSENT_PROFILE ||
      !same(receipt.consent, packet.expected) ||
      receipt.priorDigest !== parsed(bytes(packet.body.command.payload), true).expectedConsentDigest
    )
      fail();
    return { operationId: packet.operationId };
  }
  async plan(args: { state: Json; identityState: Json; taskId: string; hubOrigin: string }) {
    const s = args.state;
    exact(s, [
      "contractVersion",
      "profile",
      "taskId",
      "connectionId",
      "version",
      "desired",
      "reported",
      "reportedEvidence",
      "observed",
      "nativeScheduleAttested",
      "parentRevoked",
    ]);
    identifier(args.taskId);
    if (
      !this.ctx.actor ||
      s.contractVersion !== CONTRACT ||
      s.profile !== "folioview.persistent-native-plan.v1" ||
      s.taskId !== args.taskId ||
      s.connectionId !== this.ctx.actor.connectionId ||
      s.nativeScheduleAttested !== false ||
      !Number.isSafeInteger(s.version) ||
      s.version < 0 ||
      typeof s.parentRevoked !== "boolean" ||
      (s.reported === null) !== (s.version === 0) ||
      (args.hubOrigin !== "https://mcp.foliocrew.app" &&
        !/^https:\/\/agent-hub-api-[0-9]{1,20}\.[a-z]+(?:-[a-z0-9]+)+[0-9]\.run\.app$/.test(
          args.hubOrigin,
        ))
    )
      fail("invalid_plan_observation");
    if (s.reported) {
      const r = s.reported,
        e = s.reportedEvidence;
      exact(r, [
        "contractVersion",
        "profile",
        "connectionId",
        "taskId",
        "operationId",
        "version",
        "requestDigest",
        "taskPublicationFingerprint",
        "provider",
        "planReferenceHash",
        "reportedStatus",
        "reportedAt",
        "receivedAt",
        "authority",
        "nativeScheduleAttested",
      ]);
      exact(e, ["request", "proof", "identity", "registrySequence", "checkpointDigest"]);
      if (
        r.contractVersion !== CONTRACT ||
        r.profile !== s.profile ||
        r.connectionId !== s.connectionId ||
        r.taskId !== args.taskId ||
        r.version !== s.version ||
        r.authority !== "agent_statement" ||
        r.nativeScheduleAttested !== false ||
        !["enabled", "paused", "removed", "unconfirmed"].includes(r.reportedStatus) ||
        !ALL_PROVIDERS.includes(r.provider) ||
        !Number.isSafeInteger(r.receivedAt) ||
        r.receivedAt < 0 ||
        r.receivedAt > this.ctx.now() ||
        !Number.isSafeInteger(e.registrySequence) ||
        e.registrySequence < 1 ||
        e.registrySequence > this.ctx.vault.registryHistory.length
      )
        fail("invalid_plan_observation");
      const registry = await this.registry(this.through(e.registrySequence), r.receivedAt);
      if (registry.current.digest !== e.checkpointDigest) fail();
      validate("PersistentAgentIdentity", e.identity);
      if (
        e.identity.connectionId !== this.ctx.actor.connectionId ||
        e.identity.clientId !== this.ctx.actor.clientId ||
        e.identity.ownerSubject !== this.ctx.ownerSubject ||
        e.identity.vaultId !== this.ctx.vault.vaultId ||
        e.identity.rootKeyId !== this.ctx.vault.rootKeyId
      )
        fail();
      const signed = parsed(bytes(e.proof.payload), true);
      await registry.binding(args.identityState.binding, e.identity, e.identity, signed.issuedAt);
      const key = registry.cert(
        e.identity.agentSigningKeyId,
        "agent_sig",
        e.identity.connectionId,
        signed.issuedAt,
        e.registrySequence,
      );
      const proof = await verify(e.proof, key.publicJwk, "fv-control+jws");
      validate("PersistentAgentRequestPayload", proof);
      matchBinding(proof, e.identity);
      exact(e.request, [
        "taskId",
        "taskPublicationFingerprint",
        "operationId",
        "expectedVersion",
        "provider",
        "planReferenceHash",
        "reportedStatus",
        "reportedAt",
      ]);
      for (const k of [
        "taskId",
        "taskPublicationFingerprint",
        "operationId",
        "provider",
        "planReferenceHash",
        "reportedStatus",
        "reportedAt",
      ])
        if (!same(e.request[k], r[k])) fail();
      validate("Digest", r.taskPublicationFingerprint);
      validate("Digest", r.requestDigest);
      validate("OperationIdentifier", r.operationId);
      if (r.planReferenceHash !== null) validate("Digest", r.planReferenceHash);
      if (
        !Number.isSafeInteger(r.reportedAt) ||
        r.reportedAt < 0 ||
        r.reportedAt > r.receivedAt + 2 ||
        (["enabled", "paused"].includes(r.reportedStatus) && r.planReferenceHash === null) ||
        proof.path !==
          `/agent/v3/persistent/owners/${e.identity.ownerSubject}/vaults/${e.identity.vaultId}/connections/${e.identity.connectionId}/plans/report` ||
        proof.audience !== args.hubOrigin ||
        proof.method !== "POST" ||
        proof.bodyDigest !== (await digest(e.request)) ||
        proof.bodyDigest !== r.requestDigest ||
        proof.issuedAt > r.receivedAt ||
        proof.expiresAt <= r.receivedAt ||
        e.request.expectedVersion + 1 !== s.version
      )
        fail("invalid_plan_observation");
    } else if (s.reportedEvidence !== null) fail();
    if (s.desired !== null) {
      exact(s.desired, ["taskPublicationFingerprint", "taskVersion", "executionEpoch"]);
      validate("Digest", s.desired.taskPublicationFingerprint);
      integer(s.desired.taskVersion, 1);
      integer(s.desired.executionEpoch, 1);
    }
    if (s.observed !== null) {
      const o = s.observed;
      exact(o, [
        "source",
        "runId",
        "triggerId",
        "taskPublicationFingerprint",
        "runCreatedAt",
        "resultId",
        "receivedAt",
        "nativeScheduleAttested",
      ]);
      identifier(o.runId);
      validate("OperationIdentifier", o.triggerId);
      validate("Digest", o.taskPublicationFingerprint);
      integer(o.runCreatedAt, 0);
      if (
        o.nativeScheduleAttested !== false ||
        (o.resultId === null
          ? o.source !== "hub_run_receipt" || o.receivedAt !== null
          : o.source !== "hub_result_receipt" ||
            !Number.isSafeInteger(o.receivedAt) ||
            o.receivedAt < o.runCreatedAt)
      )
        fail();
      if (o.resultId !== null) identifier(o.resultId);
    }
    return copy(s);
  }
  async result(args: { record: Json; resultId: string }) {
    exact(args, ["record", "resultId"]);
    identifier(args.resultId);
    const { record } = args;
    exact(record, [
      "contractVersion",
      "profile",
      "metadata",
      "receipt",
      "envelope",
      "manifest",
      "manifestFingerprint",
      "identity",
      "binding",
      "rootJwk",
      "registryHistory",
    ]);
    const v = this.ctx.vault;
    if (
      record.contractVersion !== CONTRACT ||
      record.profile !== PROFILE ||
      !same(record.rootJwk, v.rootJwk)
    )
      fail();
    const { context: c } = inspect(record.envelope),
      receipt = record.receipt,
      m = record.manifest;
    if (
      c.objectId !== args.resultId ||
      record.metadata.resultId !== args.resultId ||
      c.objectType !== "result_revision" ||
      c.ownerSubject !== this.ctx.ownerSubject ||
      c.vaultId !== v.vaultId ||
      c.rootKeyId !== v.rootKeyId ||
      !Number.isSafeInteger(receipt.receivedAt) ||
      receipt.receivedAt < c.issuedAt ||
      receipt.receivedAt > this.ctx.now()
    )
      fail();
    // Select an issuance snapshot from the already verified owner's current Root chain.
    const prefix = this.through(c.registrySequence);
    let history: RegistryBundle[];
    try {
      history = decodeTransportHistory<RegistryBundle>(record.registryHistory);
    } catch {
      fail();
    }
    if (!Array.isArray(history) || !same(history.slice(0, prefix.length), prefix)) fail();
    const registry = await this.registry(prefix, receipt.receivedAt);
    await registry.binding(record.binding, record.identity, record.identity, c.issuedAt);
    matchBinding(c, record.identity);
    matchBinding(m, record.identity);
    validate("PersistentRunManifest", m);
    if (
      m.runId !== "prun_" + (await digest([m.ownerSubject, m.vaultId, m.taskId, m.triggerId])) ||
      m.createdAt > c.issuedAt ||
      c.issuedAt >= m.expiresAt ||
      m.expiresAt > m.createdAt + 7200 ||
      record.manifestFingerprint !== (await digest(m)) ||
      c.manifestFingerprint !== record.manifestFingerprint ||
      m.resultPolicy !== "owner_inbox" ||
      c.objectId !== "presult_" + (await digest([c.ownerSubject, c.vaultId, c.runId]))
    )
      fail();
    for (const k of [
      "runId",
      "taskId",
      "taskVersion",
      "executionEpoch",
      "authorityId",
      "authorityVersion",
    ])
      if (!same(c[k], m[k])) fail();
    for (const [k, value] of Object.entries({
      contractVersion: CONTRACT,
      profile: PROFILE,
      resultId: c.objectId,
      runId: c.runId,
      taskId: c.taskId,
      connectionId: c.connectionId,
      revision: 1,
      publicationId: c.stableOperationId,
      fingerprint: await fingerprint(record.envelope.proof),
      manifestFingerprint: c.manifestFingerprint,
    }))
      if (receipt[k] !== value) fail();
    if (
      record.metadata.resultId !== c.objectId ||
      record.metadata.runId !== c.runId ||
      record.metadata.taskId !== c.taskId ||
      record.metadata.connectionId !== c.connectionId ||
      record.metadata.receivedAt !== receipt.receivedAt
    )
      fail();
    await verifyEnvelope(record.envelope, {
      registry,
      identity: record.identity,
      expected: { ...c, manifestFingerprint: record.manifestFingerprint },
      now: receipt.receivedAt,
      purpose: "owner_history",
    });
    return open(record.envelope, await this.ctx.reader(c.recipients.map((r: Json) => r.keyId)), c);
  }
  private async buildSlotActivation(args: {
    provider: string;
    connectionId: string;
    clientId: string;
    audience: string;
    currentSlot: Json | null;
    retirementCandidates: Json[];
    opPrefix: string;
  }) {
    const provider = args.provider;
    if (!ALL_PROVIDERS.includes(provider as (typeof ALL_PROVIDERS)[number]))
      fail("review_required");
    identifier(args.connectionId);
    identifier(args.clientId);
    if (typeof args.audience !== "string" || !args.audience) fail("invalid_data");
    if (!Array.isArray(args.retirementCandidates) || args.retirementCandidates.length > 32) fail();
    const slotId = await providerSlotId(this.ctx.ownerSubject, provider);
    const scope = {
      contractVersion: CONTRACT,
      profile: "folioview.provider-connection-slot.v1",
      ownerSubject: this.ctx.ownerSubject,
      vaultId: this.ctx.vault.vaultId,
      provider,
      slotId,
    };
    const slot = args.currentSlot;
    if (slot) {
      exact(slot, [
        ...Object.keys(scope),
        "slotVersion",
        "slotGeneration",
        "currentCredential",
        "lastCredential",
      ]);
      if (Object.keys(scope).some((k) => !same(slot[k], (scope as Json)[k]))) fail();
      integer(slot.slotVersion, 1);
      integer(slot.slotGeneration, 1);
    }
    const candidates = [...args.retirementCandidates].sort((a, b) =>
      String(a.connectionId) < String(b.connectionId) ? -1 : 1,
    );
    for (const r of candidates) {
      exact(r, ["connectionId", "clientId", "credentialGeneration", "credentialFingerprint"]);
      validate("Identifier", r.connectionId);
      validate("Identifier", r.clientId);
      integer(r.credentialGeneration, 1);
      validate("Digest", r.credentialFingerprint);
    }
    const ids = candidates.map((r) => r.connectionId);
    if (new Set(ids).size !== ids.length) fail();
    const setupIntentId = randomId("setup_");
    const agentId = randomId("agent_");
    const sigPair = await generateAgentKeyPair(true);
    const encPair = await generateAgentKeyPair(false);
    const prepared = await this.certifyAgent(
      {
        connectionId: args.connectionId,
        clientId: args.clientId,
        agentId,
        intentId: setupIntentId,
        signingPublicJwk: sigPair.publicJwk,
        encryptionPublicJwk: encPair.publicJwk,
      },
      { orchestrate: true },
    );
    const binding = prepared.body.command;
    const accepted = await this.registry(
      prepared.registryUpdate
        ? [...this.ctx.vault.registryHistory, prepared.registryUpdate.registryBundle]
        : this.ctx.vault.registryHistory,
    );
    const bindingPayload = parsed(bytes(binding.payload), true);
    const operationId = await op(args.opPrefix, [
      this.ctx.ownerSubject,
      this.ctx.vault.vaultId,
      provider,
      args.connectionId,
      setupIntentId,
    ]);
    const credPayload = {
      ...bindingPayload,
      profile: "folioview.agent-credential.v1",
      artifactType: "agent_credential_approve",
      bindingFingerprint: prepared.identity.bindingFingerprint,
      generation: 1,
      previousCredentialFingerprint: null,
      setupIntentId,
      stableOperationId: operationId,
      audience: args.audience,
      expiresAt: bindingPayload.issuedAt + DEFAULT_CREDENTIAL_SECONDS,
    };
    const { sig, enc } = accepted.agent(prepared.identity, this.ctx.now());
    credPayload.expiresAt = Math.min(credPayload.expiresAt, sig.expiresAt, enc.expiresAt);
    const credApproval = await sign(
      credPayload,
      this.ctx.deviceSigningKey,
      this.ctx.deviceSigningKeyId,
      "fv-control+jws",
    );
    const lease = await approveCredential(credApproval, {
      registry: accepted,
      identity: prepared.identity,
      currentLease: null,
      setupIntentId,
      audience: args.audience,
      now: this.ctx.now(),
    });
    const review = { ...scope, retiredCredentials: copy(candidates), tasks: [] };
    const slotControl = {
      ...scope,
      artifactType: "provider_connection_update",
      action: "activate",
      rootKeyId: this.ctx.vault.rootKeyId,
      expectedSlotVersion: slot?.slotVersion ?? 0,
      expectedSlotGeneration: slot?.slotGeneration ?? 0,
      previousCredentialFingerprint: slot?.lastCredential.credentialFingerprint ?? null,
      candidateCredentialFingerprint: lease.credentialFingerprint,
      reviewDigest: await digest(review),
      setupIntentId,
      deviceSigningKeyId: this.ctx.deviceSigningKeyId,
      stableOperationId: operationId,
      registrySequence: accepted.sequence,
      checkpointDigest: accepted.current.digest,
      keyEpoch: accepted.current.keyEpoch,
      issuedAt: this.ctx.now(),
    };
    const slotApproval = await sign(
      slotControl,
      this.ctx.deviceSigningKey,
      this.ctx.deviceSigningKeyId,
      "fv-control+jws",
    );
    return {
      slotCommand: {
        approval: slotApproval,
        review,
        credential: { binding, approval: credApproval },
      },
      operationId,
      registryUpdate: prepared.registryUpdate,
      accepted,
      identity: prepared.identity,
      lease,
      sigPair,
      encPair,
    };
  }
  async directProviderSlotEnrollment(args: Json) {
    return (await this.directProviderSlotEnrollmentWithKeys(args)).result;
  }
  async directProviderSlotEnrollmentWithKeys(args: Json) {
    exact(args, ["provider", "hubOrigin", "providerState"]);
    const state = args.providerState;
    if (
      !state ||
      state.contractVersion !== CONTRACT ||
      state.profile !== "folioview.provider-connection-slot.v1" ||
      state.requiresFreshGrants !== true ||
      !Array.isArray(state.legacyBlockers) ||
      state.legacyBlockers.length ||
      !Array.isArray(state.retirementCandidates)
    )
      fail("review_required");
    const connectionId = randomId("conn_");
    const activation = await this.buildSlotActivation({
      provider: args.provider,
      connectionId,
      clientId: `direct_${args.provider}`,
      audience: args.hubOrigin,
      currentSlot: state.slot ?? null,
      retirementCandidates: state.retirementCandidates,
      opPrefix: "direct_slot_",
    });
    const slotId = await providerSlotId(this.ctx.ownerSubject, args.provider);
    return {
      result: {
        registryUpdate: activation.registryUpdate,
        operationId: activation.operationId,
        body: {
          contractVersion: CONTRACT,
          command: activation.slotCommand,
        },
      },
      agentKeysPayload: {
        privateSchemaVersion: 1,
        provider: args.provider,
        slotId,
        connectionId,
        credentialFingerprint: activation.lease.credentialFingerprint,
        agentSigningKeyId: activation.sigPair.kid,
        agentEncryptionKeyId: activation.encPair.kid,
        agentSigningPrivateJwk: activation.sigPair.privateJwk,
        agentEncryptionPrivateJwk: activation.encPair.privateJwk,
      },
    };
  }
  async mcpV4Authorization(args: Json) {
    return (await this.mcpV4AuthorizationWithKeys(args)).result;
  }
  async mcpV4AuthorizationWithKeys(args: Json) {
    exact(args, [
      "pending",
      ...(Object.hasOwn(args ?? {}, "consentSources") ? ["consentSources"] : []),
    ]);
    const p = args.pending;
    if (!p || !ALL_PROVIDERS.includes(p.provider) || !Array.isArray(p.retirementCandidates))
      fail("review_required");
    const activation = await this.buildSlotActivation({
      provider: p.provider,
      connectionId: p.connectionId,
      clientId: p.clientId,
      audience: p.audience,
      currentSlot: p.currentSlot ?? null,
      retirementCandidates: p.retirementCandidates,
      opPrefix: "mcpv4_slot_",
    });
    const tokenKeyBytes = crypto.getRandomValues(new Uint8Array(32));
    const agentKeyBundle = {
      privateSchemaVersion: 1,
      agentSigningKeyId: activation.sigPair.kid,
      agentEncryptionKeyId: activation.encPair.kid,
      agentSigningPrivateJwk: activation.sigPair.privateJwk,
      agentEncryptionPrivateJwk: activation.encPair.privateJwk,
    };
    const tokenSealedAgentKeys = await sealTokenAgentKeys(agentKeyBundle, {
      wrappingKey: tokenKeyBytes,
      ownerSubject: this.ctx.ownerSubject,
      vaultId: this.ctx.vault.vaultId,
      connectionId: p.connectionId,
      credentialFingerprint: activation.lease.credentialFingerprint,
    });
    let resourceConsent: Json | undefined;
    if (Array.isArray(args.consentSources) && args.consentSources.length > 0) {
      if (args.consentSources.length > 10) fail();
      const proposals = args.consentSources.map((source: Json) => ({
        ref: source.ref,
        sourceEpoch: source.sourceEpoch,
        fromRevision: source.revision,
        versionPolicy: "current_and_future",
        selectedHistory: [],
        expectedPermissionEpoch: 0,
      }));
      const consentOpId = await op("consent_op_", [
        activation.identity.bindingFingerprint,
        0,
        proposals,
      ]);
      const consentPayload = {
        contractVersion: CONTRACT,
        profile: CONSENT_PROFILE,
        ...Object.fromEntries(BINDING.map((k) => [k, (activation.identity as Json)[k]])),
        artifactType: "persistent_resource_approval",
        consentId: await op("consent_", [
          this.ctx.ownerSubject,
          this.ctx.vault.vaultId,
          p.connectionId,
        ]),
        purpose: "analysis",
        authorKeyId: this.ctx.vault.rootKeyId,
        stableOperationId: consentOpId,
        expectedVersion: 0,
        expectedConsentDigest: null,
        issuedAt: this.ctx.now(),
        registrySequence: activation.accepted.sequence,
        checkpointDigest: activation.accepted.current.digest,
        keyEpoch: activation.accepted.current.keyEpoch,
        resources: proposals,
      };
      validate("PersistentResourceApprovalPayload", consentPayload);
      resourceConsent = {
        command: await sign(
          consentPayload,
          this.ctx.root,
          this.ctx.vault.rootKeyId,
          "fv-control+jws",
        ),
        operationId: consentOpId,
      };
    }
    const slotId = await providerSlotId(this.ctx.ownerSubject, p.provider);
    return {
      result: {
        registryUpdate: activation.registryUpdate,
        operationId: activation.operationId,
        payload: {
          vaultId: this.ctx.vault.vaultId,
          slotCommand: activation.slotCommand,
          tokenSealedAgentKeys,
          tokenKey: b64url(tokenKeyBytes),
          ...(resourceConsent ? { resourceConsent } : {}),
        },
      },
      agentKeysPayload: {
        ...agentKeyBundle,
        provider: p.provider,
        slotId,
        connectionId: p.connectionId,
        credentialFingerprint: activation.lease.credentialFingerprint,
      },
    };
  }
  async buildServerSealedAgentKeys(args: { provider: string; slot: Json; agentKeysPayload: Json }) {
    exact(args, ["provider", "slot", "agentKeysPayload"]);
    const provider = args.provider;
    if (!ALL_PROVIDERS.includes(provider as (typeof ALL_PROVIDERS)[number])) fail();
    const slot = args.slot;
    const current = slot?.currentCredential;
    const keys = args.agentKeysPayload;
    if (
      !slot ||
      !current ||
      slot.provider !== provider ||
      slot.ownerSubject !== this.ctx.ownerSubject ||
      slot.vaultId !== this.ctx.vault.vaultId ||
      keys?.provider !== provider ||
      keys.slotId !== slot.slotId ||
      keys.connectionId !== current.connectionId ||
      keys.credentialFingerprint !== current.credentialFingerprint
    )
      fail("agent_keys_unavailable");
    const wrappingKey = crypto.getRandomValues(new Uint8Array(32));
    const envelope = await sealServerAgentKeys(
      {
        privateSchemaVersion: 1,
        agentSigningKeyId: keys.agentSigningKeyId,
        agentEncryptionKeyId: keys.agentEncryptionKeyId,
        agentSigningPrivateJwk: keys.agentSigningPrivateJwk,
        agentEncryptionPrivateJwk: keys.agentEncryptionPrivateJwk,
      },
      {
        wrappingKey,
        ownerSubject: this.ctx.ownerSubject,
        vaultId: this.ctx.vault.vaultId,
        provider,
        slotId: slot.slotId,
        credentialFingerprint: current.credentialFingerprint,
      },
    );
    return {
      contractVersion: CONTRACT,
      envelope,
      serverWrappingKey: b64url(wrappingKey),
    };
  }
  async prepareLocalReportImport(args: { task: Json; title: string; markdown: string }) {
    exact(args, ["task", "title", "markdown"]);
    const { task, title, markdown } = args;
    if (
      !task ||
      typeof task !== "object" ||
      typeof title !== "string" ||
      typeof markdown !== "string"
    )
      fail("invalid_data");
    identifier(task.taskId);
    integer(task.taskVersion, 1);
    integer(task.executionEpoch, 1);
    if (task.vaultId && task.vaultId !== this.ctx.vault.vaultId) fail("binding_mismatch");
    const cleanText = markdown.trim();
    if (!cleanText || cleanText.length > 100_000) fail("invalid_data");
    const sections: { sectionId: string; markdown: string }[] = [];
    for (let i = 0; i < cleanText.length && sections.length < 8; i += 16000) {
      sections.push({
        sectionId: `section_${sections.length + 1}`,
        markdown: cleanText.slice(i, i + 16000),
      });
    }
    const cleanTitle = title.trim().slice(0, 160) || "ChatGPT Analysis Report";
    const firstLine =
      cleanText
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find(Boolean) ?? cleanTitle;
    const summary =
      firstLine
        .replace(/^#+\s*/, "")
        .trim()
        .slice(0, 600) || cleanTitle;
    const payload = {
      title: cleanTitle,
      summary,
      sections,
      citations: [],
      limitations: ["Imported locally from ChatGPT Free ($0)."],
    };
    resultContent(payload, { sections: payload.sections });
    const registry = await this.registry();
    const now = this.ctx.now();
    const recipients: { keyId: string; role: string }[] = [];
    const recipientPublicKeys: Record<string, Json> = {};
    for (const kid of [...registry.current.keys.keys()].sort()) {
      const c = registry.current.keys.get(kid)!;
      if (c.connectionId !== null || !["device_enc", "recovery_enc"].includes(c.role)) continue;
      try {
        const verified = registry.cert(kid, c.role, null, now);
        recipients.push({ keyId: verified.keyId, role: verified.role });
        recipientPublicKeys[verified.keyId] = verified.publicJwk;
      } catch {
        /* Skip expired or revoked recipient certificates. */
      }
    }
    if (
      !recipients.some((r) => r.role === "device_enc") ||
      !recipients.some((r) => r.role === "recovery_enc") ||
      recipients.length < 2 ||
      recipients.length > 8
    )
      fail("missing_key");
    const stableOperationId = randomId("local_imp_");
    const objectId = await localImportResultId(
      this.ctx.ownerSubject,
      this.ctx.vault.vaultId,
      task.taskId,
      stableOperationId,
    );
    const context = {
      contractVersion: CONTRACT,
      profile: LOCAL_REPORT_IMPORT_PROFILE,
      objectType: "result_revision",
      purpose: "local_report_import",
      provider: LOCAL_REPORT_IMPORT_PROVIDER,
      triggerKind: LOCAL_REPORT_IMPORT_TRIGGER_KIND,
      ownerSubject: this.ctx.ownerSubject,
      vaultId: this.ctx.vault.vaultId,
      taskId: task.taskId,
      taskVersion: task.taskVersion,
      executionEpoch: task.executionEpoch,
      objectId,
      revision: 1,
      expectedRevision: 0,
      rootKeyId: this.ctx.vault.rootKeyId,
      deviceSigningKeyId: this.ctx.deviceSigningKeyId,
      registrySequence: registry.sequence,
      checkpointDigest: registry.current.digest,
      keyEpoch: registry.current.keyEpoch,
      stableOperationId,
      issuedAt: now,
      recipients,
    };
    const envelope = await sealLocalReportImport(
      payload,
      context,
      recipientPublicKeys,
      this.ctx.deviceSigningKey,
    );
    return {
      operationId: stableOperationId,
      resultId: objectId,
      body: {
        contractVersion: CONTRACT,
        envelope,
      },
    };
  }
  async openLocalReportImportResult(args: { record: Json; resultId: string }) {
    exact(args, ["record", "resultId"]);
    identifier(args.resultId);
    const { record } = args;
    exact(record, [
      "contractVersion",
      "profile",
      "metadata",
      "receipt",
      "attribution",
      "envelope",
      "rootJwk",
      "registryHistory",
    ]);
    const v = this.ctx.vault;
    if (
      record.contractVersion !== CONTRACT ||
      record.profile !== LOCAL_REPORT_IMPORT_PROFILE ||
      !same(record.rootJwk, v.rootJwk)
    )
      fail();
    const { context: c } = await inspectLocalReportImportCarrier(record.envelope);
    const receipt = record.receipt;
    if (
      c.objectId !== args.resultId ||
      record.metadata.resultId !== args.resultId ||
      receipt.resultId !== args.resultId ||
      c.ownerSubject !== this.ctx.ownerSubject ||
      c.vaultId !== v.vaultId ||
      c.taskId !== record.metadata.taskId ||
      !Number.isSafeInteger(receipt.receivedAt) ||
      receipt.receivedAt < c.issuedAt ||
      receipt.receivedAt > this.ctx.now()
    )
      fail();
    const prefix = this.through(c.registrySequence);
    if (
      !Array.isArray(record.registryHistory) ||
      !same(record.registryHistory.slice(0, prefix.length), prefix)
    )
      fail();
    const registry = await this.registry(prefix, receipt.receivedAt);
    const verified = await verifyLocalReportImportCarrier(record.envelope, {
      registry,
      expected: {
        ownerSubject: this.ctx.ownerSubject,
        vaultId: v.vaultId,
        taskId: c.taskId,
        taskVersion: c.taskVersion,
        executionEpoch: c.executionEpoch,
        recipientKeyIds: c.recipients.map((r: Json) => r.keyId),
      },
      now: receipt.receivedAt,
      purpose: "owner_history",
    });
    if (
      verified.fingerprint !== receipt.fingerprint ||
      record.metadata.receivedAt !== receipt.receivedAt
    )
      fail();
    const key = await this.ctx.reader(c.recipients.map((r: Json) => r.keyId));
    return openLocalReportImport(record.envelope, key, c);
  }
  async openOrchestratedTaskCarrier(
    item: Json,
    decryptJwe: (
      jwe: Json,
      key: CryptoKey,
      options: { keyManagementAlgorithms: string[]; contentEncryptionAlgorithms: string[] },
    ) => Promise<{
      plaintext: Uint8Array;
      protectedHeader?: Json;
      additionalAuthenticatedData?: Uint8Array;
    }>,
  ): Promise<Json> {
    if (!item || typeof item !== "object" || !item.carrier || typeof item.carrier !== "object")
      fail("invalid_data");
    const { proof, jwe, context: c } = item.carrier;
    if (!proof || !jwe || !c || typeof c !== "object") fail("invalid_data");
    exact(c, [
      "ownerSubject",
      "vaultId",
      "taskId",
      "taskVersion",
      "executionEpoch",
      "callerConnectionId",
      "issuedAt",
      "recipients",
    ]);
    validate("Identifier", c.taskId);
    validate("Identifier", c.callerConnectionId);
    integer(c.taskVersion, 1);
    integer(c.executionEpoch, 1);
    integer(c.issuedAt, 1);
    if (
      c.ownerSubject !== this.ctx.ownerSubject ||
      c.vaultId !== this.ctx.vault.vaultId ||
      c.taskId !== item.taskId ||
      c.taskVersion !== item.taskVersion ||
      c.executionEpoch !== item.executionEpoch ||
      !Array.isArray(c.recipients) ||
      !c.recipients.length ||
      !c.recipients.every((k: unknown) => typeof k === "string" && k.length > 0)
    )
      fail();
    const proofHeader = parsed(bytes(proof.protected));
    const proofPayload = parsed(bytes(proof.payload), true);
    exact(proofPayload, [
      "contractVersion",
      "profile",
      "artifactType",
      "context",
      "ciphertextDigest",
    ]);
    if (
      typeof proofHeader?.kid !== "string" ||
      !proofHeader.kid ||
      proofPayload.contractVersion !== CONTRACT ||
      proofPayload.profile !== "folioview.task-center.v1" ||
      proofPayload.artifactType !== "agent_orchestrated_task" ||
      !same(proofPayload.context, c) ||
      proofPayload.ciphertextDigest !== (await digest(jwe))
    )
      fail();
    const registry = await this.registry();
    const cert = registry.cert(proofHeader.kid, "agent_sig", c.callerConnectionId, c.issuedAt);
    if (!cert.capabilities.includes("task_orchestrate")) fail();
    await verify(proof, cert.publicJwk, "fv-control+jws");
    const key = await this.ctx.reader(c.recipients);
    let plaintext: Uint8Array | undefined;
    try {
      const opened = await decryptJwe(jwe, key, {
        keyManagementAlgorithms: ["ECDH-ES+A256KW"],
        contentEncryptionAlgorithms: ["A256GCM"],
      });
      plaintext = opened.plaintext;
      const hdr = opened.protectedHeader;
      const validHeader =
        hdr &&
        hdr.alg === "ECDH-ES+A256KW" &&
        hdr.enc === "A256GCM" &&
        hdr.typ === "fv-mcp-v4-task+jwe" &&
        hdr.cty === "application/json" &&
        Object.keys(hdr).every((k) => ["alg", "enc", "typ", "cty", "epk"].includes(k));
      if (
        !validHeader ||
        !same(Array.from(opened.additionalAuthenticatedData ?? []), Array.from(canonical(c)))
      )
        fail();
      return parsed(plaintext);
    } catch (error) {
      if (error instanceof VaultError) throw error;
      throw new VaultError("decryption_failed");
    } finally {
      plaintext?.fill(0);
    }
  }
}
