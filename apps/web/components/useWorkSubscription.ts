"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { WorkEventsSummary } from "@/lib/connection-summary";

type State = "ready" | "needs_subscription" | "unavailable" | "checking" | "error";
type Reader = (path: string, signal: AbortSignal) => Promise<Record<string, unknown>>;

export function useWorkSubscription(
  scope: string | null,
  vault: string | undefined,
  connection: string | undefined,
  read: Reader,
  prefetched?: WorkEventsSummary | null,
  prefetchedRevision = 0,
  prefetchedPending = false,
) {
  const key = scope && vault && connection ? JSON.stringify([scope, vault, connection]) : null;
  const latest = useRef(read);
  latest.current = read;
  const [revision, setRevision] = useState(0);
  const [manualOverride, setManualOverride] = useState<{
    key: string;
    prefetchedRevision: number;
  } | null>(null);
  const [value, setValue] = useState<{ key: string; state: State } | null>(null);
  const lastResolved = useRef<{ key: string; state: State } | null>(null);
  const liveVerify = useRef<{ key: string; controller: AbortController } | null>(null);
  const prefetchedState: State | null =
    !key || !prefetched
      ? null
      : prefetched.state === "ready" || prefetched.state === "needs_subscription"
        ? prefetched.connectionId === connection
          ? prefetched.state
          : "unavailable"
        : "unavailable";
  if (key && prefetchedState !== null) {
    lastResolved.current = { key, state: prefetchedState };
  }
  const manualActive =
    manualOverride !== null &&
    manualOverride.key === key &&
    manualOverride.prefetchedRevision === prefetchedRevision;
  useEffect(() => {
    if (!key || !vault) return;
    if (prefetchedPending && !manualActive) return;
    if (prefetchedState !== null && !manualActive) return;
    if (typeof document !== "undefined" && document.visibilityState === "hidden" && !manualActive)
      return;
    if (lastResolved.current?.key === key && !manualActive) return;
    const abort = new AbortController();
    setValue((prev) => (prev?.key === key ? prev : { key, state: "checking" }));
    void latest
      .current(`/api/v3/provider-connections/${vault}/chatgpt/work-events`, abort.signal)
      .then((reply) => {
        if (abort.signal.aborted) return;
        let resolved: State = "unavailable";
        if (
          reply.connectionId === connection &&
          (reply.state === "ready" || reply.state === "needs_subscription")
        )
          resolved = reply.state;
        lastResolved.current = { key, state: resolved };
        setValue({ key, state: resolved });
      })
      .catch(() => {
        if (!abort.signal.aborted) setValue({ key, state: "error" });
      });
    return () => abort.abort();
  }, [key, vault, connection, revision, prefetchedState, prefetchedPending, manualActive]);
  useEffect(
    () => () => {
      liveVerify.current?.controller.abort();
      liveVerify.current = null;
    },
    [key],
  );
  const verifyLive = useCallback(async (): Promise<State> => {
    if (!key || !vault) return "unavailable";
    liveVerify.current?.controller.abort();
    const controller = new AbortController();
    liveVerify.current = { key, controller };
    setManualOverride({ key, prefetchedRevision });
    setValue({ key, state: "checking" });
    try {
      const reply = await latest.current(
        `/api/v3/provider-connections/${vault}/chatgpt/work-events`,
        controller.signal,
      );
      if (controller.signal.aborted) return "checking";
      let resolved: State = "unavailable";
      if (
        reply.connectionId === connection &&
        (reply.state === "ready" || reply.state === "needs_subscription")
      )
        resolved = reply.state;
      lastResolved.current = { key, state: resolved };
      setValue({ key, state: resolved });
      return resolved;
    } catch {
      if (controller.signal.aborted) return "checking";
      setValue({ key, state: "error" });
      return "error";
    } finally {
      if (liveVerify.current?.controller === controller) liveVerify.current = null;
    }
  }, [key, vault, connection, prefetchedRevision]);
  const refresh = useCallback(() => {
    if (key) setManualOverride({ key, prefetchedRevision });
    setRevision((n) => n + 1);
  }, [key, prefetchedRevision]);
  const state: State = !key
    ? "checking"
    : prefetchedState !== null && !manualActive
      ? prefetchedState
      : value?.key === key
        ? value.state
        : lastResolved.current?.key === key
          ? lastResolved.current.state
          : "checking";
  return { state, refresh, verifyLive };
}
