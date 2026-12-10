"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { MANUAL_QUOTES_PATH, useAuth } from "@/components/AuthProvider";
import type { SavedHoldingsRevision } from "@/lib/persistent-experience-controller";
import type { Instrument } from "@/lib/holdings-valuation";
import {
  HOLDINGS_CSV_MAX_BYTES,
  HoldingsCsvError,
  parseHoldingsCsv,
  selectHoldingsAccounts,
  type HoldingsCsvPreview,
} from "@/lib/holdings-csv";
import {
  asFacts,
  bindFacts,
  editCash,
  editHoldings,
  factsContent,
  holdingsChanges,
  importHoldings,
  restoreHoldings,
  type CashEdit,
  type HoldingsFacts,
  type HoldingsPreview,
  type PositionEdit,
  type SavedHoldings,
  type SnapshotReference,
} from "@/lib/holdings-facts";
import {
  HOLDINGS_NOTE_PROFILE,
  holdingsNotePath,
  isValidSnapshotNoteText,
  normalizeSnapshotNoteInput,
} from "@/lib/holdings-history";
import {
  holdingsViewPath,
  holdingsViewExpectation,
  parseHoldingsView,
  type HoldingsView,
} from "@/lib/holdings-view";
import {
  WorkspaceDisplayCache,
  boundedJson,
  hasFreshWorkspaceDisplay,
  untilSignal,
} from "@/lib/workspace-cache";
import {
  resourceDisplaySnapshot,
  verifiedDisplayVault,
  type VerifiedDisplayVault,
  type ResourceDisplayAccess,
  type ResourceDisplaySnapshot,
} from "@/lib/resource-display";
import { EncryptedVaultSession } from "@/lib/encrypted-vault";
import { decodeTransportHistory } from "@/lib/reference-history";
import {
  HOLDINGS_REGISTRATION_PROFILE,
  OWNER_CURRENT_PATH,
  OWNER_CURRENT_PROFILE,
  REGISTRY_UPDATE_PROFILE,
  USER_ARCHIVE_LIFECYCLE_PROFILE,
  USER_KEY_RENEWAL_PROFILE,
} from "@/lib/user-recovery-route";
import {
  createVaultPasskey,
  replaceVaultPasskey,
  unlockVaultPasskey,
  type PasskeyMaterial,
  type PasskeyMethod,
  type PasskeyOptions,
} from "@/lib/encrypted-passkey";
import type {
  ChannelFollowsAgentSync,
  UserListAgentSync,
  Json,
  HoldingsAgentSync,
  OpenResultArgs,
  PendingSnapshot,
  SnapshotResponse,
  ResultMetadata,
  ResultStateChanges,
  Source,
  EncryptedTask,
  PendingTask,
  PendingUploadCancellation,
  UploadCancellationKind,
  TaskContent,
  TaskDraft,
  ResourceBindingMetadata,
  AgentAnchor,
  HelperPublicOffer,
  AgentRegistration,
  AgentGrantArgs,
  AgentPreparationArgs,
  Vault,
  UserVaultProof,
  VaultManagementSummary,
  DeviceChangePacket,
  VaultLifecycleState,
  ArchiveChangePacket,
  ArchiveWithdrawalPacket,
  ArchiveDeletionPacket,
  KeyRenewalSummary,
  KeyRenewalPacket,
  SourceMutationAction,
  SourceMutationPacket,
  SourceMutationReceipt,
  SourceCreationPacket,
} from "@/lib/encrypted-types";

const CONTRACT = "folioview.agent-workspace.v2.0";
const contractHeaders = { "X-FolioView-Contract": CONTRACT };
type Phase =
  | "checking"
  | "needs-vault"
  | "locked"
  | "needs-device"
  | "unlocked"
  | "renewal-only"
  | "archive-pending"
  | "archive-deleted";
type Busy =
  | "loading"
  | "creating"
  | "unlocking"
  | "parsing"
  | "saving"
  | "reading"
  | "recovering"
  | "managing"
  | "verifying"
  | "enrolling"
  | "changing-passkey"
  | "exporting-recovery"
  | "restoring-recovery"
  | "reviewing-renewal"
  | "renewing-keys"
  | "cancelling-renewal"
  | "changing-source"
  | "reviewing-archive-deletion"
  | "deleting-archive"
  | "checking-archive-deletion"
  | "withdrawing-archive-deletion"
  | null;
type SourceMetadata = {
  source: Source;
  authorityVersion: number;
  revision: number;
  snapshotId: string | null;
  snapshotSourceEpoch: number | null;
  state: "active" | "revoking" | "disconnected" | "deleted";
  pendingMutationId: string | null;
};
type SourceReview = { action: SourceMutationAction; source: Source; authorityVersion: number };
type DeviceReview = {
  action: "revoke" | "rotate";
  deviceId: string;
  registrySequence: number;
  checkpointDigest: string;
};
type ArchiveDeletionReview = Pick<
  VaultLifecycleState,
  | "vaultId"
  | "rootKeyId"
  | "vaultVersion"
  | "lifecycleVersion"
  | "archiveRevision"
  | "archiveDigest"
  | "registrySequence"
  | "checkpointDigest"
  | "keyEpoch"
>;
type State = {
  archiveDeletionError: string;
  archiveDeletionReview: ArchiveDeletionReview | null;
  archiveDeletion: {
    operationId: string;
    outcome: import("@/lib/encrypted-types").ArchiveDeletionOutcome;
    canWithdraw: boolean;
    withdrawalPending: boolean;
  } | null;
  owner: string | null;
  phase: Phase;
  busy: Busy;
  vault: Vault | null;
  verifiedDisplay: VerifiedDisplayVault | null;
  sources: Source[];
  selectedSourceId: string | null;
  newSource: boolean;
  sourceMetadata: SourceMetadata | null;
  sourceReview: SourceReview | null;
  sourceMutation: {
    operationId: string;
    action: SourceMutationAction;
    sourceEpoch: number;
    state: "prepared" | "pending";
  } | null;
  sourceCreationId: string | null;
  staleSourceMutation: boolean;
  preview: HoldingsPreview | null;
  importPreview: HoldingsCsvPreview | null;
  content: SavedHoldings | null;
  hasPending: boolean;
  discardOperationId: string | null;
  error: string;
  errorRow: number | null;
  notice: string;
  canWriteState: boolean;
  keyManagement: VaultManagementSummary | null;
  deviceReview: DeviceReview | null;
  deviceChange: DeviceChangePacket | null;
  needsDeviceApproval: boolean;
  registrationForResults: boolean;
  recoveryCheck: { rootKeyId: string; registrySequence: number; checkedAt: string } | null;
  keyNotice: string;
  recoveryExport: {
    file: string;
    code: string;
    createdAt: string;
    vaultId: string;
    rootKeyId: string;
  } | null;
  archiveChange: {
    operationId: string;
    mode: "passkey_change" | "recovery";
    state: "ready" | "applied" | "conflict";
  } | null;
  keyRenewal: KeyRenewalSummary | null;
  keyRenewalCancellation: boolean;
  keyRenewalFailure: boolean;
  renewalHoldings: { sourceId: string; operationId: string; status: "saved" | "unknown" } | null;
  renewalTask: { taskId: string; operationId: string; status: "saved" | "unknown" } | null;
  uploadCancellation: {
    kind: UploadCancellationKind;
    slot: string;
    cancellationId: string;
    outcome?: "saved" | "cancelled";
  } | null;
  uploadCancellationReview: {
    kind: UploadCancellationKind;
    slot: string;
    operationId: string;
  } | null;
};
const empty: State = {
  archiveDeletionError: "",
  archiveDeletionReview: null,
  archiveDeletion: null,
  owner: null,
  phase: "checking",
  busy: null,
  vault: null,
  verifiedDisplay: null,
  sources: [],
  selectedSourceId: null,
  newSource: false,
  sourceMetadata: null,
  sourceReview: null,
  sourceMutation: null,
  sourceCreationId: null,
  staleSourceMutation: false,
  preview: null,
  importPreview: null,
  content: null,
  hasPending: false,
  discardOperationId: null,
  error: "",
  errorRow: null,
  notice: "",
  canWriteState: false,
  keyManagement: null,
  deviceReview: null,
  deviceChange: null,
  needsDeviceApproval: false,
  registrationForResults: false,
  recoveryCheck: null,
  keyNotice: "",
  recoveryExport: null,
  archiveChange: null,
  keyRenewal: null,
  keyRenewalCancellation: false,
  keyRenewalFailure: false,
  renewalHoldings: null,
  renewalTask: null,
  uploadCancellation: null,
  uploadCancellationReview: null,
};
class WorkspaceError extends Error {
  constructor(public readonly code: string) {
    super(code);
  }
}
function id(prefix: string) {
  return `${prefix}_${globalThis.crypto.randomUUID().replaceAll("-", "")}`;
}
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function requireArchive(archive: Vault["archive"]) {
  if (!archive) throw new WorkspaceError("archive_deleted");
  return archive;
}
function lockedPhase(state: Pick<State, "vault" | "archiveDeletion">): Phase {
  return state.archiveDeletion
    ? "archive-pending"
    : !state.vault
      ? "needs-vault"
      : state.vault.archive === null
        ? "archive-deleted"
        : "locked";
}
function sameSource(left: unknown, right: Source["resourceRef"]) {
  return (
    record(left) &&
    ["kind", "sourceService", "resourceId", "incarnation"].every(
      (key) => left[key] === right[key as keyof typeof right],
    )
  );
}
function selectedSource(sources: Source[], selected: string | null) {
  return selected
    ? sources.find((source) => source.resourceRef.resourceId === selected)
    : sources.at(-1);
}
const operationId = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{22,128}$/.test(value);
const positive = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) > 0;
function sourceMetadata(value: unknown, source: Source, vault: Vault): SourceMetadata {
  if (
    !record(value) ||
    value.contractVersion !== CONTRACT ||
    !record(value.resourceRef) ||
    Object.keys(value.resourceRef).length !== 4 ||
    !sameSource(value.resourceRef, source.resourceRef) ||
    value.sourceId !== source.resourceRef.resourceId ||
    value.vaultId !== vault.vaultId ||
    typeof value.ownerSubject !== "string" ||
    !/^[a-f0-9]{64}$/.test(value.ownerSubject) ||
    (requireArchive(vault.archive).ownerSubject &&
      value.ownerSubject !== requireArchive(vault.archive).ownerSubject) ||
    !positive(value.sourceEpoch) ||
    !positive(value.authorityVersion) ||
    !Number.isSafeInteger(value.revision) ||
    Number(value.revision) < 0 ||
    !(
      value.snapshotId === null ||
      (typeof value.snapshotId === "string" &&
        /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value.snapshotId))
    ) ||
    !(
      value.snapshotSourceEpoch === null ||
      (positive(value.snapshotSourceEpoch) && value.snapshotSourceEpoch <= value.sourceEpoch)
    ) ||
    typeof value.state !== "string" ||
    !["active", "revoking", "disconnected", "deleted"].includes(value.state) ||
    (value.state === "revoking"
      ? !operationId(value.pendingMutationId)
      : value.pendingMutationId !== null) ||
    (value.state === "revoking"
      ? ![source.sourceEpoch, source.sourceEpoch + 1].includes(value.sourceEpoch)
      : value.sourceEpoch !== source.sourceEpoch)
  )
    throw new WorkspaceError("invalid_response");
  return {
    source: { resourceRef: source.resourceRef, sourceEpoch: value.sourceEpoch },
    authorityVersion: value.authorityVersion,
    revision: value.revision as number,
    snapshotId: value.snapshotId as string | null,
    snapshotSourceEpoch: value.snapshotSourceEpoch as number | null,
    state: value.state as SourceMetadata["state"],
    pendingMutationId: value.pendingMutationId as string | null,
  };
}
function mutationReceipt(
  value: unknown,
  source: Source,
  expectedOperation: string,
): SourceMutationReceipt {
  const time = (v: unknown) =>
    typeof v === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/.test(v) &&
    Number.isFinite(Date.parse(v)) &&
    new Date(v).toISOString().slice(0, 19) === v.slice(0, 19);
  if (
    !record(value) ||
    Object.keys(value).sort().join(",") !==
      "action,completedAt,contractVersion,operationId,requestedAt,resourceRef,sourceEpoch,state" ||
    value.contractVersion !== CONTRACT ||
    !operationId(value.operationId) ||
    value.operationId !== expectedOperation ||
    typeof value.action !== "string" ||
    !["fence", "disconnect", "delete"].includes(value.action) ||
    !record(value.resourceRef) ||
    Object.keys(value.resourceRef).length !== 4 ||
    !sameSource(value.resourceRef, source.resourceRef) ||
    !positive(value.sourceEpoch) ||
    value.sourceEpoch !== source.sourceEpoch ||
    !time(value.requestedAt) ||
    !(
      (value.state === "pending" && value.completedAt === null) ||
      (value.state === "acknowledged" &&
        time(value.completedAt) &&
        Date.parse(value.completedAt as string) >= Date.parse(value.requestedAt as string))
    )
  )
    throw new WorkspaceError("invalid_response");
  return value as SourceMutationReceipt;
}
async function userArchiveOwner(uid: string | null | undefined, vault?: Vault) {
  if (vault?.archive) return vault.archive.ownerSubject;
  if (!uid) throw new WorkspaceError("unlock_required");
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(uid));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function aggregate(value: unknown): { vault: Vault | null; sources: Source[] } {
  if (
    !record(value) ||
    value.contractVersion !== CONTRACT ||
    !Array.isArray(value.sources) ||
    value.sources.length > 10 ||
    !(value.vault === null || record(value.vault))
  )
    throw new WorkspaceError("invalid_response");
  const seen = new Set<string>();
  for (const source of value.sources) {
    if (
      !record(source) ||
      !record(source.resourceRef) ||
      source.resourceRef.kind !== "holdings" ||
      source.resourceRef.sourceService !== "portfolio" ||
      typeof source.resourceRef.resourceId !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(source.resourceRef.resourceId) ||
      typeof source.resourceRef.incarnation !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(source.resourceRef.incarnation) ||
      !Number.isSafeInteger(source.sourceEpoch) ||
      (source.sourceEpoch as number) < 1 ||
      seen.has(source.resourceRef.resourceId)
    )
      throw new WorkspaceError("invalid_response");
    seen.add(source.resourceRef.resourceId);
  }
  if (!value.vault && value.sources.length) throw new WorkspaceError("invalid_response");
  return { vault: value.vault as Vault | null, sources: value.sources as Source[] };
}
function errorCode(error: unknown): string {
  if (error instanceof HoldingsCsvError) return error.code;
  if (record(error) && typeof error.code === "string" && /^[a-z_]{1,80}$/.test(error.code)) {
    return error.code;
  }
  return "request_failed";
}

function editingBase(before: State): HoldingsPreview["base"] {
  if (before.newSource || !before.sources.length) return undefined;
  const metadata = before.sourceMetadata;
  if (!metadata || metadata.state !== "active") throw new WorkspaceError("source_change_blocked");
  if (!metadata.snapshotId) {
    if (metadata.revision !== 0 || before.content) throw new WorkspaceError("version_conflict");
    return undefined;
  }
  if (before.content?.data.snapshotId !== metadata.snapshotId)
    throw new WorkspaceError("version_conflict");
  return {
    snapshotId: metadata.snapshotId,
    sourceRevision: metadata.revision,
    sourceId: metadata.source.resourceRef.resourceId,
    incarnation: metadata.source.resourceRef.incarnation,
    sourceEpoch: metadata.source.sourceEpoch,
    authorityVersion: metadata.authorityVersion,
  };
}
function editingScope(before: State, generation: number) {
  return JSON.stringify([
    before.owner,
    generation,
    before.vault?.vaultId,
    before.selectedSourceId,
    before.newSource,
    before.sourceMetadata?.source.sourceEpoch,
    before.sourceMetadata?.revision,
    before.sourceMetadata?.authorityVersion,
    before.content?.data.snapshotId,
  ]);
}
function importDraft(
  raw: HoldingsCsvPreview,
  before: State,
  plan?: { mode: "replace" | "merge"; overwriteManual: boolean },
): HoldingsPreview {
  // Keep compatibility for legacy previews; the current CSV caller explicitly requests facts.
  if (!raw.facts) return raw;
  const base = before.preview?.intent === "import" ? before.preview.base : editingBase(before);
  const existing = before.content ? asFacts(before.content) : null;
  const differences = existing ? holdingsChanges(existing, raw.facts) : [];
  const protectedManualCount = differences.filter((row) => row.manualConflict).length;
  const mode = plan?.mode ?? (protectedManualCount ? "merge" : "replace");
  const overwriteManual = plan?.overwriteManual ?? false;
  // This constructs a local review only. Replace cannot be saved without its explicit consent below.
  const content = importHoldings({
    incoming: raw.facts,
    current: before.content,
    base: base ?? null,
    mode,
    overwriteManual: mode === "replace" || overwriteManual,
  });
  return {
    ...raw,
    intent: "import",
    base,
    resourceContent: content,
    importPlan: { mode, overwriteManual, protectedManualCount },
    changes: existing ? holdingsChanges(existing, content) : [],
  };
}

