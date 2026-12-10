/** Owner orchestration: current permissions and task assignment never come from OAuth. */
import {
  readResourceCatalogue,
  readResourceWatchlist,
  readResourceWatchlistSnapshot,
  readChannelFollows,
} from "./resource-library";
import { taskMetadata, taskPage } from "./task-types";
import type {
  AgentPreparationSource,
  ChannelFollowsAgentSync,
  HoldingsAgentSync,
  ResourceBindingMetadata,
  TaskMetadata,
} from "./encrypted-types";
import {
  ALL_PROVIDERS,
  connectionSummary,
  type ExecutionRoute,
  type ProviderId,
} from "./connection-summary";
import type { HoldingsWorkspace } from "../components/useHoldingsWorkspace";
export const PERSISTENT_CONTRACT = "folioview.agent-workspace.v2.0";
export const DEFAULT_CONNECTION_SECONDS = 7776000;
export const TEMPORARY_CONNECTION_SECONDS = 900;
function credentialLifetime(packet: Json) {
  const seconds = Object.hasOwn(packet, "credentialLifetimeSeconds")
    ? packet.credentialLifetimeSeconds
    : DEFAULT_CONNECTION_SECONDS;
  if (![DEFAULT_CONNECTION_SECONDS, TEMPORARY_CONNECTION_SECONDS].includes(seconds))
    fail("verification_failed");
  return seconds as number;
}
type Json = Record<string, any>;
export type SavedHoldingsRevision = HoldingsAgentSync & { owner: string };
export type SavedChannelFollowsRevision = ChannelFollowsAgentSync & {
  owner: string;
  vaultId: string;
};
export type SavedWatchlistRevision = SavedChannelFollowsRevision & { kind: "watchlist" };
export type PersistentConnection = {
  connectionId: string;
  clientId: string;
  vaultId: string;
  provider: ProviderId;
  status: "active" | "revoked";
  accountState: string;
  linkedAt: number;
};
export type PersistentTask = {
  taskId: string;
  title: string;
  packet: Json;
  content: Json;
  authority: Json;
  plan: Json | null;
};
type TaskActivation = {
  state?: Json;
  previous?: Json;
  packet?: Json;
  allowReassign?: boolean;
  beforePublish: (packet: Json, context: Json, authority: Json | null) => Promise<void>;
};
export type PersistentConnectionView = {
  connection: PersistentConnection;
  identity: Json | null;
  policy: Json | null;
  tasks: PersistentTask[];
  pending: boolean;
  pendingKind?: string;
  error: string;
  credential?: Json | null;
};
export class PersistentExperienceError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}
const fail = (code: string): never => {
  throw new PersistentExperienceError(code);
};
async function mapBounded<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (!items.length) return [];
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
// JSON object property order is not authority. Hub history snapshots sort their
// keys, while current descriptors may retain construction order. Arrays, field
// sets and every nested value must still match exactly before restoring scope.
const same = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) || Array.isArray(b))
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((v, i) => same(v, b[i]))
    );
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && same((a as Json)[key], (b as Json)[key]))
  );
};
const sourceKey = (r: Json) =>
  JSON.stringify([r.kind, r.sourceService, r.resourceId, r.incarnation]);
export type PersistentApi = (
  service: "agent-hub" | "portfolio" | "user",
  path: string,
  options?: {
    method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    json?: unknown;
    headers?: Record<string, string>;
  },
) => Promise<any>;
export type BatchTaskActivationInput = {
  selected: TaskMetadata;
  packet?: Json | null;
  catalogueOptions?: Array<{
    kind: string;
    state: string;
    ref: ResourceBindingMetadata["ref"] | null;
    binding: ResourceBindingMetadata | null;
    revision: number | null;
  }>;
  state: Json;
  previousLegacyAuthority?: Json | null;
  updateRules: boolean;
  setRules: Json | null;
  removeAssignments: Array<{ assignmentId: string; deleteServerSealedKeys: boolean }>;
  providers: Array<{
    provider: ProviderId;
    connection: PersistentConnection;
    slot: Json;
    executionRoute: ExecutionRoute;
    modelId: string | null;
    multiTrack: boolean;
    includeModel: boolean;
    allowReassign: boolean;
    serverSealedAgentKeysAction: "upsert" | "delete" | null;
  }>;
};
export type BatchTaskActivationOutcome =
  | { fallback: null; response: Json }
  | { fallback: "unsupported" | "payload_too_large" | "fallback_required" };
const BATCH_ACTIVATION_PROFILE = "folioview.task-center-batch-activation.v1";
const ACTIVATION_CONTEXT_BATCH_PROFILE = "folioview.persistent-activation-context-batch.v1";
const MAX_BATCH_ACTIVATION_BYTES = 1_572_864;

