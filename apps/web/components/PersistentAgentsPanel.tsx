"use client";
import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { ExecutionRoute, ProviderId } from "@/lib/connection-summary";
import { useAuth } from "./AuthProvider";
import type { HoldingsWorkspace } from "./useHoldingsWorkspace";
import type { PersistentWorkspaceModel } from "./usePersistentWorkspace";
import {
  DEFAULT_CONNECTION_SECONDS,
  TEMPORARY_CONNECTION_SECONDS,
  type PersistentConnection,
  type PersistentConnectionView,
  type PersistentTask,
} from "@/lib/persistent-experience-controller";
import {
  agentAuthorizationHandoff,
  type AgentAuthorizationHandoff,
} from "@/lib/agent-authorization";
import {
  nativeHandoff,
  connectNativeOwnerBridge,
  type NativeOwnerBridge,
} from "@/lib/native-owner-bridge";
import { providerGroups } from "@/lib/provider-groups";
import { isMobileClient, providerLinkTargetProps, providerOutboundUrl } from "@/lib/provider-links";
import { BRANDED_AGENT_ORIGIN } from "@/lib/agent-connections";
import { ProviderMark } from "./ProviderMark";
import { useWorkSubscription } from "./useWorkSubscription";
import { ReportDialog } from "./ReportDialog";
import { LoadingIndicator, InlineError } from "./WorkspaceFeedback";
import styles from "./AgentsPanel.module.css";
const CONTRACT = "folioview.agent-workspace.v2.0";
const PUBLIC_MUSE_CLIENT_ID = "foliocrew-muse-prod";
const accountAction = {
  accountConnecting: null,
  accountLinkExpired: "retryAccountLink",
  pairingNeeded: "finishPairing",
  accountRelinkNeeded: "relinkAccount",
} as const;
type Json = Record<string, any>;
const PROVIDER_LABELS: Record<string, string> = {
  muse: "Muse",
  chatgpt: "ChatGPT",
  claude: "Claude",
  gemini: "Gemini",
};
const providerName = (provider: string) => PROVIDER_LABELS[provider] ?? "Muse";
function stateBadgeTone(stateKey: string): "connected" | "warning" | "danger" | "neutral" {
  switch (stateKey) {
    case "connected":
      return "connected";
    case "notConnected":
    case "expiring":
    case "accountConnecting":
    case "pairingNeeded":
    case "upgradeNeeded":
    case "passkeyRequired":
      return "warning";
    case "reauthorize":
    case "accountRelinkNeeded":
    case "accountLinkExpired":
    case "reviewRequired":
    case "statusUnavailable":
      return "danger";
    default:
      return "neutral";
  }
}
export function AgentConnectionDuration({
  seconds,
  pending,
  busy,
  onChange,
}: {
  seconds: number;
  pending: boolean;
  busy: boolean;
  onChange: (seconds: number) => void;
}) {
  const t = useTranslations("agentAccess");
  return (
    <>
      <label className={styles.durationChoice}>
        {t("durationLabel")}
        <select
          value={seconds}
          disabled={pending || busy}
          onChange={(e) => {
            const seconds = Number(e.target.value);
            if ([DEFAULT_CONNECTION_SECONDS, TEMPORARY_CONNECTION_SECONDS].includes(seconds))
              onChange(seconds);
          }}
        >
          <option value={DEFAULT_CONNECTION_SECONDS}>{t("duration90Days")}</option>
          <option value={TEMPORARY_CONNECTION_SECONDS}>{t("duration15Minutes")}</option>
        </select>
      </label>
      {pending && <p className={styles.note}>{t("durationPending")}</p>}
    </>
  );
}
export function PersistentAgentsPanel({
  workspace,
  model,
  origin,
  hubOrigin,
  brandOrigin,
  active,
}: {
  workspace: HoldingsWorkspace;
  model: PersistentWorkspaceModel;
  origin: string | null;
  hubOrigin?: string | null;
  brandOrigin?: string | null;
  active: boolean;
}) {
  const t = useTranslations("agentAccess"),
    locale = useLocale(),
    auth = useAuth();
  const mobileClient = isMobileClient();
  const linkTargetProps = providerLinkTargetProps(mobileClient);
  const [accountBusy, setAccountBusy] = useState(false);
  const [bridge, setBridge] = useState<NativeOwnerBridge | null>(null),
    [account, setAccount] = useState<{ owner: string; value: Json } | null>(null),
    [confirmedAccount, setConfirmedAccount] = useState<{ owner: string; provider: string } | null>(
      null,
    ),
    [help, setHelp] = useState<string | null>(null),
    [copiedMessage, setCopiedMessage] = useState<string | null>(null),
    [handoffReady, setHandoffReady] = useState(false),
    [linkError, setLinkError] = useState(false),
    [readingAuthorization, setReadingAuthorization] = useState(false),
    [moreOptionsOpen, setMoreOptionsOpen] = useState(false),
    [approvedProvider, setApprovedProvider] = useState<string | null>(null),
    [actionBusyProvider, setActionBusyProvider] = useState<string | null>(null),
    [includeHoldingsV4, setIncludeHoldingsV4] = useState(false),
    [byokInputs, setByokInputs] = useState<Record<string, string>>({}),
    [claudeCurlInput, setClaudeCurlInput] = useState(""),
    [revokedNoticeProvider, setRevokedNoticeProvider] = useState<string | null>(null),
    [now, setNow] = useState(() => Date.now() / 1000);
  const handoff = useRef<AgentAuthorizationHandoff | null>(null),
    reviewedHandoff = useRef<{ value: AgentAuthorizationHandoff; scope: string } | null>(null),
    oldOwner = useRef(model.owner);
  const scope =
    model.owner && workspace.owner === model.owner && workspace.phase === "unlocked"
      ? `${model.owner}:${workspace.vault?.vaultId ?? "unavailable"}:${workspace.vaultGeneration}`
      : null;
  const live = useRef({ scope, owner: model.owner, active, unlocked: model.unlocked });
  live.current = { scope, owner: model.owner, active, unlocked: model.unlocked };
  const [authorization, setAuthorization] = useState<{
    scope: string;
    value: Json;
    selected: string[];
    lifetimeSeconds: number;
  } | null>(null);
  const invitationExpiresAt =
    authorization?.scope === scope ? authorization?.value.setup?.expiresAt : undefined;
  const nextClockUpdate = model.views.reduce(
    (next, { credential }) => {
      const expiry = credential?.expiresAt;
      return expiry > now ? Math.min(next, expiry) : next;
    },
    invitationExpiresAt > now ? Math.min(invitationExpiresAt, now + 60) : now + 60,
  );
  useEffect(() => {
    if (!active || !model.unlocked) return;
    const timer = setTimeout(
      () => setNow(Date.now() / 1000),
      Math.max(0, Math.ceil(nextClockUpdate * 1000 - Date.now())),
    );
    return () => clearTimeout(timer);
  }, [active, model.unlocked, nextClockUpdate]);
  useEffect(() => {
    reviewedHandoff.current = null;
    setAuthorization(null);
    setApprovedProvider(null);
    setRevokedNoticeProvider(null);
  }, [scope]);
  useEffect(() => {
    if (oldOwner.current && oldOwner.current !== model.owner) {
      handoff.current = null;
      reviewedHandoff.current = null;
      setHandoffReady(false);
      setAccount(null);
      setConfirmedAccount(null);
    }
    oldOwner.current = model.owner;
  }, [model.owner]);
  useEffect(() => {
    if (!active || !origin) return;
    const trusted = hubOrigin && brandOrigin ? [hubOrigin, brandOrigin] : (hubOrigin ?? origin);
    try {
      const value = agentAuthorizationHandoff(window.location.hash, trusted);
      if (value) {
        handoff.current = value;
        setHandoffReady(true);
        setMoreOptionsOpen(false);
        setApprovedProvider(null);
        window.history.replaceState(null, "", "/agents");
      }
    } catch {
      setLinkError(true);
      window.history.replaceState(null, "", "/agents");
    }
    const abort = new AbortController();
    let attached: NativeOwnerBridge | null = null;
    try {
      const value = nativeHandoff(window.location.search);
      if (value) {
        setConfirmedAccount(null);
        void connectNativeOwnerBridge(value, trusted, abort.signal)
          .then((v) => {
            if (abort.signal.aborted) v.close();
            else {
              attached = v;
              setBridge(v);
            }
          })
          .catch(() => {
            if (!abort.signal.aborted) setLinkError(true);
          });
      }
    } catch {
      setLinkError(true);
    }
    return () => {
      abort.abort();
      attached?.close();
      setBridge(null);
    };
  }, [active, origin, hubOrigin, brandOrigin]);
  useEffect(() => {
    if (!bridge || !model.owner || !active) return;
    const owner = model.owner,
      abort = new AbortController();
    void auth
      .requestNativeAccount(bridge, "pending", { contractVersion: CONTRACT }, owner, abort.signal)
      .then((value) => {
        if (!abort.signal.aborted && live.current.owner === owner)
          setAccount({ owner, value: value as Json });
      })
      .catch(() => {
        if (!abort.signal.aborted) setLinkError(true);
      });
    return () => abort.abort();
  }, [bridge, model.owner, active, auth.requestNativeAccount]);
  const { execute, reload } = model;
  const readAuthorization = useCallback(async () => {
    const original = live.current.scope,
      value = handoff.current;
    if (!original || !value || !live.current.unlocked) return;
    reviewedHandoff.current = { value, scope: original };
    setReadingAuthorization(true);
    const reviewed = await execute((c) => c.inspectAuthorization(value), "authorization");
    setReadingAuthorization(false);
    if (live.current.active && live.current.scope === original && handoff.current === value) {
      if (reviewed) {
        setAuthorization({
          scope: original,
          value: reviewed,
          lifetimeSeconds: reviewed.pendingLifetimeSeconds ?? DEFAULT_CONNECTION_SECONDS,
          selected: reviewed.renewing
            ? reviewed.tasks.map((task: PersistentTask) => task.taskId)
            : [],
        });
      } else if (!live.current.unlocked) {
        reviewedHandoff.current = null;
      }
      if (reviewed) void reload(false);
    }
  }, [execute, reload]);
  useEffect(() => {
    const value = handoff.current;
    if (!active || !model.unlocked || model.busy || !scope || !handoffReady || !value) return;
    if (reviewedHandoff.current?.value === value && reviewedHandoff.current.scope === scope) return;
    void readAuthorization();
  }, [active, model.unlocked, model.busy, scope, handoffReady, readAuthorization]);
  const approveAccount = async () => {
    if (!bridge || !model.owner || !currentAccount || !accountVault || accountBusy) return;
    const owner = model.owner;
    setAccountBusy(true);
    try {
      await auth.requestNativeAccount(
        bridge,
        "approve",
        { contractVersion: CONTRACT, vaultId: accountVault.vaultId },
        owner,
      );
      if (live.current.owner !== owner || !live.current.active) return;
      setAccount(null);
      setConfirmedAccount({ owner, provider: currentAccount.provider });
      bridge.close();
      setBridge(null);
      window.history.replaceState(null, "", "/agents");
      if (live.current.scope) await model.reload();
    } catch {
      if (live.current.owner === owner) setLinkError(true);
    } finally {
      setAccountBusy(false);
    }
  };
  const confirmAuthorization = async () => {
    const value = authorization?.scope === scope ? authorization : null,
      secret = handoff.current;
    if (!value || !secret) return;
    if (invitationExpiresAt <= Date.now() / 1000) {
      setNow(Date.now() / 1000);
      return;
    }
    const result = await model.execute(
      (c) => c.authorize(secret, value.value, value.selected, value.lifetimeSeconds),
      "authorization",
    );
    if (result && live.current.scope === value.scope) {
      handoff.current = null;
      reviewedHandoff.current = null;
      setHandoffReady(false);
      setAuthorization(null);
      setCopiedMessage(null);
      setApprovedProvider(value.value.connection.provider);
      await model.reload();
    }
  };
  const date = (value: number) =>
    new Intl.DateTimeFormat(
      locale,
      Math.abs(value - now) <= 86400
        ? { dateStyle: "medium", timeStyle: "short" }
        : { dateStyle: "medium" },
    ).format(value * 1000);
  function credentialExpiry(view: PersistentConnectionView | null, relink: boolean) {
    const credential = view?.credential;
    if (
      !model.unlocked ||
      view?.connection.status !== "active" ||
      !credential?.expiresAt ||
      !["active", "expiring", "expired"].includes(credential.status)
    )
      return null;
    const expired = credential.status === "expired" || credential.expiresAt <= now;
    return t(expired ? "expiredAt" : relink ? "executionExpires" : "expires", {
      date: date(credential.expiresAt),
    });
  }
  const status = (view: (typeof model.views)[number]) => {
    const value = view.credential;
    if (!value) return "statusUnavailable";
    if (!["active", "expiring"].includes(value.status) || value.expiresAt <= now)
      return "reauthorize";
    return value.expiresAt - now <= 604800 ? "expiring" : "connected";
  };
  const ready = model.unlocked && model.loaded,
    readError = model.loadError,
    refreshing = model.loading,
    checking = model.unlocked && !ready && !readError,
    canChangeConnection = ready && !readError && !model.busy;
  const groups = providerGroups(ready ? model.views : [], ready ? model.providerStates : {}, now);
  const workView = groups.find((g) => g.provider === "chatgpt")?.current;
  const work = useWorkSubscription(
    active ? scope : null,
    workspace.vault?.vaultId,
    workView && ["connected", "expiring"].includes(status(workView))
      ? workView.connection.connectionId
      : undefined,
    async (path, signal) => {
      const response = await auth.requestPrivate("agent-hub", path, model.owner!, {
        signal,
        headers: { "X-FolioView-Contract": CONTRACT },
      });
      if (!response.ok) throw Error("work_subscription_read_failed");
      return response.json();
    },
    model.workEvents,
    model.revision,
  );
  const helpGroup = groups.find((group) => group.provider === help);
  const helpHasConnection = Boolean(helpGroup?.current || helpGroup?.accountStep);
  const helpIsPairing = helpGroup?.accountStep === "pairingNeeded";
  const helpIsRelink = helpGroup?.accountStep === "accountRelinkNeeded";
  const connectorOrigin = brandOrigin ?? origin;
  const connectorAddress = connectorOrigin ? `${connectorOrigin}/mcp/v4` : null;
  const museClientId =
    help === "muse" && !helpIsPairing && !helpIsRelink && connectorOrigin === BRANDED_AGENT_ORIGIN
      ? PUBLIC_MUSE_CLIENT_ID
      : null;
  const workSubscriptionPromptV4 = t("workSubscriptionPromptV4");
  const connectionPrompt =
    help && helpIsPairing
      ? t("pairingPrompt")
      : connectorAddress && help && help !== "gemini"
        ? help === "chatgpt"
          ? t("chatgptConnectionPrompt", { address: connectorAddress })
          : help === "claude"
            ? t("claudeConnectionPrompt", { address: connectorAddress })
            : museClientId
              ? t("museConnectionPromptWithClient", {
                  address: connectorAddress,
                  clientId: museClientId,
                })
              : t("museConnectionPrompt", { address: connectorAddress })
        : null;
  const finishConnectionMessage = t("finishConnectionPrompt");
  const copyMessage = async (message: string) => {
    try {
      await navigator.clipboard.writeText(message);
      setCopiedMessage(message);
    } catch {
      setCopiedMessage(null);
    }
  };
  const needsPasskey = workspace.phase === "needs-vault";
  const checkingPasskey = workspace.phase === "checking";
  const taskLink = (event: MouseEvent<HTMLAnchorElement>, taskId: string) => {
    if (
      event.button === 0 &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.shiftKey &&
      !event.altKey
    ) {
      event.preventDefault();
      window.history.pushState(null, "", `/tasks#task/${taskId}`);
    }
  };
  const currentAuthorization =
      model.unlocked && authorization?.scope === scope ? authorization : null,
    invitationExpired =
      handoffReady && (invitationExpiresAt <= now || model.error === "invitation_expired"),
    currentAccount = account?.owner === model.owner ? account.value : null;
  // Account OAuth only links a signed-in user's existing vault. The separate
  // Agent pairing operation still signs in the unlocked Owner Worker.
  const accountVault =
    currentAccount &&
    workspace.authenticated &&
    workspace.owner === model.owner &&
    (workspace.phase === "locked" || workspace.phase === "unlocked")
      ? workspace.vault
      : null;
  const accountConfirmed = Boolean(model.owner && confirmedAccount?.owner === model.owner);
  const refreshConnections = () => {
    setConfirmedAccount(null);
    if (!model.workEvents) work.refresh();
    void model.reload();
  };
  const cancel = () => {
    handoff.current = null;
    reviewedHandoff.current = null;
    setHandoffReady(false);
    setAuthorization(null);
  };
  const loadState =
    !workspace.authenticated ||
    !model.unlocked ||
    workspace.phase !== "unlocked" ||
    workspace.owner !== model.owner
      ? "locked"
      : readError || linkError || model.error
        ? "error"
        : !active ||
            !origin ||
            refreshing ||
            checking ||
            model.busy ||
            !ready ||
            model.displayState !== "ready"
          ? "loading"
          : "ready";
  return (
    <section
      className={styles.panel}
      aria-labelledby="agent-access-title"
      data-load-scope="agent-connections"
      data-load-state={loadState}
      aria-busy={checking || refreshing || model.busy}
    >
      <header className={styles.heading}>
        <div>
          <h1 id="agent-access-title">{t("title")}</h1>
          <p>{t("description")}</p>
        </div>
        <button
          className={styles.secondary}
          disabled={model.busy || model.loading}
          onClick={refreshConnections}
        >
          {t("refresh")}
        </button>
      </header>
      {!workspace.authenticated ? (
        <div className={styles.unlock}>
          <p>{t("signInHelp")}</p>
          <button className={styles.primary} onClick={() => void workspace.signIn()}>
            {t("signIn")}
          </button>
        </div>
      ) : !model.unlocked && !accountVault && !accountConfirmed ? (
        <div className={styles.unlock}>
          <p role={checkingPasskey ? "status" : undefined}>
            {t(checkingPasskey ? "loading" : needsPasskey ? "setUpPasskeyHelp" : "unlockHelp")}
          </p>
          {checkingPasskey ? null : workspace.phase === "needs-device" ? (
            <a href="/settings">{t("deviceNeeded")}</a>
          ) : (
            <button
              className={styles.primary}
              disabled={Boolean(workspace.busy || (needsPasskey && !workspace.vaultConfigured))}
              onClick={() =>
                void (needsPasskey
                  ? workspace.create()
                  : workspace.unlock({ forResults: true, enableState: true }))
              }
            >
              {t(needsPasskey ? "setUpPasskey" : "unlock")}
            </button>
          )}
          {needsPasskey && workspace.error && (
            <a href="/settings#settings-security-title">{t("passkeySettings")}</a>
          )}
        </div>
      ) : null}
      {model.waitingForService && <p role="status">{t("waitingForService")}</p>}
      {(linkError || (model.error && model.error !== "invitation_expired" && !model.loadError)) && (
        <p role="alert" className={styles.warning}>
          {t(
            model.error === "review_changed"
              ? "reviewChanged"
              : model.error === "persistent_operation_pending"
                ? "continueHelp"
                : "requestFailed",
          )}
        </p>
      )}
      {currentAccount && (
        <div className={styles.setup}>
          <h2>
            {t("accountTitle", { provider: providerName(currentAccount.provider ?? "muse") })}
          </h2>
          <p>{t("accountHelp")}</p>
          <button
            className={styles.primary}
            disabled={accountBusy || !accountVault}
            onClick={() => void approveAccount()}
          >
            {t("confirmAccount")}
          </button>
        </div>
      )}
      {accountConfirmed && (
        <div className={styles.setup}>
          <h2>{t("accountConfirmed")}</h2>
          <p role="status">{t("accountReturnHelp")}</p>
          <button className={styles.primary} onClick={() => window.close()}>
            {t("returnToAuthorization")}
          </button>
        </div>
      )}
      {approvedProvider && model.unlocked && (
        <div className={`${styles.setup} ${styles.authorization}`}>
          <h2 role="status">{t("authorizationSaved")}</h2>
          <p id="finish-agent-instructions">
            {t("returnAfterAuthorization", { provider: providerName(approvedProvider) })}
          </p>
          <textarea
            aria-label={t("connectionMessage")}
            aria-describedby="finish-agent-instructions"
            className={styles.connectMessage}
            rows={3}
            value={finishConnectionMessage}
            readOnly
          />
          <button className={styles.secondary} onClick={() => copyMessage(finishConnectionMessage)}>
            {t(copiedMessage === finishConnectionMessage ? "copied" : "copyConnectionMessage")}
          </button>
        </div>
      )}
      {handoffReady && (
        <div className={`${styles.setup} ${styles.authorization}`}>
          <h2>{t("authorizeTitle")}</h2>
          {invitationExpired ? (
            <p role="status">{t("invitationExpired")}</p>
          ) : !currentAuthorization ? (
            <p role="status">
              {t(readingAuthorization ? "preparingAuthorization" : "authorizeHelp")}
            </p>
          ) : (
            <>
              <p>
                {currentAuthorization.value.providerState
                  ? t(
                      currentAuthorization.value.providerState.retirementCandidates.length
                        ? "replaceReview"
                        : "newConnectionReview",
                      {
                        count: currentAuthorization.value.providerState.retirementCandidates.length,
                        provider: providerName(currentAuthorization.value.connection.provider),
                      },
                    )
                  : t(currentAuthorization.value.renewing ? "restoreHelp" : "chooseTasks", {
                      provider: providerName(currentAuthorization.value.connection.provider),
                    })}
              </p>
              {invitationExpiresAt && (
                <p className={styles.note}>
                  {t("invitationDeadline", {
                    time: new Intl.DateTimeFormat(locale, { timeStyle: "medium" }).format(
                      invitationExpiresAt * 1000,
                    ),
                  })}
                </p>
              )}
              {currentAuthorization.value.providerState && (
                <p className={styles.note}>{t("taskReview")}</p>
              )}
              {!currentAuthorization.value.providerState &&
                (currentAuthorization.value.tasks.length ? (
                  <ul className={styles.taskChoices}>
                    {currentAuthorization.value.tasks.map((task: PersistentTask) => (
                      <li key={task.taskId}>
                        {currentAuthorization.value.renewing ? (
                          <span>{task.title}</span>
                        ) : (
                          <label>
                            <input
                              type="checkbox"
                              checked={currentAuthorization.selected.includes(task.taskId)}
                              onChange={(e) =>
                                setAuthorization((v) =>
                                  v
                                    ? {
                                        ...v,
                                        selected: e.target.checked
                                          ? [...v.selected, task.taskId]
                                          : v.selected.filter((id) => id !== task.taskId),
                                      }
                                    : v,
                                )
                              }
                            />
                            {task.title}
                          </label>
                        )}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p>{t("noAvailableTasks")}</p>
                ))}
              <details
                className={styles.authorizationOptions}
                open={moreOptionsOpen}
                onToggle={(event) => setMoreOptionsOpen(event.currentTarget.open)}
              >
                <summary>{t("moreOptions")}</summary>
                <AgentConnectionDuration
                  seconds={currentAuthorization.lifetimeSeconds}
                  pending={currentAuthorization.value.pendingLifetimeSeconds != null}
                  busy={model.busy}
                  onChange={(lifetimeSeconds) =>
                    setAuthorization((v) => (v ? { ...v, lifetimeSeconds } : v))
                  }
                />
              </details>
            </>
          )}
          <div className={styles.actions}>
            {invitationExpired ? null : currentAuthorization ? (
              <button
                className={styles.primary}
                disabled={model.busy || !workspace.canWriteState}
                onClick={() => void confirmAuthorization()}
              >
                {t(
                  model.busy
                    ? "savingAuthorization"
                    : currentAuthorization.value.renewing &&
                        !currentAuthorization.value.providerState
                      ? "confirmRestore"
                      : "confirm",
                )}
              </button>
            ) : model.unlocked && !readingAuthorization ? (
              <button
                className={styles.primary}
                disabled={model.busy}
                onClick={() => void readAuthorization()}
              >
                {t("review")}
              </button>
            ) : null}
            <button className={styles.textButton} disabled={model.busy} onClick={cancel}>
              {t("cancel")}
            </button>
          </div>
        </div>
      )}
      <LoadingIndicator
        busy={checking || refreshing}
        hasContent={ready}
        label={t(ready ? "refreshing" : "loading")}
      />
      {!model.unlocked && model.hasQueuedMcpV4 && (
        <div className={styles.fallbackNotice} role="status">
          {t("mcpV4UnlockNotice")}
        </div>
      )}
      {model.unlocked && model.mcpV4Busy && !model.mcpV4Pending && (
        <div className={styles.fallbackNotice} role="status">
          {t("mcpV4Preparing")}
        </div>
      )}
      {model.unlocked && !model.mcpV4Pending && !model.mcpV4Busy && model.mcpV4Error && (
        <div className={styles.fallbackNotice} role="alert">
          <span>{model.mcpV4Error}</span>
          <button
            className={styles.textButton}
            type="button"
            onClick={() => model.dismissMcpV4Authorization?.()}
          >
            {t("cancel")}
          </button>
        </div>
      )}
      {model.unlocked && model.mcpV4Pending && (
        <div
          className={styles.mcpV4Card}
          role="region"
          aria-label={t("mcpV4Title", { provider: providerName(model.mcpV4Pending.provider) })}
        >
          <div className={styles.mcpV4Header}>
            <ProviderMark provider={model.mcpV4Pending.provider} />
            <h2>{t("mcpV4Title", { provider: providerName(model.mcpV4Pending.provider) })}</h2>
          </div>
          <p>{t("mcpV4ScopeSummary", { provider: providerName(model.mcpV4Pending.provider) })}</p>
          <label className={styles.mcpV4OptIn}>
            <input
              type="checkbox"
              checked={includeHoldingsV4}
              disabled={model.mcpV4Busy || !workspace.canWriteState}
              onChange={(event) => setIncludeHoldingsV4(event.target.checked)}
            />
            <span>
              {t("mcpV4HoldingsOptIn", { provider: providerName(model.mcpV4Pending.provider) })}
            </span>
          </label>
          {model.mcpV4Error && <p className={styles.note}>{model.mcpV4Error}</p>}
          <div className={styles.actions}>
            <button
              className={styles.primary}
              disabled={model.mcpV4Busy || !workspace.canWriteState}
              onClick={() => void model.approveMcpV4Authorization?.(includeHoldingsV4)}
            >
              {t("mcpV4Confirm", { provider: providerName(model.mcpV4Pending.provider) })}
            </button>
            <button
              className={styles.textButton}
              disabled={model.mcpV4Busy}
              onClick={() => model.dismissMcpV4Authorization?.()}
            >
              {t("cancel")}
            </button>
          </div>
        </div>
      )}
      {model.unlocked && readError && (
        <InlineError
          message={t(ready ? "refreshFailed" : "loadFailed")}
          retryLabel={t("refresh")}
          onRetry={refreshConnections}
        />
      )}
      <div className={styles.connectionGrid}>
        {groups.map((group) => {
          const view = group.current,
            relink = group.accountStep === "accountRelinkNeeded",
            confirmingLink = relink && currentAccount?.provider === group.provider,
            returningToProvider =
              relink && accountConfirmed && confirmedAccount?.provider === group.provider,
            isGemini = group.provider === "gemini",
            isDirectSlot = !isGemini && Boolean(view?.connection.clientId?.startsWith("direct_")),
            mcpView = isDirectSlot ? null : view,
            historyCandidate =
              !view && !isGemini && group.accountStep
                ? (group.history.find((v) => v.connection.status === "active") ?? null)
                : null,
            disconnectView = view ?? historyCandidate,
            hasApiKey = Boolean(group.tracks.apiKey || group.apiKey.configured),
            hasDirectTrack = hasApiKey,
            connected = isGemini
              ? hasApiKey && !group.accountStep && (!view || status(view) === "connected")
              : Boolean(
                  (mcpView && status(mcpView) === "connected" && !group.accountStep) ||
                  (isDirectSlot &&
                    view &&
                    status(view) === "connected" &&
                    !group.accountStep &&
                    hasDirectTrack),
                ),
            pending = connected || relink ? null : group.pending,
            expiry = credentialExpiry(view, relink),
            needsMcpV4Upgrade =
              !isGemini &&
              Boolean(
                group.legacyMcp && mcpView && status(mcpView) === "connected" && !group.accountStep,
              ),
            action =
              needsMcpV4Upgrade && !confirmingLink && !returningToProvider
                ? "upgradeMcpV4Button"
                : (mcpView && status(mcpView) === "connected" && !group.accountStep) ||
                    isGemini ||
                    confirmingLink ||
                    returningToProvider
                  ? null
                  : group.accountStep
                    ? accountAction[group.accountStep]
                    : mcpView?.connection.status === "active" || (!view && hasDirectTrack)
                      ? "reauthorizeButton"
                      : "connect",
            rawStatus = isGemini
              ? view
                ? status(view)
                : hasDirectTrack
                  ? "connected"
                  : "notConnected"
              : mcpView
                ? status(mcpView)
                : isDirectSlot && view
                  ? hasDirectTrack
                    ? status(view)
                    : "notConnected"
                  : hasDirectTrack
                    ? "reauthorize"
                    : "notConnected",
            providerStatus =
              isGemini && !hasApiKey
                ? "notConnected"
                : needsMcpV4Upgrade && !hasApiKey
                  ? "upgradeNeeded"
                  : rawStatus,
            value = !model.unlocked
              ? "unlockStatus"
              : !ready
                ? readError
                  ? "statusUnavailable"
                  : "loading"
                : group.reviewRequired
                  ? "reviewRequired"
                  : (group.accountStep ?? providerStatus);
          const badgeKey = checkingPasskey ? "loading" : needsPasskey ? "passkeyRequired" : value;
          const geminiTrial = group.provider === "gemini" ? (model.geminiTrial ?? null) : null;
          const isTrialUnlimited = Boolean(geminiTrial?.enabled && geminiTrial.unlimited === true);
          const effectiveTrialRemaining = geminiTrial
            ? isTrialUnlimited
              ? Number.MAX_SAFE_INTEGER
              : geminiTrial.globalExhausted
                ? 0
                : geminiTrial.remainingRuns
            : 0;
          const activeRoute: ExecutionRoute =
            group.preferredRoute && (!isGemini || group.preferredRoute !== "mcp")
              ? group.preferredRoute
              : !isGemini && group.tracks.mcp
                ? "mcp"
                : isGemini && group.tracks.platformTrial && effectiveTrialRemaining > 0
                  ? "platform_trial"
                  : group.tracks.apiKey
                    ? "api_key"
                    : group.tracks.platformTrial
                      ? "platform_trial"
                      : isGemini
                        ? "platform_trial"
                        : "mcp";
          const showProviderDetails =
            ready && !readError && !confirmingLink && !returningToProvider && model.enabled;
          return (
            <article
              key={group.provider}
              className={styles.setup}
              aria-busy={checking || refreshing || actionBusyProvider === group.provider}
            >
              <div className={styles.heading}>
                <div className={styles.providerHeader}>
                  <ProviderMark provider={group.provider} />
                  <h2>{providerName(group.provider)}</h2>
                </div>
                <span
                  className={styles.stateBadge}
                  data-tone={stateBadgeTone(badgeKey)}
                  data-checking={checkingPasskey || checking || refreshing}
                >
                  {t(badgeKey)}
                </span>
              </div>
              {showProviderDetails && group.apiKey.configured && (
                <div className={styles.trackMeta}>
                  <span className={styles.trackBadge}>
                    {t("trackApiKey", { hint: group.apiKey.keyHint ?? "••••" })}
                  </span>
                </div>
              )}
              {expiry && (!group.accountStep || relink) && <p className={styles.note}>{expiry}</p>}
              {needsMcpV4Upgrade && showProviderDetails && (
                <p className={styles.fallbackNotice} role="status">
                  {t("legacyMcpUpgradeNotice", { provider: providerName(group.provider) })}
                </p>
              )}
              {group.provider === "claude" &&
                showProviderDetails &&
                (group.autoWakeStatus === "quota_limited" ||
                  group.autoWakeStatus === "needs_relink" ||
                  group.autoWakeStatus === "needs_subscription") && (
                  <p className={styles.fallbackNotice} role="status">
                    {t(
                      group.autoWakeStatus === "quota_limited"
                        ? "claudeStatusQuotaLimited"
                        : group.autoWakeStatus === "needs_relink"
                          ? "claudeStatusNeedsRelink"
                          : "claudeStatusNeedsSubscription",
                    )}
                  </p>
                )}
              {geminiTrial && showProviderDetails && geminiTrial.enabled && (
                <div className={styles.quotaBox}>
                  {isTrialUnlimited ? (
                    <p className={styles.note}>
                      {t("geminiTrialUnlimited", {
                        model: geminiTrial.model,
                      })}
                    </p>
                  ) : (
                    <>
                      <p className={styles.note}>
                        {t("geminiTrialQuota", {
                          remaining: effectiveTrialRemaining,
                          limit: geminiTrial.userLimit,
                          model: geminiTrial.model,
                        })}
                      </p>
                      {geminiTrial.globalExhausted && (
                        <p className={styles.fallbackNotice}>{t("geminiTrialGlobalExhausted")}</p>
                      )}
                    </>
                  )}
                </div>
              )}
              {group.reviewRequired && <p className={styles.note}>{t("reviewConnections")}</p>}
              {group.accountStep && !returningToProvider && (
                <p className={styles.note}>
                  {t(confirmingLink ? "confirmRelinkHelp" : `${group.accountStep}Help`, {
                    provider: providerName(group.provider),
                  })}
                </p>
              )}
              {model.unlocked && view?.tasks.length ? (
                <ul className={styles.taskLinks}>
                  {view.tasks.map((task) => (
                    <li key={task.taskId}>
                      <a
                        href={`/tasks#task/${task.taskId}`}
                        onClick={(e) => taskLink(e, task.taskId)}
                      >
                        {task.title}
                      </a>
                    </li>
                  ))}
                </ul>
              ) : null}
              <div className={styles.actions}>
                {action && (
                  <button
                    className={styles.primary}
                    disabled={!connectorAddress || !model.enabled || !canChangeConnection}
                    onClick={() => {
                      setHelp(group.provider);
                      setCopiedMessage(null);
                      setRevokedNoticeProvider(null);
                    }}
                  >
                    {t(action, { provider: providerName(group.provider) })}
                  </button>
                )}
                {pending && (
                  <button
                    className={styles.secondary}
                    disabled={!canChangeConnection || !workspace.canWriteState}
                    onClick={() => {
                      setActionBusyProvider(group.provider);
                      void model.continueOperation(pending.connection).finally(() => {
                        setActionBusyProvider((current) =>
                          current === group.provider ? null : current,
                        );
                      });
                    }}
                  >
                    {t("continue")}
                  </button>
                )}
                {(isGemini
                  ? view?.connection.status === "active"
                  : Boolean(
                      mcpView?.connection.status === "active" ||
                      (isDirectSlot && !hasDirectTrack && view?.connection.status === "active") ||
                      historyCandidate?.connection.status === "active",
                    )) &&
                  !confirmingLink &&
                  !returningToProvider && (
                    <button
                      className={styles.textButton}
                      disabled={!canChangeConnection}
                      onClick={() => {
                        if (!disconnectView) return;
                        const wasConnectedMcp =
                          !isGemini && Boolean(mcpView) && connected && !group.accountStep;
                        setActionBusyProvider(group.provider);
                        void Promise.resolve(model.disconnect(disconnectView.connection))
                          .then((ok) => {
                            if (ok !== false && wasConnectedMcp) {
                              setRevokedNoticeProvider(group.provider);
                            }
                          })
                          .finally(() => {
                            setActionBusyProvider((current) =>
                              current === group.provider ? null : current,
                            );
                          });
                      }}
                    >
                      {t(
                        (isGemini ? view && status(view) === "connected" : connected) &&
                          !group.accountStep
                          ? "revokeAccess"
                          : "disconnect",
                      )}
                    </button>
                  )}
              </div>
              {revokedNoticeProvider === group.provider &&
                !connected &&
                ["muse", "claude", "chatgpt"].includes(group.provider) && (
                  <div className={styles.fallbackNotice} role="status">
                    <p className={styles.note}>
                      {t(
                        group.provider === "muse"
                          ? "revokedMuseExternalHint"
                          : group.provider === "claude"
                            ? "revokedClaudeExternalHint"
                            : "revokedChatgptExternalHint",
                      )}
                    </p>
                    <div className={styles.actions}>
                      {["muse", "claude"].includes(group.provider) && (
                        <button
                          type="button"
                          className={styles.secondary}
                          onClick={() => void copyMessage(t("revokedCancelSchedulePrompt"))}
                        >
                          {t(
                            copiedMessage === t("revokedCancelSchedulePrompt")
                              ? "copied"
                              : "copyCancelSchedulePrompt",
                          )}
                        </button>
                      )}
                      <a
                        className={`${styles.secondary} ${styles.providerLink}`}
                        href={providerOutboundUrl(group.provider, "chat", mobileClient)}
                        {...linkTargetProps}
                      >
                        {t("openProvider", { provider: providerName(group.provider) })}
                      </a>
                      <button
                        type="button"
                        className={styles.textButton}
                        onClick={() => setRevokedNoticeProvider(null)}
                      >
                        {t("dismissNotice")}
                      </button>
                    </div>
                  </div>
                )}
              {geminiTrial && showProviderDetails && geminiTrial.enabled && (
                <div className={styles.actions}>
                  {group.preferredRoute === "platform_trial" ? (
                    <span className={styles.note}>{t("geminiTrialActive")}</span>
                  ) : (
                    <button
                      className={!hasApiKey && !view ? styles.primary : styles.secondary}
                      disabled={
                        !canChangeConnection ||
                        !workspace.canWriteState ||
                        (!isTrialUnlimited &&
                          (geminiTrial.exhausted || geminiTrial.globalExhausted))
                      }
                      onClick={() => {
                        setActionBusyProvider("gemini");
                        void model.enableGeminiTrial?.().finally(() => {
                          setActionBusyProvider((current) =>
                            current === "gemini" ? null : current,
                          );
                        });
                      }}
                    >
                      {t("geminiTrialEnable")}
                    </button>
                  )}
                </div>
              )}
              {group.provider === "chatgpt" &&
                showProviderDetails &&
                connected &&
                view &&
                group.tracks.mcp && (
                  <details className={styles.providerDrawer}>
                    <summary>{t("chatgptWorkSummary")}</summary>
                    <div className={styles.drawerBody}>
                      <p className={styles.note} role="status">
                        {t(`workStatus.${work.state}`)}
                      </p>
                      {work.state === "needs_subscription" && (
                        <p className={styles.note} id="chatgpt-work-instructions">
                          {t("workSubscriptionHelp")}
                        </p>
                      )}
                      {(work.state === "needs_subscription" || work.state === "ready") &&
                        (() => {
                          const drawerWorkPrompt = workSubscriptionPromptV4;
                          return (
                            <>
                              <label className={styles.drawerField}>
                                {t("connectionMessage")}
                                <textarea
                                  aria-describedby={
                                    work.state === "needs_subscription"
                                      ? "chatgpt-work-instructions"
                                      : undefined
                                  }
                                  className={styles.drawerPrompt}
                                  rows={6}
                                  value={drawerWorkPrompt}
                                  readOnly
                                />
                              </label>
                              <div className={styles.actions}>
                                <button
                                  type="button"
                                  className={styles.secondary}
                                  onClick={() => void copyMessage(drawerWorkPrompt)}
                                >
                                  {t(
                                    copiedMessage === drawerWorkPrompt
                                      ? "copied"
                                      : "copyConnectionMessage",
                                  )}
                                </button>
                                <a
                                  className={`${styles.secondary} ${styles.providerLink}`}
                                  href={providerOutboundUrl("chatgpt", "chat", mobileClient)}
                                  {...linkTargetProps}
                                  onClick={model.expectProviderReturn}
                                >
                                  {t("openProvider", { provider: providerName("chatgpt") })}
                                </a>
                              </div>
                            </>
                          );
                        })()}
                      {work.state === "error" && (
                        <div className={styles.actions}>
                          <button type="button" className={styles.secondary} onClick={work.refresh}>
                            {t("refresh")}
                          </button>
                        </div>
                      )}
                    </div>
                  </details>
                )}
              {group.provider === "claude" && showProviderDetails && (
                <details className={styles.providerDrawer}>
                  <summary>{t("claudeRoutineSummary")}</summary>
                  <div className={styles.drawerBody}>
                    <p className={styles.note}>{t("claudeRoutineHelp")}</p>
                    {group.routineTrigger?.configured && (
                      <p className={styles.note}>
                        {t("claudeRoutineActive", {
                          hint: group.routineTrigger.tokenHint ?? "••••",
                        })}
                      </p>
                    )}
                    <label className={styles.drawerField}>
                      {t("claudeRoutineCurlLabel")}
                      <input
                        type="text"
                        autoComplete="off"
                        value={claudeCurlInput}
                        disabled={!canChangeConnection || !workspace.canWriteState}
                        placeholder={t("claudeRoutineCurlPlaceholder")}
                        onChange={(e) => setClaudeCurlInput(e.target.value)}
                      />
                    </label>
                    <div className={styles.actions}>
                      <button
                        className={styles.secondary}
                        disabled={
                          !canChangeConnection ||
                          !workspace.canWriteState ||
                          !claudeCurlInput.trim()
                        }
                        onClick={() => {
                          const raw = claudeCurlInput.trim();
                          if (!raw) return;
                          setActionBusyProvider("claude");
                          void model
                            .saveClaudeRoutineTrigger?.({ curlCommand: raw })
                            .then((ok) => {
                              if (ok) setClaudeCurlInput("");
                            })
                            .finally(() => {
                              setActionBusyProvider((current) =>
                                current === "claude" ? null : current,
                              );
                            });
                        }}
                      >
                        {t("claudeRoutineSave")}
                      </button>
                      {group.routineTrigger?.configured && (
                        <button
                          className={styles.textButton}
                          disabled={!canChangeConnection || !workspace.canWriteState}
                          onClick={() => {
                            setActionBusyProvider("claude");
                            void model.deleteClaudeRoutineTrigger?.().finally(() => {
                              setActionBusyProvider((current) =>
                                current === "claude" ? null : current,
                              );
                            });
                          }}
                        >
                          {t("claudeRoutineRemove")}
                        </button>
                      )}
                    </div>
                  </div>
                </details>
              )}
              {showProviderDetails && (
                <details className={styles.providerDrawer}>
                  <summary>{t("byokDrawerSummary")}</summary>
                  <div className={styles.drawerBody}>
                    <p className={styles.note}>
                      {t("byokEncryptionNotice")}{" "}
                      <a
                        className={styles.privacyLink}
                        href={`/privacy?lang=${locale}`}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {t("byokPrivacyLink")}
                      </a>
                    </p>
                    <p className={styles.note}>
                      {t("byokBillingNotice", { provider: providerName(group.provider) })}
                    </p>
                    {group.provider === "gemini" && (
                      <div className={styles.disclosureBox}>
                        <strong>{t("geminiFreeTierTitle")}</strong>
                        <ul>
                          <li>{t("geminiFreeTierPoint1")}</li>
                          <li>
                            {t("geminiFreeTierPoint2")}{" "}
                            <a
                              className={styles.privacyLink}
                              href="https://ai.google.dev/gemini-api/terms"
                              target="_blank"
                              rel="noopener noreferrer"
                            >
                              {t("geminiFreeTierLink")}
                            </a>
                          </li>
                          <li>{t("geminiFreeTierPoint3")}</li>
                        </ul>
                      </div>
                    )}
                    <label className={styles.drawerField}>
                      {t("byokKeyLabel")}
                      <input
                        type="password"
                        autoComplete="off"
                        value={byokInputs[group.provider] ?? ""}
                        disabled={!canChangeConnection || !workspace.canWriteState}
                        placeholder={t("byokKeyPlaceholder")}
                        onChange={(e) =>
                          setByokInputs((prev) => ({ ...prev, [group.provider]: e.target.value }))
                        }
                      />
                    </label>
                    <div className={styles.actions}>
                      <button
                        className={styles.secondary}
                        disabled={
                          !canChangeConnection ||
                          !workspace.canWriteState ||
                          !(byokInputs[group.provider] ?? "").trim()
                        }
                        onClick={() => {
                          const key = (byokInputs[group.provider] ?? "").trim();
                          if (!key) return;
                          setActionBusyProvider(group.provider);
                          void model
                            .connectByokDirect?.(
                              group.provider as ProviderId,
                              key,
                              group.defaultModelId,
                            )
                            .then((ok) => {
                              if (ok) setByokInputs((prev) => ({ ...prev, [group.provider]: "" }));
                            })
                            .finally(() => {
                              setActionBusyProvider((current) =>
                                current === group.provider ? null : current,
                              );
                            });
                        }}
                      >
                        {t("byokSave")}
                      </button>
                      {group.apiKey.configured && (
                        <>
                          <button
                            className={styles.secondary}
                            disabled={!canChangeConnection || !workspace.canWriteState}
                            onClick={() => {
                              setActionBusyProvider(group.provider);
                              void model
                                .refreshByokModels?.(group.provider as ProviderId)
                                .finally(() => {
                                  setActionBusyProvider((current) =>
                                    current === group.provider ? null : current,
                                  );
                                });
                            }}
                          >
                            {t("byokRefreshModels")}
                          </button>
                          <button
                            className={styles.textButton}
                            disabled={!canChangeConnection || !workspace.canWriteState}
                            onClick={() => {
                              setActionBusyProvider(group.provider);
                              void model.deleteByok?.(group.provider as ProviderId).finally(() => {
                                setActionBusyProvider((current) =>
                                  current === group.provider ? null : current,
                                );
                              });
                            }}
                          >
                            {t("byokRemove")}
                          </button>
                        </>
                      )}
                    </div>
                    {group.availableModels.length > 0 && (
                      <>
                        <label className={styles.drawerField}>
                          {t("byokDefaultModel")}
                          <select
                            value={group.defaultModelId ?? ""}
                            disabled={!canChangeConnection || !workspace.canWriteState}
                            onChange={(e) => {
                              const nextModel = e.target.value || null;
                              setActionBusyProvider(group.provider);
                              void model
                                .setByokDefaultModel?.(group.provider as ProviderId, nextModel)
                                .finally(() => {
                                  setActionBusyProvider((current) =>
                                    current === group.provider ? null : current,
                                  );
                                });
                            }}
                          >
                            {group.availableModels.map((item) => (
                              <option
                                key={item.modelId}
                                value={item.modelId}
                                disabled={item.status === "paid_tier_required"}
                              >
                                {item.displayName} (
                                {t(
                                  item.status === "available"
                                    ? "byokModelAvailable"
                                    : "byokModelPaidTier",
                                )}
                                )
                              </option>
                            ))}
                          </select>
                        </label>
                        <ul className={styles.modelList}>
                          {group.availableModels.map((item) => (
                            <li key={item.modelId}>
                              <span>{item.displayName}</span>
                              <span
                                className={
                                  item.status === "available"
                                    ? styles.modelBadge
                                    : styles.modelBadgePaid
                                }
                              >
                                {t(
                                  item.status === "available"
                                    ? "byokModelAvailable"
                                    : "byokModelPaidTier",
                                )}
                              </span>
                            </li>
                          ))}
                        </ul>
                      </>
                    )}
                    {((!isGemini && group.tracks.mcp) ||
                      group.tracks.apiKey ||
                      group.tracks.platformTrial) && (
                      <label className={styles.drawerField}>
                        {t("routePreferenceLabel")}
                        <select
                          value={activeRoute}
                          disabled={!canChangeConnection || !workspace.canWriteState}
                          onChange={(e) => {
                            const route = e.target.value as ExecutionRoute;
                            setActionBusyProvider(group.provider);
                            void model
                              .setRoutePreference?.(group.provider as ProviderId, route)
                              .finally(() => {
                                setActionBusyProvider((current) =>
                                  current === group.provider ? null : current,
                                );
                              });
                          }}
                        >
                          {!isGemini && group.tracks.mcp && (
                            <option value="mcp">{t("routePreferenceMcp")}</option>
                          )}
                          {group.tracks.apiKey && (
                            <option value="api_key">
                              {t("routePreferenceApiKey", {
                                provider: providerName(group.provider),
                              })}
                            </option>
                          )}
                          {group.provider === "gemini" && geminiTrial?.enabled && (
                            <option value="platform_trial">{t("routePreferenceTrial")}</option>
                          )}
                        </select>
                      </label>
                    )}
                  </div>
                </details>
              )}
            </article>
          );
        })}
      </div>
      <ReportDialog
        id="connect-agent"
        open={Boolean(help && help !== "gemini")}
        identity={`${model.owner}:${help}`}
        title={t(helpIsRelink ? "relinkAccount" : "connect", {
          provider: providerName(help ?? "muse"),
        })}
        closeLabel={t("close")}
        onClose={() => setHelp(null)}
      >
        {help && help !== "gemini" && connectionPrompt && (
          <>
            <div className={styles.actions}>
              <a
                className={`${styles.primary} ${styles.providerLink}`}
                href={providerOutboundUrl(help, "connect", mobileClient)}
                {...linkTargetProps}
                onClick={model.expectProviderReturn}
              >
                {t("openProvider", { provider: providerName(help) })}
              </a>
            </div>
            <p id="connect-agent-instructions">
              {t(
                helpIsRelink
                  ? "accountRelinkNeededHelp"
                  : helpIsPairing
                    ? "pairingNeededHelp"
                    : help === "chatgpt"
                      ? "chatgptConnectHelp"
                      : help === "claude"
                        ? "claudeConnectHelp"
                        : helpHasConnection
                          ? "reconnectHelp"
                          : "connectHelp",
                {
                  provider: providerName(help),
                },
              )}
            </p>
            {connectorAddress && !helpIsPairing && !helpIsRelink && (
              <div className={styles.connectorAddress}>
                <span className={styles.note}>{t("serverAddress")}</span>
                <div className={styles.actions}>
                  <code>{connectorAddress}</code>
                  <button
                    className={styles.secondary}
                    onClick={() => copyMessage(connectorAddress)}
                  >
                    {t(copiedMessage === connectorAddress ? "copied" : "copyServerAddress")}
                  </button>
                </div>
              </div>
            )}
            {museClientId && (
              <div className={styles.connectorAddress}>
                <span className={styles.note}>{t("museClientId")}</span>
                <div className={styles.actions}>
                  <code>{museClientId}</code>
                  <button
                    type="button"
                    className={styles.secondary}
                    onClick={() => copyMessage(museClientId)}
                  >
                    {t(copiedMessage === museClientId ? "copied" : "copyClientId")}
                  </button>
                </div>
              </div>
            )}
            {!helpIsRelink && (
              <details className={styles.connectionInstructions} open={helpIsPairing || undefined}>
                <summary>{t("connectionMessage")}</summary>
                <textarea
                  aria-label={t("connectionMessage")}
                  aria-describedby="connect-agent-instructions"
                  className={styles.connectMessage}
                  rows={7}
                  value={connectionPrompt}
                  readOnly
                />
                <button className={styles.secondary} onClick={() => copyMessage(connectionPrompt)}>
                  {t(copiedMessage === connectionPrompt ? "copied" : "copyConnectionMessage")}
                </button>
              </details>
            )}
          </>
        )}
      </ReportDialog>
      {workspace.authenticated && model.loaded && !model.enabled && !model.busy && (
        <p className={styles.note}>{t("notReady")}</p>
      )}
    </section>
  );
}
