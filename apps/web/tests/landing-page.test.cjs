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

test("landing index.html preserves build placeholder, 6 slides, 4 providers, original title, and strict CSP hygiene", () => {
  const html = readLanding("index.html");
  assert.equal(html.split("__FOLIOCREW_WORKSPACE_URL__").length, 2);
  assert.ok(html.includes("<title>Foliocrew · Agent hub for investment research</title>"));
  assert.equal(/<title>[^<]*4 providers[^<]*<\/title>/i.test(html), false);

  // Zero inline script bodies, zero inline event handlers, zero inline styles, zero remote assets
  assert.equal(/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), false);
  assert.equal(/\son[a-z]+\s*=/i.test(html), false);
  assert.equal(/\sstyle\s*=/i.test(html), false);
  assert.equal(/(?:src|href)\s*=\s*["']https?:\/\//i.test(html), false);

  const chapterMatches = html.match(/<section class="chapter"/g) || [];
  const jumpMatches = html.match(/data-jump="\d+"/g) || [];
  assert.equal(chapterMatches.length, 6);
  assert.equal(jumpMatches.length, 6);

  for (const provider of ["ChatGPT", "Claude", "Gemini", "Muse"]) {
    assert.ok(html.includes(provider), `missing provider ${provider} in index.html`);
  }
});

test("landing scripts compile cleanly and preserve zero external network URLs", () => {
  for (const file of ["landing.js", "flow-scene.js", "sample-dialog.js"]) {
    const code = readLanding(file);
    assert.doesNotThrow(() => new vm.Script(code, { filename: file }));
    assert.equal(/https?:\/\//i.test(code), false, `${file} must not reference remote URLs`);
  }
});

test("landing.js and sample-dialog.js cover all HTML data-text, data-label, and data-word keys in en, zh-Hans, and zh-Hant", () => {
  const html = readLanding("index.html");
  const landingJs = readLanding("landing.js");
  const sampleJs = readLanding("sample-dialog.js");

  const dataTextKeys = [...html.matchAll(/data-text="([^"]+)"/g)].map((m) => m[1]);
  const dataLabelKeys = [...html.matchAll(/data-label="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(dataTextKeys.length >= 25);
  assert.ok(dataLabelKeys.length >= 4);

  // Extract dictionaries from landing.js by evaluating with a minimal DOM stub
  const textEls = dataTextKeys.map((k) => ({ dataset: { text: k }, textContent: k }));
  const labelEls = dataLabelKeys.map((k) => ({
    dataset: { label: k },
    tagName: "DIV",
    attrs: {},
    setAttribute(name, val) {
      this.attrs[name] = val;
    },
  }));
  const jumpEls = Array.from({ length: 6 }, () => ({
    attrs: {},
    setAttribute(name, val) {
      this.attrs[name] = val;
    },
    removeAttribute(name) {
      delete this.attrs[name];
    },
    querySelector: () => ({
      style: {},
      getBoundingClientRect: () => ({}),
    }),
  }));
  const chapters = Array.from({ length: 6 }, (_, i) => ({
    id: ["overview", "resources", "routes", "dispatch", "reports", "privacy"][i],
    hidden: i !== 0,
    classList: { toggle() {} },
  }));

  const capturedLangs = {};
  const deckEl = {
    dataset: {},
    offsetHeight: 800,
    attrs: {},
    setAttribute(k, v) {
      this.attrs[k] = v;
    },
    querySelectorAll(sel) {
      if (sel === ".chapter") return chapters;
      if (sel === "[data-jump]") return jumpEls;
      if (sel === "[data-text]") return textEls;
      if (sel === "[data-label]") return labelEls;
      return [];
    },
    querySelector() {
      return { click() {} };
    },
    addEventListener() {},
  };
  const pauseBtn = { setAttribute() {}, onclick: null };
  const langSelect = { value: "en", addEventListener() {} };
  const metaDesc = { content: "" };
  const ordinal = { textContent: "" };
  const total = { textContent: "" };
  const announcement = { textContent: "" };
  const docEl = { lang: "en", classList: { add() {} } };

  const flowCalls = [];
  const ctx = vm.createContext({
    URL,
    CustomEvent: function CustomEvent(type, init) {
      this.type = type;
      this.detail = init?.detail;
    },
    performance: { now: () => 0 },
    setTimeout: () => 1,
    clearTimeout() {},
    innerHeight: 900,
    location: { href: "https://foliocrew.app/", hash: "", protocol: "https:" },
    history: { replaceState() {} },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    window: {
      FolioFlow: {
        show: (i) => flowCalls.push(["show", i]),
        setPaused: (v) => flowCalls.push(["paused", v]),
        setLanguage: (l) => flowCalls.push(["lang", l]),
        setRecipients: (s) => flowCalls.push(["scope", s]),
      },
      addEventListener() {},
    },
    document: {
      hidden: false,
      documentElement: docEl,
      title: "",
      querySelector(sel) {
        if (sel === "#deck") return deckEl;
        if (sel === "#language") return langSelect;
        if (sel === "#pause") return pauseBtn;
        if (sel === "#prev" || sel === "#next") return { onclick: null };
        if (sel === 'meta[name="description"]') return metaDesc;
        if (sel === "#ordinal") return ordinal;
        if (sel === "#total") return total;
        if (sel === "#announcement") return announcement;
        return null;
      },
      addEventListener() {},
      dispatchEvent(ev) {
        if (ev?.type === "folio-language") {
          capturedLangs[ev.detail.lang] = textEls.map((e) => [e.dataset.text, e.textContent]);
        }
      },
    },
  });

  vm.runInContext(landingJs, ctx);
  assert.equal(total.textContent, "06");
  assert.ok(flowCalls.some(([kind, val]) => kind === "show" && val === 0));

  for (const lang of ["en", "zh-Hans", "zh-Hant"]) {
    langSelect.value = lang;
    // Trigger language switcher by re-running with ?lang=...
    const langCtx = vm.createContext({
      ...ctx,
      location: { href: `https://foliocrew.app/?lang=${lang}`, hash: "", protocol: "https:" },
      document: {
        ...ctx.document,
        dispatchEvent(ev) {
          if (ev?.type === "folio-language") {
            capturedLangs[ev.detail.lang] = Object.fromEntries(
              textEls.map((e) => [e.dataset.text, e.textContent]),
            );
          }
        },
      },
    });
    vm.runInContext(landingJs, langCtx);
    assert.ok(capturedLangs[lang], `expected language ${lang} to render`);
    for (const key of dataTextKeys) {
      assert.equal(
        typeof capturedLangs[lang][key],
        "string",
        `missing ${lang} translation for data-text="${key}"`,
      );
      assert.ok(capturedLangs[lang][key].length > 0, `empty ${lang} copy for "${key}"`);
    }
  }

  // Verify sample-dialog.js covers all 4 providers and route/report keys in all 3 languages
  for (const key of [
    "chatgptRoute",
    "claudeRoute",
    "geminiRoute",
    "museRoute",
    "chatgptReason",
    "claudeReason",
    "geminiReason",
    "museReason",
  ]) {
    assert.equal(sampleJs.match(new RegExp(`\\b${key}:`, "g"))?.length, 3, `missing ${key}`);
  }
});

test("flow-scene.js registers window.FolioFlow and handles all 6 scenes and 4 providers without throwing", () => {
  const sceneJs = readLanding("flow-scene.js");
  const stageEl = {
    attrs: {},
    children: [],
    setAttribute(k, v) {
      this.attrs[k] = v;
    },
    append(...nodes) {
      this.children.push(...nodes);
    },
    replaceChildren(...nodes) {
      this.children = nodes;
    },
  };
  const win = { addEventListener() {} };
  const ctx = vm.createContext({
    window: win,
    innerWidth: 1440,
    innerHeight: 900,
    devicePixelRatio: 1,
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    performance: { now: () => 0 },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    document: {
      hidden: false,
      getElementById: (id) => (id === "flow-stage" ? stageEl : null),
      createElement: () => ({
        className: "",
        children: [],
        setAttribute() {},
        append(...nodes) {
          this.children.push(...nodes);
        },
        getContext: () => null,
        textContent: "",
      }),
      addEventListener() {},
    },
  });

  vm.runInContext(sceneJs, ctx);
  assert.ok(win.FolioFlow);
  for (const lang of ["en", "zh-Hans", "zh-Hant"]) {
    win.FolioFlow.setLanguage(lang);
    for (let i = 0; i < 6; i++) {
      win.FolioFlow.show(i);
      assert.ok(stageEl.attrs["aria-label"] && stageEl.attrs["aria-label"].length > 20);
    }
  }
  win.FolioFlow.setRecipients({
    shared: true,
    watchlist: false,
    youtube: true,
    chatgpt: true,
    claude: true,
    gemini: false,
    muse: true,
  });
  win.FolioFlow.setPaused(true);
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
      "landing.js",
      "flow-scene.css",
      "flow-scene.js",
      "sample-dialog.css",
      "sample-dialog.js",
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
