import type {
  ApiKeySummary,
  ByokModelInfo,
  ExecutionRoute,
  ProviderId,
  ProviderTracks,
  RoutineTriggerSummary,
} from "./connection-summary";
import type { PersistentConnectionView } from "./persistent-experience-controller";
const ALL_PROVIDERS: readonly ProviderId[] = ["muse", "chatgpt", "claude", "gemini"];
type J = Record<string, any>;
// The Hub's native OAuth authorization code expires five minutes after approval.
const ACCOUNT_EXCHANGE_SECONDS = 300;
/** Presentation only. A slot is never fabricated and history never grants access. */
export function providerGroups(
  views: PersistentConnectionView[],
  states: Record<string, J>,
  now: number,
) {
  return ALL_PROVIDERS.map((provider: ProviderId) => {
    const rows = views.filter((v) => v.connection.provider === provider),
      state = states[provider],
      slot = state?.slot;
    const active = rows.filter((v) => v.connection.status === "active");
    const revoked = new Set(
      rows.filter((v) => v.connection.status === "revoked").map((v) => v.connection.connectionId),
    );
    const live = active.filter(
      (v) =>
        ["active", "expiring"].includes(v.credential?.status ?? "") &&
        v.credential!.expiresAt > now,
    );
    const reference = slot?.currentCredential;
    const ref = reference && !revoked.has(reference.connectionId) ? reference : null;
    const current = slot
      ? ref
        ? (active.find((v) => {
            const r = v.credential?.reference;
            return (
              r &&
              ["connectionId", "clientId", "credentialGeneration", "credentialFingerprint"].every(
                (k) => r[k] === ref[k],
              )
            );
          }) ?? null)
        : null
      : live.length === 1
        ? live[0]
        : active.length === 1
          ? active[0]
          : null;
    const reviewRequired = Boolean(
      state?.legacyBlockers?.some((id: string) => !revoked.has(id)) ||
      current?.error ||
      (!current && active.some((v) => v.error)) ||
      (!slot && live.length > 1) ||
      (ref && !current),
    );
    const history = active.filter((v) => v !== current);
    const last =
      current ?? rows.find((v) => v.connection.connectionId === slot?.lastCredential?.connectionId);
    const newer = history
      .filter(
        (v) =>
          !v.error && !v.credential && v.connection.linkedAt > (last?.connection.linkedAt ?? 0),
      )
      .sort((a, b) => b.connection.linkedAt - a.connection.linkedAt)[0];
    const candidate = newer ?? current;
    const accountState = candidate?.connection.accountState;
    const accountStep =
      accountState === "connecting"
        ? candidate!.connection.linkedAt + ACCOUNT_EXCHANGE_SECONDS > now
          ? "accountConnecting"
          : "accountLinkExpired"
        : accountState === "connected" &&
            (newer ||
              (candidate?.credential?.status === "reauthorization_required" && !candidate.identity))
          ? "pairingNeeded"
          : current?.connection.accountState === "relogin_required"
            ? "accountRelinkNeeded"
            : null;
    const pending =
      [candidate, current].find(
        (view) => view?.pending && [undefined, "credential", "identity"].includes(view.pendingKind),
      ) ?? null;
    const dispatchMode = (state?.dispatchMode ?? "unconnected") as
      "auto_wake" | "conversational_pickup" | "unconnected";
    const autoWakeStatus = (state?.autoWakeStatus ?? null) as string | null;
    const preferredRoute = (state?.preferredRoute ?? null) as ExecutionRoute | null;
    const availableModels = (
      Array.isArray(state?.availableModels) ? state.availableModels : []
    ) as ByokModelInfo[];
    const defaultModelId = (state?.defaultModelId ?? null) as string | null;
    const tracks = (state?.tracks ?? {
      mcp: Boolean(current),
      apiKey: false,
      platformTrial: false,
      hasTokenSealedKeys: Boolean(current),
      hasServerSealedKeys: false,
    }) as ProviderTracks;
    const legacyMcp = Boolean(
      state?.tracks &&
      provider !== "gemini" &&
      current &&
      state.tracks.mcp === true &&
      state.tracks.hasTokenSealedKeys === false,
    );
    const apiKey = (state?.apiKey ?? {
      configured: false,
      keyHint: null,
      fingerprint: null,
      encryptionScheme: null,
      availableModels: [],
      defaultModelId: null,
      paidTierConfirmed: null,
      modelsUpdatedAt: null,
      updatedAt: null,
    }) as ApiKeySummary;
    const routineTrigger = (state?.routineTrigger ?? null) as RoutineTriggerSummary | null;
    return {
      provider,
      current,
      history,
      accountStep,
      pending,
      reviewRequired,
      legacyMcp,
      dispatchMode,
      autoWakeStatus,
      preferredRoute,
      availableModels,
      defaultModelId,
      tracks,
      apiKey,
      routineTrigger,
    } as const;
  });
}
