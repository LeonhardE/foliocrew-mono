"use client";
import { useEffect, useRef, useState } from "react";

type State = "ready" | "needs_subscription" | "unavailable" | "checking" | "error";
type Reader = (path: string, signal: AbortSignal) => Promise<Record<string, unknown>>;

export function useWorkSubscription(
  scope: string | null,
  vault: string | undefined,
  connection: string | undefined,
  read: Reader,
) {
  const key = scope && vault && connection ? JSON.stringify([scope, vault, connection]) : null;
  const latest = useRef(read);
  latest.current = read;
  const [revision, setRevision] = useState(0);
  const [value, setValue] = useState<{ key: string; state: State } | null>(null);
  useEffect(() => {
    if (!key || !vault) return;
    const abort = new AbortController();
    setValue({ key, state: "checking" });
    void latest
      .current(`/api/v3/provider-connections/${vault}/chatgpt/work-events`, abort.signal)
      .then((reply) => {
        if (abort.signal.aborted) return;
        let state: State = "unavailable";
        if (
          reply.connectionId === connection &&
          (reply.state === "ready" || reply.state === "needs_subscription")
        )
          state = reply.state;
        setValue({ key, state });
      })
      .catch(() => {
        if (!abort.signal.aborted) setValue({ key, state: "error" });
      });
    return () => abort.abort();
  }, [key, vault, connection, revision]);
  const refresh = () => setRevision((n) => n + 1);
  const state: State = key && value?.key === key ? value.state : "checking";
  return { state, refresh };
}
