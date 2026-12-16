"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { workspaceHref, workspaceView } from "@/lib/workspace-routes";
import { useLocale, useTranslations } from "next-intl";
import { usePreferences } from "@/components/PreferencesProvider";
import { MANUAL_MARKET_PATH, useAuth, type OwnerConfigStatus } from "./AuthProvider";
import {
  UserManagementPanel,
  SettingsPanel,
  ResourcesPanel,
  HoldingsHistoryPanel,
  TasksPanel,
  PersistentAgentsPanel,
  CandlestickChart,
} from "./WorkspacePanels";
import { usePersistentWorkspace } from "./usePersistentWorkspace";
import { useAgentLinkConfiguration } from "./useAgentLinkConfiguration";
import { samePublicationRef } from "@/lib/holdings-publication";
import type {
  SavedChannelFollowsRevision,
  SavedHoldingsRevision,
  SavedWatchlistRevision,
} from "@/lib/persistent-experience-controller";
import type { TaskRequest } from "@/components/TasksPanel";
import { useHoldingsWorkspace, type HoldingsWorkspace } from "@/components/useHoldingsWorkspace";
import { useWorkspaceJourney } from "./useWorkspaceJourney";
import { localizeMessage } from "@/lib/ui-messages";
import { InstrumentMetrics } from "@/components/InstrumentMetrics";
import FxRatesPanel from "@/components/FxRatesPanel";
import { WorkspaceSidebar, type WorkspaceView } from "@/components/WorkspaceSidebar";
import { useCachedMarketResource } from "@/components/useCachedMarketResource";
import { useMarketResource } from "@/components/useMarketResource";
import { PersonalWatchlist, WatchlistAction } from "@/components/PersonalWatchlist";
import { useWatchlist } from "@/components/useWatchlist";
import { useWatchlistQuotes } from "@/components/useWatchlistQuotes";
import { WatchlistNotification } from "@/components/WatchlistNotification";
import { WorkspaceAccessBanner } from "@/components/WorkspaceAccessBanner";
import { InvitationRequestDialog } from "@/components/InvitationRequestDialog";
import { clearInboxResultLink, isAgentConsentHandoff, readInboxResultLink } from "@/lib/inbox-link";
import {
  candleRangeChangePercent,
  CHART_RANGES,
  DEFAULT_INSTRUMENTS,
  formatChange,
  formatFetchedAt,
  formatPrice,
  type ChartRange,
  type CandleResponse,
  type Instrument,
  type MarketOverview,
  type SearchResponse,
  type StockSummary,
} from "@/lib/market-data";

type SavedResource = SavedHoldingsRevision | SavedChannelFollowsRevision | SavedWatchlistRevision;
type ResourceSyncEntry = {
  saved: SavedResource;
  status: "queued" | "syncing" | "pending" | "synced";
};
function sameSyncSource(a: SavedResource, b: SavedResource) {
  if (a.owner !== b.owner || a.vaultId !== b.vaultId) return false;
  if ("source" in a && "source" in b)
    return (
      a.source.sourceEpoch === b.source.sourceEpoch &&
      samePublicationRef(a.source.resourceRef, b.source.resourceRef)
    );
  return !("source" in a) && !("source" in b) && "kind" in a === "kind" in b;
}

function changeClass(value: number | null | undefined) {
  return value == null || !Number.isFinite(value) ? "" : value >= 0 ? "positive" : "negative";
}

function journeyAccess(workspace: HoldingsWorkspace, config: OwnerConfigStatus) {
  if (workspace.authStatus === "error" || workspace.authStatus === "unavailable") return "error";
  if (workspace.authStatus === "loading" || workspace.authStatus === "verifying") return "checking";
  if (!workspace.authenticated) return "blocked";
  if (!workspace.vaultConfigured) return config === "loading" ? "checking" : "error";
  if (workspace.phase === "checking") return workspace.error ? "error" : "checking";
  if (workspace.phase === "unlocked" && !workspace.needsDeviceApproval) return "available";
  return workspace.busy === "loading" ? "checking" : "blocked";
}

function SearchIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="m16 16 5 5" />
    </svg>
  );
}

