(function () {
  const SUPPORTED = ["en", "zh", "zh-Hant"];

  function normalizeLang(raw) {
    if (!raw || typeof raw !== "string") return "en";
    const lower = raw.trim().toLowerCase();
    if (lower === "zh-hant" || lower === "zh-tw" || lower === "zh-hk" || lower === "zh-mo") {
      return "zh-Hant";
    }
    if (lower === "zh" || lower === "zh-hans" || lower === "zh-cn" || lower === "zh-sg") {
      return "zh";
    }
    return "en";
  }

  function applyLanguage(lang) {
    const active = SUPPORTED.includes(lang) ? lang : "en";
    document.documentElement.lang = active;
    for (const block of document.querySelectorAll("[data-privacy-lang]")) {
      block.hidden = block.getAttribute("data-privacy-lang") !== active;
    }
    for (const button of document.querySelectorAll("[data-set-lang]")) {
      button.setAttribute(
        "aria-pressed",
        button.getAttribute("data-set-lang") === active ? "true" : "false",
      );
    }
  }

  const params = new URLSearchParams(window.location.search);
  const queryLang = params.get("lang");
  const initial = queryLang ? normalizeLang(queryLang) : normalizeLang(navigator.language);
  applyLanguage(initial);

  for (const button of document.querySelectorAll("[data-set-lang]")) {
    button.addEventListener("click", () => {
      const next = button.getAttribute("data-set-lang") || "en";
      applyLanguage(next);
      try {
        const url = new URL(window.location.href);
        url.searchParams.set("lang", next);
        window.history.replaceState(null, "", url.pathname + url.search + url.hash);
      } catch {
        // Ignore history rewrite failures in restricted contexts.
      }
    });
  }
})();
