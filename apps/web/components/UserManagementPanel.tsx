"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useLocale, useTranslations } from "next-intl";
import {
  USER_MANAGEMENT_PATH,
  type ManagedUser,
  type ManagedUsersPage,
  type UpdateUserPermissionsResult,
} from "@/lib/user-management";
import {
  INVITATION_EMAIL,
  WORKSPACE_INVITATIONS,
  type ApproveInvitationRequestResult,
  type Invitation,
  type InvitationPage,
  type InvitationRequest,
  type InvitationRequestPage,
} from "@/lib/workspace-invitations";
import { useAuth } from "./AuthProvider";
import styles from "./UserManagementPanel.module.css";

type InvitationConfirmation =
  | { action: "send"; email: string; replaceRevision?: string }
  | { action: "revoke" | "erase"; invitation: Invitation }
  | { action: "approve" | "dismiss" | "eraseRequest"; request: InvitationRequest };

type DirectoryConfirmation = {
  user: ManagedUser;
  nextUnlimited: boolean;
};

function sortRequests(items: InvitationRequest[]): InvitationRequest[] {
  return [...items].sort((left, right) => {
    const leftPending = left.status === "pending" ? 0 : 1;
    const rightPending = right.status === "pending" ? 0 : 1;
    if (leftPending !== rightPending) return leftPending - rightPending;
    if (right.updatedAt !== left.updatedAt) return right.updatedAt - left.updatedAt;
    return left.id.localeCompare(right.id);
  });
}

function mergeRequestsPage(
  previous: InvitationRequestPage | null,
  result: InvitationRequestPage,
  append: boolean,
): InvitationRequestPage {
  if (!append || !previous) {
    return { items: sortRequests(result.items), nextCursor: result.nextCursor };
  }
  const seen = new Set(previous.items.map((item) => item.id));
  return {
    items: sortRequests([...previous.items, ...result.items.filter((item) => !seen.has(item.id))]),
    nextCursor: result.nextCursor,
  };
}

function mergeUsersPage(
  previous: ManagedUsersPage | null,
  result: ManagedUsersPage,
  append: boolean,
): ManagedUsersPage {
  if (!append || !previous) {
    return result;
  }
  const seen = new Set(previous.items.map((item) => item.ownerSubject));
  return {
    items: [...previous.items, ...result.items.filter((item) => !seen.has(item.ownerSubject))],
    nextCursor: result.nextCursor,
  };
}

function confirmationText(confirmation: InvitationConfirmation): {
  key:
    | "invitations.confirmSend"
    | "invitations.confirmApprove"
    | "invitations.confirmDismiss"
    | "invitations.confirmEraseRequest"
    | "invitations.confirmRevoke"
    | "invitations.confirmErase";
  email: string;
} {
  switch (confirmation.action) {
    case "send":
      return { key: "invitations.confirmSend", email: confirmation.email };
    case "approve":
      return { key: "invitations.confirmApprove", email: confirmation.request.email };
    case "dismiss":
      return { key: "invitations.confirmDismiss", email: confirmation.request.email };
    case "eraseRequest":
      return { key: "invitations.confirmEraseRequest", email: confirmation.request.email };
    case "revoke":
      return { key: "invitations.confirmRevoke", email: confirmation.invitation.email };
    case "erase":
      return { key: "invitations.confirmErase", email: confirmation.invitation.email };
  }
}

function formatEpochSeconds(
  epochSeconds: number | null,
  locale: string,
  emptyLabel: string,
): string {
  if (epochSeconds === null || !Number.isFinite(epochSeconds) || epochSeconds <= 0) {
    return emptyLabel;
  }
  try {
    return new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(
      new Date(epochSeconds * 1000),
    );
  } catch {
    return new Date(epochSeconds * 1000).toISOString().slice(0, 10);
  }
}

