/** Read-only holdings snapshot history contracts, diff classification, and bounded concurrency helpers. */
import { exact, identifier } from "./task-types";
import {
  asFacts,
  factsContent,
  holdingsChanges,
  type HoldingChange,
  type HoldingsFacts,
  type SavedHoldings,
} from "./holdings-facts";
import type { Source } from "./encrypted-types";

export const CONTRACT = "folioview.agent-workspace.v2.0";
export const HOLDINGS_HISTORY_PROFILE = "folioview.holdings-history.v1";
export const HOLDINGS_HISTORY_MAX_LIMIT = 20;
export const HOLDINGS_HISTORY_DEFAULT_LIMIT = 10;
export const HOLDINGS_NOTE_PROFILE = "folioview.holdings-snapshot-note.v1";
export const HOLDINGS_NOTES_LIST_PROFILE = "folioview.holdings-snapshot-notes.v1";
export const HOLDINGS_NOTES_MAX_QUERY_IDS = 20;
export const HOLDINGS_NOTE_MAX_CARRIER_BYTES = 8192;
export const HOLDINGS_NOTE_MAX_CHARS = 280;
export const HOLDINGS_NOTE_MAX_UTF8_BYTES = 1120;

export type HoldingsHistoryQueryRequest = {
  contractVersion: string;
  beforeRevision: number | null;
  limit: number;
};

export type HoldingsHistoryReceiptItem = {
  snapshotId: string;
  revision: number;
  sourceEpoch: number;
  stableOperationId: string;
  envelopeFingerprint: string;
  snapshotPath: string;
  storedAt: string;
};

export type HoldingsHistoryPage = {
  contractVersion: string;
  profile: string;
  vaultId: string;
  sourceId: string;
  resourceRef: Source["resourceRef"];
  currentRevision: number;
  items: HoldingsHistoryReceiptItem[];
  nextBeforeRevision: number | null;
};

export type HoldingsHistoryActionKind =
  | "initial_import"
  | "initial_manual"
  | "csv_replace"
  | "csv_merge"
  | "position_edit"
  | "cash_edit"
  | "mixed_edit"
  | "no_content_change";

export type HoldingsHistoryChainStatus =
  "verified" | "initial" | "legacy_boundary" | "mismatch" | "unverified";

export type HoldingsHistoryEntry = {
  meta: HoldingsHistoryReceiptItem;
  status: "pending" | "ready" | "undecryptable" | "error";
  errorCode: string | null;
  snapshot: SavedHoldings | null;
  facts: HoldingsFacts | null;
  actionKind: HoldingsHistoryActionKind | null;
  changes: HoldingChange[] | null;
  baselineMissing: boolean;
  chainStatus: HoldingsHistoryChainStatus;
};

export type SignedNoteCarrier = {
  protected: string;
  payload: string;
  signature: string;
};

export type HoldingsNotesQueryRequest = {
  contractVersion: string;
  snapshotIds: string[];
};

export type HoldingsNoteWriteRequest = {
  contractVersion: string;
  profile: string;
  noteCarrier: SignedNoteCarrier | null;
};

export type HoldingsNoteItem = {
  snapshotId: string;
  revision: number;
  sourceEpoch: number;
  noteCarrier: SignedNoteCarrier;
  updatedAt: string;
};

export type HoldingsNotesListResponse = {
  contractVersion: string;
  profile: string;
  vaultId: string;
  sourceId: string;
  resourceRef: Source["resourceRef"];
  items: HoldingsNoteItem[];
};

export type HoldingsNoteResponse = {
  contractVersion: string;
  profile: string;
  vaultId: string;
  sourceId: string;
  resourceRef: Source["resourceRef"];
  snapshotId: string;
  revision: number;
  sourceEpoch: number;
  noteCarrier: SignedNoteCarrier | null;
  updatedAt: string | null;
};

export type HoldingsHistoryNoteState = {
  status: "ready" | "undecryptable" | "error";
  note: string | null;
  updatedAt: string | null;
  errorCode: string | null;
};

