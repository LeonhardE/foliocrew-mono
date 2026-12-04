export const TRANSPORT_HISTORY_FORMAT = "folioview.reference-history.transport.v1";

const CONTRACT_VERSION = "folioview.agent-workspace.v2.0";
const MAX_REGISTRY_BYTES = 131_072;
const MAX_STORED_DOCUMENT_BYTES = 786_432;
const MAX_EXPANDED_HISTORY_BYTES = 4_198_400;
const MAX_BUNDLES = 32;
const MAX_ENTRIES = 64;
const MAX_REFERENCES = MAX_BUNDLES * MAX_ENTRIES;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const encoder = new TextEncoder();

type SignedObject = {
  protected: string;
  payload: string;
  signature: string;
};

export type TransportRegistryHistory = {
  format: typeof TRANSPORT_HISTORY_FORMAT;
  certificates: SignedObject[];
  bundles: {
    bundle: Record<string, unknown>;
    entries: [number, boolean][];
  }[];
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null || Object.getPrototypeOf(proto) === null;
}

function hasExactKeys(
  value: Record<string, unknown>,
  expectedSortedKeys: readonly string[],
): boolean {
  const keys = Object.keys(value).sort();
  return (
    keys.length === expectedSortedKeys.length &&
    keys.every((key, index) => key === expectedSortedKeys[index])
  );
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("malformed_request");
    return Object.is(value, -0) ? "0" : JSON.stringify(value);
  }
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  if (isPlainRecord(value)) {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  }
  throw new Error("malformed_request");
}

function utf8Bytes(value: unknown): number {
  return encoder.encode(canonicalJson(value)).byteLength;
}

function parseSignedObject(value: unknown): SignedObject | null {
  if (!isPlainRecord(value) || !hasExactKeys(value, ["payload", "protected", "signature"])) {
    return null;
  }
  const { protected: prot, payload, signature } = value;
  if (
    typeof prot !== "string" ||
    prot.length < 1 ||
    prot.length > 1024 ||
    !BASE64URL.test(prot) ||
    typeof payload !== "string" ||
    payload.length < 1 ||
    payload.length > 699_051 ||
    !BASE64URL.test(payload) ||
    typeof signature !== "string" ||
    signature.length !== 86 ||
    !BASE64URL.test(signature)
  ) {
    return null;
  }
  return { protected: prot, payload, signature };
}

function cloneJson<T>(value: T): T {
  return JSON.parse(canonicalJson(value)) as T;
}

function validateAndCount(value: unknown): TransportRegistryHistory {
  if (
    !isPlainRecord(value) ||
    !hasExactKeys(value, ["bundles", "certificates", "format"]) ||
    value.format !== TRANSPORT_HISTORY_FORMAT
  ) {
    throw new Error("malformed_request");
  }
  if (utf8Bytes(value) > MAX_STORED_DOCUMENT_BYTES) {
    throw new Error("payload_too_large");
  }
  const { certificates, bundles } = value;
  if (
    !Array.isArray(certificates) ||
    certificates.length < 1 ||
    certificates.length > MAX_REFERENCES ||
    !Array.isArray(bundles) ||
    bundles.length < 1 ||
    bundles.length > MAX_BUNDLES
  ) {
    throw new Error("malformed_request");
  }
  const certSizes: number[] = [];
  const seenCerts = new Set<string>();
  for (const item of certificates) {
    const signed = parseSignedObject(item);
    if (!signed) throw new Error("malformed_request");
    const key = `${signed.protected}.${signed.payload}.${signed.signature}`;
    if (seenCerts.has(key)) throw new Error("malformed_request");
    seenCerts.add(key);
    certSizes.push(utf8Bytes(signed));
  }

  const used = new Set<number>();
  let expandedSize = 2;
  let totalReferences = 0;
  for (let bundleIndex = 0; bundleIndex < bundles.length; bundleIndex++) {
    const item = bundles[bundleIndex];
    if (!isPlainRecord(item) || !hasExactKeys(item, ["bundle", "entries"])) {
      throw new Error("malformed_request");
    }
    const { bundle: template, entries } = item;
    if (
      !isPlainRecord(template) ||
      Object.hasOwn(template, "entries") ||
      template.contractVersion !== CONTRACT_VERSION ||
      !parseSignedObject(template.checkpoint) ||
      !Array.isArray(entries) ||
      entries.length < 1 ||
      entries.length > MAX_ENTRIES
    ) {
      throw new Error("malformed_request");
    }
    totalReferences += entries.length;
    if (totalReferences > MAX_REFERENCES) {
      throw new Error("malformed_request");
    }
    let entriesSize = 2 + entries.length - 1;
    for (const pair of entries) {
      if (!Array.isArray(pair) || pair.length !== 2) {
        throw new Error("malformed_request");
      }
      const [reference, active] = pair;
      if (
        !Number.isSafeInteger(reference) ||
        reference < 0 ||
        reference >= certificates.length ||
        typeof active !== "boolean"
      ) {
        throw new Error("malformed_request");
      }
      if (!used.has(reference)) {
        if (reference !== used.size) throw new Error("malformed_request");
        used.add(reference);
      }
      const entryShellBytes = utf8Bytes({ certificate: {}, active });
      entriesSize += entryShellBytes - 2 + certSizes[reference];
    }
    const bundleBytes = utf8Bytes({ ...template, entries: [] }) - 2 + entriesSize;
    if (bundleBytes > MAX_REGISTRY_BYTES) {
      throw new Error("payload_too_large");
    }
    expandedSize += bundleBytes + (bundleIndex > 0 ? 1 : 0);
    if (expandedSize > MAX_EXPANDED_HISTORY_BYTES) {
      throw new Error("payload_too_large");
    }
  }
  if (used.size !== certificates.length) {
    throw new Error("malformed_request");
  }
  return value as TransportRegistryHistory;
}

export function isTransportHistory(value: unknown): value is TransportRegistryHistory {
  return isPlainRecord(value) && value.format === TRANSPORT_HISTORY_FORMAT;
}

export function validTransportHistory(value: unknown): boolean {
  try {
    validateAndCount(value);
    return true;
  } catch {
    return false;
  }
}

export function decodeTransportHistory<T = Record<string, unknown>>(value: T[] | unknown): T[] {
  if (Array.isArray(value)) return value as T[];
  const checked = validateAndCount(value);
  return checked.bundles.map((bundle) => ({
    ...cloneJson(bundle.bundle),
    entries: bundle.entries.map(([reference, active]) => ({
      certificate: { ...checked.certificates[reference] },
      active,
    })),
  })) as T[];
}
