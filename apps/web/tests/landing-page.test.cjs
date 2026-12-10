const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { execFileSync } = require("node:child_process");

const landingDir = path.resolve(__dirname, "../landing");
const buildScript = path.resolve(__dirname, "../scripts/build-landing.mjs");

function readLanding(name) {
  return fs.readFileSync(path.join(landingDir, name), "utf8");
}

function makeEl(initial = {}) {
  return {
    textContent: initial.textContent || "",
    value: initial.value || "",
    checked: initial.checked ?? true,
    hidden: Boolean(initial.hidden),
    disabled: Boolean(initial.disabled),
    tabIndex: initial.tabIndex ?? 0,
    id: initial.id || "",
    className: "",
    content: initial.content || "",
    dataset: { ...(initial.dataset || {}) },
    attrs: { ...(initial.attrs || {}) },
    listeners: {},
    children: [],
    setAttribute(name, val) {
      this.attrs[name] = String(val);
    },
    getAttribute(name) {
      return Object.hasOwn(this.attrs, name) ? this.attrs[name] : null;
    },
    addEventListener(type, fn) {
      this.listeners[type] = this.listeners[type] || [];
      this.listeners[type].push(fn);
    },
    dispatch(type, event = {}) {
      for (const fn of this.listeners[type] || []) fn(event);
    },
    append(...nodes) {
      this.children.push(...nodes);
    },
    replaceChildren(...nodes) {
      this.children = [...nodes];
    },
    getContext() {
      return null;
    },
    focus() {},
  };
}