export default function WorkspaceShell() {
  const t = useTranslations();
  const locale = useLocale();
  const { preferences, resolvedTheme } = usePreferences();
  const [selected, setSelected] = useState<Instrument>(DEFAULT_INSTRUMENTS[3]);
  const [range, setRange] = useState<ChartRange>("1m");
  const [query, setQuery] = useState("");
  const [pickerTab, setPickerTab] = useState<"markets" | "watchlist">("markets");
  const [overviewReload, setOverviewReload] = useState(0);
  const [chartReload, setChartReload] = useState(0);
  const pathname = usePathname();
  const {
    agentHubConfigured,
    canManageUsers,
    ownerConfigStatus,
    ownerCapabilities,
    permissionsLoaded,
    privateWorkspaceAvailable,
    status: authStatus,
    requestPrivate,
    sessionKey,
  } = useAuth();
  const requestedView = workspaceView(pathname) ?? "markets";
  const privateNavigationDisabled = privateWorkspaceAvailable === false;
  const usersTabVisible =
    authStatus === "authenticated" && !privateNavigationDisabled && Boolean(canManageUsers);
  const checkingUsersAccess =
    requestedView === "users" &&
    (["loading", "verifying", "signing-in"].includes(authStatus) ||
      (authStatus === "authenticated" && !permissionsLoaded));
  const unauthorizedUsersView =
    requestedView === "users" && !checkingUsersAccess && !usersTabVisible;
  const blockedView = privateNavigationDisabled && requestedView !== "markets";
  const checkingAccess =
    checkingUsersAccess ||
    (blockedView &&
      (ownerConfigStatus === "loading" ||
        ["loading", "verifying", "signing-in"].includes(authStatus)));
  const routeView = requestedView === "inbox" ? "tasks" : requestedView;
  const navigationView =
    (blockedView || unauthorizedUsersView) && !checkingAccess ? "markets" : routeView;
  const activeView = checkingAccess ? null : navigationView;
  const visited = useRef(new Set<WorkspaceView>());
  if (activeView) visited.current.add(activeView);
  const marketsVisited = visited.current.has("markets");
  const privateOwner = useRef<string | null>(null);
  const signedInOwner = authStatus === "authenticated" ? sessionKey : null;
  const liveSyncOwner = useRef(signedInOwner);
  liveSyncOwner.current = signedInOwner;
  if (activeView && activeView !== "markets" && activeView !== "users") {
    privateOwner.current = signedInOwner;
  }
  const [resourceSync, setResourceSync] = useState<ResourceSyncEntry[]>([]);
  const [marketWatchlistSave, setMarketWatchlistSave] = useState<{
    owner: string;
    revision: number;
    vaultId?: string;
    persisted: boolean;
  } | null>(null);
  const watchlistSaveLifetime = useRef<AbortController | null>(null);
  const [retryAgentConfiguration, setRetryAgentConfiguration] = useState(0);
  const syncInFlight = useRef(false);
  const enqueueResourceSync = useCallback(
    (saved: SavedResource) => {
      if (
        !agentHubConfigured ||
        saved.owner !== signedInOwner ||
        saved.owner !== liveSyncOwner.current
      )
        return;
      setResourceSync((entries) => {
        const existing = entries.find((entry) => sameSyncSource(entry.saved, saved));
        if (existing && existing.saved.revision >= saved.revision) {
          const promotesConfirmation =
            existing.saved.revision === saved.revision &&
            !("source" in saved) &&
            !("source" in existing.saved) &&
            saved.confirmed &&
            !existing.saved.confirmed;
          if (!promotesConfirmation) return entries;
        }
        return [
          ...entries.filter((entry) => !sameSyncSource(entry.saved, saved)),
          { saved, status: "queued" },
        ];
      });
    },
    [agentHubConfigured, signedInOwner],
  );
  useEffect(() => {
    setResourceSync((entries) => {
      const scoped = entries.filter((entry) => entry.saved.owner === signedInOwner);
      return scoped.length === entries.length ? entries : scoped;
    });
    setMarketWatchlistSave((saved) => (saved?.owner === signedInOwner ? saved : null));
    if (!signedInOwner) return;
    const lifetime = new AbortController();
    watchlistSaveLifetime.current = lifetime;
    return () => {
      lifetime.abort();
      if (watchlistSaveLifetime.current === lifetime) watchlistSaveLifetime.current = null;
    };
  }, [signedInOwner]);
  const encryptedWorkspace = useHoldingsWorkspace(
    Boolean(signedInOwner && signedInOwner === privateOwner.current),
    agentHubConfigured ? enqueueResourceSync : undefined,
  );
  const {
    loadHoldingsAgentSync,
    finishHoldingsAgentSync,
    loadChannelFollowsAgentSync,
    updateChannelFollowsAgentSync,
    loadWatchlistAgentSync,
    stageLockedWatchlistAgentSync,
    updateWatchlistAgentSync,
    phase: holdingsPhase,
    needsDeviceApproval: needsHoldingsDeviceApproval,
    owner: holdingsOwner,
  } = encryptedWorkspace;
  const currentVaultId = encryptedWorkspace.vault?.vaultId;
  const beforeSaveFollows = useCallback(
    async (revision: number, owner: string) => {
      if (!agentHubConfigured || !currentVaultId || owner !== holdingsOwner) return;
      await updateChannelFollowsAgentSync(currentVaultId, { revision, confirmed: false }, true);
    },
    [agentHubConfigured, currentVaultId, holdingsOwner, updateChannelFollowsAgentSync],
  );
  const onSavedFollows = useCallback(
    (revision: number, owner: string) => {
      if (!agentHubConfigured || !currentVaultId || owner !== holdingsOwner) return;
      const marker = { revision, confirmed: true };
      const saved = { ...marker, owner, vaultId: currentVaultId };
      const enqueue = () => enqueueResourceSync(saved);
      // The owner list is already committed. Save only its revision locally so
      // the task update can recover after leaving and unlocking the workspace.
      void updateChannelFollowsAgentSync(currentVaultId, marker, true).then(enqueue, enqueue);
    },
    [
      agentHubConfigured,
      currentVaultId,
      holdingsOwner,
      enqueueResourceSync,
      updateChannelFollowsAgentSync,
    ],
  );
  const beforeSaveWatchlist = useCallback(
    async (revision: number, owner: string) => {
      if (!currentVaultId || owner !== holdingsOwner || holdingsPhase !== "unlocked") return;
      await updateWatchlistAgentSync(currentVaultId, { revision, confirmed: false }, true);
    },
    [currentVaultId, holdingsOwner, holdingsPhase, updateWatchlistAgentSync],
  );
  const stageSavedWatchlist = useCallback(
    (revision: number, owner: string, vaultId: string, retryAfterLock?: () => void) => {
      const marker = { revision, confirmed: true };
      const saved = { ...marker, kind: "watchlist" as const, owner, vaultId };
      const enqueue = () => enqueueResourceSync(saved);
      void updateWatchlistAgentSync(vaultId, marker, true).then(enqueue, () => {
        if (retryAfterLock) retryAfterLock();
        else enqueue();
      });
    },
    [enqueueResourceSync, updateWatchlistAgentSync],
  );
  const onSavedWatchlist = useCallback(
    (revision: number, owner: string) => {
      if (!agentHubConfigured || owner !== liveSyncOwner.current) return;
      const vaultId = owner === holdingsOwner ? currentVaultId : undefined;
      const signal = watchlistSaveLifetime.current?.signal;
      const remember = (vaultId: string | undefined, persisted: boolean) => {
        if (owner !== liveSyncOwner.current || signal?.aborted) return;
        setMarketWatchlistSave((saved) =>
          saved?.owner === owner && saved.revision >= revision
            ? saved
            : { owner, revision, vaultId, persisted },
        );
      };
      const deferUntilUnlock = () => {
        if (owner !== liveSyncOwner.current || signal?.aborted) return;
        void stageLockedWatchlistAgentSync(owner, revision, vaultId, signal).then(
          (pinnedVaultId) => remember(pinnedVaultId ?? vaultId, pinnedVaultId !== null),
          () => remember(vaultId, false),
        );
      };
      if (vaultId && holdingsPhase === "unlocked" && !needsHoldingsDeviceApproval)
        stageSavedWatchlist(revision, owner, vaultId, deferUntilUnlock);
      else deferUntilUnlock();
    },
    [
      agentHubConfigured,
      currentVaultId,
      holdingsOwner,
      holdingsPhase,
      needsHoldingsDeviceApproval,
      stageLockedWatchlistAgentSync,
      stageSavedWatchlist,
    ],
  );
  useEffect(() => {
    if (
      !agentHubConfigured ||
      !signedInOwner ||
      holdingsOwner !== signedInOwner ||
      holdingsPhase !== "unlocked" ||
      needsHoldingsDeviceApproval
    )
      return;
    let current = true;
    void loadHoldingsAgentSync().then(
      (markers) => {
        if (!current) return;
        for (const marker of markers) enqueueResourceSync({ ...marker, owner: signedInOwner });
      },
      () => {},
    );
    if (currentVaultId)
      void loadChannelFollowsAgentSync().then(
        (marker) => {
          if (current && marker)
            enqueueResourceSync({ ...marker, vaultId: currentVaultId, owner: signedInOwner });
        },
        () => {},
      );
    return () => {
      current = false;
    };
  }, [
    agentHubConfigured,
    signedInOwner,
    holdingsOwner,
    holdingsPhase,
    needsHoldingsDeviceApproval,
    loadHoldingsAgentSync,
    loadChannelFollowsAgentSync,
    currentVaultId,
    enqueueResourceSync,
  ]);
  useEffect(() => {
    if (
      !agentHubConfigured ||
      !currentVaultId ||
      !signedInOwner ||
      holdingsPhase !== "unlocked" ||
      needsHoldingsDeviceApproval ||
      holdingsOwner !== signedInOwner
    )
      return;
    let current = true;
    const pending = marketWatchlistSave?.owner === signedInOwner ? marketWatchlistSave : null;
    if (pending && !pending.persisted && (!pending.vaultId || pending.vaultId === currentVaultId))
      stageSavedWatchlist(pending.revision, signedInOwner, currentVaultId);
    const clear = () => {
      if (current && pending) setMarketWatchlistSave((saved) => (saved === pending ? null : saved));
    };
    void loadWatchlistAgentSync?.().then((marker) => {
      if (current && marker)
        enqueueResourceSync({
          ...marker,
          kind: "watchlist",
          vaultId: currentVaultId,
          owner: signedInOwner,
        });
      clear();
    }, clear);
    return () => {
      current = false;
    };
  }, [
    agentHubConfigured,
    currentVaultId,
    holdingsOwner,
    holdingsPhase,
    loadWatchlistAgentSync,
    marketWatchlistSave,
    needsHoldingsDeviceApproval,
    signedInOwner,
    stageSavedWatchlist,
    enqueueResourceSync,
  ]);
  const agentScope = JSON.stringify([
    encryptedWorkspace.owner,
    encryptedWorkspace.vault?.vaultId,
    encryptedWorkspace.vaultGeneration,
  ]);
  const liveAgentScope = useRef(agentScope);
  liveAgentScope.current = agentScope;
  const [taskAgentDemand, setTaskAgentDemand] = useState({ scope: agentScope, needed: false });
  const requestTaskAgents = useCallback(
    (needed: boolean) => {
      if (liveAgentScope.current === agentScope)
        setTaskAgentDemand((previous) =>
          previous.scope === agentScope && previous.needed === needed
            ? previous
            : { scope: agentScope, needed },
        );
    },
    [agentScope],
  );
  const agentViewsActive =
    activeView === "agents" ||
    (activeView === "tasks" && taskAgentDemand.scope === agentScope && taskAgentDemand.needed);
  const scopedResourceSync = resourceSync.filter(
    ({ saved }) =>
      saved.owner === signedInOwner && saved.vaultId === encryptedWorkspace.vault?.vaultId,
  );
  const nextResourceSync = scopedResourceSync.find(({ status }) => status === "queued");
  const persistentConfiguration = useAgentLinkConfiguration(
    agentViewsActive || Boolean(nextResourceSync),
    retryAgentConfiguration,
  );
  const agentLink = persistentConfiguration.data;
  const hubOrigin = agentLink?.hubOrigin ?? null;
  const brandOrigin = agentLink?.schemaVersion === 2 ? agentLink.brandOrigin : null;
  const preferredAgentOrigin =
    agentLink?.schemaVersion === 2 ? agentLink.preferredOrigin : hubOrigin;
  const persistent = usePersistentWorkspace(
    encryptedWorkspace,
    hubOrigin,
    agentViewsActive,
    brandOrigin,
    persistentConfiguration.loading || (!hubOrigin && !persistentConfiguration.error),
  );
  const {
    execute: executeResourceSync,
    isBusy: persistentBusy,
    busy: persistentUpdating,
    canSyncHoldings,
  } = persistent;
  useEffect(() => {
    if (!nextResourceSync || !canSyncHoldings || persistentBusy() || syncInFlight.current) return;
    if (encryptedWorkspace.needsDeviceApproval || privateNavigationDisabled) return;
    const target = nextResourceSync.saved;
    const finish = (status: ResourceSyncEntry["status"] | null) =>
      setResourceSync((entries) =>
        entries.flatMap((entry) =>
          entry.saved !== target ? [entry] : status ? [{ saved: target, status }] : [],
        ),
      );
    syncInFlight.current = true;
    finish("syncing");
    void executeResourceSync(
      async (controller) => {
        if (!("source" in target)) {
          const watchlist = "kind" in target;
          const count = await (watchlist
            ? controller.syncSavedWatchlist(target)
            : controller.syncSavedChannelFollows(target));
          if (count !== null)
            await (watchlist ? updateWatchlistAgentSync : updateChannelFollowsAgentSync)(
              target.vaultId,
              {
                revision: target.revision,
                confirmed: target.confirmed,
              },
              false,
            );
          return count;
        }
        const count = await controller.syncSavedHoldings(target);
        const { vaultId, source, revision } = target;
        await finishHoldingsAgentSync({ vaultId, source, revision });
        return count;
      },
      true,
      false,
      undefined,
      false,
      120_000,
      true,
    ).then((result) => {
      syncInFlight.current = false;
      if (result === null) {
        const interrupted =
          document.visibilityState === "hidden" || liveAgentScope.current !== agentScope;
        finish(interrupted ? "queued" : "pending");
      } else {
        finish(result > 0 ? "synced" : null);
      }
    });
  }, [
    nextResourceSync,
    agentScope,
    canSyncHoldings,
    persistentBusy,
    persistentUpdating,
    executeResourceSync,
    finishHoldingsAgentSync,
    updateChannelFollowsAgentSync,
    updateWatchlistAgentSync,
    encryptedWorkspace.needsDeviceApproval,
    privateNavigationDisabled,
  ]);
  const selectedHoldingsSync = scopedResourceSync.find(({ saved }) => {
    const metadata = encryptedWorkspace.sourceMetadata;
    return (
      "source" in saved &&
      metadata?.state === "active" &&
      samePublicationRef(saved.source.resourceRef, metadata.source.resourceRef) &&
      saved.source.sourceEpoch === metadata.source.sourceEpoch &&
      saved.revision === metadata.revision
    );
  });
  const selectedFollowsSync = scopedResourceSync.find(
    ({ saved }) => !("source" in saved) && !("kind" in saved),
  );
  const selectedWatchlistSync = scopedResourceSync.find(({ saved }) => "kind" in saved);
  const syncStatus = (entry?: ResourceSyncEntry): "syncing" | "synced" | "pending" | undefined =>
    entry?.status === "queued" && persistentConfiguration.error
      ? "pending"
      : entry?.status === "queued"
        ? "syncing"
        : entry?.status;
  const retryResourceSync = (entry?: ResourceSyncEntry) => {
    if (!entry) return;
    setRetryAgentConfiguration((attempt) => attempt + 1);
    setResourceSync((entries) =>
      entries.map((current) => (current === entry ? { ...current, status: "queued" } : current)),
    );
  };
  const listSyncStatus = (entry?: ResourceSyncEntry) =>
    entry?.status === "queued" && holdingsPhase !== "unlocked" ? "pending" : syncStatus(entry);
  const followsSyncStatus = listSyncStatus(selectedFollowsSync);
  const watchlistSyncStatus = listSyncStatus(selectedWatchlistSync);
  useEffect(() => {
    if (privateNavigationDisabled) return;
    let disposed = false;
    const route = () => {
      const target = isAgentConsentHandoff(window.location.search)
        ? "/agents"
        : readInboxResultLink(window.location.hash)
          ? "/tasks"
          : null;
      if (target && target !== pathname)
        window.history.replaceState(
          null,
          "",
          target + window.location.search + window.location.hash,
        );
    };
    // Let the parent App Router install its history integration before a
    // first-load handoff changes the URL, so usePathname stays synchronized.
    void Promise.resolve().then(() => {
      if (!disposed) route();
    });
    window.addEventListener("hashchange", route);
    window.addEventListener("popstate", route);
    return () => {
      disposed = true;
      window.removeEventListener("hashchange", route);
      window.removeEventListener("popstate", route);
    };
  }, [pathname, privateNavigationDisabled]);
  const linkedOwner = useRef<string | null>(null);
  useEffect(() => {
    if (linkedOwner.current && linkedOwner.current !== encryptedWorkspace.owner)
      clearInboxResultLink();
    linkedOwner.current = encryptedWorkspace.owner;
  }, [encryptedWorkspace.owner]);
  const scrollPositions = useRef<Partial<Record<WorkspaceView, number>>>({});
  useEffect(() => {
    scrollPositions.current = {};
  }, [encryptedWorkspace.owner]);
  const previousView = useRef(navigationView);
  useEffect(() => {
    if (previousView.current === navigationView) return;
    previousView.current = navigationView;
    const frame = window.requestAnimationFrame?.(() =>
      window.scrollTo?.({ top: scrollPositions.current[navigationView] ?? 0, behavior: "instant" }),
    );
    return () => {
      if (frame !== undefined) window.cancelAnimationFrame?.(frame);
    };
  }, [navigationView]);
  useEffect(() => {
    if (unauthorizedUsersView && pathname === "/users") {
      window.history.replaceState(null, "", workspaceHref("markets"));
    }
  }, [unauthorizedUsersView, pathname]);
  const [taskRequest, setTaskRequest] = useState<TaskRequest | null>(null);
  const taskRequestSerial = useRef(0);
  useEffect(() => setTaskRequest(null), [encryptedWorkspace.owner]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [inviteRequestOpen, setInviteRequestOpen] = useState(false);
  const rangeTouched = useRef(false);
  const showInviteRequest =
    ownerConfigStatus === "ready" &&
    Boolean(ownerCapabilities?.invitationRequired) &&
    authStatus !== "authenticated";
  const openInviteRequest = showInviteRequest ? () => setInviteRequestOpen(true) : undefined;
  useEffect(() => {
    if (activeView === "markets" && !rangeTouched.current) setRange(preferences.defaultChartRange);
  }, [activeView, preferences.defaultChartRange]);
  const message = (value: string | null | undefined) => localizeMessage(value, t, locale);
  const pickerDialog = useRef<HTMLDialogElement>(null);
  const chartHeading = useRef<HTMLHeadingElement>(null);
  const watchlist = useWatchlist(
    activeView === "markets" || activeView === "resources",
    agentHubConfigured ? { beforeSave: beforeSaveWatchlist, onSaved: onSavedWatchlist } : undefined,
  );
  const [manualSelection, setManualSelection] = useState<{
    owner: string;
    reload: number;
    symbol: string;
    range: ChartRange;
    watchlist: boolean;
  } | null>(null);
  const manual =
    signedInOwner &&
    manualSelection?.owner === signedInOwner &&
    manualSelection.reload === overviewReload
      ? manualSelection
      : null;
  const manualMarket = useCallback(
    (
      json: { kind: "overview" } | { kind: "candles"; symbol: string; range: ChartRange },
      signal: AbortSignal,
    ) => {
      if (!signedInOwner) return Promise.reject(new Error("Sign in to refresh market data."));
      return requestPrivate("market", MANUAL_MARKET_PATH, signedInOwner, {
        method: "POST",
        json,
        signal,
      });
    },
    [requestPrivate, signedInOwner],
  );
  const manualOverview = useCallback(
    (signal: AbortSignal) => manualMarket({ kind: "overview" }, signal),
    [manualMarket],
  );
  const manualChart = useCallback(
    (signal: AbortSignal) =>
      manualMarket({ kind: "candles", symbol: selected.symbol, range }, signal),
    [manualMarket, range, selected.symbol],
  );
  const manualWatchlist = useCallback(
    (symbol: string, signal: AbortSignal) =>
      manualMarket({ kind: "candles", symbol, range: "1m" }, signal),
    [manualMarket],
  );
  const overview = useCachedMarketResource<MarketOverview>(
    marketsVisited ? "/api/stocks" : null,
    overviewReload,
    true,
    manual ? manualOverview : undefined,
  );
  const sharesOverviewRefresh =
    range === "1m" &&
    DEFAULT_INSTRUMENTS.some((instrument) => instrument.symbol === selected.symbol);
  // Probe both caches immediately. Only the overlapping upstream download waits.
  const chart = useCachedMarketResource<CandleResponse>(
    marketsVisited
      ? `/api/stocks/${encodeURIComponent(selected.symbol)}/candles?range=${range}`
      : null,
    chartReload,
    !sharesOverviewRefresh || overview.hasSettled,
    manual?.symbol === selected.symbol && manual.range === range ? manualChart : undefined,
  );
  const chartLoading = chart.loading;
  const searchQuery = query.trim();
  const search = useMarketResource<SearchResponse>(
    activeView === "markets" && searchQuery.length >= 2
      ? `/api/stocks/search?q=${encodeURIComponent(searchQuery)}`
      : null,
    0,
    400,
  );
  const marketData =
    chart.data?.symbol === selected.symbol && chart.data.range === range ? chart.data : null;
  const retainedChart = useRef<CandleResponse | null>(null);
  if (marketData?.candles.length) retainedChart.current = marketData;
  else if (retainedChart.current && retainedChart.current.symbol !== selected.symbol)
    retainedChart.current = null;
  const chartCanvasData =
    marketData && marketData.candles.length
      ? marketData
      : chartLoading && retainedChart.current?.symbol === selected.symbol
        ? retainedChart.current
        : null;
  const watchlistQuotes = useWatchlistQuotes({
    items: watchlist.items,
    overview: overview.data,
    selectedQuote: marketData,
    active:
      activeView === "markets" &&
      pickerTab === "watchlist" &&
      !searchQuery &&
      watchlist.authenticated,
    owner: watchlist.authenticated ? watchlist.sessionKey : null,
    refreshKey: overviewReload,
    manualQuote: manual?.watchlist && pickerTab === "watchlist" ? manualWatchlist : undefined,
    selectedInstrument: selected,
    selectedRange: range,
    selectedActive: activeView === "markets",
    selectedChartSettled: chart.hasSettled,
    overviewPending: overview.loading || overview.refreshing,
  });
  const selectedQuote = watchlistQuotes.quotes[selected.symbol];
  const chartChangePercent =
    range === "1d" ? selectedQuote?.changePercent : candleRangeChangePercent(marketData?.candles);
  const stocks = DEFAULT_INSTRUMENTS.map((instrument) => {
    const quote = watchlistQuotes.quotes[instrument.symbol];
    const realIndexPrice =
      instrument.instrumentType === "index" &&
      !overview.data?.isMock &&
      quote?.adjustment === "split_and_dividend_adjusted" &&
      Number.isFinite(quote.latestClose);
    return { ...instrument, ...quote, realIndexPrice };
  });
  const markNavigation = useWorkspaceJourney({
    view: navigationView,
    access: checkingAccess ? "checking" : journeyAccess(encryptedWorkspace, ownerConfigStatus),
    owner: encryptedWorkspace.owner,
    marketState: stocks.some((stock) => stock.realIndexPrice)
      ? "ready"
      : overview.error
        ? "error"
        : "loading",
  });
  const navigate = (view: WorkspaceView, intent: "page" | "handoff" = "page") => {
    if ((privateNavigationDisabled && view !== "markets") || (view === "users" && !usersTabVisible))
      return;
    markNavigation(intent === "page" ? view : null);
    scrollPositions.current[navigationView] = window.scrollY ?? 0;
    if (view !== "inbox") clearInboxResultLink();
    // All workspace views already live in this layout. A server transition can
    // reload an older client after deployment and destroy its in-memory keys.
    // Next's native-history integration updates usePathname without that fetch.
    window.history.pushState(null, "", workspaceHref(view));
  };
  const interval = marketData?.interval ?? (range === "1d" ? "5m" : range === "1w" ? "30m" : "1d");

  const marketRefreshing =
    overview.loading ||
    overview.refreshing ||
    chart.loading ||
    chart.refreshing ||
    (pickerTab === "watchlist" && watchlistQuotes.loading);
  const overviewWarning = overview.refreshError || overview.data?.warning;
  const showOverviewWarning =
    overviewWarning &&
    (!overview.data?.stocks.some((stock) => stock.latestClose != null) ||
      ![
        "The shared daily market refresh limit has been reached.",
        "Market refreshes are temporarily limited. Please try again shortly.",
      ].includes(overviewWarning));
  const marketRefreshOutcome =
    manual && !marketRefreshing && overview.hasSettled && chart.hasSettled
      ? overview.manualOutcome === "updated" || chart.manualOutcome === "updated"
        ? "refreshComplete"
        : overview.manualOutcome === "unchanged" && chart.manualOutcome === "unchanged"
          ? "refreshUnchanged"
          : null
      : null;

  function refreshMarket() {
    if (signedInOwner)
      setManualSelection({
        owner: signedInOwner,
        reload: overviewReload + 1,
        symbol: selected.symbol,
        range,
        watchlist: pickerTab === "watchlist",
      });
    setOverviewReload((value) => value + 1);
    setChartReload((value) => value + 1);
  }

  function selectInstrument(instrument: Instrument) {
    setSelected(instrument);
    setQuery("");
    pickerDialog.current?.close();
    setPickerOpen(false);
    // Mobile selection returns to the detail itself, including picks from the index strip.
    if (window.matchMedia("(max-width: 1199px)").matches) {
      window.requestAnimationFrame(() => {
        chartHeading.current?.focus({ preventScroll: true });
        chartHeading.current?.scrollIntoView({ block: "start", behavior: "instant" });
      });
    }
  }

  function renderQuote(stock: Instrument & Partial<StockSummary>) {
    return (
      <>
        <span className="symbol-block">
          <strong>{stock.symbol}</strong>
          <small>{stock.name}</small>
        </span>
        <span className="quote-block">
          <strong>{formatPrice(stock.latestClose, stock, locale)}</strong>
          <small className={changeClass(stock.changePercent)}>
            {formatChange(stock.changePercent, locale)}
            {stock.isStale && <span className="quote-stale"> · {t("market.cached")}</span>}
          </small>
        </span>
      </>
    );
  }

  function renderPicker(id: string) {
    return (
      <>
        <div className="picker-heading">
          <div>
            <p className="eyebrow">{t("market.radar")}</p>
            <h2>{t("market.symbols")}</h2>
          </div>
          <span className="small-tag">US</span>
        </div>
        <div className="discovery">
          <label className="sr-only" htmlFor={`${id}-search`}>
            {t("market.find")}
          </label>
          <div className="search-field">
            <SearchIcon />
            <input
              id={`${id}-search`}
              type="search"
              autoComplete="off"
              spellCheck={false}
              maxLength={50}
              placeholder={t("market.placeholder")}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape" && query) {
                  event.preventDefault();
                  event.stopPropagation();
                  setQuery("");
                }
              }}
              aria-describedby={`${id}-search-status`}
            />
          </div>
          <div
            id={`${id}-search-status`}
            className="search-status"
            role="status"
            aria-live="polite"
          >
            {searchQuery.length === 1 && t("market.minimum")}
            {searchQuery.length >= 2 && search.loading && t("market.searching")}
            {searchQuery.length >= 2 && search.error && message(search.error)}
            {searchQuery.length >= 2 &&
              search.data &&
              !search.data.stocks.length &&
              t("market.emptySearch")}
            {searchQuery.length >= 2 && message(search.data?.warning)}
          </div>
        </div>
        {searchQuery.length >= 2 ? (
          <ul className="search-results" aria-label={t("market.searchResults")}>
            {search.data?.stocks.slice(0, 10).map((instrument) => (
              <li key={instrument.symbol}>
                <button type="button" onClick={() => selectInstrument(instrument)}>
                  <span className="symbol-block">
                    <strong>{instrument.symbol}</strong>
                    <small>{instrument.name}</small>
                  </span>
                  <span className="result-arrow" aria-hidden="true">
                    ↗
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <>
            <div className="picker-tabs" aria-label={t("market.lists")}>
              <button
                type="button"
                aria-pressed={pickerTab === "markets"}
                onClick={() => setPickerTab("markets")}
              >
                {t("market.markets")}
              </button>
              <button
                type="button"
                aria-pressed={pickerTab === "watchlist"}
                onClick={() => setPickerTab("watchlist")}
              >
                {t("market.watchlist")}
                {watchlist.authenticated && (
                  <span className="tab-count">{watchlist.items.length}</span>
                )}
              </button>
            </div>
            <div
              className="picker-list"
              tabIndex={id === "desktop" ? 0 : undefined}
              role="region"
              aria-label={t(pickerTab === "markets" ? "market.overview" : "watchlist.saved")}
            >
              {pickerTab === "markets" ? (
                <section className="market-list" aria-label={t("market.overview")}>
                  <div className="list-caption">
                    <span>{t("market.symbolName")}</span>
                    <span>{t("market.lastDay")}</span>
                  </div>
                  <h3>{t("market.major")}</h3>
                  {stocks
                    .filter((stock) => stock.instrumentType === "index")
                    .map((stock) => (
                      <button
                        className={`stock-row ${stock.symbol === selected.symbol ? "active" : ""}`}
                        key={stock.symbol}
                        onClick={() => selectInstrument(stock)}
                        type="button"
                        aria-pressed={stock.symbol === selected.symbol}
                      >
                        {renderQuote(stock)}
                      </button>
                    ))}
                  <h3>{t("market.seven")}</h3>
                  {stocks
                    .filter((stock) => stock.instrumentType === "stock")
                    .map((stock) => (
                      <button
                        className={`stock-row ${stock.symbol === selected.symbol ? "active" : ""}`}
                        key={stock.symbol}
                        onClick={() => selectInstrument(stock)}
                        type="button"
                        aria-pressed={stock.symbol === selected.symbol}
                      >
                        {renderQuote(stock)}
                      </button>
                    ))}
                </section>
              ) : (
                <PersonalWatchlist
                  watchlist={watchlist}
                  selectedSymbol={selected.symbol}
                  onSelect={selectInstrument}
                  headingId={`${id}-watchlist-title`}
                  quotes={watchlistQuotes.quotes}
                  quotesLoading={watchlistQuotes.loading}
                  onQuoteVisible={watchlistQuotes.requestQuote}
                  onRequestInvite={openInviteRequest}
                />
              )}
            </div>
          </>
        )}
        <div className="picker-footer">
          <button
            className="text-button"
            type="button"
            disabled={marketRefreshing}
            onClick={refreshMarket}
          >
            {t(marketRefreshing ? "market.updating" : "market.refresh")}
          </button>
        </div>
        {marketRefreshOutcome && (
          <p className="overview-notice" role="status">
            {t(`market.${marketRefreshOutcome}`)}
          </p>
        )}
        {overview.error && (
          <p className="overview-notice error" role="status">
            {message(overview.error)}
          </p>
        )}
        {showOverviewWarning && (
          <p className="overview-notice" role="status">
            {message(overviewWarning)}
          </p>
        )}
      </>
    );
  }

  return (
    <div className="app-shell">
      {activeView === "markets" && (
        <a className="skip-link" href="#instrument-heading">
          {t("nav.skip")}
        </a>
      )}
      <WorkspaceSidebar
        activeView={navigationView === "resourcesHistory" ? "resources" : navigationView}
        privateNavigationDisabled={privateNavigationDisabled}
        canManageUsers={usersTabVisible}
        onNavigate={navigate}
        workspace={encryptedWorkspace}
        onRequestInvite={openInviteRequest}
      />
      {!pickerOpen && activeView === "markets" && <WatchlistNotification watchlist={watchlist} />}
      <main className="workspace-content" id="workspace-content">
        {(blockedView || checkingUsersAccess) && checkingAccess ? (
          <div className="workspace-session-loading" role="status" aria-live="polite">
            <span className="workspace-session-spinner" aria-hidden="true" />
            <span className="sr-only">{t("account.checking")}</span>
          </div>
        ) : (
          <WorkspaceAccessBanner
            blockedView={blockedView}
            onRequestInvite={() => setInviteRequestOpen(true)}
          />
        )}
        <div className="workspace-page" hidden={activeView !== "users"}>
          {usersTabVisible && visited.current.has("users") && (
            <UserManagementPanel active={activeView === "users"} />
          )}
        </div>
        <div className="workspace-page" hidden={activeView !== "settings"}>
          {!privateNavigationDisabled && visited.current.has("settings") && (
            <SettingsPanel workspace={encryptedWorkspace} />
          )}
        </div>
        <div className="workspace-page" hidden={activeView !== "resources"}>
          {!privateNavigationDisabled && visited.current.has("resources") && (
            <ResourcesPanel
              watchlist={watchlist}
              active={activeView === "resources"}
              onOpenHistory={() => navigate("resourcesHistory", "handoff")}
              onCreateTask={(binding) => {
                if (!encryptedWorkspace.authenticated || !encryptedWorkspace.owner) return;
                setTaskRequest({
                  owner: encryptedWorkspace.owner,
                  binding,
                  nonce: ++taskRequestSerial.current,
                });
                navigate("tasks", "handoff");
              }}
              workspace={encryptedWorkspace}
              holdingsSyncStatus={syncStatus(selectedHoldingsSync)}
              onRetryHoldingsSync={() => retryResourceSync(selectedHoldingsSync)}
              followsSync={
                selectedFollowsSync && followsSyncStatus
                  ? {
                      revision: selectedFollowsSync.saved.revision,
                      status: followsSyncStatus,
                      retry: () => retryResourceSync(selectedFollowsSync),
                    }
                  : undefined
              }
              watchlistSync={
                selectedWatchlistSync && watchlistSyncStatus
                  ? {
                      revision: selectedWatchlistSync.saved.revision,
                      status: watchlistSyncStatus,
                      retry: () => retryResourceSync(selectedWatchlistSync),
                    }
                  : undefined
              }
              beforeSaveFollows={beforeSaveFollows}
              onSavedFollows={onSavedFollows}
              onOpenWatchlist={() => {
                setPickerTab("watchlist");
                navigate("markets", "handoff");
              }}
            />
          )}
        </div>
        <div className="workspace-page" hidden={activeView !== "resourcesHistory"}>
          {!privateNavigationDisabled && visited.current.has("resourcesHistory") && (
            <HoldingsHistoryPanel
              workspace={encryptedWorkspace}
              active={activeView === "resourcesHistory"}
              onBack={() => navigate("resources", "handoff")}
            />
          )}
        </div>
        <div className="workspace-page" hidden={activeView !== "tasks"}>
          {!privateNavigationDisabled && visited.current.has("tasks") && (
            <TasksPanel
              persistent={persistent}
              onAgentConnectionsNeeded={requestTaskAgents}
              onNavigate={(view: "agents" | "inbox") =>
                navigate(view, view === "inbox" ? "handoff" : "page")
              }
              workspace={encryptedWorkspace}
              active={activeView === "tasks"}
              request={taskRequest?.owner === encryptedWorkspace.owner ? taskRequest : null}
              onRequestConsumed={() => setTaskRequest(null)}
            />
          )}
        </div>
        <div className="workspace-page" hidden={activeView !== "agents"}>
          {!privateNavigationDisabled && visited.current.has("agents") && (
            <PersistentAgentsPanel
              workspace={encryptedWorkspace}
              model={persistent}
              origin={preferredAgentOrigin}
              hubOrigin={hubOrigin}
              brandOrigin={brandOrigin}
              active={activeView === "agents"}
            />
          )}
        </div>
        <div className="market-view" hidden={activeView !== "markets"}>
          <section className="index-strip" aria-label={t("market.indices")}>
            {stocks
              .filter((stock) => stock.instrumentType === "index")
              .map((stock) => (
                <button
                  className={`index-card ${stock.symbol === selected.symbol ? "active" : ""}`}
                  key={stock.symbol}
                  onClick={() => selectInstrument(stock)}
                  type="button"
                  aria-pressed={stock.symbol === selected.symbol}
                >
                  <span className="index-name">
                    {stock.symbol === "SPX"
                      ? t("market.spx")
                      : stock.symbol === "IXIC"
                        ? t("market.ixic")
                        : t("market.dji")}
                  </span>
                  <strong data-journey-quote={stock.realIndexPrice ? true : undefined}>
                    {formatPrice(stock.latestClose, stock, locale)}
                  </strong>
                  <span className={changeClass(stock.changePercent)}>
                    {formatChange(stock.changePercent, locale)}
                  </span>
                  {stock.isStale && <small>{t("market.cached")}</small>}
                </button>
              ))}
          </section>
          <section className="workspace">
            <article
              className="chart-panel"
              aria-label={t("chart.details", { symbol: selected.symbol })}
            >
              <div className="chart-topline">
                <span className="breadcrumb">
                  {t("nav.markets")} <span>/</span> {t("chart.unitedStates")} <span>/</span>{" "}
                  <b>{selected.symbol}</b>
                </span>
                <span className={`data-badge ${overview.data?.isMock ? "mock-badge" : ""}`}>
                  {overview.data?.isMock ? t("chart.simulatedBadge") : t("chart.snapshotBadge")}
                </span>
              </div>
              <div className="chart-header">
                <div className="instrument-identity">
                  <span className="instrument-avatar" aria-hidden="true">
                    {selected.symbol.slice(0, 1)}
                  </span>
                  <div>
                    <h1 id="instrument-heading" ref={chartHeading} tabIndex={-1}>
                      {selected.symbol}
                      <span className="instrument-kind">
                        {selected.instrumentType === "index" ? t("chart.index") : t("chart.stock")}
                      </span>
                    </h1>
                    <p>{marketData?.name ?? selected.name}</p>
                  </div>
                </div>
                <div className="chart-actions">
                  <WatchlistAction watchlist={watchlist} instrument={selected} />
                  <button
                    type="button"
                    className="symbol-picker-button"
                    onClick={() => {
                      pickerDialog.current?.showModal();
                      setPickerOpen(true);
                    }}
                    aria-haspopup="dialog"
                  >
                    <SearchIcon />
                    <span>{t("market.symbols")}</span>
                  </button>
                </div>
              </div>
              {watchlist.authenticated && watchlist.error && (
                <div className="chart-watchlist-feedback" role="status" aria-live="polite">
                  <span className={watchlist.error ? "account-error" : ""}>
                    {message(watchlist.error)}
                  </span>
                  {watchlist.error && (
                    <button
                      className="text-button"
                      type="button"
                      disabled={watchlist.busy}
                      onClick={() => void watchlist.reload()}
                    >
                      {t("watchlist.reload")}
                    </button>
                  )}
                </div>
              )}
              <div className="price-summary" aria-live="polite">
                <div className="price-line">
                  <strong>{formatPrice(selectedQuote?.latestClose, selected, locale)}</strong>
                  <span className={changeClass(chartChangePercent)}>
                    {formatChange(chartChangePercent, locale)}
                  </span>
                </div>
                <span className="price-caption">
                  {selectedQuote
                    ? `${selectedQuote.dataDate ?? "—"} · ${selected.instrumentType === "index" ? t("chart.indexPoints") : selected.currency}`
                    : t("chart.latest")}
                  <span>{t("chart.dailySnapshot")}</span>
                  <span>
                    {range === "1d"
                      ? t("chart.previousClose")
                      : t("chart.rangeChange", { range: range.toUpperCase() })}
                  </span>
                  {selectedQuote?.isStale && <span>{t("market.cached")}</span>}
                </span>
              </div>
              <div className="chart-toolbar">
                <div className="range-switch" aria-label={t("chart.timeRange")}>
                  {CHART_RANGES.map((value) => (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={range === value}
                      title={t(`ranges.${value}`)}
                      onClick={() => {
                        rangeTouched.current = true;
                        setRange(value);
                      }}
                    >
                      {value.toUpperCase()}
                    </button>
                  ))}
                </div>
                <span className="interval-label">
                  {t(
                    interval === "5m"
                      ? "chart.fiveMinute"
                      : interval === "30m"
                        ? "chart.thirtyMinute"
                        : "chart.daily",
                  )}
                </span>
              </div>
              <div className="chart-stage" aria-busy={chartLoading}>
                {chartCanvasData && (
                  <CandlestickChart
                    data={chartCanvasData.candles}
                    quote={marketData ? (selectedQuote ?? null) : null}
                    range={chartCanvasData.range}
                    interval={chartCanvasData.interval}
                    theme={resolvedTheme}
                    locale={locale}
                  />
                )}
                {chartLoading && (
                  <div
                    className={chartCanvasData ? "state-message chart-overlay" : "state-message"}
                    role="status"
                  >
                    <span className="loading-bars" aria-hidden="true">
                      <i />
                      <i />
                      <i />
                      <i />
                      <i />
                    </span>
                    <p>{t("chart.loading")}</p>
                    <small>
                      {selected.symbol} · {t(`ranges.${range}`)}
                    </small>
                  </div>
                )}
                {!chartLoading && chart.error && (
                  <div className="state-message error" role="status">
                    <p>{message(chart.error)}</p>
                    <button
                      className="account-button secondary"
                      type="button"
                      onClick={refreshMarket}
                    >
                      {t("chart.retry")}
                    </button>
                  </div>
                )}
                {!chartLoading && !chart.error && chart.data && !marketData && (
                  <div className="state-message" role="status">
                    <p>{t("chart.rangeUnavailable")}</p>
                    <button className="text-button" type="button" onClick={refreshMarket}>
                      {t("chart.retry")}
                    </button>
                  </div>
                )}
                {!chartLoading && !chart.error && marketData && !marketData.candles.length && (
                  <div className="state-message" role="status">
                    {t("chart.empty")}
                  </div>
                )}
              </div>
              <InstrumentMetrics instrument={selected} candleData={marketData} />
              <div className="data-status" role="status">
                <span className="status-dot" />
                <span>{marketData?.isMock ? t("chart.simulated") : t("chart.source")}</span>
                {chart.refreshing && <span>{t("market.updating")}</span>}
                {marketData?.isStale && (
                  <span className="cached-note">
                    {t(chart.refreshing ? "market.cached" : "chart.cached")}
                  </span>
                )}
                {marketData?.isPartial && (
                  <span className="partial-note">{t("chart.partial")}</span>
                )}
              </div>
              {chart.refreshError && marketData && (
                <p className="market-warning" role="status">
                  {message(chart.refreshError)}{" "}
                  <button className="text-button" type="button" onClick={refreshMarket}>
                    {t("chart.retry")}
                  </button>
                </p>
              )}
              <details className="data-details">
                <summary>
                  {t("chart.about")}
                  <span>{t("chart.sourceTiming")}</span>
                </summary>
                <div>
                  <p>
                    {t(`ranges.${range}`)} ·{" "}
                    {t(
                      interval === "5m"
                        ? "chart.fiveMinute"
                        : interval === "30m"
                          ? "chart.thirtyMinute"
                          : "chart.daily",
                    )}
                    {interval !== "1d" && ` · ${t("chart.regularSession")}`}
                  </p>
                  <p>{t("chart.snapshotPolicy")}</p>
                  <p>
                    {t("chart.fetched", {
                      time: formatFetchedAt(marketData?.fetchedAt, locale),
                      date: marketData?.dataDate ?? "—",
                    })}
                  </p>
                  {marketData?.adjustment === "split_and_dividend_adjusted" && (
                    <p>{t("chart.adjusted")}</p>
                  )}
                  {!chart.refreshError && marketData?.warning && (
                    <p className="market-warning">{message(marketData.warning)}</p>
                  )}
                </div>
              </details>
            </article>
            <aside className="market-sidebar" aria-label={t("market.radar")}>
              <section className="market-radar">{renderPicker("desktop")}</section>
              <div className="fx-slot">
                <FxRatesPanel active={activeView === "markets"} />
              </div>
            </aside>
          </section>
        </div>
        {activeView === "markets" && (
          <footer className="workspace-footer">
            <span>
              <strong>Foliocrew</strong> {t("nav.tagline")}
            </span>
            <span>{t("nav.footer")}</span>
          </footer>
        )}
      </main>
      <dialog
        ref={pickerDialog}
        className="symbol-dialog"
        aria-label={t("market.chooseSymbol")}
        onClose={() => {
          setQuery("");
          setPickerOpen(false);
        }}
      >
        <div className="dialog-topline">
          <span>{t("market.explore")}</span>
          <button
            type="button"
            className="dialog-close dialog-icon-button"
            aria-label={t("market.closePicker")}
            onClick={() => pickerDialog.current?.close()}
          >
            <span className="dialog-close-icon" aria-hidden="true" />
          </button>
        </div>
        {renderPicker("mobile")}
        {pickerOpen && <WatchlistNotification watchlist={watchlist} />}
      </dialog>
      <InvitationRequestDialog
        open={inviteRequestOpen && showInviteRequest}
        onClose={() => setInviteRequestOpen(false)}
      />
    </div>
  );
}
