(() => {
  "use strict";

  const PROVIDER_ORDER = ["chatgpt", "claude", "gemini", "muse"];
  const SCENARIO_ORDER = ["ai-brief", "decision", "creators", "portfolio"];
  const CONTEXT_KEYS = ["holdings", "watchlist", "creators"];

  const textEls = [...document.querySelectorAll("[data-text]")];
  const labelEls = [...document.querySelectorAll("[data-label]")];
  const languageSelect = document.querySelector("#language");
  const primaryWorkspaceLink = document.querySelector("[data-workspace-primary]");
  const mirrorWorkspaceLinks = [...document.querySelectorAll("[data-workspace-mirror]")];
  const metaDescription = document.querySelector('meta[name="description"]');

  const tabButtons = [...document.querySelectorAll(".wb-tab[data-scenario]")];
  const wbPanel = document.querySelector("#wb-panel");
  const wbTitle = document.querySelector("#wb-title");
  const wbSchedule = document.querySelector("#wb-schedule");
  const wbBuiltinNote = document.querySelector("#wb-builtin-note");
  const wbPrompt = document.querySelector("#wb-prompt");
  const wbContextNone = document.querySelector("#wb-context-none");
  const wbContextControls = document.querySelector("#wb-context-controls");
  const wbScopeNote = document.querySelector("#wb-scope-note");
  const wbRunBtn = document.querySelector("#wb-run");
  const wbCount = document.querySelector("#wb-count");
  const wbEmpty = document.querySelector("#wb-empty");
  const wbReports = document.querySelector("#wb-reports");
  const wbLiveNote = document.querySelector("#wb-live-note");

  const englishText = Object.fromEntries(
    textEls.map((el) => [el.dataset.text, el.textContent.replace(/\s+/g, " ").trim()]),
  );

  const dictionaries = {
    en: {
      ...englishText,
      pageTitle: "Foliocrew — Your own AI agents, one private workspace",
      pageDescription:
        "Connect your own ChatGPT, Claude, Gemini, and Muse accounts to one private, encrypted workspace. Write any task once, run on demand or on a schedule, and compare attributed reports side by side.",
      nav: "Primary navigation",
      language: "Language",
      scenarioTabs: "Task scenarios",
      policies: "Policies",
    },
    "zh-Hans": {
      pageTitle: "Foliocrew — 连接你自己的 AI Agent，在一个工作台处理任何任务",
      pageDescription:
        "把你已经在用的 ChatGPT、Claude、Gemini、Muse 接进同一个私密工作台。任务写一次，按需或定时交给它们并行处理，在同一处对照各家结果；投资持仓与行情只是内置的一个场景。",
      skip: "跳到正文",
      navUseCases: "场景示例",
      navConnect: "接入方式",
      navPrivacy: "隐私说明",
      languageLabel: "语言",
      openWorkspace: "进入工作台",
      heroKicker: "自带你的 AI Agent",
      heroTitle: "把自己的 AI Agent 接进来，在一个私密工作台里跑各种任务。",
      heroLead:
        "连上你已经在用的 ChatGPT、Claude、Gemini 或 Muse，用现有订阅、MCP 或个人 API Key 都可以。写好一次任务，决定每次能看哪些资料，手动或定时交给它们一起处理，结果统一收在同一处对照。内置的行情与加密持仓工具只在你需要时启用，不做投资也完全好用。",
      enterWorkspace: "进入工作台",
      seeExamples: "看看能用来做什么",
      accessNote: "私人工作台目前为邀请制；公开行情页可直接浏览，进入后也能直接申请邀请。",
      demoKicker: "场景示例",
      demoTitle: "想让 Agent 做什么，直接写成任务就行",
      demoIntro:
        "可以只写一段提示词，也可以附上自己整理的关注频道，或者用 Passkey 在本地加密的私人文件。点下面的标签切换不同用法，也可以勾选增减资料和参与的 Agent。",
      tabAiBrief: "每日技术早报",
      tabDecision: "重要决策多问几家",
      tabCreators: "关注频道周报",
      tabPortfolio: "持仓变动复盘（内置）",
      builtinNote: "内置投资场景",
      wbPromptLabel: "任务要求",
      wbContextLabel: "允许本次任务读取的资料",
      ctxHoldings: "本地加密的持仓 CSV",
      ctxWatchlist: "自选股列表",
      ctxCreators: "关注的 YouTube 频道",
      wbAgentsLabel: "交给哪些 Agent 执行",
      wbRunBtn: "试跑一次看看",
      wbRunHint: "同时发给选中的 Agent，各自交一份结果",
      wbReportsTitle: "收到的结果",
      wbNextLabel: "结论",
      wbFooterLeft: "交互示例 · 模拟数据",
      stepsKicker: "怎么用",
      stepsTitle: "三步就能用，不绑死任何一家平台",
      step1Title: "接上你手头已有的 Agent",
      step1Body:
        "用 MCP v4 一键连上 ChatGPT、Claude、Muse，也可以填自己的 API Key（由 Cloud KMS 加密托管），或者直接用内置的 Gemini 免费试用额度、ChatGPT 免费版走本地导入。",
      step2Title: "写好任务，手动跑或设好定时",
      step2Body:
        "每次任务能读哪些资料由你单独勾选，什么都不附、只靠提示词也能跑。连上的 Agent 还可以替你起草任务，不过必须等你确认后才会真正执行。",
      step3Title: "在同一处对照各家结果",
      step3Body:
        "每份结果都会归档在原任务下面，清楚标出是哪家 Agent、哪个模型、通过哪种方式跑出来的，方便并排对比，也方便日后翻看。",
      connectKicker: "支持的 Agent",
      connectTitle: "用自己的订阅、自己的 API Key，或者混着用",
      connectIntro:
        "不用在这里重复买 AI 会员，也不必只用一家模型。每个任务都可以自由搭配不同的接入方式。",
      connChatgptRoutes: "MCP v4 / ChatGPT Work · 对话领取 · 免费版($0)本地导入 · OpenAI API Key",
      connChatgptDesc:
        "支持 ChatGPT Work 后台定时运行（关掉网页也能跑）、在聊天里随时让它领任务、免费账号本地导入报告，也可以填自己的 OpenAI API Key 按任务选模型。",
      connClaudeRoutes: "MCP v4 · Claude Routine /fire 定时 · 对话领取 · Anthropic API Key",
      connClaudeDesc:
        "通过 MCP 双向接入，可配合 Pro/Max 的 Claude Routine 实现自动定时运行，也支持对话领取或绑定自己的 Anthropic API Key。",
      connGeminiRoutes: "内置免费试用（Vertex AI） · 个人 Gemini API Key",
      connGeminiDesc:
        "自带每月免费试用额度，进来就能直接跑；绑定自己的 Gemini API Key 后，每次运行还可以自由切换模型。",
      connMuseRoutes: "MCP v4 · 对话领取 · 定时指令",
      connMuseDesc: "通过 MCP 连上后，按你的指令或日程领取任务，跑完直接把加密结果写回原任务。",
      originKicker: "为什么里面自带行情和持仓功能",
      originTitle: "底子是通用任务台，顺手把投资复盘也做齐了。",
      originIntro:
        "这个项目最早是为了解决一个很具体的需求：想让几个 AI 一起帮我看看持仓，又不想把券商导出的 CSV 直接粘进聊天框。所以美股行情、加拿大央行汇率、自选股和本地加密持仓导入就一并做进了工作台。如果平时只拿它追技术动态、做多模型问答，完全不用碰这些投资模块。",
      colGeneralTitle: "日常与通用用法",
      colGeneral1: "每天自动汇总行业新闻、技术更新或论文动态，收进同一个收件箱",
      colGeneral2: "拿不准的决定同时问几家模型，一眼看清谁的思路更靠谱",
      colGeneral3: "整理自己关注的 YouTube 创作者列表，定期汇总最近讲了什么",
      colGeneral4: "纯提示词自定义任务，也支持由 Agent 起草、经你点确认后再执行",
      colInvestTitle: "内置的投资工具（按需启用）",
      colInvest1: "浏览器本地读取并加密持仓 CSV，保留历史快照和每次修改备注",
      colInvest2: "公开美股行情浏览、日线图表，以及加拿大央行参考汇率",
      colInvest3: "个人自选股列表，与加密持仓文件分开存放",
      colInvest4: "本地汇总持仓估值，股数和成本价不会传给行情接口",
      privacyKicker: "隐私与边界",
      privacyTitle: "哪些在本地加密，哪些授权后会发给模型，一次说清楚",
      priv1Title: "浏览器本地加密",
      priv1Body:
        "私人持仓、任务内容和收到的报告在上传前都会先在浏览器里加密，由你的设备 Passkey 解锁。Google 登录只负责核验账号身份，拿不到你的资料密钥。",
      priv2Title: "按任务单独授权",
      priv2Body:
        "连上一个 Agent 不代表能看你全部资料。每个任务都要单独勾选允许读取的范围和执行方，不想用了随时一键断开。",
      priv3Title: "API Key 独立加密，定时运行不留明文",
      priv3Body:
        "你保存的 API Key 和定时触发凭据都由 Google Cloud KMS 单独加密存放。定时任务只在内存中短暂解密执行，不会记录或保存明文持仓。",
      priv4Title: "把边界讲在前面",
      priv4Body:
        "一旦你授权某个 Agent 读取任务，对方就会按自家服务商的隐私政策处理收到的内容；之后撤销授权只会阻止后续访问，无法撤回已经发出去的副本。另外作为网页应用，前端代码仍由我们发布，这一点也坦诚说明。",
      closingTitle: "把手头的 AI Agent 聚在一起，安安静静替你干活。",
      closingNote: "公开行情页不用登录就能看，进入工作台即可申请邀请。",
      enterWorkspaceClosing: "进入工作台",
      privacyPolicy: "隐私政策",
      termsOfService: "服务条款",
      nav: "主导航",
      language: "语言",
      scenarioTabs: "任务场景示例",
      policies: "网站政策",
    },
    "zh-Hant": {
      pageTitle: "Foliocrew — 連結你自己的 AI Agent，在同一工作台處理各種任務",
      pageDescription:
        "把你已經在用的 ChatGPT、Claude、Gemini、Muse 接進同一個私密工作台。任務寫一次，需要時或按排程交給它們平行處理，在同一處對照各家結果；投資持倉與行情只是內建的其中一種用法。",
      skip: "跳至主要內容",
      navUseCases: "應用情境",
      navConnect: "連結方式",
      navPrivacy: "隱私說明",
      languageLabel: "語言",
      openWorkspace: "進入工作台",
      heroKicker: "帶上你自己的 AI Agent",
      heroTitle: "把自己的 AI Agent 接進來，在同一個私密工作台處理各種任務。",
      heroLead:
        "連上你平常就在用的 ChatGPT、Claude、Gemini 或 Muse，用現有訂閱、MCP 或個人 API 金鑰都可以。任務寫好一次，自己決定每次能讀取哪些資料，手動或排程交給它們一起處理，結果集中收在同一處對照。內建的行情與加密部位工具只在需要時開啟，不做投資也完全好用。",
      enterWorkspace: "進入工作台",
      seeExamples: "看看能用來做什麼",
      accessNote: "私人工作台目前採邀請制；公開行情頁無須登入即可瀏覽，進入後也能直接申請邀請。",
      demoKicker: "實際情境",
      demoTitle: "想讓 Agent 做什麼，直接寫成任務就行",
      demoIntro:
        "可以只寫一段提示詞，也能附上自己整理的追蹤頻道，或是用 Passkey 在本機加密的私人檔案。點下方分頁切換不同情境，也可以勾選調整要提供的資料和參與的 Agent。",
      tabAiBrief: "每日科技早報",
      tabDecision: "重要決策多問幾家",
      tabCreators: "追蹤頻道週報",
      tabPortfolio: "持倉回顧（內建）",
      builtinNote: "內建投資情境",
      wbPromptLabel: "任務內容",
      wbContextLabel: "允許這次任務讀取的資料",
      ctxHoldings: "本機加密的持倉 CSV",
      ctxWatchlist: "自選股清單",
      ctxCreators: "追蹤的 YouTube 頻道",
      wbAgentsLabel: "指派哪些 Agent 執行",
      wbRunBtn: "試跑一次看看",
      wbRunHint: "同時交給選取的 Agent，各自產出一份結果",
      wbReportsTitle: "收到的結果",
      wbNextLabel: "重點",
      wbFooterLeft: "互動預覽 · 模擬範例",
      stepsKicker: "使用方式",
      stepsTitle: "三個步驟就上手，不被單一平台綁住",
      step1Title: "接上你手邊已有的 Agent",
      step1Body:
        "透過 MCP v4 一鍵連結 ChatGPT、Claude、Muse，也能填入個人 API 金鑰（由 Cloud KMS 加密託管），或直接使用內建的 Gemini 免費試用額度、ChatGPT 免費方案本機匯入。",
      step2Title: "寫好任務，手動執行或排程自動跑",
      step2Body:
        "每次任務能讀哪些資料都由你單獨勾選，不附任何檔案、只靠提示詞也能執行。已連結的 Agent 也能主動草擬任務，但一定要等你點確認後才會放行。",
      step3Title: "在同一處對照各家結果",
      step3Body:
        "每份結果都會歸檔在原本的任務底下，清楚標示是哪家 Agent、哪個模型、透過哪條路徑產出的，方便並排比較，也方便日後回頭查閱。",
      connectKicker: "支援的 Agent",
      connectTitle: "用自己的訂閱、自己的 API 金鑰，或混著用",
      connectIntro:
        "不必在這裡重複買 AI 會員，也不用只守著單一模型。每個任務都能依需求自由搭配不同的執行方式。",
      connChatgptRoutes:
        "MCP v4 / ChatGPT Work · 對話領取 · 免費方案($0)本機匯入 · OpenAI API 金鑰",
      connChatgptDesc:
        "支援 ChatGPT Work 背景排程執行（關掉分頁也能跑）、在聊天中隨時請它領取任務、免費帳號本機匯入報告，或填入個人 OpenAI API 金鑰依任務切換模型。",
      connClaudeRoutes: "MCP v4 · Claude Routine /fire 排程 · 對話領取 · Anthropic API 金鑰",
      connClaudeDesc:
        "透過 MCP 雙向整合，可搭配 Pro/Max 的 Claude Routine 自動排程觸發，也支援對話領取或綁定個人 Anthropic API 金鑰。",
      connGeminiRoutes: "內建免費試用（Vertex AI） · 個人 Gemini API 金鑰",
      connGeminiDesc:
        "內建每月免費試用額度，一進來就能直接執行；綁定個人 Gemini API 金鑰後，每次任務還能自由挑選模型。",
      connMuseRoutes: "MCP v4 · 對話領取 · 排程指令",
      connMuseDesc: "透過 MCP 連結後，依你的指令或排程領取任務，完成後直接將加密結果寫回原任務。",
      originKicker: "為什麼裡面內建行情和持倉功能",
      originTitle: "底子是通用任務台，順手把投資回顧也做齊了。",
      originIntro:
        "這個專案最早源於一個很具體的需求：想請幾個 AI 一起幫忙檢視持股，但又不想把券商匯出的 CSV 直接貼進聊天視窗。於是美股行情、加拿大央行匯率、自選股和本機加密持倉匯入就一併做進了工作台。如果你平常只拿它追蹤科技動態、做多模型對照，完全不需要碰到這些金融模組。",
      colGeneralTitle: "日常與通用情境",
      colGeneral1: "每天自動整理產業新聞、技術更新或論文重點，集中收進同一個收件匣",
      colGeneral2: "拿不定主意的決定同時問幾家模型，一眼看出哪種思路更周全",
      colGeneral3: "整理自己追蹤的 YouTube 創作者清單，定期彙整近期聊了哪些主題",
      colGeneral4: "純提示詞自訂任務，也支援由 Agent 草擬、經你點確認後再執行",
      colInvestTitle: "內建的投資工具（依需要開啟）",
      colInvest1: "瀏覽器本機解析並加密持倉 CSV，保留歷史快照與每次修改備註",
      colInvest2: "公開美股行情瀏覽、日線圖表，以及加拿大央行參考匯率",
      colInvest3: "個人自選股清單，與加密持倉檔案分開存放",
      colInvest4: "本機彙算持倉估值，股數與成本價不會傳送給行情介面",
      privacyKicker: "隱私與邊界",
      privacyTitle: "哪些在本機加密，哪些授權後會送給模型，一次講清楚",
      priv1Title: "瀏覽器本機加密",
      priv1Body:
        "私人持倉、任務說明和收到的報告在上傳前都會先於瀏覽器加密，並由裝置的 Passkey 解鎖。Google 登入只用來驗證帳號身分，無法還原你的資料金鑰。",
      priv2Title: "依任務單獨授權",
      priv2Body:
        "連結了一個 Agent 不代表開放整個資料庫。每個任務都要個別勾選可讀取的範圍與執行者，不想用了隨時一鍵中斷連結。",
      priv3Title: "API 金鑰獨立加密，排程執行不留明文",
      priv3Body:
        "儲存的 API 金鑰與排程觸發憑證都以 Google Cloud KMS 單獨加密。排程任務只在記憶體中短暫解密執行，絕不記錄或保存明文持倉。",
      priv4Title: "把邊界說在前面",
      priv4Body:
        "一旦你授權某個 Agent 讀取任務，對方就會依各自服務商的隱私權條款處理收到的內容；事後撤銷授權只會停止後續存取，無法回收已送出的副本。另外身為網頁應用，前端程式碼仍由我們發布，這點也坦誠說明。",
      closingTitle: "把手邊的 AI Agent 聚在一起，安安靜靜替你處理大小事。",
      closingNote: "公開行情頁無須登入就能看，進入工作台即可申請邀請。",
      enterWorkspaceClosing: "進入工作台",
      privacyPolicy: "隱私權政策",
      termsOfService: "服務條款",
      nav: "主導覽",
      language: "語言",
      scenarioTabs: "任務情境範例",
      policies: "網站政策",
    },
  };

  const workbenchCopy = {
    en: {
      countFormat: "{done} of {total}",
      running: "Running…",
      simulatingNote: "Dispatching to {count} selected agents…",
      completedNote: "Updated {count} attributed reports",
      contextNone: "No attached resources — runs from your prompt alone.",
      noAgent: "Select at least one agent to assign this task.",
      holdingsSealed:
        "Holdings stay sealed in your local browser vault. Check “Encrypted holdings CSV” above to run this portfolio review.",
      scopeCreatorsOn: "Optional creator list shared for this task only.",
      scopeCreatorsOff:
        "Creator list is unchecked — agents will run from the prompt alone without reading your saved channels.",
      scopePortfolioFull:
        "Sharing encrypted holdings CSV plus optional watchlist and creator notes for this task.",
      scopePortfolioHoldingsOnly:
        "Only the encrypted holdings CSV is shared; watchlist and YouTube creators stay private in Resources.",
      scopePortfolioPartial:
        "Sharing encrypted holdings CSV with your selected optional reference list.",
      scenarios: {
        "ai-brief": {
          title: "Daily AI & tech brief",
          schedule: "Weekdays · 08:30 local time",
          prompt:
            "Check major model releases, developer tool updates, and notable open-source work from the past 24 hours. Separate verified releases from rumors, and surface three concrete takeaways worth reading today.",
          context: ["creators"],
          builtin: false,
          reports: {
            chatgpt: {
              route: "MCP v4 · Work",
              summary:
                "Summarizes two confirmed SDK releases and a CLI latency fix, separating the official changelog items from benchmark claims on social threads.",
              next: "Worth upgrading the local CLI package; skip unverified rumor links.",
            },
            claude: {
              route: "MCP v4 · Routine",
              summary:
                "Reads the primary release notes and flags two breaking config changes in a popular build plugin that headline summaries omitted.",
              next: "Check the migration diff before bumping dependencies this week.",
            },
            gemini: {
              route: "Vertex trial",
              summary:
                "Cross-checks repo commit timestamps and highlights an open-source local runner update gaining steady maintainer traction.",
              next: "Bookmark the runner v0.9 notes for weekend testing.",
            },
            muse: {
              route: "MCP v4 · Pickup",
              summary:
                "Matches two new creator demos from your saved YouTube list against yesterday’s docs and filters out recycled sponsor clips.",
              next: "One 12-minute walkthrough covers the new API without fluff.",
            },
          },
        },
        decision: {
          title: "Decision second opinion",
          schedule: "Manual · On demand",
          prompt:
            "I am debating whether to rewrite our billing worker in Rust or keep optimizing the Python service for another year. Stress-test my assumptions, list hidden migration costs, and say what evidence would settle the choice.",
          context: [],
          builtin: false,
          reports: {
            chatgpt: {
              route: "OpenAI BYOK",
              summary:
                "Maps out team ramp-up time, CI build overhead, and FFI boundary risks, arguing that profiling the current worker comes before any rewrite.",
              next: "Run a two-day CPU flamegraph on production-like payloads first.",
            },
            claude: {
              route: "MCP v4 · Pickup",
              summary:
                "Breaks down operational blast radius during a partial migration and questions whether latency or memory predictability is the real bottleneck.",
              next: "Write down a strict SLA target; if p99 is already met, defer the rewrite.",
            },
            gemini: {
              route: "Gemini BYOK",
              summary:
                "Compares three incremental Python options (worker pooling, C-extension hotspots, async batching) with lower rollout risk over a 12-month horizon.",
              next: "Benchmark one hotspot module before committing a full rewrite.",
            },
            muse: {
              route: "MCP v4 · Pickup",
              summary:
                "Synthesizes the trade-off around on-call debugging speed and hiring familiarity, noting how long dual-stack maintenance usually drags on.",
              next: "Set a hard 90-day review checkpoint with measurable throughput goals.",
            },
          },
        },
        creators: {
          title: "Weekly creator digest",
          schedule: "Sundays · 19:00 local time",
          prompt:
            "Review new uploads from the creators in my saved list over the last seven days. Group overlapping topics, flag genuinely original benchmarks or interviews, and give me a 5-minute Sunday reading sheet.",
          context: ["creators"],
          builtin: false,
          reports: {
            chatgpt: {
              route: "MCP v4 · Work",
              summary:
                "Clusters 14 weekly uploads into three recurring themes and cuts six redundant reaction videos down to two primary source interviews.",
              next: "Start with the 24-minute systems interview; skip the recap clips.",
            },
            claude: {
              route: "MCP v4 · Routine",
              summary:
                "Extracts the core claims from each talk and points out where two channels disagree on local hardware memory bandwidth.",
              next: "Compare both test setups before ordering new hardware.",
            },
            gemini: {
              route: "Vertex trial",
              summary:
                "Pairs channel summaries with timestamps and pulls out the three tutorials that actually share reproducible starter code.",
              next: "Jump straight to 08:40 in episode 42 for the config walkthrough.",
            },
            muse: {
              route: "MCP v4 · Pickup",
              summary:
                "Ranks the week by signal-to-length ratio and builds a concise checklist of tools and papers mentioned across multiple channels.",
              next: "Three links worth saving; everything else can safely wait.",
            },
          },
        },
        portfolio: {
          title: "Portfolio review (built-in)",
          schedule: "Manual or scheduled",
          prompt:
            "Cedar’s holding value dropped since my last snapshot while the rest of my portfolio stayed flat. Explain what moved, verify whether share count changed, and highlight what I should check next.",
          context: ["holdings", "watchlist", "creators"],
          builtin: true,
          reports: {
            chatgpt: {
              route: "MCP v4 · Work",
              summary:
                "Confirms the share count is unchanged in the encrypted snapshot; the drop matches a lower closing quote rather than a trade or split.",
              next: "Verify quote timestamps against the exchange close before acting.",
            },
            claude: {
              route: "MCP v4 · Routine",
              summary:
                "Checks issuer filings across the snapshot window and finds no dilution or corporate action—pointing purely to market price movement.",
              next: "Review the latest quarterly release for guidance or margin notes.",
            },
            gemini: {
              route: "Vertex trial",
              summary:
                "Compares Cedar against peer sector averages over the same dates and flags company-specific dispersion rather than a broad sector drop.",
              next: "Check sector ETF performance to isolate single-name risk.",
            },
            muse: {
              route: "MCP v4 · BYOK",
              summary:
                "Checks your saved watchlist and creator notes; no dated item explains the dip yet, so primary company announcements remain the clean next check.",
              next: "Scan official investor notices before adjusting position size.",
            },
          },
        },
      },
    },
    "zh-Hans": {
      countFormat: "{done} / {total} 份",
      running: "正在跑…",
      simulatingNote: "正在发给选中的 {count} 个 Agent…",
      completedNote: "已收到 {count} 份结果",
      contextNone: "这个任务不附任何资料，直接按上面的要求执行。",
      noAgent: "请至少勾选一个 Agent 来跑这个任务。",
      holdingsSealed:
        "持仓文件目前仍锁在本地，没有共享给这个任务。勾选上方的“本地加密的持仓 CSV”即可预览持仓复盘。",
      scopeCreatorsOn: "只把你关注的频道列表授权给这一次任务。",
      scopeCreatorsOff: "已取消勾选频道列表，这次只按任务要求运行，不读取你保存的创作者。",
      scopePortfolioFull: "本次授权读取本地加密持仓 CSV，同时带上自选股和关注频道作参考。",
      scopePortfolioHoldingsOnly: "这次只共享加密持仓 CSV，自选股和 YouTube 频道继续留在资源库里。",
      scopePortfolioPartial: "本次只共享加密持仓 CSV 以及你勾选的参考列表。",
      scenarios: {
        "ai-brief": {
          title: "每日技术早报",
          schedule: "工作日 · 08:30",
          prompt:
            "整理过去 24 小时里真正值得关注的模型更新、开发工具动态和开源项目。把官方实锤的发布和社交平台传闻分开，最后只留三条今天值得花时间读的重点。",
          context: ["creators"],
          builtin: false,
          reports: {
            chatgpt: {
              route: "MCP v4 · Work",
              summary:
                "汇总了两个刚发版的 SDK 更新和一个 CLI 延迟修复，把官方更新日志和社区没证实的跑分截图分开列了出来。",
              next: "本地 CLI 值得先升一下，传闻帖直接跳过。",
            },
            claude: {
              route: "MCP v4 · Routine",
              summary:
                "对着原始发布说明翻了一遍，挑出一个常用构建插件里两处不兼容的配置改动，多数快讯里都没提这段。",
              next: "这周升依赖前，先扫一眼迁移说明。",
            },
            gemini: {
              route: "免费试用",
              summary:
                "核对了仓库最近的提交记录，挑出一个还在持续迭代的本地运行工具更新，社区反馈很稳。",
              next: "把 v0.9 的更新日志存着，周末试跑一下。",
            },
            muse: {
              route: "MCP v4 · 对话领取",
              summary:
                "把你关注的频道昨天发的两条实操视频和官方文档对了一遍，筛掉了水时长的赞助片段。",
              next: "那期 12 分钟的新 API 演示最实在，直接看这个就行。",
            },
          },
        },
        decision: {
          title: "重要决策多问几家",
          schedule: "手动 · 随时运行",
          prompt:
            "在纠结要不要把计费服务重写成 Rust，还是先接着优化现有 Python 服务撑一年。帮我挑挑想法里的盲区、容易漏掉的迁移成本，顺便说说补哪组实测数据最能帮我拍板。",
          context: [],
          builtin: false,
          reports: {
            chatgpt: {
              route: "OpenAI API Key",
              summary:
                "把团队上手时间、CI 编译变慢和跨语言接口维护成本摊开算了一遍，建议先给现有服务做性能剖析，别急着整套重写。",
              next: "先用接近线上的请求跑两天 CPU 火焰图，拿数据说话。",
            },
            claude: {
              route: "MCP v4 · 对话领取",
              summary:
                "拆解了分步迁移中途出问题时的影响范围，同时反问了一句：眼下真正卡脖子的到底是延迟，还是内存抖动？",
              next: "先写死硬性 SLA，如果 p99 已经达标，重写完全可以往后放。",
            },
            gemini: {
              route: "Gemini API Key",
              summary:
                "对比了未来一年内三条渐进优化路线（进程池调优、热点用 C 扩展、异步批处理），改动小得多，上线风险也低。",
              next: "先挑最吃资源的一个热点模块做压测，别一上来全推翻。",
            },
            muse: {
              route: "MCP v4 · 对话领取",
              summary:
                "从值班排障速度和团队熟悉度角度提了个醒：两套技术栈并行维护，往往会比预想拖得久得多。",
              next: "先定一个 90 天节点和明确的吞吐目标，到期再复盘。",
            },
          },
        },
        creators: {
          title: "关注频道周报",
          schedule: "每周日 · 19:00",
          prompt:
            "帮我过一遍关注列表里这些频道过去七天的新视频。撞题的合并掉，把真正有原创实测或深度访谈的标出来，整理成一份五分钟能扫完的周日清单。",
          context: ["creators"],
          builtin: false,
          reports: {
            chatgpt: {
              route: "MCP v4 · Work",
              summary:
                "把本周 14 条更新归成了三个主要话题，六条重复蹭热度的评论视频直接缩成两场一手访谈。",
              next: "优先看那期 24 分钟的系统工程访谈，其他的扫一眼摘要就行。",
            },
            claude: {
              route: "MCP v4 · Routine",
              summary:
                "提炼了每期的核心观点，还顺手抓到一个有意思的分歧：有两个频道对同一款硬件的内存带宽测出了相反结论。",
              next: "买新设备前先看看两边的测试条件差在哪。",
            },
            gemini: {
              route: "免费试用",
              summary: "给每条摘要补了关键时间点，并挑出三期真正附带可运行示例代码的教程。",
              next: "第 42 期直接拖到 08:40 看配置步骤，最省时间。",
            },
            muse: {
              route: "MCP v4 · 对话领取",
              summary: "按干货密度排了个序，顺便把这周好几个频道都提到的工具和论文整理成了清单。",
              next: "挑出来的三个链接值得收进待读，其余可以放心略过。",
            },
          },
        },
        portfolio: {
          title: "持仓变动复盘（内置）",
          schedule: "手动或定时",
          prompt:
            "Cedar 这笔持仓的市值比上次快照降了，其他持仓基本没动。帮我查清楚是股数变了还是股价跌了，顺便列出接下来最值得核对的几件事。",
          context: ["holdings", "watchlist", "creators"],
          builtin: true,
          reports: {
            chatgpt: {
              route: "MCP v4 · Work",
              summary:
                "对照加密快照确认持股数完全没变，市值回落是因为收盘价走低，不是交易变动或拆股。",
              next: "操作前先确认一下报价时间，看看有没有算进盘后波动。",
            },
            claude: {
              route: "MCP v4 · Routine",
              summary: "查了两次快照之间的公司公告，没有拆股、增发或分红除权记录，属于纯股价波动。",
              next: "去翻一下最新一季财报里的业绩指引和毛利率变化。",
            },
            gemini: {
              route: "免费试用",
              summary:
                "把 Cedar 和同期同行业均值做了对比，它明显跑输板块，更像是个股自身波动，而不是整个行业一起跌。",
              next: "对照一下行业 ETF 走势，区分大盘回调和个股风险。",
            },
            muse: {
              route: "MCP v4 · 个人 API Key",
              summary:
                "结合你的自选股和关注频道翻了一遍，暂时没看到能解释这次下跌的同期消息，建议直接看公司官方公告。",
              next: "核实完官方公告，再考虑要不要动仓位。",
            },
          },
        },
      },
    },
    "zh-Hant": {
      countFormat: "{done} / {total} 份",
      running: "執行中…",
      simulatingNote: "正在交給選取的 {count} 個 Agent…",
      completedNote: "已收到 {count} 份結果",
      contextNone: "這個任務不附任何檔案，直接依照上面的說明執行。",
      noAgent: "請至少勾選一個 Agent 來執行這個任務。",
      holdingsSealed:
        "持倉檔案目前仍鎖在本機，尚未共享給這個任務。勾選上方的「本機加密的持倉 CSV」即可預覽持倉回顧。",
      scopeCreatorsOn: "只把你追蹤的頻道清單授權給這一次任務。",
      scopeCreatorsOff: "已取消勾選頻道清單，這次只會依照任務說明執行，不會讀取你儲存的創作者。",
      scopePortfolioFull: "本次授權讀取本機加密持倉 CSV，並附上自選股與追蹤頻道作為參考。",
      scopePortfolioHoldingsOnly: "這次只共享加密持倉 CSV，自選股和 YouTube 頻道繼續留在資源庫裡。",
      scopePortfolioPartial: "本次只共享加密持倉 CSV 以及你勾選的參考清單。",
      scenarios: {
        "ai-brief": {
          title: "每日科技早報",
          schedule: "工作日 · 08:30",
          prompt:
            "整理過去 24 小時真正值得留意的模型更新、開發工具動態與開源專案。把官方正式發布和社群傳聞分開，最後只留三條今天最值得花時間讀的重點。",
          context: ["creators"],
          builtin: false,
          reports: {
            chatgpt: {
              route: "MCP v4 · Work",
              summary:
                "彙整了兩個剛釋出的 SDK 更新與一項 CLI 延遲修正，並把官方更新日誌和社群尚未證實的跑分截圖分開列出。",
              next: "本機 CLI 值得先升級，傳聞貼文可直接略過。",
            },
            claude: {
              route: "MCP v4 · Routine",
              summary:
                "對照原始發布說明讀了一遍，抓出一個常用建置外掛裡兩處不相容的設定變動，多數科技摘要都漏掉了這段。",
              next: "這週升級相依套件前，先掃過一遍遷移說明。",
            },
            gemini: {
              route: "免費試用",
              summary:
                "核對專案庫最近的提交紀錄，挑出一個持續穩定更新的本機執行工具，社群回饋相當不錯。",
              next: "先把 v0.9 的更新日誌存起來，週末找時間試跑。",
            },
            muse: {
              route: "MCP v4 · 對話領取",
              summary:
                "把你追蹤頻道昨天上架的兩支實作影片和官方文件對了一遍，濾掉了拖時間的業配片段。",
              next: "那支 12 分鐘的新 API 示範最紮實、沒有廢話，看這支就夠了。",
            },
          },
        },
        decision: {
          title: "重要決策多問幾家",
          schedule: "手動 · 隨時執行",
          prompt:
            "正在猶豫要把計費服務重寫成 Rust，還是先繼續調整現有 Python 服務撐一年。幫我挑出想法裡的盲點、容易漏算的遷移成本，並說說補哪組實測數據最有助於拍板。",
          context: [],
          builtin: false,
          reports: {
            chatgpt: {
              route: "OpenAI API 金鑰",
              summary:
                "把團隊上手時間、CI 編譯變慢和跨語言介面維護成本攤開算了一遍，建議先對現有服務做效能分析，別急著整套重寫。",
              next: "先用接近線上的流量跑兩天 CPU 效能分析，拿數據說話。",
            },
            claude: {
              route: "MCP v4 · 對話領取",
              summary:
                "拆解了分階段遷移中途出狀況時的影響範圍，同時反問：目前真正卡住效能的究竟是延遲，還是記憶體起伏？",
              next: "先把硬性 SLA 定出來，若 p99 已經達標，重寫完全可以往後排。",
            },
            gemini: {
              route: "Gemini API 金鑰",
              summary:
                "比較了未來一年內三條漸進式調整路線（行程池調校、熱點改寫 C 擴充、非同步批次處理），改動小很多，上線風險也低。",
              next: "先挑最吃資源的一個熱點模組做壓測，別一開始就整套推翻。",
            },
            muse: {
              route: "MCP v4 · 對話領取",
              summary:
                "從值班除錯速度和團隊熟悉度切入提醒：兩套技術棧同時維護，通常會比預期拖得更久。",
              next: "先訂一個 90 天檢核點和明確的吞吐目標，到期再回頭評估。",
            },
          },
        },
        creators: {
          title: "追蹤頻道週報",
          schedule: "每週日 · 19:00",
          prompt:
            "幫我瀏覽追蹤清單裡這些頻道過去七天的新影片。撞題的先合併，把真正有原創實測或深度訪談的標出來，整理成一份五分鐘就能掃完的週日清單。",
          context: ["creators"],
          builtin: false,
          reports: {
            chatgpt: {
              route: "MCP v4 · Work",
              summary:
                "把本週 14 支新片歸納成三個主要議題，六支重複跟風的評論影片直接濃縮成兩場一手訪談。",
              next: "優先看那支 24 分鐘的系統工程訪談，其他的掃過摘要就行。",
            },
            claude: {
              route: "MCP v4 · Routine",
              summary:
                "提煉了每支影片的核心論點，還抓出一個有趣的分歧：兩個頻道對同一款硬體的記憶體頻寬測出了相反結果。",
              next: "添購新設備前，先對照兩邊的測試條件差在哪裡。",
            },
            gemini: {
              route: "免費試用",
              summary: "幫每則摘要補上關鍵時間點，並挑出三支真正附有可執行範例程式碼的教學。",
              next: "第 42 集直接拉到 08:40 看設定步驟，最省時間。",
            },
            muse: {
              route: "MCP v4 · 對話領取",
              summary:
                "依照資訊密度重新排序，順便把這週好幾個頻道都提到的工具與論文整理成一份清單。",
              next: "挑出來的三個連結值得存進待讀，其餘可以放心略過。",
            },
          },
        },
        portfolio: {
          title: "持倉回顧（內建）",
          schedule: "手動或排程",
          prompt:
            "Cedar 這筆持股的市值比上次快照下滑了，其他部位大致持平。幫我查清楚是股數變動還是股價下跌，順便列出接下來最值得核對的幾件事。",
          context: ["holdings", "watchlist", "creators"],
          builtin: true,
          reports: {
            chatgpt: {
              route: "MCP v4 · Work",
              summary:
                "核對加密快照確認持股股數完全沒變，市值下滑是因為收盤報價走低，並非交易變動或股票分割。",
              next: "調整前先確認報價時間戳記，看是否包含盤後波動。",
            },
            claude: {
              route: "MCP v4 · Routine",
              summary:
                "查過兩次快照之間的公司公告，沒有分割、增資或除權息紀錄，屬於單純的股價波動。",
              next: "去翻一下最新一季財報裡的財測指引與毛利率變化。",
            },
            gemini: {
              route: "免費試用",
              summary:
                "把 Cedar 與同期同業類股均值比較後，表現明顯落後，比較像個股自身波動，而不是整個族群一起跌。",
              next: "對照產業 ETF 走勢，區分大盤回檔與個股風險。",
            },
            muse: {
              route: "MCP v4 · 個人 API 金鑰",
              summary:
                "結合你的自選股和追蹤頻道看了一遍，暫時沒看到能解釋這波下跌的同期訊息，建議直接查閱公司官方公告。",
              next: "核實完官方公告，再考慮要不要調整部位。",
            },
          },
        },
      },
    },
  };

  const state = {
    language: "en",
    scenario: "ai-brief",
    context: {
      holdings: true,
      watchlist: true,
      creators: true,
    },
    agents: {
      chatgpt: true,
      claude: true,
      gemini: true,
      muse: true,
    },
  };

  let simulationTimers = [];
  const reducedMotion =
    typeof matchMedia === "function"
      ? matchMedia("(prefers-reduced-motion: reduce)")
      : { matches: false };

  function normalizeLang(raw) {
    if (!raw || typeof raw !== "string") return "en";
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

  function clearSimulation() {
    for (const id of simulationTimers) clearTimeout(id);
    simulationTimers = [];
  }

  function syncWorkspaceLinks() {
    if (!primaryWorkspaceLink) return;
    const href = primaryWorkspaceLink.getAttribute("href");
    if (!href) return;
    for (const link of mirrorWorkspaceLinks) {
      link.setAttribute("href", href);
    }
  }

  function renderWorkbench({ animateRun = false } = {}) {
    clearSimulation();
    const copy = workbenchCopy[state.language];
    const scenario = copy.scenarios[state.scenario];

    for (const btn of tabButtons) {
      const selected = btn.dataset.scenario === state.scenario;
      btn.setAttribute("aria-selected", String(selected));
      btn.tabIndex = selected ? 0 : -1;
      if (selected && wbPanel && btn.id) {
        wbPanel.setAttribute("aria-labelledby", btn.id);
      }
    }

    if (wbTitle) wbTitle.textContent = scenario.title;
    if (wbSchedule) wbSchedule.textContent = scenario.schedule;
    if (wbBuiltinNote) wbBuiltinNote.hidden = !scenario.builtin;
    if (wbPrompt) wbPrompt.textContent = scenario.prompt;

    const hasContext = scenario.context.length > 0;
    if (wbContextNone) {
      wbContextNone.hidden = hasContext;
      wbContextNone.textContent = copy.contextNone;
    }
    if (wbContextControls) {
      wbContextControls.hidden = !hasContext;
      for (const key of CONTEXT_KEYS) {
        const row = wbContextControls.querySelector(`[data-context-row="${key}"]`);
        if (!row) continue;
        const visible = scenario.context.includes(key);
        row.hidden = !visible;
        const input = row.querySelector("input");
        if (input) input.checked = state.context[key];
      }
    }

    if (wbScopeNote) {
      wbScopeNote.hidden = !hasContext;
      if (state.scenario === "portfolio") {
        if (!state.context.holdings) {
          wbScopeNote.textContent = copy.holdingsSealed;
        } else if (state.context.watchlist && state.context.creators) {
          wbScopeNote.textContent = copy.scopePortfolioFull;
        } else if (!state.context.watchlist && !state.context.creators) {
          wbScopeNote.textContent = copy.scopePortfolioHoldingsOnly;
        } else {
          wbScopeNote.textContent = copy.scopePortfolioPartial;
        }
      } else if (scenario.context.includes("creators")) {
        wbScopeNote.textContent = state.context.creators
          ? copy.scopeCreatorsOn
          : copy.scopeCreatorsOff;
      } else {
        wbScopeNote.textContent = "";
      }
    }

    for (const id of PROVIDER_ORDER) {
      const checkbox = document.querySelector(`input[name="agent-${id}"]`);
      if (checkbox) checkbox.checked = state.agents[id];
    }

    const activeAgents = PROVIDER_ORDER.filter((id) => state.agents[id]);
    const blockedByHoldings = state.scenario === "portfolio" && !state.context.holdings;
    const runnable = activeAgents.length > 0 && !blockedByHoldings;

    if (wbEmpty) {
      wbEmpty.hidden = runnable;
      if (!runnable) {
        wbEmpty.textContent = blockedByHoldings ? copy.holdingsSealed : copy.noAgent;
      }
    }

    if (wbReports) {
      wbReports.hidden = !runnable;
      wbReports.dataset.single = String(activeAgents.length === 1);
    }

    if (wbRunBtn) wbRunBtn.disabled = !runnable;

    const total = runnable ? activeAgents.length : 0;
    const setCount = (done) => {
      if (!wbCount) return;
      wbCount.textContent = copy.countFormat
        .replace("{done}", String(done))
        .replace("{total}", String(total));
    };

    for (const id of PROVIDER_ORDER) {
      const card = document.querySelector(`.report-card[data-report-agent="${id}"]`);
      if (!card) continue;
      const show = runnable && state.agents[id];
      card.hidden = !show;
      if (!show) continue;

      const report = scenario.reports[id];
      const routeEl = card.querySelector("[data-report-route]");
      const statusEl = card.querySelector("[data-report-status]");
      const summaryEl = card.querySelector("[data-report-summary]");
      const nextWrap = card.querySelector(".report-next");
      const nextEl = card.querySelector("[data-report-next]");

      if (routeEl) routeEl.textContent = report.route;
      if (statusEl) statusEl.textContent = copy.running;
      if (summaryEl) summaryEl.textContent = report.summary;
      if (nextEl) nextEl.textContent = report.next;

      const setCardDone = (done) => {
        card.dataset.state = done ? "done" : "running";
        if (statusEl) statusEl.hidden = done;
        if (summaryEl) summaryEl.hidden = !done;
        if (nextWrap) nextWrap.hidden = !done;
      };

      setCardDone(!(animateRun && !reducedMotion.matches));
    }

    if (animateRun && runnable && !reducedMotion.matches) {
      setCount(0);
      if (wbLiveNote) {
        wbLiveNote.textContent = copy.simulatingNote.replace(
          "{count}",
          String(activeAgents.length),
        );
      }
      activeAgents.forEach((id, idx) => {
        const card = document.querySelector(`.report-card[data-report-agent="${id}"]`);
        const timerId = setTimeout(
          () => {
            if (card) {
              card.dataset.state = "done";
              const statusEl = card.querySelector("[data-report-status]");
              const summaryEl = card.querySelector("[data-report-summary]");
              const nextWrap = card.querySelector(".report-next");
              if (statusEl) statusEl.hidden = true;
              if (summaryEl) summaryEl.hidden = false;
              if (nextWrap) nextWrap.hidden = false;
            }
            const doneNow = idx + 1;
            setCount(doneNow);
            if (doneNow === activeAgents.length && wbLiveNote) {
              wbLiveNote.textContent = copy.completedNote.replace(
                "{count}",
                String(activeAgents.length),
              );
            }
          },
          240 + idx * 210,
        );
        simulationTimers.push(timerId);
      });
    } else {
      setCount(total);
      if (wbLiveNote) wbLiveNote.textContent = "";
    }
  }

  function setLanguage(raw) {
    state.language = normalizeLang(raw);
    document.documentElement.lang = state.language;
    if (languageSelect) languageSelect.value = state.language;

    const dict = dictionaries[state.language];
    document.title = dict.pageTitle;
    if (metaDescription) metaDescription.content = dict.pageDescription;

    for (const el of textEls) {
      const key = el.dataset.text;
      if (Object.hasOwn(dict, key)) {
        el.textContent = dict[key];
      }
    }

    for (const el of labelEls) {
      const key = el.dataset.label;
      if (Object.hasOwn(dict, key)) {
        el.setAttribute("aria-label", dict[key]);
      }
    }

    renderWorkbench({ animateRun: false });
  }

  function selectScenario(next) {
    if (!SCENARIO_ORDER.includes(next) || state.scenario === next) return;
    state.scenario = next;
    renderWorkbench({ animateRun: false });
  }

  if (languageSelect) {
    languageSelect.addEventListener("change", () => {
      setLanguage(languageSelect.value);
      if (/^https?:$/.test(location.protocol)) {
        const url = new URL(location.href);
        url.searchParams.set("lang", state.language);
        history.replaceState(null, "", url);
      }
    });
  }

  for (const btn of tabButtons) {
    btn.addEventListener("click", () => selectScenario(btn.dataset.scenario));
    btn.addEventListener("keydown", (event) => {
      const idx = tabButtons.indexOf(btn);
      if (idx === -1) return;
      let targetIdx = -1;
      if (event.key === "ArrowRight") targetIdx = (idx + 1) % tabButtons.length;
      else if (event.key === "ArrowLeft")
        targetIdx = (idx - 1 + tabButtons.length) % tabButtons.length;
      else if (event.key === "Home") targetIdx = 0;
      else if (event.key === "End") targetIdx = tabButtons.length - 1;
      if (targetIdx === -1) return;
      event.preventDefault();
      const target = tabButtons[targetIdx];
      selectScenario(target.dataset.scenario);
      target.focus();
    });
  }

  for (const key of CONTEXT_KEYS) {
    const input = document.querySelector(`input[name="ctx-${key}"]`);
    if (!input) continue;
    input.addEventListener("change", () => {
      state.context[key] = input.checked;
      renderWorkbench({ animateRun: false });
    });
  }

  for (const id of PROVIDER_ORDER) {
    const input = document.querySelector(`input[name="agent-${id}"]`);
    if (!input) continue;
    input.addEventListener("change", () => {
      state.agents[id] = input.checked;
      renderWorkbench({ animateRun: false });
    });
  }

  if (wbRunBtn) {
    wbRunBtn.addEventListener("click", () => renderWorkbench({ animateRun: true }));
  }

  window.FolioLanding = {
    setLanguage,
    selectScenario,
    getState: () => ({
      language: state.language,
      scenario: state.scenario,
      context: { ...state.context },
      agents: { ...state.agents },
    }),
  };

  syncWorkspaceLinks();
  const requestedLang = new URL(location.href).searchParams.get("lang");
  const browserLang = typeof navigator !== "undefined" ? navigator.language : "";
  setLanguage(requestedLang || browserLang);
})();