function createLandingHarness({ href = "https://foliocrew.app/", browserLang = "en-US" } = {}) {
  const html = readLanding("index.html");
  const flowStageJs = readLanding("flow-stage.js");
  const landingJs = readLanding("landing.js");

  const dataTextKeys = [...html.matchAll(/data-text="([^"]+)"/g)].map((m) => m[1]);
  const dataLabelKeys = [...html.matchAll(/data-label="([^"]+)"/g)].map((m) => m[1]);

  const textEls = dataTextKeys.map((k) => makeEl({ dataset: { text: k }, textContent: k }));
  const labelEls = dataLabelKeys.map((k) => makeEl({ dataset: { label: k } }));
  const mirrorLinks = [makeEl({ attrs: { href: "#top" } }), makeEl({ attrs: { href: "#top" } })];
  const primaryLink = makeEl({ attrs: { href: "https://hub.foliocrew.app/" } });
  const languageSelect = makeEl({ value: "en" });
  const metaDesc = makeEl();
  const docEl = { lang: "en" };

  const scenarios = ["ai-brief", "decision", "creators", "portfolio"];
  const tabButtons = scenarios.map((id, i) =>
    makeEl({
      id: `tab-${id}`,
      dataset: { scenario: id },
      tabIndex: i === 0 ? 0 : -1,
      attrs: { "aria-selected": String(i === 0) },
    }),
  );

  const contextRows = Object.fromEntries(
    ["holdings", "watchlist", "creators"].map((key) => {
      const input = makeEl({ checked: true });
      const row = makeEl({ hidden: key !== "creators" });
      row.querySelector = (sel) => (sel === "input" ? input : null);
      return [key, { row, input }];
    }),
  );

  const wbContextControls = makeEl({ hidden: false });
  wbContextControls.querySelector = (sel) => {
    const m = sel.match(/^\[data-context-row="([^"]+)"\]$/);
    return m && contextRows[m[1]] ? contextRows[m[1]].row : null;
  };

  const agentInputs = Object.fromEntries(
    ["chatgpt", "claude", "gemini", "muse"].map((id) => [id, makeEl({ checked: true })]),
  );

  const reportCards = Object.fromEntries(
    ["chatgpt", "claude", "gemini", "muse"].map((id) => {
      const route = makeEl();
      const status = makeEl({ hidden: true });
      const summary = makeEl();
      const card = makeEl({ dataset: { reportAgent: id, state: "done" } });
      card.querySelector = (sel) => {
        if (sel === "[data-report-route]") return route;
        if (sel === "[data-report-status]") return status;
        if (sel === "[data-report-summary]") return summary;
        return null;
      };
      return [id, { card, route, status, summary }];
    }),
  );

  const flowStage = makeEl({ id: "flow-stage" });
  const wbPanel = makeEl();
  const wbSchedule = makeEl();
  const wbBuiltinNote = makeEl({ hidden: true });
  const wbPrompt = makeEl();
  const wbContextNone = makeEl({ hidden: true });
  const wbScopeNote = makeEl();
  const wbRun = makeEl();
  const wbPause = makeEl({ attrs: { "aria-pressed": "false" } });
  const wbCount = makeEl();
  const wbEmpty = makeEl({ hidden: true });
  const wbReports = makeEl({ dataset: { single: "false" } });
  const wbLiveNote = makeEl();

  const win = {};
  const ctx = vm.createContext({
    URL,
    window: win,
    navigator: { language: browserLang },
    location: { href, protocol: "https:" },
    history: { replaceState() {} },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    setTimeout,
    clearTimeout,
    document: {
      documentElement: docEl,
      title: "",
      hidden: false,
      createElement() {
        return makeEl();
      },
      addEventListener() {},
      getElementById(id) {
        if (id === "flow-stage") return flowStage;
        return null;
      },
      querySelectorAll(sel) {
        if (sel === "[data-text]") return textEls;
        if (sel === "[data-label]") return labelEls;
        if (sel === "[data-workspace-mirror]") return mirrorLinks;
        if (sel === ".wb-tab[data-scenario]") return tabButtons;
        return [];
      },
      querySelector(sel) {
        if (sel === "#language") return languageSelect;
        if (sel === "[data-workspace-primary]") return primaryLink;
        if (sel === 'meta[name="description"]') return metaDesc;
        if (sel === "#wb-panel") return wbPanel;
        if (sel === "#wb-schedule") return wbSchedule;
        if (sel === "#wb-builtin-note") return wbBuiltinNote;
        if (sel === "#wb-prompt") return wbPrompt;
        if (sel === "#wb-context-none") return wbContextNone;
        if (sel === "#wb-context-controls") return wbContextControls;
        if (sel === "#wb-scope-note") return wbScopeNote;
        if (sel === "#wb-run") return wbRun;
        if (sel === "#wb-pause") return wbPause;
        if (sel === "#wb-count") return wbCount;
        if (sel === "#wb-empty") return wbEmpty;
        if (sel === "#wb-reports") return wbReports;
        if (sel === "#wb-live-note") return wbLiveNote;
        const ctxMatch = sel.match(/^input\[name="ctx-([^"]+)"\]$/);
        if (ctxMatch && contextRows[ctxMatch[1]]) return contextRows[ctxMatch[1]].input;
        const agentMatch = sel.match(/^input\[name="agent-([^"]+)"\]$/);
        if (agentMatch && agentInputs[agentMatch[1]]) return agentInputs[agentMatch[1]];
        const cardMatch = sel.match(/^\.report-card\[data-report-agent="([^"]+)"\]$/);
        if (cardMatch && reportCards[cardMatch[1]]) return reportCards[cardMatch[1]].card;
        return null;
      },
    },
  });

  vm.runInContext(flowStageJs, ctx);
  vm.runInContext(landingJs, ctx);
  return {
    win,
    docEl,
    document: ctx.document,
    flowStage,
    metaDesc,
    textEls,
    labelEls,
    mirrorLinks,
    primaryLink,
    languageSelect,
    tabButtons,
    contextRows,
    agentInputs,
    reportCards,
    wbPrompt,
    wbBuiltinNote,
    wbContextNone,
    wbScopeNote,
    wbCount,
    wbEmpty,
    wbReports,
    wbRun,
    wbPause,
    dataTextKeys,
    dataLabelKeys,
  };
}