const OPERATION = /^[A-Za-z0-9_-]{22,128}$/;
const B64URL = /^[A-Za-z0-9_-]+$/;
const DIGEST = /^[a-f0-9]{64}$/;
const UTC_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/;
const UNDECRYPTABLE_CODES = new Set([
  "missing_key",
  "untrusted_vault",
  "decryption_failed",
  "invalid_signature",
  "binding_mismatch",
  "invalid_data",
]);

const positive = (v: unknown, min = 1): v is number => Number.isSafeInteger(v) && Number(v) >= min;
const sameRef = (a: Source["resourceRef"], b: Source["resourceRef"]) =>
  a.kind === b.kind &&
  a.sourceService === b.sourceService &&
  a.resourceId === b.resourceId &&
  a.incarnation === b.incarnation;

function validUtcIso(value: unknown): value is string {
  return (
    typeof value === "string" &&
    UTC_ISO.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 19) === value.slice(0, 19)
  );
}

export const holdingsHistoryPath = (sourceId: string): string =>
  `/api/v3/holdings/sources/${sourceId}/history/query`;

export function holdingsHistoryRequest(value: unknown): value is HoldingsHistoryQueryRequest {
  if (
    !exact(value, ["contractVersion", "beforeRevision", "limit"]) ||
    value.contractVersion !== CONTRACT
  )
    return false;
  if (value.beforeRevision !== null && !positive(value.beforeRevision)) return false;
  return positive(value.limit) && value.limit <= HOLDINGS_HISTORY_MAX_LIMIT;
}

export function parseHoldingsHistoryPage(
  value: unknown,
  expected: {
    sourceId: string;
    vaultId?: string;
    resourceRef?: Source["resourceRef"];
    beforeRevision?: number | null;
    limit?: number;
  },
): HoldingsHistoryPage {
  if (
    !exact(value, [
      "contractVersion",
      "profile",
      "vaultId",
      "sourceId",
      "resourceRef",
      "currentRevision",
      "items",
      "nextBeforeRevision",
    ]) ||
    value.contractVersion !== CONTRACT ||
    value.profile !== HOLDINGS_HISTORY_PROFILE ||
    !identifier(value.vaultId) ||
    (expected.vaultId !== undefined && value.vaultId !== expected.vaultId) ||
    !identifier(value.sourceId) ||
    value.sourceId !== expected.sourceId ||
    !exact(value.resourceRef, ["kind", "sourceService", "resourceId", "incarnation"]) ||
    value.resourceRef.kind !== "holdings" ||
    value.resourceRef.sourceService !== "portfolio" ||
    !identifier(value.resourceRef.resourceId) ||
    value.resourceRef.resourceId !== expected.sourceId ||
    !identifier(value.resourceRef.incarnation) ||
    (expected.resourceRef &&
      !sameRef(value.resourceRef as Source["resourceRef"], expected.resourceRef)) ||
    !positive(value.currentRevision, 0) ||
    !Array.isArray(value.items) ||
    (expected.limit !== undefined && value.items.length > expected.limit)
  )
    throw new Error("invalid_response");

  let previousRevision: number | null = null;
  const items: HoldingsHistoryReceiptItem[] = [];
  for (const item of value.items) {
    if (
      !exact(item, [
        "snapshotId",
        "revision",
        "sourceEpoch",
        "stableOperationId",
        "envelopeFingerprint",
        "snapshotPath",
        "storedAt",
      ]) ||
      !identifier(item.snapshotId) ||
      !positive(item.revision) ||
      item.revision > value.currentRevision ||
      (previousRevision !== null && item.revision >= previousRevision) ||
      (expected.beforeRevision !== undefined &&
        expected.beforeRevision !== null &&
        item.revision >= expected.beforeRevision) ||
      !positive(item.sourceEpoch) ||
      typeof item.stableOperationId !== "string" ||
      !OPERATION.test(item.stableOperationId) ||
      typeof item.envelopeFingerprint !== "string" ||
      !DIGEST.test(item.envelopeFingerprint) ||
      item.snapshotPath !==
        `/api/v2/holdings/sources/${expected.sourceId}/snapshots/${item.snapshotId}` ||
      !validUtcIso(item.storedAt)
    )
      throw new Error("invalid_response");
    previousRevision = item.revision;
    items.push(item as HoldingsHistoryReceiptItem);
  }

  if (value.currentRevision === 0) {
    if (items.length !== 0 || value.nextBeforeRevision !== null)
      throw new Error("invalid_response");
  } else {
    if (
      expected.beforeRevision === null &&
      (items.length === 0 || items[0].revision !== value.currentRevision)
    )
      throw new Error("invalid_response");
    if (
      value.nextBeforeRevision !== null &&
      (items.length === 0 ||
        value.nextBeforeRevision !== items[items.length - 1].revision ||
        value.nextBeforeRevision <= 1)
    )
      throw new Error("invalid_response");
  }

  return value as HoldingsHistoryPage;
}

