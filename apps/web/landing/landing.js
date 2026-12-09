(() => {
  "use strict";
  const deck = document.querySelector("#deck");
  const chapters = [...deck.querySelectorAll(".chapter")];
  const jumps = [...deck.querySelectorAll("[data-jump]")];
  const languageSelect = document.querySelector("#language");
  const pauseButton = document.querySelector("#pause");
  const prefersReduced = matchMedia("(prefers-reduced-motion: reduce)");
  const duration = 9500;
  const texts = [...deck.querySelectorAll("[data-text]")];
  const english = Object.fromEntries(texts.map((el) => [el.dataset.text, el.textContent]));
  Object.assign(english, {
    deck: "Foliocrew product introduction",
    s0: "Overview",
    controls: "Presentation controls",
    choose: "Choose a scene",
    prev: "Previous scene",
    next: "Next scene",
    pause: "Pause presentation",
    play: "Play presentation",
    language: "Language",
    policies: "Policies",
  });
  const dictionaries = {
    en: english,
    "zh-Hans": {
      sysBadge: "4 AGENT · 端到端加密",
      category: "投资研究 Agent 平台",
      t0a: "一份简报，",
      t0b: "四位 Agent。",
      b0: "Cedar 股价回落，其余持仓保持平稳。将同一份加密简报分发给 ChatGPT、Claude、Gemini 与 Muse，平行对照四种独立研判。",
      c0a: "4 家模型平台",
      c0b: "PASSKEY 端到端加密",
      c0c: "MCP v4 + BYOK",
      s1: "加密资源库",
      t1a: "本地加密，",
      t1b: "按任务精确授权。",
      b1: "浏览器本地导入并加密持仓 CSV，接入实时行情、加拿大央行汇率、自选股与 YouTube 关注列表。精确控制每次任务可读范围。",
      c1a: "本地 CSV 加密",
      c1b: "行情 + 汇率估值",
      c1c: "单任务边界授权",
      s2: "多路径执行",
      t2a: "全路径执行，",
      t2b: "路由由你掌控。",
      b2: "通过 MCP v4 一跳 OAuth 直连、配置 Cloud KMS 加密的个人 API 密钥自选模型、零门槛体验免费 Gemini 试用，或使用 ChatGPT 免费本地闭环——并支持 Work 与 Routine 自动定时。",
      c2a: "MCP v4 一跳授权",
      c2b: "KMS 自带密钥 / 试用",
      c2c: "WORK & ROUTINE 定时",
      s3: "任务中心",
      t3a: "为什么跌？",
      t3b: "下一步呢？",
      b3: "将相同问题同时派发给 ChatGPT、Claude、Gemini 与 Muse 并行研究；也可由已连接的 Agent 主动草拟任务，经你确认授权与就绪检查后执行。",
      c3a: "0–4 节点并行",
      c3b: "单次运行选模型",
      c3c: "执行就绪检查",
      s4: "署名报告",
      t4a: "四份署名报告，",
      t4b: "归档同一任务。",
      b4: "每份报告均附带执行 Agent、模型版本与路由签名。在一处横向核对持股数变化、公告检索、行业对比与信号线索。",
      c4a: "加密署名报告",
      c4b: "模型与路由溯源",
      c4c: "加密历史归档",
      s5: "零信任隐私",
      t5a: "密钥归你，",
      t5b: "边界由你划定。",
      b5: "通过设备 Passkey 在浏览器内解锁私人持仓；可选 API 密钥由 Cloud KMS 信封隔离，后台定时运行绝不记录或持久化明文持仓，随时一键撤销访问。",
      c5a: "PASSKEY PRF 解锁",
      c5b: "CLOUD KMS 信封",
      c5c: "定时零明文落盘",
      enter: "进入工作台",
      accessNote: "邀请制工作台 · 公开行情免费浏览，进入工作台即可申请邀请",
      demo: "运行交互演示",
      deck: "Foliocrew 产品介绍",
      s0: "概览",
      controls: "播放控制",
      choose: "选择章节",
      prev: "上一幕",
      next: "下一幕",
      pause: "暂停播放",
      play: "继续播放",
      language: "语言",
      policies: "网站政策",
      privacyPolicy: "隐私政策",
      termsOfService: "服务条款",
    },
    "zh-Hant": {
      sysBadge: "4 AGENT · 端對端加密",
      category: "投資研究 Agent 平台",
      t0a: "一份簡報，",
      t0b: "四位 Agent。",
      b0: "Cedar 股價回落，其餘持倉表現平穩。將同一份加密簡報分派給 ChatGPT、Claude、Gemini 與 Muse，平行對照四種獨立研判。",
      c0a: "4 家模型平台",
      c0b: "PASSKEY 端對端加密",
      c0c: "MCP v4 + BYOK",
      s1: "加密資源庫",
      t1a: "本機加密，",
      t1b: "依任務精準授權。",
      b1: "瀏覽器本機匯入並加密持倉 CSV，結合即時報價、加拿大央行匯率、自選股清單與 YouTube 關注列表。精確決定每次任務可讀取的資料範圍。",
      c1a: "本機 CSV 加密",
      c1b: "報價 + 匯率估值",
      c1c: "單任務邊界授權",
      s2: "多路徑執行",
      t2a: "全路徑執行，",
      t2b: "路由由你掌控。",
      b2: "透過 MCP v4 一跳 OAuth 連結、加入 Cloud KMS 封裝的個人 API 金鑰自選模型、直接體驗內建免費 Gemini 試用，或使用 ChatGPT 免費本機閉環——並支援 Work 與 Routine 自動排程。",
      c2a: "MCP v4 一跳授權",
      c2b: "KMS 自帶金鑰 / 試用",
      c2c: "WORK & ROUTINE 排程",
      s3: "任務中心",
      t3a: "為什麼跌？",
      t3b: "下一步呢？",
      b3: "把相同問題同時派發給 ChatGPT、Claude、Gemini 與 Muse 平行研究；也可由已連結的 Agent 主動草擬任務，經你確認授權與就緒檢查後執行。",
      c3a: "0–4 節點平行",
      c3b: "單次執行選模型",
      c3c: "執行就緒檢查",
      s4: "署名報告",
      t4a: "四份署名報告，",
      t4b: "歸檔同一任務。",
      b4: "每份報告皆附帶執行 Agent、模型 ID 與執行路由簽章。於同一任務內橫向比對持股數量、公司公告、產業走勢與創作者線索。",
      c4a: "加密署名報告",
      c4b: "模型與路由溯源",
      c4c: "加密歷史歸檔",
      s5: "零信任隱私",
      t5a: "金鑰歸你，",
      t5b: "邊界由你劃定。",
      b5: "使用裝置 Passkey 於瀏覽器內解鎖私人持倉；選用 API 金鑰以 Cloud KMS 信封隔離，排程任務絕不記錄或持久化儲存明文持倉，隨時一鍵撤銷存取權。",
      c5a: "PASSKEY PRF 解鎖",
      c5b: "CLOUD KMS 信封",
      c5c: "排程零明文落盤",
      enter: "進入工作台",
      demo: "執行互動示範",
      deck: "Foliocrew 產品介紹",
      s0: "概覽",
      controls: "播放控制",
      choose: "選擇章節",
      prev: "上一幕",
      next: "下一幕",
      pause: "暫停播放",
      play: "繼續播放",
      language: "語言",
      policies: "網站政策",
      privacyPolicy: "隱私權政策",
      termsOfService: "服務條款",
      accessNote: "邀請制工作台 · 公開行情免費瀏覽，進入工作台即可申請邀請",
    },
  };
  const scopeCopy = {
    en: {
      holdingsOnly:
        "This task receives only the encrypted holdings snapshot. Watchlist and YouTube lists stay private in Resources.",
      noSource: "Share the encrypted holdings snapshot so the agents can investigate the move.",
      noAgent: "Assign at least one agent (ChatGPT, Claude, Gemini, or Muse) to investigate.",
      waitHead: "Awaiting authorization",
      waitTail: "before dispatch…",
      resultsHead: "Task pipeline",
      resultsWaiting: "is paused.",
      singleHead: "Open the task.",
      singleTail: "Inspect the report.",
      multiHead: "{count} reports.",
      multiTail: "One task.",
      oneBody:
        "Assigned exclusively to {name}. Its signed report returns directly to this task with model and route attribution.",
      multiBody:
        "{names} receive the same encrypted brief in parallel and file independent signed reports under one task.",
      singleReport: {
        chatgpt:
          "ChatGPT confirms the share count held steady while the quote declined; verifying quote timing.",
        claude:
          "Claude checks issuer filings against the snapshot window and flags the drop as price-driven.",
        gemini:
          "Gemini compares Cedar against sector peers and highlights relative beta dispersion.",
        muse: "Muse cross-references company announcements and creator channels before recommending any action.",
      },
    },
    "zh-Hans": {
      holdingsOnly: "本次任务仅授权加密持仓快照，自选股与 YouTube 列表继续隔离保存在资源库。",
      noSource: "请先授权共享加密持仓快照，Agent 才能调查此次波动。",
      noAgent: "请至少指定一位 Agent（ChatGPT、Claude、Gemini 或 Muse）参与研究。",
      waitHead: "等待就绪授权，",
      waitTail: "即可派发任务…",
      resultsHead: "任务流水线",
      resultsWaiting: "当前待命中。",
      singleHead: "打开任务，",
      singleTail: "查阅署名报告。",
      multiHead: "{count} 份报告，",
      multiTail: "归档同一任务。",
      oneBody: "本次仅指派 {name} 执行研究，完成后其署名报告连同模型与路由溯源将回到当前任务。",
      multiBody: "由 {names} 并行接收同一份加密简报，分别产出带模型签名的独立研究报告。",
      singleReport: {
        chatgpt: "ChatGPT 确认持股数量未变，市值下降完全来自报价走低，建议复核报价时间戳。",
        claude: "Claude 对照快照窗口内的公司公告与财务记录，排除拆股因素并定位价格波动。",
        gemini: "Gemini 将 Cedar 与同业板块收益横向对比，提示关注相对行业离散度。",
        muse: "Muse 建议核查公司新闻与关联频道动态后，再决定是否调整仓位。",
      },
    },
    "zh-Hant": {
      holdingsOnly: "本次任務僅授權加密持倉快照，自選股與 YouTube 列表繼續隔離保存於資源庫。",
      noSource: "請先授權共享加密持倉快照，Agent 才能調查此次波動。",
      noAgent: "請至少指派一位 Agent（ChatGPT、Claude、Gemini 或 Muse）參與研究。",
      waitHead: "等待就緒授權，",
      waitTail: "即可派發任務…",
      resultsHead: "任務流水線",
      resultsWaiting: "目前待命中。",
      singleHead: "打開任務，",
      singleTail: "查閱署名報告。",
      multiHead: "{count} 份報告，",
      multiTail: "歸檔同一任務。",
      oneBody: "本次僅指派 {name} 執行研究，完成後其署名報告連同模型與路由溯源將回到目前任務。",
      multiBody: "由 {names} 平行接收同一份加密簡報，分別產出附帶模型簽章的獨立研究報告。",
      singleReport: {
        chatgpt: "ChatGPT 確認持股數量未變，市值回落來自報價走低，建議核對報價時間戳記。",
        claude: "Claude 比對快照期間的公司公告與申報文件，排除股數異動並標記價格因子。",
        gemini: "Gemini 將 Cedar 與同業板塊表現橫向比較，提醒留意相對於產業的偏離度。",
        muse: "Muse 建議查核公司新聞與追蹤頻道線索後，再決定是否採取行動。",
      },
    },
  };
  const providerOrder = ["chatgpt", "claude", "gemini", "muse"];
  const providerNames = {
    chatgpt: "ChatGPT",
    claude: "Claude",
    gemini: "Gemini",
    muse: "Muse",
  };
  let scope = {
    shared: true,
    watchlist: true,
    youtube: true,
    chatgpt: true,
    claude: true,
    gemini: true,
    muse: true,
  };
  function formatList(items) {
    if (language === "en") {
      if (items.length <= 1) return items[0] || "";
      if (items.length === 2) return items[0] + " and " + items[1];
      return items.slice(0, -1).join(", ") + ", and " + items[items.length - 1];
    }
    return items.join("、");
  }
  function renderStory() {
    const copy = { ...dictionaries[language] };
    const variant = scopeCopy[language];
    const activeAgents = providerOrder.filter((id) => scope[id]);
    if (!scope.youtube && !scope.watchlist && scope.shared) {
      copy.b1 = variant.holdingsOnly;
    }
    if (!scope.shared || !activeAgents.length) {
      const message = scope.shared ? variant.noAgent : variant.noSource;
      Object.assign(copy, {
        t0a: variant.waitHead,
        t0b: variant.waitTail,
        b0: message,
        b3: message,
        t4a: variant.resultsHead,
        t4b: variant.resultsWaiting,
        b4: message,
      });
      if (!scope.shared) copy.b1 = message;
    } else if (activeAgents.length === 1) {
      const id = activeAgents[0];
      const brief = variant.oneBody.replace("{name}", providerNames[id]);
      Object.assign(copy, {
        b0: brief,
        b3: brief,
        t4a: variant.singleHead,
        t4b: variant.singleTail,
        b4: variant.singleReport[id],
      });
    } else if (activeAgents.length < providerOrder.length) {
      const names = formatList(activeAgents.map((id) => providerNames[id]));
      const brief = variant.multiBody.replace("{names}", names);
      Object.assign(copy, {
        b0: brief,
        b3: brief,
        t4a: variant.multiHead.replace("{count}", String(activeAgents.length)),
        t4b: variant.multiTail,
      });
    }
    for (const el of texts) {
      const key = el.dataset.text;
      if (Object.hasOwn(copy, key)) el.textContent = copy[key];
    }
  }
  function normalizeLang(raw) {
    if (!raw) return "en";
    if (Object.hasOwn(dictionaries, raw)) return raw;
    const lower = raw.trim().toLowerCase();
    if (lower === "zh-hant" || lower === "zh-tw" || lower === "zh-hk" || lower === "zh-mo") {
      return "zh-Hant";
    }
    if (lower === "zh" || lower === "zh-hans" || lower === "zh-cn" || lower === "zh-sg") {
      return "zh-Hans";
    }
    return "en";
  }
  const requestedLanguage = new URL(location.href).searchParams.get("lang");
  let language = normalizeLang(requestedLanguage);
  let index = Math.max(
    0,
    chapters.findIndex((el) => "#" + el.id === location.hash),
  );
  let userPaused = prefersReduced.matches;
  let modalOpen = false;
  let timeout = null;
  let started = 0;
  let elapsed = 0;
  const flow = () => window.FolioFlow;
  function syncClock() {
    if (timeout !== null) {
      elapsed = Math.min(duration, elapsed + performance.now() - started);
      clearTimeout(timeout);
      timeout = null;
    }
    const running = !userPaused && !document.hidden && !modalOpen;
    deck.dataset.playing = String(running);
    const state = dictionaries[language][userPaused ? "play" : "pause"];
    pauseButton.setAttribute("aria-label", state);
    pauseButton.title = state;
    flow()?.setPaused(!running);
    const fill = jumps[index].querySelector("i");
    fill.style.transition = "none";
    fill.style.transform = "scaleX(" + elapsed / duration + ")";
    if (!running) return;
    const remaining = Math.max(0, duration - elapsed);
    // Commit the elapsed position before starting the next linear segment.
    fill.getBoundingClientRect();
    fill.style.transition = "transform " + remaining + "ms linear";
    fill.style.transform = "scaleX(1)";
    started = performance.now();
    timeout = setTimeout(() => show(index + 1, false), remaining);
  }
  function show(value, manual) {
    clearTimeout(timeout);
    timeout = null;
    elapsed = 0;
    index = (value + chapters.length) % chapters.length;
    deck.dataset.index = String(index);
    chapters.forEach((section, i) => {
      section.hidden = index !== i;
      section.classList.toggle("arrive", index === i);
      const button = jumps[i];
      if (i === index) button.setAttribute("aria-current", "step");
      else button.removeAttribute("aria-current");
      const fill = button.querySelector("i");
      fill.style.transition = "none";
      fill.style.transform = i < index ? "scaleX(1)" : "scaleX(0)";
    });
    document.querySelector("#ordinal").textContent = String(index + 1).padStart(2, "0");
    document.querySelector("#total").textContent = String(chapters.length).padStart(2, "0");
    if (manual)
      document.querySelector("#announcement").textContent =
        index + 1 + " / " + chapters.length + " · " + dictionaries[language]["s" + index];
    flow()?.show(index);
    syncClock();
  }
  function setLanguage(value) {
    language = normalizeLang(value);
    document.documentElement.lang = language;
    languageSelect.value = language;
    const dict = dictionaries[language];
    document.title = "Foliocrew · " + dict.category;
    deck.setAttribute("aria-label", dict.deck);
    document.querySelector('meta[name="description"]').content = dict.b0;
    renderStory();
    for (const el of deck.querySelectorAll("[data-label]")) {
      const name = dict[el.dataset.label];
      el.setAttribute("aria-label", name);
      if (el.tagName === "BUTTON") el.title = name;
    }
    jumps.forEach((jump, i) => {
      const name = i + 1 + " / " + chapters.length + " · " + dict["s" + i];
      jump.setAttribute("aria-label", name);
      jump.title = name;
    });
    flow()?.setLanguage(language);
    document.dispatchEvent(new CustomEvent("folio-language", { detail: { lang: language } }));
    syncClock();
  }
  function togglePlay() {
    userPaused = !userPaused;
    syncClock();
  }
  languageSelect.addEventListener("change", () => {
    setLanguage(languageSelect.value);
    if (/^https?:$/.test(location.protocol)) {
      const url = new URL(location.href);
      url.searchParams.set("lang", language);
      history.replaceState(null, "", url);
    }
  });
  document.querySelector("#prev").onclick = () => show(index - 1, true);
  document.querySelector("#next").onclick = () => show(index + 1, true);
  pauseButton.onclick = togglePlay;
  jumps.forEach((jump, i) => (jump.onclick = () => show(i, true)));
  function openLinkedDemo() {
    if (location.hash === "#task-demo" && !modalOpen) {
      deck.querySelector("[data-open-demo]").click();
    }
  }
  document.addEventListener("folio-demo", (event) => {
    modalOpen = event.detail.open;
    if (!modalOpen && location.hash === "#task-demo" && /^https?:$/.test(location.protocol)) {
      const url = new URL(location.href);
      url.hash = "";
      history.replaceState(null, "", url);
    }
    syncClock();
  });
  window.addEventListener("hashchange", openLinkedDemo);
  document.addEventListener("folio-scope", (event) => {
    scope = { ...scope, ...event.detail };
    flow()?.setRecipients(scope);
    renderStory();
  });
  document.addEventListener("visibilitychange", syncClock);
  prefersReduced.addEventListener("change", () => {
    userPaused = prefersReduced.matches;
    syncClock();
  });
  document.addEventListener("keydown", (event) => {
    if (modalOpen || event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
    if (event.key === "Tab" && !userPaused) {
      userPaused = true;
      syncClock();
    }
    if (event.target.closest("select,input,textarea,dialog")) return;
    const relative = {
      ArrowRight: 1,
      ArrowDown: 1,
      PageDown: 1,
      ArrowLeft: -1,
      ArrowUp: -1,
      PageUp: -1,
    };
    if (Object.hasOwn(relative, event.key)) {
      event.preventDefault();
      show(index + relative[event.key], true);
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      show(event.key === "Home" ? 0 : chapters.length - 1, true);
    } else if (event.code === "Space" && !event.target.closest("button,a")) {
      event.preventDefault();
      togglePlay();
    }
  });
  // One gesture advances once, including precision trackpads with inertial tails.
  let wheelTotal = 0,
    lastWheel = 0,
    usedWheel = false;
  deck.addEventListener(
    "wheel",
    (event) => {
      if (
        modalOpen ||
        event.ctrlKey ||
        event.target.closest("select,dialog") ||
        deck.offsetHeight > innerHeight + 4
      )
        return;
      const d = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
      if (!d) return;
      event.preventDefault();
      const now = performance.now();
      if (now - lastWheel > 180) {
        wheelTotal = 0;
        usedWheel = false;
      }
      lastWheel = now;
      wheelTotal += d * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? innerHeight : 1);
      if (!usedWheel && Math.abs(wheelTotal) > 32) {
        usedWheel = true;
        show(index + Math.sign(wheelTotal), true);
      }
    },
    { passive: false },
  );
  let touch = null;
  deck.addEventListener(
    "touchstart",
    (event) => {
      touch = null;
      if (
        !modalOpen &&
        event.touches.length === 1 &&
        !event.target.closest("button,a,select,dialog")
      ) {
        touch = [event.touches[0].clientX, event.touches[0].clientY];
      }
    },
    { passive: true },
  );
  deck.addEventListener("touchcancel", () => {
    touch = null;
  });
  deck.addEventListener(
    "touchend",
    (event) => {
      if (!touch || modalOpen) return;
      const dx = touch[0] - event.changedTouches[0].clientX,
        dy = touch[1] - event.changedTouches[0].clientY;
      touch = null;
      if (deck.offsetHeight > innerHeight + 4 && Math.abs(dy) > Math.abs(dx)) return;
      const swipe = Math.abs(dx) > Math.abs(dy) ? dx : dy;
      if (Math.abs(swipe) > 45) show(index + Math.sign(swipe), true);
    },
    { passive: true },
  );
  window.addEventListener("pagehide", () => {
    clearTimeout(timeout);
    timeout = null;
    flow()?.setPaused(true);
  });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) syncClock();
  });
  document.documentElement.classList.add("js");
  setLanguage(language);
  show(index, false);
  openLinkedDemo();
})();