export function useHoldingsWorkspace(
  start = true,
  onSavedHoldings?: (saved: SavedHoldingsRevision) => void,
) {
  const auth = useAuth();
  const owner = auth.status === "authenticated" && auth.profile ? auth.sessionKey : null;
  const requestPrivate = auth.requestPrivate;
  const refreshMarketQuotes = useCallback(
    (instruments: Instrument[], signal: AbortSignal) => {
      if (!owner) return Promise.reject(new Error("Sign in to refresh quotes"));
      return requestPrivate("market", MANUAL_QUOTES_PATH, owner, {
        method: "POST",
        signal,
        json: { instruments },
      });
    },
    [owner, requestPrivate],
  );
  const uid = owner ? auth.profile!.uid : null;
  const configured = auth.agentHubConfigured;
  const holdingsConfigured = auth.portfolioConfigured && configured;
  const capabilitiesRef = useRef({ hub: configured, portfolio: auth.portfolioConfigured });
  capabilitiesRef.current = { hub: configured, portfolio: auth.portfolioConfigured };
  const ownerRef = useRef(owner);
  ownerRef.current = owner;
  const uidRef = useRef(uid);
  uidRef.current = uid;
  const [state, setState] = useState<State>(empty);
  const [sharedUnlockOwner, setSharedUnlockOwner] = useState<string | null>(null);
  const stateRef = useRef(state);
  stateRef.current = state;
  const serial = useRef(0);
  const current = useRef<{
    serial: number;
    controller: AbortController;
    busy: Exclude<Busy, null>;
  } | null>(null);
  const session = useRef<{ owner: string; instance: EncryptedVaultSession } | null>(null);
  const pending = useRef<PendingSnapshot | null>(null);
  const displayCache = useRef(new WorkspaceDisplayCache());
  const selectionSerial = useRef(0);
  const verifiedSnapshot = useRef<{
    sourceId: string;
    snapshotId: string;
    sourceEpoch: number;
    revision: number;
    currentEpoch: number;
    authorityVersion: number;
    state: SourceMetadata["state"];
  } | null>(null);
  const vaultGeneration = useRef(0);
  const vaultCheckedAt = useRef<number | null>(null);
  const pausedDisplay = useRef<{
    generation: number;
    vault: State["vault"];
    sourceId: State["selectedSourceId"];
    view: Pick<State, "content" | "sourceMetadata" | "preview" | "importPreview">;
  } | null>(null);
  const resumedDisplayVault = useRef<{
    vault: Vault;
    serial: number;
    checkedAt: number;
  } | null>(null);
  const recoverySession = useRef<EncryptedVaultSession | null>(null);
  const sharedHandlers = useRef({ lock: () => {}, reload: async () => {} });
  const renewalHoldingsReview = useRef<{
    pending: PendingSnapshot;
    receipt: unknown;
    snapshot: SnapshotResponse;
    registrySequence: number;
    checkpointDigest: string;
  } | null>(null);
  const renewalTaskReview = useRef<{
    pending: PendingTask;
    task: EncryptedTask;
    registrySequence: number;
    checkpointDigest: string;
  } | null>(null);
  const uploadCancellation = useRef<PendingUploadCancellation | null>(null);
  const uploadCancellationReview = useRef<{
    kind: UploadCancellationKind;
    slot: string;
    pending: PendingTask | PendingSnapshot;
    registrySequence: number;
    checkpointDigest: string;
  } | null>(null);

  const terminate = useCallback(() => {
    ++vaultGeneration.current;
    vaultCheckedAt.current = null;
    pausedDisplay.current = null;
    resumedDisplayVault.current = null;
    displayCache.current.bind(null);
    session.current?.instance.lock();
    recoverySession.current?.lock();
    recoverySession.current = null;
    session.current = null;
    pending.current = null;
    verifiedSnapshot.current = null;
    renewalHoldingsReview.current = null;
    renewalTaskReview.current = null;
    uploadCancellation.current = null;
    uploadCancellationReview.current = null;
  }, []);

  const perform = useCallback(
    async (
      busy: Exclude<Busy, null>,
      action: (context: { assertActive: () => void; signal: AbortSignal }) => Promise<void>,
    ) => {
      if (
        !owner ||
        !uid ||
        ownerRef.current !== owner ||
        current.current ||
        !configured ||
        !capabilitiesRef.current.hub
      )
        return;
      const controller = new AbortController();
      const call = { serial: ++serial.current, controller, busy };
      current.current = call;
      const owns = () =>
        ownerRef.current === owner &&
        capabilitiesRef.current.hub &&
        serial.current === call.serial &&
        !controller.signal.aborted;
      const assertActive = () => {
        if (!owns()) throw new WorkspaceError("cancelled");
      };
      setState((previous) => ({
        ...(previous.owner === owner ? previous : empty),
        owner,
        busy,
        error: "",
        errorRow: null,
        notice: "",
        discardOperationId: null,
        keyNotice: "",
        recoveryExport: null,
        keyRenewalFailure: false,
        archiveDeletionError: "",
      }));
      const timeout = window.setTimeout(
        () => {
          if (!owns()) return;
          controller.abort();
          ++serial.current;
          current.current = null;
          terminate();
          setState((previous) => ({
            ...previous,
            busy: null,
            phase: lockedPhase(previous),
            archiveDeletionReview: null,
            preview: null,
            importPreview: null,
            content: null,
            sourceMetadata: null,
            sourceReview: null,
            sourceMutation: null,
            hasPending: false,
            discardOperationId: null,
            keyManagement: null,
            deviceReview: null,
            deviceChange: null,
            needsDeviceApproval: false,
            recoveryCheck: null,
            keyNotice: "",
            recoveryExport: null,
            keyRenewal: null,
            renewalHoldings: null,
            renewalTask: null,
            uploadCancellation: null,
            uploadCancellationReview: null,
            keyRenewalCancellation: false,
            keyRenewalFailure:
              previous.phase === "renewal-only" ||
              ["reviewing-renewal", "renewing-keys", "cancelling-renewal"].includes(busy),
            canWriteState: false,
            error: "request_timeout",
            archiveDeletionError: busy.includes("archive") ? "request_timeout" : "",
          }));
        },
        [
          "creating",
          "unlocking",
          "verifying",
          "changing-passkey",
          "restoring-recovery",
          "withdrawing-archive-deletion",
          "reviewing-renewal",
        ].includes(busy)
          ? 180_000
          : 60_000,
      );
      try {
        await action({ assertActive, signal: controller.signal });
      } catch (error) {
        if (!owns()) return;
        const discardKeys =
          busy === "creating" ||
          busy === "unlocking" ||
          busy === "reviewing-renewal" ||
          busy === "deleting-archive" ||
          busy === "withdrawing-archive-deletion" ||
          [
            "untrusted_vault",
            "rollback_detected",
            "registry_conflict",
            "wrong_account",
            "key_revoked",
            "untrusted_lifecycle",
            "archive_session_stale",
          ].includes(errorCode(error));
        if (discardKeys) terminate();
        setState((previous) => ({
          ...previous,
          ...(discardKeys
            ? {
                phase: lockedPhase(previous),
                archiveDeletionReview: null,
                content: null,
                preview: null,
                importPreview: null,
                keyManagement: null,
                deviceReview: null,
                deviceChange: null,
                needsDeviceApproval: false,
                recoveryCheck: null,
                canWriteState: false,
                recoveryExport: null,
                keyRenewal: null,
                renewalHoldings: null,
                renewalTask: null,
                uploadCancellation: null,
                uploadCancellationReview: null,
                keyRenewalCancellation: false,
              }
            : {}),
          ...(["reading", "saving", "changing-source"].includes(busy) &&
          !(
            busy === "reading" &&
            ["service_unavailable", "request_failed"].includes(errorCode(error))
          )
            ? { content: null }
            : {}),
          sourceReview: null,
          ...(["reading", "saving", "changing-source"].includes(busy) &&
          [
            "service_unavailable",
            "invalid_response",
            "version_conflict",
            "session_expired",
            "insufficient_scope",
            "request_failed",
          ].includes(errorCode(error))
            ? { sourceMetadata: null }
            : {}),
          error: errorCode(error),
          archiveDeletionError: busy.includes("archive") ? errorCode(error) : "",
          keyRenewalFailure:
            previous.phase === "renewal-only" ||
            errorCode(error).startsWith("key_renewal_") ||
            ["reviewing-renewal", "renewing-keys", "cancelling-renewal"].includes(busy),
          errorRow: error instanceof HoldingsCsvError ? error.row : null,
        }));
      } finally {
        window.clearTimeout(timeout);
        if (owns()) setState((previous) => ({ ...previous, busy: null }));
        if (current.current === call) current.current = null;
      }
    },
    [owner, uid, configured, terminate],
  );

  const api = useCallback(
    async (
      service: "portfolio" | "agent-hub" | "user",
      path: string,
      signal: AbortSignal,
      options: {
        method?: "GET" | "POST" | "PUT";
        json?: unknown;
        headers?: Record<string, string>;
        allowMissing?: boolean;
      } = {},
      readResponse?: () => Promise<Response>,
    ): Promise<unknown> => {
      if (!owner || ownerRef.current !== owner || signal.aborted)
        throw new WorkspaceError("cancelled");
      const { allowMissing, ...transport } = options;
      const cancelled = () => new WorkspaceError("cancelled");
      const response = await untilSignal(
        readResponse
          ? readResponse()
          : auth.requestPrivate(service, path, owner, {
              ...transport,
              signal,
              headers: { ...contractHeaders, ...(options.headers ?? {}) },
            }),
        signal,
        cancelled,
      );
      const read = async (limit: number) => {
        try {
          return await boundedJson(response, limit, signal, cancelled);
        } catch (error) {
          if (signal.aborted || ownerRef.current !== owner) throw cancelled();
          throw new WorkspaceError("invalid_response");
        }
      };
      if (ownerRef.current !== owner || signal.aborted) throw new WorkspaceError("cancelled");
      if (!response.ok) {
        if (allowMissing && response.status === 404) {
          const value: unknown = await read(16384);
          if (ownerRef.current !== owner || signal.aborted) throw cancelled();
          if (
            !record(value) ||
            value.contractVersion !== CONTRACT ||
            !record(value.error) ||
            value.error.code !== "not_found"
          )
            throw new WorkspaceError("invalid_response");
          return null;
        }
        throw new WorkspaceError(
          response.status === 409
            ? "version_conflict"
            : response.status === 401
              ? "session_expired"
              : response.status === 403
                ? "insufficient_scope"
                : "service_unavailable",
        );
      }
      const value = await read(1048576);
      if (ownerRef.current !== owner || signal.aborted) throw cancelled();
      return value;
    },
    [auth.requestPrivate, owner],
  );

  const ownerSession = useCallback(
    (subject: string, sharedUnlock = true) =>
      new EncryptedVaultSession(subject, {
        sharedUnlock,
        onInvalidated: sharedUnlock ? () => sharedHandlers.current.lock() : undefined,
        readOriginalRegistryHead: (json, signal) =>
          api(
            "user",
            `/api/v3/private-resources/vaults/${json.vaultId}/original-registry-head/read`,
            signal,
            { method: "POST", json, allowMissing: true },
          ),
        readOriginalRegistryPage: (json, signal) =>
          api(
            "user",
            `/api/v3/private-resources/vaults/${json.vaultId}/registry-pages/read`,
            signal,
            {
              method: "POST",
              json,
            },
          ),
      }),
    [api],
  );

  const readCurrent = useCallback(
    async (signal: AbortSignal) => {
      if (uid && auth.ownerCapabilities?.userVault) {
        const ownerSubject = await userArchiveOwner(uid);
        const nonce = crypto.randomUUID().replace(/-/g, "");
        const current = await api("user", OWNER_CURRENT_PATH, signal, {
          method: "POST",
          allowMissing: true,
          json: { contractVersion: CONTRACT, profile: OWNER_CURRENT_PROFILE, ownerSubject, nonce },
        });
        if (current !== null) {
          if (
            !record(current) ||
            current.contractVersion !== CONTRACT ||
            current.profile !== OWNER_CURRENT_PROFILE ||
            current.nonce !== nonce ||
            current.ownerSubject !== ownerSubject ||
            !record(current.vault) ||
            !record(current.proof) ||
            !Array.isArray(current.proof.sources)
          )
            throw new WorkspaceError("invalid_response");
          const proof = current.proof as UserVaultProof;
          let registryHistory: Vault["registryHistory"];
          try {
            registryHistory = decodeTransportHistory<Vault["registryHistory"][number]>(
              current.vault.registryHistory,
            );
          } catch {
            throw new WorkspaceError("invalid_response");
          }
          return aggregate({
            contractVersion: CONTRACT,
            vault: { ...current.vault, registryHistory, userAuthority: proof },
            sources: proof.sources.flatMap((item) =>
              item.state === "active"
                ? [{ resourceRef: item.binding.ref, sourceEpoch: item.binding.sourceEpoch }]
                : [],
            ),
          });
        }
      }
      return aggregate(await api("agent-hub", "/api/v2/vaults/current", signal));
    },
    [api, auth.ownerCapabilities?.userVault, uid],
  );

  const reconcileRemovedSource = useCallback(
    async (
      instance: EncryptedVaultSession,
      fresh: { vault: Vault | null; sources: Source[] },
      packet: SourceMutationPacket,
      signal: AbortSignal,
      assertActive: () => void,
    ) => {
      const ref = packet.source.resourceRef;
      if (
        !fresh.vault ||
        fresh.vault.vaultId !== stateRef.current.vault?.vaultId ||
        fresh.vault.rootKeyId !== stateRef.current.vault.rootKeyId ||
        packet.action !== "delete" ||
        fresh.sources.some((s) => sameSource(s.resourceRef, ref)) ||
        fresh.vault.userAuthority?.sources.some((s) => sameSource(s.binding.ref, ref))
      )
        return false;
      await instance.acceptVault(fresh.vault);
      assertActive();
      const path = `/api/v2/holdings/sources/${ref.resourceId}/mutations/${packet.operationId}`;
      const target = { resourceRef: ref, sourceEpoch: packet.source.sourceEpoch + 1 };
      let receipt = await api("portfolio", path, signal, { allowMissing: true });
      assertActive();
      if (receipt !== null) {
        const checked = mutationReceipt(receipt, target, packet.operationId);
        await instance.verifySourceMutationReceipt(packet, checked);
        assertActive();
        if (checked.state === "pending") {
          receipt = await api("portfolio", path + "/synchronize", signal, {
            method: "POST",
            json: { contractVersion: CONTRACT },
            allowMissing: true,
          });
          assertActive();
        }
      }
      if (receipt === null) await instance.finishAbsentDeletion(packet, signal);
      else
        await instance.finishSourceMutation(
          packet,
          mutationReceipt(receipt, target, packet.operationId),
          signal,
        );
      assertActive();
      return true;
    },
    [api],
  );
  const readUserArchive = useCallback(
    async (vault: Vault, signal: AbortSignal, operationId: string | null) => {
      const nonce = crypto.randomUUID().replace(/-/g, "");
      const ownerSubject = await userArchiveOwner(uid, vault);
      const value = await api(
        "user",
        `/api/v3/private-resources/vaults/${vault.vaultId}/archive-lifecycle/read`,
        signal,
        {
          method: "POST",
          allowMissing: operationId !== null,
          json: {
            contractVersion: CONTRACT,
            profile: USER_ARCHIVE_LIFECYCLE_PROFILE,
            ownerSubject,
            vaultId: vault.vaultId,
            nonce,
            operationId,
          },
        },
      );
      if (value === null && operationId !== null) return null;
      if (
        !record(value) ||
        value.contractVersion !== CONTRACT ||
        value.profile !== USER_ARCHIVE_LIFECYCLE_PROFILE ||
        value.ownerSubject !== ownerSubject ||
        value.vaultId !== vault.vaultId ||
        value.rootKeyId !== vault.rootKeyId ||
        value.nonce !== nonce
      )
        throw new WorkspaceError("invalid_response");
      return value;
    },
    [api, uid],
  );
  const readLifecycle = useCallback(
    async (vault: Vault, signal: AbortSignal): Promise<VaultLifecycleState> => {
      if (!vault.userAuthority)
        return (await api(
          "agent-hub",
          `/api/v2/vaults/${vault.vaultId}/archive`,
          signal,
        )) as VaultLifecycleState;
      const value =
        vault.userAuthority.archiveLifecycle ?? (await readUserArchive(vault, signal, null));
      if (!value || !record(value.state) || !Array.isArray(value.originalCheckpoints))
        throw new WorkspaceError("invalid_response");
      return {
        ...value.state,
        originalCheckpoints: value.originalCheckpoints,
      } as VaultLifecycleState;
    },
    [api, readUserArchive],
  );
  const readArchiveReceipt = useCallback(
    async (vault: Vault, operationId: string, signal: AbortSignal, allowMissing = false) => {
      if (!vault.userAuthority)
        return api(
          "agent-hub",
          `/api/v2/vaults/${vault.vaultId}/archive-operations/${operationId}`,
          signal,
          { allowMissing },
        );
      const value = await readUserArchive(vault, signal, operationId);
      if (value === null && allowMissing) return null;
      if (!value || value.operationId !== operationId || !record(value.receipt))
        throw new WorkspaceError("invalid_response");
      return value.receipt;
    },
    [api, readUserArchive],
  );

  const writeArchiveLifecycle = useCallback(
    async (
      vault: Vault,
      legacyPath: string,
      operationId: string,
      command: ArchiveChangePacket["command"],
      archive: ArchiveChangePacket["archive"] | null,
      signal: AbortSignal,
    ) => {
      if (!vault.userAuthority) {
        await api("agent-hub", legacyPath, signal, {
          method: archive === null ? "POST" : "PUT",
          json:
            archive === null
              ? { contractVersion: CONTRACT, command }
              : { contractVersion: CONTRACT, archive, command },
          headers: { "Idempotency-Key": operationId },
        });
        return;
      }
      await api(
        "user",
        `/api/v3/private-resources/vaults/${vault.vaultId}/archive-lifecycle/advance`,
        signal,
        {
          method: "POST",
          json: {
            contractVersion: CONTRACT,
            profile: USER_ARCHIVE_LIFECYCLE_PROFILE,
            ownerSubject: await userArchiveOwner(uid, vault),
            vaultId: vault.vaultId,
            nonce: crypto.randomUUID().replace(/-/g, ""),
            operationId,
            command,
            archive,
          },
        },
      );
    },
    [api, uid],
  );

  const liveSession = useCallback(
    (allowRenewal = false) => {
      if (
        !owner ||
        ownerRef.current !== owner ||
        !capabilitiesRef.current.hub ||
        session.current?.owner !== owner ||
        ["archive-pending", "archive-deleted"].includes(stateRef.current.phase) ||
        (stateRef.current.phase === "renewal-only" && !allowRenewal)
      )
        throw new WorkspaceError("unlock_required");
      return session.current.instance;
    },
    [owner],
  );

  const proveResourceDisplay = useCallback(
    async (
      snapshot: ResourceDisplaySnapshot,
      sources: Source[],
      instance: EncryptedVaultSession,
      assertActive: () => void,
    ) => {
      const generation = vaultGeneration.current;
      const proof =
        owner && uid
          ? await verifiedDisplayVault(snapshot, sources, owner, uid, generation, instance)
          : null;
      assertActive();
      if (
        ownerRef.current !== owner ||
        uidRef.current !== uid ||
        session.current?.instance !== instance ||
        vaultGeneration.current !== generation
      )
        throw new WorkspaceError("cancelled");
      return proof;
    },
    [owner, uid],
  );

  const sync = useCallback(
    async (
      source: Pick<Source, "resourceRef" | "sourceEpoch">,
      signal: AbortSignal,
      vault = stateRef.current.vault,
    ) => {
      const user = vault?.userAuthority;
      const nonce = user ? crypto.randomUUID().replace(/-/g, "") : null;
      const floor = user?.registry.registryEpoch;
      const token = await api(
        "agent-hub",
        user
          ? `/api/v2/vaults/${vault!.vaultId}/portfolio-authority-tokens`
          : "/api/v2/vaults/current/authority-token",
        signal,
        {
          method: "POST",
          json: user
            ? {
                contractVersion: CONTRACT,
                sourceId: source.resourceRef.resourceId,
                nonce,
                minimumRegistryEpoch: floor,
              }
            : { contractVersion: CONTRACT },
        },
      );
      if (
        !record(token) ||
        token.contractVersion !== CONTRACT ||
        typeof token.token !== "string" ||
        token.token.length > 16_384
      )
        throw new WorkspaceError("invalid_response");
      const result = await api(
        "portfolio",
        `/api/v2/holdings/sources/${source.resourceRef.resourceId}/authority-sync`,
        signal,
        {
          method: "POST",
          json: user
            ? {
                contractVersion: CONTRACT,
                vaultId: vault!.vaultId,
                nonce,
                minimumRegistryEpoch: floor,
              }
            : { contractVersion: CONTRACT },
          headers: { "X-FolioView-Authority-Delegation": token.token },
        },
      );
      if (
        !record(result) ||
        result.contractVersion !== CONTRACT ||
        result.sourceEpoch !== source.sourceEpoch ||
        !positive(result.authorityVersion)
      )
        throw new WorkspaceError("invalid_response");
      return {
        sourceEpoch: result.sourceEpoch as number,
        authorityVersion: result.authorityVersion as number,
      };
    },
    [api],
  );

  const registerSource = useCallback(
    (vault: Vault, packet: SourceCreationPacket, signal: AbortSignal) => {
      if (vault.userAuthority) {
        return api(
          "user",
          `/api/v3/private-resources/vaults/${vault.vaultId}/holdings-sources/${packet.sourceId}`,
          signal,
          {
            method: "POST",
            json: {
              contractVersion: CONTRACT,
              profile: HOLDINGS_REGISTRATION_PROFILE,
              ownerSubject: requireArchive(vault.archive).ownerSubject,
              vaultId: vault.vaultId,
              sourceId: packet.sourceId,
              operationId: packet.operationId,
              command: packet.command,
            },
          },
        );
      }
      return api(
        "agent-hub",
        `/api/v2/vaults/${vault.vaultId}/holdings-sources/${packet.sourceId}`,
        signal,
        {
          method: "POST",
          json: { contractVersion: CONTRACT, command: packet.command },
          headers: {
            "Idempotency-Key": packet.operationId,
            "X-FolioView-Author-Key": packet.authorKeyId,
          },
        },
      );
    },
    [api],
  );

  const advanceRegistry = useCallback(
    (
      vault: Vault,
      update: {
        operationId: string;
        expectedVersion: number;
        registryBundle: Vault["registryHistory"][number];
      },
      signal: AbortSignal,
    ) => {
      if (vault.userAuthority) {
        return api(
          "user",
          `/api/v3/private-resources/vaults/${vault.vaultId}/registry/advance`,
          signal,
          {
            method: "POST",
            json: {
              contractVersion: CONTRACT,
              profile: REGISTRY_UPDATE_PROFILE,
              ownerSubject: requireArchive(vault.archive).ownerSubject,
              vaultId: vault.vaultId,
              operationId: update.operationId,
              expectedVaultVersion: update.expectedVersion,
              registryBundle: update.registryBundle,
            },
          },
        );
      }
      return api("agent-hub", `/api/v2/vaults/${vault.vaultId}/registry`, signal, {
        method: "PUT",
        json: {
          contractVersion: CONTRACT,
          expectedVersion: update.expectedVersion,
          registryBundle: update.registryBundle,
        },
        headers: { "Idempotency-Key": update.operationId },
      });
    },
    [api],
  );

  const holdingKey = (source: Source, vault: Vault) =>
    JSON.stringify([
      displayCache.current.scope,
      source.resourceRef,
      source.sourceEpoch,
      vault.version,
      vault.rootKeyId,
    ]);
  type CachedHolding = {
    content: SavedHoldings;
    metadata: SourceMetadata;
    proof: NonNullable<typeof verifiedSnapshot.current>;
  };
  const queryHoldingsView = useCallback(
    async (
      instance: EncryptedVaultSession,
      source: Source,
      vault: Vault,
      signal: AbortSignal,
      assertActive: () => void,
    ): Promise<HoldingsView> => {
      const authority = await instance.taskAuthority(null);
      assertActive();
      const expected = holdingsViewExpectation(vault, source, authority);
      const value = await api(
        "portfolio",
        holdingsViewPath(source.resourceRef.resourceId),
        signal,
        {
          method: "POST",
          json: { contractVersion: CONTRACT, expected },
        },
      );
      assertActive();
      try {
        return parseHoldingsView(value, expected);
      } catch {
        throw new WorkspaceError("invalid_response");
      }
    },
    [api],
  );
  const openVerifiedSnapshot = useCallback(
    async (
      instance: EncryptedVaultSession,
      source: Source,
      vault: Vault,
      metadata: SourceMetadata,
      stored: unknown,
      assertActive: () => void,
    ): Promise<{ content: SavedHoldings; sourceEpoch: number }> => {
      const receipt = record(stored) && record(stored.receipt) ? stored.receipt : null;
      const expectedPath = `/api/v2/holdings/sources/${source.resourceRef.resourceId}/snapshots/${metadata.snapshotId}`;
      if (
        !metadata.snapshotId ||
        !record(stored) ||
        stored.contractVersion !== CONTRACT ||
        !receipt ||
        receipt.snapshotId !== metadata.snapshotId ||
        receipt.revision !== metadata.revision ||
        receipt.snapshotPath !== expectedPath ||
        !sameSource(receipt.resourceRef, source.resourceRef) ||
        !positive(receipt.sourceEpoch) ||
        receipt.sourceEpoch > metadata.source.sourceEpoch ||
        (metadata.snapshotSourceEpoch !== null &&
          receipt.sourceEpoch !== metadata.snapshotSourceEpoch)
      )
        throw new WorkspaceError("invalid_response");
      const content = await instance.openSnapshot(stored as SnapshotResponse, metadata.source);
      assertActive();
      const sourceEpoch = receipt.sourceEpoch as number;
      const proof = {
        sourceId: source.resourceRef.resourceId,
        snapshotId: metadata.snapshotId,
        sourceEpoch,
        revision: metadata.revision,
        currentEpoch: metadata.source.sourceEpoch,
        authorityVersion: metadata.authorityVersion,
        state: metadata.state,
      };
      verifiedSnapshot.current = proof;
      displayCache.current.holdings.set(holdingKey(source, vault), {
        content,
        metadata,
        proof,
      });
      return { content: content as SavedHoldings, sourceEpoch };
    },
    [],
  );
  const readSaved = useCallback(
    async (
      source: Source,
      signal: AbortSignal,
      assertActive: () => void,
      reuseDisplay = false,
      freshVault?: Vault,
      skipView = false,
      reloadAuthority?: () => Promise<SavedHoldings | null>,
      allowViewDuringUnlock = false,
    ): Promise<SavedHoldings | null> => {
      const instance = liveSession();
      const vault = freshVault ?? stateRef.current.vault;
      if (!capabilitiesRef.current.portfolio || !vault)
        throw new WorkspaceError("service_unavailable");
      verifiedSnapshot.current = null;
      setState((previous) => ({
        ...previous,
        ...(previous.selectedSourceId === source.resourceRef.resourceId
          ? {}
          : { content: null, sourceMetadata: null }),
        sourceReview: null,
      }));
      let prepared: HoldingsView | null = null;
      if (
        freshVault &&
        !skipView &&
        (allowViewDuringUnlock ||
          (stateRef.current.phase === "unlocked" &&
            stateRef.current.canWriteState &&
            !stateRef.current.needsDeviceApproval &&
            !stateRef.current.sourceMutation &&
            !stateRef.current.staleSourceMutation &&
            !stateRef.current.hasPending))
      ) {
        const [mutation, outbox] = await Promise.all([
          instance.loadSourceMutation(source.resourceRef.resourceId),
          instance.loadOutbox(source.resourceRef.resourceId),
        ]);
        assertActive();
        if (!mutation && !outbox) {
          const view = await queryHoldingsView(instance, source, freshVault, signal, assertActive);
          if (view.mode === "complete") prepared = view;
        }
      }
      if (!prepared && reloadAuthority) return reloadAuthority();
      // Portfolio advances its epoch before Hub receives the fence. Read that
      // state first; authority-sync of Hub's old epoch would prevent recovery.
      let metadata = sourceMetadata(
        prepared?.metadata ??
          (await api(
            "portfolio",
            `/api/v2/holdings/sources/${source.resourceRef.resourceId}`,
            signal,
          )),
        source,
        vault,
      );
      assertActive();
      if (!prepared && metadata.state !== "revoking") {
        await sync(source, signal, vault);
        assertActive();
        metadata = sourceMetadata(
          await api(
            "portfolio",
            `/api/v2/holdings/sources/${source.resourceRef.resourceId}`,
            signal,
          ),
          source,
          vault,
        );
      }
      assertActive();
      let mutation: State["sourceMutation"] = null;
      let pendingDelete = false;
      if (metadata.pendingMutationId) {
        const receipt = mutationReceipt(
          await api(
            "portfolio",
            `/api/v2/holdings/sources/${source.resourceRef.resourceId}/mutations/${metadata.pendingMutationId}`,
            signal,
          ),
          metadata.source,
          metadata.pendingMutationId,
        );
        assertActive();
        mutation = {
          operationId: receipt.operationId,
          action: receipt.action,
          sourceEpoch: receipt.sourceEpoch,
          state: "pending",
        };
        pendingDelete = receipt.action === "delete";
      } else {
        const packet = await instance.loadSourceMutation(source.resourceRef.resourceId);
        assertActive();
        if (prepared && packet)
          return reloadAuthority
            ? reloadAuthority()
            : readSaved(source, signal, assertActive, reuseDisplay, freshVault, true);
        if (packet) {
          const existing = await api(
            "portfolio",
            `/api/v2/holdings/sources/${source.resourceRef.resourceId}/mutations/${packet.operationId}`,
            signal,
            { allowMissing: true },
          );
          assertActive();
          if (existing !== null) {
            const receipt = mutationReceipt(
              existing,
              { ...packet.source, sourceEpoch: packet.source.sourceEpoch + 1 },
              packet.operationId,
            );
            await instance.verifySourceMutationReceipt(packet, receipt);
            assertActive();
            if (receipt.state === "acknowledged") {
              await instance.finishSourceMutation(packet, receipt);
              assertActive();
            } else
              mutation = {
                operationId: receipt.operationId,
                action: receipt.action,
                sourceEpoch: receipt.sourceEpoch,
                state: "pending",
              };
          } else
            mutation = {
              operationId: packet.operationId,
              action: packet.action,
              sourceEpoch: packet.source.sourceEpoch + 1,
              state: "prepared",
            };
        }
      }
      const recovered = await instance.loadOutbox(source.resourceRef.resourceId);
      assertActive();
      if (prepared && recovered)
        return reloadAuthority
          ? reloadAuthority()
          : readSaved(source, signal, assertActive, reuseDisplay, freshVault, true);
      pending.current = recovered;
      if (!prepared)
        setState((previous) => ({
          ...previous,
          selectedSourceId: source.resourceRef.resourceId,
          newSource: false,
          sourceMetadata: metadata,
          sourceMutation: mutation,
          hasPending: Boolean(recovered),
        }));
      const key = holdingKey(source, vault);
      const cached = displayCache.current.holdings.get(key) as CachedHolding | undefined;
      if (metadata.state === "deleted" || pendingDelete || metadata.snapshotId === null) {
        displayCache.current.holdings.delete(key);
        setState((previous) => ({
          ...previous,
          content: null,
          ...(prepared
            ? {
                selectedSourceId: source.resourceRef.resourceId,
                newSource: false,
                sourceMetadata: metadata,
                sourceMutation: mutation,
                hasPending: false,
              }
            : {}),
        }));
        return null;
      }
      if (
        reuseDisplay &&
        cached &&
        metadata.state === "active" &&
        !mutation &&
        !recovered &&
        cached.metadata.snapshotId === metadata.snapshotId &&
        cached.metadata.revision === metadata.revision &&
        cached.metadata.authorityVersion === metadata.authorityVersion &&
        cached.metadata.state === metadata.state &&
        cached.metadata.source.sourceEpoch === metadata.source.sourceEpoch
      ) {
        verifiedSnapshot.current = cached.proof;
        setState((previous) => ({
          ...previous,
          content: cached.content,
          sourceMetadata: metadata,
        }));
        return cached.content;
      }
      displayCache.current.holdings.delete(key);
      setState((previous) => ({ ...previous, content: null }));
      const stored = prepared
        ? prepared.snapshot
        : await api(
            "portfolio",
            `/api/v2/holdings/sources/${source.resourceRef.resourceId}/snapshots/${metadata.snapshotId}`,
            signal,
          );
      assertActive();
      const opened = await openVerifiedSnapshot(
        instance,
        source,
        vault,
        metadata,
        stored,
        assertActive,
      );
      setState((previous) => ({
        ...previous,
        content: opened.content,
        ...(prepared
          ? {
              selectedSourceId: source.resourceRef.resourceId,
              newSource: false,
              sourceMutation: mutation,
              hasPending: false,
            }
          : {}),
        sourceMetadata: { ...metadata, snapshotSourceEpoch: opened.sourceEpoch },
      }));
      return opened.content;
    },
    [api, liveSession, openVerifiedSnapshot, queryHoldingsView, sync],
  );

  const archiveRemovalRequest = useCallback(
    async (
      vault: Vault,
      action: "check" | "delete" | "withdraw",
      packet: ArchiveDeletionPacket | ArchiveWithdrawalPacket,
      signal: AbortSignal,
    ) => {
      if (!vault.userAuthority) {
        const route = {
          check: "archive-deletion-checks",
          delete: "archive-deletions",
          withdraw: "archive-deletion-withdrawals",
        }[action];
        return api("agent-hub", `/api/v2/vaults/${vault.vaultId}/${route}`, signal, {
          method: "POST",
          json: packet.body,
          ...(action === "check" ? {} : { headers: { "Idempotency-Key": packet.operationId } }),
        });
      }
      const ownerSubject = await userArchiveOwner(uid, vault),
        nonce = crypto.randomUUID().replace(/-/g, "");
      const scoped = await api(
        "user",
        `/api/v3/private-resources/vaults/${vault.vaultId}/archive-lifecycle/removal`,
        signal,
        {
          method: "POST",
          json: {
            contractVersion: CONTRACT,
            profile: USER_ARCHIVE_LIFECYCLE_PROFILE,
            ownerSubject,
            vaultId: vault.vaultId,
            nonce,
            operationId: packet.operationId,
            action,
            command: packet.body.command,
            deletionCommand: "deletionCommand" in packet.body ? packet.body.deletionCommand : null,
          },
        },
      );
      if (
        !record(scoped) ||
        scoped.contractVersion !== CONTRACT ||
        scoped.profile !== USER_ARCHIVE_LIFECYCLE_PROFILE ||
        scoped.ownerSubject !== ownerSubject ||
        scoped.vaultId !== vault.vaultId ||
        scoped.nonce !== nonce ||
        scoped.operationId !== packet.operationId ||
        !record(scoped.result)
      )
        throw new WorkspaceError("invalid_response");
      return scoped.result;
    },
    [api, uid],
  );

  const clearRetiredArchive = useCallback(
    async (vault: Vault, signal: AbortSignal) => {
      if (!vault.userAuthority) return;
      const result = await api(
        "agent-hub",
        `/api/v2/vaults/${vault.vaultId}/retired-archive-cleanup`,
        signal,
        {
          method: "POST",
          json: { contractVersion: CONTRACT },
        },
      );
      if (
        !record(result) ||
        result.contractVersion !== CONTRACT ||
        result.vaultId !== vault.vaultId ||
        result.remaining !== 0
      )
        throw new WorkspaceError("archive_deletion_unknown");
    },
    [api],
  );

  const reconcileArchiveDeletion = useCallback(
    async (
      initial: { vault: Vault | null; sources: Source[] },
      signal: AbortSignal,
      assertActive: () => void,
      retained?: EncryptedVaultSession,
    ) => {
      if (!initial.vault || !uid || !owner) return false;
      if (
        !retained &&
        initial.vault.archive !== null &&
        !(await EncryptedVaultSession.hasArchiveDeletion(uid))
      ) {
        assertActive();
        return false;
      }
      assertActive();
      const instance = retained ?? new EncryptedVaultSession(uid);
      if (!retained) {
        terminate();
        session.current = { owner, instance };
      }
      const hasPending = await instance.hasArchiveDeletion();
      assertActive();
      if (!hasPending && initial.vault.archive !== null) {
        if (!retained) {
          instance.lock();
          session.current = null;
        }
        return false;
      }
      let fresh = initial;
      if (hasPending)
        setState((previous) => ({
          ...empty,
          owner,
          busy: previous.busy,
          vault: initial.vault,
          sources: initial.sources,
          phase: "archive-pending",
          archiveDeletion: {
            operationId: "",
            outcome: "unresolved",
            canWithdraw: false,
            withdrawalPending: false,
          },
        }));
      for (let attempt = 0; attempt < 2; attempt++) {
        const snapshot = fresh;
        if (!snapshot.vault) throw new WorkspaceError("archive_deletion_unknown");
        const lifecycle = await readLifecycle(snapshot.vault, signal);
        const pending = await instance.inspectArchiveDeletion(snapshot.vault, lifecycle);
        assertActive();
        if (!pending) {
          await instance.verifyLifecycle(snapshot.vault, lifecycle);
          if (snapshot.vault.archive === null) await clearRetiredArchive(snapshot.vault, signal);
          assertActive();
          terminate();
          setState((previous) => ({
            ...empty,
            owner,
            busy: previous.busy,
            vault: snapshot.vault,
            sources: snapshot.sources,
            phase: snapshot.vault!.archive === null ? "archive-deleted" : "locked",
          }));
          return true;
        }
        setState((previous) => ({
          ...empty,
          owner,
          busy: previous.busy,
          vault: snapshot.vault,
          sources: snapshot.sources,
          phase: "archive-pending",
          archiveDeletion: {
            operationId: pending.operationId,
            outcome: pending.outcome,
            canWithdraw: pending.canWithdraw,
            withdrawalPending: Boolean(pending.withdrawal),
          },
        }));
        const checked = await archiveRemovalRequest(
          snapshot.vault,
          "check",
          pending.packet,
          signal,
        );
        assertActive();
        if (
          !record(checked) ||
          checked.operationId !== pending.operationId ||
          checked.commandFingerprint !== pending.commandFingerprint ||
          checked.vaultVersion !== lifecycle.vaultVersion ||
          checked.lifecycleVersion !== lifecycle.lifecycleVersion ||
          checked.outcome !== pending.outcome
        ) {
          fresh = await readCurrent(signal);
          assertActive();
          continue;
        }
        if (pending.outcome !== "unresolved") {
          if (pending.outcome === "deleted") await clearRetiredArchive(snapshot.vault, signal);
          assertActive();
          const outcome = await instance.finishArchiveDeletion(snapshot.vault, lifecycle);
          assertActive();
          terminate();
          setState((previous) => ({
            ...empty,
            owner,
            busy: previous.busy,
            vault: snapshot.vault,
            sources: snapshot.sources,
            phase: snapshot.vault!.archive === null ? "archive-deleted" : "locked",
            keyNotice: "archive_deletion_" + outcome,
          }));
        }
        return pending.outcome;
      }
      throw new WorkspaceError("archive_deletion_unknown");
    },
    [archiveRemovalRequest, clearRetiredArchive, owner, uid, readCurrent, readLifecycle, terminate],
  );

  const unlock = useCallback(
    (options?: { forResults?: boolean; enableState?: boolean; method?: PasskeyMethod }) =>
      perform(
        stateRef.current.phase === "unlocked" ? "loading" : "unlocking",
        async ({ assertActive, signal }) => {
          if (stateRef.current.phase === "renewal-only")
            throw new WorkspaceError("key_renewal_only");
          const cachedVault =
            stateRef.current.owner === owner &&
            stateRef.current.phase === "locked" &&
            !stateRef.current.archiveChange &&
            sharedUnlockOwner !== owner &&
            stateRef.current.vault?.archive
              ? stateRef.current.vault
              : null;
          const cachedArchive = cachedVault ? requireArchive(cachedVault.archive) : null;
          const earlyAbort = cachedArchive ? new AbortController() : null;
          const onParentAbort = () => earlyAbort?.abort();
          if (earlyAbort) {
            if (signal.aborted) earlyAbort.abort();
            else signal.addEventListener("abort", onParentAbort, { once: true });
          }
          const earlyMaterialPromise =
            cachedArchive && earlyAbort
              ? unlockVaultPasskey(cachedArchive, {
                  method: options?.method,
                  signal: earlyAbort.signal,
                })
              : null;
          earlyMaterialPromise?.catch(() => {});
          let earlyConsumed = false;
          const discardEarly = () => {
            if (earlyConsumed || !earlyMaterialPromise) return;
            earlyConsumed = true;
            earlyAbort?.abort();
            void earlyMaterialPromise.then(
              (stale) => {
                if (stale?.secret) new Uint8Array(stale.secret).fill(0);
              },
              () => {},
            );
          };
          const freshPromise = readCurrent(signal);
          try {
            const fresh = await freshPromise;
            assertActive();
            const vault = stateRef.current.owner === owner ? fresh.vault : null;
            if (!vault || !uid || !owner) throw new WorkspaceError("unlock_required");
            if (vault.archive === null || (await EncryptedVaultSession.hasArchiveDeletion(uid))) {
              discardEarly();
              assertActive();
              terminate();
              await reconcileArchiveDeletion(fresh, signal, assertActive);
              return;
            }
            let retained =
              stateRef.current.phase === "unlocked" &&
              session.current?.owner === owner &&
              stateRef.current.vault?.vaultId === vault.vaultId
                ? session.current.instance
                : null;
            if (!retained) terminate();
            const instance = retained ?? ownerSession(uid);
            session.current = { owner, instance };
            if (!retained && instance.sharedUnlock) {
              if (await instance.resumeUnlock(vault)) retained = instance;
              assertActive();
            }
            if (retained) discardEarly();
            if (!retained)
              setState((previous) => ({
                ...previous,
                phase: "locked",
                archiveDeletionReview: null,
                content: null,
                preview: null,
                importPreview: null,
                keyManagement: null,
                deviceReview: null,
                deviceChange: null,
                recoveryCheck: null,
                needsDeviceApproval: false,
                canWriteState: false,
              }));
            let material: PasskeyMaterial | null = null;
            if (!retained) {
              const freshArchive = requireArchive(vault.archive);
              if (
                earlyMaterialPromise &&
                cachedArchive &&
                freshArchive.credentialId === cachedArchive.credentialId &&
                freshArchive.prfSalt === cachedArchive.prfSalt
              ) {
                earlyConsumed = true;
                material = await earlyMaterialPromise;
              } else {
                discardEarly();
                material = await unlockVaultPasskey(freshArchive, {
                  method: options?.method,
                  signal,
                });
              }
            }
            try {
              assertActive();
              const readOnly = Boolean(options?.forResults);
              // Ordinary read/write views share the already unlocked owner Worker.
              // Recheck current authority; a missing device still needs explicit review.
              const historicalAccess = retained
                ? await instance.acceptResultVault(vault)
                : readOnly
                  ? await instance.unlockForResults(vault, material!)
                  : null;
              const result =
                retained || readOnly
                  ? {
                      needsDeviceRegistration: Boolean(
                        (!readOnly || options?.enableState) && !historicalAccess?.canWriteState,
                      ),
                    }
                  : await instance.unlock(vault, material!);
              assertActive();
              const lifecycle =
                !vault.userAuthority ||
                vault.userAuthority.archiveLifecycle ||
                (await instance.hasPendingArchiveWork())
                  ? await readLifecycle(vault, signal)
                  : null;
              if (lifecycle) await instance.verifyLifecycle(vault, lifecycle);
              else await instance.acceptResultVault(vault);
              assertActive();
              const archiveChange = lifecycle
                ? await instance.getArchiveChange(vault, lifecycle)
                : null;
              assertActive();
              if (archiveChange && lifecycle) {
                if (archiveChange.state === "applied") {
                  await instance.finishArchiveChange(
                    vault,
                    lifecycle,
                    archiveChange.packet.operationId,
                  );
                  assertActive();
                  terminate();
                  setState((previous) => ({
                    ...previous,
                    vault,
                    sources: fresh.sources,
                    phase: "locked",
                    archiveChange: null,
                    keyNotice: "archive_change_saved",
                  }));
                } else {
                  setState((previous) => ({
                    ...previous,
                    vault,
                    sources: fresh.sources,
                    phase: "locked",
                    archiveChange: {
                      operationId: archiveChange.packet.operationId,
                      mode: archiveChange.packet.mode,
                      state: archiveChange.state,
                    },
                  }));
                }
                return;
              }
              if (result.needsDeviceRegistration) {
                const refreshed = await readCurrent(signal);
                assertActive();
                if (!refreshed.vault) throw new WorkspaceError("invalid_response");
                await instance.acceptResultVault(refreshed.vault);
                const deviceChange = await instance.loadDeviceChange(refreshed.vault);
                const keyManagement = await instance.deviceManagement(refreshed.vault);
                assertActive();
                setState((previous) => ({
                  ...previous,
                  phase: deviceChange ? "unlocked" : "needs-device",
                  needsDeviceApproval: !deviceChange,
                  registrationForResults: Boolean(options?.forResults),
                  canWriteState: false,
                  vault: refreshed.vault,
                  sources: refreshed.sources,
                  keyManagement,
                  deviceReview: null,
                  deviceChange,
                  recoveryCheck: null,
                }));
                return;
              }
              const refreshed = await readCurrent(signal);
              const checkedAt = Date.now();
              assertActive();
              if (!refreshed.vault) throw new WorkspaceError("invalid_response");
              const privateDisplayVault = resourceDisplaySnapshot(refreshed.vault);
              const displayVault = privateDisplayVault?.vault ?? refreshed.vault;
              const resultAccess = readOnly ? await instance.acceptResultVault(displayVault) : null;
              if (!readOnly) await instance.acceptVault(displayVault);
              const keyManagement = await instance.deviceManagement(displayVault);
              const deviceChange = await instance.loadDeviceChange(displayVault);
              const sourceCreation = await instance.loadSourceCreation();
              assertActive();
              let selectedAfterRemoval: Source | undefined;
              let selectedWasRemoved = false;
              if (!readOnly && !options?.forResults && capabilitiesRef.current.portfolio) {
                const deletes = await instance.pendingRemovedSources(refreshed.sources);
                assertActive();
                for (const packet of deletes) {
                  const removed = await reconcileRemovedSource(
                    instance,
                    refreshed,
                    packet,
                    signal,
                    assertActive,
                  );
                  if (
                    removed &&
                    stateRef.current.selectedSourceId === packet.source.resourceRef.resourceId
                  )
                    selectedWasRemoved = true;
                }
                if (selectedWasRemoved) {
                  displayCache.current.holdings.clear();
                  pausedDisplay.current = null;
                  verifiedSnapshot.current = null;
                  pending.current = null;
                  selectedAfterRemoval = refreshed.sources.at(-1);
                }
              }
              const verifiedDisplay = privateDisplayVault
                ? await proveResourceDisplay(
                    privateDisplayVault,
                    refreshed.sources,
                    instance,
                    assertActive,
                  )
                : null;
              vaultCheckedAt.current = checkedAt;
              if (options?.forResults && displayVault.userAuthority)
                resumedDisplayVault.current = {
                  vault: displayVault,
                  serial: serial.current,
                  checkedAt,
                };
              setState((previous) => ({
                ...previous,
                phase: "unlocked",
                sourceCreationId: sourceCreation?.sourceId ?? null,
                vault: displayVault,
                verifiedDisplay,
                sources: refreshed.sources,
                ...(selectedWasRemoved
                  ? {
                      selectedSourceId: selectedAfterRemoval?.resourceRef.resourceId ?? null,
                      content: null,
                      sourceMetadata: null,
                      sourceMutation: null,
                      sourceReview: null,
                      preview: null,
                      importPreview: null,
                      hasPending: false,
                      newSource: false,
                    }
                  : {}),
                canWriteState: readOnly ? Boolean(resultAccess?.canWriteState) : true,
                keyManagement,
                deviceChange,
                deviceReview: null,
                needsDeviceApproval: false,
                recoveryCheck: null,
              }));
              const nextSource = selectedWasRemoved
                ? selectedAfterRemoval
                : selectedSource(refreshed.sources, stateRef.current.selectedSourceId);
              if (!options?.forResults && capabilitiesRef.current.portfolio && nextSource) {
                try {
                  const canWriteOnUnlock = readOnly ? Boolean(resultAccess?.canWriteState) : true;
                  const cleanForView =
                    canWriteOnUnlock &&
                    (selectedWasRemoved ||
                      (!stateRef.current.sourceMutation &&
                        !stateRef.current.staleSourceMutation &&
                        !stateRef.current.hasPending));
                  await readSaved(
                    nextSource,
                    signal,
                    assertActive,
                    false,
                    displayVault,
                    false,
                    undefined,
                    cleanForView,
                  );
                } catch (error) {
                  assertActive();
                  if (!(error instanceof WorkspaceError) || error.code !== "service_unavailable")
                    throw error;
                  setState((previous) => ({
                    ...previous,
                    sourceMetadata: null,
                    content: null,
                    error: "service_unavailable",
                  }));
                }
              }
            } finally {
              if (material?.secret.byteLength) new Uint8Array(material.secret).fill(0);
            }
          } finally {
            discardEarly();
            if (earlyAbort) signal.removeEventListener("abort", onParentAbort);
          }
        },
      ),
    [
      api,
      owner,
      perform,
      readCurrent,
      readLifecycle,
      readSaved,
      sharedUnlockOwner,
      terminate,
      uid,
      reconcileArchiveDeletion,
      reconcileRemovedSource,
      ownerSession,
      proveResourceDisplay,
    ],
  );

  const reload = useCallback(() => {
    if (stateRef.current.phase === "unlocked" && session.current?.owner === owner)
      return unlock({ forResults: true });
    return perform("loading", async ({ assertActive, signal }) => {
      const result = await readCurrent(signal);
      const checkedAt = Date.now();
      assertActive();
      terminate();
      if (await reconcileArchiveDeletion(result, signal, assertActive)) return;
      assertActive();
      if (uid && result.vault?.archive && EncryptedVaultSession.supportsSharedUnlock?.()) {
        const instance = ownerSession(uid);
        session.current = { owner: owner!, instance };
        const privateDisplayVault = resourceDisplaySnapshot(result.vault);
        const displayVault = privateDisplayVault?.vault ?? result.vault;
        const access = await instance.resumeUnlock(displayVault);
        assertActive();
        if (access) {
          if (displayVault.userAuthority) {
            if (await instance.hasPendingArchiveWork())
              throw new WorkspaceError("archive_session_stale");
            await instance.acceptResultVault(displayVault);
          } else {
            const lifecycle = await readLifecycle(displayVault, signal);
            await instance.verifyLifecycle(displayVault, lifecycle);
            if (await instance.getArchiveChange(displayVault, lifecycle))
              throw new WorkspaceError("archive_session_stale");
          }
          const keyManagement = await instance.deviceManagement(displayVault);
          const deviceChange = await instance.loadDeviceChange(displayVault);
          const sourceCreation = await instance.loadSourceCreation();
          assertActive();
          const verifiedDisplay = privateDisplayVault
            ? await proveResourceDisplay(
                privateDisplayVault,
                result.sources,
                instance,
                assertActive,
              )
            : null;
          if (displayVault.userAuthority)
            resumedDisplayVault.current = {
              vault: displayVault,
              serial: serial.current,
              checkedAt,
            };
          vaultCheckedAt.current = checkedAt;
          setState({
            ...empty,
            owner,
            phase: "unlocked",
            vault: displayVault,
            verifiedDisplay,
            sources: result.sources,
            canWriteState: access.canWriteState,
            keyManagement,
            deviceChange,
            sourceCreationId: sourceCreation?.sourceId ?? null,
          });
          return;
        }
        instance.release();
        session.current = null;
      }
      setState({
        ...empty,
        owner,
        vault: result.vault,
        sources: result.sources,
        phase: result.vault ? "locked" : "needs-vault",
        busy: "loading",
      });
    });
  }, [
    owner,
    uid,
    perform,
    readCurrent,
    readLifecycle,
    terminate,
    reconcileArchiveDeletion,
    unlock,
    ownerSession,
    proveResourceDisplay,
  ]);

  useEffect(() => {
    ++serial.current;
    current.current?.controller.abort();
    current.current = null;
    terminate();
    setState({ ...empty, owner });
    if (start && owner && configured) void reload();
    return () => {
      ++serial.current;
      current.current?.controller.abort();
      current.current = null;
      terminate();
      // Identity may disappear before this document has attached its facade.
      // Clear the owner's existing broker even while its vault read is pending.
      if (uid && (ownerRef.current !== owner || !capabilitiesRef.current.hub))
        EncryptedVaultSession.lockSharedUnlock?.(uid);
    };
  }, [start, owner, uid, configured, auth.portfolioConfigured, reload, terminate]);

  const create = useCallback(
    (options?: Pick<PasskeyOptions, "method">) =>
      perform("creating", async ({ assertActive, signal }) => {
        if (!uid || !owner || stateRef.current.vault) throw new WorkspaceError("version_conflict");
        terminate();
        const instance = ownerSession(uid);
        session.current = { owner, instance };
        await instance.prepareCreate();
        assertActive();
        const material = await createVaultPasskey(uid, { method: options?.method, signal });
        try {
          assertActive();
          const prepared = await instance.beginCreate(material);
          assertActive();
          const { operationId, ...body } = prepared;
          await api("agent-hub", "/api/v2/vaults", signal, {
            method: "POST",
            json: { contractVersion: CONTRACT, ...body },
            headers: { "Idempotency-Key": operationId },
          });
          const result = await readCurrent(signal);
          assertActive();
          if (!result.vault) throw new WorkspaceError("invalid_response");
          const privateDisplayVault = resourceDisplaySnapshot(result.vault);
          const displayVault = privateDisplayVault?.vault ?? result.vault;
          await instance.acceptVault(displayVault);
          await instance.verifyLifecycle(displayVault, await readLifecycle(displayVault, signal));
          const keyManagement = await instance.deviceManagement(displayVault);
          assertActive();
          const verifiedDisplay = privateDisplayVault
            ? await proveResourceDisplay(
                privateDisplayVault,
                result.sources,
                instance,
                assertActive,
              )
            : null;
          setState((previous) => ({
            ...previous,
            phase: "unlocked",
            vault: displayVault,
            verifiedDisplay,
            sources: result.sources,
            notice: "vault_created",
            canWriteState: true,
            keyManagement,
            deviceChange: null,
            deviceReview: null,
            needsDeviceApproval: false,
            recoveryCheck: null,
          }));
        } finally {
          if (material.secret.byteLength) new Uint8Array(material.secret).fill(0);
        }
      }),
    [
      ownerSession,
      api,
      owner,
      perform,
      readCurrent,
      readLifecycle,
      terminate,
      uid,
      proveResourceDisplay,
    ],
  );

  const importFile = useCallback(
    (file: File) =>
      perform("parsing", async ({ assertActive }) => {
        if (!capabilitiesRef.current.portfolio) throw new WorkspaceError("service_unavailable");
        liveSession();
        if (
          stateRef.current.sourceMutation ||
          stateRef.current.sourceCreationId ||
          (stateRef.current.preview && stateRef.current.preview.intent !== "import") ||
          (!stateRef.current.newSource &&
            ["revoking", "disconnected", "deleted"].includes(
              stateRef.current.sourceMetadata?.state ?? "",
            ))
        )
          throw new WorkspaceError("source_change_blocked");
        if (file.size > HOLDINGS_CSV_MAX_BYTES) throw new HoldingsCsvError("file_too_large");
        const text = await file.text();
        assertActive();
        const preview = await parseHoldingsCsv({
          text,
          brokerId: "wealthsimple",
          ownerUid: uid!,
          snapshotId: id("snapshot"),
          importedAt: new Date().toISOString(),
          captureCosts: true,
        });
        assertActive();
        const next = importDraft(preview, stateRef.current);
        setState((previous) => ({
          ...previous,
          preview: next,
          importPreview: preview,
          notice: "",
        }));
      }),
    [liveSession, perform, uid],
  );

  const selectAccounts = useCallback(
    (ids: string[]) => {
      if (
        !owner ||
        ownerRef.current !== owner ||
        current.current ||
        stateRef.current.owner !== owner ||
        !stateRef.current.preview ||
        stateRef.current.sourceMutation ||
        stateRef.current.sourceCreationId
      )
        return;
      try {
        const raw = stateRef.current.importPreview;
        if (!raw) throw new WorkspaceError("invalid_preview");
        const preview = selectHoldingsAccounts(raw, ids);
        const next = importDraft(preview, stateRef.current, stateRef.current.preview.importPlan);
        setState((previous) => ({
          ...previous,
          preview: next,
          importPreview: preview,
          error: "",
          errorRow: null,
        }));
      } catch (error) {
        setState((previous) => ({ ...previous, error: errorCode(error) }));
      }
    },
    [owner],
  );

  const stageManualEdit = useCallback(
    (
      buildContent: (args: {
        current: SavedHoldings | null;
        base: SnapshotReference | null;
        snapshotId: string;
        at: string;
      }) => HoldingsFacts,
      expectedSnapshotId: string | null,
      expectedScope: string,
    ) => {
      const before = stateRef.current;
      if (
        !owner ||
        ownerRef.current !== owner ||
        before.owner !== owner ||
        current.current ||
        before.phase !== "unlocked" ||
        !before.canWriteState ||
        before.hasPending ||
        before.preview ||
        before.sourceMutation ||
        before.sourceCreationId
      )
        return false;
      try {
        liveSession();
        if (expectedScope !== editingScope(before, vaultGeneration.current))
          throw new WorkspaceError("version_conflict");
        if (!before.newSource && before.sources.length && before.sourceMetadata?.state !== "active")
          throw new WorkspaceError("source_change_blocked");
        if ((before.content?.data.snapshotId ?? null) !== expectedSnapshotId)
          throw new WorkspaceError("version_conflict");
        const base = editingBase(before);
        const content = buildContent({
          current: before.content,
          base: base ?? null,
          snapshotId: id("snapshot"),
          at: new Date().toISOString(),
        });
        const changes = before.content
          ? holdingsChanges(asFacts(before.content), content)
          : holdingsChanges({ ...content, data: { ...content.data, accounts: [] } }, content);
        if (!changes.length) throw new WorkspaceError("no_changes");
        const preview: HoldingsPreview = {
          brokerId: "manual",
          reportType: "holdings_snapshot",
          adapterId: "manual-holdings-v2",
          resourceContent: content,
          reportDate: content.data.reportDate,
          intent: before.content ? "edit" : "manual",
          base,
          changes,
          selectedAccountIds: content.data.accounts.map((a) => a.accountId),
          accounts: content.data.accounts.map((a) => ({
            accountId: a.accountId,
            displayName: a.displayName,
            positionCount: a.positions.length,
            excludedCount: 0,
            totals: {},
          })),
          warnings: [],
          stats: {
            inputRows: 0,
            positions: content.data.accounts.reduce((n, a) => n + a.positions.length, 0),
            excluded: content.data.excludedAssets.length,
            duplicates: 0,
            accounts: content.data.accounts.length,
            totals: {},
          },
        };
        setState((previous) => ({
          ...previous,
          preview,
          importPreview: null,
          error: "",
          notice: "",
        }));
        return true;
      } catch (error) {
        setState((previous) => ({ ...previous, error: errorCode(error) }));
        return false;
      }
    },
    [owner, liveSession],
  );

  const stagePositionEdit = useCallback(
    (
      edit: PositionEdit,
      expectedSnapshotId: string | null,
      newAccount: { accountId: string; displayName: string } | undefined,
      expectedScope: string,
    ) =>
      stageManualEdit(
        ({ current, base, snapshotId, at }) =>
          editHoldings({ content: current, base, snapshotId, at, edit, newAccount }),
        expectedSnapshotId,
        expectedScope,
      ),
    [stageManualEdit],
  );

  const stageCashEdit = useCallback(
    (
      edit: CashEdit,
      expectedSnapshotId: string | null,
      newAccount: { accountId: string; displayName: string } | undefined,
      expectedScope: string,
    ) =>
      stageManualEdit(
        ({ current, base, snapshotId, at }) =>
          editCash({ content: current, base, snapshotId, at, edit, newAccount }),
        expectedSnapshotId,
        expectedScope,
      ),
    [stageManualEdit],
  );

  const stageRestoreEdit = useCallback(
    (target: SavedHoldings, expectedSnapshotId: string, expectedScope: string) =>
      stageManualEdit(
        ({ current, base, snapshotId, at }) => {
          if (!current || !base) throw new WorkspaceError("version_conflict");
          return restoreHoldings({ current, base, target, snapshotId, at });
        },
        expectedSnapshotId,
        expectedScope,
      ),
    [stageManualEdit],
  );

  const setImportPlan = useCallback(
    (mode: "replace" | "merge", overwriteManual: boolean, snapshotId: string) => {
      const before = stateRef.current;
      if (
        ownerRef.current !== owner ||
        before.owner !== owner ||
        current.current ||
        before.hasPending ||
        !before.importPreview ||
        before.preview?.intent !== "import" ||
        before.preview.resourceContent.data.snapshotId !== snapshotId
      )
        return;
      try {
        const preview = importDraft(before.importPreview, before, { mode, overwriteManual });
        setState((previous) => ({ ...previous, preview, error: "" }));
      } catch (error) {
        setState((previous) => ({ ...previous, error: errorCode(error) }));
      }
    },
    [owner],
  );

  const recordSavedHoldings = useCallback(
    (upload: PendingSnapshot) => {
      const vaultId = stateRef.current.vault?.vaultId;
      if (owner && vaultId)
        onSavedHoldings?.({
          owner,
          vaultId,
          source: upload.source,
          revision: upload.expectedRevision + 1,
        });
    },
    [owner, onSavedHoldings],
  );
  const finishHoldingsSave = useCallback(
    async (
      instance: EncryptedVaultSession,
      upload: PendingSnapshot,
      receipt: unknown,
      assertActive: () => void,
    ) => {
      if (onSavedHoldings) {
        await instance.finishHoldingsSaveForAgents(upload, receipt);
      } else {
        await instance.verifyReceipt(upload, receipt);
        assertActive();
        await instance.clearOutbox(upload.source.resourceRef.resourceId, upload.operationId);
      }
      assertActive();
    },
    [onSavedHoldings],
  );
  const save = useCallback(
    (onSourceReady?: (source: Source) => Promise<void>, rawEditNote?: string) =>
      perform("saving", async ({ assertActive, signal }) => {
        if (!capabilitiesRef.current.portfolio) throw new WorkspaceError("service_unavailable");
        const instance = liveSession();
        const currentState = stateRef.current;
        if (currentState.owner !== owner || !currentState.vault)
          throw new WorkspaceError("unlock_required");
        const refreshed = await readCurrent(signal);
        assertActive();
        if (!refreshed.vault) throw new WorkspaceError("invalid_response");
        await instance.acceptVault(refreshed.vault);
        assertActive();
        setState((previous) => ({
          ...previous,
          vault: refreshed.vault,
          sources: refreshed.sources,
        }));
        let activeVault = refreshed.vault;
        let source = currentState.newSource
          ? undefined
          : selectedSource(refreshed.sources, currentState.selectedSourceId);
        let created = false;
        let creationPacket: SourceCreationPacket | null = null;
        if (!source) {
          if (!currentState.newSource && refreshed.sources.length)
            throw new WorkspaceError("invalid_response");
          if (!currentState.preview) throw new WorkspaceError("choose_file");
          const savedCreation = await instance.loadSourceCreation();
          assertActive();
          if (savedCreation) {
            setState((previous) => ({ ...previous, sourceCreationId: savedCreation.sourceId }));
            throw new WorkspaceError("source_creation_pending");
          }
          if (refreshed.sources.length >= 10) throw new WorkspaceError("source_limit");
          const packet = await instance.prepareSourceCreation(id("holdings"));
          assertActive();
          setState((previous) => ({ ...previous, sourceCreationId: packet.sourceId }));
          await registerSource(refreshed.vault, packet, signal);
          const updated = await readCurrent(signal);
          assertActive();
          if (!updated.vault) throw new WorkspaceError("invalid_response");
          await instance.acceptVault(updated.vault);
          source = updated.sources.find((item) => item.resourceRef.resourceId === packet.sourceId);
          if (!source) throw new WorkspaceError("invalid_response");
          activeVault = updated.vault;
          creationPacket = packet;
          created = true;
          setState((previous) => ({
            ...previous,
            vault: updated.vault,
            sources: updated.sources,
            selectedSourceId: packet.sourceId,
            newSource: false,
          }));
        }
        const canUseFastView =
          currentState.canWriteState &&
          !currentState.needsDeviceApproval &&
          !currentState.sourceMutation &&
          !currentState.staleSourceMutation;
        let preparedView: HoldingsView | null = null;
        let beforeAuthorityVersion: number | null = null;
        let syncedAuthorityVersion: number | null = null;
        let currentMetadata: SourceMetadata | null = null;
        if (!created && canUseFastView && !currentState.hasPending && !pending.current) {
          const [savedMutation, savedOutbox] = await Promise.all([
            instance.loadSourceMutation(source.resourceRef.resourceId),
            instance.loadOutbox(source.resourceRef.resourceId),
          ]);
          assertActive();
          if (!savedMutation && !savedOutbox) {
            const view = await queryHoldingsView(
              instance,
              source,
              activeVault,
              signal,
              assertActive,
            );
            if (view.mode === "complete") {
              const viewMeta = sourceMetadata(view.metadata, source, activeVault);
              if (viewMeta.state !== "active") throw new WorkspaceError("source_change_blocked");
              if (!viewMeta.pendingMutationId) {
                preparedView = view;
                beforeAuthorityVersion = viewMeta.authorityVersion;
                syncedAuthorityVersion = viewMeta.authorityVersion;
                currentMetadata = viewMeta;
              }
            }
          }
        }
        if (!preparedView) {
          if (!created) {
            const before = sourceMetadata(
              await api(
                "portfolio",
                `/api/v2/holdings/sources/${source.resourceRef.resourceId}`,
                signal,
              ),
              source,
              activeVault,
            );
            assertActive();
            if (before.state !== "active") throw new WorkspaceError("source_change_blocked");
            if (await instance.loadSourceMutation(source.resourceRef.resourceId))
              throw new WorkspaceError("source_mutation_pending");
            assertActive();
            beforeAuthorityVersion = before.authorityVersion;
          }
          const synced = await sync(source, signal, activeVault);
          assertActive();
          syncedAuthorityVersion = synced.authorityVersion;
          if (creationPacket) {
            await instance.finishSourceCreation(creationPacket, source, signal);
            assertActive();
            setState((previous) => ({ ...previous, sourceCreationId: null }));
          }
        }
        if (onSourceReady) {
          await onSourceReady(source);
          assertActive();
        }
        let upload =
          pending.current ??
          (preparedView && !onSourceReady
            ? null
            : await instance.loadOutbox(source.resourceRef.resourceId));
        assertActive();
        if (!upload) {
          const preview = stateRef.current.preview;
          if (!preview) throw new WorkspaceError("choose_file");
          if (!currentMetadata) {
            const metadata = await api(
              "portfolio",
              `/api/v2/holdings/sources/${source.resourceRef.resourceId}`,
              signal,
            );
            if (
              !record(metadata) ||
              metadata.contractVersion !== CONTRACT ||
              !sameSource(metadata.resourceRef, source.resourceRef) ||
              metadata.sourceEpoch !== source.sourceEpoch ||
              !Number.isSafeInteger(metadata.revision) ||
              (metadata.revision as number) < 0
            )
              throw new WorkspaceError("invalid_response");
            currentMetadata = sourceMetadata(metadata, source, activeVault);
          }
          if (currentMetadata.state !== "active") throw new WorkspaceError("source_change_blocked");
          if (preview.intent) {
            const base = preview.base;
            if (
              base
                ? base.sourceId !== source.resourceRef.resourceId ||
                  base.incarnation !== source.resourceRef.incarnation ||
                  base.sourceEpoch !== source.sourceEpoch ||
                  beforeAuthorityVersion !== base.authorityVersion ||
                  syncedAuthorityVersion === null ||
                  syncedAuthorityVersion < base.authorityVersion ||
                  currentMetadata.authorityVersion !== syncedAuthorityVersion ||
                  base.snapshotId !== currentMetadata.snapshotId ||
                  base.sourceRevision !== currentMetadata.revision
                : currentMetadata.revision !== 0
            )
              throw new WorkspaceError("version_conflict");
            if (
              preview.importPlan?.mode === "replace" &&
              preview.importPlan.protectedManualCount &&
              !preview.importPlan.overwriteManual
            )
              throw new WorkspaceError("confirm_manual_overwrite");
          }
          if (
            currentMetadata.snapshotId &&
            (currentMetadata.snapshotSourceEpoch === null ||
              currentMetadata.snapshotSourceEpoch === source.sourceEpoch)
          ) {
            const accounts = (value: SavedHoldings) =>
              value.data.accounts
                .map((account) => account.accountId)
                .sort()
                .join("|");
            let stored: SavedHoldings | null = null;
            if (preparedView) {
              const verified = verifiedSnapshot.current;
              const cached = displayCache.current.holdings.get(holdingKey(source, activeVault)) as
                CachedHolding | undefined;
              if (
                cached &&
                verified &&
                verified.sourceId === source.resourceRef.resourceId &&
                verified.snapshotId === currentMetadata.snapshotId &&
                verified.revision === currentMetadata.revision &&
                verified.state === "active" &&
                verified.currentEpoch === source.sourceEpoch &&
                verified.authorityVersion === currentMetadata.authorityVersion &&
                cached.metadata.snapshotId === currentMetadata.snapshotId &&
                cached.metadata.revision === currentMetadata.revision &&
                cached.metadata.authorityVersion === currentMetadata.authorityVersion &&
                cached.metadata.state === "active" &&
                cached.metadata.source.sourceEpoch === source.sourceEpoch
              ) {
                stored = cached.content;
              } else {
                if (!preparedView.snapshot) throw new WorkspaceError("invalid_response");
                stored = (
                  await openVerifiedSnapshot(
                    instance,
                    source,
                    activeVault,
                    currentMetadata,
                    preparedView.snapshot,
                    assertActive,
                  )
                ).content;
              }
            } else {
              stored = await readSaved(source, signal, assertActive);
              assertActive();
            }
            const verified = verifiedSnapshot.current;
            if (
              !stored ||
              !verified ||
              verified.sourceId !== source.resourceRef.resourceId ||
              verified.snapshotId !== currentMetadata.snapshotId ||
              verified.revision !== currentMetadata.revision ||
              verified.state !== "active" ||
              verified.currentEpoch !== source.sourceEpoch ||
              verified.authorityVersion !== currentMetadata.authorityVersion
            )
              throw new WorkspaceError("version_conflict");
            if (
              verified.sourceEpoch === source.sourceEpoch &&
              accounts(stored) !== accounts(preview.resourceContent)
            )
              throw new WorkspaceError("scope_change_requires_fence");
          }
          upload = await instance.sealSnapshot({
            content: factsContent(preview.resourceContent)
              ? bindFacts(
                  preview.resourceContent,
                  currentMetadata.revision + 1,
                  preview.base ?? null,
                )
              : preview.resourceContent,
            source,
            expectedRevision: currentMetadata.revision,
            snapshotId: preview.resourceContent.data.snapshotId,
          });
          assertActive();
        }
        if (
          !sameSource(upload.source?.resourceRef, source.resourceRef) ||
          upload.source.sourceEpoch !== source.sourceEpoch
        )
          throw new WorkspaceError("version_conflict");
        pending.current = upload;
        setState((previous) => ({ ...previous, hasPending: true }));
        const receipt = await api(
          "portfolio",
          `/api/v2/holdings/sources/${source.resourceRef.resourceId}/snapshots/${upload.snapshotId}`,
          signal,
          {
            method: "PUT",
            json: {
              contractVersion: CONTRACT,
              expectedRevision: upload.expectedRevision,
              carrier: upload.carrier,
            },
            headers: {
              "Idempotency-Key": upload.operationId,
              "X-FolioView-Author-Key": upload.authorKeyId,
            },
          },
        );
        assertActive();
        await finishHoldingsSave(instance, upload, receipt, assertActive);
        pending.current = null;
        if (rawEditNote) {
          const normalizedNote = normalizeSnapshotNoteInput(rawEditNote);
          if (normalizedNote && isValidSnapshotNoteText(normalizedNote)) {
            try {
              const savedRevision =
                record(receipt) && Number.isSafeInteger(receipt.revision)
                  ? (receipt.revision as number)
                  : upload.expectedRevision + 1;
              const { noteCarrier } = await instance.sealSnapshotNote({
                ref: source.resourceRef,
                snapshotId: upload.snapshotId,
                revision: savedRevision,
                sourceEpoch: source.sourceEpoch,
                note: normalizedNote,
              });
              await api(
                "portfolio",
                holdingsNotePath(source.resourceRef.resourceId, upload.snapshotId),
                signal,
                {
                  method: "PUT",
                  json: {
                    contractVersion: CONTRACT,
                    profile: HOLDINGS_NOTE_PROFILE,
                    noteCarrier,
                  },
                },
              );
            } catch {
              // Best-effort note write must never fail or roll back the committed holdings save.
            }
          }
        }
        recordSavedHoldings(upload);
        setState((previous) => ({
          ...previous,
          preview: null,
          importPreview: null,
          content: null,
          hasPending: false,
          discardOperationId: null,
          notice: "saved",
        }));
        await readSaved(
          source,
          signal,
          assertActive,
          false,
          activeVault,
          false,
          undefined,
          canUseFastView,
        );
        setState((previous) => ({ ...previous, notice: "saved" }));
      }),
    [
      api,
      finishHoldingsSave,
      liveSession,
      openVerifiedSnapshot,
      owner,
      perform,
      queryHoldingsView,
      readCurrent,
      readSaved,
      recordSavedHoldings,
      registerSource,
      sync,
    ],
  );

  const checkPending = useCallback(
    (confirmedOperation: string | null = null) =>
      perform("recovering", async ({ assertActive, signal }) => {
        const instance = liveSession();
        const source = selectedSource(stateRef.current.sources, stateRef.current.selectedSourceId);
        if (!source) throw new WorkspaceError("invalid_response");
        const upload =
          pending.current ?? (await instance.loadOutbox(source.resourceRef.resourceId));
        assertActive();
        if (!upload || upload.source.resourceRef.resourceId !== source.resourceRef.resourceId)
          throw new WorkspaceError("invalid_response");
        if (confirmedOperation !== null && confirmedOperation !== upload.operationId)
          throw new WorkspaceError("version_conflict");
        pending.current = upload;
        const transferred = Boolean(stateRef.current.vault?.userAuthority);
        const receipt = await api(
          "portfolio",
          `/api/v2/holdings/sources/${source.resourceRef.resourceId}/operations/${upload.operationId}${transferred ? "/synchronize-revision" : ""}`,
          signal,
          {
            allowMissing: true,
            ...(transferred
              ? { method: "POST" as const, json: { contractVersion: CONTRACT } }
              : {}),
          },
        );
        assertActive();
        if (receipt !== null) {
          await finishHoldingsSave(instance, upload, receipt, assertActive);
          pending.current = null;
          recordSavedHoldings(upload);
          setState((previous) => ({
            ...previous,
            hasPending: false,
            discardOperationId: null,
            preview: null,
            importPreview: null,
            content: null,
          }));
          await readSaved(source, signal, assertActive);
          setState((previous) => ({ ...previous, notice: "receipt_recovered" }));
          return;
        }
        if (confirmedOperation === null) {
          setState((previous) => ({
            ...previous,
            hasPending: true,
            discardOperationId: upload.operationId,
            notice: "",
          }));
          return;
        }
        // Discard only this device's exact retry packet. A 404 is not a cancellation
        // fence: a previously sent request may still commit. No server deletion occurs.
        await instance.clearOutbox(source.resourceRef.resourceId, upload.operationId);
        assertActive();
        pending.current = null;
        setState((previous) => ({
          ...previous,
          hasPending: false,
          discardOperationId: null,
          preview: null,
          importPreview: null,
          content: null,
          notice: "retry_discarded",
        }));
        await readSaved(source, signal, assertActive);
        setState((previous) => ({ ...previous, notice: "retry_discarded" }));
      }),
    [api, finishHoldingsSave, liveSession, perform, readSaved, recordSavedHoldings],
  );

  const freshSource = useCallback(
    async (signal: AbortSignal, assertActive: () => void, refreshAuthority = true) => {
      const before = stateRef.current;
      const instance = liveSession();
      if (!capabilitiesRef.current.portfolio || before.phase !== "unlocked" || before.newSource)
        throw new WorkspaceError("unlock_required");
      const fresh = await readCurrent(signal);
      assertActive();
      const source = selectedSource(fresh.sources, before.selectedSourceId);
      if (!fresh.vault || !source) throw new WorkspaceError("invalid_response");
      let metadata = sourceMetadata(
        await api("portfolio", `/api/v2/holdings/sources/${source.resourceRef.resourceId}`, signal),
        source,
        fresh.vault,
      );
      assertActive();
      if (refreshAuthority && metadata.state !== "revoking") {
        await instance.acceptVault(fresh.vault);
        assertActive();
        await sync(source, signal, fresh.vault);
        metadata = sourceMetadata(
          await api(
            "portfolio",
            `/api/v2/holdings/sources/${source.resourceRef.resourceId}`,
            signal,
          ),
          source,
          fresh.vault,
        );
        assertActive();
      }
      setState((previous) => ({
        ...previous,
        vault: fresh.vault,
        sources: fresh.sources,
        selectedSourceId: source.resourceRef.resourceId,
        sourceMetadata: metadata,
        ...(metadata.state === "revoking" || metadata.state === "deleted" ? { content: null } : {}),
      }));
      return { instance, vault: fresh.vault, source, metadata };
    },
    [api, liveSession, readCurrent, sync],
  );

  const reviewSourceChange = useCallback(
    (action: SourceMutationAction) =>
      perform("changing-source", async ({ signal, assertActive }) => {
        const before = stateRef.current;
        if (
          !before.canWriteState ||
          before.needsDeviceApproval ||
          before.hasPending ||
          before.sourceMutation ||
          before.sourceCreationId
        )
          throw new WorkspaceError("source_change_blocked");
        const fresh = await freshSource(signal, assertActive);
        if (!(
          fresh.metadata.state === "active" ||
          (action === "delete" && fresh.metadata.state === "disconnected")
        ))
          throw new WorkspaceError("source_change_blocked");
        if (
          (await fresh.instance.loadOutbox(fresh.source.resourceRef.resourceId)) ||
          (await fresh.instance.loadSourceMutation(fresh.source.resourceRef.resourceId))
        )
          throw new WorkspaceError("source_change_blocked");
        assertActive();
        setState((previous) => ({
          ...previous,
          sourceReview: {
            action,
            source: fresh.metadata.source,
            authorityVersion: fresh.metadata.authorityVersion,
          },
          staleSourceMutation: false,
        }));
      }),
    [freshSource, perform],
  );

  const showAfterDeletion = useCallback(
    async (
      current: { vault: Vault | null; sources: Source[] },
      signal: AbortSignal,
      assertActive: () => void,
    ) => {
      displayCache.current.holdings.clear();
      pausedDisplay.current = null;
      verifiedSnapshot.current = null;
      pending.current = null;
      const next = current.sources.at(-1);
      setState((previous) => ({
        ...previous,
        vault: current.vault,
        sources: current.sources,
        selectedSourceId: next?.resourceRef.resourceId ?? null,
        newSource: false,
        sourceMetadata: null,
        sourceMutation: null,
        sourceReview: null,
        staleSourceMutation: false,
        preview: null,
        importPreview: null,
        content: null,
        hasPending: false,
        error: "",
        notice: "source_deleted",
      }));
      if (next && current.vault) await readSaved(next, signal, assertActive, false, current.vault);
    },
    [readSaved],
  );
  const completeSourceChange = useCallback(
    async (
      instance: EncryptedVaultSession,
      original: SourceMutationReceipt,
      packet: SourceMutationPacket | null,
      signal: AbortSignal,
      assertActive: () => void,
    ) => {
      const sourceId = original.resourceRef.resourceId;
      const target = {
        resourceRef: original.resourceRef,
        sourceEpoch: original.sourceEpoch,
      } as Source;
      let receipt = original;
      if (receipt.state === "pending") {
        const result = await api(
          "portfolio",
          `/api/v2/holdings/sources/${sourceId}/mutations/${original.operationId}/synchronize`,
          signal,
          {
            method: "POST",
            json: { contractVersion: CONTRACT },
            allowMissing: original.action === "delete",
          },
        );
        assertActive();
        if (result === null) {
          packet ??= await instance.loadSourceMutation(sourceId);
          const fresh = await readCurrent(signal);
          assertActive();
          if (
            !packet ||
            packet.operationId !== original.operationId ||
            !(await reconcileRemovedSource(instance, fresh, packet, signal, assertActive))
          )
            throw new WorkspaceError("invalid_response");
          return showAfterDeletion(fresh, signal, assertActive);
        }
        receipt = mutationReceipt(result, target, original.operationId);
        if (receipt.state !== "acknowledged" || receipt.action !== original.action)
          throw new WorkspaceError("invalid_response");
      }
      packet ??= await instance.loadSourceMutation(sourceId);
      assertActive();
      const current = await readCurrent(signal);
      assertActive();
      const source = current.sources.find((item) => item.resourceRef.resourceId === sourceId);
      if (!current.vault) throw new WorkspaceError("invalid_response");
      if (receipt.action === "delete") {
        await instance.acceptVault(current.vault);
        assertActive();
        if (
          current.vault.userAuthority?.sources.some((item) =>
            sameSource(item.binding.ref, receipt.resourceRef),
          )
        )
          throw new WorkspaceError("source_change_blocked");
      }
      if (packet?.operationId === receipt.operationId) {
        await instance.finishSourceMutation(packet, receipt, signal);
        assertActive();
      }
      if (!source && receipt.action === "delete") {
        return showAfterDeletion(current, signal, assertActive);
      }
      if (!source) throw new WorkspaceError("invalid_response");
      setState((previous) => ({
        ...previous,
        vault: current.vault,
        sources: current.sources,
        sourceMutation: null,
        sourceReview: null,
        content: null,
        preview: original.action === "fence" ? previous.preview : null,
      }));
      await readSaved(source, signal, assertActive);
      assertActive();
      setState((previous) => ({ ...previous, notice: "source_change_acknowledged" }));
    },
    [api, readCurrent, readSaved, reconcileRemovedSource, showAfterDeletion],
  );

  const resumeSourceChange = useCallback(
    () =>
      perform("changing-source", async ({ signal, assertActive }) => {
        const visible = stateRef.current.sourceMutation;
        if (!visible) throw new WorkspaceError("invalid_operation");
        if (visible.action === "delete" && stateRef.current.selectedSourceId) {
          const id = stateRef.current.selectedSourceId;
          const instance = liveSession();
          const packet = await instance.loadSourceMutation(id);
          const current = await readCurrent(signal);
          assertActive();
          if (
            packet?.operationId === visible.operationId &&
            (await reconcileRemovedSource(instance, current, packet, signal, assertActive))
          )
            return showAfterDeletion(current, signal, assertActive);
        }
        const fresh = await freshSource(signal, assertActive, false);
        const sourceId = fresh.source.resourceRef.resourceId;
        const target = { ...fresh.source, sourceEpoch: visible.sourceEpoch };
        let value = await api(
          "portfolio",
          `/api/v2/holdings/sources/${sourceId}/mutations/${visible.operationId}`,
          signal,
          { allowMissing: true },
        );
        assertActive();
        let packet: SourceMutationPacket | null = null;
        if (value === null) {
          packet = await fresh.instance.loadSourceMutation(sourceId);
          assertActive();
          if (!packet || packet.operationId !== visible.operationId)
            throw new WorkspaceError("invalid_response");
          if (
            fresh.metadata.source.sourceEpoch > packet.source.sourceEpoch ||
            fresh.metadata.authorityVersion > packet.body.expectedVersion
          ) {
            setState((previous) => ({
              ...previous,
              staleSourceMutation: true,
              sourceReview: null,
            }));
            return;
          }
          if (
            fresh.metadata.state !== "active" &&
            !(packet.action === "delete" && fresh.metadata.state === "disconnected")
          )
            throw new WorkspaceError("source_change_blocked");
          if (
            fresh.metadata.authorityVersion !== packet.body.expectedVersion ||
            fresh.metadata.source.sourceEpoch !== packet.source.sourceEpoch
          )
            throw new WorkspaceError("version_conflict");
          value = await api(
            "portfolio",
            `/api/v2/holdings/sources/${sourceId}/mutations/${packet.action}`,
            signal,
            {
              method: "POST",
              json: packet.body,
              headers: {
                "Idempotency-Key": packet.operationId,
                "X-FolioView-Author-Key": packet.authorKeyId,
              },
            },
          );
          assertActive();
        }
        let receipt = mutationReceipt(value, target, visible.operationId);
        if (receipt.action !== visible.action) throw new WorkspaceError("invalid_response");
        setState((previous) => ({
          ...previous,
          content: receipt.action === "delete" ? null : previous.content,
          preview: receipt.action === "fence" ? previous.preview : null,
          sourceReview: null,
          staleSourceMutation: false,
          sourceMutation: { ...visible, state: "pending" },
        }));
        await completeSourceChange(fresh.instance, receipt, packet, signal, assertActive);
      }),
    [
      api,
      freshSource,
      perform,
      completeSourceChange,
      readCurrent,
      liveSession,
      reconcileRemovedSource,
      showAfterDeletion,
    ],
  );

  const confirmSourceChange = useCallback(
    () =>
      perform("changing-source", async ({ signal, assertActive }) => {
        const reviewed = stateRef.current.sourceReview;
        if (
          !reviewed ||
          stateRef.current.hasPending ||
          stateRef.current.sourceMutation ||
          !stateRef.current.canWriteState
        )
          throw new WorkspaceError("source_review_required");
        const fresh = await freshSource(signal, assertActive);
        if (
          !sameSource(fresh.source.resourceRef, reviewed.source.resourceRef) ||
          fresh.metadata.source.sourceEpoch !== reviewed.source.sourceEpoch ||
          fresh.metadata.authorityVersion !== reviewed.authorityVersion ||
          !(
            fresh.metadata.state === "active" ||
            (reviewed.action === "delete" && fresh.metadata.state === "disconnected")
          )
        )
          throw new WorkspaceError("version_conflict");
        const packet = await fresh.instance.prepareSourceMutation({
          source: reviewed.source,
          expectedVersion: reviewed.authorityVersion,
          action: reviewed.action,
        });
        assertActive();
        setState((previous) => ({
          ...previous,
          sourceReview: null,
          preview: reviewed.action === "fence" ? previous.preview : null,
          content: reviewed.action === "delete" ? null : previous.content,
          sourceMutation: {
            operationId: packet.operationId,
            action: packet.action,
            sourceEpoch: packet.source.sourceEpoch + 1,
            state: "prepared",
          },
          staleSourceMutation: false,
        }));
        const receipt = mutationReceipt(
          await api(
            "portfolio",
            `/api/v2/holdings/sources/${packet.source.resourceRef.resourceId}/mutations/${packet.action}`,
            signal,
            {
              method: "POST",
              json: packet.body,
              headers: {
                "Idempotency-Key": packet.operationId,
                "X-FolioView-Author-Key": packet.authorKeyId,
              },
            },
          ),
          { ...packet.source, sourceEpoch: packet.source.sourceEpoch + 1 },
          packet.operationId,
        );
        assertActive();
        await fresh.instance.verifySourceMutationReceipt(packet, receipt);
        assertActive();
        setState((previous) => ({
          ...previous,
          sourceMetadata: null,
          sourceMutation: {
            operationId: receipt.operationId,
            action: receipt.action,
            sourceEpoch: receipt.sourceEpoch,
            state: "pending",
          },
          notice: "source_change_pending",
        }));
        await completeSourceChange(fresh.instance, receipt, packet, signal, assertActive);
      }),
    [api, freshSource, perform, completeSourceChange],
  );

  const discardStaleSourceChange = useCallback(
    () =>
      perform("changing-source", async ({ signal, assertActive }) => {
        const visible = stateRef.current.sourceMutation;
        if (!visible || !stateRef.current.staleSourceMutation)
          throw new WorkspaceError("source_review_required");
        const fresh = await freshSource(signal, assertActive, false);
        const packet = await fresh.instance.loadSourceMutation(fresh.source.resourceRef.resourceId);
        assertActive();
        if (
          !packet ||
          packet.operationId !== visible.operationId ||
          fresh.metadata.state === "revoking" ||
          fresh.metadata.source.sourceEpoch < packet.source.sourceEpoch ||
          (fresh.metadata.source.sourceEpoch === packet.source.sourceEpoch &&
            fresh.metadata.authorityVersion <= packet.body.expectedVersion)
        )
          throw new WorkspaceError("version_conflict");
        const missing = await api(
          "portfolio",
          `/api/v2/holdings/sources/${fresh.source.resourceRef.resourceId}/mutations/${packet.operationId}`,
          signal,
          { allowMissing: true },
        );
        assertActive();
        if (missing !== null) throw new WorkspaceError("version_conflict");
        await fresh.instance.discardSourceMutation(
          packet,
          fresh.metadata.source,
          signal,
          fresh.metadata.authorityVersion,
        );
        assertActive();
        setState((previous) => ({
          ...previous,
          sourceMutation: null,
          staleSourceMutation: false,
          notice: "source_change_discarded",
        }));
        await readSaved(fresh.source, signal, assertActive);
      }),
    [api, freshSource, perform, readSaved],
  );

  const selectHoldingsSource = useCallback(
    async (sourceId: string) => {
      const before = stateRef.current;
      if (ownerRef.current !== owner || before.phase !== "unlocked") return;
      if (before.preview) return;
      if (current.current) {
        if (before.busy !== "reading") return;
        ++serial.current;
        current.current.controller.abort();
        current.current = null;
      }
      const selected = before.sources.find((row) => row.resourceRef.resourceId === sourceId);
      if (!selected || !before.vault) return;
      const id = ++selectionSerial.current;
      const cached = displayCache.current.holdings.get(holdingKey(selected, before.vault)) as
        CachedHolding | undefined;
      pending.current = null;
      verifiedSnapshot.current = null;
      setState((previous) => ({
        ...previous,
        selectedSourceId: sourceId,
        newSource: false,
        preview: null,
        importPreview: null,
        content: cached?.content ?? null,
        sourceMetadata: cached?.metadata ?? null,
        hasPending: false,
        sourceReview: null,
        sourceMutation: null,
        staleSourceMutation: false,
      }));
      await perform("reading", async ({ signal, assertActive: assertOperation }) => {
        const assertActive = () => {
          assertOperation();
          if (selectionSerial.current !== id) throw new WorkspaceError("cancelled");
        };
        const fresh = await readCurrent(signal);
        const instance = liveSession();
        assertActive();
        const source = fresh.sources.find((item) => item.resourceRef.resourceId === sourceId);
        if (!fresh.vault || !source) {
          displayCache.current.holdings.clear();
          throw new WorkspaceError("invalid_response");
        }
        await instance.acceptVault(fresh.vault);
        assertActive();
        setState((previous) => ({ ...previous, vault: fresh.vault, sources: fresh.sources }));
        await readSaved(source, signal, assertActive, true, fresh.vault);
      });
    },
    [owner, liveSession, perform, readCurrent, readSaved],
  );

  const beginNewSource = useCallback(() => {
    if (ownerRef.current !== owner || current.current) return;
    const before = stateRef.current;
    if (
      before.phase !== "unlocked" ||
      !before.canWriteState ||
      before.hasPending ||
      before.preview?.intent === "edit" ||
      before.preview?.intent === "manual" ||
      before.sourceMutation ||
      before.sourceCreationId ||
      before.sources.length >= 10
    )
      return;
    pending.current = null;
    setState((previous) => ({
      ...previous,
      newSource: true,
      selectedSourceId: null,
      preview: previous.importPreview?.facts
        ? {
            ...previous.importPreview,
            resourceContent: previous.importPreview.facts,
            intent: "import",
            base: undefined,
            changes: [],
          }
        : previous.preview,
      sourceMetadata: null,
      sourceReview: null,
      sourceMutation: null,
      content: null,
      hasPending: false,
      error: "",
      notice: "new_source",
      staleSourceMutation: false,
    }));
  }, [owner]);

  const resumeSourceCreation = useCallback(
    () =>
      perform("recovering", async ({ signal, assertActive }) => {
        const instance = liveSession();
        const packet = await instance.loadSourceCreation();
        assertActive();
        if (!packet || packet.sourceId !== stateRef.current.sourceCreationId)
          throw new WorkspaceError("invalid_operation");
        let fresh = await readCurrent(signal);
        assertActive();
        if (!fresh.vault) throw new WorkspaceError("invalid_response");
        let source = fresh.sources.find((item) => item.resourceRef.resourceId === packet.sourceId);
        if (!source) {
          await registerSource(fresh.vault, packet, signal);
          fresh = await readCurrent(signal);
          assertActive();
          source = fresh.sources.find((item) => item.resourceRef.resourceId === packet.sourceId);
        }
        if (!source || !fresh.vault) throw new WorkspaceError("invalid_response");
        await sync(source, signal, fresh.vault);
        assertActive();
        await instance.finishSourceCreation(packet, source, signal);
        assertActive();
        setState((previous) => ({
          ...previous,
          vault: fresh.vault,
          sources: fresh.sources,
          selectedSourceId: source!.resourceRef.resourceId,
          sourceCreationId: null,
          newSource: false,
          sourceReview: null,
          content: null,
        }));
        await readSaved(source, signal, assertActive);
        setState((previous) => ({ ...previous, notice: "source_created" }));
      }),
    [liveSession, perform, readCurrent, readSaved, registerSource, sync],
  );

  const discardSourceCreation = useCallback(
    () =>
      perform("recovering", async ({ signal, assertActive }) => {
        const instance = liveSession();
        const packet = await instance.loadSourceCreation();
        assertActive();
        if (!packet || packet.sourceId !== stateRef.current.sourceCreationId)
          throw new WorkspaceError("invalid_operation");
        const fresh = await readCurrent(signal);
        assertActive();
        if (!fresh.vault) throw new WorkspaceError("invalid_response");
        if (fresh.sources.some((source) => source.resourceRef.resourceId === packet.sourceId))
          throw new WorkspaceError("source_creation_exists");
        await instance.discardSourceCreation(packet, fresh.vault, fresh.sources, signal);
        assertActive();
        setState((previous) => ({
          ...previous,
          sourceCreationId: null,
          notice: "source_creation_discarded",
        }));
      }),
    [liveSession, perform, readCurrent],
  );

  const initializeHoldingsSource = useCallback(
    () =>
      perform("reading", async ({ signal, assertActive }) => {
        const instance = liveSession();
        const fresh = await readCurrent(signal);
        assertActive();
        const source = selectedSource(fresh.sources, stateRef.current.selectedSourceId);
        if (
          !fresh.vault ||
          !source ||
          source.sourceEpoch !== 1 ||
          stateRef.current.sourceMutation ||
          stateRef.current.sourceCreationId
        )
          throw new WorkspaceError("source_change_blocked");
        await instance.acceptVault(fresh.vault);
        assertActive();
        if (await instance.loadSourceMutation(source.resourceRef.resourceId))
          throw new WorkspaceError("source_mutation_pending");
        assertActive();
        // Explicit preparation of this known first-epoch source is bounded and may
        // fail closed if Portfolio already has a pending fence. It never creates a source.
        await sync(source, signal, fresh.vault);
        assertActive();
        setState((previous) => ({ ...previous, vault: fresh.vault, sources: fresh.sources }));
        await readSaved(source, signal, assertActive);
      }),
    [liveSession, perform, readCurrent, readSaved, sync],
  );

  const lock = useCallback(() => {
    if (ownerRef.current !== owner) return;
    if (!start && uid) {
      setSharedUnlockOwner(null);
      EncryptedVaultSession.lockSharedUnlock?.(uid);
      return;
    }
    ++serial.current;
    current.current?.controller.abort();
    current.current = null;
    terminate();
    setState((previous) => ({
      ...previous,
      preview: null,
      importPreview: null,
      content: null,
      sourceMetadata: null,
      sourceReview: null,
      sourceMutation: null,
      busy: null,
      hasPending: false,
      discardOperationId: null,
      phase: lockedPhase(previous),
      archiveDeletionReview: null,
      archiveDeletionError: "",
      error: "",
      notice: "",
      canWriteState: false,
      keyManagement: null,
      deviceReview: null,
      deviceChange: null,
      needsDeviceApproval: false,
      recoveryCheck: null,
      keyNotice: "",
      recoveryExport: null,
      keyRenewal: null,
      keyRenewalCancellation: false,
      keyRenewalFailure: false,
    }));
  }, [owner, start, uid, terminate]);

  sharedHandlers.current = { lock, reload };
  useEffect(() => {
    if (typeof document === "undefined") return;
    let hidden = document.visibilityState === "hidden";
    let resumeInitialCheck = false;
    const currentSession = () =>
      Boolean(owner && session.current?.owner === owner && stateRef.current.phase === "unlocked");
    const change = () => {
      const nextHidden = document.visibilityState === "hidden";
      if (hidden === nextHidden) return;
      hidden = nextHidden;
      if (hidden) {
        if (stateRef.current.phase === "checking" && current.current?.busy === "loading")
          resumeInitialCheck = true;
        const sameSession =
          currentSession() && hasFreshWorkspaceDisplay(vaultCheckedAt.current, Date.now());
        if (sameSession && !current.current) {
          const { vault, selectedSourceId, content, sourceMetadata, preview, importPreview } =
            stateRef.current;
          pausedDisplay.current = {
            generation: vaultGeneration.current,
            vault,
            sourceId: selectedSourceId,
            view: { content, sourceMetadata, preview, importPreview },
          };
        } else {
          pausedDisplay.current = null;
          vaultCheckedAt.current = null;
          displayCache.current.clear();
        }
        resumedDisplayVault.current = null;
        ++selectionSerial.current;
        ++serial.current;
        current.current?.controller.abort();
        current.current = null;
        setState((previous) => ({
          ...previous,
          content: null,
          sourceMetadata: null,
          preview: null,
          importPreview: null,
          sourceReview: null,
          busy: null,
        }));
      } else {
        const saved = pausedDisplay.current;
        pausedDisplay.current = null;
        if (ownerRef.current !== owner) return;
        if (resumeInitialCheck) {
          resumeInitialCheck = false;
          if (stateRef.current.phase === "checking" && !current.current)
            void sharedHandlers.current.reload();
        }
        if (!currentSession()) return;
        if (
          saved &&
          saved.generation === vaultGeneration.current &&
          saved.vault === stateRef.current.vault &&
          saved.sourceId === stateRef.current.selectedSourceId &&
          hasFreshWorkspaceDisplay(vaultCheckedAt.current, Date.now())
        ) {
          setState((previous) =>
            ownerRef.current === owner &&
            previous.owner === owner &&
            previous.phase === "unlocked" &&
            previous.vault === saved.vault &&
            previous.selectedSourceId === saved.sourceId &&
            saved.generation === vaultGeneration.current
              ? { ...previous, ...saved.view }
              : previous,
          );
          return;
        }
        displayCache.current.clear();
        void sharedHandlers.current.reload();
      }
    };
    document.addEventListener("visibilitychange", change);
    return () => document.removeEventListener("visibilitychange", change);
  }, [owner]);
  useEffect(() => {
    setSharedUnlockOwner(null);
    if (!uid || !owner || !configured) return;
    return EncryptedVaultSession.watchUnlock?.(
      uid,
      () => {
        if (ownerRef.current !== owner) return;
        // Market can lock a peer session without fetching or opening its vault.
        if (!start) setSharedUnlockOwner(owner);
        else if (stateRef.current.phase === "locked" && !current.current)
          void sharedHandlers.current.reload();
      },
      () => {
        if (ownerRef.current !== owner) return;
        if (!start) setSharedUnlockOwner(null);
        else sharedHandlers.current.lock();
      },
    );
  }, [start, uid, owner, configured]);
  useEffect(() => {
    if (state.owner === owner && state.phase === "unlocked")
      session.current?.instance.publishUnlock?.();
  }, [owner, state.owner, state.phase]);

  const assertInboxSession = useCallback(
    (instance: EncryptedVaultSession, generation: number) => {
      if (
        !owner ||
        ownerRef.current !== owner ||
        !capabilitiesRef.current.hub ||
        session.current?.instance !== instance ||
        vaultGeneration.current !== generation ||
        stateRef.current.owner !== owner ||
        stateRef.current.phase !== "unlocked"
      )
        throw new WorkspaceError("unlock_required");
    },
    [owner],
  );

  const refreshVault = useCallback(
    async (
      signal: AbortSignal,
      forState = false,
      readCurrentResponse?: () => Promise<Response>,
      reuseOwnerResume = false,
    ): Promise<Vault> => {
      const instance = liveSession(),
        generation = vaultGeneration.current;
      assertInboxSession(instance, generation);
      const resumed = resumedDisplayVault.current;
      resumedDisplayVault.current = null;
      if (reuseOwnerResume && !forState && resumed) {
        const age = Date.now() - resumed.checkedAt;
        // Hand the freshly verified startup read to the first automatic display only.
        if (
          auth.ownerCapabilities?.userVault &&
          resumed.vault === stateRef.current.vault &&
          resumed.serial === serial.current &&
          !signal.aborted &&
          age >= 0 &&
          age < 5000
        )
          return resumed.vault;
      }
      // Agent actions supply their cancellable admission-aware GET transport.
      // Keep the same bounded parser, Owner fences and Worker verification here.
      const refreshed =
        readCurrentResponse && !auth.ownerCapabilities?.userVault
          ? aggregate(
              await api("agent-hub", "/api/v2/vaults/current", signal, {}, readCurrentResponse),
            )
          : await readCurrent(signal);
      assertInboxSession(instance, generation);
      if (signal.aborted || !refreshed.vault) throw new WorkspaceError("invalid_response");
      const privateDisplayVault = resourceDisplaySnapshot(refreshed.vault);
      const displayVault = privateDisplayVault?.vault ?? refreshed.vault;
      let access: { canWriteState: boolean };
      try {
        access = forState
          ? (await instance.acceptVault(displayVault), { canWriteState: true })
          : await instance.acceptResultVault(displayVault);
      } catch (error) {
        if (
          [
            "key_revoked",
            "untrusted_vault",
            "registry_conflict",
            "rollback_detected",
            "wrong_account",
            "insufficient_scope",
          ].includes(errorCode(error))
        )
          sharedHandlers.current.lock();
        throw error;
      }
      assertInboxSession(instance, generation);
      if (signal.aborted) throw new WorkspaceError("cancelled");
      const verifiedDisplay = privateDisplayVault
        ? await proveResourceDisplay(privateDisplayVault, refreshed.sources, instance, () => {
            assertInboxSession(instance, generation);
            if (signal.aborted) throw new WorkspaceError("cancelled");
          })
        : null;
      const selected = stateRef.current.sourceMetadata?.source;
      const currentSource =
        selected &&
        refreshed.sources.find((row) => sameSource(row.resourceRef, selected.resourceRef));
      const changedSource =
        selected && (!currentSource || currentSource.sourceEpoch !== selected.sourceEpoch);
      if (changedSource) displayCache.current.holdings.clear();
      vaultCheckedAt.current = Date.now();
      setState((previous) => ({
        ...previous,
        vault: displayVault,
        verifiedDisplay,
        sources: refreshed.sources,
        canWriteState: access.canWriteState,
        ...(changedSource ? { content: null, sourceMetadata: null } : {}),
      }));
      return displayVault;
    },
    [
      api,
      assertInboxSession,
      auth.ownerCapabilities?.userVault,
      liveSession,
      readCurrent,
      proveResourceDisplay,
    ],
  );

  const openResult = useCallback(
    async (args: OpenResultArgs) => {
      const instance = liveSession(),
        generation = vaultGeneration.current;
      assertInboxSession(instance, generation);
      const value = await instance.openResult(args);
      assertInboxSession(instance, generation);
      return value;
    },
    [assertInboxSession, liveSession],
  );

  const signResultState = useCallback(
    async (args: { metadata: ResultMetadata; changes: ResultStateChanges }) => {
      const instance = liveSession(),
        generation = vaultGeneration.current;
      assertInboxSession(instance, generation);
      const value = await instance.signResultState(args);
      assertInboxSession(instance, generation);
      return value;
    },
    [assertInboxSession, liveSession],
  );

  // Tasks share the existing owner-fenced Worker. Callers receive role-bound
  // operations, never a Worker handle, unwrapped key or another account's session.
  const taskGeneration = vaultGeneration.current;
  const taskCall = useCallback(
    async <T>(action: (instance: EncryptedVaultSession) => Promise<T>) => {
      if (taskGeneration !== vaultGeneration.current) throw new WorkspaceError("unlock_required");
      const instance = liveSession(),
        generation = vaultGeneration.current;
      assertInboxSession(instance, generation);
      const value = await action(instance);
      assertInboxSession(instance, generation);
      return value;
    },
    [assertInboxSession, liveSession, taskGeneration],
  );
  const loadHoldingsAgentSync = useCallback(
    () => taskCall((instance) => instance.loadHoldingsAgentSync()),
    [taskCall],
  );
  const finishHoldingsAgentSync = useCallback(
    (sync: HoldingsAgentSync) => taskCall((instance) => instance.finishHoldingsAgentSync(sync)),
    [taskCall],
  );
  const loadChannelFollowsAgentSync = useCallback(
    () => taskCall((instance) => instance.loadChannelFollowsAgentSync()),
    [taskCall],
  );
  const updateChannelFollowsAgentSync = useCallback(
    (vaultId: string, marker: ChannelFollowsAgentSync, stage: boolean) =>
      taskCall((instance) => instance.updateChannelFollowsAgentSync(vaultId, marker, stage)),
    [taskCall],
  );
  const loadWatchlistAgentSync = useCallback(
    () => taskCall((instance) => instance.loadWatchlistAgentSync()),
    [taskCall],
  );
  const stageLockedWatchlistAgentSync = useCallback(
    async (owner: string, revision: number, vaultId?: string, signal?: AbortSignal) => {
      if (auth.status !== "authenticated" || !auth.profile?.uid || auth.sessionKey !== owner)
        throw new WorkspaceError("unlock_required");
      return EncryptedVaultSession.stageLockedWatchlistAgentSync(
        auth.profile.uid,
        revision,
        vaultId,
        signal,
      );
    },
    [auth.profile?.uid, auth.sessionKey, auth.status],
  );
  const updateWatchlistAgentSync = useCallback(
    (vaultId: string, marker: UserListAgentSync, stage: boolean) =>
      taskCall((instance) => instance.updateWatchlistAgentSync(vaultId, marker, stage)),
    [taskCall],
  );
  const verifyAgentRestoration = useCallback(
    (args: Parameters<EncryptedVaultSession["verifyAgentRestoration"]>[0]) =>
      taskCall((instance) => instance.verifyAgentRestoration(args)),
    [taskCall],
  );
  const prepareRestoredConsent = useCallback(
    (args: Parameters<EncryptedVaultSession["prepareRestoredConsent"]>[0]) =>
      taskCall((instance) => instance.prepareRestoredConsent(args)),
    [taskCall],
  );
  const prepareRestoredTask = useCallback(
    (args: Parameters<EncryptedVaultSession["prepareRestoredTask"]>[0]) =>
      taskCall((instance) => instance.prepareRestoredTask(args)),
    [taskCall],
  );
  const archiveSupersededPersistentPublication = useCallback(
    (args: Parameters<EncryptedVaultSession["archiveSupersededPersistentPublication"]>[0]) =>
      taskCall((instance) => instance.archiveSupersededPersistentPublication(args)),
    [taskCall],
  );
  const archiveExpiredCredentialPending = useCallback(
    (args: Parameters<EncryptedVaultSession["archiveExpiredCredentialPending"]>[0]) =>
      taskCall((instance) => instance.archiveExpiredCredentialPending(args)),
    [taskCall],
  );
  const prepareAgentCredential = useCallback(
    (args: Parameters<EncryptedVaultSession["prepareAgentCredential"]>[0]) =>
      taskCall((instance) => instance.prepareAgentCredential(args)),
    [taskCall],
  );
  const prepareDirectProviderSlot = useCallback(
    (args: Parameters<EncryptedVaultSession["prepareDirectProviderSlot"]>[0]) =>
      taskCall((instance) => instance.prepareDirectProviderSlot(args)),
    [taskCall],
  );
  const prepareMcpV4Authorization = useCallback(
    (args: Parameters<EncryptedVaultSession["prepareMcpV4Authorization"]>[0]) =>
      taskCall((instance) => instance.prepareMcpV4Authorization(args)),
    [taskCall],
  );
  const prepareServerSealedAgentKeys = useCallback(
    (args: Parameters<EncryptedVaultSession["prepareServerSealedAgentKeys"]>[0]) =>
      taskCall((instance) => instance.prepareServerSealedAgentKeys(args)),
    [taskCall],
  );
  const openHoldingsSnapshot = useCallback(
    (
      value: Parameters<EncryptedVaultSession["openSnapshot"]>[0],
      source: Parameters<EncryptedVaultSession["openSnapshot"]>[1],
    ) => taskCall((instance) => instance.openSnapshot(value, source)),
    [taskCall],
  );
  const openDisplayNames = useCallback(
    (refs: Record<string, any>[], items: Record<string, any>[]) =>
      taskCall((i) => i.openDisplayNames(refs, items)),
    [taskCall],
  );
  const openDisplayName = useCallback(
    (ref: Record<string, any>, item: Record<string, any> | null) =>
      taskCall((i) => i.openDisplayName(ref, item)),
    [taskCall],
  );
  const prepareDisplayName = useCallback(
    (args: Record<string, any>) => taskCall((i) => i.prepareDisplayName(args)),
    [taskCall],
  );
  const loadDisplayNamePending = useCallback(
    (ref: Record<string, any>) => taskCall((i) => i.loadDisplayNamePending(ref)),
    [taskCall],
  );
  const discardDisplayNamePending = useCallback(
    (ref: Record<string, any>, operationId: string) =>
      taskCall((i) => i.discardDisplayNamePending(ref, operationId)),
    [taskCall],
  );
  const finishDisplayNamePending = useCallback(
    (ref: Record<string, any>, receipt: Record<string, any>) =>
      taskCall((i) => i.finishDisplayNamePending(ref, receipt)),
    [taskCall],
  );
  const sealSnapshotNote = useCallback(
    (args: {
      ref: Record<string, any>;
      snapshotId: string;
      revision: number;
      sourceEpoch: number;
      note: string;
    }) => taskCall((i) => i.sealSnapshotNote(args)),
    [taskCall],
  );
  const openSnapshotNotes = useCallback(
    (args: { ref: Record<string, any>; items: Record<string, any>[] }) =>
      taskCall((i) => i.openSnapshotNotes(args)),
    [taskCall],
  );
  const verifyTaskCenterState = useCallback(
    (state: Record<string, any>) => taskCall((instance) => instance.verifyTaskCenterState(state)),
    [taskCall],
  );
  const prepareTaskCenterControl = useCallback(
    (args: Record<string, any>) => taskCall((instance) => instance.prepareTaskCenterControl(args)),
    [taskCall],
  );
  const prepareTaskCenterBatchActivation = useCallback(
    (args: Record<string, any>) =>
      taskCall((instance) => instance.prepareTaskCenterBatchActivation(args)),
    [taskCall],
  );
  const loadTaskCenterPending = useCallback(
    (taskId: string) => taskCall((instance) => instance.loadTaskCenterPending(taskId)),
    [taskCall],
  );
  const finishTaskCenterPending = useCallback(
    (taskId: string, receipt: Record<string, any>) =>
      taskCall((instance) => instance.finishTaskCenterPending(taskId, receipt)),
    [taskCall],
  );
  const clearConfirmedPurge = useCallback(
    (taskId: string, operationId: string) =>
      taskCall((instance) => instance.clearConfirmedPurge(taskId, operationId)),
    [taskCall],
  );
  const inspectAgentCredential = useCallback(
    (args: Parameters<EncryptedVaultSession["inspectAgentCredential"]>[0]) =>
      taskCall((instance) => instance.inspectAgentCredential(args)),
    [taskCall],
  );
  const inspectAgentCredentialSetup = useCallback(
    (args: Parameters<EncryptedVaultSession["inspectAgentCredentialSetup"]>[0]) =>
      taskCall((instance) => instance.inspectAgentCredentialSetup(args)),
    [taskCall],
  );
  const verifyHistoricalPolicy = useCallback(
    (args: Parameters<EncryptedVaultSession["verifyHistoricalPolicy"]>[0]) =>
      taskCall((instance) => instance.verifyHistoricalPolicy(args)),
    [taskCall],
  );

  const verifyPersistentIdentity = useCallback(
    (args: Parameters<EncryptedVaultSession["verifyPersistentIdentity"]>[0]) =>
      taskCall((instance) => instance.verifyPersistentIdentity(args)),
    [taskCall],
  );
  const verifyPersistentPolicy = useCallback(
    (args: Parameters<EncryptedVaultSession["verifyPersistentPolicy"]>[0]) =>
      taskCall((instance) => instance.verifyPersistentPolicy(args)),
    [taskCall],
  );
  const preparePersistentConsent = useCallback(
    (args: Parameters<EncryptedVaultSession["preparePersistentConsent"]>[0]) =>
      taskCall((instance) => instance.preparePersistentConsent(args)),
    [taskCall],
  );
  const preparePersistentRevocation = useCallback(
    (args: Parameters<EncryptedVaultSession["preparePersistentRevocation"]>[0]) =>
      taskCall((instance) => instance.preparePersistentRevocation(args)),
    [taskCall],
  );
  const preparePersistentTask = useCallback(
    (args: Parameters<EncryptedVaultSession["preparePersistentTask"]>[0]) =>
      taskCall((instance) => instance.preparePersistentTask(args)),
    [taskCall],
  );
  const preparePersistentResource = useCallback(
    (args: Parameters<EncryptedVaultSession["preparePersistentResource"]>[0]) =>
      taskCall((instance) => instance.preparePersistentResource(args)),
    [taskCall],
  );
  const openPersistentResult = useCallback(
    (args: Parameters<EncryptedVaultSession["openPersistentResult"]>[0]) =>
      taskCall((instance) => instance.openPersistentResult(args)),
    [taskCall],
  );
  const prepareLocalReportImport = useCallback(
    (args: Parameters<EncryptedVaultSession["prepareLocalReportImport"]>[0]) =>
      taskCall((instance) => instance.prepareLocalReportImport(args)),
    [taskCall],
  );
  const openLocalReportImportResult = useCallback(
    (args: Parameters<EncryptedVaultSession["openLocalReportImportResult"]>[0]) =>
      taskCall((instance) => instance.openLocalReportImportResult(args)),
    [taskCall],
  );
  const openByokResult = useCallback(
    (args: Parameters<EncryptedVaultSession["openByokResult"]>[0]) =>
      taskCall((instance) => instance.openByokResult(args)),
    [taskCall],
  );
  const verifyPersistentPlan = useCallback(
    (args: Parameters<EncryptedVaultSession["verifyPersistentPlan"]>[0]) =>
      taskCall((instance) => instance.verifyPersistentPlan(args)),
    [taskCall],
  );
  const signPersistentResultState = useCallback(
    (args: Parameters<EncryptedVaultSession["signPersistentResultState"]>[0]) =>
      taskCall((instance) => instance.signPersistentResultState(args)),
    [taskCall],
  );
  const loadPersistentPending = useCallback(
    (actor: { connectionId: string; clientId: string }) =>
      taskCall((instance) => instance.loadPersistentPending(actor)),
    [taskCall],
  );
  const finishPersistentPending = useCallback(
    (actor: { connectionId: string; clientId: string }, receipt: any) =>
      taskCall((instance) => instance.finishPersistentPending(actor, receipt)),
    [taskCall],
  );
  const hasConfirmedResourcePublication = useCallback(
    (query: Parameters<EncryptedVaultSession["hasConfirmedResourcePublication"]>[0]) =>
      stateRef.current.phase === "unlocked" && session.current?.owner === owner
        ? session.current.instance.hasConfirmedResourcePublication(query)
        : false,
    [owner],
  );
  const openTask = useCallback(
    (task: EncryptedTask) => taskCall((instance) => instance.openTask(task)),
    [taskCall],
  );
  const openOrchestratedTask = useCallback(
    (item: Record<string, any>) => taskCall((instance) => instance.openOrchestratedTask(item)),
    [taskCall],
  );
  const taskAuthority = useCallback(
    (current: EncryptedTask | null) => taskCall((instance) => instance.taskAuthority(current)),
    [taskCall],
  );
  const sealTask = useCallback(
    (args: {
      content: TaskContent;
      resourceBindings: ResourceBindingMetadata[];
      current: EncryptedTask | null;
      taskId?: string;
    }) => taskCall((instance) => instance.sealTask(args)),
    [taskCall],
  );
  const transitionTask = useCallback(
    (args: { current: EncryptedTask; action: "pause" | "resume" | "archive" }) =>
      taskCall((instance) => instance.transitionTask(args)),
    [taskCall],
  );
  const listTaskDrafts = useCallback(
    () => taskCall((instance) => instance.listTaskDrafts()),
    [taskCall],
  );
  const loadTaskDraft = useCallback(
    (slot: string) => taskCall((instance) => instance.loadTaskDraft(slot)),
    [taskCall],
  );
  const saveTaskDraft = useCallback(
    (args: {
      slot: string;
      expectedRevision: number;
      baseVersion: number;
      taskId: string;
      draft: TaskDraft;
    }) => taskCall((instance) => instance.saveTaskDraft(args)),
    [taskCall],
  );
  const clearTaskDraft = useCallback(
    (slot: string, expectedRevision: number) =>
      taskCall((instance) => instance.clearTaskDraft(slot, expectedRevision)),
    [taskCall],
  );
  const listTaskOutbox = useCallback(
    () => taskCall((instance) => instance.listTaskOutbox()),
    [taskCall],
  );
  const loadTaskOutbox = useCallback(
    (taskId: string) => taskCall((instance) => instance.loadTaskOutbox(taskId)),
    [taskCall],
  );
  const validateTaskPending = useCallback(
    (packet: PendingTask) => taskCall((instance) => instance.validateTaskPending(packet)),
    [taskCall],
  );
  const clearTaskOutbox = useCallback(
    (taskId: string, operationId: string) =>
      taskCall((instance) => instance.clearTaskOutbox(taskId, operationId)),
    [taskCall],
  );

  const listAgentOutbox = useCallback(
    () => taskCall((instance) => instance.listAgentOutbox()),
    [taskCall],
  );
  const publicAgentAnchor = useCallback(
    (args: { connectionId: string; agentPrincipalId: string; taskId: string }) =>
      taskCall((instance) => instance.publicAgentAnchor(args)),
    [taskCall],
  );
  const inspectAgentOffer = useCallback(
    (args: { offer: HelperPublicOffer }) =>
      taskCall((instance) => instance.inspectAgentOffer(args)),
    [taskCall],
  );
  const prepareAgentRegistration = useCallback(
    (args: { offer: HelperPublicOffer; ttlSeconds: number; replaceKeyIds?: string[] }) =>
      taskCall((instance) => instance.prepareAgentRegistration(args)),
    [taskCall],
  );
  const loadAgentRegistration = useCallback(
    (connectionId: string, taskId: string) =>
      taskCall((instance) => instance.loadAgentRegistration(connectionId, taskId)),
    [taskCall],
  );
  const clearAgentRegistration = useCallback(
    (connectionId: string, taskId: string, operationId: string) =>
      taskCall((instance) => instance.clearAgentRegistration(connectionId, taskId, operationId)),
    [taskCall],
  );
  const loadAgentApproval = useCallback(
    (connectionId: string, taskId: string) =>
      taskCall((instance) => instance.loadAgentApproval(connectionId, taskId)),
    [taskCall],
  );
  const clearAgentApproval = useCallback(
    (connectionId: string, taskId: string, operationId: string) =>
      taskCall((instance) => instance.clearAgentApproval(connectionId, taskId, operationId)),
    [taskCall],
  );
  const signAgentGrants = useCallback(
    (args: AgentGrantArgs) => taskCall((instance) => instance.signAgentGrants(args)),
    [taskCall],
  );
  const sealAgentPreparation = useCallback(
    (args: AgentPreparationArgs) => taskCall((instance) => instance.sealAgentPreparation(args)),
    [taskCall],
  );
  const loadAgentPreparation = useCallback(
    (connectionId: string, taskId: string) =>
      taskCall((instance) => instance.loadAgentPreparation(connectionId, taskId)),
    [taskCall],
  );
  const clearAgentPreparation = useCallback(
    (connectionId: string, taskId: string, operationId: string) =>
      taskCall((instance) => instance.clearAgentPreparation(connectionId, taskId, operationId)),
    [taskCall],
  );
  const managementGeneration = vaultGeneration.current;
  const assertKeySession = useCallback(
    (instance: EncryptedVaultSession, generation: number) => {
      if (
        !owner ||
        ownerRef.current !== owner ||
        !capabilitiesRef.current.hub ||
        session.current?.instance !== instance ||
        vaultGeneration.current !== generation ||
        stateRef.current.owner !== owner ||
        !["unlocked", "needs-device"].includes(stateRef.current.phase)
      )
        throw new WorkspaceError("unlock_required");
    },
    [owner],
  );
  const keySnapshot = useCallback(async (instance: EncryptedVaultSession, vault: Vault) => {
    const deviceChange = await instance.loadDeviceChange(vault);
    const keyManagement = await instance.deviceManagement(vault);
    return { keyManagement, deviceChange };
  }, []);
  const refreshKeyManagement = useCallback(
    () =>
      perform("managing", async ({ assertActive, signal }) => {
        const instance = liveSession();
        assertKeySession(instance, managementGeneration);
        const fresh = await readCurrent(signal);
        assertActive();
        assertKeySession(instance, managementGeneration);
        if (!fresh.vault) throw new WorkspaceError("invalid_response");
        const next = await keySnapshot(instance, fresh.vault);
        assertActive();
        assertKeySession(instance, managementGeneration);
        setState((previous) => ({
          ...previous,
          ...next,
          vault: fresh.vault,
          sources: fresh.sources,
          deviceReview: null,
          recoveryCheck: null,
        }));
      }),
    [assertKeySession, keySnapshot, liveSession, managementGeneration, perform, readCurrent],
  );
  const reviewDeviceChange = useCallback(
    async (action: "revoke" | "rotate", deviceId: string) => {
      try {
        const instance = liveSession();
        assertKeySession(instance, managementGeneration);
        if (current.current) return;
        const summary = stateRef.current.keyManagement;
        if (!summary?.canManage || stateRef.current.deviceChange)
          throw new WorkspaceError("device_change_pending");
        const target = summary.devices.find((device) => device.deviceId === deviceId);
        if (
          !target?.active ||
          (action === "rotate" ? !target.current : action !== "revoke" || target.current)
        )
          throw new WorkspaceError("invalid_operation");
        // This is only a public review. Generate and seal candidate keys after the
        // final confirmation, so cancelling a review has no pending network effect.
        setState((previous) => ({
          ...previous,
          deviceReview: {
            action,
            deviceId,
            registrySequence: summary.registrySequence,
            checkpointDigest: summary.checkpointDigest,
          },
          error: "",
          keyNotice: "",
        }));
      } catch (error) {
        if (ownerRef.current === owner && managementGeneration === vaultGeneration.current)
          setState((previous) => ({ ...previous, error: errorCode(error) }));
      }
    },
    [assertKeySession, liveSession, managementGeneration, owner],
  );
  const reviewedDeviceChange = state.deviceReview;
  const reviewedOperationId = state.deviceChange?.operationId ?? null;
  const enrollmentCheckpoint = state.keyManagement?.checkpointDigest ?? null;
  const confirmDeviceChange = useCallback(
    () =>
      perform("managing", async ({ assertActive, signal }) => {
        const instance = liveSession();
        assertKeySession(instance, managementGeneration);
        if (
          stateRef.current.deviceReview !== reviewedDeviceChange ||
          (stateRef.current.deviceChange?.operationId ?? null) !== reviewedOperationId
        )
          throw new WorkspaceError("version_conflict");
        const review = reviewedDeviceChange;
        const fresh = await readCurrent(signal);
        assertActive();
        assertKeySession(instance, managementGeneration);
        if (!fresh.vault) throw new WorkspaceError("invalid_response");
        let next = await keySnapshot(instance, fresh.vault);
        assertActive();
        assertKeySession(instance, managementGeneration);
        let packet = next.deviceChange;
        if (packet && next.keyManagement.pendingChange?.state === "conflict") {
          setState((previous) => ({
            ...previous,
            ...next,
            vault: fresh.vault,
            deviceReview: null,
          }));
          throw new WorkspaceError("version_conflict");
        }
        if (!packet) {
          if (!review || !next.keyManagement.canManage)
            throw new WorkspaceError("invalid_operation");
          if (
            review.registrySequence !== next.keyManagement.registrySequence ||
            review.checkpointDigest !== next.keyManagement.checkpointDigest
          ) {
            setState((previous) => ({
              ...previous,
              ...next,
              vault: fresh.vault,
              deviceReview: null,
            }));
            throw new WorkspaceError("version_conflict");
          }
          packet = await instance.prepareDeviceChange({
            vault: fresh.vault,
            action: review.action,
            deviceId: review.deviceId,
          });
          assertActive();
          assertKeySession(instance, managementGeneration);
          next = await keySnapshot(instance, fresh.vault);
          assertActive();
          assertKeySession(instance, managementGeneration);
          setState((previous) => ({
            ...previous,
            ...next,
            deviceChange: packet,
            deviceReview: null,
          }));
        }
        if (next.keyManagement.pendingChange?.state !== "applied") {
          await advanceRegistry(fresh.vault, packet, signal);
        }
        assertActive();
        assertKeySession(instance, managementGeneration);
        const saved = await readCurrent(signal);
        assertActive();
        assertKeySession(instance, managementGeneration);
        if (!saved.vault) throw new WorkspaceError("invalid_response");
        const keyManagement = await instance.acceptDeviceChange(saved.vault);
        assertActive();
        assertKeySession(instance, managementGeneration);
        // Every private consumer must recheck its generation after changing the
        // current device. Old agent grants retain their original recipients.
        ++vaultGeneration.current;
        setState((previous) => ({
          ...previous,
          vault: saved.vault,
          sources: saved.sources,
          keyManagement,
          deviceChange: null,
          deviceReview: null,
          recoveryCheck: null,
          preview: null,
          importPreview: null,
          content: null,
          canWriteState: keyManagement.canManage,
          keyNotice: "device_change_saved",
          notice: "",
          error: "",
        }));
      }),
    [
      advanceRegistry,
      assertKeySession,
      keySnapshot,
      liveSession,
      managementGeneration,
      perform,
      readCurrent,
      reviewedDeviceChange,
      reviewedOperationId,
    ],
  );
  const discardDeviceChange = useCallback(
    () =>
      perform("managing", async ({ assertActive, signal }) => {
        const instance = liveSession();
        assertKeySession(instance, managementGeneration);
        if (
          stateRef.current.deviceReview !== reviewedDeviceChange ||
          (stateRef.current.deviceChange?.operationId ?? null) !== reviewedOperationId
        )
          throw new WorkspaceError("version_conflict");
        if (!stateRef.current.deviceChange) {
          setState((previous) => ({ ...previous, deviceReview: null, error: "" }));
          return;
        }
        const fresh = await readCurrent(signal);
        assertActive();
        assertKeySession(instance, managementGeneration);
        if (!fresh.vault) throw new WorkspaceError("invalid_response");
        const before = await keySnapshot(instance, fresh.vault);
        assertActive();
        assertKeySession(instance, managementGeneration);
        if (!before.deviceChange || before.keyManagement.pendingChange?.state !== "conflict")
          throw new WorkspaceError("device_change_pending");
        await instance.discardDeviceChange(fresh.vault, before.deviceChange.operationId);
        assertActive();
        assertKeySession(instance, managementGeneration);
        const next = await keySnapshot(instance, fresh.vault);
        assertActive();
        assertKeySession(instance, managementGeneration);
        setState((previous) => ({
          ...previous,
          ...next,
          vault: fresh.vault,
          deviceReview: null,
          keyNotice: "device_change_discarded",
          notice: "",
        }));
      }),
    [
      assertKeySession,
      keySnapshot,
      liveSession,
      managementGeneration,
      perform,
      readCurrent,
      reviewedDeviceChange,
      reviewedOperationId,
    ],
  );
  const confirmDeviceRegistration = useCallback(
    () =>
      perform("enrolling", async ({ assertActive, signal }) => {
        const instance = liveSession();
        assertKeySession(instance, managementGeneration);
        const before = stateRef.current;
        if (!before.needsDeviceApproval || before.phase !== "needs-device" || !before.keyManagement)
          throw new WorkspaceError("invalid_operation");
        if (before.keyManagement.checkpointDigest !== enrollmentCheckpoint)
          throw new WorkspaceError("version_conflict");
        const fresh = await readCurrent(signal);
        assertActive();
        assertKeySession(instance, managementGeneration);
        if (!fresh.vault) throw new WorkspaceError("invalid_response");
        const keyManagement = await instance.deviceManagement(fresh.vault);
        assertActive();
        assertKeySession(instance, managementGeneration);
        let saved = fresh;
        // A previously confirmed registration can commit even if its reply or
        // following GET was lost. A verified eligible local pair is its own
        // recovery fact; do not mint another pair or append duplicate certificates.
        if (!keyManagement.canManage) {
          if (
            keyManagement.registrySequence !== before.keyManagement.registrySequence ||
            keyManagement.checkpointDigest !== before.keyManagement.checkpointDigest
          ) {
            setState((previous) => ({ ...previous, vault: fresh.vault, keyManagement }));
            throw new WorkspaceError("version_conflict");
          }
          const update = await instance.prepareDeviceRegistration(fresh.vault, {
            replaceInactive: true,
          });
          assertActive();
          assertKeySession(instance, managementGeneration);
          await advanceRegistry(fresh.vault, update, signal);
          saved = await readCurrent(signal);
        }
        assertActive();
        assertKeySession(instance, managementGeneration);
        if (!saved.vault) throw new WorkspaceError("invalid_response");
        const privateDisplayVault = resourceDisplaySnapshot(saved.vault);
        const displayVault = privateDisplayVault?.vault ?? saved.vault;
        await instance.acceptVault(displayVault);
        const next = await keySnapshot(instance, displayVault);
        assertActive();
        assertKeySession(instance, managementGeneration);
        ++vaultGeneration.current;
        const verifiedDisplay = privateDisplayVault
          ? await proveResourceDisplay(privateDisplayVault, saved.sources, instance, assertActive)
          : null;
        setState((previous) => ({
          ...previous,
          ...next,
          phase: "unlocked",
          vault: displayVault,
          verifiedDisplay,
          sources: saved.sources,
          needsDeviceApproval: false,
          canWriteState: next.keyManagement.canManage,
          recoveryCheck: null,
          keyNotice: "device_registered",
          notice: "",
          error: "",
        }));
        if (
          !before.registrationForResults &&
          capabilitiesRef.current.portfolio &&
          selectedSource(saved.sources, stateRef.current.selectedSourceId)
        )
          await readSaved(
            selectedSource(saved.sources, stateRef.current.selectedSourceId)!,
            signal,
            assertActive,
          );
      }),
    [
      advanceRegistry,
      assertKeySession,
      keySnapshot,
      liveSession,
      managementGeneration,
      perform,
      readCurrent,
      readSaved,
      enrollmentCheckpoint,
      proveResourceDisplay,
    ],
  );
  const verifyRecovery = useCallback(
    (method: PasskeyMethod = "local") =>
      perform("verifying", async ({ assertActive, signal }) => {
        const instance = liveSession();
        assertKeySession(instance, managementGeneration);
        const fresh = await readCurrent(signal);
        assertActive();
        assertKeySession(instance, managementGeneration);
        if (!fresh.vault || !uid) throw new WorkspaceError("invalid_response");
        const material = await unlockVaultPasskey(requireArchive(fresh.vault.archive), {
          method,
          signal,
        });
        let probe: EncryptedVaultSession | null = null;
        try {
          assertActive();
          assertKeySession(instance, managementGeneration);
          probe = new EncryptedVaultSession(uid);
          recoverySession.current = probe;
          await probe.unlockForResults(fresh.vault, material);
          await probe.verifyLifecycle(fresh.vault, await readLifecycle(fresh.vault, signal));
          assertActive();
          assertKeySession(instance, managementGeneration);
          const proof = await probe.verifyRecovery(fresh.vault);
          assertActive();
          assertKeySession(instance, managementGeneration);
          const snapshot = await keySnapshot(instance, fresh.vault);
          assertActive();
          assertKeySession(instance, managementGeneration);
          if (
            proof.vaultId !== fresh.vault.vaultId ||
            proof.rootKeyId !== snapshot.keyManagement.rootKeyId ||
            proof.registrySequence !== snapshot.keyManagement.registrySequence ||
            proof.checkpointDigest !== snapshot.keyManagement.checkpointDigest
          )
            throw new WorkspaceError("binding_mismatch");
          setState((previous) => ({
            ...previous,
            ...snapshot,
            vault: fresh.vault,
            sources: fresh.sources,
            canWriteState: previous.canWriteState && snapshot.keyManagement.canManage,
            recoveryCheck: {
              rootKeyId: proof.rootKeyId,
              registrySequence: proof.registrySequence,
              checkedAt: new Date().toISOString(),
            },
            keyNotice: "recovery_verified",
            notice: "",
            error: "",
          }));
        } finally {
          if (material.secret.byteLength) new Uint8Array(material.secret).fill(0);
          probe?.lock();
          if (recoverySession.current === probe) recoverySession.current = null;
        }
      }),
    [
      assertKeySession,
      keySnapshot,
      liveSession,
      managementGeneration,
      perform,
      readCurrent,
      readLifecycle,
      uid,
    ],
  );

  const clearRecoveryExport = useCallback(() => {
    if (ownerRef.current === owner) setState((previous) => ({ ...previous, recoveryExport: null }));
  }, [owner]);

  const exportRecoveryKit = useCallback(
    () =>
      perform("exporting-recovery", async ({ assertActive, signal }) => {
        const instance = liveSession();
        assertKeySession(instance, managementGeneration);
        const fresh = await readCurrent(signal);
        assertActive();
        if (!fresh.vault) throw new WorkspaceError("invalid_response");
        const lifecycle = await readLifecycle(fresh.vault, signal);
        const kit = await instance.createRecoveryKit(fresh.vault, lifecycle);
        assertActive();
        assertKeySession(instance, managementGeneration);
        setState((previous) => ({
          ...previous,
          recoveryExport: {
            ...kit,
            createdAt: new Date(kit.createdAt * 1000).toISOString(),
            vaultId: fresh.vault!.vaultId,
            rootKeyId: fresh.vault!.rootKeyId,
          },
        }));
      }),
    [assertKeySession, liveSession, managementGeneration, perform, readCurrent, readLifecycle],
  );

  // A receipt can recover the identity of an accepted request, but only verified
  // current history may promote the retained candidate into the local key store.
  const completeArchiveChange = useCallback(
    async (
      instance: EncryptedVaultSession,
      vault: Vault,
      packet: ArchiveChangePacket,
      state: "ready" | "applied" | "conflict",
      signal: AbortSignal,
      assertActive: () => void,
    ) => {
      if (state === "conflict") throw new WorkspaceError("version_conflict");
      if (state !== "applied") {
        if (packet.authorization) {
          await writeArchiveLifecycle(
            vault,
            `/api/v2/vaults/${vault.vaultId}/recovery-authorizations`,
            packet.authorization.operationId,
            packet.authorization.command,
            null,
            signal,
          );
          assertActive();
        }
        await writeArchiveLifecycle(
          vault,
          `/api/v2/vaults/${vault.vaultId}/archive`,
          packet.operationId,
          packet.command,
          packet.archive,
          signal,
        );
        assertActive();
      }
      await readArchiveReceipt(vault, packet.operationId, signal);
      assertActive();
      const saved = await readCurrent(signal);
      assertActive();
      if (!saved.vault) throw new WorkspaceError("invalid_response");
      const lifecycle = await readLifecycle(saved.vault, signal);
      assertActive();
      await instance.finishArchiveChange(saved.vault, lifecycle, packet.operationId);
      assertActive();
      terminate();
      setState((previous) => ({
        ...empty,
        owner,
        busy: previous.busy,
        vault: saved.vault,
        sources: saved.sources,
        phase: "locked",
        keyNotice: "archive_change_saved",
      }));
    },
    [owner, readArchiveReceipt, readCurrent, readLifecycle, terminate, writeArchiveLifecycle],
  );

  const reviewArchiveDeletion = useCallback(
    () =>
      perform("reviewing-archive-deletion", async ({ assertActive, signal }) => {
        const instance = liveSession();
        assertKeySession(instance, managementGeneration);
        const fresh = await readCurrent(signal);
        if (!fresh.vault?.archive) throw new WorkspaceError("archive_deleted");
        const lifecycle = await readLifecycle(fresh.vault, signal);
        await instance.verifyLifecycle(fresh.vault, lifecycle);
        assertActive();
        assertKeySession(instance, managementGeneration);
        if (lifecycle.lifecycleVersion >= 30 || lifecycle.pendingAuthorization)
          throw new WorkspaceError("archive_deletion_unavailable");
        const {
          vaultId,
          rootKeyId,
          vaultVersion,
          lifecycleVersion,
          archiveRevision,
          archiveDigest,
          registrySequence,
          checkpointDigest,
          keyEpoch,
        } = lifecycle;
        setState((previous) => ({
          ...previous,
          archiveDeletionReview: {
            vaultId,
            rootKeyId,
            vaultVersion,
            lifecycleVersion,
            archiveRevision,
            archiveDigest,
            registrySequence,
            checkpointDigest,
            keyEpoch,
          },
        }));
      }),
    [perform, liveSession, assertKeySession, managementGeneration, readCurrent, readLifecycle],
  );

  const confirmArchiveDeletion = useCallback(
    (backupConfirmed: boolean) =>
      perform("deleting-archive", async ({ assertActive, signal }) => {
        if (backupConfirmed !== true) throw new WorkspaceError("archive_deletion_backup_required");
        const review = stateRef.current.archiveDeletionReview;
        if (!review) throw new WorkspaceError("archive_deletion_review_required");
        const instance = liveSession();
        assertKeySession(instance, managementGeneration);
        const fresh = await readCurrent(signal);
        if (!fresh.vault?.archive) throw new WorkspaceError("archive_deleted");
        const lifecycle = await readLifecycle(fresh.vault, signal);
        await instance.verifyLifecycle(fresh.vault, lifecycle);
        assertActive();
        assertKeySession(instance, managementGeneration);
        if (
          Object.entries(review).some(
            ([key, value]) => lifecycle[key as keyof VaultLifecycleState] !== value,
          )
        )
          throw new WorkspaceError("archive_deletion_review_stale");
        const packet = await instance.prepareArchiveDeletion(fresh.vault, lifecycle);
        assertActive();
        ++vaultGeneration.current;
        setState((previous) => ({
          ...empty,
          owner,
          busy: previous.busy,
          vault: fresh.vault,
          sources: fresh.sources,
          phase: "archive-pending",
          archiveDeletion: {
            operationId: packet.operationId,
            outcome: "unresolved",
            canWithdraw: true,
            withdrawalPending: false,
          },
        }));
        let failure: unknown;
        try {
          await archiveRemovalRequest(fresh.vault, "delete", packet, signal);
        } catch (error) {
          failure = error;
        }
        assertActive();
        const outcome = await reconcileArchiveDeletion(
          await readCurrent(signal),
          signal,
          assertActive,
          instance,
        );
        assertActive();
        if (outcome === "unresolved")
          throw failure ?? new WorkspaceError("archive_deletion_unknown");
      }),
    [
      perform,
      owner,
      liveSession,
      assertKeySession,
      managementGeneration,
      readCurrent,
      readLifecycle,
      archiveRemovalRequest,
      reconcileArchiveDeletion,
    ],
  );

  const refreshArchiveDeletion = useCallback(
    () =>
      perform("checking-archive-deletion", async ({ assertActive, signal }) => {
        const fresh = await readCurrent(signal);
        assertActive();
        terminate();
        if (!(await reconcileArchiveDeletion(fresh, signal, assertActive))) {
          assertActive();
          setState((previous) => ({
            ...empty,
            owner,
            busy: previous.busy,
            vault: fresh.vault,
            sources: fresh.sources,
            phase: fresh.vault ? "locked" : "needs-vault",
          }));
        }
      }),
    [perform, readCurrent, terminate, reconcileArchiveDeletion, owner],
  );

  const resumeArchiveDeletion = useCallback(
    () =>
      perform("deleting-archive", async ({ assertActive, signal }) => {
        if (!uid || !owner) throw new WorkspaceError("unlock_required");
        terminate();
        const instance = new EncryptedVaultSession(uid);
        session.current = { owner, instance };
        const fresh = await readCurrent(signal);
        if (!fresh.vault) throw new WorkspaceError("invalid_response");
        const lifecycle = await readLifecycle(fresh.vault, signal);
        const found = await instance.inspectArchiveDeletion(fresh.vault, lifecycle);
        assertActive();
        if (!found) throw new WorkspaceError("archive_deletion_missing");
        let failure: unknown;
        if (found.outcome === "unresolved") {
          const packet = found.withdrawal ?? found.packet;
          try {
            await archiveRemovalRequest(
              fresh.vault,
              found.withdrawal ? "withdraw" : "delete",
              packet,
              signal,
            );
          } catch (error) {
            failure = error;
          }
        }
        assertActive();
        const outcome = await reconcileArchiveDeletion(
          await readCurrent(signal),
          signal,
          assertActive,
          instance,
        );
        assertActive();
        if (outcome === "unresolved")
          throw failure ?? new WorkspaceError("archive_deletion_unknown");
      }),
    [
      perform,
      uid,
      owner,
      terminate,
      readCurrent,
      readLifecycle,
      archiveRemovalRequest,
      reconcileArchiveDeletion,
    ],
  );

  const withdrawArchiveDeletion = useCallback(
    (method: PasskeyMethod = "local") =>
      perform("withdrawing-archive-deletion", async ({ assertActive, signal }) => {
        if (!uid || !owner || !stateRef.current.archiveDeletion)
          throw new WorkspaceError("archive_deletion_missing");
        terminate();
        const instance = new EncryptedVaultSession(uid);
        session.current = { owner, instance };
        const fresh = await readCurrent(signal);
        if (!fresh.vault) throw new WorkspaceError("invalid_response");
        const lifecycle = await readLifecycle(fresh.vault, signal);
        const found = await instance.inspectArchiveDeletion(fresh.vault, lifecycle);
        assertActive();
        if (!found) throw new WorkspaceError("archive_deletion_missing");
        if (found.outcome !== "unresolved") {
          await reconcileArchiveDeletion(fresh, signal, assertActive, instance);
          return;
        }
        if (!fresh.vault.archive) throw new WorkspaceError("archive_deleted");
        const material = await unlockVaultPasskey(requireArchive(fresh.vault.archive), {
          method,
          signal,
        });
        try {
          await instance.unlockForArchiveDeletion(fresh.vault, material);
          assertActive();
          const latest = await readCurrent(signal);
          if (!latest.vault) throw new WorkspaceError("invalid_response");
          const state = await readLifecycle(latest.vault, signal);
          const currentDeletion = await instance.inspectArchiveDeletion(latest.vault, state);
          assertActive();
          if (currentDeletion?.outcome !== "unresolved") {
            await reconcileArchiveDeletion(latest, signal, assertActive, instance);
            return;
          }
          const packet = await instance.prepareArchiveWithdrawal(latest.vault, state);
          assertActive();
          let failure: unknown;
          try {
            await archiveRemovalRequest(latest.vault, "withdraw", packet, signal);
          } catch (error) {
            failure = error;
          }
          assertActive();
          const outcome = await reconcileArchiveDeletion(
            await readCurrent(signal),
            signal,
            assertActive,
            instance,
          );
          assertActive();
          if (outcome === "unresolved")
            throw failure ?? new WorkspaceError("archive_deletion_unknown");
        } finally {
          if (material.secret.byteLength) new Uint8Array(material.secret).fill(0);
        }
      }),
    [
      perform,
      uid,
      owner,
      terminate,
      readCurrent,
      readLifecycle,
      archiveRemovalRequest,
      reconcileArchiveDeletion,
    ],
  );

  const changePasskey = useCallback(
    (method: PasskeyMethod = "local") =>
      perform("changing-passkey", async ({ assertActive, signal }) => {
        if (!uid) throw new WorkspaceError("unlock_required");
        const instance = liveSession();
        assertKeySession(instance, managementGeneration);
        const fresh = await readCurrent(signal);
        assertActive();
        if (!fresh.vault) throw new WorkspaceError("invalid_response");
        const lifecycle = await readLifecycle(fresh.vault, signal);
        await instance.verifyLifecycle(fresh.vault, lifecycle);
        assertActive();
        if (lifecycle.lifecycleVersion >= 31) throw new WorkspaceError("archive_cancel_limit");
        if (lifecycle.pendingAuthorization)
          throw new WorkspaceError("recovery_authorization_pending");
        const material = await replaceVaultPasskey(uid, fresh.vault.archive, { method, signal });
        try {
          assertActive();
          assertKeySession(instance, managementGeneration);
          const packet = await instance.prepareArchiveChange(
            fresh.vault,
            lifecycle,
            material,
            "passkey_change",
          );
          assertActive();
          ++vaultGeneration.current;
          setState((previous) => ({
            ...previous,
            preview: null,
            importPreview: null,
            content: null,
            recoveryExport: null,
            phase: "locked",
            canWriteState: false,
            archiveChange: { operationId: packet.operationId, mode: packet.mode, state: "ready" },
          }));
          await completeArchiveChange(instance, fresh.vault, packet, "ready", signal, assertActive);
        } finally {
          if (material.secret.byteLength) new Uint8Array(material.secret).fill(0);
        }
      }),
    [
      assertKeySession,
      completeArchiveChange,
      liveSession,
      managementGeneration,
      perform,
      readCurrent,
      readLifecycle,
      uid,
    ],
  );

  const recoverWithKit = useCallback(
    (file: string, code: string, method: PasskeyMethod = "local") =>
      perform("restoring-recovery", async ({ assertActive, signal }) => {
        if (
          !uid ||
          !owner ||
          !["locked", "needs-device", "archive-deleted"].includes(stateRef.current.phase)
        )
          throw new WorkspaceError("invalid_operation");
        if (file.length > 131_072 || code.length > 128) throw new WorkspaceError("invalid_data");
        terminate();
        const instance = ownerSession(uid, false);
        recoverySession.current = instance;
        try {
          const fresh = await readCurrent(signal);
          assertActive();
          if (!fresh.vault) throw new WorkspaceError("invalid_response");
          const lifecycle = await readLifecycle(fresh.vault, signal);
          await instance.importRecoveryKit(fresh.vault, lifecycle, file, code);
          if (
            fresh.vault.archive === null &&
            (await instance.inspectArchiveChange(fresh.vault, lifecycle))
          )
            throw new WorkspaceError("archive_change_pending");
          file = "";
          code = "";
          assertActive();
          if (lifecycle.lifecycleVersion >= 31) throw new WorkspaceError("archive_cancel_limit");
          if (lifecycle.pendingAuthorization && lifecycle.pendingAuthorization.status !== "expired")
            throw new WorkspaceError("recovery_authorization_pending");
          const material = await replaceVaultPasskey(uid, fresh.vault.archive, { method, signal });
          try {
            assertActive();
            const packet = await instance.prepareArchiveChange(
              fresh.vault,
              lifecycle,
              material,
              "recovery",
            );
            assertActive();
            // Retain this Worker for exact-request recovery if the network outcome
            // is unknown. It never exposes a normal decrypted workspace here.
            recoverySession.current = null;
            session.current = { owner, instance };
            ++vaultGeneration.current;
            setState((previous) => ({
              ...previous,
              recoveryExport: null,
              preview: null,
              importPreview: null,
              content: null,
              phase: "locked",
              canWriteState: false,
              archiveChange: { operationId: packet.operationId, mode: packet.mode, state: "ready" },
            }));
            await completeArchiveChange(
              instance,
              fresh.vault,
              packet,
              "ready",
              signal,
              assertActive,
            );
          } finally {
            if (material.secret.byteLength) new Uint8Array(material.secret).fill(0);
          }
        } finally {
          file = "";
          code = "";
          if (recoverySession.current === instance) {
            instance.lock();
            recoverySession.current = null;
          }
        }
      }),
    [
      completeArchiveChange,
      owner,
      ownerSession,
      perform,
      readCurrent,
      readLifecycle,
      terminate,
      uid,
    ],
  );

  const inspectArchiveChange = useCallback(
    (submit: boolean) =>
      perform("recovering", async ({ assertActive, signal }) => {
        const instance = liveSession();
        const fresh = await readCurrent(signal);
        assertActive();
        if (!fresh.vault) throw new WorkspaceError("invalid_response");
        const lifecycle = await readLifecycle(fresh.vault, signal);
        const pending = await instance.getArchiveChange(fresh.vault, lifecycle);
        assertActive();
        if (!pending) throw new WorkspaceError("invalid_operation");
        await readArchiveReceipt(fresh.vault, pending.packet.operationId, signal, true);
        assertActive();
        setState((previous) => ({
          ...previous,
          archiveChange: {
            operationId: pending.packet.operationId,
            mode: pending.packet.mode,
            state: pending.state,
          },
        }));
        if (submit || pending.state === "applied")
          await completeArchiveChange(
            instance,
            fresh.vault,
            pending.packet,
            pending.state,
            signal,
            assertActive,
          );
      }),
    [completeArchiveChange, liveSession, perform, readArchiveReceipt, readCurrent, readLifecycle],
  );

  const resumeArchiveWithNewPasskey = useCallback(
    (method: PasskeyMethod = "local") =>
      perform("unlocking", async ({ assertActive, signal }) => {
        if (!uid || !owner || !["locked", "archive-deleted"].includes(stateRef.current.phase))
          throw new WorkspaceError("invalid_operation");
        terminate();
        const instance = new EncryptedVaultSession(uid);
        session.current = { owner, instance };
        const fresh = await readCurrent(signal);
        assertActive();
        if (!fresh.vault) throw new WorkspaceError("invalid_response");
        const lifecycle = await readLifecycle(fresh.vault, signal);
        const offer = await instance.inspectArchiveChange(fresh.vault, lifecycle);
        assertActive();
        if (!offer) throw new WorkspaceError("archive_change_missing");
        const material = await unlockVaultPasskey(offer.archive, { method, signal });
        try {
          assertActive();
          const pending = await instance.getArchiveChange(fresh.vault, lifecycle, material);
          assertActive();
          if (!pending || pending.packet.operationId !== offer.operationId)
            throw new WorkspaceError("operation_conflict");
          setState((previous) => ({
            ...previous,
            phase: "locked",
            archiveDeletionReview: null,
            archiveChange: {
              operationId: pending.packet.operationId,
              mode: pending.packet.mode,
              state: pending.state,
            },
          }));
          await completeArchiveChange(
            instance,
            fresh.vault,
            pending.packet,
            pending.state,
            signal,
            assertActive,
          );
        } finally {
          if (material.secret.byteLength) new Uint8Array(material.secret).fill(0);
        }
      }),
    [completeArchiveChange, owner, perform, readCurrent, readLifecycle, terminate, uid],
  );

  const cancelArchiveChange = useCallback(
    () =>
      perform("recovering", async ({ assertActive, signal }) => {
        const instance = liveSession();
        const fresh = await readCurrent(signal);
        assertActive();
        if (!fresh.vault) throw new WorkspaceError("invalid_response");
        const lifecycle = await readLifecycle(fresh.vault, signal);
        const pending = await instance.getArchiveChange(fresh.vault, lifecycle);
        assertActive();
        if (!pending) throw new WorkspaceError("archive_change_missing");
        if (pending.state === "applied") {
          await completeArchiveChange(
            instance,
            fresh.vault,
            pending.packet,
            pending.state,
            signal,
            assertActive,
          );
          return;
        }
        const cancellation = await instance.prepareArchiveCancellation(fresh.vault, lifecycle);
        assertActive();
        for (const command of cancellation.commands) {
          const path =
            command.action === "recovery_authorize"
              ? `/api/v2/vaults/${fresh.vault.vaultId}/recovery-authorizations`
              : `/api/v2/vaults/${fresh.vault.vaultId}/recovery-authorizations/${command.authorizationId}/revoke`;
          await writeArchiveLifecycle(
            fresh.vault,
            path,
            command.operationId,
            command.command,
            null,
            signal,
          );
          assertActive();
        }
        const saved = await readCurrent(signal);
        assertActive();
        if (!saved.vault) throw new WorkspaceError("invalid_response");
        const state = await readLifecycle(saved.vault, signal);
        await instance.discardArchiveChange(saved.vault, state, pending.packet.operationId);
        assertActive();
        terminate();
        setState((previous) => ({
          ...empty,
          owner,
          busy: previous.busy,
          vault: saved.vault,
          sources: saved.sources,
          phase: saved.vault!.archive === null ? "archive-deleted" : "locked",
          keyNotice: "archive_change_cancelled",
        }));
      }),
    [
      completeArchiveChange,
      liveSession,
      owner,
      perform,
      readCurrent,
      readLifecycle,
      terminate,
      writeArchiveLifecycle,
    ],
  );

  const readRenewalContext = useCallback(
    async (signal: AbortSignal, assertActive: () => void) => {
      const fresh = await readCurrent(signal);
      assertActive();
      if (!fresh.vault) throw new WorkspaceError("invalid_response");
      const lifecycle = await readLifecycle(fresh.vault, signal);
      assertActive();
      return { ...fresh, vault: fresh.vault, lifecycle };
    },
    [readCurrent, readLifecycle],
  );

  const reviewKeyRenewal = useCallback(
    (method: PasskeyMethod = "local") =>
      perform("reviewing-renewal", async ({ assertActive, signal }) => {
        if (!uid || !owner) throw new WorkspaceError("unlock_required");
        terminate();
        setState({ ...empty, owner, phase: "locked", busy: "reviewing-renewal" });
        const fresh = await readRenewalContext(signal, assertActive);
        const instance = new EncryptedVaultSession(uid);
        session.current = { owner, instance };
        setState((previous) => ({
          ...previous,
          vault: fresh.vault,
          sources: fresh.sources,
          phase: "renewal-only",
        }));
        const material = await unlockVaultPasskey(requireArchive(fresh.vault.archive), {
          method,
          signal,
        });
        try {
          assertActive();
          await instance.unlockForKeyRenewal(fresh.vault, material);
          assertActive();
          const summary = await instance.inspectKeyRenewal(fresh.vault, fresh.lifecycle);
          assertActive();
          const candidate = await instance.getKeyRenewal(fresh.vault, fresh.lifecycle);
          assertActive();
          setState((previous) => ({
            ...previous,
            keyRenewal: summary,
            keyRenewalCancellation: Boolean(candidate?.cancellation),
          }));
        } finally {
          if (material.secret.byteLength) new Uint8Array(material.secret).fill(0);
        }
      }),
    [owner, perform, readRenewalContext, terminate, uid],
  );

  const lockRenewalView = useCallback(
    (fresh: { vault: Vault; sources: Source[] }, notice = "") => {
      terminate();
      setState((previous) => ({
        ...empty,
        owner,
        busy: previous.busy,
        vault: fresh.vault,
        sources: fresh.sources,
        phase: "locked",
        keyNotice: notice,
      }));
    },
    [owner, terminate],
  );

  const writeOrReadKeyRenewal = useCallback(
    async (
      vault: Vault,
      operationId: string,
      signal: AbortSignal,
      options: { allowMissing?: boolean; renewal?: KeyRenewalPacket["body"] } = {},
    ) => {
      if (!vault.userAuthority) {
        if (!options.renewal)
          return api(
            "agent-hub",
            `/api/v2/vaults/${vault.vaultId}/key-renewal-operations/${operationId}`,
            signal,
            {
              allowMissing: options.allowMissing,
            },
          );
        return api("agent-hub", `/api/v2/vaults/${vault.vaultId}/key-renewals`, signal, {
          method: "POST",
          json: options.renewal,
          headers: { "Idempotency-Key": operationId },
        });
      }
      if (!vault.archive) throw new WorkspaceError("invalid_response");
      const ownerSubject = vault.archive.ownerSubject,
        nonce = crypto.randomUUID().replace(/-/g, "");
      const path = options.renewal ? "apply" : "read";
      const value = await api(
        "user",
        `/api/v3/private-resources/vaults/${vault.vaultId}/key-renewals/${path}`,
        signal,
        {
          method: "POST",
          allowMissing: options.allowMissing,
          json: {
            ...options.renewal,
            contractVersion: CONTRACT,
            profile: USER_KEY_RENEWAL_PROFILE,
            ownerSubject,
            vaultId: vault.vaultId,
            nonce,
            operationId,
          },
        },
      );
      if (value === null && options.allowMissing) return null;
      if (
        !record(value) ||
        value.contractVersion !== CONTRACT ||
        value.profile !== USER_KEY_RENEWAL_PROFILE ||
        value.ownerSubject !== ownerSubject ||
        value.vaultId !== vault.vaultId ||
        value.nonce !== nonce ||
        value.operationId !== operationId ||
        !record(value.result)
      )
        throw new WorkspaceError("invalid_response");
      return value.result;
    },
    [api],
  );

  const completeKeyRenewal = useCallback(
    async (
      instance: EncryptedVaultSession,
      vault: Vault,
      packet: KeyRenewalPacket,
      pendingState: "ready" | "applied" | "conflict",
      submit: boolean,
      signal: AbortSignal,
      assertActive: () => void,
    ) => {
      let receipt = await writeOrReadKeyRenewal(vault, packet.operationId, signal, {
        allowMissing: true,
      });
      assertActive();
      if (receipt === null) {
        if (!submit) return false;
        if (pendingState !== "ready") throw new WorkspaceError("key_renewal_conflict");
        await writeOrReadKeyRenewal(vault, packet.operationId, signal, { renewal: packet.body });
        assertActive();
        receipt = await writeOrReadKeyRenewal(vault, packet.operationId, signal);
        assertActive();
      }
      const saved = await readRenewalContext(signal, assertActive);
      try {
        await instance.finishKeyRenewal(saved.vault, saved.lifecycle, receipt, packet.operationId);
        assertActive();
      } catch (error) {
        assertActive();
        lockRenewalView(saved);
        throw error;
      }
      lockRenewalView(saved, "key_renewal_saved");
      return true;
    },
    [lockRenewalView, readRenewalContext, writeOrReadKeyRenewal],
  );

  const renewalGeneration = vaultGeneration.current;
  const reviewedRenewal = state.keyRenewal;
  const assertRenewal = useCallback(() => {
    if (
      renewalGeneration !== vaultGeneration.current ||
      stateRef.current.phase !== "renewal-only" ||
      stateRef.current.keyRenewal !== reviewedRenewal
    )
      throw new WorkspaceError("key_renewal_only");
    return liveSession(true);
  }, [liveSession, renewalGeneration, reviewedRenewal]);

  const restoreUploadCancellation = useCallback(
    async (
      instance: EncryptedVaultSession,
      kind: UploadCancellationKind,
      assertActive: () => void,
    ) => {
      const records = await instance.listRenewalUploadCancellations(kind);
      assertActive();
      uploadCancellation.current = records[0] ?? null;
      uploadCancellationReview.current = null;
      setState((previous) => ({
        ...previous,
        uploadCancellationReview: null,
        uploadCancellation: records[0]
          ? { kind, slot: records[0].slot, cancellationId: records[0].packet.cancellationId }
          : null,
      }));
      return Boolean(records[0]);
    },
    [],
  );

  // These GET-only checks never turn a root renewal session into an ordinary writer.
  const readRenewalHoldingsEvidence = useCallback(
    async (packet: PendingSnapshot, signal: AbortSignal, assertActive: () => void) => {
      const sourceId = packet.source.resourceRef.resourceId;
      const receipt = await api(
        "portfolio",
        `/api/v2/holdings/sources/${sourceId}/operations/${packet.operationId}`,
        signal,
        { allowMissing: true },
      );
      assertActive();
      if (receipt === null) return null;
      // Construct the fixed route from the verified original packet, never a response URL.
      const snapshot = (await api(
        "portfolio",
        `/api/v2/holdings/sources/${sourceId}/snapshots/${packet.snapshotId}`,
        signal,
        { allowMissing: true },
      )) as SnapshotResponse | null;
      assertActive();
      return snapshot === null ? null : { receipt, snapshot };
    },
    [api],
  );

  const reviewRenewalHoldings = useCallback(
    () =>
      perform("recovering", async ({ assertActive, signal }) => {
        const instance = assertRenewal();
        const assertHoldingsActive = () => {
          assertActive();
          if (!capabilitiesRef.current.portfolio) {
            instance.lock();
            throw new WorkspaceError("service_unavailable");
          }
        };
        assertHoldingsActive();
        renewalHoldingsReview.current = null;
        renewalTaskReview.current = null;
        setState((previous) => ({ ...previous, renewalHoldings: null, renewalTask: null }));
        const fresh = await readRenewalContext(signal, assertHoldingsActive);
        const summary = await instance.inspectKeyRenewal(fresh.vault, fresh.lifecycle);
        assertHoldingsActive();
        if (summary.pending) throw new WorkspaceError("key_renewal_pending");
        setState((previous) => ({
          ...previous,
          vault: fresh.vault,
          sources: fresh.sources,
          keyRenewal: summary,
        }));
        if (await restoreUploadCancellation(instance, "holdings", assertHoldingsActive)) return;
        for (const source of fresh.sources) {
          const sourceId = source.resourceRef.resourceId;
          const packet = await instance.loadRenewalHoldingsOutbox(sourceId);
          assertHoldingsActive();
          if (!packet) continue;
          const evidence = await readRenewalHoldingsEvidence(packet, signal, assertHoldingsActive);
          if (evidence) {
            await instance.verifyRenewalHoldingsReceipt(
              packet,
              evidence.receipt,
              evidence.snapshot,
            );
            assertHoldingsActive();
            renewalHoldingsReview.current = {
              pending: packet,
              ...evidence,
              registrySequence: summary.registrySequence,
              checkpointDigest: summary.checkpointDigest,
            };
          }
          setState((previous) => ({
            ...previous,
            renewalHoldings: {
              sourceId,
              operationId: packet.operationId,
              status: evidence ? "saved" : "unknown",
            },
          }));
          return;
        }
        setState((previous) => ({ ...previous, keyNotice: "renewal_holdings_none" }));
      }),
    [
      assertRenewal,
      perform,
      readRenewalContext,
      readRenewalHoldingsEvidence,
      restoreUploadCancellation,
    ],
  );

  const confirmRenewalHoldings = useCallback(
    () =>
      perform("recovering", async ({ assertActive, signal }) => {
        const instance = assertRenewal();
        const assertHoldingsActive = () => {
          assertActive();
          if (!capabilitiesRef.current.portfolio) {
            instance.lock();
            throw new WorkspaceError("service_unavailable");
          }
        };
        assertHoldingsActive();
        const reviewed = renewalHoldingsReview.current;
        const visible = stateRef.current.renewalHoldings;
        if (
          !reviewed ||
          visible?.status !== "saved" ||
          visible.operationId !== reviewed.pending.operationId ||
          visible.sourceId !== reviewed.pending.source.resourceRef.resourceId
        )
          throw new WorkspaceError("key_renewal_holdings_review_required");
        const fresh = await readRenewalContext(signal, assertHoldingsActive);
        const summary = await instance.inspectKeyRenewal(fresh.vault, fresh.lifecycle);
        assertHoldingsActive();
        if (
          summary.pending ||
          summary.registrySequence !== reviewed.registrySequence ||
          summary.checkpointDigest !== reviewed.checkpointDigest
        )
          throw new WorkspaceError("key_renewal_conflict");
        const evidence = await readRenewalHoldingsEvidence(
          reviewed.pending,
          signal,
          assertHoldingsActive,
        );
        if (
          !evidence ||
          JSON.stringify(evidence.receipt) !== JSON.stringify(reviewed.receipt) ||
          JSON.stringify(evidence.snapshot) !== JSON.stringify(reviewed.snapshot)
        ) {
          renewalHoldingsReview.current = null;
          setState((previous) => ({ ...previous, renewalHoldings: null }));
          throw new WorkspaceError("key_renewal_holdings_changed");
        }
        assertHoldingsActive();
        await instance.reconcileRenewalHoldingsOutbox(
          reviewed.pending,
          evidence.receipt,
          evidence.snapshot,
        );
        assertHoldingsActive();
        renewalHoldingsReview.current = null;
        setState((previous) => ({
          ...previous,
          keyRenewal: summary,
          renewalHoldings: null,
          keyNotice: "renewal_holdings_reconciled",
        }));
      }),
    [assertRenewal, perform, readRenewalContext, readRenewalHoldingsEvidence],
  );

  // A task has no separate receipt DTO: the fixed operation GET returns its
  // original encrypted version, whose signature is checked inside the Worker.
  const readRenewalTaskEvidence = useCallback(
    async (packet: PendingTask, signal: AbortSignal, assertActive: () => void) => {
      const task = (await api(
        "agent-hub",
        `/api/v2/tasks/${packet.taskId}/operations/${packet.operationId}`,
        signal,
        { allowMissing: true },
      )) as EncryptedTask | null;
      assertActive();
      return task;
    },
    [api],
  );

  const reviewRenewalTasks = useCallback(
    () =>
      perform("recovering", async ({ assertActive, signal }) => {
        const instance = assertRenewal();
        renewalTaskReview.current = null;
        renewalHoldingsReview.current = null;
        setState((previous) => ({
          ...previous,
          renewalTask: null,
          renewalHoldings: null,
          keyNotice: "",
        }));
        const fresh = await readRenewalContext(signal, assertActive);
        const summary = await instance.inspectKeyRenewal(fresh.vault, fresh.lifecycle);
        assertActive();
        if (summary.pending) throw new WorkspaceError("key_renewal_pending");
        setState((previous) => ({
          ...previous,
          vault: fresh.vault,
          sources: fresh.sources,
          keyRenewal: summary,
        }));
        if (await restoreUploadCancellation(instance, "task", assertActive)) return;
        const packets = await instance.listRenewalTaskOutbox();
        assertActive();
        const packet = packets[0];
        if (!packet) {
          setState((previous) => ({ ...previous, keyNotice: "renewal_tasks_none" }));
          return;
        }
        setState((previous) => ({
          ...previous,
          renewalTask: {
            taskId: packet.taskId,
            operationId: packet.operationId,
            status: "unknown",
          },
        }));
        const task = await readRenewalTaskEvidence(packet, signal, assertActive);
        if (!task) return;
        await instance.verifyRenewalTaskReceipt(packet, task);
        assertActive();
        renewalTaskReview.current = {
          pending: packet,
          task,
          registrySequence: summary.registrySequence,
          checkpointDigest: summary.checkpointDigest,
        };
        setState((previous) => ({
          ...previous,
          renewalTask: { taskId: packet.taskId, operationId: packet.operationId, status: "saved" },
        }));
      }),
    [
      assertRenewal,
      perform,
      readRenewalContext,
      readRenewalTaskEvidence,
      restoreUploadCancellation,
    ],
  );

  const confirmRenewalTask = useCallback(
    () =>
      perform("recovering", async ({ assertActive, signal }) => {
        const instance = assertRenewal();
        const reviewed = renewalTaskReview.current;
        const visible = stateRef.current.renewalTask;
        if (
          !reviewed ||
          visible?.status !== "saved" ||
          visible.taskId !== reviewed.pending.taskId ||
          visible.operationId !== reviewed.pending.operationId
        )
          throw new WorkspaceError("key_renewal_task_review_required");
        const fresh = await readRenewalContext(signal, assertActive);
        const summary = await instance.inspectKeyRenewal(fresh.vault, fresh.lifecycle);
        assertActive();
        if (
          summary.pending ||
          summary.registrySequence !== reviewed.registrySequence ||
          summary.checkpointDigest !== reviewed.checkpointDigest
        )
          throw new WorkspaceError("key_renewal_conflict");
        const task = await readRenewalTaskEvidence(reviewed.pending, signal, assertActive);
        if (!task || JSON.stringify(task) !== JSON.stringify(reviewed.task)) {
          renewalTaskReview.current = null;
          setState((previous) => ({ ...previous, renewalTask: null }));
          throw new WorkspaceError("key_renewal_task_changed");
        }
        // The dedicated operation re-verifies the signature and compares the
        // complete local row atomically. Ordinary outbox cleanup is unavailable.
        await instance.reconcileRenewalTaskOutbox(reviewed.pending, task);
        assertActive();
        renewalTaskReview.current = null;
        setState((previous) => ({
          ...previous,
          keyRenewal: summary,
          renewalTask: null,
          keyNotice: "renewal_task_reconciled",
        }));
      }),
    [assertRenewal, perform, readRenewalContext, readRenewalTaskEvidence],
  );

  const completeUploadCancellation = useCallback(
    async (
      instance: EncryptedVaultSession,
      record: PendingUploadCancellation,
      submit: boolean,
      signal: AbortSignal,
      assertActive: () => void,
    ) => {
      const active = () => {
        assertActive();
        if (record.kind === "holdings" && !capabilitiesRef.current.portfolio) {
          instance.lock();
          throw new WorkspaceError("service_unavailable");
        }
      };
      active();
      const service = record.kind === "task" ? "agent-hub" : "portfolio";
      if (service === "portfolio" && !capabilitiesRef.current.portfolio)
        throw new WorkspaceError("service_unavailable");
      const base =
        record.kind === "task"
          ? `/api/v2/tasks/${record.slot}/operation-cancellations`
          : `/api/v2/holdings/sources/${record.slot}/operation-cancellations`;
      const path = base + "/" + record.packet.cancellationId;
      let response = await api(service, path, signal, { allowMissing: true });
      active();
      if (response === null && submit) {
        let failure: unknown;
        try {
          await api(service, base, signal, {
            method: "POST",
            json: record.packet.body,
            headers: { "Idempotency-Key": record.packet.cancellationId },
          });
        } catch (error) {
          failure = error;
        }
        active();
        response = await api(service, path, signal, { allowMissing: true });
        active();
        if (response === null) throw failure ?? new WorkspaceError("upload_cancellation_unknown");
      }
      if (response === null) throw new WorkspaceError("upload_cancellation_unknown");
      const result = await instance.verifyRenewalUploadCancellation(record, response as Json);
      active();
      setState((previous) => ({
        ...previous,
        uploadCancellation: {
          kind: record.kind,
          slot: record.slot,
          cancellationId: record.packet.cancellationId,
          outcome: result.outcome,
        },
      }));
      let evidence: any;
      if (result.outcome === "saved") {
        if (record.kind === "task") {
          const task = await readRenewalTaskEvidence(
            record.pending as PendingTask,
            signal,
            assertActive,
          );
          if (task) evidence = { task };
        } else
          evidence = await readRenewalHoldingsEvidence(
            record.pending as PendingSnapshot,
            signal,
            assertActive,
          );
        if (!evidence) throw new WorkspaceError("upload_cancellation_saved_unverified");
      }
      active();
      await instance.finishRenewalUploadCancellation(record, response as Json, evidence);
      active();
      uploadCancellation.current = null;
      uploadCancellationReview.current = null;
      renewalTaskReview.current = null;
      renewalHoldingsReview.current = null;
      setState((previous) => ({
        ...previous,
        uploadCancellation: null,
        uploadCancellationReview: null,
        renewalTask: null,
        renewalHoldings: null,
        keyNotice: result.outcome === "cancelled" ? "upload_cancelled" : "upload_cancel_saved",
      }));
    },
    [api, readRenewalTaskEvidence, readRenewalHoldingsEvidence],
  );

  const reviewUploadCancellation = useCallback(
    (kind: UploadCancellationKind) =>
      perform("recovering", async ({ signal, assertActive }) => {
        const instance = assertRenewal();
        const active = () => {
          assertActive();
          if (kind === "holdings" && !capabilitiesRef.current.portfolio) {
            instance.lock();
            throw new WorkspaceError("service_unavailable");
          }
        };
        active();
        const visible =
          kind === "task" ? stateRef.current.renewalTask : stateRef.current.renewalHoldings;
        if (!visible || visible.status !== "unknown")
          throw new WorkspaceError("upload_cancellation_review_required");
        const slot =
          kind === "task"
            ? (visible as { taskId: string }).taskId
            : (visible as { sourceId: string }).sourceId;
        uploadCancellationReview.current = null;
        setState((previous) => ({ ...previous, uploadCancellationReview: null }));
        const fresh = await readRenewalContext(signal, active);
        const summary = await instance.inspectKeyRenewal(fresh.vault, fresh.lifecycle);
        active();
        if (summary.pending) throw new WorkspaceError("key_renewal_pending");
        if (await restoreUploadCancellation(instance, kind, active)) return;
        const pending =
          kind === "task"
            ? await instance.loadRenewalTaskOutbox(slot)
            : await instance.loadRenewalHoldingsOutbox(slot);
        active();
        if (!pending || pending.operationId !== visible.operationId)
          throw new WorkspaceError("upload_cancellation_review_required");
        uploadCancellationReview.current = {
          kind,
          slot,
          pending,
          registrySequence: summary.registrySequence,
          checkpointDigest: summary.checkpointDigest,
        };
        setState((previous) => ({
          ...previous,
          keyRenewal: summary,
          uploadCancellationReview: { kind, slot, operationId: pending.operationId },
        }));
      }),
    [assertRenewal, perform, readRenewalContext, restoreUploadCancellation],
  );

  const confirmUploadCancellation = useCallback(
    () =>
      perform("recovering", async ({ signal, assertActive }) => {
        const instance = assertRenewal(),
          reviewed = uploadCancellationReview.current,
          visible = stateRef.current.uploadCancellationReview;
        if (
          !reviewed ||
          !visible ||
          visible.kind !== reviewed.kind ||
          visible.slot !== reviewed.slot ||
          visible.operationId !== reviewed.pending.operationId
        )
          throw new WorkspaceError("upload_cancellation_review_required");
        const active = () => {
          assertActive();
          if (reviewed.kind === "holdings" && !capabilitiesRef.current.portfolio) {
            instance.lock();
            throw new WorkspaceError("service_unavailable");
          }
        };
        active();
        const fresh = await readRenewalContext(signal, active);
        const summary = await instance.inspectKeyRenewal(fresh.vault, fresh.lifecycle);
        active();
        if (
          summary.pending ||
          summary.registrySequence !== reviewed.registrySequence ||
          summary.checkpointDigest !== reviewed.checkpointDigest
        )
          throw new WorkspaceError("key_renewal_conflict");
        const record = await instance.prepareRenewalUploadCancellation(
          reviewed.kind,
          reviewed.slot,
          reviewed.pending,
        );
        active();
        uploadCancellation.current = record;
        uploadCancellationReview.current = null;
        setState((previous) => ({
          ...previous,
          keyRenewal: summary,
          uploadCancellationReview: null,
          uploadCancellation: {
            kind: record.kind,
            slot: record.slot,
            cancellationId: record.packet.cancellationId,
          },
        }));
        await completeUploadCancellation(instance, record, true, signal, active);
      }),
    [assertRenewal, completeUploadCancellation, perform, readRenewalContext],
  );

  const resumeUploadCancellation = useCallback(
    () =>
      perform("recovering", async ({ signal, assertActive }) => {
        const instance = assertRenewal(),
          record = uploadCancellation.current,
          visible = stateRef.current.uploadCancellation;
        if (
          !record ||
          visible?.cancellationId !== record.packet.cancellationId ||
          visible.kind !== record.kind ||
          visible.slot !== record.slot
        )
          throw new WorkspaceError("upload_cancellation_review_required");
        const active = () => {
          assertActive();
          if (record.kind === "holdings" && !capabilitiesRef.current.portfolio) {
            instance.lock();
            throw new WorkspaceError("service_unavailable");
          }
        };
        active();
        const fresh = await readRenewalContext(signal, active);
        const summary = await instance.inspectKeyRenewal(fresh.vault, fresh.lifecycle);
        active();
        if (summary.pending) throw new WorkspaceError("key_renewal_pending");
        setState((previous) => ({ ...previous, keyRenewal: summary }));
        await completeUploadCancellation(instance, record, true, signal, active);
      }),
    [assertRenewal, completeUploadCancellation, perform, readRenewalContext],
  );

  const refreshKeyRenewal = useCallback(
    () =>
      perform("recovering", async ({ assertActive, signal }) => {
        const instance = assertRenewal();
        const fresh = await readRenewalContext(signal, assertActive);
        const candidate = await instance.getKeyRenewal(fresh.vault, fresh.lifecycle);
        assertActive();
        const summary = await instance.inspectKeyRenewal(fresh.vault, fresh.lifecycle);
        assertActive();
        setState((previous) => ({
          ...previous,
          vault: fresh.vault,
          sources: fresh.sources,
          keyRenewal: summary,
          keyRenewalCancellation: Boolean(candidate?.cancellation),
        }));
        if (candidate)
          await completeKeyRenewal(
            instance,
            fresh.vault,
            candidate.packet,
            candidate.state,
            false,
            signal,
            assertActive,
          );
      }),
    [assertRenewal, completeKeyRenewal, perform, readRenewalContext],
  );

  const confirmKeyRenewal = useCallback(
    () =>
      perform("renewing-keys", async ({ assertActive, signal }) => {
        const instance = assertRenewal();
        const fresh = await readRenewalContext(signal, assertActive);
        const summary = await instance.inspectKeyRenewal(fresh.vault, fresh.lifecycle);
        assertActive();
        let candidate = await instance.getKeyRenewal(fresh.vault, fresh.lifecycle);
        assertActive();
        if (candidate?.cancellation) throw new WorkspaceError("key_renewal_cancel_pending");
        if (candidate) {
          if (candidate.packet.operationId !== reviewedRenewal?.pending?.operationId)
            throw new WorkspaceError("key_renewal_pending");
        } else {
          if (reviewedRenewal?.pending) throw new WorkspaceError("key_renewal_missing");
          if (
            !summary.canRenew ||
            summary.registrySequence !== reviewedRenewal?.registrySequence ||
            summary.checkpointDigest !== reviewedRenewal.checkpointDigest
          )
            throw new WorkspaceError("key_renewal_conflict");
          let packet: KeyRenewalPacket;
          try {
            packet = await instance.prepareKeyRenewal(fresh.vault, fresh.lifecycle);
            assertActive();
          } catch (error) {
            assertActive();
            lockRenewalView(fresh);
            throw error;
          }
          candidate = { packet, state: "ready" };
        }
        const pendingSummary = await instance.inspectKeyRenewal(fresh.vault, fresh.lifecycle);
        assertActive();
        setState((previous) => ({
          ...previous,
          vault: fresh.vault,
          sources: fresh.sources,
          keyRenewal: pendingSummary,
          keyRenewalCancellation: false,
        }));
        await completeKeyRenewal(
          instance,
          fresh.vault,
          candidate.packet,
          candidate.state,
          true,
          signal,
          assertActive,
        );
      }),
    [
      assertRenewal,
      completeKeyRenewal,
      lockRenewalView,
      perform,
      readRenewalContext,
      reviewedRenewal,
    ],
  );

  const clearKeyRenewal = useCallback(
    async (
      instance: EncryptedVaultSession,
      fresh: Awaited<ReturnType<typeof readRenewalContext>>,
      operationId: string,
      assertActive: () => void,
    ) => {
      try {
        await instance.discardKeyRenewal(fresh.vault, fresh.lifecycle, operationId);
        assertActive();
      } catch (error) {
        assertActive();
        lockRenewalView(fresh);
        throw error;
      }
      lockRenewalView(fresh, "key_renewal_cancelled");
    },
    [lockRenewalView],
  );

  const discardKeyRenewal = useCallback(
    () =>
      perform("cancelling-renewal", async ({ assertActive, signal }) => {
        const instance = assertRenewal();
        const fresh = await readRenewalContext(signal, assertActive);
        const candidate = await instance.getKeyRenewal(fresh.vault, fresh.lifecycle);
        assertActive();
        if (!candidate || candidate.packet.operationId !== reviewedRenewal?.pending?.operationId)
          throw new WorkspaceError("key_renewal_missing");
        if (
          await completeKeyRenewal(
            instance,
            fresh.vault,
            candidate.packet,
            candidate.state,
            false,
            signal,
            assertActive,
          )
        )
          return;
        if (candidate.state !== "conflict") throw new WorkspaceError("key_renewal_pending");
        await clearKeyRenewal(instance, fresh, candidate.packet.operationId, assertActive);
      }),
    [
      assertRenewal,
      clearKeyRenewal,
      completeKeyRenewal,
      perform,
      readRenewalContext,
      reviewedRenewal,
    ],
  );

  const cancelKeyRenewal = useCallback(
    () =>
      perform("cancelling-renewal", async ({ assertActive, signal }) => {
        const instance = assertRenewal();
        let fresh = await readRenewalContext(signal, assertActive);
        const candidate = await instance.getKeyRenewal(fresh.vault, fresh.lifecycle);
        assertActive();
        if (!candidate || candidate.packet.operationId !== reviewedRenewal?.pending?.operationId)
          throw new WorkspaceError("key_renewal_missing");
        if (
          await completeKeyRenewal(
            instance,
            fresh.vault,
            candidate.packet,
            candidate.state,
            false,
            signal,
            assertActive,
          )
        )
          return;
        if (candidate.state === "conflict") {
          await clearKeyRenewal(instance, fresh, candidate.packet.operationId, assertActive);
          return;
        }
        const cancellation = await instance.prepareKeyRenewalCancellation(
          fresh.vault,
          fresh.lifecycle,
        );
        assertActive();
        setState((previous) => ({ ...previous, keyRenewalCancellation: true }));
        let failure: unknown;
        try {
          await writeArchiveLifecycle(
            fresh.vault,
            `/api/v2/vaults/${fresh.vault.vaultId}/archive`,
            cancellation.operationId,
            cancellation.body.command,
            cancellation.body.archive,
            signal,
          );
        } catch (error) {
          failure = error;
        }
        assertActive();
        fresh = await readRenewalContext(signal, assertActive);
        const outcome = await instance.getKeyRenewal(fresh.vault, fresh.lifecycle);
        assertActive();
        if (!outcome || outcome.packet.operationId !== candidate.packet.operationId)
          throw new WorkspaceError("key_renewal_missing");
        const summary = await instance.inspectKeyRenewal(fresh.vault, fresh.lifecycle);
        assertActive();
        setState((previous) => ({
          ...previous,
          vault: fresh.vault,
          sources: fresh.sources,
          keyRenewal: summary,
          keyRenewalCancellation: Boolean(outcome.cancellation),
        }));
        if (
          await completeKeyRenewal(
            instance,
            fresh.vault,
            outcome.packet,
            outcome.state,
            false,
            signal,
            assertActive,
          )
        )
          return;
        if (outcome.state === "conflict") {
          await clearKeyRenewal(instance, fresh, outcome.packet.operationId, assertActive);
          return;
        }
        throw failure ?? new WorkspaceError("key_renewal_cancel_pending");
      }),
    [
      assertRenewal,
      clearKeyRenewal,
      completeKeyRenewal,
      perform,
      readRenewalContext,
      reviewedRenewal,
      writeArchiveLifecycle,
    ],
  );

  useEffect(() => {
    if (
      !auth.portfolioConfigured &&
      (uploadCancellation.current?.kind === "holdings" ||
        uploadCancellationReview.current?.kind === "holdings")
    )
      lock();
  }, [auth.portfolioConfigured, lock]);

  displayCache.current.bind(
    owner && state.owner === owner && state.phase === "unlocked" && state.vault
      ? JSON.stringify([owner, state.vault.vaultId, vaultGeneration.current, state.vault.version])
      : null,
  );
  const visible = owner && configured && state.owner === owner ? state : { ...empty, owner };
  const { verifiedDisplay: _privateDisplay, ...publicVisible } = visible;
  const displayCurrent = () => ({
    owner: ownerRef.current,
    uid: uidRef.current,
    generation: vaultGeneration.current,
    session: session.current?.owner === ownerRef.current ? session.current.instance : null,
    eligible: Boolean(
      owner &&
      configured &&
      stateRef.current.owner === owner &&
      stateRef.current.phase === "unlocked" &&
      !stateRef.current.needsDeviceApproval,
    ),
    vault: stateRef.current.vault,
    sources: stateRef.current.sources,
    proof: stateRef.current.verifiedDisplay,
  });
  const prepareResourceDisplay = () =>
    stateRef.current.verifiedDisplay?.context(displayCurrent) ?? null;
  const resourceDisplay: ResourceDisplayAccess = {
    readKey: prepareResourceDisplay()?.coalesceScope ?? null,
    prepare: prepareResourceDisplay,
  };
  return {
    providerSlotsSupported: true,
    displayCache: displayCache.current,
    refreshMarketQuotes,
    contentRefreshing: state.busy === "reading" && Boolean(state.content),
    contentStale: Boolean(state.error && state.content),
    ...publicVisible,
    resourceDisplay,
    sourceMetadata: visible.phase === "unlocked" ? visible.sourceMetadata : null,
    sourceReview: visible.phase === "unlocked" ? visible.sourceReview : null,
    sourceMutation: visible.phase === "unlocked" ? visible.sourceMutation : null,
    sourceCreationId: visible.phase === "unlocked" ? visible.sourceCreationId : null,
    reviewSourceChange,
    confirmSourceChange,
    resumeSourceChange,
    discardStaleSourceChange,
    selectHoldingsSource,
    beginNewSource,
    resumeSourceCreation,
    discardSourceCreation,
    initializeHoldingsSource,
    cancelSourceReview: () => {
      if (ownerRef.current === owner && !current.current)
        setState((previous) => ({ ...previous, sourceReview: null }));
    },
    content: holdingsConfigured ? visible.content : null,
    preview: holdingsConfigured ? visible.preview : null,
    canWriteState: visible.phase === "unlocked" && visible.canWriteState,
    keyManagement: ["unlocked", "needs-device"].includes(visible.phase)
      ? visible.keyManagement
      : null,
    deviceReview: visible.phase === "unlocked" ? visible.deviceReview : null,
    deviceChange: ["unlocked", "needs-device"].includes(visible.phase)
      ? visible.deviceChange
      : null,
    recoveryCheck: ["unlocked", "needs-device"].includes(visible.phase)
      ? visible.recoveryCheck
      : null,
    authenticated: Boolean(owner),
    authStatus: auth.status,
    configured: holdingsConfigured,
    vaultConfigured: configured,
    peerUnlocked: Boolean(!start && owner && configured && sharedUnlockOwner === owner),
    vaultGeneration: vaultGeneration.current,
    recoveryExport: ["unlocked", "needs-device"].includes(visible.phase)
      ? visible.recoveryExport
      : null,
    keyRenewal: visible.phase === "renewal-only" ? visible.keyRenewal : null,
    keyRenewalCancellation: visible.phase === "renewal-only" && visible.keyRenewalCancellation,
    renewalHoldings: visible.phase === "renewal-only" ? visible.renewalHoldings : null,
    renewalTask: visible.phase === "renewal-only" ? visible.renewalTask : null,
    uploadCancellation: visible.phase === "renewal-only" ? visible.uploadCancellation : null,
    uploadCancellationReview:
      visible.phase === "renewal-only" ? visible.uploadCancellationReview : null,
    reviewUploadCancellation,
    confirmUploadCancellation,
    resumeUploadCancellation,
    dismissUploadCancellationReview: () => {
      if (ownerRef.current === owner && !current.current) {
        uploadCancellationReview.current = null;
        setState((previous) => ({ ...previous, uploadCancellationReview: null }));
      }
    },
    reviewRenewalHoldings,
    confirmRenewalHoldings,
    reviewRenewalTasks,
    confirmRenewalTask,
    reviewKeyRenewal,
    refreshKeyRenewal,
    confirmKeyRenewal,
    cancelKeyRenewal,
    discardKeyRenewal,
    exportRecoveryKit,
    archiveDeletionError: visible.archiveDeletionError,
    archiveDeletion: visible.archiveDeletion,
    archiveDeletionReview: visible.phase === "unlocked" ? visible.archiveDeletionReview : null,
    reviewArchiveDeletion,
    confirmArchiveDeletion,
    refreshArchiveDeletion,
    resumeArchiveDeletion,
    withdrawArchiveDeletion,
    cancelArchiveDeletionReview: () => {
      if (ownerRef.current === owner && !current.current)
        setState((previous) => ({ ...previous, archiveDeletionReview: null }));
    },
    clearRecoveryExport,
    changePasskey,
    recoverWithKit,
    refreshArchiveChange: () => inspectArchiveChange(false),
    confirmArchiveChange: () => inspectArchiveChange(true),
    resumeArchiveWithNewPasskey,
    cancelArchiveChange,
    cancelRecovery: lock,
    openResult,
    signResultState,
    refreshVault,
    advanceRegistry,
    synchronizeHoldingAuthority: sync,
    loadHoldingsAgentSync,
    finishHoldingsAgentSync,
    loadChannelFollowsAgentSync,
    updateChannelFollowsAgentSync,
    loadWatchlistAgentSync,
    stageLockedWatchlistAgentSync,
    updateWatchlistAgentSync,
    verifyAgentRestoration,
    prepareRestoredConsent,
    prepareRestoredTask,
    prepareAgentCredential,
    prepareDirectProviderSlot,
    prepareMcpV4Authorization,
    prepareServerSealedAgentKeys,
    openHoldingsSnapshot,
    archiveSupersededPersistentPublication,
    archiveExpiredCredentialPending,
    openDisplayNames,
    openDisplayName,
    prepareDisplayName,
    loadDisplayNamePending,
    finishDisplayNamePending,
    discardDisplayNamePending,
    sealSnapshotNote,
    openSnapshotNotes,
    verifyTaskCenterState,
    prepareTaskCenterControl,
    prepareTaskCenterBatchActivation,
    loadTaskCenterPending,
    finishTaskCenterPending,
    clearConfirmedPurge,
    inspectAgentCredential,
    inspectAgentCredentialSetup,
    verifyHistoricalPolicy,
    verifyPersistentIdentity,
    verifyPersistentPolicy,
    preparePersistentConsent,
    preparePersistentRevocation,
    preparePersistentTask,
    preparePersistentResource,
    openPersistentResult,
    prepareLocalReportImport,
    openLocalReportImportResult,
    openByokResult,
    verifyPersistentPlan,
    signPersistentResultState,
    loadPersistentPending,
    finishPersistentPending,
    hasConfirmedResourcePublication,
    openTask,
    openOrchestratedTask,
    listAgentOutbox,
    publicAgentAnchor,
    inspectAgentOffer,
    prepareAgentRegistration,
    loadAgentRegistration,
    clearAgentRegistration,
    loadAgentApproval,
    clearAgentApproval,
    signAgentGrants,
    sealAgentPreparation,
    loadAgentPreparation,
    clearAgentPreparation,
    taskAuthority,
    sealTask,
    transitionTask,
    listTaskDrafts,
    loadTaskDraft,
    saveTaskDraft,
    clearTaskDraft,
    listTaskOutbox,
    loadTaskOutbox,
    validateTaskPending,
    clearTaskOutbox,
    signIn: auth.signIn,
    create,
    unlock,
    lock,
    cancelOperation: lock,
    refreshKeyManagement,
    reviewDeviceChange,
    confirmDeviceChange,
    discardDeviceChange,
    confirmDeviceRegistration,
    verifyRecovery,
    reload,
    importFile,
    editScope: editingScope(visible, vaultGeneration.current),
    stagePositionEdit,
    stageCashEdit,
    stageRestoreEdit,
    setImportPlan,
    selectAccounts,
    save,
    recoverPending: () => checkPending(),
    discardPending: () => {
      const operation = stateRef.current.discardOperationId;
      if (operation) return checkPending(operation);
      return Promise.resolve();
    },
    keepPending: () => {
      if (ownerRef.current === owner && !current.current)
        setState((previous) => ({ ...previous, discardOperationId: null }));
    },
    discardPreview: () => {
      if (!current.current && ownerRef.current === owner)
        setState((previous) => ({ ...previous, preview: null, importPreview: null, error: "" }));
    },
    readStored: (reuseStartup = false) =>
      perform("reading", async ({ assertActive, signal }) => {
        const instance = liveSession();
        if (stateRef.current.newSource) return;
        const refreshAuthority = async () => {
          const fresh = await readCurrent(signal);
          assertActive();
          const source = selectedSource(fresh.sources, stateRef.current.selectedSourceId);
          if (!fresh.vault || !source) return null;
          const privateDisplayVault = resourceDisplaySnapshot(fresh.vault);
          const displayVault = privateDisplayVault?.vault ?? fresh.vault;
          await instance.acceptVault(displayVault);
          assertActive();
          const verifiedDisplay = privateDisplayVault
            ? await proveResourceDisplay(privateDisplayVault, fresh.sources, instance, assertActive)
            : null;
          setState((previous) => ({
            ...previous,
            vault: displayVault,
            verifiedDisplay,
            sources: fresh.sources,
          }));
          return readSaved(source, signal, assertActive, false, displayVault);
        };
        const resumed = resumedDisplayVault.current;
        if (reuseStartup && resumed) {
          resumedDisplayVault.current = null;
          const age = Date.now() - resumed.checkedAt;
          const source = selectedSource(
            stateRef.current.sources,
            stateRef.current.selectedSourceId,
          );
          // The view endpoint independently checks this authority against the current Portfolio head.
          // If it requires synchronization, start again with a fresh vault read.
          if (
            source &&
            resumed.vault === stateRef.current.vault &&
            resumed.serial + 1 === serial.current &&
            age >= 0 &&
            age < 5000
          ) {
            await readSaved(
              source,
              signal,
              assertActive,
              false,
              resumed.vault,
              false,
              refreshAuthority,
            );
            return;
          }
        }
        await refreshAuthority();
      }),
  };
}
export type HoldingsWorkspace = ReturnType<typeof useHoldingsWorkspace>;
