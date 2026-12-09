"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { LoadingIndicator, InlineError } from "./WorkspaceFeedback";
import { useHoldingsWorkspace, type HoldingsWorkspace } from "@/components/useHoldingsWorkspace";
import { asFacts, factsContent, formatFixedAmount, type SavedHoldings } from "@/lib/holdings-facts";
import HoldingsEditor, { CashEditor } from "./HoldingsEditor";
import HoldingsValuation from "./HoldingsValuation";
import styles from "./ResourcesPanel.module.css";
import ResourceLibrary, { type UserListSync } from "./ResourceLibrary";
import type { ResourceSelection } from "@/lib/resource-library";
import { PasskeyHelp } from "./PasskeyHelp";
import { useDisplayNames, type DisplayNamesModel } from "./useDisplayNames";
import { HoldingsSourceBar } from "./HoldingsSourceBar";
import type { WatchlistModel } from "./useWatchlist";
import type { ResourceLibraryModel } from "./useResourceLibrary";
import { workspaceHoldingsPublication } from "@/lib/holdings-publication";

const GUIDE =
  "https://help.wealthsimple.com/hc/en-ca/articles/35654428540571-Request-a-custom-statement";
function storedContentMissing(model: HoldingsWorkspace) {
  return (
    !model.newSource &&
    (model.sources ?? []).length > 0 &&
    !model.content &&
    (!model.sourceMetadata || model.sourceMetadata.snapshotId !== null)
  );
}
function amount(value: string) {
  const [whole, decimal] = value.split(".");
  return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${decimal ? `.${decimal}` : ""}`;
}
function Holdings({
  content,
  onEdit,
}: {
  content: SavedHoldings;
  onEdit?: (accountId: string, assetId: string) => void;
}) {
  const t = useTranslations("resources");
  const data = useMemo(() => asFacts(content), [content]);
  const showReported =
    (!factsContent(content) || content.data.editKind === "import") &&
    data.data.accounts.some((a) => a.positions.some((p) => p.reportedValues?.marketValue));
  return (
    <div className={styles.holdings}>
      {data.data.accounts.map((account) => (
        <section className={styles.account} key={account.accountId}>
          <h3>{account.displayName}</h3>
          <div className={styles.balances}>
            {account.balances.map((balance) => (
              <span key={balance.currency}>
                {t("reportedCash", { currency: balance.currency })}:{" "}
                <strong>
                  {balance.cashBalance === null
                    ? t("unknown")
                    : formatFixedAmount(balance.cashBalance, balance.currency === "JPY" ? 0 : 2)}
                </strong>
              </span>
            ))}
          </div>
          {account.positions.length ? (
            <div
              className={styles.tableScroll}
              tabIndex={0}
              role="region"
              aria-label={t("holdingsTable")}
            >
              <table className={styles.table} data-compact={!showReported}>
                <thead>
                  <tr>
                    <th>{t("security")}</th>
                    <th>{t("quantity")}</th>
                    <th>{t("currency")}</th>
                    <th>{t("editing.unitCost")}</th>
                    {showReported && <th>{t("marketValue")}</th>}
                    {onEdit && (
                      <th>
                        <span className="sr-only">{t("editing.edit")}</span>
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {account.positions.map((position) => (
                    <tr key={position.assetId}>
                      <td>
                        <strong>{position.instrument.symbol ?? t("unknownSymbol")}</strong>
                        <small>{position.name}</small>
                      </td>
                      <td className={styles.number}>{amount(position.quantity)}</td>
                      <td>{position.instrument.currency}</td>
                      <td className={styles.number}>
                        {position.unitCost
                          ? formatFixedAmount(position.unitCost.amount, 2)
                          : t("unknown")}
                      </td>
                      {showReported && (
                        <td className={styles.number}>
                          {position.reportedValues?.marketValue
                            ? `${position.reportedValues.marketValue.currency} ${formatFixedAmount(position.reportedValues.marketValue.amount, position.reportedValues.marketValue.currency === "JPY" ? 0 : 2)}`
                            : t("unknown")}
                        </td>
                      )}
                      {onEdit && (
                        <td>
                          <button
                            type="button"
                            className={styles.rowEdit}
                            onClick={() => onEdit(account.accountId, position.assetId)}
                            aria-label={t("editing.editPosition", {
                              symbol: position.instrument.symbol ?? position.name ?? "—",
                            })}
                          >
                            {t("editing.edit")}
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className={styles.note}>{t("noSupportedPositions")}</p>
          )}
        </section>
      ))}
      {content.data.excludedAssets.length > 0 && (
        <p className={styles.warning}>
          {t("excludedSummary", { count: content.data.excludedAssets.length })}
        </p>
      )}
      {data.data.accounts.some((a) => a.balances.length > 0) && (
        <details className={styles.reviewNotes}>
          <summary>{t("editing.cashInfo")}</summary>
          <p className={styles.note}>{t("cashHelp")}</p>
        </details>
      )}
    </div>
  );
}
export function SourceManagement({ model }: { model: HoldingsWorkspace }) {
  const t = useTranslations("resources");
  const sources = model.sources ?? [];
  const busy = Boolean(model.busy);
  const metadata = model.sourceMetadata;
  const blocked =
    busy ||
    Boolean(model.hasPending || model.sourceMutation || model.sourceCreationId) ||
    !model.canWriteState;
  const selected = model.selectedSourceId ?? sources.at(-1)?.resourceRef.resourceId ?? "";
  if (!sources.length && !model.newSource && !model.sourceCreationId && !model.sourceMutation)
    return null;
  return (
    <section className={styles.sourceManagement} aria-labelledby="holdings-management-title">
      <h3 id="holdings-management-title">{t("lifecycle.title")}</h3>
      {model.newSource ? (
        <p role="status">{t("lifecycle.newHelp")}</p>
      ) : (
        metadata && <p role="status">{t(`lifecycle.states.${metadata.state}`)}</p>
      )}
      {metadata?.state === "active" &&
        metadata.snapshotId &&
        metadata.snapshotSourceEpoch !== null &&
        metadata.snapshotSourceEpoch < metadata.source.sourceEpoch && (
          <p className={styles.warning}>{t("lifecycle.historical")}</p>
        )}
      {model.sourceCreationId && (
        <div className={styles.warning} role="status">
          <p>{t("lifecycle.creationPending")}</p>
          <button
            type="button"
            className={styles.secondary}
            disabled={busy}
            onClick={() => void model.resumeSourceCreation()}
          >
            {t("lifecycle.resumeCreation")}
          </button>
          <p>{t("lifecycle.discardCreationHelp")}</p>
          <button
            type="button"
            className={styles.secondary}
            disabled={busy}
            onClick={() => void model.discardSourceCreation()}
          >
            {t("lifecycle.discardCreation")}
          </button>
        </div>
      )}
      {model.sourceMutation ? (
        <div className={styles.warning} role="status">
          <p>{t(model.staleSourceMutation ? "lifecycle.staleHelp" : "lifecycle.pendingHelp")}</p>
          <button
            type="button"
            className={styles.secondary}
            disabled={busy}
            onClick={() =>
              void (model.staleSourceMutation
                ? model.discardStaleSourceChange()
                : model.resumeSourceChange())
            }
          >
            {t(model.staleSourceMutation ? "lifecycle.discardStale" : "lifecycle.resume")}
          </button>
        </div>
      ) : model.sourceReview ? (
        <fieldset className={styles.sourceReview}>
          <legend>{t(`lifecycle.confirm.${model.sourceReview.action}`)}</legend>
          <p>{t(`lifecycle.effects.${model.sourceReview.action}`)}</p>
          <p>{t("lifecycle.copies")}</p>
          {model.preview && (
            <p>
              {t(
                model.sourceReview.action === "fence"
                  ? "lifecycle.previewKept"
                  : "lifecycle.previewClosed",
              )}
            </p>
          )}
          <div className={styles.sourceActions}>
            <button
              type="button"
              className={styles.secondary}
              disabled={busy}
              onClick={model.cancelSourceReview}
            >
              {t("lifecycle.cancel")}
            </button>
            <button
              type="button"
              className={`${styles.secondary} ${styles.danger}`}
              disabled={busy}
              onClick={() => void model.confirmSourceChange()}
            >
              {t(`lifecycle.confirmButton.${model.sourceReview.action}`)}
            </button>
          </div>
        </fieldset>
      ) : (
        metadata &&
        !model.newSource && (
          <details>
            <summary>{t("lifecycle.settings")}</summary>
            <div className={styles.sourceActions}>
              <button
                type="button"
                className={styles.secondary}
                disabled={blocked || metadata.state !== "active"}
                onClick={() => void model.reviewSourceChange("fence")}
              >
                {t("lifecycle.actions.fence")}
              </button>
              <button
                type="button"
                className={styles.secondary}
                disabled={blocked || metadata.state !== "active"}
                onClick={() => void model.reviewSourceChange("disconnect")}
              >
                {t("lifecycle.actions.disconnect")}
              </button>
              <button
                type="button"
                className={`${styles.secondary} ${styles.danger}`}
                disabled={blocked || !["active", "disconnected"].includes(metadata.state)}
                onClick={() => void model.reviewSourceChange("delete")}
              >
                {t("lifecycle.actions.delete")}
              </button>
            </div>
          </details>
        )
      )}
      {!metadata &&
        !model.newSource &&
        !model.sourceMutation &&
        !model.sourceCreationId &&
        sources.length > 0 && (
          <div role="status">
            <p>{t("lifecycle.unknown")}</p>
            {sources.find((source) => source.resourceRef.resourceId === selected)?.sourceEpoch ===
              1 && (
              <button
                type="button"
                className={styles.secondary}
                disabled={blocked}
                onClick={() => void model.initializeHoldingsSource()}
              >
                {t("lifecycle.initialize")}
              </button>
            )}
          </div>
        )}
      {sources.length >= 10 && <p className={styles.note}>{t("lifecycle.limit")}</p>}
    </section>
  );
}
function Workspace({
  model,
  names,
  library,
  onCreateTask,
  onOpenHistory,
  onRequestCatalogue,
  holdingsSyncStatus,
  onRetryHoldingsSync,
  active = true,
}: {
  model: HoldingsWorkspace;
  names: DisplayNamesModel;
  library: ResourceLibraryModel;
  onCreateTask?: (selection: ResourceSelection) => void;
  onOpenHistory?: () => void;
  onRequestCatalogue?: () => void;
  holdingsSyncStatus?: ResourcesProps["holdingsSyncStatus"];
  onRetryHoldingsSync?: () => void;
  active?: boolean;
}) {
  const t = useTranslations("resources");
  const file = useRef<HTMLInputElement>(null);
  const valuationVisited = useRef(active);
  if (active) valuationVisited.current = true;
  const [importOpen, setImportOpen] = useState(false),
    [dragging, setDragging] = useState(false),
    [dropError, setDropError] = useState(""),
    [importName, setImportName] = useState(""),
    [editNote, setEditNote] = useState("");
  const [editing, setEditing] = useState<
    | {
        kind: "position";
        accountId: string | null;
        assetId: string | null;
        snapshotId: string | null;
        scope: string;
      }
    | {
        kind: "cash";
        accountId: string | null;
        snapshotId: string | null;
        scope: string;
      }
    | null
  >(null);
  const busy = Boolean(model.busy);
  const hiddenHistory =
    model.sourceMetadata?.state === "deleted" || model.sourceMutation?.action === "delete";
  const preview = hiddenHistory ? null : model.preview;
  useEffect(() => {
    if (!preview) setEditNote("");
  }, [preview]);
  const missingStoredContent = storedContentMissing(model);
  const canImport =
    model.authenticated &&
    model.configured &&
    model.phase === "unlocked" &&
    !model.needsDeviceApproval &&
    model.canWriteState &&
    !busy &&
    !model.hasPending &&
    !model.sourceMutation &&
    !model.sourceCreationId &&
    !missingStoredContent &&
    (!model.preview || model.preview.intent === "import") &&
    (model.newSource ||
      (model.sources ?? []).length === 0 ||
      model.sourceMetadata?.state === "active");
  const importVisible =
    !missingStoredContent &&
    (importOpen || !model.content || Boolean(model.preview) || model.newSource) &&
    !["edit", "manual"].includes(model.preview?.intent ?? "");
  const errorKey = `errors.${model.error}`;
  const choose = (files: FileList | null) => {
    setDragging(false);
    setDropError("");
    if (!canImport || !files?.length) return;
    if (files.length !== 1) {
      setDropError("multipleFiles");
      return;
    }
    void model.importFile(files[0]);
  };
  const savePreview = () =>
    model.save(
      importName.trim()
        ? async (source) => {
            if (!(await names.rename(source.resourceRef, importName.trim(), true)))
              throw Error("display_name_pending");
          }
        : undefined,
      editNote,
    );
  return (
    <>
      {model.phase !== "unlocked" && (
        <div className={styles.vault}>
          <div>
            <h2>{t("vaultTitle")}</h2>
            <p>{t("vaultHelp")}</p>
          </div>
        </div>
      )}
      {!model.configured ? (
        <p className={styles.warning} role="status">
          {t("notConfigured")}
        </p>
      ) : !model.authenticated ? (
        <div className={styles.start}>
          <p>{t("signInHelp")}</p>
          <button
            className={styles.primary}
            type="button"
            disabled={model.authStatus !== "anonymous" && model.authStatus !== "error"}
            onClick={() => void model.signIn()}
          >
            {t("signIn")}
          </button>
        </div>
      ) : model.phase === "checking" || model.busy === "loading" ? (
        <LoadingIndicator busy label={t("loading")} />
      ) : ["archive-pending", "archive-deleted"].includes(model.phase) ||
        model.vault?.archive === null ? (
        <div className={styles.start} role="status">
          <p>{t("archiveUnavailable")}</p>
          <a href="/settings">{t("archiveSettings")}</a>
        </div>
      ) : model.phase === "needs-vault" ? (
        <div className={styles.start}>
          <p>{t("createHelp")}</p>
          <PasskeyHelp workspace={model} mode="create" />
          <button
            className={styles.primary}
            type="button"
            disabled={Boolean(busy || model.needsDeviceApproval)}
            onClick={() => void model.create()}
          >
            {t(model.busy === "creating" ? "creating" : "create")}
          </button>
          <p className={styles.note}>{t("passkeyHelp")}</p>
        </div>
      ) : model.phase === "renewal-only" ? (
        <div className={styles.start} role="status">
          <p>{t("renewalOnly")}</p>
        </div>
      ) : model.phase === "locked" || model.needsDeviceApproval ? (
        <div className={styles.start}>
          <p>{t("unlockHelp")}</p>
          <PasskeyHelp workspace={model} />
          <button
            className={styles.primary}
            type="button"
            disabled={Boolean(busy || model.needsDeviceApproval)}
            onClick={() => void model.unlock()}
          >
            {t(model.busy === "unlocking" ? "unlocking" : "unlock")}
          </button>
        </div>
      ) : (
        <>
          <HoldingsSourceBar
            model={model}
            names={names}
            library={library}
            onCreateTask={onCreateTask}
            onRequestCatalogue={onRequestCatalogue}
            onUpdate={() => {
              setImportOpen(true);
              requestAnimationFrame(() => file.current?.focus());
            }}
          >
            <SourceManagement model={model} />
          </HoldingsSourceBar>
          {!preview && (
            <div className={styles.sourceActions}>
              <button
                type="button"
                className={styles.secondary}
                disabled={!canImport}
                onClick={() =>
                  setEditing({
                    kind: "position",
                    accountId: null,
                    assetId: null,
                    snapshotId: model.content?.data.snapshotId ?? null,
                    scope: model.editScope,
                  })
                }
              >
                {t("editing.addPosition")}
              </button>
              <button
                type="button"
                className={styles.secondary}
                disabled={!canImport}
                onClick={() =>
                  setEditing({
                    kind: "cash",
                    accountId: null,
                    snapshotId: model.content?.data.snapshotId ?? null,
                    scope: model.editScope,
                  })
                }
              >
                {t("editing.updateCash")}
              </button>
              {onOpenHistory && !model.newSource && (model.sources ?? []).length > 0 && (
                <button
                  type="button"
                  className={styles.secondary}
                  disabled={busy}
                  onClick={onOpenHistory}
                >
                  {t("history.openButton")}
                </button>
              )}
            </div>
          )}
          {editing?.kind === "position" && (
            <HoldingsEditor model={model} editing={editing} onClose={() => setEditing(null)} />
          )}
          {editing?.kind === "cash" && (
            <CashEditor model={model} editing={editing} onClose={() => setEditing(null)} />
          )}
          {importVisible && (
            <div className={styles.importFlow}>
              <ol className={styles.importSteps} aria-label={t("manage.importSteps")}>
                {["choose", "review", "save"].map((step, index) => (
                  <li
                    key={step}
                    data-current={index === (model.busy === "saving" ? 2 : preview ? 1 : 0)}
                  >
                    {t(`manage.steps.${step}`)}
                  </li>
                ))}
              </ol>
              <div
                className={styles.upload}
                data-dragging={dragging}
                aria-label={t("manage.dropZone")}
                onDragOver={(event) => {
                  event.preventDefault();
                  event.dataTransfer.dropEffect = canImport ? "copy" : "none";
                  setDragging(canImport);
                }}
                onDragLeave={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget as Node | null))
                    setDragging(false);
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  choose(event.dataTransfer.files);
                }}
              >
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  aria-hidden="true"
                >
                  <path d="M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5" />
                </svg>
                <h3>{t("chooseTitle")}</h3>
                <p>{t("manage.dropHelp")}</p>
                <input
                  ref={file}
                  className="sr-only"
                  type="file"
                  accept=".csv,text/csv"
                  aria-label={t("chooseFile")}
                  disabled={!canImport}
                  onChange={(event) => {
                    choose(event.target.files);
                    event.target.value = "";
                  }}
                />
                <button
                  type="button"
                  className={styles.primary}
                  disabled={!canImport}
                  onClick={() => file.current?.click()}
                >
                  {t(model.busy === "parsing" ? "parsing" : "chooseFile")}
                </button>
                <small>{t("fileLimit")}</small>
              </div>
            </div>
          )}
          {dropError && <InlineError message={t(`manage.${dropError}`)} />}
          {model.busy === "parsing" && <LoadingIndicator busy label={t("parsing")} />}
          {model.hasPending && (
            <div className={styles.warning} role="status">
              <p>{t("pendingHelp")}</p>
              <button
                className={styles.secondary}
                type="button"
                disabled={busy}
                onClick={() => void model.save()}
              >
                {t(model.busy === "saving" ? "retrying" : "retryEncrypted")}
              </button>
              {!model.discardOperationId ? (
                <button
                  className={styles.secondary}
                  type="button"
                  disabled={busy}
                  onClick={() => void model.recoverPending()}
                >
                  {t(model.busy === "recovering" ? "recovering" : "recoverOrDiscard")}
                </button>
              ) : (
                <div
                  className={styles.guideNote}
                  role="group"
                  aria-label={t("discardConfirmation")}
                >
                  <p>{t("discardHelp")}</p>
                  <div className={styles.actions}>
                    <button
                      className={styles.secondary}
                      type="button"
                      disabled={busy}
                      onClick={model.keepPending}
                    >
                      {t("keepPending")}
                    </button>
                    <button
                      className={styles.primary}
                      type="button"
                      disabled={busy}
                      onClick={() => void model.discardPending()}
                    >
                      {t("confirmDiscard")}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
          {preview && (
            <section className={styles.preview} aria-labelledby="import-preview-title">
              <div className={styles.sectionHeading}>
                <div>
                  {preview.brokerId === "wealthsimple" && (
                    <span className={styles.eyebrow}>{t("stepPreview")}</span>
                  )}
                  <h2 id="import-preview-title">
                    {t(
                      preview.intent === "edit" || preview.intent === "manual"
                        ? "editing.reviewTitle"
                        : "previewTitle",
                    )}
                  </h2>
                </div>
                <button
                  className={styles.secondary}
                  type="button"
                  disabled={
                    busy ||
                    model.hasPending ||
                    Boolean(model.sourceMutation || model.sourceCreationId) ||
                    (!model.newSource &&
                      (model.sources ?? []).length > 0 &&
                      model.sourceMetadata?.state !== "active")
                  }
                  onClick={model.discardPreview}
                >
                  {t("cancelPreview")}
                </button>
              </div>
              {preview.brokerId === "wealthsimple" && (
                <p className={styles.note}>
                  {t("reportDate", { date: preview.reportDate ?? t("unknown") })} ·{" "}
                  {t("timePrecision")}
                </p>
              )}
              {preview.importPlan && model.content && (
                <fieldset className={styles.importPlan} disabled={busy || model.hasPending}>
                  <legend>{t("editing.importMode")}</legend>
                  {(["replace", "merge"] as const).map((mode) => (
                    <label key={mode}>
                      <input
                        type="radio"
                        name="holdings-import-mode"
                        checked={preview.importPlan!.mode === mode}
                        onChange={() =>
                          model.setImportPlan(mode, false, preview.resourceContent.data.snapshotId)
                        }
                      />
                      {t(`editing.${mode}`)}
                    </label>
                  ))}
                  {preview.importPlan.protectedManualCount > 0 && (
                    <label className={styles.manualOverwrite}>
                      <input
                        type="checkbox"
                        checked={preview.importPlan.overwriteManual}
                        onChange={(e) =>
                          model.setImportPlan(
                            preview.importPlan!.mode,
                            e.target.checked,
                            preview.resourceContent.data.snapshotId,
                          )
                        }
                      />
                      {t("editing.overwriteManual", {
                        count: preview.importPlan.protectedManualCount,
                      })}
                    </label>
                  )}
                </fieldset>
              )}
              {Boolean(preview.changes?.length) && (
                <div className={styles.changeReview} aria-label={t("editing.changes")}>
                  <ul>
                    {preview.changes!.slice(0, 20).map((change, index) => (
                      <li key={index}>
                        <strong>
                          {change.entryKind === "cash"
                            ? t("editing.cashEntry", { currency: change.symbol })
                            : change.symbol}
                        </strong>
                        <span>{change.account}</span>
                        <span>{t(`editing.${change.kind}`)}</span>
                        <span>
                          {change.entryKind === "cash"
                            ? `${
                                change.before
                                  ? `${formatFixedAmount(change.before.cashBalance, change.before.currency === "JPY" ? 0 : 2)} ${change.before.currency}`
                                  : "—"
                              } → ${
                                change.after
                                  ? `${formatFixedAmount(change.after.cashBalance, change.after.currency === "JPY" ? 0 : 2)} ${change.after.currency}`
                                  : "—"
                              }`
                            : `${
                                change.before
                                  ? `${amount(change.before.quantity)} × ${change.before.unitCost !== null ? formatFixedAmount(change.before.unitCost, 2) : "—"} ${change.before.currency}`
                                  : "—"
                              } → ${
                                change.after
                                  ? `${amount(change.after.quantity)} × ${change.after.unitCost !== null ? formatFixedAmount(change.after.unitCost, 2) : "—"} ${change.after.currency}`
                                  : "—"
                              }`}
                        </span>
                      </li>
                    ))}
                  </ul>
                  {preview.changes!.length > 20 && (
                    <p>{t("editing.moreChanges", { count: preview.changes!.length - 20 })}</p>
                  )}
                </div>
              )}
              {(model.newSource || !(model.sources ?? []).length) && (
                <label className={styles.importName}>
                  {t("manage.nameOptional")}
                  <input
                    maxLength={80}
                    value={importName}
                    disabled={busy || !names.enabled}
                    onChange={(e) => setImportName(e.target.value)}
                  />
                </label>
              )}
              {preview.brokerId === "wealthsimple" && (
                <fieldset className={styles.accountChoices} disabled={busy || model.hasPending}>
                  <legend>{t("selectAccounts")}</legend>
                  {preview.accounts.map((account) => {
                    const selected = preview.selectedAccountIds.includes(account.accountId);
                    return (
                      <label key={account.accountId}>
                        <input
                          type="checkbox"
                          checked={selected}
                          disabled={selected && preview.selectedAccountIds.length === 1}
                          onChange={() =>
                            model.selectAccounts(
                              selected
                                ? preview.selectedAccountIds.filter(
                                    (id) => id !== account.accountId,
                                  )
                                : [...preview.selectedAccountIds, account.accountId],
                            )
                          }
                        />
                        <span>
                          <strong>{account.displayName}</strong>
                          <small>
                            {t("accountRows", {
                              count: account.positionCount,
                              excluded: account.excludedCount,
                            })}
                          </small>
                        </span>
                      </label>
                    );
                  })}
                </fieldset>
              )}
              {preview.brokerId === "wealthsimple" && (
                <div className={styles.summary}>
                  <div>
                    <small>{t("selectedAccounts")}</small>
                    <strong>{preview.stats.accounts}</strong>
                  </div>
                  <div>
                    <small>{t("positions")}</small>
                    <strong>{preview.stats.positions}</strong>
                  </div>
                  {Object.entries(preview.stats.totals).map(([currency, value]) => (
                    <div key={currency}>
                      <small>{t("reportedValue", { currency })}</small>
                      <strong>{formatFixedAmount(value, currency === "JPY" ? 0 : 2)}</strong>
                    </div>
                  ))}
                </div>
              )}
              {preview.brokerId === "wealthsimple" && (
                <p className={styles.note}>{t("totalsHelp")}</p>
              )}
              {preview.warnings.length > 0 && (
                <details
                  className={styles.reviewNotes}
                  open={preview.stats.excluded > 0 || preview.stats.duplicates > 0}
                >
                  <summary>{t("reviewNotes", { count: preview.warnings.length })}</summary>
                  <ul>
                    {preview.warnings.map((warning) => (
                      <li key={warning.code}>
                        {t.has(`warnings.${warning.code}`)
                          ? t(`warnings.${warning.code}`)
                          : t("warnings.generic")}
                        {warning.count > 1 ? ` (${warning.count})` : ""}
                        {warning.row ? ` · ${t("row", { row: warning.row })}` : ""}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              <Holdings content={preview.resourceContent} />
              <label className={styles.importName}>
                {t("history.noteOptionalLabel")}
                <input
                  maxLength={280}
                  value={editNote}
                  placeholder={t("history.notePlaceholder")}
                  disabled={busy || model.hasPending}
                  onChange={(e) => setEditNote(e.target.value)}
                />
              </label>
              <div className={styles.confirm}>
                <p>{t("editing.shareAfterSave")}</p>
                <button
                  className={styles.primary}
                  type="button"
                  disabled={
                    busy ||
                    model.hasPending ||
                    Boolean(
                      preview.importPlan?.mode === "replace" &&
                      preview.importPlan.protectedManualCount &&
                      !preview.importPlan.overwriteManual,
                    )
                  }
                  onClick={() => void savePreview()}
                >
                  {t(model.busy === "saving" ? "saving" : "confirmSave")}
                </button>
              </div>
            </section>
          )}
          <LoadingIndicator
            busy={Boolean(
              model.busy === "reading" ||
              (missingStoredContent &&
                model.canWriteState &&
                !model.needsDeviceApproval &&
                !model.error &&
                !model.preview &&
                !model.hasPending &&
                !model.sourceMutation &&
                !model.sourceCreationId &&
                (!model.sourceMetadata ||
                  ["active", "disconnected"].includes(model.sourceMetadata.state))),
            )}
            hasContent={Boolean(model.content)}
            label={t("loading")}
          />
          <LoadingIndicator
            busy={Boolean(model.contentRefreshing)}
            hasContent={Boolean(model.content)}
            label={t("refreshingSaved")}
          />
          {model.contentStale && (
            <InlineError
              message={t("cachedUpdateFailed")}
              onRetry={() => void model.readStored()}
              retryLabel={t("manage.retry")}
            />
          )}
          {model.content && !hiddenHistory && !preview && (
            <section className={styles.saved} aria-label={t("savedTitle")}>
              {valuationVisited.current && (
                <HoldingsValuation
                  model={model}
                  active={active}
                  onEdit={
                    canImport && !preview
                      ? (accountId, assetId) =>
                          setEditing({
                            kind: "position",
                            accountId,
                            assetId,
                            snapshotId: model.content!.data.snapshotId,
                            scope: model.editScope,
                          })
                      : undefined
                  }
                  onEditCash={
                    canImport && !preview
                      ? (accountId) =>
                          setEditing({
                            kind: "cash",
                            accountId: accountId ?? null,
                            snapshotId: model.content!.data.snapshotId,
                            scope: model.editScope,
                          })
                      : undefined
                  }
                />
              )}
            </section>
          )}
        </>
      )}
      {importVisible && (
        <details className={styles.reviewNotes}>
          <summary>{t("guideTitle")}</summary>
          <ol>
            {["login", "documents", "generate", "holdings", "date", "accounts", "download"].map(
              (step) => (
                <li key={step}>{t(`guide.${step}`)}</li>
              ),
            )}
          </ol>
          <a href={GUIDE} target="_blank" rel="noreferrer noopener">
            {t("officialInstructions")} ↗
          </a>
        </details>
      )}
      <div className={styles.feedback} aria-live="polite">
        <LoadingIndicator
          busy={model.busy === "saving"}
          hasContent={Boolean(model.content || model.preview)}
          label={t(model.hasPending ? "retrying" : "saving")}
        />
        {model.error && (
          <div className={styles.error} role="alert">
            <p>
              {t.has(errorKey) ? t(errorKey) : t("errors.generic")}
              {model.errorRow ? ` · ${t("row", { row: model.errorRow })}` : ""}
            </p>
            {model.authenticated && model.configured && (
              <button
                className={styles.secondary}
                type="button"
                disabled={busy}
                onClick={() =>
                  void (model.phase === "unlocked" ? model.readStored() : model.reload())
                }
              >
                {t("reloadWorkspace")}
              </button>
            )}
          </div>
        )}
        {holdingsSyncStatus && (
          <div className={styles.note} role="status">
            <p>{t(`taskSync.${holdingsSyncStatus}`)}</p>
            {holdingsSyncStatus === "pending" && onRetryHoldingsSync && (
              <button type="button" className={styles.secondary} onClick={onRetryHoldingsSync}>
                {t("taskSync.retry")}
              </button>
            )}
          </div>
        )}
        {model.notice && (
          <p className={styles.success} role="status">
            {t.has(`notices.${model.notice}`) ? t(`notices.${model.notice}`) : t("notices.saved")}
          </p>
        )}
      </div>
    </>
  );
}
function ResourcesView({
  model,
  onOpenWatchlist,
  active = true,
  onCreateTask,
  onOpenHistory,
  watchlist,
  holdingsSyncStatus,
  onRetryHoldingsSync,
  followsSync,
  watchlistSync,
  beforeSaveFollows,
  onSavedFollows,
}: ResourcesProps & { model: HoldingsWorkspace }) {
  const t = useTranslations("resources"),
    names = useDisplayNames(model, active);
  const [catalogueRequestedFor, setCatalogueRequestedFor] = useState<string | null>(null);
  const recoveryScope = JSON.stringify([
    model.owner,
    model.vault?.vaultId,
    model.vaultGeneration,
    model.displayCache?.revision,
  ]);
  const recovered = useRef({ scope: recoveryScope, sources: new Set<string>() });
  if (recovered.current.scope !== recoveryScope)
    recovered.current = { scope: recoveryScope, sources: new Set<string>() };
  const selected = model.selectedSourceId
    ? model.sources.find((source) => source.resourceRef.resourceId === model.selectedSourceId)
    : model.sources.at(-1);
  const sourceKey = selected
    ? JSON.stringify([
        selected.resourceRef.kind,
        selected.resourceRef.sourceService,
        selected.resourceRef.resourceId,
        selected.resourceRef.incarnation,
      ])
    : null;
  useEffect(() => {
    if (
      !active ||
      (typeof document !== "undefined" && document.visibilityState === "hidden") ||
      !model.authenticated ||
      !model.owner ||
      !model.configured ||
      model.phase !== "unlocked" ||
      !model.vault ||
      !model.canWriteState ||
      model.needsDeviceApproval ||
      !sourceKey ||
      !storedContentMissing(model) ||
      (model.sourceMetadata && !["active", "disconnected"].includes(model.sourceMetadata.state)) ||
      model.content ||
      model.preview ||
      model.importPreview ||
      model.newSource ||
      model.sourceReview ||
      model.sourceMutation ||
      model.staleSourceMutation ||
      model.sourceCreationId ||
      model.hasPending ||
      model.uploadCancellation ||
      model.uploadCancellationReview ||
      model.busy ||
      model.error ||
      recovered.current.scope !== recoveryScope ||
      recovered.current.sources.has(sourceKey)
    )
      return;
    // An unread or expired snapshot still needs a fresh authority and Portfolio read.
    // A warm tab return restores the selected snapshot before this effect can recover it.
    recovered.current.sources.add(sourceKey);
    void model.readStored(true);
  }, [active, model, recoveryScope, sourceKey]);
  const workspaceScope = JSON.stringify([
    model.owner,
    model.vault?.vaultId,
    model.vaultGeneration,
    model.vault?.version,
    model.sources.map((source) => [source.resourceRef, source.sourceEpoch]),
  ]);
  const publication = workspaceHoldingsPublication(model, workspaceScope);
  const privateDirectory =
    model.vault?.userAuthority && model.vault.archive?.ownerSubject
      ? {
          vaultId: model.vault.vaultId,
          ownerSubject: model.vault.archive.ownerSubject,
        }
      : null;
  const deferBase =
    Boolean(names.scope && model.vault?.userAuthority && model.configured && model.canWriteState) &&
    !model.newSource &&
    !model.error &&
    !model.preview &&
    !model.importPreview &&
    !model.hasPending &&
    !model.sourceReview &&
    !model.sourceMutation &&
    !model.staleSourceMutation &&
    !model.sourceCreationId &&
    !model.uploadCancellation &&
    !model.uploadCancellationReview &&
    catalogueRequestedFor !== names.scope;
  // A single transferred source can be shown from its verified Portfolio view.
  // Multi-source and zero-source transferred vaults read the User directory first,
  // reserving Hub /catalogue for task selection, pending publication, or recovery states.
  const directoryNeeded = Boolean(
    deferBase && privateDirectory && model.sources.length !== 1 && !publication,
  );
  const deferCatalogue = deferBase && (model.sources.length === 1 || directoryNeeded);
  return (
    <section className={styles.panel} aria-labelledby="resources-title">
      <header className={styles.heading}>
        <h1 id="resources-title">{t("title")}</h1>
      </header>
      <ResourceLibrary
        holdingsVersion={model.content?.data.snapshotId}
        workspaceScope={workspaceScope}
        holdingsPublication={publication}
        holdingsCatalogueNeeded={Boolean(names.scope) && !deferCatalogue}
        holdingsDirectoryNeeded={directoryNeeded}
        privateDirectory={privateDirectory}
        resumeCatalogueOnNavigation={Boolean(model.vault?.userAuthority)}
        resourceDisplay={model.resourceDisplay}
        active={active}
        watchlist={watchlist}
        onOpenWatchlist={onOpenWatchlist}
        followsSync={followsSync}
        watchlistSync={watchlistSync}
        beforeSaveFollows={beforeSaveFollows}
        onSavedFollows={onSavedFollows}
      >
        {(library) => (
          <div className={styles.workspace}>
            <Workspace
              key={`${names.scope}:${model.selectedSourceId ?? selected?.resourceRef.resourceId ?? ""}:${model.newSource}`}
              model={model}
              names={names}
              library={library}
              active={active}
              onCreateTask={onCreateTask}
              onOpenHistory={onOpenHistory}
              holdingsSyncStatus={holdingsSyncStatus}
              onRetryHoldingsSync={onRetryHoldingsSync}
              onRequestCatalogue={
                deferCatalogue ? () => setCatalogueRequestedFor(names.scope) : undefined
              }
            />
          </div>
        )}
      </ResourceLibrary>
    </section>
  );
}

type ResourcesProps = {
  holdingsSyncStatus?: "syncing" | "synced" | "pending";
  onRetryHoldingsSync?: () => void;
  followsSync?: UserListSync;
  watchlistSync?: UserListSync;
  beforeSaveFollows?: (revision: number, owner: string) => Promise<void>;
  onSavedFollows?: (revision: number, owner: string) => void;
  watchlist?: WatchlistModel;
  active?: boolean;
  onOpenWatchlist?: () => void;
  onCreateTask?: (selection: ResourceSelection) => void;
  onOpenHistory?: () => void;
};
function IndependentResources(props: ResourcesProps) {
  const model = useHoldingsWorkspace();
  return <ResourcesView model={model} {...props} />;
}

export default function ResourcesPanel({
  workspace,
  ...props
}: ResourcesProps & {
  workspace?: HoldingsWorkspace;
}) {
  return workspace ? (
    <ResourcesView model={workspace} {...props} />
  ) : (
    <IndependentResources {...props} />
  );
}
