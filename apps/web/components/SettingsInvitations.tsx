"use client";

import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, type FormEvent } from "react";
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
import styles from "./SettingsInvitations.module.css";

type Confirmation =
  | { action: "send"; email: string; replaceRevision?: string }
  | { action: "revoke" | "erase"; invitation: Invitation }
  | { action: "approve" | "dismiss" | "eraseRequest"; request: InvitationRequest };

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

function confirmationText(confirmation: Confirmation): {
  key:
    | "confirmSend"
    | "confirmApprove"
    | "confirmDismiss"
    | "confirmEraseRequest"
    | "confirmRevoke"
    | "confirmErase";
  email: string;
} {
  switch (confirmation.action) {
    case "send":
      return { key: "confirmSend", email: confirmation.email };
    case "approve":
      return { key: "confirmApprove", email: confirmation.request.email };
    case "dismiss":
      return { key: "confirmDismiss", email: confirmation.request.email };
    case "eraseRequest":
      return { key: "confirmEraseRequest", email: confirmation.request.email };
    case "revoke":
      return { key: "confirmRevoke", email: confirmation.invitation.email };
    case "erase":
      return { key: "confirmErase", email: confirmation.invitation.email };
  }
}

function Invitations({ sessionKey }: { sessionKey: string }) {
  const { requestPrivate } = useAuth();
  const t = useTranslations("settings.invitations");
  const [allowed, setAllowed] = useState(false);
  const [page, setPage] = useState<InvitationPage | null>(null);
  const [requestsPage, setRequestsPage] = useState<InvitationRequestPage | null>(null);
  const [address, setAddress] = useState("");
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<"invalidEmail" | "requestFailed" | null>(null);
  const [updated, setUpdated] = useState<Invitation | null>(null);
  const session = useRef<AbortController | null>(null);
  const pending = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    session.current = controller;
    void requestPrivate("user", `${WORKSPACE_INVITATIONS}/capability`, sessionKey, {
      signal: controller.signal,
    })
      .then((reply) => (reply.ok ? reply.json() : null))
      .then((value) => {
        if (!controller.signal.aborted) setAllowed(value?.canManageInvitations === true);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [requestPrivate, sessionKey]);

  function resetForbidden() {
    setAllowed(false);
    setPage(null);
    setRequestsPage(null);
    setAddress("");
    setConfirmation(null);
  }

  async function operation(
    suffix: string,
    method: "GET" | "POST" | "DELETE",
    json: unknown,
    apply: (response: Response) => Promise<void>,
  ) {
    const signal = session.current?.signal;
    if (!signal || signal.aborted || pending.current) return;
    pending.current = true;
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
        resetForbidden();
        return;
      }
      if (!reply.ok) throw Error("Invitation request failed.");
      await apply(reply);
    } catch {
      if (!signal.aborted) setError("requestFailed");
    } finally {
      pending.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }

  async function loadAll(after?: string) {
    const signal = session.current?.signal;
    if (!signal || signal.aborted || pending.current) return;
    pending.current = true;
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
        resetForbidden();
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
      if (!signal.aborted) setError("requestFailed");
    } finally {
      pending.current = false;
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

  function edit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const email = address.trim().toLowerCase();
    if (email.length > 74 || !INVITATION_EMAIL.test(email)) {
      setError("invalidEmail");
      return;
    }
    setError(null);
    setConfirmation({ action: "send", email });
  }

  function change(suffix: string, json?: unknown) {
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

  function confirm() {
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
      void change(`/${id}/${revision}/revoke`);
    } else if (confirmation?.action === "send") {
      const { email, replaceRevision } = confirmation;
      void change("", { email, ...(replaceRevision ? { replaceRevision } : {}) });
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

  if (!allowed) return null;

  const pendingRequestCount =
    requestsPage?.items.filter((item) => item.status === "pending").length ?? 0;

  return (
    <section className={styles.panel} aria-labelledby="settings-user-management">
      <h2 id="settings-user-management">{t("title")}</h2>
      <details
        onToggle={(event) => {
          if (event.currentTarget.open && !page) void loadAll();
        }}
      >
        <summary>{t("inviteUser")}</summary>
        <div className={styles.content} aria-busy={busy}>
          <form className={styles.form} onSubmit={edit}>
            <label htmlFor="settings-invite-email">{t("email")}</label>
            <div className={styles.actions}>
              <input
                type="email"
                id="settings-invite-email"
                autoComplete="off"
                required
                maxLength={74}
                value={address}
                disabled={busy || !page || confirmation !== null}
                onChange={(event) => setAddress(event.target.value)}
              />
              <button type="submit" disabled={busy || !page || confirmation !== null}>
                {t("review")}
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
                <button type="button" onClick={confirm} disabled={busy}>
                  {t(confirmation.action)}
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
              ? t("working")
              : updated
                ? t("updated", {
                    email: updated.email,
                    status: t(`status.${updated.status}`),
                  })
                : null}
          </p>
          {requestsPage && (
            <div className={styles.section}>
              <div className={styles.listHeading}>
                <h3>
                  {t("requestsHeading")} ({pendingRequestCount})
                </h3>
                <button
                  type="button"
                  disabled={busy || confirmation !== null}
                  onClick={() => void loadRequests()}
                >
                  {t("refreshRequests")}
                </button>
              </div>
              {requestsPage.items.length === 0 ? (
                <p className={styles.empty}>{t("requestsEmpty")}</p>
              ) : (
                <ul className={styles.list}>
                  {requestsPage.items.map((item) => (
                    <li key={item.id} className={styles.row}>
                      <div className={styles.details}>
                        <span className={styles.address}>{item.email}</span>
                        <span className={styles.state}>
                          {t(`requestStatus.${item.status}`)} ·{" "}
                          {t(`notificationStatus.${item.notificationStatus}`)}
                          {item.requestCount > 1
                            ? ` · ${t("requestCountLabel", { count: item.requestCount })}`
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
                              aria-label={t("approveFor", { email: item.email })}
                            >
                              {t("approve")}
                            </button>
                            <button
                              type="button"
                              disabled={busy || confirmation !== null}
                              onClick={() => setConfirmation({ action: "dismiss", request: item })}
                              aria-label={t("dismissFor", { email: item.email })}
                            >
                              {t("dismiss")}
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            disabled={busy || confirmation !== null}
                            onClick={() =>
                              setConfirmation({ action: "eraseRequest", request: item })
                            }
                            aria-label={t("eraseRequestFor", { email: item.email })}
                          >
                            {t("eraseRequest")}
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
                  {t("moreRequests")}
                </button>
              )}
            </div>
          )}
          {page ? (
            <div className={styles.section}>
              <div className={styles.listHeading}>
                <h3>{t("list")}</h3>
                <button
                  type="button"
                  disabled={busy || confirmation !== null}
                  onClick={() => void loadAll()}
                >
                  {t("refresh")}
                </button>
              </div>
              {page.items.length === 0 ? (
                <p className={styles.empty}>{t("empty")}</p>
              ) : (
                <ul className={styles.list}>
                  {page.items.map((item) => (
                    <li key={item.id} className={styles.row}>
                      <div>
                        <span className={styles.address}>{item.email}</span>
                        <span className={styles.state}>{t(`status.${item.status}`)}</span>
                      </div>
                      <div className={styles.actions}>
                        {item.canRetry && (
                          <button
                            type="button"
                            disabled={busy || confirmation !== null}
                            onClick={() => void change(`/${item.id}/${item.revision}/retry`)}
                            aria-label={t("retryFor", { email: item.email })}
                          >
                            {t("retry")}
                          </button>
                        )}
                        {item.canRevoke && (
                          <button
                            type="button"
                            disabled={busy || confirmation !== null}
                            onClick={() => setConfirmation({ action: "revoke", invitation: item })}
                            aria-label={t("revokeFor", { email: item.email })}
                          >
                            {t("revoke")}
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
                              aria-label={t("reissueFor", { email: item.email })}
                            >
                              {t("reissue")}
                            </button>
                            <button
                              type="button"
                              disabled={busy || confirmation !== null}
                              onClick={() => setConfirmation({ action: "erase", invitation: item })}
                              aria-label={t("eraseFor", { email: item.email })}
                            >
                              {t("erase")}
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
                  onClick={() => void loadAll(page.nextCursor ?? undefined)}
                >
                  {t("more")}
                </button>
              )}
            </div>
          ) : (
            !busy && (
              <button type="button" onClick={() => void loadAll()}>
                {t("refresh")}
              </button>
            )
          )}
        </div>
      </details>
    </section>
  );
}

export default function SettingsInvitations() {
  const { ownerCapabilities, status, sessionKey } = useAuth();
  if (!ownerCapabilities?.invitationManagement || status !== "authenticated" || !sessionKey)
    return null;
  return <Invitations key={sessionKey} sessionKey={sessionKey} />;
}