function UserManagementContent({
  sessionKey,
  active,
  invitationManagement,
  onPermissionsUpdated,
}: {
  sessionKey: string;
  active: boolean;
  invitationManagement: boolean;
  onPermissionsUpdated: () => Promise<void>;
}) {
  const { requestPrivate } = useAuth();
  const t = useTranslations("users");
  const locale = useLocale();

  const [usersPage, setUsersPage] = useState<ManagedUsersPage | null>(null);
  const [directoryBusy, setDirectoryBusy] = useState(false);
  const [directoryError, setDirectoryError] = useState<
    "loadFailed" | "updateFailed" | "versionConflict" | null
  >(null);
  const [directoryConfirmation, setDirectoryConfirmation] = useState<DirectoryConfirmation | null>(
    null,
  );
  const [permissionUpdated, setPermissionUpdated] = useState<{
    email: string;
    unlimited: boolean;
  } | null>(null);

  const [page, setPage] = useState<InvitationPage | null>(null);
  const [requestsPage, setRequestsPage] = useState<InvitationRequestPage | null>(null);
  const [address, setAddress] = useState("");
  const [confirmation, setConfirmation] = useState<InvitationConfirmation | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<
    "invitations.invalidEmail" | "invitations.requestFailed" | null
  >(null);
  const [updated, setUpdated] = useState<Invitation | null>(null);

  const session = useRef<AbortController | null>(null);
  const directoryPending = useRef(false);
  const invitationPending = useRef(false);
  const initialUsersLoaded = useRef(false);
  const initialInvitationsLoaded = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    session.current = controller;
    return () => controller.abort();
  }, [sessionKey]);

  const loadDirectory = useCallback(
    async ({
      after,
      refresh = false,
      preserveError = false,
    }: { after?: string; refresh?: boolean; preserveError?: boolean } = {}) => {
      const signal = session.current?.signal;
      if (!signal || signal.aborted || directoryPending.current) return;
      directoryPending.current = true;
      setDirectoryBusy(true);
      if (!preserveError) setDirectoryError(null);
      setPermissionUpdated(null);
      try {
        const params: string[] = [];
        if (after) params.push(`after=${after}`);
        if (refresh && !after) params.push("refresh=true");
        const query = params.length > 0 ? `?${params.join("&")}` : "";
        const reply = await requestPrivate(
          "user",
          `${USER_MANAGEMENT_PATH}/users${query}`,
          sessionKey,
          { method: "GET", signal },
        );
        if (signal.aborted) return;
        if (reply.status === 403) {
          void onPermissionsUpdated();
          return;
        }
        if (!reply.ok) throw Error("Directory request failed.");
        const result = (await reply.json()) as ManagedUsersPage;
        if (signal.aborted) return;
        setUsersPage((previous) => mergeUsersPage(previous, result, Boolean(after)));
      } catch {
        if (!signal.aborted) setDirectoryError("loadFailed");
      } finally {
        directoryPending.current = false;
        if (!signal.aborted) setDirectoryBusy(false);
      }
    },
    [onPermissionsUpdated, requestPrivate, sessionKey],
  );

  const loadAllInvitations = useCallback(
    async (after?: string) => {
      if (!invitationManagement) return;
      const signal = session.current?.signal;
      if (!signal || signal.aborted || invitationPending.current) return;
      invitationPending.current = true;
      setBusy(true);
      setError(null);
      setUpdated(null);
      try {
        const [invitesReply, requestsReply] = await Promise.all([
          requestPrivate(
            "user",
            WORKSPACE_INVITATIONS + (after ? `?after=${after}` : ""),
            sessionKey,
            {
              method: "GET",
              signal,
            },
          ),
          after
            ? Promise.resolve(null)
            : requestPrivate("user", `${WORKSPACE_INVITATIONS}/requests`, sessionKey, {
                method: "GET",
                signal,
              }),
        ]);
        if (signal.aborted) return;
        if (invitesReply.status === 403 || requestsReply?.status === 403) {
          void onPermissionsUpdated();
          return;
        }
        if (!invitesReply.ok) throw Error("Invitation request failed.");
        const invitesResult = (await invitesReply.json()) as InvitationPage;
        let nextRequestsResult: InvitationRequestPage | null = null;
        if (requestsReply) {
          if (requestsReply.status === 404) {
            nextRequestsResult = { items: [], nextCursor: null };
          } else if (requestsReply.ok) {
            nextRequestsResult = (await requestsReply.json()) as InvitationRequestPage;
          }
        }
        if (signal.aborted) return;
        setPage((previous) => {
          if (!after || !previous) return invitesResult;
          const seen = new Set(previous.items.map((item) => item.id));
          return {
            items: [...previous.items, ...invitesResult.items.filter((item) => !seen.has(item.id))],
            nextCursor: invitesResult.nextCursor,
          };
        });
        if (nextRequestsResult) {
          setRequestsPage(mergeRequestsPage(null, nextRequestsResult, false));
        }
      } catch {
        if (!signal.aborted) setError("invitations.requestFailed");
      } finally {
        invitationPending.current = false;
        if (!signal.aborted) setBusy(false);
      }
    },
    [invitationManagement, onPermissionsUpdated, requestPrivate, sessionKey],
  );

  useEffect(() => {
    if (!active) return;
    if (!initialUsersLoaded.current) {
      initialUsersLoaded.current = true;
      void loadDirectory();
    }
    if (invitationManagement && !initialInvitationsLoaded.current) {
      initialInvitationsLoaded.current = true;
      void loadAllInvitations();
    }
  }, [active, invitationManagement, loadAllInvitations, loadDirectory]);

  async function confirmPermissionChange() {
    if (!directoryConfirmation) return;
    const signal = session.current?.signal;
    if (!signal || signal.aborted || directoryPending.current) return;
    const { user, nextUnlimited } = directoryConfirmation;
    directoryPending.current = true;
    setDirectoryBusy(true);
    setDirectoryError(null);
    setPermissionUpdated(null);
    let reloadAfterConflict = false;
    try {
      const reply = await requestPrivate(
        "user",
        `${USER_MANAGEMENT_PATH}/users/${user.ownerSubject}/permissions`,
        sessionKey,
        {
          method: "PUT",
          signal,
          json: {
            expectedRevision: user.permissionRevision,
            unlimitedGeminiQuota: nextUnlimited,
          },
        },
      );
      if (signal.aborted) return;
      if (reply.status === 403) {
        setDirectoryConfirmation(null);
        void onPermissionsUpdated();
        return;
      }
      if (reply.status === 409) {
        setDirectoryConfirmation(null);
        setDirectoryError("versionConflict");
        reloadAfterConflict = true;
      } else {
        if (!reply.ok) throw Error("Permission update failed.");
        const result = (await reply.json()) as UpdateUserPermissionsResult;
        if (signal.aborted) return;
        setUsersPage((previous) =>
          previous
            ? {
                ...previous,
                items: previous.items.map((row) =>
                  row.ownerSubject === result.ownerSubject
                    ? {
                        ...row,
                        unlimitedGeminiQuota: result.unlimitedGeminiQuota,
                        permissionRevision: result.permissionRevision,
                        updatedAt: result.updatedAt,
                      }
                    : row,
                ),
              }
            : previous,
        );
        setDirectoryConfirmation(null);
        setPermissionUpdated({ email: user.email, unlimited: result.unlimitedGeminiQuota });
        if (user.isCurrentUser) {
          void onPermissionsUpdated();
        }
      }
    } catch {
      if (!signal.aborted) setDirectoryError("updateFailed");
    } finally {
      directoryPending.current = false;
      if (!signal.aborted) setDirectoryBusy(false);
    }
    if (reloadAfterConflict) {
      await loadDirectory({ refresh: true, preserveError: true });
    }
  }

  async function operation(
    suffix: string,
    method: "GET" | "POST" | "DELETE",
    json: unknown,
    apply: (response: Response) => Promise<void>,
  ) {
    const signal = session.current?.signal;
    if (!signal || signal.aborted || invitationPending.current) return;
    invitationPending.current = true;
    setBusy(true);
    setError(null);
    setUpdated(null);
    try {
      const reply = await requestPrivate("user", WORKSPACE_INVITATIONS + suffix, sessionKey, {
        method,
        signal,
        json,
      });
      if (signal.aborted) return;
      if (reply.status === 403) {
        void onPermissionsUpdated();
        return;
      }
      if (!reply.ok) throw Error("Invitation request failed.");
      await apply(reply);
    } catch {
      if (!signal.aborted) setError("invitations.requestFailed");
    } finally {
      invitationPending.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }

  function loadRequests(after?: string) {
    return operation(
      after ? `/requests?after=${after}` : "/requests",
      "GET",
      undefined,
      async (reply) => {
        const result = (await reply.json()) as InvitationRequestPage;
        if (session.current?.signal.aborted) return;
        setRequestsPage((previous) => mergeRequestsPage(previous, result, Boolean(after)));
      },
    );
  }

  function editInvitation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const email = address.trim().toLowerCase();
    if (email.length > 74 || !INVITATION_EMAIL.test(email)) {
      setError("invitations.invalidEmail");
      return;
    }
    setError(null);
    setConfirmation({ action: "send", email });
  }

  function changeInvitation(suffix: string, json?: unknown) {
    return operation(suffix, "POST", json, async (reply) => {
      const item = (await reply.json()) as Invitation;
      if (session.current?.signal.aborted) return;
      setPage((previous) => ({
        items: [item, ...(previous?.items.filter((row) => row.id !== item.id) ?? [])],
        nextCursor: previous?.nextCursor ?? null,
      }));
      if (item.status === "invited" || item.status === "sending") {
        setRequestsPage((previous) =>
          previous
            ? {
                ...previous,
                items: sortRequests(
                  previous.items.map((request) =>
                    request.id === item.id && request.status === "pending"
                      ? { ...request, status: "approved" }
                      : request,
                  ),
                ),
              }
            : previous,
        );
      }
      setConfirmation(null);
      setAddress("");
      setUpdated(item);
    });
  }

  function confirmInvitationAction() {
    if (confirmation?.action === "erase") {
      const { id, revision } = confirmation.invitation;
      void operation(`/${id}/${revision}`, "DELETE", undefined, async (reply) => {
        if (reply.status !== 204) throw Error("Unexpected invitation response");
        setPage(
          (previous) =>
            previous && {
              ...previous,
              items: previous.items.filter((item) => item.id !== id),
            },
        );
        setConfirmation(null);
      });
    } else if (confirmation?.action === "revoke") {
      const { id, revision } = confirmation.invitation;
      void changeInvitation(`/${id}/${revision}/revoke`);
    } else if (confirmation?.action === "send") {
      const { email, replaceRevision } = confirmation;
      void changeInvitation("", { email, ...(replaceRevision ? { replaceRevision } : {}) });
    } else if (confirmation?.action === "approve") {
      const { id, revision } = confirmation.request;
      void operation(`/requests/${id}/${revision}/approve`, "POST", undefined, async (reply) => {
        const result = (await reply.json()) as ApproveInvitationRequestResult;
        if (session.current?.signal.aborted) return;
        setRequestsPage((previous) =>
          previous
            ? {
                ...previous,
                items: sortRequests([
                  result.request,
                  ...previous.items.filter((row) => row.id !== result.request.id),
                ]),
              }
            : { items: [result.request], nextCursor: null },
        );
        setPage((previous) => ({
          items: [
            result.invitation,
            ...(previous?.items.filter((row) => row.id !== result.invitation.id) ?? []),
          ],
          nextCursor: previous?.nextCursor ?? null,
        }));
        setConfirmation(null);
        setUpdated(result.invitation);
      });
    } else if (confirmation?.action === "dismiss") {
      const { id, revision } = confirmation.request;
      void operation(`/requests/${id}/${revision}/dismiss`, "POST", undefined, async (reply) => {
        const updatedRequest = (await reply.json()) as InvitationRequest;
        if (session.current?.signal.aborted) return;
        setRequestsPage((previous) =>
          previous
            ? {
                ...previous,
                items: sortRequests([
                  updatedRequest,
                  ...previous.items.filter((row) => row.id !== updatedRequest.id),
                ]),
              }
            : { items: [updatedRequest], nextCursor: null },
        );
        setConfirmation(null);
      });
    } else if (confirmation?.action === "eraseRequest") {
      const { id, revision } = confirmation.request;
      void operation(`/requests/${id}/${revision}`, "DELETE", undefined, async (reply) => {
        if (reply.status !== 204) throw Error("Unexpected invitation response");
        setRequestsPage(
          (previous) =>
            previous && {
              ...previous,
              items: previous.items.filter((item) => item.id !== id),
            },
        );
        setConfirmation(null);
      });
    }
  }

  const pendingRequestCount =
    requestsPage?.items.filter((item) => item.status === "pending").length ?? 0;

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <h1 id="users-title">{t("title")}</h1>
        <p className={styles.subtitle}>{t("subtitle")}</p>
      </header>

      <section
        className={styles.panel}
        aria-labelledby="users-directory-heading"
        aria-busy={directoryBusy}
      >
        <div className={styles.listHeading}>
          <h2 id="users-directory-heading">{t("directoryHeading")}</h2>
          <button
            type="button"
            disabled={directoryBusy || directoryConfirmation !== null}
            onClick={() => void loadDirectory({ refresh: true })}
          >
            {t("refreshUsers")}
          </button>
        </div>

        {directoryConfirmation && (
          <div className={styles.confirmation}>
            <p>
              {t(
                directoryConfirmation.nextUnlimited
                  ? "confirmGrantUnlimited"
                  : "confirmRevokeUnlimited",
                { email: directoryConfirmation.user.email },
              )}
            </p>
            <div className={styles.actions}>
              <button
                type="button"
                disabled={directoryBusy}
                onClick={() => void confirmPermissionChange()}
              >
                {t(directoryConfirmation.nextUnlimited ? "grantUnlimited" : "revokeUnlimited")}
              </button>
              <button
                type="button"
                disabled={directoryBusy}
                onClick={() => setDirectoryConfirmation(null)}
              >
                {t("cancel")}
              </button>
            </div>
          </div>
        )}

        {directoryError && (
          <p className={styles.error} role="alert">
            {t(directoryError)}
          </p>
        )}
        <p className={styles.status} role="status">
          {directoryBusy
            ? t("updatingPermissions")
            : permissionUpdated
              ? t("permissionUpdated", {
                  email: permissionUpdated.email,
                  status: t(permissionUpdated.unlimited ? "geminiUnlimitedOn" : "geminiStandard"),
                })
              : null}
        </p>

        {!usersPage && directoryBusy ? (
          <p className={styles.empty}>{t("loadingUsers")}</p>
        ) : !usersPage || usersPage.items.length === 0 ? (
          <p className={styles.empty}>{t("emptyUsers")}</p>
        ) : (
          <ul className={styles.list}>
            {usersPage.items.map((item) => (
              <li key={item.ownerSubject} className={styles.row}>
                <div className={styles.details}>
                  <div className={styles.identityRow}>
                    <span className={styles.primaryName}>{item.displayName || item.email}</span>
                    {item.isCurrentUser && <span className={styles.badge}>{t("youBadge")}</span>}
                    <span className={styles.badge}>{t(`source.${item.registrationSource}`)}</span>
                    <span
                      className={
                        item.unlimitedGeminiQuota
                          ? `${styles.badge} ${styles.badgeActive}`
                          : styles.badge
                      }
                    >
                      {t(item.unlimitedGeminiQuota ? "geminiUnlimitedOn" : "geminiStandard")}
                    </span>
                  </div>
                  {item.displayName && <span className={styles.address}>{item.email}</span>}
                  <span className={styles.meta}>
                    {t("joinedAt", { date: formatEpochSeconds(item.joinedAt, locale, "—") })} ·{" "}
                    {t("lastSignInAt", {
                      date: formatEpochSeconds(item.lastSignInAt, locale, t("neverSignedIn")),
                    })}
                  </span>
                </div>
                <div className={styles.actions}>
                  <button
                    type="button"
                    disabled={directoryBusy || directoryConfirmation !== null}
                    aria-label={t(
                      item.unlimitedGeminiQuota ? "revokeUnlimitedFor" : "grantUnlimitedFor",
                      { email: item.email },
                    )}
                    onClick={() =>
                      setDirectoryConfirmation({
                        user: item,
                        nextUnlimited: !item.unlimitedGeminiQuota,
                      })
                    }
                  >
                    {t(item.unlimitedGeminiQuota ? "revokeUnlimited" : "grantUnlimited")}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
        {usersPage?.nextCursor && (
          <div>
            <button
              type="button"
              disabled={directoryBusy || directoryConfirmation !== null}
              onClick={() => void loadDirectory({ after: usersPage.nextCursor ?? undefined })}
            >
              {t("moreUsers")}
            </button>
          </div>
        )}
      </section>

      {invitationManagement && (
        <section
          className={styles.panel}
          aria-labelledby="users-invitations-heading"
          aria-busy={busy}
        >
          <h2 id="users-invitations-heading">{t("invitations.title")}</h2>
          <form className={styles.form} onSubmit={editInvitation}>
            <label htmlFor="users-invite-email">{t("invitations.email")}</label>
            <div className={styles.actions}>
              <input
                type="email"
                id="users-invite-email"
                autoComplete="off"
                required
                maxLength={74}
                value={address}
                disabled={busy || !page || confirmation !== null}
                onChange={(event) => setAddress(event.target.value)}
              />
              <button type="submit" disabled={busy || !page || confirmation !== null}>
                {t("invitations.review")}
              </button>
            </div>
          </form>
          {confirmation && (
            <div className={styles.confirmation}>
              <p>
                {(() => {
                  const copy = confirmationText(confirmation);
                  return t(copy.key, { email: copy.email });
                })()}
              </p>
              <div className={styles.actions}>
                <button type="button" onClick={confirmInvitationAction} disabled={busy}>
                  {t(`invitations.${confirmation.action}`)}
                </button>
                <button type="button" onClick={() => setConfirmation(null)} disabled={busy}>
                  {t("cancel")}
                </button>
              </div>
            </div>
          )}
          {error && (
            <p className={styles.error} role="alert">
              {t(error)}
            </p>
          )}
          <p className={styles.status} role="status">
            {busy
              ? t("invitations.working")
              : updated
                ? t("invitations.updated", {
                    email: updated.email,
                    status: t(`invitations.status.${updated.status}`),
                  })
                : null}
          </p>
          {requestsPage && (
            <div className={styles.section}>
              <div className={styles.listHeading}>
                <h3>
                  {t("invitations.requestsHeading")} ({pendingRequestCount})
                </h3>
                <button
                  type="button"
                  disabled={busy || confirmation !== null}
                  onClick={() => void loadRequests()}
                >
                  {t("invitations.refreshRequests")}
                </button>
              </div>
              {requestsPage.items.length === 0 ? (
                <p className={styles.empty}>{t("invitations.requestsEmpty")}</p>
              ) : (
                <ul className={styles.list}>
                  {requestsPage.items.map((item) => (
                    <li key={item.id} className={styles.row}>
                      <div className={styles.details}>
                        <span className={styles.address}>{item.email}</span>
                        <span className={styles.state}>
                          {t(`invitations.requestStatus.${item.status}`)} ·{" "}
                          {t(`invitations.notificationStatus.${item.notificationStatus}`)}
                          {item.requestCount > 1
                            ? ` · ${t("invitations.requestCountLabel", { count: item.requestCount })}`
                            : ""}
                        </span>
                        {item.note && <p className={styles.note}>{item.note}</p>}
                      </div>
                      <div className={styles.actions}>
                        {item.status === "pending" ? (
                          <>
                            <button
                              type="button"
                              disabled={busy || confirmation !== null}
                              onClick={() => setConfirmation({ action: "approve", request: item })}
                              aria-label={t("invitations.approveFor", { email: item.email })}
                            >
                              {t("invitations.approve")}
                            </button>
                            <button
                              type="button"
                              disabled={busy || confirmation !== null}
                              onClick={() => setConfirmation({ action: "dismiss", request: item })}
                              aria-label={t("invitations.dismissFor", { email: item.email })}
                            >
                              {t("invitations.dismiss")}
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            disabled={busy || confirmation !== null}
                            onClick={() =>
                              setConfirmation({ action: "eraseRequest", request: item })
                            }
                            aria-label={t("invitations.eraseRequestFor", { email: item.email })}
                          >
                            {t("invitations.eraseRequest")}
                          </button>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              {requestsPage.nextCursor && (
                <button
                  type="button"
                  disabled={busy || confirmation !== null}
                  onClick={() => void loadRequests(requestsPage.nextCursor ?? undefined)}
                >
                  {t("invitations.moreRequests")}
                </button>
              )}
            </div>
          )}
          {page ? (
            <div className={styles.section}>
              <div className={styles.listHeading}>
                <h3>{t("invitations.list")}</h3>
                <button
                  type="button"
                  disabled={busy || confirmation !== null}
                  onClick={() => void loadAllInvitations()}
                >
                  {t("invitations.refresh")}
                </button>
              </div>
              {page.items.length === 0 ? (
                <p className={styles.empty}>{t("invitations.empty")}</p>
              ) : (
                <ul className={styles.list}>
                  {page.items.map((item) => (
                    <li key={item.id} className={styles.row}>
                      <div>
                        <span className={styles.address}>{item.email}</span>
                        <span className={styles.state}>
                          {t(`invitations.status.${item.status}`)}
                        </span>
                      </div>
                      <div className={styles.actions}>
                        {item.canRetry && (
                          <button
                            type="button"
                            disabled={busy || confirmation !== null}
                            onClick={() =>
                              void changeInvitation(`/${item.id}/${item.revision}/retry`)
                            }
                            aria-label={t("invitations.retryFor", { email: item.email })}
                          >
                            {t("invitations.retry")}
                          </button>
                        )}
                        {item.canRevoke && (
                          <button
                            type="button"
                            disabled={busy || confirmation !== null}
                            onClick={() => setConfirmation({ action: "revoke", invitation: item })}
                            aria-label={t("invitations.revokeFor", { email: item.email })}
                          >
                            {t("invitations.revoke")}
                          </button>
                        )}
                        {(item.status === "expired" || item.status === "revoked") && (
                          <>
                            <button
                              type="button"
                              disabled={busy || confirmation !== null}
                              onClick={() =>
                                setConfirmation({
                                  action: "send",
                                  email: item.email,
                                  replaceRevision: item.revision,
                                })
                              }
                              aria-label={t("invitations.reissueFor", { email: item.email })}
                            >
                              {t("invitations.reissue")}
                            </button>
                            <button
                              type="button"
                              disabled={busy || confirmation !== null}
                              onClick={() => setConfirmation({ action: "erase", invitation: item })}
                              aria-label={t("invitations.eraseFor", { email: item.email })}
                            >
                              {t("invitations.erase")}
                            </button>
                          </>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              {page.nextCursor && (
                <button
                  type="button"
                  disabled={busy || confirmation !== null}
                  onClick={() => void loadAllInvitations(page.nextCursor ?? undefined)}
                >
                  {t("invitations.more")}
                </button>
              )}
            </div>
          ) : (
            !busy && (
              <div>
                <button type="button" onClick={() => void loadAllInvitations()}>
                  {t("invitations.refresh")}
                </button>
              </div>
            )
          )}
        </section>
      )}
    </div>
  );
}

export default function UserManagementPanel({ active = true }: { active?: boolean } = {}) {
  const { ownerCapabilities, status, sessionKey, canManageUsers, refreshPermissions } = useAuth();
  if (!canManageUsers || status !== "authenticated" || !sessionKey) return null;
  return (
    <UserManagementContent
      key={sessionKey}
      sessionKey={sessionKey}
      active={active}
      invitationManagement={Boolean(ownerCapabilities?.invitationManagement)}
      onPermissionsUpdated={refreshPermissions}
    />
  );
}