export class PersistentExperienceController {
  private activationContextUnsupported = false;
  private readonly taskAuthorityEnvelopeCache = new Map<string, Json>();
  private rememberTaskAuthorityEnvelope(key: string, envelope: Json) {
    if (this.taskAuthorityEnvelopeCache.has(key)) this.taskAuthorityEnvelopeCache.delete(key);
    this.taskAuthorityEnvelopeCache.set(key, envelope);
    if (this.taskAuthorityEnvelopeCache.size > 64) {
      const oldest = this.taskAuthorityEnvelopeCache.keys().next().value;
      if (oldest !== undefined) this.taskAuthorityEnvelopeCache.delete(oldest);
    }
  }
  constructor(
    private readonly api: PersistentApi,
    private readonly workspace: () => HoldingsWorkspace,
    private readonly assert: () => void,
    private readonly signal: AbortSignal,
    private readonly hubOrigin: string | (() => string) = "",
    private readonly brandOrigin: string | null | (() => string | null) = null,
  ) {}
  private currentHubOrigin() {
    return typeof this.hubOrigin === "function" ? this.hubOrigin() : this.hubOrigin;
  }
  private currentBrandOrigin() {
    return typeof this.brandOrigin === "function" ? this.brandOrigin() : this.brandOrigin;
  }
  private trustedOrigin(value: unknown): value is string {
    return (
      typeof value === "string" &&
      (value === this.currentHubOrigin() || value === this.currentBrandOrigin())
    );
  }
  private credentialOrigin(state: Json) {
    const origin = state.lease?.audience ?? this.currentHubOrigin();
    if (!this.trustedOrigin(origin)) fail("verification_failed");
    return origin;
  }
  private async request(path: string, options: Parameters<PersistentApi>[2] = {}) {
    this.assert();
    const v = await this.api("agent-hub", path, options);
    this.assert();
    return v;
  }
  private vault() {
    this.assert();
    const w = this.workspace();
    if (w.phase !== "unlocked" || !w.vault) fail("unlock_required");
    return w.vault!;
  }
  private actor(connection: PersistentConnection) {
    if (connection.vaultId !== this.vault().vaultId || connection.status !== "active")
      fail("connection_unavailable");
    return { connectionId: connection.connectionId, clientId: connection.clientId };
  }
  private base(connection: PersistentConnection) {
    this.actor(connection);
    return `/api/v2/persistent-agents/${connection.vaultId}/${connection.connectionId}`;
  }
  private control(context: Json) {
    const { actor, identityState, resourceState, receipts } = context;
    return { actor, identityState, resourceState, receipts };
  }
  private async context(connection: PersistentConnection) {
    const actor = this.actor(connection),
      base = this.base(connection);
    const loadLegacy = async () => {
      const [identityState, resourceState] = await Promise.all([
        this.request(base),
        this.request(base + "/resource-consent"),
      ]);
      const receipts = await mapBounded(resourceState.operations, 5, (op: string) =>
        this.request(base + "/resource-operations/" + op),
      );
      return { identityState, resourceState, receipts, publishedResources: [] as Json[] };
    };
    let resolved: {
      identityState: Json;
      resourceState: Json;
      receipts: Json[];
      publishedResources: Json[];
    } | null = null;
    if (!this.activationContextUnsupported) {
      try {
        const data = await this.request(base + "/activation-context");
        if (
          data?.profile !== "folioview.persistent-activation-context.v1" ||
          !data.identityState ||
          !data.resourceState ||
          !Array.isArray(data.resourceState.operations) ||
          !Array.isArray(data.receipts) ||
          data.receipts.length !== data.resourceState.operations.length ||
          data.receipts.some(
            (r: Json, index: number) => r?.operationId !== data.resourceState.operations[index],
          ) ||
          !Array.isArray(data.publishedResources)
        )
          fail("invalid_response");
        resolved = {
          identityState: data.identityState,
          resourceState: data.resourceState,
          receipts: data.receipts,
          publishedResources: data.publishedResources,
        };
      } catch (e) {
        if (e instanceof PersistentExperienceError && e.code === "not_found")
          this.activationContextUnsupported = true;
        else throw e;
      }
    }
    const { identityState, resourceState, receipts, publishedResources } =
      resolved ?? (await loadLegacy());
    const policy = await this.workspace().verifyPersistentPolicy({
      actor,
      identityState,
      resourceState,
      receipts,
    });
    this.assert();
    return { actor, identityState, resourceState, receipts, policy, publishedResources };
  }
  private async applyRegistryUpdate(
    registryUpdate: { expectedVersion: number; registryBundle: any },
    baseOperationId: string,
  ) {
    const v = this.vault();
    const verified = await this.workspace().refreshVault(this.signal, true);
    this.assert();
    const userCurrent = v.userAuthority || verified?.userAuthority;
    if (userCurrent && (!verified?.userAuthority || verified.vaultId !== v.vaultId))
      fail("verification_failed");
    const fresh = userCurrent ? verified : (await this.request("/api/v2/vaults/current")).vault;
    const operationId = "directory_" + baseOperationId;
    if (fresh.version === registryUpdate.expectedVersion) {
      if (userCurrent) {
        await this.workspace().advanceRegistry(
          fresh,
          { ...registryUpdate, operationId },
          this.signal,
        );
      } else {
        await this.request(`/api/v2/vaults/${v.vaultId}/registry`, {
          method: "PUT",
          json: { contractVersion: PERSISTENT_CONTRACT, ...registryUpdate },
          headers: { "Idempotency-Key": operationId },
        });
      }
      this.assert();
      const confirmed = await this.workspace().refreshVault(this.signal, true);
      this.assert();
      if (
        userCurrent &&
        (!confirmed?.userAuthority ||
          confirmed.vaultId !== v.vaultId ||
          !same(confirmed.registryHistory.at(-1), registryUpdate.registryBundle))
      )
        fail("version_conflict");
    } else if (!same(fresh.registryHistory.at(-1), registryUpdate.registryBundle)) {
      fail("version_conflict");
    }
  }
  async send(connection: PersistentConnection, packet: Json, recoverReceipt = true) {
    if (packet.kind === "no_change") return;
    if (!["credential", "consent", "revocation", "publication"].includes(packet.kind))
      fail("verification_failed");
    const actor = this.actor(connection),
      v = this.vault(),
      base = this.base(connection);
    if (packet.connectionId !== connection.connectionId) fail("verification_failed");
    const publication = packet.kind === "publication",
      credential = packet.kind === "credential";
    const receiptPath =
      credential && packet.providerActivation
        ? `/api/v3/provider-connections/${v.vaultId}/${packet.providerActivation.provider}/operations/${packet.operationId}`
        : credential
          ? `/api/v3/agent-credentials/${v.vaultId}/${connection.connectionId}/operations/${packet.operationId}`
          : publication
            ? `/api/v2/persistent-content/${v.vaultId}/connections/${connection.connectionId}/operations/${packet.operationId}`
            : base +
              (packet.kind === "identity" ? "/operations/" : "/resource-operations/") +
              packet.operationId;
    let receipt: Json | null = null;
    if (recoverReceipt) {
      try {
        receipt = await this.request(receiptPath);
      } catch (e) {
        if (!(e instanceof PersistentExperienceError) || e.code !== "not_found") throw e;
      }
    }
    if (!receipt) {
      if (credential && packet.registryUpdate) {
        await this.applyRegistryUpdate(packet.registryUpdate, packet.operationId);
      }
      const publicationRoute =
        publication && packet.context?.ref ? "resource-publications" : "publications";
      const path =
        credential && packet.providerActivation
          ? `/api/v3/provider-connections/${v.vaultId}/${packet.providerActivation.provider}/commands`
          : credential
            ? `/api/v3/agent-credentials/${v.vaultId}/${connection.connectionId}/approvals`
            : publication
              ? `/api/v2/persistent-content/${v.vaultId}/connections/${connection.connectionId}/${publicationRoute}`
              : base +
                (
                  {
                    identity: "/bindings",
                    consent: "/resource-approvals",
                    revocation: "/resource-revocations",
                  } as Record<string, string>
                )[packet.kind];
      if (!path) fail("verification_failed");
      receipt = await this.request(path, {
        method: "POST",
        json: packet.providerActivation?.body ?? packet.body,
        headers: { "Idempotency-Key": packet.operationId },
      });
    }
    await this.workspace().finishPersistentPending(actor, receipt);
    this.assert();
  }
  async resume(connection: PersistentConnection) {
    const actor = this.actor(connection),
      pending = await this.workspace().loadPersistentPending(actor);
    this.assert();
    if (
      pending?.kind === "publication" &&
      pending.context?.registrySequence < this.vault().registryHistory.length
    ) {
      // A committed original always wins, even if the directory has since advanced.
      let receipt: Json | null = null;
      try {
        receipt = await this.request(
          `/api/v2/persistent-content/${connection.vaultId}/connections/${connection.connectionId}/operations/${pending.operationId}`,
        );
      } catch (e) {
        if (!(e instanceof PersistentExperienceError) || e.code !== "not_found") throw e;
      }
      if (receipt) {
        await this.workspace().finishPersistentPending(actor, receipt);
        this.assert();
        return;
      }
      const current = await this.request(this.credentialBase(connection));
      const archived = await this.workspace().archiveSupersededPersistentPublication({
        actor,
        current,
        hubOrigin: this.credentialOrigin(current),
        expectedOperationId: pending.operationId,
        expectedFingerprint: pending.fingerprint,
      });
      this.assert();
      if (archived) return;
    }
    if (pending) await this.send(connection, pending);
  }
  private credentialBase(connection: PersistentConnection) {
    this.actor(connection);
    return `/api/v3/agent-credentials/${connection.vaultId}/${connection.connectionId}`;
  }
  async credential(connection: PersistentConnection) {
    const state = await this.request(this.credentialBase(connection));
    return this.inspectCredential(connection, state);
  }
  async inspectCredential(connection: PersistentConnection, state: Json) {
    this.assert();
    const verified = await this.workspace().inspectAgentCredential({
      actor: this.actor(connection),
      state,
      hubOrigin: this.credentialOrigin(state),
    });
    this.assert();
    return { state, verified };
  }
  async restorationSources(
    connection: PersistentConnection,
    sourceConnection: string | null = null,
  ) {
    const base = this.credentialBase(connection),
      lookup = sourceConnection ?? connection.connectionId;
    const head = await this.request(
      `/api/v3/agent-credentials/${connection.vaultId}/${lookup}/restoration`,
    );
    const result: Json[] = [],
      seen = new Set<string>();
    let ref = head.source;
    while (ref !== null) {
      const key = ref.connectionId + ":" + ref.bindingFingerprint;
      if (seen.has(key) || result.length >= 32) fail("invalid_response");
      seen.add(key);
      const state = await this.request(
        `${base}/restoration/${ref.connectionId}/${ref.bindingFingerprint}`,
      );
      if (!same(state.source, ref)) fail("invalid_response");
      const receipts = await mapBounded(state.resourceState.operations, 5, (operation: string) =>
        this.request(
          `/api/v2/persistent-agents/${connection.vaultId}/${ref.connectionId}/resource-operations/${operation}`,
        ),
      );
      result.push({ state, receipts });
      ref = state.predecessor;
    }
    return result;
  }
  private async restorationScope(
    connection: PersistentConnection,
    current: Json,
    sources: Json[],
    legacyConnectionId: string | null = null,
  ) {
    const scope = await this.workspace().verifyAgentRestoration({
      actor: this.actor(connection),
      current,
      sources,
      hubOrigin: this.credentialOrigin(current),
      legacyConnectionId,
    });
    this.assert();
    return scope;
  }
  private matchingAuthority(task: PersistentTask, identities: Json[]) {
    const c = task.authority.authority?.context;
    return (
      !!c &&
      identities.some(
        (identity) =>
          c.connectionId === identity.connectionId &&
          c.bindingFingerprint === identity.bindingFingerprint,
      )
    );
  }
  async inspectAuthorization(handoff: Json) {
    if (!this.trustedOrigin(handoff.issuer) || handoff.vaultId !== this.vault().vaultId)
      fail("invalid_handoff");
    const base = `/api/v3/agent-credentials/${handoff.vaultId}/${handoff.connectionId}`;
    const workspace = this.workspace();
    const connectionRead = this.request("/api/v2/persistent-connections").then((list) => {
      const connection = list.connections.find(
        (v: PersistentConnection) => v.connectionId === handoff.connectionId,
      ) as PersistentConnection | undefined;
      if (!connection || !ALL_PROVIDERS.includes(connection.provider))
        return fail("connection_unavailable");
      this.actor(connection);
      return connection;
    });
    const providerRead = workspace.providerSlotsSupported
      ? Promise.all([
          connectionRead,
          this.request("/api/v3/provider-connections/capabilities"),
        ]).then(([connection, slots]) =>
          slots.enabled
            ? this.request(`/api/v3/provider-connections/${handoff.vaultId}/${connection.provider}`)
            : null,
        )
      : null;
    // Verify the owner vault alongside the independent Hub reads. Review and every write
    // below still require successful verification in the same unlocked session.
    const [setup, connection, current, providerState] = await Promise.all([
      this.request(`${base}/setups/${handoff.setupIntentId}`).then((setup) => {
        if (Number.isSafeInteger(setup.expiresAt) && setup.expiresAt <= Date.now() / 1000)
          fail("invitation_expired");
        return setup;
      }),
      connectionRead,
      this.request(base),
      providerRead,
      workspace.refreshVault(this.signal, false),
    ]);
    this.assert();
    if (connection.clientId !== setup.clientId || connection.provider !== setup.provider)
      fail("connection_unavailable");
    const actor = this.actor(connection);
    const [review, pending] = await Promise.all([
      workspace.inspectAgentCredentialSetup({
        actor,
        handoff,
        setup,
        current,
        hubOrigin: handoff.issuer,
      }),
      workspace.loadPersistentPending(actor),
    ]);
    this.assert();
    const pendingLifetimeSeconds =
      pending?.kind === "credential" && pending.setupIntentId === setup.setupIntentId
        ? credentialLifetime(pending)
        : null;
    if (providerState) {
      return {
        connection,
        setup,
        current,
        review,
        scope: { reviewDigest: review.reviewDigest, identities: [], permissions: [] },
        tasks: [],
        renewing: Boolean(current.lease || providerState.slot),
        providerState,
        pendingLifetimeSeconds,
      };
    }
    const legacy = setup.predecessorConnectionId,
      sources = await this.restorationSources(connection, current.identity ? null : legacy);
    const scope = await this.restorationScope(connection, current, sources, legacy),
      all = await this.tasks();
    const renewing = scope.identities.length > 0;
    const tasks = all.filter((task) =>
      renewing
        ? this.matchingAuthority(task, scope.identities) &&
          task.packet.metadata.resourceBindings.every((b: Json) =>
            scope.permissions.some(
              (p: Json) => same(p.ref, b.ref) && p.sourceEpoch === b.sourceEpoch,
            ),
          )
        : !task.authority.authority,
    );
    this.assert();
    return {
      connection,
      setup,
      current,
      review,
      scope,
      tasks,
      renewing,
      pendingLifetimeSeconds,
      providerState: null,
    };
  }
  async authorize(
    handoff: Json,
    expected: Json,
    selected: string[],
    lifetimeSeconds = DEFAULT_CONNECTION_SECONDS,
  ) {
    if (![DEFAULT_CONNECTION_SECONDS, TEMPORARY_CONNECTION_SECONDS].includes(lifetimeSeconds))
      fail("review_changed");
    const current = await this.inspectAuthorization(handoff);
    if (
      !same(
        [
          current.setup,
          current.current,
          current.scope.reviewDigest,
          current.providerState,
          current.tasks.map((t) => t.packet.metadata),
        ],
        [
          expected.setup,
          expected.current,
          expected.scope.reviewDigest,
          expected.providerState,
          expected.tasks.map((t: PersistentTask) => t.packet.metadata),
        ],
      )
    )
      fail("review_changed");
    const connection = current.connection,
      actor = this.actor(connection);
    let pending = await this.workspace().loadPersistentPending(actor);
    this.assert();
    if (pending && pending.kind !== "credential") fail("persistent_operation_pending");
    if (pending && pending.setupIntentId !== current.setup.setupIntentId) {
      let receipt: Json | null = null;
      try {
        receipt = await this.request(
          pending.providerActivation
            ? `/api/v3/provider-connections/${connection.vaultId}/${pending.providerActivation.provider}/operations/${pending.operationId}`
            : `${this.credentialBase(connection)}/operations/${pending.operationId}`,
        );
      } catch (e) {
        if (!(e instanceof PersistentExperienceError) || e.code !== "not_found") throw e;
      }
      if (receipt) {
        await this.workspace().finishPersistentPending(actor, receipt);
        this.assert();
        fail("review_changed");
      }
      const previousSetup = await this.request(
        `${this.credentialBase(connection)}/setups/${pending.setupIntentId}`,
      );
      await this.workspace().archiveExpiredCredentialPending({
        actor,
        handoff,
        setup: current.setup,
        current: current.current,
        hubOrigin: handoff.issuer,
        previousSetup,
      });
      this.assert();
      pending = null;
    }
    if (pending && credentialLifetime(pending) !== lifetimeSeconds)
      fail("persistent_operation_pending");
    if (
      new Set(selected).size !== selected.length ||
      selected.some((id) => !current.tasks.some((t) => t.taskId === id))
    )
      fail("review_changed");
    const packet =
      pending ??
      (await this.workspace().prepareAgentCredential({
        actor,
        handoff,
        setup: current.setup,
        current: current.current,
        hubOrigin: handoff.issuer,
        lifetimeSeconds,
        ...(current.providerState ? { providerState: current.providerState } : {}),
      }));
    this.assert();
    await this.send(connection, packet, Boolean(pending));
    const installed = await this.request(this.credentialBase(connection));
    if (
      installed.lease?.credentialFingerprint !== packet.expectedLease.credentialFingerprint ||
      installed.identity?.bindingFingerprint !== packet.identity.bindingFingerprint
    )
      fail("version_conflict");
    if (current.providerState || packet.providerActivation)
      return { connected: true, requiresTaskReview: true };
    if (current.renewing) await this.restore(connection);
    else if (selected.length) {
      const review = await this.review(connection);
      await this.approve(
        connection,
        current.tasks.filter((t) => selected.includes(t.taskId)),
        review,
        false,
      );
    }
    return { connected: true };
  }
  async restore(connection: PersistentConnection) {
    await this.resume(connection);
    const { state: credentialState, verified } = await this.credential(connection);
    if (!["active", "expiring"].includes(verified.status)) fail("agent_unavailable");
    const sources = await this.restorationSources(connection),
      scope = await this.restorationScope(connection, credentialState, sources);
    let context = await this.context(connection);
    const catalogue = await this.catalogue(),
      resources: Json[] = [];
    for (const permission of scope.permissions) {
      const item = catalogue.groups
        .flatMap((g) => g.items)
        .find((i) => i.ref && sourceKey(i.ref) === sourceKey(permission.ref));
      if (
        !item ||
        item.sourceEpoch !== permission.sourceEpoch ||
        item.revision === null ||
        item.revision < permission.fromRevision ||
        !["active", "ready", "empty"].includes(item.state)
      )
        continue;
      resources.push({
        ref: item.ref,
        sourceEpoch: item.sourceEpoch,
        revision: item.revision,
        state: "active",
      });
    }
    if (resources.length) {
      const packet = await this.workspace().prepareRestoredConsent({
        ...this.control(context),
        credentialState,
        sources,
        hubOrigin: this.credentialOrigin(credentialState),
        resources,
      });
      this.assert();
      await this.send(connection, packet);
      context = await this.context(connection);
    }
    for (const permission of context.policy?.permissions ?? []) {
      if (permission.status !== "active") continue;
      const item = catalogue.groups
        .flatMap((g) => g.items)
        .find((i) => i.ref && sourceKey(i.ref) === sourceKey(permission.ref));
      if (
        item &&
        item.sourceEpoch === permission.sourceEpoch &&
        item.revision !== null &&
        item.revision >= permission.fromRevision &&
        ["active", "ready", "empty"].includes(item.state)
      )
        await this.publishResource(connection, context, item);
    }
    const tasks = await this.tasks();
    let restored = 0;
    for (const task of tasks) {
      if (
        !this.matchingAuthority(task, scope.identities) ||
        !task.packet.metadata.resourceBindings.every((b: Json) =>
          scope.permissions.some(
            (p: Json) => same(p.ref, b.ref) && p.sourceEpoch === b.sourceEpoch,
          ),
        )
      )
        continue;
      const packet = await this.workspace().prepareRestoredTask({
        ...this.control(context),
        credentialState,
        sources,
        hubOrigin: this.credentialOrigin(credentialState),
        authority: task.authority,
        task: task.packet,
      });
      this.assert();
      await this.send(connection, packet);
      restored++;
    }
    return { restored };
  }
  async taskAuthority(
    connection: PersistentConnection,
    task: Pick<PersistentTask, "taskId">,
    previous?: Json,
    enrolled?: Pick<TaskActivation, "state">,
  ) {
    // Once rules exist the legacy task-wide authority endpoint always rejects the request.
    if (!enrolled) {
      try {
        return await this.request(
          `/api/v2/persistent-content/${connection.vaultId}/tasks/${task.taskId}/authority`,
        );
      } catch (error) {
        if (!(error instanceof PersistentExperienceError) || error.code !== "version_conflict")
          throw error;
      }
    }
    const state = await this.workspace().verifyTaskCenterState(
      enrolled?.state ??
        (await this.request(`/api/v3/task-center/${connection.vaultId}/tasks/${task.taskId}`)),
    );
    if (state.taskId !== task.taskId || !state.rules) fail("version_conflict");
    const head =
      state.assignments.find(
        (r: Json) => r.assignment.credential.connectionId === connection.connectionId,
      )?.authority ??
      (previous?.authority?.context.connectionId === connection.connectionId
        ? previous.authority
        : null);
    const receipt = head
      ? await this.request(
          `/api/v2/persistent-content/${connection.vaultId}/connections/${connection.connectionId}/operations/${head.publicationId}`,
        )
      : null;
    return {
      contractVersion: PERSISTENT_CONTRACT,
      profile: "folioview.persistent-content.v1",
      authority: head,
      envelope: receipt?.envelope ?? (head ? previous?.envelope : null),
    };
  }
  async tasks() {
    const v = this.vault(),
      items: Json[] = [];
    let cursor: string | null = null;
    do {
      const p = await this.request(
        "/api/v2/tasks?limit=20" + (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""),
      );
      items.push(...taskPage(p));
      cursor = p.nextCursor;
      if (items.length > 50) fail("too_many_tasks");
    } while (cursor);
    const result: PersistentTask[] = [];
    for (const meta of items) {
      if (meta.vaultId !== v.vaultId || meta.status !== "active") continue;
      result.push(await this.task(meta));
    }
    return result;
  }
  async task(metadata: Json): Promise<PersistentTask> {
    const meta = taskMetadata(metadata),
      v = this.vault();
    if (meta.vaultId !== v.vaultId || meta.status !== "active") fail("review_changed");
    const packet = await this.request("/api/v2/tasks/" + meta.taskId);
    if (!same(packet.metadata, meta)) fail("version_conflict");
    const content = await this.workspace().openTask(packet as any);
    this.assert();
    let authority: Json;
    try {
      authority = await this.request(
        `/api/v2/persistent-content/${v.vaultId}/tasks/${meta.taskId}/authority`,
      );
    } catch (error) {
      if (!(error instanceof PersistentExperienceError) || error.code !== "version_conflict")
        throw error;
      const center = await this.workspace().verifyTaskCenterState(
        await this.request(`/api/v3/task-center/${v.vaultId}/tasks/${meta.taskId}`),
      );
      authority = { authority: null, envelope: null, taskCenter: center };
    }
    return {
      taskId: meta.taskId,
      title: content.name,
      packet,
      content,
      authority,
      plan: null,
    };
  }
  async catalogue() {
    return readResourceCatalogue(await this.request("/api/v2/resources/catalogue"));
  }
  async review(connection: PersistentConnection) {
    const context = await this.context(connection);
    return { identity: context.identityState.identity, policy: context.policy };
  }
  async approveTask(
    connection: PersistentConnection,
    metadata: TaskMetadata,
    options: TaskActivation,
  ) {
    const actor = this.actor(connection);
    const reusedPacket =
      options.packet && same(options.packet.metadata, metadata) ? options.packet : null;
    const contextPromise = this.context(connection).then(
      (value) => ({ ok: true as const, value }),
      (error) => ({ ok: false as const, error }),
    );
    // The envelope and catalogue are owner reads. Await the current vault before
    // opening the outbox or performing any recovery, signing, or publication.
    const [packet, catalogue] = await Promise.all([
      reusedPacket
        ? Promise.resolve(reusedPacket)
        : this.request("/api/v2/tasks/" + metadata.taskId),
      this.catalogue(),
      this.workspace().refreshVault(this.signal, false),
    ]);
    this.assert();
    const pending = await this.workspace().loadPersistentPending(actor);
    if (!same(packet.metadata, metadata)) fail("version_conflict");
    this.assert();
    let reviewedContext: Awaited<ReturnType<PersistentExperienceController["context"]>> | undefined;
    if (pending) {
      const matchesBinding = (resource: Json) =>
        metadata.resourceBindings.some(
          (binding) =>
            same(resource.ref, binding.ref) && resource.sourceEpoch === binding.sourceEpoch,
        );
      const publication = pending.kind === "publication" && pending.context;
      const matchesPublication =
        publication &&
        (publication.objectType === "task"
          ? publication.taskId === metadata.taskId &&
            publication.taskVersion === metadata.taskVersion &&
            publication.ownerTaskFingerprint === metadata.envelopeFingerprint
          : matchesBinding(publication));
      let matchesConsent = false;
      if (pending.kind === "consent") {
        const encoded = pending.body.command.payload.replaceAll("-", "+").replaceAll("_", "/");
        const decoded = new TextDecoder().decode(
          Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0)),
        );
        const resources = JSON.parse(decoded).resources;
        matchesConsent =
          Array.isArray(resources) && resources.length > 0 && resources.every(matchesBinding);
      }
      if (!matchesPublication && !matchesConsent) fail("persistent_operation_pending");
      // Only recover the exact signed operation for this task or one of its sources.
      await this.send(connection, pending);
      if (publication?.objectType === "task") options = { ...options, state: undefined };
    } else {
      const prefetched = await contextPromise;
      if (!prefetched.ok) throw prefetched.error;
      reviewedContext = prefetched.value;
    }
    return this.approveReviewed(
      connection,
      [{ taskId: metadata.taskId, packet }],
      null,
      Boolean(options.allowReassign),
      options,
      catalogue,
      reviewedContext,
    );
  }

  async activateTaskBatch(args: BatchTaskActivationInput): Promise<BatchTaskActivationOutcome> {
    const v = this.vault();
    if (args.selected.vaultId !== v.vaultId) fail("version_conflict");
    const taskPacket =
      args.packet && same(args.packet.metadata, args.selected)
        ? args.packet
        : await this.request("/api/v2/tasks/" + args.selected.taskId);
    if (!same(taskPacket.metadata, args.selected)) fail("version_conflict");
    this.assert();

    const bindings: ResourceBindingMetadata[] = taskPacket.metadata.resourceBindings ?? [];
    const needsHoldingsSnapshot = bindings.some((b) => b.ref.kind === "holdings");
    const selectedItems = new Map<string, Json>();
    let resolvedFromCaller = false;
    if (!needsHoldingsSnapshot && Array.isArray(args.catalogueOptions)) {
      resolvedFromCaller = true;
      for (const b of bindings) {
        const opt = args.catalogueOptions.find(
          (entry) => entry.ref && sourceKey(entry.ref) === sourceKey(b.ref),
        );
        if (
          !opt ||
          !opt.binding ||
          opt.binding.sourceEpoch !== b.sourceEpoch ||
          opt.revision === null ||
          !["active", "ready", "empty"].includes(opt.state)
        ) {
          resolvedFromCaller = false;
          selectedItems.clear();
          break;
        }
        selectedItems.set(sourceKey(b.ref), {
          ref: opt.ref,
          sourceEpoch: opt.binding.sourceEpoch,
          revision: opt.revision,
          state: opt.state,
        });
      }
    }
    if (!resolvedFromCaller) {
      const catalogue = await this.catalogue();
      for (const b of bindings) {
        const item = catalogue.groups
          .flatMap((g) => g.items)
          .find((i) => (i.ref ? sourceKey(i.ref) : "") === sourceKey(b.ref));
        if (
          !item ||
          item.sourceEpoch !== b.sourceEpoch ||
          item.revision === null ||
          !["active", "ready", "empty"].includes(item.state)
        )
          fail("source_unavailable");
        selectedItems.set(sourceKey(b.ref), item!);
      }
    }

    const authorityPromises = new Map<string, Promise<Json>>();
    const readAuthorityForProvider = (connId: string): Promise<Json> => {
      const existing = authorityPromises.get(connId);
      if (existing) return existing;
      const promise = (async () => {
        if (args.state.rules) {
          const head =
            args.state.assignments?.find(
              (r: Json) => r.assignment.credential.connectionId === connId,
            )?.authority ??
            (args.previousLegacyAuthority?.authority?.context?.connectionId === connId
              ? args.previousLegacyAuthority.authority
              : null);
          if (!head) {
            return {
              contractVersion: PERSISTENT_CONTRACT,
              profile: "folioview.persistent-content.v1",
              authority: null,
              envelope: null,
            };
          }
          const leg = args.previousLegacyAuthority;
          if (leg && leg.authority?.publicationId === head.publicationId) {
            return {
              contractVersion: PERSISTENT_CONTRACT,
              profile: "folioview.persistent-content.v1",
              authority: head,
              envelope: leg.envelope,
            };
          }
          const cacheKey = `${v.vaultId}:${connId}:${head.publicationId}`;
          const cachedEnvelope = this.taskAuthorityEnvelopeCache.get(cacheKey);
          if (cachedEnvelope) {
            return {
              contractVersion: PERSISTENT_CONTRACT,
              profile: "folioview.persistent-content.v1",
              authority: head,
              envelope: cachedEnvelope,
            };
          }
          const opReceipt = await this.request(
            `/api/v2/persistent-content/${v.vaultId}/connections/${connId}/operations/${head.publicationId}`,
          );
          if (opReceipt?.envelope) {
            this.rememberTaskAuthorityEnvelope(cacheKey, opReceipt.envelope);
          }
          return {
            contractVersion: PERSISTENT_CONTRACT,
            profile: "folioview.persistent-content.v1",
            authority: head,
            envelope: opReceipt.envelope,
          };
        }
        if (args.previousLegacyAuthority) return args.previousLegacyAuthority;
        if (args.selected.taskVersion === 1) {
          return {
            contractVersion: PERSISTENT_CONTRACT,
            profile: "folioview.persistent-content.v1",
            authority: null,
            envelope: null,
          };
        }
        return this.request(
          `/api/v2/persistent-content/${v.vaultId}/tasks/${args.selected.taskId}/authority`,
        );
      })();
      authorityPromises.set(connId, promise);
      return promise;
    };

    const authorityPrefetch = args.providers.map((p) => {
      const pending = readAuthorityForProvider(p.connection.connectionId);
      void pending.catch(() => undefined);
      return [p.provider, pending] as const;
    });

    let contextItems: Json[] = [];
    if (args.providers.length > 0) {
      let batchContextReply: Json;
      try {
        batchContextReply = await this.request(
          `/api/v3/provider-connections/${v.vaultId}/activation-contexts/query`,
          {
            method: "POST",
            json: {
              contractVersion: PERSISTENT_CONTRACT,
              profile: ACTIVATION_CONTEXT_BATCH_PROFILE,
              providers: args.providers.map((p) => p.provider),
            },
          },
        );
      } catch (error) {
        if (error instanceof PersistentExperienceError && error.code === "not_found")
          return { fallback: "unsupported" };
        throw error;
      }
      if (
        batchContextReply?.contractVersion !== PERSISTENT_CONTRACT ||
        batchContextReply?.profile !== ACTIVATION_CONTEXT_BATCH_PROFILE ||
        !Array.isArray(batchContextReply.items)
      )
        fail("invalid_response");
      contextItems = batchContextReply.items;
    }
    this.assert();

    const providerContextMap = new Map<string, Json>();
    const missingSourceItems = new Map<string, Json>();
    const providerPublishKeys = new Map<string, string[]>();
    const providerResourcesToApprove = new Map<string, Json[]>();

    for (const p of args.providers) {
      const ctxItem = contextItems.find((item) => item.provider === p.provider);
      if (
        !ctxItem ||
        ctxItem.connectionId !== p.connection.connectionId ||
        !ctxItem.identityState ||
        !ctxItem.resourceState ||
        !ctxItem.slot?.currentCredential
      )
        return fail("connection_unavailable");
      providerContextMap.set(p.provider, ctxItem);
      const permissions: Json[] = ctxItem.resourceState.consent?.permissions ?? [];
      const serverPublished: Json[] = Array.isArray(ctxItem.publishedResources)
        ? ctxItem.publishedResources
        : [];
      const id = ctxItem.identityState.identity;
      const toApprove: Json[] = [];
      const toPublishKeys: string[] = [];
      for (const [key, item] of selectedItems.entries()) {
        const perm = permissions.find(
          (permRow) =>
            permRow.status === "active" &&
            same(permRow.ref, item.ref) &&
            permRow.sourceEpoch === item.sourceEpoch,
        );
        if (!perm) {
          toApprove.push({
            ref: item.ref,
            sourceEpoch: item.sourceEpoch,
            revision: item.revision,
            state: "active",
          });
          toPublishKeys.push(key);
          missingSourceItems.set(key, item);
          continue;
        }
        const expectedSnapshotId = item.ref.kind === "holdings" ? (item.snapshotId ?? null) : null;
        const confirmedLocal = this.workspace().hasConfirmedResourcePublication?.({
          vaultId: id.vaultId,
          rootKeyId: id.rootKeyId,
          connectionId: id.connectionId,
          bindingFingerprint: id.bindingFingerprint,
          permissionId: perm.permissionId,
          permissionEpoch: perm.permissionEpoch,
          ref: item.ref,
          sourceEpoch: item.sourceEpoch,
          revision: item.revision,
          snapshotId: expectedSnapshotId,
        });
        const confirmedServer = serverPublished.some((pub) => {
          const ctx = pub?.context;
          return (
            ctx &&
            ctx.vaultId === id.vaultId &&
            ctx.rootKeyId === id.rootKeyId &&
            ctx.connectionId === id.connectionId &&
            ctx.bindingFingerprint === id.bindingFingerprint &&
            ctx.permissionId === perm.permissionId &&
            ctx.permissionEpoch === perm.permissionEpoch &&
            ctx.sourceEpoch === item.sourceEpoch &&
            ctx.sourceRevision === item.revision &&
            same(ctx.ref, item.ref) &&
            (item.ref.kind !== "holdings" || ctx.objectId === expectedSnapshotId)
          );
        });
        if (!confirmedLocal && !confirmedServer) {
          toPublishKeys.push(key);
          missingSourceItems.set(key, item);
        }
      }
      providerResourcesToApprove.set(p.provider, toApprove);
      providerPublishKeys.set(p.provider, toPublishKeys);
    }

    const [fetchedAuthorities, fetchedSources] = await Promise.all([
      Promise.all(
        authorityPrefetch.map(async ([provider, pending]) => [provider, await pending] as const),
      ),
      Promise.all(
        [...missingSourceItems.entries()].map(async ([key, item]) => {
          const source = await this.readPublicationSource(item);
          if (!source) fail("source_unavailable");
          return { key, source };
        }),
      ),
    ]);
    this.assert();
    const authorityByProvider = Object.fromEntries(fetchedAuthorities);

    let prepared: { operationId: string; body: Json };
    try {
      prepared = await this.workspace().prepareTaskCenterBatchActivation({
        state: args.state,
        task: taskPacket,
        updateRules: args.updateRules,
        setRules: args.setRules,
        removeAssignments: args.removeAssignments,
        uniqueSources: fetchedSources,
        providers: args.providers.map((p) => {
          const ctxItem = providerContextMap.get(p.provider)!;
          return {
            provider: p.provider,
            connectionId: p.connection.connectionId,
            clientId: p.connection.clientId,
            identityState: ctxItem.identityState,
            resourceState: ctxItem.resourceState,
            receipts: ctxItem.receipts,
            slot: ctxItem.slot,
            authority: authorityByProvider[p.provider],
            resourcesToApprove: providerResourcesToApprove.get(p.provider) ?? [],
            publishSourceKeys: providerPublishKeys.get(p.provider) ?? [],
            resultPolicy: "owner_inbox",
            allowReassign: p.allowReassign,
            executionRoute: p.executionRoute,
            modelId: p.modelId,
            multiTrack: p.multiTrack,
            includeModel: p.includeModel,
            serverSealedAgentKeysAction: p.serverSealedAgentKeysAction,
          };
        }),
      });
    } catch (error) {
      const code = (error as { code?: string })?.code ?? (error as Error)?.message;
      if (code === "payload_too_large") return { fallback: "payload_too_large" };
      if (["persistent_operation_pending", "agent_keys_unavailable"].includes(code ?? ""))
        return { fallback: "fallback_required" };
      throw error;
    }
    this.assert();

    if (
      new TextEncoder().encode(JSON.stringify(prepared.body)).byteLength >
      MAX_BATCH_ACTIVATION_BYTES
    ) {
      return { fallback: "payload_too_large" };
    }

    let response: Json;
    try {
      response = await this.request(
        `/api/v3/task-center/${v.vaultId}/tasks/${args.selected.taskId}/activate-batch`,
        {
          method: "POST",
          json: prepared.body,
          headers: { "Idempotency-Key": prepared.operationId },
        },
      );
    } catch (error) {
      if (error instanceof PersistentExperienceError && error.code === "not_found")
        return { fallback: "unsupported" };
      throw error;
    }
    this.assert();
    if (
      response?.contractVersion !== PERSISTENT_CONTRACT ||
      response?.profile !== BATCH_ACTIVATION_PROFILE ||
      !response?.detail
    )
      fail("invalid_response");
    for (const providerEntry of prepared.body?.providers ?? []) {
      const connId = providerEntry?.connectionId;
      if (typeof connId !== "string") continue;
      for (const pub of providerEntry?.publications ?? []) {
        if (pub?.kind === "task" && typeof pub.operationId === "string" && pub.carrier) {
          this.rememberTaskAuthorityEnvelope(
            `${v.vaultId}:${connId}:${pub.operationId}`,
            pub.carrier,
          );
        }
      }
    }
    return { fallback: null, response };
  }

  async approve(
    connection: PersistentConnection,
    tasks: PersistentTask[],
    expected: Json,
    allowReassign = false,
  ) {
    return this.approveReviewed(connection, tasks, expected, allowReassign);
  }

  private async approveReviewed(
    connection: PersistentConnection,
    tasks: Pick<PersistentTask, "taskId" | "packet">[],
    expected: Json | null,
    allowReassign = false,
    taskCenter?: TaskActivation,
    reviewedCatalogue?: Awaited<ReturnType<PersistentExperienceController["catalogue"]>>,
    reviewedContext?: Awaited<ReturnType<PersistentExperienceController["context"]>>,
  ) {
    if (!tasks.length) fail("select_task");
    const [context, catalogue, reviewedAuthority] = await Promise.all([
      reviewedContext ? Promise.resolve(reviewedContext) : this.context(connection),
      reviewedCatalogue ?? this.catalogue(),
      taskCenter ? this.taskAuthority(connection, tasks[0], taskCenter.previous, taskCenter) : null,
    ]);
    if (
      !taskCenter &&
      !same({ identity: context.identityState.identity, policy: context.policy }, expected)
    )
      fail("review_changed");
    const selectedItems = new Map<string, Json>();
    for (const task of tasks) {
      // Task Center already fetched the exact current packet within this operation.
      const current = taskCenter ? task.packet : await this.request("/api/v2/tasks/" + task.taskId);
      if (!same(current.metadata, task.packet.metadata)) fail("review_changed");
      for (const b of current.metadata.resourceBindings) {
        const item = catalogue.groups
          .flatMap((g) => g.items)
          .find((i) => (i.ref ? sourceKey(i.ref) : "") === sourceKey(b.ref));
        if (
          !item ||
          item.sourceEpoch !== b.sourceEpoch ||
          item.revision === null ||
          !["active", "ready", "empty"].includes(item.state)
        )
          fail("source_unavailable");
        selectedItems.set(sourceKey(b.ref), item!);
      }
    }
    if (!selectedItems.size) fail("select_resource");
    const packet = await this.workspace().preparePersistentConsent({
      ...this.control(context),
      resources: [...selectedItems.values()].map(({ ref, sourceEpoch, revision }) => ({
        ref,
        sourceEpoch,
        revision,
        state: "active",
      })),
    });
    this.assert();
    await this.send(connection, packet, false);
    const current = packet.kind === "no_change" ? context : await this.context(connection);
    for (const task of tasks) {
      const authority = reviewedAuthority ?? (await this.taskAuthority(connection, task));
      const p = await this.workspace().preparePersistentTask({
        ...this.control(current),
        authority,
        task: task.packet,
        resultPolicy: "owner_inbox",
        allowReassign,
      });
      this.assert();
      if (taskCenter) await taskCenter.beforePublish(p, current, authority.authority);
      this.assert();
      await this.send(connection, p, false);
    }
    if (!taskCenter) {
      await this.synchronize(connection);
      return;
    }
    await this.publishMissingResources(connection, current, selectedItems, catalogue);
  }

  async approveOrchestratedTask(
    connection: PersistentConnection,
    metadata: Pick<TaskMetadata, "taskId" | "resourceBindings">,
    options: { beforeAssign?: (context: Json) => Promise<void> } = {},
  ): Promise<void> {
    const [context, catalogue] = await Promise.all([this.context(connection), this.catalogue()]);
    const selectedItems = new Map<string, Json>();
    for (const b of metadata.resourceBindings) {
      const item = catalogue.groups
        .flatMap((g) => g.items)
        .find((i) => (i.ref ? sourceKey(i.ref) : "") === sourceKey(b.ref));
      if (
        !item ||
        item.sourceEpoch !== b.sourceEpoch ||
        item.revision === null ||
        !["active", "ready", "empty"].includes(item.state)
      )
        fail("source_unavailable");
      selectedItems.set(sourceKey(b.ref), item!);
    }
    let packet: Json | null = null;
    if (selectedItems.size > 0) {
      packet = await this.workspace().preparePersistentConsent({
        ...this.control(context),
        resources: [...selectedItems.values()].map(({ ref, sourceEpoch, revision }) => ({
          ref,
          sourceEpoch,
          revision,
          state: "active",
        })),
      });
      this.assert();
      await this.send(connection, packet, false);
    }
    const current =
      !packet || packet.kind === "no_change" ? context : await this.context(connection);
    if (options.beforeAssign) {
      await options.beforeAssign(current);
      this.assert();
    }
    if (selectedItems.size > 0)
      await this.publishMissingResources(connection, current, selectedItems, catalogue);
  }

  private async publishMissingResources(
    connection: PersistentConnection,
    current: Json,
    selectedItems: Map<string, Json>,
    catalogue: Awaited<ReturnType<PersistentExperienceController["catalogue"]>>,
  ): Promise<void> {
    const serverPublished = Array.isArray(current.publishedResources)
      ? current.publishedResources
      : [];
    const unconfirmed: Json[] = [];
    for (const item of selectedItems.values()) {
      const permission = current.policy?.permissions?.find(
        (p: Json) =>
          p.status === "active" && same(p.ref, item.ref) && p.sourceEpoch === item.sourceEpoch,
      );
      const id = current.identityState.identity;
      const expectedSnapshotId = item.ref.kind === "holdings" ? (item.snapshotId ?? null) : null;
      const confirmedLocal =
        permission &&
        this.workspace().hasConfirmedResourcePublication?.({
          vaultId: id.vaultId,
          rootKeyId: id.rootKeyId,
          connectionId: id.connectionId,
          bindingFingerprint: id.bindingFingerprint,
          permissionId: permission.permissionId,
          permissionEpoch: permission.permissionEpoch,
          ref: item.ref,
          sourceEpoch: item.sourceEpoch,
          revision: item.revision,
          snapshotId: expectedSnapshotId,
        });
      const confirmedServer =
        permission &&
        serverPublished.some((pub: Json) => {
          const ctx = pub?.context;
          return (
            ctx &&
            ctx.vaultId === id.vaultId &&
            ctx.rootKeyId === id.rootKeyId &&
            ctx.connectionId === id.connectionId &&
            ctx.bindingFingerprint === id.bindingFingerprint &&
            ctx.permissionId === permission.permissionId &&
            ctx.permissionEpoch === permission.permissionEpoch &&
            ctx.sourceEpoch === item.sourceEpoch &&
            ctx.sourceRevision === item.revision &&
            same(ctx.ref, item.ref) &&
            (item.ref.kind !== "holdings" || ctx.objectId === expectedSnapshotId)
          );
        });
      if (!confirmedLocal && !confirmedServer) unconfirmed.push(item);
    }
    if (
      unconfirmed.length > 1 &&
      this.publishResource === PersistentExperienceController.prototype.publishResource
    ) {
      const sources = await Promise.all(
        unconfirmed.map((item) => this.readPublicationSource(item)),
      );
      const after = await this.catalogue();
      for (let i = 0; i < unconfirmed.length; i++)
        await this.publishResource(
          connection,
          current,
          unconfirmed[i],
          catalogue,
          true,
          sources[i],
          after,
        );
    } else {
      for (const item of unconfirmed)
        await this.publishResource(connection, current, item, catalogue, true);
    }
  }
  private async publishResource(
    connection: PersistentConnection,
    context: Json,
    item: Json,
    discovered?: Awaited<ReturnType<PersistentExperienceController["catalogue"]>>,
    followAdvance = false,
    preparedSource?: AgentPreparationSource | null,
    verifiedAfterCatalogue?: Awaited<ReturnType<PersistentExperienceController["catalogue"]>>,
  ): Promise<void> {
    const before = discovered ?? (await this.catalogue());
    const find = (catalogue: typeof before) =>
      catalogue.groups
        .flatMap((group) => group.items)
        .find((entry) => entry.ref && same(entry.ref, item.ref));
    if (!same(find(before), item)) fail("source_unavailable");
    const source = preparedSource ?? (await this.readPublicationSource(item));
    const after = verifiedAfterCatalogue ?? (await this.catalogue());
    const latest = find(after);
    if (!source || !same(latest, item)) {
      if (
        followAdvance &&
        latest &&
        latest.sourceEpoch === item.sourceEpoch &&
        latest.revision !== null &&
        latest.revision > item.revision &&
        ["active", "ready", "empty"].includes(latest.state)
      ) {
        // Re-read the new revision once. Never carry old content across revisions or epochs.
        return await this.publishResource(connection, context, latest, after);
      }
      return fail("source_unavailable");
    }
    const packet = await this.workspace().preparePersistentResource({
      ...this.control(context),
      source,
    });
    this.assert();
    await this.send(connection, packet, false);
  }
  private async readPublicationSource(item: Json, requireWatchlistRevision = false) {
    if (item.ref.kind === "holdings") {
      if (!item.snapshotId) fail("source_unavailable");
      const vault = this.vault();
      if (vault.userAuthority) {
        await this.workspace().synchronizeHoldingAuthority(
          { resourceRef: item.ref, sourceEpoch: item.sourceEpoch },
          this.signal,
          vault,
        );
      } else {
        const authority = await this.request("/api/v2/vaults/current/authority-token", {
          method: "POST",
          json: { contractVersion: PERSISTENT_CONTRACT },
        });
        await this.api(
          "portfolio",
          `/api/v2/holdings/sources/${item.ref.resourceId}/authority-sync`,
          {
            method: "POST",
            json: { contractVersion: PERSISTENT_CONTRACT },
            headers: { "X-FolioView-Authority-Delegation": authority.token },
          },
        );
      }
      this.assert();
      const snapshot = await this.api(
        "portfolio",
        `/api/v2/holdings/sources/${item.ref.resourceId}/snapshots/${item.snapshotId}`,
      );
      this.assert();
      return {
        kind: "holdings" as const,
        ref: item.ref,
        sourceEpoch: item!.sourceEpoch,
        revision: item!.revision,
        snapshot,
      };
    } else {
      const kind = item.ref.kind as "watchlist" | "channel_follows";
      const raw = await this.api(
        "user",
        kind === "watchlist"
          ? requireWatchlistRevision
            ? "/api/v1/watchlist?includeRevision=true"
            : "/api/v1/watchlist"
          : "/api/v1/channel-follows",
      );
      this.assert();
      const response =
        kind === "watchlist"
          ? requireWatchlistRevision
            ? readResourceWatchlistSnapshot(raw)
            : readResourceWatchlist(raw)
          : readChannelFollows(raw);
      const revision = "revision" in response ? response.revision : undefined;
      if (
        (requireWatchlistRevision || kind === "channel_follows") &&
        (typeof revision !== "number" || revision !== item.revision)
      )
        return null;
      return {
        kind,
        ref: item.ref,
        sourceEpoch: item!.sourceEpoch,
        revision: item!.revision,
        fetchedAt: new Date().toISOString(),
        sourceAsOf: null,
        response:
          typeof revision === "number"
            ? { items: response.items, limit: response.limit, revision }
            : { items: response.items, limit: response.limit },
      };
    }
  }
  private async readUserResource(
    item: Json,
    requireWatchlistRevision = false,
  ): Promise<Extract<AgentPreparationSource, { kind: "watchlist" | "channel_follows" }>> {
    const source = await this.readPublicationSource(item, requireWatchlistRevision);
    if (!source || source.kind === "holdings") return fail("source_unavailable");
    return source;
  }
  async syncSavedHoldings(saved: SavedHoldingsRevision) {
    return (await this.syncSavedResource(saved)) ?? fail("source_unavailable");
  }
  async syncSavedChannelFollows(saved: SavedChannelFollowsRevision) {
    return this.syncSavedResource(saved);
  }
  async syncSavedWatchlist(saved: SavedWatchlistRevision) {
    return this.syncSavedResource(saved);
  }
  private async syncSavedResource(
    saved: SavedHoldingsRevision | SavedChannelFollowsRevision | SavedWatchlistRevision,
  ) {
    const vaultId = this.vault().vaultId;
    if (
      saved.vaultId !== vaultId ||
      saved.owner !== this.workspace().owner ||
      !Number.isSafeInteger(saved.revision) ||
      saved.revision < 1
    )
      fail("verification_failed");
    const summary = await this.request(`/api/v3/provider-connections/${vaultId}/summary`);
    if (!connectionSummary(summary, vaultId)) return fail("invalid_response");
    const connections = ALL_PROVIDERS.flatMap((provider) => {
      const slot = summary.providers[provider]?.slot;
      const candidates = summary.connections.filter(
        (connection) =>
          connection.provider === provider &&
          connection.vaultId === vaultId &&
          connection.status === "active" &&
          (!slot ||
            (slot.currentCredential?.connectionId === connection.connectionId &&
              slot.currentCredential.clientId === connection.clientId)),
      );
      return candidates.length === 1 ? candidates : [];
    });
    if (!connections.length) return 0;
    const catalogue = await this.catalogue();
    const holdings = "source" in saved ? saved.source : null;
    const watchlist = "kind" in saved && saved.kind === "watchlist";
    const userKind = watchlist ? "watchlist" : "channel_follows";
    const objectType = holdings ? "holdings_snapshot" : `${userKind}_evidence`;
    const unconfirmed = !("source" in saved) && !saved.confirmed;
    const item = holdings
      ? catalogue.groups
          .flatMap((group) => group.items)
          .find((entry) => entry.ref && same(entry.ref, holdings.resourceRef))
      : catalogue.groups.find((group) => group.kind === userKind)?.items[0];
    if (!item) return fail("source_unavailable");
    if (
      unconfirmed &&
      (item.state === "uninitialized" || (item.revision !== null && item.revision < saved.revision))
    )
      return null;
    if (holdings && (item.sourceEpoch !== holdings.sourceEpoch || item.state !== "active"))
      return 0;
    if (
      !item.ref ||
      item.sourceEpoch === null ||
      item.revision === null ||
      item.revision < saved.revision ||
      (holdings ? !item.snapshotId : !["ready", "empty"].includes(item.state))
    )
      return fail("source_unavailable");

    let published = 0;
    let pendingError: unknown;
    let userSource:
      Awaited<ReturnType<PersistentExperienceController["readUserResource"]>> | undefined;
    for (const connection of connections) {
      try {
        const context = await this.context(connection);
        const permission = context.policy?.permissions.find(
          (permission: Json) =>
            permission.status === "active" &&
            permission.versionPolicy === "current_and_future" &&
            permission.sourceEpoch === item.sourceEpoch &&
            permission.fromRevision <= item.revision! &&
            same(permission.ref, item.ref),
        );
        if (!permission) continue;
        const credential = summary.credentials.find(
          (entry) => entry.connectionId === connection.connectionId,
        );
        if (!credential) return fail("connection_unavailable");
        const { verified } = await this.inspectCredential(connection, credential.state);
        if (!["active", "expiring"].includes(verified.status))
          return fail("connection_unavailable");

        const pending = await this.workspace().loadPersistentPending(context.actor);
        this.assert();
        if (pending) {
          if (
            pending.kind !== "publication" ||
            pending.context?.objectType !== objectType ||
            !same(pending.context.ref, item.ref) ||
            pending.context.sourceEpoch !== item.sourceEpoch ||
            pending.context.sourceRevision > item.revision
          )
            return fail("persistent_operation_pending");
          if (pending.context.sourceRevision < item.revision) {
            const newerSource: AgentPreparationSource = holdings
              ? {
                  kind: "holdings",
                  ref: holdings.resourceRef,
                  sourceEpoch: item.sourceEpoch,
                  revision: item.revision,
                  snapshot: await this.api(
                    "portfolio",
                    `/api/v2/holdings/sources/${holdings.resourceRef.resourceId}/snapshots/${item.snapshotId}`,
                  ),
                }
              : (userSource ??= await this.readUserResource(item, watchlist));
            await this.settleOlderResourcePublication(
              connection,
              context.actor,
              pending,
              newerSource,
            );
          } else {
            if (
              pending.context.permissionId !== permission.permissionId ||
              pending.context.permissionEpoch !== permission.permissionEpoch
            )
              return fail("persistent_operation_pending");
            await this.resume(connection);
            if (pending.context.registrySequence >= this.vault().registryHistory.length) {
              published++;
              continue;
            }
          }
        }
        if (!holdings) userSource ??= await this.readUserResource(item, watchlist);
        await this.publishResource(connection, context, item, catalogue, false, userSource);
        published++;
      } catch (error) {
        this.assert();
        pendingError ??= error;
      }
    }
    if (pendingError) throw pendingError;
    return published;
  }

  private async settleOlderResourcePublication(
    connection: PersistentConnection,
    actor: { connectionId: string; clientId: string },
    pending: Json,
    newerSource: AgentPreparationSource,
  ) {
    try {
      const receipt = await this.request(
        `/api/v2/persistent-content/${connection.vaultId}/connections/${connection.connectionId}/operations/${pending.operationId}`,
      );
      await this.workspace().finishPersistentPending(actor, receipt);
    } catch (error) {
      if (!(error instanceof PersistentExperienceError) || error.code !== "not_found") throw error;
      const archived = await this.workspace().archiveSupersededPersistentPublication({
        actor,
        newerSource,
        expectedOperationId: pending.operationId,
        expectedFingerprint: pending.fingerprint,
      });
      if (!archived) fail("persistent_operation_pending");
    }
    this.assert();
  }

  async synchronize(connection: PersistentConnection, includeTasks = true) {
    await this.resume(connection);
    const context = await this.context(connection),
      catalogue = await this.catalogue();
    for (const permission of context.policy?.permissions ?? []) {
      if (permission.status !== "active" || permission.versionPolicy !== "current_and_future")
        continue;
      const item = catalogue.groups
        .flatMap((g) => g.items)
        .find((i) => (i.ref ? sourceKey(i.ref) : "") === sourceKey(permission.ref));
      if (
        !item ||
        item.sourceEpoch !== permission.sourceEpoch ||
        item.revision === null ||
        item.revision < permission.fromRevision ||
        !["active", "ready", "empty"].includes(item.state)
      )
        continue;
      await this.publishResource(connection, context, item);
    }
    if (!includeTasks) return;
    const tasks = await this.tasks();
    for (const task of tasks) {
      const selected = task.authority.taskCenter?.assignments?.find(
        (r: Json) =>
          r.assignment.credential.connectionId === connection.connectionId &&
          r.plan?.currentAssignment,
      );
      const authority = selected?.authority ?? task.authority.authority;
      if (!authority || authority.context.connectionId !== connection.connectionId) continue;
      const currentAuthority = task.authority.taskCenter
        ? await this.taskAuthority(connection, task)
        : task.authority;
      const p = await this.workspace().preparePersistentTask({
        ...this.control(context),
        authority: currentAuthority,
        task: task.packet,
        resultPolicy: authority.context.resultPolicy,
        allowReassign: false,
      });
      this.assert();
      await this.send(connection, p);
    }
  }
  async revoke(connection: PersistentConnection, permissionIds: string[]) {
    const context = await this.context(connection);
    const p = await this.workspace().preparePersistentRevocation({
      ...this.control(context),
      permissionIds,
    });
    this.assert();
    await this.send(connection, p);
  }
  async plan(connection: PersistentConnection, taskId: string) {
    const state = await this.request(
      `/api/v2/persistent-plans/${connection.vaultId}/${connection.connectionId}/${taskId}`,
    );
    const identityState = await this.request(this.base(connection));
    return { state, identityState };
  }
  async directEnrollProvider(provider: ProviderId, providerState?: Json) {
    const v = this.vault();
    const hubOrigin = this.currentHubOrigin() || this.currentBrandOrigin();
    if (!hubOrigin) fail("verification_failed");
    const currentState =
      providerState ??
      (await this.request(`/api/v3/provider-connections/${v.vaultId}/${provider}`));
    const prepared = await this.workspace().prepareDirectProviderSlot({
      provider,
      hubOrigin,
      providerState: currentState,
    });
    this.assert();
    if (prepared.registryUpdate) {
      await this.applyRegistryUpdate(prepared.registryUpdate, prepared.operationId);
    }
    return this.request(`/api/v3/provider-connections/${v.vaultId}/${provider}/direct-enroll`, {
      method: "POST",
      json: prepared.body,
      headers: { "Idempotency-Key": prepared.operationId },
    });
  }
  async prepareMcpV4Completion(pending: Json, includeHoldings = false) {
    const consentSources: Json[] = [];
    if (includeHoldings) {
      const catalogue = await this.catalogue();
      for (const group of catalogue.groups) {
        if (group.kind !== "holdings") continue;
        for (const item of group.items) {
          if (item.ref && item.sourceEpoch && item.revision !== null) {
            consentSources.push({
              ref: item.ref,
              sourceEpoch: item.sourceEpoch,
              revision: item.revision,
            });
          }
        }
      }
    }
    const prepared = await this.workspace().prepareMcpV4Authorization({
      pending,
      ...(consentSources.length ? { consentSources } : {}),
    });
    this.assert();
    if (prepared.registryUpdate) {
      await this.applyRegistryUpdate(prepared.registryUpdate, prepared.operationId);
    }
    return prepared;
  }
  async saveByok(provider: ProviderId, apiKey: string, defaultModelId?: string | null) {
    const v = this.vault();
    return this.request(`/api/v3/provider-connections/${v.vaultId}/${provider}/byok`, {
      method: "PUT",
      json: {
        contractVersion: PERSISTENT_CONTRACT,
        apiKey,
        ...(defaultModelId !== undefined ? { defaultModelId } : {}),
      },
    });
  }
  async deleteByok(provider: ProviderId) {
    const v = this.vault();
    return this.request(`/api/v3/provider-connections/${v.vaultId}/${provider}/byok`, {
      method: "DELETE",
    });
  }
  async refreshByokModels(provider: ProviderId) {
    const v = this.vault();
    return this.request(
      `/api/v3/provider-connections/${v.vaultId}/${provider}/byok/refresh-models`,
      { method: "POST", json: { contractVersion: PERSISTENT_CONTRACT } },
    );
  }
  async setByokDefaultModel(provider: ProviderId, modelId: string | null) {
    const v = this.vault();
    return this.request(
      `/api/v3/provider-connections/${v.vaultId}/${provider}/byok/default-model`,
      { method: "PATCH", json: { contractVersion: PERSISTENT_CONTRACT, modelId } },
    );
  }
  async setRoutePreference(provider: ProviderId, preferredRoute: ExecutionRoute) {
    const v = this.vault();
    return this.request(`/api/v3/provider-connections/${v.vaultId}/${provider}/route-preference`, {
      method: "PUT",
      json: { contractVersion: PERSISTENT_CONTRACT, preferredRoute },
    });
  }
  async saveClaudeRoutineTrigger(input: { curlCommand?: string; url?: string; token?: string }) {
    const v = this.vault();
    return this.request(`/api/v3/provider-connections/${v.vaultId}/claude/routine-trigger`, {
      method: "PUT",
      json: {
        contractVersion: PERSISTENT_CONTRACT,
        ...(input.curlCommand !== undefined ? { curlCommand: input.curlCommand } : {}),
        ...(input.url !== undefined ? { url: input.url } : {}),
        ...(input.token !== undefined ? { token: input.token } : {}),
      },
    });
  }
  async deleteClaudeRoutineTrigger() {
    const v = this.vault();
    return this.request(`/api/v3/provider-connections/${v.vaultId}/claude/routine-trigger`, {
      method: "DELETE",
    });
  }
  async readGeminiTrialQuota() {
    const v = this.vault();
    return this.request(`/api/v3/provider-connections/${v.vaultId}/gemini/trial-quota`);
  }
  async readPlaintextInputs(bindings: ResourceBindingMetadata[]): Promise<Json[]> {
    if (!bindings.length) return [];
    const catalogue = await this.catalogue();
    const items = catalogue.groups.flatMap((g) => g.items);
    const results: Json[] = [];
    for (const b of bindings) {
      const item = items.find((i) => i.ref && sourceKey(i.ref) === sourceKey(b.ref));
      if (
        !item ||
        item.sourceEpoch !== b.sourceEpoch ||
        item.revision === null ||
        !["active", "ready", "empty"].includes(item.state)
      ) {
        return fail("source_unavailable");
      }
      const source = await this.readPublicationSource(item, b.ref.kind === "watchlist");
      this.assert();
      if (!source) return fail("source_unavailable");
      if (source.kind === "holdings") {
        const opened = await this.workspace().openHoldingsSnapshot(source.snapshot, {
          resourceRef: source.ref as any,
          sourceEpoch: source.sourceEpoch,
        });
        this.assert();
        results.push({
          ref: source.ref,
          sourceEpoch: source.sourceEpoch,
          revision: source.revision,
          content: opened,
        });
      } else {
        results.push({
          ref: source.ref,
          sourceEpoch: source.sourceEpoch,
          revision: source.revision,
          fetchedAt: source.fetchedAt,
          data: {
            kind: source.kind,
            items: source.response?.items ?? [],
          },
        });
      }
    }
    return results;
  }
  async uploadServerSealedKeys(provider: ProviderId, slot?: Json, allowReenroll = false) {
    const v = this.vault();
    const currentSlot =
      slot ?? (await this.request(`/api/v3/provider-connections/${v.vaultId}/${provider}`)).slot;
    if (!currentSlot?.currentCredential) fail("connection_unavailable");
    let packet: Json;
    try {
      packet = await this.workspace().prepareServerSealedAgentKeys({
        provider,
        slot: currentSlot,
      });
    } catch (error) {
      const code = (error as { code?: string })?.code ?? (error as Error)?.message;
      if (!allowReenroll || code !== "agent_keys_unavailable") throw error;
      await this.directEnrollProvider(provider);
      const fresh = await this.request(`/api/v3/provider-connections/${v.vaultId}/${provider}`);
      if (!fresh.slot?.currentCredential) fail("connection_unavailable");
      packet = await this.workspace().prepareServerSealedAgentKeys({
        provider,
        slot: fresh.slot,
      });
    }
    this.assert();
    return this.request(
      `/api/v3/provider-connections/${v.vaultId}/${provider}/server-sealed-keys`,
      {
        method: "PUT",
        json: packet,
      },
    );
  }
  async deleteServerSealedKeys(provider: ProviderId) {
    const v = this.vault();
    return this.request(
      `/api/v3/provider-connections/${v.vaultId}/${provider}/server-sealed-keys`,
      {
        method: "DELETE",
      },
    );
  }
}