export function classifyHoldingsRevision(
  curr: SavedHoldings,
  prev: SavedHoldings | null,
  changes: HoldingChange[],
): HoldingsHistoryActionKind {
  const currFacts = asFacts(curr);
  if (!prev) return currFacts.data.editKind === "manual" ? "initial_manual" : "initial_import";
  if (currFacts.data.editKind === "import") return "csv_replace";

  const prevFacts = asFacts(prev);
  if (currFacts.data.reportDate !== prevFacts.data.reportDate) return "csv_merge";
  const mergedImportPosition = currFacts.data.accounts.some((account) => {
    const prevAccount = prevFacts.data.accounts.find((a) => a.accountId === account.accountId);
    return account.positions.some((position) => {
      if (
        position.provenance.quantity.origin !== "import" &&
        position.provenance.instrument.origin !== "import"
      )
        return false;
      const prevPosition = prevAccount?.positions.find(
        (p) =>
          p.assetId === position.assetId ||
          (p.instrument.market === position.instrument.market &&
            p.instrument.symbol === position.instrument.symbol &&
            p.instrument.currency === position.instrument.currency),
      );
      return (
        !prevPosition ||
        prevPosition.quantity !== position.quantity ||
        prevPosition.provenance.quantity.recordedAt !== position.provenance.quantity.recordedAt ||
        (prevPosition.unitCost?.amount ?? null) !== (position.unitCost?.amount ?? null)
      );
    });
  });
  if (mergedImportPosition) return "csv_merge";
  if (changes.length === 0) return "no_content_change";
  if (changes.every((c) => c.entryKind === "cash")) return "cash_edit";
  if (changes.every((c) => c.entryKind !== "cash")) return "position_edit";
  return "mixed_edit";
}

export function verifyHistoryLink(
  curr: SavedHoldings,
  currRevision: number,
  prevMeta: HoldingsHistoryReceiptItem | null,
): HoldingsHistoryChainStatus {
  if (!factsContent(curr)) return currRevision === 1 ? "initial" : "legacy_boundary";
  const linked = curr.data.previousSnapshot;
  if (!linked) return currRevision === 1 ? "initial" : "legacy_boundary";
  if (!prevMeta) return "unverified";
  return linked.snapshotId === prevMeta.snapshotId && linked.sourceRevision === prevMeta.revision
    ? "verified"
    : "mismatch";
}