test("landing index.html preserves build placeholder, general-purpose positioning, 4 providers, 4 scenarios, and strict CSP hygiene", () => {
  const html = readLanding("index.html");
  assert.equal(html.split("__FOLIOCREW_WORKSPACE_URL__").length, 2);
  assert.ok(html.includes("<title>Foliocrew — Your own AI agents, one private workspace</title>"));
  assert.equal(/<title>[^<]*(4 providers|investment research)[^<]*<\/title>/i.test(html), false);
  assert.ok(html.includes("./landing.css?v=16"));
  assert.ok(html.includes("./flow-stage.js?v=16"));
  assert.ok(html.includes("./landing.js?v=16"));
  assert.equal(html.includes('class="header-cta"'), false);
  assert.equal(html.includes('class="section-kicker"'), false);
  assert.equal(html.includes('class="agent-routes"'), false);
  assert.equal(html.includes('class="agent-desc"'), false);

  // Zero inline script bodies, zero inline event handlers, zero inline styles, zero remote assets
  assert.equal(/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), false);
  assert.equal(/\son[a-z]+\s*=/i.test(html), false);
  assert.equal(/\sstyle\s*=/i.test(html), false);
  assert.equal(/(?:src|href)\s*=\s*["']https?:\/\//i.test(html), false);

  for (const provider of ["ChatGPT", "Claude", "Gemini", "Muse"]) {
    assert.ok(html.includes(provider), `missing provider ${provider} in index.html`);
  }

  for (const scenario of ["ai-brief", "decision", "creators", "portfolio"]) {
    assert.ok(
      html.includes(`data-scenario="${scenario}"`),
      `missing scenario tab ${scenario} in index.html`,
    );
  }
});

test("landing assets compile cleanly, omit obsolete cyber-deck files, and contain zero external URLs", () => {
  for (const removed of [
    "flow-scene.js",
    "flow-scene.css",
    "sample-dialog.js",
    "sample-dialog.css",
  ]) {
    assert.equal(
      fs.existsSync(path.join(landingDir, removed)),
      false,
      `${removed} should be removed`,
    );
  }

  for (const scriptName of ["flow-stage.js", "landing.js"]) {
    const code = readLanding(scriptName);
    assert.doesNotThrow(() => new vm.Script(code, { filename: scriptName }));
    assert.equal(/https?:\/\//i.test(code), false, `${scriptName} must not reference remote URLs`);
  }

  const landingCss = readLanding("landing.css");
  assert.equal(
    /https?:\/\//i.test(landingCss),
    false,
    "landing.css must not reference remote URLs",
  );
});

test("landing.js covers all HTML data-text and data-label keys in en, zh-Hans, and zh-Hant and auto-detects language", () => {
  const harness = createLandingHarness({ href: "https://foliocrew.app/", browserLang: "zh-TW" });
  assert.equal(harness.docEl.lang, "zh-Hant");
  assert.equal(harness.languageSelect.value, "zh-Hant");
  assert.equal(harness.win.FolioStage.getState().language, "zh-Hant");

  // Query parameter overrides navigator.language
  const overrideHarness = createLandingHarness({
    href: "https://foliocrew.app/?lang=zh-Hans",
    browserLang: "en-US",
  });
  assert.equal(overrideHarness.docEl.lang, "zh-Hans");
  assert.equal(overrideHarness.languageSelect.value, "zh-Hans");

  for (const lang of ["en", "zh-Hans", "zh-Hant"]) {
    harness.win.FolioLanding.setLanguage(lang);
    assert.equal(harness.docEl.lang, lang);
    assert.equal(harness.win.FolioStage.getState().language, lang);
    assert.ok(harness.document.title.length > 0);
    assert.ok((harness.metaDesc.getAttribute("content") || "").length > 0);

    const textMap = Object.fromEntries(
      harness.textEls.map((el) => [el.dataset.text, el.textContent]),
    );
    for (const key of harness.dataTextKeys) {
      assert.equal(typeof textMap[key], "string", `missing ${lang} copy for data-text="${key}"`);
      assert.ok(textMap[key].trim().length > 0, `empty ${lang} copy for data-text="${key}"`);
    }

    const labelMap = Object.fromEntries(
      harness.labelEls.map((el) => [el.dataset.label, el.getAttribute("aria-label")]),
    );
    for (const key of harness.dataLabelKeys) {
      assert.equal(typeof labelMap[key], "string", `missing ${lang} label for data-label="${key}"`);
      assert.ok(labelMap[key].trim().length > 0, `empty ${lang} label for data-label="${key}"`);
    }

    if (lang === "zh-Hans") {
      assert.equal(textMap.stepsTitle, "三步上手");
      assert.equal(textMap.connectTitle, "支持接入");
      assert.equal(textMap.privacyTitle, "隐私与边界");
      assert.equal(textMap.priv1Title, "本地加密");
      assert.equal(textMap.priv2Title, "限制权限");
      assert.equal(textMap.priv3Title, "密钥封存");
      assert.equal(textMap.priv4Title, "外部边界");
    }
  }
});

test("interactive showcase defaults to non-investing scenario, syncs FolioStage, mirrors links, and enforces scope toggles", () => {
  const harness = createLandingHarness({ href: "https://foliocrew.app/?lang=en" });

  // Mirror links synchronize from the single primary CTA
  for (const link of harness.mirrorLinks) {
    assert.equal(link.getAttribute("href"), "https://hub.foliocrew.app/");
  }

  // Default scenario is ai-brief (general purpose)
  assert.equal(harness.win.FolioLanding.getState().scenario, "ai-brief");
  assert.equal(harness.win.FolioStage.getState().scenario, "ai-brief");
  assert.equal(harness.wbBuiltinNote.hidden, true);
  assert.equal(harness.wbCount.textContent, "4/4");

  // Unchecking creators keeps prompt-only execution alive and updates stage context
  harness.contextRows.creators.input.checked = false;
  harness.contextRows.creators.input.dispatch("change");
  assert.equal(harness.wbEmpty.hidden, true);
  assert.equal(harness.wbReports.hidden, false);
  assert.equal(harness.win.FolioStage.getState().context.creators, false);
  assert.ok(harness.wbScopeNote.textContent.includes("creators list unchecked"));

  // Switching to decision hides context controls (prompt-only) and shows Muse BYOK support
  harness.win.FolioLanding.selectScenario("decision");
  assert.equal(harness.wbContextNone.hidden, false);
  assert.equal(harness.wbBuiltinNote.hidden, true);
  assert.equal(harness.win.FolioStage.getState().scenario, "decision");
  assert.equal(harness.reportCards.muse.route.textContent, "BYOK");
  harness.win.FolioLanding.setLanguage("zh-Hans");
  assert.equal(harness.reportCards.muse.route.textContent, "自带 Key");
  harness.win.FolioLanding.setLanguage("en");

  // Pause & Replay toggle stage animation state cleanly
  harness.wbPause.dispatch("click");
  assert.equal(harness.win.FolioLanding.getState().paused, true);
  assert.equal(harness.win.FolioStage.getState().paused, true);
  harness.wbRun.dispatch("click");
  assert.equal(harness.win.FolioLanding.getState().paused, false);
  assert.equal(harness.win.FolioStage.getState().paused, false);

  // Switching through all scenarios across languages yields concise non-empty copy
  for (const lang of ["en", "zh-Hans", "zh-Hant"]) {
    harness.win.FolioLanding.setLanguage(lang);
    for (const scenario of ["ai-brief", "decision", "creators", "portfolio"]) {
      harness.win.FolioLanding.selectScenario(scenario);
      assert.ok(harness.wbPrompt.textContent.trim().length > 15);
      assert.ok(harness.reportCards.chatgpt.summary.textContent.trim().length > 10);
    }
  }

  // Portfolio scenario enforces encrypted holdings scope boundary
  harness.win.FolioLanding.setLanguage("en");
  harness.win.FolioLanding.selectScenario("portfolio");
  assert.equal(harness.wbBuiltinNote.hidden, false);
  harness.contextRows.holdings.input.checked = false;
  harness.contextRows.holdings.input.dispatch("change");
  assert.equal(harness.wbEmpty.hidden, false);
  assert.equal(harness.wbReports.hidden, true);
  assert.equal(harness.wbRun.disabled, true);
  assert.ok(harness.wbEmpty.textContent.includes("Encrypted holdings unchecked"));

  // Re-enabling holdings restores runnable state; unchecking all agents disables Replay cleanly
  harness.contextRows.holdings.input.checked = true;
  harness.contextRows.holdings.input.dispatch("change");
  assert.equal(harness.wbReports.hidden, false);
  assert.equal(harness.wbRun.disabled, false);

  for (const id of ["chatgpt", "claude", "gemini", "muse"]) {
    harness.agentInputs[id].checked = false;
    harness.agentInputs[id].dispatch("change");
  }
  assert.equal(harness.wbEmpty.hidden, false);
  assert.equal(harness.wbReports.hidden, true);
  assert.equal(harness.wbCount.textContent, "0/4");
  assert.equal(harness.win.FolioStage.getState().agents.chatgpt, false);
});

test("build-landing.mjs outputs complete static bundle with injected workspace URL", () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "foliocrew-landing-test-"));
  const outDir = path.join(tempRoot, "dist");
  try {
    execFileSync(process.execPath, [buildScript, outDir], {
      env: { ...process.env, FOLIOCREW_WORKSPACE_URL: "https://workspace.foliocrew.app/market" },
      stdio: "pipe",
    });
    const builtHtml = fs.readFileSync(path.join(outDir, "index.html"), "utf8");
    assert.ok(builtHtml.includes('href="https://workspace.foliocrew.app/market"'));
    assert.equal(builtHtml.includes("__FOLIOCREW_WORKSPACE_URL__"), false);
    for (const file of [
      "landing.css",
      "flow-stage.js",
      "landing.js",
      "brand-mark.svg",
      "instrument-sans.woff",
      "privacy/index.html",
      "terms/index.html",
    ]) {
      assert.ok(fs.existsSync(path.join(outDir, file)), `expected built artifact ${file}`);
    }
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});
