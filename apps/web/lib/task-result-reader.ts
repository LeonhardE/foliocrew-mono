import type { HoldingsWorkspace } from "@/components/useHoldingsWorkspace";
import type { DisplayLru } from "./workspace-cache";
import type { ResultContent } from "./encrypted-types";
export type ResultRow = {
  kind: "persistent" | "byok" | "local_import";
  metadata: Record<string, any>;
  triggerKind: "manual" | "scheduled" | "legacy_unknown" | "manual_local_import";
  provider?: "muse" | "chatgpt" | "claude" | "gemini";
  executionRoute?: "mcp" | "api_key" | "platform_trial" | null;
  modelId?: string | null;
};
export type ResultDetail = {
  row: ResultRow;
  content: ResultContent;
  version: string;
};
type J = Record<string, any>;
export const RESULT_CONTRACT = "folioview.agent-workspace.v2.0";
const ALL_PROVIDERS = ["muse", "chatgpt", "claude", "gemini"];
const fields = (v: any, k: string[]) =>
  v &&
  typeof v === "object" &&
  !Array.isArray(v) &&
  Object.keys(v).length === k.length &&
  k.every((x) => Object.hasOwn(v, x));
const id = (v: any) => typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(v);
export function persistentResultMetadata(v: any) {
  if (
    !fields(v, [
      "resultId",
      "taskId",
      "runId",
      "connectionId",
      "receivedAt",
      "stateVersion",
      "read",
      "starred",
      "archived",
    ]) ||
    !["resultId", "taskId", "runId", "connectionId"].every((k) => id(v[k])) ||
    !["receivedAt", "stateVersion"].every((k) => Number.isSafeInteger(v[k]) && v[k] >= 0) ||
    !["read", "starred", "archived"].every((k) => typeof v[k] === "boolean")
  )
    throw Error("invalid_response");
  return v as J;
}
export function byokResultMetadata(v: any) {
  if (
    !fields(v, [
      "resultId",
      "taskId",
      "runId",
      "connectionId",
      "provider",
      "executionRoute",
      "modelId",
      "triggerKind",
      "receivedAt",
      "stateVersion",
      "read",
      "starred",
      "archived",
    ]) ||
    !["resultId", "taskId"].every((k) => id(v[k])) ||
    v.runId !== null ||
    v.connectionId !== null ||
    typeof v.provider !== "string" ||
    !ALL_PROVIDERS.includes(v.provider) ||
    typeof v.executionRoute !== "string" ||
    !["api_key", "platform_trial"].includes(v.executionRoute) ||
    typeof v.modelId !== "string" ||
    v.modelId.length < 1 ||
    v.modelId.length > 128 ||
    typeof v.triggerKind !== "string" ||
    !["manual", "scheduled"].includes(v.triggerKind) ||
    !["receivedAt", "stateVersion"].every((k) => Number.isSafeInteger(v[k]) && v[k] >= 0) ||
    !["read", "starred", "archived"].every((k) => typeof v[k] === "boolean")
  )
    throw Error("invalid_response");
  return v as J;
}
export function localImportResultMetadata(v: any) {
  if (
    !fields(v, [
      "resultId",
      "taskId",
      "runId",
      "connectionId",
      "provider",
      "triggerKind",
      "receivedAt",
      "stateVersion",
      "read",
      "starred",
      "archived",
    ]) ||
    !["resultId", "taskId"].every((k) => id(v[k])) ||
    v.runId !== null ||
    v.connectionId !== null ||
    v.provider !== "chatgpt" ||
    v.triggerKind !== "manual_local_import" ||
    !["receivedAt", "stateVersion"].every((k) => Number.isSafeInteger(v[k]) && v[k] >= 0) ||
    !["read", "starred", "archived"].every((k) => typeof v[k] === "boolean")
  )
    throw Error("invalid_response");
  return v as J;
}
export function resultPage(body: J) {
  if (
    !fields(body, ["contractVersion", "profile", "items", "nextCursor"]) ||
    body.contractVersion !== RESULT_CONTRACT ||
    body.profile !== "folioview.persistent-content.v1" ||
    !Array.isArray(body.items) ||
    body.items.length > 20 ||
    (body.nextCursor !== null &&
      (typeof body.nextCursor !== "string" ||
        !/^pidx_[a-f0-9]{64}:[0-9]{1,2}$/.test(body.nextCursor)))
  )
    throw Error("invalid_response");
  return {
    items: body.items.map(
      (m: any) =>
        ({
          kind: "persistent",
          metadata: persistentResultMetadata(m),
          triggerKind: "legacy_unknown",
        }) as ResultRow,
    ),
    nextCursor: body.nextCursor as string | null,
  };
}
export const resultKey = (r: ResultRow) => `${r.kind}:${r.metadata.resultId}`;
export function immutableMetadata(meta: J) {
  return Object.fromEntries(
    Object.keys(meta)
      .filter((k) => !["read", "starred", "archived", "stateVersion"].includes(k))
      .sort()
      .map((k) => [k, meta[k]]),
  );
}
export function resultRecordPath(vault: string, result: string) {
  if (!id(vault) || !id(result)) throw Error("invalid_response");
  return `/api/v2/persistent-results/${vault}/${result}`;
}
export function byokResultRecordPath(vault: string, task: string, result: string) {
  if (!id(vault) || !id(task) || !id(result)) throw Error("invalid_response");
  return `/api/v3/task-center/${vault}/tasks/${task}/byok-results/${result}`;
}
export function localImportRecordPath(vault: string, task: string, result: string) {
  if (!id(vault) || !id(task) || !id(result)) throw Error("invalid_response");
  return `/api/v3/task-center/${vault}/tasks/${task}/local-report-imports/${result}`;
}
export async function readTaskResult({
  row,
  workspace,
  api,
  cache,
  scope,
  assert,
  fresh = true,
}: {
  row: ResultRow;
  workspace: HoldingsWorkspace;
  api: (path: string, options?: any) => Promise<J>;
  cache: DisplayLru<unknown>;
  scope: string;
  assert: () => void;
  fresh?: boolean;
}): Promise<ResultDetail> {
  const key = `task-results:${scope}:${resultKey(row)}`;
  const cached = cache.get(key) as
    { scope: string; version: string; detail: ResultDetail } | undefined;
  if (
    !fresh &&
    cached?.scope === scope &&
    JSON.stringify(immutableMetadata(row.metadata)) ===
      JSON.stringify(immutableMetadata(cached.detail.row.metadata))
  ) {
    assert();
    return { ...cached.detail, row: { ...cached.detail.row, metadata: row.metadata } };
  }
  const vaultId = workspace.vault!.vaultId;
  if (row.kind === "byok") {
    const raw = await api(
      byokResultRecordPath(vaultId, row.metadata.taskId, row.metadata.resultId),
    );
    assert();
    const meta = byokResultMetadata(raw.metadata);
    if (meta.resultId !== row.metadata.resultId || meta.taskId !== row.metadata.taskId)
      throw Error("invalid_response");
    const version = JSON.stringify([
      immutableMetadata(meta),
      raw.envelope,
      raw.context,
      raw.receipt,
    ]);
    const content =
      cached?.scope === scope && cached.version === version
        ? cached.detail.content
        : await workspace.openByokResult({ record: raw, resultId: meta.resultId });
    assert();
    const detail: ResultDetail = {
      row: {
        ...row,
        metadata: meta,
        provider: meta.provider,
        executionRoute: meta.executionRoute,
        modelId: meta.modelId,
      },
      content,
      version,
    };
    cache.set(key, { scope, version, detail });
    assert();
    return detail;
  }
  if (row.kind === "local_import") {
    const raw = await api(
      localImportRecordPath(vaultId, row.metadata.taskId, row.metadata.resultId),
    );
    assert();
    const meta = localImportResultMetadata(raw.metadata);
    if (meta.resultId !== row.metadata.resultId || meta.taskId !== row.metadata.taskId)
      throw Error("invalid_response");
    const version = JSON.stringify([
      immutableMetadata(meta),
      raw.envelope,
      raw.attribution,
      raw.receipt,
    ]);
    const content =
      cached?.scope === scope && cached.version === version
        ? cached.detail.content
        : await workspace.openLocalReportImportResult({ record: raw, resultId: meta.resultId });
    assert();
    const detail: ResultDetail = {
      row: { ...row, metadata: meta, provider: "chatgpt", triggerKind: "manual_local_import" },
      content,
      version,
    };
    cache.set(key, { scope, version, detail });
    assert();
    return detail;
  }
  const raw = await api(resultRecordPath(vaultId, row.metadata.resultId));
  assert();
  const meta = persistentResultMetadata(raw.metadata);
  if (
    meta.resultId !== row.metadata.resultId ||
    meta.taskId !== row.metadata.taskId ||
    meta.connectionId !== row.metadata.connectionId ||
    meta.runId !== row.metadata.runId
  )
    throw Error("invalid_response");
  const version = JSON.stringify([
    immutableMetadata(meta),
    raw.envelope,
    raw.manifest,
    raw.manifestFingerprint,
    raw.identity,
    raw.binding,
    raw.receipt,
  ]);
  const content =
    cached?.scope === scope && cached.version === version
      ? cached.detail.content
      : await workspace.openPersistentResult({ record: raw, resultId: meta.resultId });
  assert();
  const detail = { row: { ...row, metadata: meta }, content, version };
  cache.set(key, { scope, version, detail });
  assert();
  return detail;
}
export function stateReceipt(row: ResultRow, changes: J, response: J) {
  const meta = persistentResultMetadata(response);
  if (
    JSON.stringify(immutableMetadata(meta)) !== JSON.stringify(immutableMetadata(row.metadata)) ||
    meta.stateVersion !== row.metadata.stateVersion + 1 ||
    !["read", "starred", "archived"].every(
      (k) => meta[k] === (k in changes ? changes[k] : row.metadata[k]),
    )
  )
    throw Error("invalid_response");
  return { ...row, metadata: meta };
}