export function buildHoldingsHistoryEntry(args: {
  meta: HoldingsHistoryReceiptItem;
  snapshot: SavedHoldings | null;
  errorCode?: string | null;
  prevMeta: HoldingsHistoryReceiptItem | null;
  prevSnapshot: SavedHoldings | null;
  prevErrorCode?: string | null;
}): HoldingsHistoryEntry {
  const errorCode = args.errorCode ?? null;
  if (errorCode) {
    return {
      meta: args.meta,
      status: UNDECRYPTABLE_CODES.has(errorCode) ? "undecryptable" : "error",
      errorCode,
      snapshot: null,
      facts: null,
      actionKind: null,
      changes: null,
      baselineMissing: false,
      chainStatus: "unverified",
    };
  }
  if (!args.snapshot) {
    return {
      meta: args.meta,
      status: "pending",
      errorCode: null,
      snapshot: null,
      facts: null,
      actionKind: null,
      changes: null,
      baselineMissing: false,
      chainStatus: "unverified",
    };
  }
  const facts = asFacts(args.snapshot);
  const chainStatus = verifyHistoryLink(args.snapshot, args.meta.revision, args.prevMeta);
  if (args.meta.revision === 1 && !args.prevMeta) {
    const emptyFacts: HoldingsFacts = {
      ...facts,
      data: { ...facts.data, accounts: [] },
    };
    const changes = holdingsChanges(emptyFacts, facts);
    return {
      meta: args.meta,
      status: "ready",
      errorCode: null,
      snapshot: args.snapshot,
      facts,
      actionKind: classifyHoldingsRevision(args.snapshot, null, changes),
      changes,
      baselineMissing: false,
      chainStatus,
    };
  }
  if (args.prevSnapshot) {
    const changes = holdingsChanges(asFacts(args.prevSnapshot), facts);
    return {
      meta: args.meta,
      status: "ready",
      errorCode: null,
      snapshot: args.snapshot,
      facts,
      actionKind: classifyHoldingsRevision(args.snapshot, args.prevSnapshot, changes),
      changes,
      baselineMissing: false,
      chainStatus,
    };
  }
  return {
    meta: args.meta,
    status: "ready",
    errorCode: null,
    snapshot: args.snapshot,
    facts,
    actionKind: null,
    changes: null,
    baselineMissing: Boolean(args.prevErrorCode),
    chainStatus,
  };
}

export function summarizeHoldingsChanges(changes: HoldingChange[]) {
  let added = 0;
  let changed = 0;
  let removed = 0;
  let positions = 0;
  let cash = 0;
  for (const change of changes) {
    if (change.kind === "added") added++;
    else if (change.kind === "changed") changed++;
    else removed++;
    if (change.entryKind === "cash") cash++;
    else positions++;
  }
  return { added, changed, removed, positions, cash };
}

export async function mapConcurrent<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  const limit = Math.max(1, Math.floor(concurrency));
  let cursor = 0;
  const worker = async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await fn(items[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return results;
}

const utf8 = new TextEncoder();

export const holdingsNotesQueryPath = (sourceId: string): string =>
  `/api/v3/holdings/sources/${sourceId}/notes/query`;

export const holdingsNotePath = (sourceId: string, snapshotId: string): string =>
  `/api/v3/holdings/sources/${sourceId}/snapshots/${snapshotId}/note`;

export function normalizeSnapshotNoteInput(raw: string): string {
  return raw.replace(/\r\n?/g, "\n").trim();
}

export function isValidSnapshotNoteText(value: string): boolean {
  return (
    value.length > 0 &&
    value === normalizeSnapshotNoteInput(value) &&
    [...value].length <= HOLDINGS_NOTE_MAX_CHARS &&
    utf8.encode(value).length <= HOLDINGS_NOTE_MAX_UTF8_BYTES &&
    !/(?!\n)\p{C}/u.test(value)
  );
}

export function isSignedNoteCarrier(value: unknown): value is SignedNoteCarrier {
  if (!exact(value, ["protected", "payload", "signature"])) return false;
  if (
    typeof value.protected !== "string" ||
    !B64URL.test(value.protected) ||
    typeof value.payload !== "string" ||
    !B64URL.test(value.payload) ||
    typeof value.signature !== "string" ||
    !B64URL.test(value.signature)
  )
    return false;
  return utf8.encode(JSON.stringify(value)).length <= HOLDINGS_NOTE_MAX_CARRIER_BYTES;
}

export function holdingsNotesQueryRequest(value: unknown): value is HoldingsNotesQueryRequest {
  if (!exact(value, ["contractVersion", "snapshotIds"]) || value.contractVersion !== CONTRACT)
    return false;
  const ids = value.snapshotIds;
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > HOLDINGS_NOTES_MAX_QUERY_IDS)
    return false;
  const seen = new Set<string>();
  for (const id of ids) {
    if (!identifier(id) || seen.has(id)) return false;
    seen.add(id);
  }
  return true;
}

