"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { InlineError, LoadingIndicator } from "./WorkspaceFeedback";
import type { HoldingsWorkspace } from "./useHoldingsWorkspace";
import { useDisplayNames } from "./useDisplayNames";
import { useHoldingsHistory } from "./useHoldingsHistory";
import {
  asFacts,
  formatFixedAmount,
  formatHoldingsTime,
  holdingsChanges,
  type HoldingChange,
  type SavedHoldings,
} from "@/lib/holdings-facts";
import {
  HOLDINGS_NOTE_MAX_CHARS,
  isValidSnapshotNoteText,
  normalizeSnapshotNoteInput,
  summarizeHoldingsChanges,
  type HoldingsHistoryActionKind,
  type HoldingsHistoryEntry,
} from "@/lib/holdings-history";
import styles from "./HoldingsHistoryPanel.module.css";

type HistoryFilter = "all" | "manual" | "import";

const MANUAL_ACTIONS = new Set<HoldingsHistoryActionKind>([
  "initial_manual",
  "position_edit",
  "cash_edit",
  "mixed_edit",
]);

const IMPORT_ACTIONS = new Set<HoldingsHistoryActionKind>([
  "initial_import",
  "csv_replace",
  "csv_merge",
]);

function formatGroupedDecimal(value: string): string {
  const [whole, decimal] = value.split(".");
  return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${decimal ? `.${decimal}` : ""}`;
}

function currencyDecimals(currency: string): number {
  return currency === "JPY" ? 0 : 2;
}

function formatChangeSides(change: HoldingChange): string {
  if (change.entryKind === "cash") {
    const before = change.before
      ? `${formatFixedAmount(change.before.cashBalance, currencyDecimals(change.before.currency))} ${change.before.currency}`
      : "—";
    const after = change.after
      ? `${formatFixedAmount(change.after.cashBalance, currencyDecimals(change.after.currency))} ${change.after.currency}`
      : "—";
    return `${before} → ${after}`;
  }
  const before = change.before
    ? `${formatGroupedDecimal(change.before.quantity)} × ${
        change.before.unitCost !== null ? formatFixedAmount(change.before.unitCost, 2) : "—"
      } ${change.before.currency}`
    : "—";
  const after = change.after
    ? `${formatGroupedDecimal(change.after.quantity)} × ${
        change.after.unitCost !== null ? formatFixedAmount(change.after.unitCost, 2) : "—"
      } ${change.after.currency}`
    : "—";
  return `${before} → ${after}`;
}

function matchesFilter(entry: HoldingsHistoryEntry, filter: HistoryFilter): boolean {
  if (filter === "all") return true;
  if (!entry.actionKind) return false;
  return filter === "manual"
    ? MANUAL_ACTIONS.has(entry.actionKind)
    : IMPORT_ACTIONS.has(entry.actionKind);
}

function SnapshotPreview({ snapshot }: { snapshot: SavedHoldings }) {
  const t = useTranslations("resources");
  const facts = asFacts(snapshot);
  return (
    <div className={styles.snapshotBox}>
      {facts.data.accounts.map((account) => (
        <section className={styles.snapshotAccount} key={account.accountId}>
          <div className={styles.snapshotAccountHeader}>
            <h4>{account.displayName}</h4>
            <div className={styles.snapshotBalances}>
              {account.balances.map((balance) => (
                <span key={balance.currency}>
                  {t("reportedCash", { currency: balance.currency })}:{" "}
                  <strong>
                    {balance.cashBalance === null
                      ? t("unknown")
                      : formatFixedAmount(balance.cashBalance, currencyDecimals(balance.currency))}
                  </strong>
                </span>
              ))}
            </div>
          </div>
          {account.positions.length ? (
            <div className={styles.tableScroll}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>{t("security")}</th>
                    <th>{t("quantity")}</th>
                    <th>{t("currency")}</th>
                    <th>{t("editing.unitCost")}</th>
                  </tr>
                </thead>
                <tbody>
                  {account.positions.map((position) => (
                    <tr key={position.assetId}>
                      <td>
                        <strong>{position.instrument.symbol ?? t("unknownSymbol")}</strong>
                        <small className={styles.positionName}>{position.name}</small>
                      </td>
                      <td>{formatGroupedDecimal(position.quantity)}</td>
                      <td>{position.instrument.currency}</td>
                      <td>
                        {position.unitCost
                          ? formatFixedAmount(position.unitCost.amount, 2)
                          : t("unknown")}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className={styles.emptyPositions}>{t("noPositions")}</p>
          )}
        </section>
      ))}
    </div>
  );
}

export default function HoldingsHistoryPanel({
  workspace,
  active = true,
  onBack,
}: {
  workspace: HoldingsWorkspace;
  active?: boolean;
  onBack: () => void;
}) {
  const locale = useLocale();
  const t = useTranslations("resources");
  const names = useDisplayNames(workspace, active);
  const history = useHoldingsHistory(workspace, active);
  const [filter, setFilter] = useState<HistoryFilter>("all");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [showAllChanges, setShowAllChanges] = useState<Record<string, boolean>>({});
  const [showSnapshot, setShowSnapshot] = useState<Record<string, boolean>>({});
  const [restoreFeedback, setRestoreFeedback] = useState("");
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [noteError, setNoteError] = useState("");

  const sources = workspace.sources ?? [];
  const selectedSource =
    history.source ??
    (workspace.selectedSourceId
      ? sources.find((s) => s.resourceRef.resourceId === workspace.selectedSourceId)
      : sources.at(-1)) ??
    null;

  const sourceLabel = (source: (typeof sources)[number]) => {
    const index = sources.indexOf(source);
    return (
      names.name(source.resourceRef) ??
      t("lifecycle.source", { number: index >= 0 ? index + 1 : 1 })
    );
  };

  const filteredEntries = history.entries.filter((entry) => matchesFilter(entry, filter));
  const notes = history.notes ?? {};
  const savingNoteId = history.savingNoteId ?? null;
  const saveNote = history.saveNote;
  const canEditNote = Boolean(
    workspace.phase === "unlocked" &&
    !workspace.needsDeviceApproval &&
    workspace.canWriteState &&
    selectedSource &&
    workspace.sourceMetadata?.state !== "deleted" &&
    workspace.sourceMutation?.action !== "delete" &&
    typeof saveNote === "function",
  );
  const busyWorkspace = Boolean(workspace.busy);
  const canRestore = Boolean(
    workspace.phase === "unlocked" &&
    !workspace.needsDeviceApproval &&
    workspace.canWriteState &&
    !workspace.busy &&
    !workspace.hasPending &&
    !workspace.preview &&
    !workspace.sourceMutation &&
    !workspace.sourceCreationId &&
    workspace.sourceMetadata?.state === "active" &&
    workspace.content,
  );
  const historyErrorKey = `history.errors.${history.error}`;
  const historyErrorMessage = history.error
    ? t.has(historyErrorKey)
      ? t(historyErrorKey)
      : t("history.errors.request_failed")
    : "";

  return (
    <section className={styles.panel} aria-labelledby="holdings-history-title">
      <header className={styles.header}>
        <div className={styles.headerTop}>
          <button type="button" className={styles.backButton} onClick={onBack}>
            <span aria-hidden="true">←</span> {t("history.backToHoldings")}
          </button>
        </div>
        <div className={styles.titleRow}>
          <div>
            <h1 id="holdings-history-title">{t("history.title")}</h1>
            <p className={styles.subtitle}>{t("history.subtitle")}</p>
          </div>
          {workspace.phase === "unlocked" && sources.length > 0 && (
            <div className={styles.headerControls}>
              {sources.length > 1 ? (
                <label className={styles.sourcePicker}>
                  <span className="sr-only">{t("history.sourceLabel")}</span>
                  <select
                    aria-label={t("history.sourceLabel")}
                    value={selectedSource?.resourceRef.resourceId ?? ""}
                    disabled={history.loading || history.loadingMore}
                    onChange={(event) => {
                      void workspace.selectHoldingsSource(event.target.value);
                    }}
                  >
                    {sources.map((source) => (
                      <option
                        key={source.resourceRef.resourceId}
                        value={source.resourceRef.resourceId}
                      >
                        {sourceLabel(source)}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                selectedSource && (
                  <span className={styles.sourceBadge}>{sourceLabel(selectedSource)}</span>
                )
              )}
              <button
                type="button"
                className={styles.secondary}
                disabled={history.loading || history.loadingMore}
                onClick={() => void history.reload()}
              >
                {t("history.refresh")}
              </button>
            </div>
          )}
        </div>
      </header>

      {!workspace.configured ? (
        <div className={styles.stateCard} role="status">
          <p className={styles.warning}>{t("notConfigured")}</p>
          <button type="button" className={styles.secondary} onClick={onBack}>
            {t("history.backToHoldings")}
          </button>
        </div>
      ) : !workspace.authenticated ? (
        <div className={styles.stateCard}>
          <p>{t("signInHelp")}</p>
          <div className={styles.stateActions}>
            <button
              type="button"
              className={styles.primary}
              disabled={workspace.authStatus !== "anonymous" && workspace.authStatus !== "error"}
              onClick={() => void workspace.signIn()}
            >
              {t("signIn")}
            </button>
            <button type="button" className={styles.secondary} onClick={onBack}>
              {t("history.backToHoldings")}
            </button>
          </div>
        </div>
      ) : workspace.phase === "checking" || workspace.busy === "loading" ? (
        <LoadingIndicator busy label={t("loading")} />
      ) : ["archive-pending", "archive-deleted"].includes(workspace.phase) ||
        workspace.vault?.archive === null ? (
        <div className={styles.stateCard} role="status">
          <p>{t("archiveUnavailable")}</p>
          <div className={styles.stateActions}>
            <a className={styles.secondary} href="/settings">
              {t("archiveSettings")}
            </a>
            <button type="button" className={styles.secondary} onClick={onBack}>
              {t("history.backToHoldings")}
            </button>
          </div>
        </div>
      ) : workspace.phase !== "unlocked" || workspace.needsDeviceApproval ? (
        <div className={styles.stateCard}>
          <p>{t("history.unlockHelp")}</p>
          <div className={styles.stateActions}>
            {workspace.phase === "locked" && !workspace.needsDeviceApproval && (
              <button
                type="button"
                className={styles.primary}
                disabled={busyWorkspace}
                onClick={() => void workspace.unlock()}
              >
                {t(workspace.busy === "unlocking" ? "unlocking" : "unlock")}
              </button>
            )}
            <button type="button" className={styles.secondary} onClick={onBack}>
              {t("history.backToHoldings")}
            </button>
          </div>
        </div>
      ) : sources.length === 0 ? (
        <div className={styles.stateCard} role="status">
          <p>{t("lifecycle.empty")}</p>
          <button type="button" className={styles.secondary} onClick={onBack}>
            {t("history.backToHoldings")}
          </button>
        </div>
      ) : (
        <>
          <div className={styles.toolbar}>
            <div className={styles.filters} role="group" aria-label={t("history.filterLabel")}>
              {(["all", "manual", "import"] as const).map((item) => (
                <button
                  key={item}
                  type="button"
                  className={styles.filterButton}
                  aria-pressed={filter === item}
                  onClick={() => setFilter(item)}
                >
                  {t(`history.filters.${item}`)}
                </button>
              ))}
            </div>
            {history.decrypting && history.entries.length > 0 && (
              <LoadingIndicator busy hasContent label={t("history.decrypting")} />
            )}
          </div>

          {historyErrorMessage && (
            <InlineError
              message={historyErrorMessage}
              retryLabel={t("history.retry")}
              onRetry={() => void history.reload()}
            />
          )}

          {workspace.preview && (
            <p className={styles.subtitle} role="status">
              {t("history.restoreBlockedByPreview")}
            </p>
          )}

          {restoreFeedback && (
            <p className={styles.warning} role="status">
              {restoreFeedback}
            </p>
          )}

          {history.loading && history.entries.length === 0 ? (
            <LoadingIndicator busy label={t("history.loading")} />
          ) : !history.loading && !historyErrorMessage && history.entries.length === 0 ? (
            <div className={styles.stateCard} role="status">
              <p>{t("history.empty")}</p>
            </div>
          ) : !history.loading && filteredEntries.length === 0 ? (
            <div className={styles.stateCard} role="status">
              <p>{t("history.emptyFiltered")}</p>
            </div>
          ) : (
            <ol className={styles.timeline}>
              {filteredEntries.map((entry, index) => {
                const key = `${selectedSource?.resourceRef.resourceId ?? ""}:${entry.meta.revision}:${entry.meta.snapshotId}`;
                const isExpanded = expanded[key] ?? (index === 0 && filter === "all");
                const isSnapshotOpen = Boolean(showSnapshot[key]);
                const changes = entry.changes ?? [];
                const summary = entry.changes ? summarizeHoldingsChanges(entry.changes) : null;
                const showAll = Boolean(showAllChanges[key]);
                const visibleChanges = showAll ? changes : changes.slice(0, 30);
                const noteState = notes[entry.meta.snapshotId];
                const isEditingNote = editingNoteId === entry.meta.snapshotId;
                const savingThisNote = savingNoteId === entry.meta.snapshotId;
                const isCurrent =
                  history.currentRevision !== null &&
                  entry.meta.revision === history.currentRevision;

                return (
                  <li className={styles.entry} key={key}>
                    <div className={styles.entryHeader}>
                      <div className={styles.entryBadges}>
                        <span className={styles.revisionBadge}>v{entry.meta.revision}</span>
                        {isCurrent && (
                          <span className={styles.currentBadge}>{t("history.currentBadge")}</span>
                        )}
                        {entry.actionKind && (
                          <span
                            className={`${styles.actionBadge} ${
                              IMPORT_ACTIONS.has(entry.actionKind)
                                ? styles.importBadge
                                : entry.actionKind === "no_content_change"
                                  ? styles.neutralBadge
                                  : styles.manualBadge
                            }`}
                          >
                            {t(`history.actions.${entry.actionKind}`)}
                          </span>
                        )}
                        {entry.chainStatus === "mismatch" && (
                          <span className={styles.warningBadge}>{t("history.chain.mismatch")}</span>
                        )}
                        {entry.chainStatus === "legacy_boundary" && (
                          <span className={styles.neutralBadge}>{t("history.chain.legacy")}</span>
                        )}
                      </div>
                      <time className={styles.timestamp} dateTime={entry.meta.storedAt}>
                        {formatHoldingsTime(entry.meta.storedAt, locale)}
                      </time>
                    </div>

                    {entry.status === "pending" ? (
                      <div className={styles.entryBody}>
                        <LoadingIndicator busy label={t("history.decrypting")} />
                      </div>
                    ) : entry.status === "undecryptable" ? (
                      <p className={styles.warning} role="status">
                        {t("history.undecryptable")}
                      </p>
                    ) : entry.status === "error" ? (
                      <p className={styles.warning} role="status">
                        {t("history.entryError")}
                      </p>
                    ) : (
                      <div className={styles.entryBody}>
                        <div className={styles.entrySummaryRow}>
                          <p className={styles.summaryText}>
                            {entry.baselineMissing
                              ? t("history.baselineMissing")
                              : summary && changes.length > 0
                                ? [
                                    summary.added > 0
                                      ? t("history.summaryAdded", { count: summary.added })
                                      : null,
                                    summary.changed > 0
                                      ? t("history.summaryChanged", { count: summary.changed })
                                      : null,
                                    summary.removed > 0
                                      ? t("history.summaryRemoved", { count: summary.removed })
                                      : null,
                                  ]
                                    .filter(Boolean)
                                    .join(" · ")
                                : t("history.noChanges")}
                          </p>
                          <div className={styles.entryButtons}>
                            {changes.length > 0 && (
                              <button
                                type="button"
                                className={styles.inlineButton}
                                aria-expanded={isExpanded}
                                onClick={() =>
                                  setExpanded((prev) => ({ ...prev, [key]: !isExpanded }))
                                }
                              >
                                {t(isExpanded ? "history.hideDetails" : "history.showDetails")}
                              </button>
                            )}
                            {entry.snapshot && (
                              <button
                                type="button"
                                className={styles.inlineButton}
                                aria-expanded={isSnapshotOpen}
                                onClick={() =>
                                  setShowSnapshot((prev) => ({
                                    ...prev,
                                    [key]: !isSnapshotOpen,
                                  }))
                                }
                              >
                                {t(
                                  isSnapshotOpen ? "history.hideSnapshot" : "history.viewSnapshot",
                                )}
                              </button>
                            )}
                            {!isCurrent && entry.snapshot && (
                              <button
                                type="button"
                                className={styles.inlineButton}
                                disabled={!canRestore}
                                onClick={() => {
                                  if (!workspace.content || !entry.snapshot) return;
                                  setRestoreFeedback("");
                                  const targetSnapshot = entry.snapshot;
                                  const ok = workspace.stageRestoreEdit(
                                    targetSnapshot,
                                    workspace.content.data.snapshotId,
                                    workspace.editScope,
                                  );
                                  if (ok) {
                                    onBack();
                                  } else {
                                    let noChanges = false;
                                    try {
                                      noChanges =
                                        holdingsChanges(
                                          asFacts(workspace.content),
                                          asFacts(targetSnapshot),
                                        ).length === 0;
                                    } catch {
                                      noChanges = false;
                                    }
                                    setRestoreFeedback(
                                      t(
                                        noChanges
                                          ? "history.restoreNoChanges"
                                          : "history.restoreFailed",
                                      ),
                                    );
                                  }
                                }}
                              >
                                {t("history.restoreButton")}
                              </button>
                            )}
                            {canEditNote && !isEditingNote && (
                              <button
                                type="button"
                                className={styles.inlineButton}
                                disabled={Boolean(savingNoteId)}
                                onClick={() => {
                                  setEditingNoteId(entry.meta.snapshotId);
                                  setNoteDraft(noteState?.note ?? "");
                                  setNoteError("");
                                }}
                              >
                                {t(noteState?.note ? "history.editNote" : "history.addNote")}
                              </button>
                            )}
                          </div>
                        </div>

                        {noteState?.status === "ready" && noteState.note && !isEditingNote && (
                          <div className={styles.noteBox}>
                            <span className={styles.noteLabel}>{t("history.noteLabel")}</span>
                            <p className={styles.noteText}>{noteState.note}</p>
                          </div>
                        )}

                        {noteState?.status === "undecryptable" && !isEditingNote && (
                          <p className={styles.warning} role="status">
                            {t("history.noteUndecryptable")}
                          </p>
                        )}

                        {isEditingNote && (
                          <div className={styles.noteEditor}>
                            <label className={styles.noteLabel}>
                              {t("history.noteLabel")}
                              <textarea
                                className={styles.noteInput}
                                rows={2}
                                maxLength={HOLDINGS_NOTE_MAX_CHARS}
                                placeholder={t("history.notePlaceholder")}
                                value={noteDraft}
                                disabled={savingThisNote}
                                onChange={(e) => {
                                  setNoteDraft(e.target.value);
                                  setNoteError("");
                                }}
                              />
                            </label>
                            {noteError && (
                              <p className={styles.warning} role="status">
                                {noteError}
                              </p>
                            )}
                            <div className={styles.noteFooter}>
                              <span className={styles.noteCount}>
                                {t("history.noteCharCount", {
                                  count: [...noteDraft].length,
                                  max: HOLDINGS_NOTE_MAX_CHARS,
                                })}
                              </span>
                              <div className={styles.entryButtons}>
                                <button
                                  type="button"
                                  className={styles.inlineButton}
                                  disabled={savingThisNote}
                                  onClick={() => {
                                    if (!saveNote) return;
                                    const normalized = normalizeSnapshotNoteInput(noteDraft);
                                    if (normalized !== "" && !isValidSnapshotNoteText(normalized)) {
                                      setNoteError(t("history.noteInvalid"));
                                      return;
                                    }
                                    void (async () => {
                                      const result = await saveNote(
                                        entry.meta,
                                        normalized === "" ? null : normalized,
                                      );
                                      if (result.ok) {
                                        setEditingNoteId(null);
                                        setNoteDraft("");
                                        setNoteError("");
                                      } else {
                                        setNoteError(
                                          t(
                                            result.errorCode === "invalid_note"
                                              ? "history.noteInvalid"
                                              : "history.noteSaveFailed",
                                          ),
                                        );
                                      }
                                    })();
                                  }}
                                >
                                  {t(savingThisNote ? "history.savingNote" : "history.saveNote")}
                                </button>
                                {(noteState?.note || noteState?.status === "undecryptable") && (
                                  <button
                                    type="button"
                                    className={styles.inlineButton}
                                    disabled={savingThisNote}
                                    onClick={() => {
                                      if (!saveNote) return;
                                      void (async () => {
                                        const result = await saveNote(entry.meta, null);
                                        if (result.ok) {
                                          setEditingNoteId(null);
                                          setNoteDraft("");
                                          setNoteError("");
                                        } else {
                                          setNoteError(t("history.noteSaveFailed"));
                                        }
                                      })();
                                    }}
                                  >
                                    {t("history.deleteNote")}
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className={styles.inlineButton}
                                  disabled={savingThisNote}
                                  onClick={() => {
                                    setEditingNoteId(null);
                                    setNoteDraft("");
                                    setNoteError("");
                                  }}
                                >
                                  {t("history.cancelNote")}
                                </button>
                              </div>
                            </div>
                          </div>
                        )}

                        {isExpanded && changes.length > 0 && (
                          <div className={styles.changesBlock}>
                            <ul className={styles.changeList}>
                              {visibleChanges.map((change, changeIndex) => (
                                <li
                                  key={`${change.entryKind ?? "position"}:${change.account}:${change.symbol}:${changeIndex}`}
                                  className={styles.changeRow}
                                >
                                  <div className={styles.changeLeft}>
                                    <span
                                      className={`${styles.changeKind} ${styles[change.kind] ?? ""}`}
                                    >
                                      {t(`editing.${change.kind}`)}
                                    </span>
                                    <strong>
                                      {change.entryKind === "cash"
                                        ? t("editing.cashEntry", { currency: change.symbol })
                                        : change.symbol}
                                    </strong>
                                    <span className={styles.accountTag}>{change.account}</span>
                                  </div>
                                  <span className={styles.changeValues}>
                                    {formatChangeSides(change)}
                                  </span>
                                </li>
                              ))}
                            </ul>
                            {!showAll && changes.length > 30 && (
                              <button
                                type="button"
                                className={styles.inlineButton}
                                onClick={() =>
                                  setShowAllChanges((prev) => ({ ...prev, [key]: true }))
                                }
                              >
                                {t("history.showAllChanges", { count: changes.length })}
                              </button>
                            )}
                          </div>
                        )}

                        {isSnapshotOpen && entry.snapshot && (
                          <SnapshotPreview snapshot={entry.snapshot} />
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ol>
          )}

          {history.entries.length > 0 && (
            <footer className={styles.footer}>
              {history.hasMore ? (
                <button
                  type="button"
                  className={styles.secondary}
                  disabled={history.loading || history.loadingMore}
                  onClick={() => void history.loadMore()}
                >
                  {t(history.loadingMore ? "history.loadingMore" : "history.loadMore")}
                </button>
              ) : (
                !history.loading && <p className={styles.endNote}>{t("history.endOfHistory")}</p>
              )}
            </footer>
          )}
        </>
      )}
    </section>
  );
}
