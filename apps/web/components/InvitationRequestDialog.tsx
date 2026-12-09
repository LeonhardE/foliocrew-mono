"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import {
  INVITATION_EMAIL,
  INVITATION_REQUEST_NOTE_MAX,
  WORKSPACE_INVITATION_REQUESTS,
} from "@/lib/workspace-invitations";
import styles from "./InvitationRequestDialog.module.css";

type RequestErrorCode = "invalidEmail" | "invalidNote" | "rateLimited" | "unavailable" | "failed";

function hasInvalidControlChars(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if ((code < 32 && code !== 9 && code !== 10 && code !== 13) || code === 127) {
      return true;
    }
  }
  return false;
}

export function InvitationRequestDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useTranslations("access.dialog");
  const titleId = useId();
  const emailId = useId();
  const emailHintId = useId();
  const noteId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [email, setEmail] = useState("");
  const [note, setNote] = useState("");
  const [website, setWebsite] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submittedEmail, setSubmittedEmail] = useState<string | null>(null);
  const [error, setError] = useState<RequestErrorCode | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      setError(null);
      setSubmittedEmail(null);
      setEmail("");
      setNote("");
      setWebsite("");
      if (!dialog.open) dialog.showModal?.();
    } else if (dialog.open) {
      dialog.close?.();
    }
  }, [open]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    const normalizedEmail = email.trim().toLowerCase();
    if (normalizedEmail.length > 74 || !INVITATION_EMAIL.test(normalizedEmail)) {
      setError("invalidEmail");
      return;
    }
    const normalizedNote = note.replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
    if (hasInvalidControlChars(note) || normalizedNote.length > INVITATION_REQUEST_NOTE_MAX) {
      setError("invalidNote");
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const response = await fetch(WORKSPACE_INVITATION_REQUESTS, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          email: normalizedEmail,
          ...(normalizedNote ? { note: normalizedNote } : {}),
          ...(website ? { website } : {}),
        }),
      });
      if (response.status === 202) {
        setSubmittedEmail(normalizedEmail);
        return;
      }
      if (response.status === 429) {
        setError("rateLimited");
        return;
      }
      if (response.status === 422) {
        setError("invalidEmail");
        return;
      }
      if (response.status === 404 || response.status === 503) {
        setError("unavailable");
        return;
      }
      setError("failed");
    } catch {
      setError("failed");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className={styles.dialog}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === dialogRef.current) onClose();
      }}
    >
      <div className={styles.header}>
        <div>
          <p className={styles.eyebrow}>{t("eyebrow")}</p>
          <h2 id={titleId}>{t("title")}</h2>
        </div>
        <button
          type="button"
          className={styles.closeButton}
          onClick={onClose}
          aria-label={t("close")}
          title={t("close")}
        >
          <span aria-hidden="true">×</span>
        </button>
      </div>
      {submittedEmail ? (
        <div className={styles.success} role="status" aria-live="polite">
          <h3>{t("successTitle")}</h3>
          <p>{t("successBody", { email: submittedEmail, sender: "invites@foliocrew.app" })}</p>
          <div className={styles.footer}>
            <button type="button" className={styles.primary} onClick={onClose}>
              {t("done")}
            </button>
          </div>
        </div>
      ) : (
        <form className={styles.form} onSubmit={(event) => void handleSubmit(event)} noValidate>
          <p className={styles.intro}>{t("intro")}</p>
          <div className={styles.field}>
            <label htmlFor={emailId}>{t("emailLabel")}</label>
            <input
              id={emailId}
              type="email"
              inputMode="email"
              autoComplete="email"
              maxLength={74}
              required
              disabled={submitting}
              placeholder={t("emailPlaceholder")}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              aria-describedby={emailHintId}
            />
            <small id={emailHintId} className={styles.hint}>
              {t("emailHint")}
            </small>
          </div>
          <div className={styles.field}>
            <div className={styles.labelRow}>
              <label htmlFor={noteId}>{t("noteLabel")}</label>
              <span className={styles.counter}>
                {note.length} / {INVITATION_REQUEST_NOTE_MAX}
              </span>
            </div>
            <textarea
              id={noteId}
              rows={3}
              maxLength={INVITATION_REQUEST_NOTE_MAX}
              disabled={submitting}
              placeholder={t("notePlaceholder")}
              value={note}
              onChange={(event) => setNote(event.target.value)}
            />
          </div>
          <div className={styles.honeypot} aria-hidden="true">
            <label htmlFor={`${emailId}-website`}>Website</label>
            <input
              id={`${emailId}-website`}
              name="website"
              type="text"
              tabIndex={-1}
              autoComplete="off"
              maxLength={256}
              value={website}
              onChange={(event) => setWebsite(event.target.value)}
            />
          </div>
          {error && (
            <p className={styles.error} role="alert">
              {t(`errors.${error}`)}
            </p>
          )}
          <div className={styles.footer}>
            <button
              type="button"
              className={styles.secondary}
              onClick={onClose}
              disabled={submitting}
            >
              {t("cancel")}
            </button>
            <button type="submit" className={styles.primary} disabled={submitting}>
              {submitting ? t("submitting") : t("submit")}
            </button>
          </div>
        </form>
      )}
    </dialog>
  );
}