export function holdingsNoteWriteRequest(value: unknown): value is HoldingsNoteWriteRequest {
  if (
    !exact(value, ["contractVersion", "profile", "noteCarrier"]) ||
    value.contractVersion !== CONTRACT ||
    value.profile !== HOLDINGS_NOTE_PROFILE
  )
    return false;
  return value.noteCarrier === null || isSignedNoteCarrier(value.noteCarrier);
}

function validNoteSourceEnvelope(
  value: Record<string, unknown>,
  expected: { sourceId: string; vaultId?: string; resourceRef?: Source["resourceRef"] },
): boolean {
  return (
    value.contractVersion === CONTRACT &&
    identifier(value.vaultId) &&
    (expected.vaultId === undefined || value.vaultId === expected.vaultId) &&
    identifier(value.sourceId) &&
    value.sourceId === expected.sourceId &&
    exact(value.resourceRef, ["kind", "sourceService", "resourceId", "incarnation"]) &&
    value.resourceRef.kind === "holdings" &&
    value.resourceRef.sourceService === "portfolio" &&
    identifier(value.resourceRef.resourceId) &&
    value.resourceRef.resourceId === expected.sourceId &&
    identifier(value.resourceRef.incarnation) &&
    (!expected.resourceRef ||
      sameRef(value.resourceRef as Source["resourceRef"], expected.resourceRef))
  );
}

export function parseHoldingsNotesList(
  value: unknown,
  expected: {
    sourceId: string;
    vaultId?: string;
    resourceRef?: Source["resourceRef"];
    snapshotIds?: string[];
  },
): HoldingsNotesListResponse {
  if (
    !exact(value, ["contractVersion", "profile", "vaultId", "sourceId", "resourceRef", "items"]) ||
    value.profile !== HOLDINGS_NOTES_LIST_PROFILE ||
    !validNoteSourceEnvelope(value, expected) ||
    !Array.isArray(value.items) ||
    value.items.length > HOLDINGS_NOTES_MAX_QUERY_IDS
  )
    throw new Error("invalid_response");

  const expectedOrder = expected.snapshotIds
    ? new Map(expected.snapshotIds.map((id, index) => [id, index]))
    : null;
  let lastOrder = -1;
  const seen = new Set<string>();
  const items: HoldingsNoteItem[] = [];

  for (const item of value.items) {
    if (
      !exact(item, ["snapshotId", "revision", "sourceEpoch", "noteCarrier", "updatedAt"]) ||
      !identifier(item.snapshotId) ||
      seen.has(item.snapshotId) ||
      !positive(item.revision) ||
      !positive(item.sourceEpoch) ||
      !isSignedNoteCarrier(item.noteCarrier) ||
      !validUtcIso(item.updatedAt)
    )
      throw new Error("invalid_response");
    if (expectedOrder) {
      const order = expectedOrder.get(item.snapshotId);
      if (order === undefined || order <= lastOrder) throw new Error("invalid_response");
      lastOrder = order;
    }
    seen.add(item.snapshotId);
    items.push(item as HoldingsNoteItem);
  }

  return value as HoldingsNotesListResponse;
}

export function parseHoldingsNoteResponse(
  value: unknown,
  expected: {
    sourceId: string;
    snapshotId: string;
    vaultId?: string;
    resourceRef?: Source["resourceRef"];
  },
): HoldingsNoteResponse {
  if (
    !exact(value, [
      "contractVersion",
      "profile",
      "vaultId",
      "sourceId",
      "resourceRef",
      "snapshotId",
      "revision",
      "sourceEpoch",
      "noteCarrier",
      "updatedAt",
    ]) ||
    value.profile !== HOLDINGS_NOTE_PROFILE ||
    !validNoteSourceEnvelope(value, expected) ||
    !identifier(value.snapshotId) ||
    value.snapshotId !== expected.snapshotId ||
    !positive(value.revision) ||
    !positive(value.sourceEpoch)
  )
    throw new Error("invalid_response");

  if (value.noteCarrier === null) {
    if (value.updatedAt !== null) throw new Error("invalid_response");
  } else if (!isSignedNoteCarrier(value.noteCarrier) || !validUtcIso(value.updatedAt)) {
    throw new Error("invalid_response");
  }

  return value as HoldingsNoteResponse;
}
