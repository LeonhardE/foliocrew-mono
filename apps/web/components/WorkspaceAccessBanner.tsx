"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { useAuth, type AuthStatus, type OwnerConfigStatus } from "@/components/AuthProvider";
import { INVITATION_REQUIRED_MESSAGE } from "@/lib/workspace-invitations";
import styles from "./WorkspaceAccessBanner.module.css";

export const DISMISS_STORAGE_KEY = "foliocrew.accessBannerDismissed";

export type AccessBannerMode = "hidden" | "guest" | "denied" | "blocked";

export function accessBannerMode({
  ownerConfigStatus,
  invitationRequired,
  authStatus,
  authError,
  blockedView,
  dismissed,
}: {
  ownerConfigStatus: OwnerConfigStatus;
  invitationRequired?: boolean;
  authStatus: AuthStatus;
  authError: string | null;
  blockedView: boolean;
  dismissed: boolean;
}): AccessBannerMode {
  if (
    ownerConfigStatus !== "ready" ||
    invitationRequired !== true ||
    authStatus === "authenticated"
  ) {
    return "hidden";
  }
  if (authError === INVITATION_REQUIRED_MESSAGE) return "denied";
  if (blockedView) return "blocked";
  return dismissed ? "hidden" : "guest";
}

function readDismissed(): boolean {
  try {
    return window.sessionStorage.getItem(DISMISS_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function writeDismissed(): void {
  try {
    window.sessionStorage.setItem(DISMISS_STORAGE_KEY, "1");
  } catch {
    // Ignore storage unavailability in private browsing contexts.
  }
}

export function WorkspaceAccessBanner({
  blockedView = false,
  onRequestInvite,
}: {
  blockedView?: boolean;
  onRequestInvite: () => void;
}) {
  const t = useTranslations("access.banner");
  const {
    ownerConfigStatus,
    ownerCapabilities,
    status: authStatus,
    error: authError,
    signIn,
  } = useAuth();
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    setDismissed(readDismissed());
  }, []);

  const mode = accessBannerMode({
    ownerConfigStatus,
    invitationRequired: ownerCapabilities?.invitationRequired,
    authStatus,
    authError,
    blockedView,
    dismissed,
  });

  if (mode === "hidden") return null;

  const warningTone = mode === "denied" || mode === "blocked";
  const signInPending = ["loading", "signing-in", "verifying", "signing-out"].includes(authStatus);
  const signInDisabled = signInPending || authStatus === "unavailable";

  return (
    <section
      className={styles.banner}
      data-tone={warningTone ? "warning" : "neutral"}
      role={mode === "denied" ? "alert" : "status"}
      aria-live={mode === "denied" ? "assertive" : "polite"}
    >
      <div className={styles.copy}>
        <span className={styles.badge}>{t("badge")}</span>
        <p className={styles.text}>
          {mode === "denied" ? (
            <>
              <strong>{t("deniedTitle")}</strong> <span>{t("deniedBody")}</span>
            </>
          ) : mode === "blocked" ? (
            <>
              <strong>{t("blockedTitle")}</strong> <span>{t("blockedBody")}</span>
            </>
          ) : (
            <span>{t("guestBody")}</span>
          )}
        </p>
      </div>
      <div className={styles.actions}>
        <button type="button" className={styles.primary} onClick={onRequestInvite}>
          {t("requestInvite")}
        </button>
        <button
          type="button"
          className={styles.secondary}
          disabled={signInDisabled}
          onClick={() => void signIn()}
        >
          {t(mode === "denied" ? "tryAnotherAccount" : "signIn")}
        </button>
        {mode === "guest" && (
          <button
            type="button"
            className={styles.dismiss}
            aria-label={t("dismiss")}
            title={t("dismiss")}
            onClick={() => {
              writeDismissed();
              setDismissed(true);
            }}
          >
            <span aria-hidden="true">×</span>
          </button>
        )}
      </div>
    </section>
  );
}
