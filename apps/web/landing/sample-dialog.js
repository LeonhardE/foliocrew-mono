(() => {
  "use strict";

  const messages = {
    en: {
      workspace: "Task center",
      close: "Close task demo",
      title: "Cedar holding review",
      flat: "Other holdings unchanged",
      progress: "Pipeline progress",
      movement: "Holding move",
      questions: "Questions",
      working: "4-agent run",
      complete: "Signed reports",
      value: "Cedar holding value",
      direction: "Down",
      position: "Same share count, lower quote",
      context: "Holding value fell",
      previous: "Earlier snapshot",
      latest: "Latest snapshot",
      why: "Why?",
      next: "Now What?",
      dispatch: "Assigned agents receive the same encrypted brief and authorized resources.",
      single: "Both questions go to {name}.",
      research: "Running in parallel",
      returned: "Signed reports for this task",
      counts: ["0 / 4 reports", "1 / 4 reports", "2 / 4 reports", "3 / 4 reports", "4 / 4 reports"],
      waiting: "Reading encrypted snapshot",
      filed: "Signed report filed",
      reason: "Why",
      check: "Next check",
      chatgptRoute: "MCP v4 · ChatGPT Work",
      claudeRoute: "MCP v4 · Routine",
      geminiRoute: "Vertex Trial · Free",
      museRoute: "MCP v4 · BYOK",
      chatgptReason:
        "Share count stayed flat. A lower market quote explains the drop in holding value.",
      chatgptCheck: "Verify quote timestamps against the exchange close before acting.",
      claudeReason: "No corporate action or dilution appears in issuer filings during this window.",
      claudeCheck: "Review the latest quarterly release for guidance or margin updates.",
      geminiReason:
        "Cedar trailed peer sector benchmarks over the same interval, showing relative dispersion.",
      geminiCheck: "Compare Cedar against sector ETFs to isolate idiosyncratic risk.",
      museReason: "No dated event in the shared watchlist or YouTube notes explains the move.",
      museCheck: "Cross-check company announcements and saved creator channels.",
      settings: "Resources, routes & access scope",
      sources: "From Resource vault",
      draft: "Cedar holding snapshot (E2EE CSV + FX)",
      watchlist: "Market watchlist",
      watchlistNote: "CEDAR · Sector peers · Delayed quotes",
      youtube: "YouTube follows",
      channel: "Cedar Research Notes · channel name only",
      noSources: "No resources shared",
      recipients: "Assigned agents",
      share: "Share encrypted holding snapshot",
      shareWatchlist: "Share market watchlist",
      optional: "Share YouTube follows",
      denied: "Share the encrypted holding snapshot to run this task.",
      unassigned: "Assign at least one agent to run this task.",
      pause: "Pause",
      resume: "Resume",
      simulation: "Local simulation · fictional data",
    },
    "zh-Hans": {
      workspace: "任务中心",
      close: "关闭任务演示",
      title: "Cedar 持仓复盘",
      flat: "其他持仓持平",
      progress: "流水线进度",
      movement: "持仓变动",
      questions: "提问",
      working: "并行研究",
      complete: "署名报告",
      value: "Cedar 持仓市值",
      direction: "回落",
      position: "股数未变，报价走低",
      context: "持仓市值回落",
      previous: "前次快照",
      latest: "本次快照",
      why: "为什么会跌？",
      next: "接下来怎么办？",
      dispatch: "将同一份加密简报与已授权资料并行派发给所选 Agent。",
      single: "这两个问题仅交付给 {name}。",
      research: "Agent 正在并行分析",
      returned: "本次任务的署名报告",
      counts: ["0 / 4 份报告", "1 / 4 份报告", "2 / 4 份报告", "3 / 4 份报告", "4 / 4 份报告"],
      waiting: "正在读取加密快照",
      filed: "署名报告已归档",
      reason: "归因",
      check: "下一步",
      chatgptRoute: "MCP v4 · ChatGPT Work",
      claudeRoute: "MCP v4 · Routine",
      geminiRoute: "平台试用 · Vertex",
      museRoute: "MCP v4 · 自带密钥",
      chatgptReason: "持股数量未变，股价报价走低导致持仓市值同步回落。",
      chatgptCheck: "核对收盘报价时间戳，确认是否包含盘后波动。",
      claudeReason: "快照窗口内未见拆股或股本稀释公告，变动纯属价格因素。",
      claudeCheck: "查阅最新季度财报指引与毛利率更新。",
      geminiReason: "Cedar 同期表现弱于同业板块基准，呈显著个股离散。",
      geminiCheck: "对照行业 ETF 走势，区分系统性回撤与个股风险。",
      museReason: "当前共享的自选股与 YouTube 列表里暂无解释下跌的同期事件。",
      museCheck: "核查公司正式公告并对照所关注频道的最新研判。",
      settings: "资源授权与执行 Agent 范围",
      sources: "来自加密资源库",
      draft: "Cedar 持仓快照（本地加密 CSV + 汇率）",
      watchlist: "行情自选股",
      watchlistNote: "CEDAR · 同业对照 · 延迟快照",
      youtube: "YouTube 关注",
      channel: "Cedar Research Notes · 仅频道名称",
      noSources: "尚未共享任何资源",
      recipients: "执行任务的 Agent",
      share: "共享加密持仓快照",
      shareWatchlist: "共享自选股列表",
      optional: "共享关注的 YouTube 频道",
      denied: "请先共享加密持仓快照以启动任务。",
      unassigned: "请至少指派一位 Agent 执行任务。",
      pause: "暂停",
      resume: "继续",
      simulation: "本地模拟 · 虚构数据",
    },
    "zh-Hant": {
      workspace: "任務中心",
      close: "關閉任務示範",
      title: "Cedar 持倉回顧",
      flat: "其他持倉持平",
      progress: "流水線進度",
      movement: "持倉變動",
      questions: "提問",
      working: "平行研究",
      complete: "署名報告",
      value: "Cedar 持倉市值",
      direction: "回落",
      position: "股數未變，報價走低",
      context: "持倉市值回落",
      previous: "前次快照",
      latest: "本次快照",
      why: "為什麼會跌？",
      next: "接下來怎麼辦？",
      dispatch: "將同一份加密簡報與已授權資料平行派發給所選 Agent。",
      single: "這兩個問題僅交付給 {name}。",
      research: "Agent 正在平行分析",
      returned: "本項任務的署名報告",
      counts: ["0 / 4 份報告", "1 / 4 份報告", "2 / 4 份報告", "3 / 4 份報告", "4 / 4 份報告"],
      waiting: "正在讀取加密快照",
      filed: "署名報告已歸檔",
      reason: "歸因",
      check: "下一步",
      chatgptRoute: "MCP v4 · ChatGPT Work",
      claudeRoute: "MCP v4 · Routine",
      geminiRoute: "平台試用 · Vertex",
      museRoute: "MCP v4 · 自帶金鑰",
      chatgptReason: "持股數量未變，股價報價下滑使持倉市值同步回落。",
      chatgptCheck: "核對收盤報價時間戳記，確認是否涵蓋盤後波動。",
      claudeReason: "快照期間內未發現拆股或股本稀釋紀錄，變動純屬價格因子。",
      claudeCheck: "查閱最新季度財報指引與毛利率更新。",
      geminiReason: "Cedar 同期表現落後同業板塊基準，呈現明顯個股偏離。",
      geminiCheck: "對照產業 ETF 走勢，區分系統性回檔與個股風險。",
      museReason: "目前共享的自選股與 YouTube 列表裡尚無能解釋跌勢的事件。",
      museCheck: "查核公司正式公告並對照追蹤頻道的最新線索。",
      settings: "資源授權與執行 Agent 範圍",
      sources: "來自加密資源庫",
      draft: "Cedar 持倉快照（本機加密 CSV + 匯率）",
      watchlist: "行情自選股",
      watchlistNote: "CEDAR · 同業對照 · 延遲快照",
      youtube: "YouTube 關注",
      channel: "Cedar Research Notes · 僅頻道名稱",
      noSources: "尚未共享任何資源",
      recipients: "執行任務的 Agent",
      share: "共享加密持倉快照",
      shareWatchlist: "共享自選股列表",
      optional: "共享關注的 YouTube 頻道",
      denied: "請先共享加密持倉快照以啟動任務。",
      unassigned: "請至少指派一位 Agent 執行任務。",
      pause: "暫停",
      resume: "繼續",
      simulation: "本機模擬 · 虛構資料",
    },
  };

  const authors = {
    chatgpt: "ChatGPT",
    claude: "Claude",
    gemini: "Gemini",
    muse: "Muse",
  };
  const authorKeys = Object.keys(authors);
  const phases = ["movement", "questions", "working", "partial1", "partial2", "complete"];
  const durations = [2800, 3100, 2200, 1700, 1700, 8000];
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const dialog = document.createElement("dialog");
  dialog.id = "fc-sample";
  dialog.setAttribute("aria-labelledby", "fc-sample-title");
  dialog.setAttribute("aria-describedby", "fc-sample-hint");

  function authorLane(key, name) {
    return `<section class="sample-lane" data-agent="${key}" aria-labelledby="fc-author-${key}">
      <header>
        <span class="sample-author-dot" aria-hidden="true"></span>
        <h4 id="fc-author-${key}">${name}</h4>
        <span class="sample-route-tag" data-word="${key}Route"></span>
        <span class="sample-sr" data-agent-state></span>
      </header>
      <div class="sample-reading" data-agent-pending><i aria-hidden="true"></i><span data-word="waiting"></span></div>
      <article data-sample-report="${key}" aria-labelledby="fc-author-${key}" hidden>
        <p><b data-word="reason"></b> <span data-word="${key}Reason"></span></p>
        <p><b data-word="check"></b> <span data-word="${key}Check"></span></p>
      </article>
    </section>`;
  }

  dialog.innerHTML = `<div class="sample-frame">
    <header class="sample-appbar">
      <div class="sample-crumb"><b>Foliocrew</b><span aria-hidden="true">/</span><span data-word="workspace"></span></div>
      <button type="button" data-sample-close data-label="close"><span aria-hidden="true"></span></button>
    </header>
    <div class="sample-scroll">
      <div class="sample-task-head"><h2 id="fc-sample-title" tabindex="-1" data-word="title"></h2>
        <span data-sample-context hidden><b aria-hidden="true">↘</b> <span data-word="context"></span></span></div>
      <ol class="sample-track" data-label="progress">
        ${["movement", "questions", "working", "complete"].map((name) => `<li data-track="${name}"><i></i><span data-word="${name}"></span></li>`).join("")}
      </ol>
      <div class="sample-stage">
        <section class="sample-movement" data-sample-movement aria-labelledby="fc-move">
          <div class="sample-reading-move"><h3 id="fc-move" data-word="value"></h3><strong data-word="direction"></strong>
            <div class="sample-observations"><p data-word="position"></p><p data-word="flat"></p></div>
          </div>
          <div class="sample-plot">
            <div class="sample-chart" aria-hidden="true">
              <svg viewBox="0 0 400 120" preserveAspectRatio="none"><defs><linearGradient id="fc-chart-fill" x1="0" x2="0" y1="0" y2="1"><stop stop-color="currentColor" stop-opacity=".25"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs>
                <path class="sample-guide" d="M0 14H400 M0 100H400"/><path class="sample-area" d="M16 14L383 100V120H16Z"/>
                <path class="sample-slope" pathLength="1" d="M16 14L383 100"/><ellipse class="sample-dot start" cx="16" cy="14" rx="4.8" ry="4.8"/><ellipse class="sample-dot end" cx="383" cy="100" rx="4.8" ry="4.8"/></svg>
            </div>
            <div class="sample-snapshots"><span data-word="previous"></span><span data-word="latest"></span></div>
          </div>
        </section>
        <section class="sample-questions" data-sample-questions data-label="questions" hidden>
          <p class="sample-prompt"><span aria-hidden="true">↳</span><b data-word="why"></b></p>
          <p class="sample-prompt"><span aria-hidden="true">↳</span><b data-word="next"></b></p>
          <p class="sample-assignment" data-assignment></p>
        </section>
        <section class="sample-results" data-sample-results aria-labelledby="fc-results-title" hidden>
          <div class="sample-results-title"><h3 id="fc-results-title"></h3><span data-sample-count></span></div>
          <div class="sample-lanes">${Object.entries(authors)
            .map(([key, name]) => authorLane(key, name))
            .join("")}</div>
        </section>
        <p class="sample-fallback" data-sample-empty hidden></p>
      </div>
      <details data-sample-access><summary data-word="settings"></summary>
        <div class="sample-access-panel"><section data-sample-bundle><h3 data-word="sources"></h3>
          <p data-source-item="shared"><b data-word="draft"></b><span data-sample-brief><span data-word="context"></span> · <span data-word="position"></span> · <span data-word="flat"></span></span></p>
          <p data-source-item="watchlist"><b data-word="watchlist"></b><span data-word="watchlistNote"></span></p>
          <p data-source-item="youtube"><b data-word="youtube"></b><span data-word="channel"></span></p>
          <p data-no-sources data-word="noSources" hidden></p>
        </section>
        <div class="sample-options">
          <label><input type="checkbox" name="shared" checked><span data-word="share"></span></label>
          <label><input type="checkbox" name="watchlist" checked><span data-word="shareWatchlist"></span></label>
          <label><input type="checkbox" name="youtube" checked><span data-word="optional"></span></label>
          <fieldset><legend data-word="recipients"></legend>
            <label><input type="checkbox" name="chatgpt" checked>ChatGPT</label>
            <label><input type="checkbox" name="claude" checked>Claude</label>
            <label><input type="checkbox" name="gemini" checked>Gemini</label>
            <label><input type="checkbox" name="muse" checked>Muse</label>
          </fieldset></div></div>
      </details>
    </div>
    <footer class="sample-footer"><p id="fc-sample-hint" data-word="simulation"></p>
      <button type="button" data-sample-pause></button>
    </footer>
    <p class="sample-sr" aria-live="polite" aria-atomic="true" data-run-status></p>
  </div>`;
  document.body.append(dialog);

  const get = (selector) => dialog.querySelector(selector);
  const scope = () =>
    Object.fromEntries(
      ["shared", "watchlist", "youtube", ...authorKeys].map((key) => [
        key,
        get(`input[name="${key}"]`).checked,
      ]),
    );
  let language = "en";
  let opener = null;
  let stage = 0;
  let timer = null;
  let started = 0;
  let remaining = durations[0];
  let paused = false;

  function filedCountForStage(assignedCount) {
    if (stage < 3) return 0;
    if (stage === 3) return Math.min(1, assignedCount);
    if (stage === 4) return Math.min(2, assignedCount);
    return assignedCount;
  }

  function render() {
    const words = messages[language];
    const allowed = scope();
    const assigned = authorKeys.filter((key) => allowed.shared && allowed[key]);
    const phase = assigned.length ? phases[stage] : "blocked";
    dialog.dataset.phase = phase;
    dialog.dataset.paused = String(paused || document.hidden);
    for (const el of dialog.querySelectorAll("[data-source-item]"))
      el.hidden = !allowed[el.dataset.sourceItem];
    get("[data-no-sources]").hidden = allowed.shared || allowed.watchlist || allowed.youtube;
    get("[data-sample-context]").hidden = stage === 0 || !assigned.length;
    get("[data-sample-movement]").hidden = phase !== "movement";
    get("[data-sample-questions]").hidden = phase !== "questions";
    get("[data-sample-results]").hidden = stage < 2 || !assigned.length;
    get("[data-assignment]").textContent =
      assigned.length === 1 ? words.single.replace("{name}", authors[assigned[0]]) : words.dispatch;

    const progress = stage === 5 ? 3 : Math.min(stage, 2);
    [...dialog.querySelectorAll("[data-track]")].forEach((el, index) => {
      el.dataset.progress =
        !assigned.length || index > progress ? "upcoming" : index === progress ? "current" : "done";
      if (assigned.length && index === progress) el.setAttribute("aria-current", "step");
      else el.removeAttribute("aria-current");
    });

    const targetFiled = filedCountForStage(assigned.length);
    let count = 0;
    for (const key of authorKeys) {
      const lane = get(`[data-agent="${key}"]`);
      const pos = assigned.indexOf(key);
      const selected = pos !== -1;
      const filed = selected && pos < targetFiled;
      lane.dataset.state = !selected ? "off" : filed ? "filed" : stage >= 2 ? "working" : "queued";
      lane.hidden = !selected;
      lane.querySelector("[data-agent-state]").textContent = filed ? words.filed : words.research;
      lane.querySelector("[data-agent-pending]").hidden = filed;
      lane.querySelector("article").hidden = !filed;
      if (filed) count++;
    }
    get("#fc-results-title").textContent = count ? words.returned : words.research;
    get("[data-sample-count]").dataset.count = String(count);
    get("[data-sample-count]").textContent = words.counts[count] || count + " / 4";
    const empty = get("[data-sample-empty]");
    empty.hidden = !!assigned.length;
    empty.textContent = allowed.shared ? words.unassigned : words.denied;
    const play = get("[data-sample-pause]");
    play.disabled = !assigned.length;
    play.textContent = paused || !assigned.length ? words.resume : words.pause;
    const notice = [
      words.movement,
      words.why + " " + words.next,
      words.research,
      words.counts[count],
      words.counts[count],
      words.returned + " · " + words.counts[count],
    ];
    get("[data-run-status]").textContent = !assigned.length ? empty.textContent : notice[stage];
  }

  function cancelTimer() {
    if (timer === null) return;
    clearTimeout(timer);
    timer = null;
    remaining = Math.max(0, remaining - (performance.now() - started));
  }

  function schedule() {
    if (
      !dialog.open ||
      document.hidden ||
      paused ||
      timer !== null ||
      dialog.dataset.phase === "blocked"
    )
      return;
    started = performance.now();
    timer = setTimeout(advance, remaining);
  }

  function advance() {
    cancelTimer();
    if (dialog.dataset.phase === "blocked") return;
    const allowed = scope();
    const assignedCount = authorKeys.filter((key) => allowed[key]).length;
    if (stage === 2 && assignedCount <= 1) {
      stage = 5;
    } else if (stage === 3 && assignedCount <= 2) {
      stage = 5;
    } else {
      stage = (stage + 1) % phases.length;
    }
    remaining = durations[stage];
    render();
    schedule();
  }

  function startRun({ resetPlayback = false } = {}) {
    cancelTimer();
    stage = 0;
    if (resetPlayback) paused = motion.matches;
    remaining = durations[stage];
    const graphic = get("[data-sample-movement]");
    graphic.hidden = true;
    graphic.getBoundingClientRect();
    render();
    schedule();
  }

  function setLanguage(value) {
    language = /^zh/i.test(value) ? (/hant|tw|hk|mo/i.test(value) ? "zh-Hant" : "zh-Hans") : "en";
    dialog.lang = language;
    const words = messages[language];
    for (const el of dialog.querySelectorAll("[data-word]"))
      el.textContent = words[el.dataset.word];
    for (const el of dialog.querySelectorAll("[data-label]"))
      el.setAttribute("aria-label", words[el.dataset.label]);
    render();
  }
  document.addEventListener("folio-language", (event) =>
    setLanguage(event.detail?.lang || document.documentElement.lang),
  );
  document.addEventListener("click", (event) => {
    const trigger = event.target.closest?.("[data-open-demo]");
    if (!trigger || dialog.open) return;
    event.preventDefault();
    opener = trigger;
    setLanguage(document.documentElement.lang);
    get("[data-sample-access]").open = false;
    dialog.showModal();
    get(".sample-scroll").scrollTop = 0;
    get("#fc-sample-title").focus({ preventScroll: true });
    document.dispatchEvent(new CustomEvent("folio-demo", { detail: { open: true } }));
    startRun({ resetPlayback: true });
  });
  get("[data-sample-close]").addEventListener("click", () => dialog.close());
  get("[data-sample-pause]").addEventListener("click", () => {
    cancelTimer();
    paused = !paused;
    render();
    schedule();
  });
  document.addEventListener("visibilitychange", () => {
    if (!dialog.open) return;
    cancelTimer();
    render();
    schedule();
  });
  dialog.addEventListener("change", () => {
    startRun();
    document.dispatchEvent(new CustomEvent("folio-scope", { detail: scope() }));
  });
  motion.addEventListener("change", () => {
    if (!dialog.open || !motion.matches) return;
    cancelTimer();
    paused = true;
    render();
  });
  dialog.addEventListener("keydown", (event) => {
    if (event.key !== "Tab") return;
    const controls = [...dialog.querySelectorAll("button:enabled, summary, input:enabled")].filter(
      (el) =>
        el.getClientRects().length > 0 &&
        (!el.closest("details:not([open])") || el.tagName === "SUMMARY"),
    );
    const first = controls[0];
    const last = controls.at(-1);
    if (event.shiftKey && [first, get("#fc-sample-title")].includes(document.activeElement)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });
  dialog.addEventListener("close", () => {
    if (dialog.open) return;
    cancelTimer();
    if (opener?.isConnected) opener.focus({ preventScroll: true });
    opener = null;
    document.dispatchEvent(new CustomEvent("folio-demo", { detail: { open: false } }));
  });
  let backdropPress = false;
  dialog.addEventListener("pointerdown", (event) => {
    backdropPress = event.target === dialog;
  });
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog && backdropPress) dialog.close();
    backdropPress = false;
  });
  setLanguage(document.documentElement.lang);
})();
