export function isMobileClient(userAgent?: string, maxTouchPoints?: number): boolean {
  const ua = userAgent ?? (typeof navigator !== "undefined" ? (navigator.userAgent ?? "") : "");
  if (!ua) return false;
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua)) return true;
  const points =
    maxTouchPoints ?? (typeof navigator !== "undefined" ? (navigator.maxTouchPoints ?? 0) : 0);
  return /\bMacintosh\b/i.test(ua) && points > 1;
}

export function providerOutboundUrl(
  provider: string,
  purpose: "connect" | "chat" | "routines" = "chat",
  mobile = isMobileClient(),
): string {
  switch (provider) {
    case "claude":
      return purpose === "routines" ? "https://claude.ai/code/routines" : "https://claude.ai/new";
    case "chatgpt":
      return purpose === "connect" && !mobile
        ? "https://chatgpt.com/plugins"
        : "https://chatgpt.com/";
    default:
      return "https://muse.ai/";
  }
}

export function providerLinkTargetProps(mobile = isMobileClient()): {
  target?: "_blank";
  rel?: "noopener noreferrer";
} {
  return mobile ? {} : { target: "_blank", rel: "noopener noreferrer" };
}
