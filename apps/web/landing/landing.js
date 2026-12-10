(() => {
  "use strict";

  const copy = {
    en: {
      title: "Foliocrew — Your own AI agents, one private workspace",
      description:
        "Connect your own ChatGPT, Claude, Gemini, and Muse accounts to one private workspace. Dispatch any task once and compare signed reports side by side.",
      skip: "Skip to content",
      navWorkflow: "Workflow",
      navAgents: "Agents",
      navPrivacy: "Privacy",
      languageLabel: "Language",
      openWorkspace: "Open workspace",
      heroKicker: "Bring your own AI agents",
      heroTitle: "Your own AI agents, one private workspace.",
      heroLead:
        "Send any task to ChatGPT, Claude, Gemini, or Muse—on demand or on a schedule—and compare signed reports side by side. Includes optional tools for markets and private portfolios.",
      enterWorkspace: "Open workspace",
      howItWorksCta: "How it works",
      accessNote:
        "Invite-only workspace · Public markets open to browse, or request access inside.",
      tabAiBrief: "AI brief",
      tabDecision: "Decision check",
      tabCreators: "Creators",
      tabPortfolio: "Portfolio (built-in)",
      builtinNote: "Built-in",
      wbPromptLabel: "Task",
      ctxHoldings: "Holdings CSV",
      ctxWatchlist: "Watchlist",
      ctxCreators: "Creators",
      wbReplayBtn: "↻ Replay",
      wbPauseBtn: "❚❚ Pause",
      wbResumeBtn: "▶ Play",
      wbReportsTitle: "Signed outputs",
      wbFooterLeft: "Sample outputs · Synthetic data",
      wbDispatching: "Dispatching…",
      wbNoAgents: "Turn on at least one agent above to see reports.",
      wbCountTemplate: "{active}/{total}",
      wbSingleLive: "Only {agent} receives this task.",
      wbDispatchedLive: "Dispatched to {count} agents.",
      wbHoldingsPausedNote:
        "Encrypted holdings unchecked — private portfolio data stays locked in your vault.",
      wbNoContextLabel: "Prompt only",
      stepsKicker: "Workflow",
      stepsTitle: "Three steps, no lock-in",
      step1Title: "Connect your existing agents",
      step1Body:
        "Link ChatGPT, Claude, Gemini, or Muse via MCP, BYOK keys, or the free Gemini trial.",
      step2Title: "Write once, set scope per task",
      step2Body:
        "Run from a prompt alone or attach specific resources—your agents never get blanket access.",
      step3Title: "Compare signed reports together",
      step3Body:
        "Every result returns stamped with its provider and model ID inside one encrypted inbox.",
      connectKicker: "Agents & flexibility",
      connectTitle: "Use your subscriptions, API keys, or both",
      connChatgptRoutes: "MCP Work · Free local ($0) · BYOK",
      connChatgptDesc: "Scheduled background runs, chat pickup, or API key selection.",
      connClaudeRoutes: "MCP Routine · Pickup · BYOK",
      connClaudeDesc: "Pro/Max scheduled auto-wake or Anthropic API key per task.",
      connGeminiRoutes: "Free trial (Vertex AI) · BYOK",
      connGeminiDesc: "Monthly built-in trial included, or plug in your Gemini key.",
      connMuseRoutes: "MCP · Pickup · Scheduled prompts",
      connMuseDesc: "Picks up queued tasks on demand or on your schedule.",
      colGeneralTitle: "Any recurring or ad-hoc task",
      colGeneral1: "Daily news & engineering briefings",
      colGeneral2: "Multi-model second opinions",
      colGeneral3: "YouTube creator channel digests",
      colGeneral4: "Prompt-only or agent-drafted runs",
      colInvestTitle: "Built-in investing toolkit (optional)",
      colInvest1: "Browser-encrypted brokerage CSV vault",
      colInvest2: "US market charts & Bank of Canada FX",
      colInvest3: "Watchlists isolated from holdings files",
      colInvest4: "Zero-market-data tasks work completely alone",
      privacyKicker: "Privacy",
      privacyTitle: "Encrypted where it matters, clear about boundaries",
      priv1Title: "Browser Passkey E2EE",
      priv1Body:
        "Prompts, holdings CSVs, and saved reports encrypt locally and unlock with your passkey.",
      priv2Title: "Scoped per task",
      priv2Body:
        "Agents only read the resources you attach to a specific task; revoke access in one click.",
      priv3Title: "Cloud KMS & zero logs",
      priv3Body:
        "API keys stay KMS-wrapped; scheduled runs never log or persist plaintext holdings.",
      priv4Title: "Honest provider boundaries",
      priv4Body:
        "Authorized runs sent to an external provider follow that provider’s own privacy policy.",
      closingTitle: "Bring your agents into one quiet workspace.",
      closingNote: "Browse public markets free, or sign in to request an invite.",
      enterWorkspaceClosing: "Open workspace",
      privacyPolicy: "Privacy policy",
      termsOfService: "Terms of service",
    },
    "zh-Hans": {
      title: "Foliocrew — 接上你自己的 AI，一个私密工作台搞定",
      description:
        "把你常用的 ChatGPT、Claude、Gemini 和 Muse 接到同一个私密工作台，一次布置任务，并排看各家带署名的报告。",
      skip: "跳到正文",
      navWorkflow: "流程",
      navAgents: "支持接入",
      navPrivacy: "隐私",
      languageLabel: "语言",
      openWorkspace: "进入工作台",
      heroKicker: "用你自己的 AI 账号",
      heroTitle: "接上你自己的 AI，一个工作台搞定。",
      heroLead:
        "把任何日常或定时任务一次派给 ChatGPT、Claude、Gemini 或 Muse，并排对比各家的署名结果。另外自带可选的行情与加密持仓工具。",
      enterWorkspace: "进入工作台",
      howItWorksCta: "了解流程",
      accessNote: "工作台目前为邀请制 · 公开行情可直接浏览，登录即可申请名额。",
      tabAiBrief: "每日简报",
      tabDecision: "决策参谋",
      tabCreators: "频道摘要",
      tabPortfolio: "持仓复盘（自带）",
      builtinNote: "自带工具",
      wbPromptLabel: "任务",
      ctxHoldings: "加密持仓 CSV",
      ctxWatchlist: "自选股",
      ctxCreators: "关注频道",
      wbReplayBtn: "↻ 重播",
      wbPauseBtn: "❚❚ 暂停",
      wbResumeBtn: "▶ 继续",
      wbReportsTitle: "署名输出",
      wbFooterLeft: "示例输出 · 虚构数据演示",
      wbDispatching: "派发中…",
      wbNoAgents: "请至少勾选上方一个 Agent 查看输出。",
      wbCountTemplate: "{active}/{total}",
      wbSingleLive: "当前仅派发给 {agent}。",
      wbDispatchedLive: "已向 {count} 个 Agent 派发完毕。",
      wbHoldingsPausedNote: "已取消勾选加密持仓——私有持仓文件保留在本地保险库中，不会外发。",
      wbNoContextLabel: "仅提示词",
      stepsKicker: "三步上手",
      stepsTitle: "流程简单，不绑死任何一家",
      step1Title: "接上你手头的 AI",
      step1Body: "通过 MCP、自己的 API Key，或先用内置的 Gemini 免费试用额度即可开跑。",
      step2Title: "任务和权限分开勾",
      step2Body: "纯提示词就能跑；要附带私有资料时也只按单次任务授权，不开放整座库。",
      step3Title: "署名报告放一起看",
      step3Body: "每份结果都会写明模型与通道，回到同一条任务下面对照查看。",
      connectKicker: "支持接入",
      connectTitle: "用订阅、API Key，或混着来都行",
      connChatgptRoutes: "MCP 后台唤醒 · 免费版本地导入 · BYOK",
      connChatgptDesc: "支持闭页定时自动交差、对话接单或自带 API Key。",
      connClaudeRoutes: "MCP Routine · 对话接单 · BYOK",
      connClaudeDesc: "Pro/Max 可走定时自动唤醒，也能接 Anthropic API Key。",
      connGeminiRoutes: "Vertex AI 试用额度 · BYOK",
      connGeminiDesc: "自带每月免费试用额度，也随时可切回你自己的 Key。",
      connMuseRoutes: "MCP 接入 · 手动或定时",
      connMuseDesc: "按需或定时来领待办任务，报告直接回写对应任务。",
      colGeneralTitle: "任何通用日常任务",
      colGeneral1: "每日资讯、技术与开源早报",
      colGeneral2: "重要决策让多模型交叉把关",
      colGeneral3: "YouTube 关注频道定期汇总",
      colGeneral4: "纯文本任务或让 AI 先起草再确认",
      colInvestTitle: "附带理财能力（用不上可忽略）",
      colInvest1: "券商 CSV 浏览器本地加密保存",
      colInvest2: "美股行情走势与加拿大央行汇率",
      colInvest3: "公开自选股与加密持仓严格隔离",
      colInvest4: "不开启相关权限时绝不读取行情",
      privacyKicker: "隐私与边界",
      privacyTitle: "该加密的锁死，边界也讲明白",
      priv1Title: "浏览器通行密钥端到端加密",
      priv1Body: "任务内容、持仓文件和结果报告均在本地加密，凭设备 Passkey 解锁。",
      priv2Title: "权限只跟单条任务走",
      priv2Body: "绑定账号不等于交出全部资料，随用随关、一键撤销连接。",
      priv3Title: "KMS 托管密钥，定时零日志",
      priv3Body: "API Key 由云端 KMS 加密封存，后台定时运行绝不留存明文持仓日志。",
      priv4Title: "写清外部平台边界",
      priv4Body: "你确认发出的数据由对应 AI 厂商按各自隐私条款处理。",
      closingTitle: "把常用 AI 接到一个安静的工作台里。",
      closingNote: "公开行情随时免费浏览，登录即可申请工作台名额。",
      enterWorkspaceClosing: "进入工作台",
      privacyPolicy: "隐私政策",
      termsOfService: "服务条款",
    },
    "zh-Hant": {
      title: "Foliocrew — 接上你自己的 AI，在一個私密工作區完成",
      description:
        "把你常用的 ChatGPT、Claude、Gemini 與 Muse 接到同一個私密工作區，一次指派任務，並排檢視附帶署名的報告。",
      skip: "跳至主內容",
      navWorkflow: "運作流程",
      navAgents: "支援接入",
      navPrivacy: "隱私設計",
      languageLabel: "語言",
      openWorkspace: "開啟工作區",
      heroKicker: "使用你自己的 AI 帳號",
      heroTitle: "接上你自己的 AI，一個工作區搞定。",
      heroLead:
        "把任何日常或排程任務一次派給 ChatGPT、Claude、Gemini 或 Muse，並排比對署名結果。另外內建可選的市場行情與加密持股工具。",
      enterWorkspace: "開啟工作區",
      howItWorksCta: "查看流程",
      accessNote: "私人工作區採邀請制 · 公開市場資訊可直接瀏覽，登入後即可申請名額。",
      tabAiBrief: "每日簡報",
      tabDecision: "決策參謀",
      tabCreators: "創作者摘要",
      tabPortfolio: "持股檢視（內建）",
      builtinNote: "內建工具",
      wbPromptLabel: "任務",
      ctxHoldings: "加密持股 CSV",
      ctxWatchlist: "追蹤清單",
      ctxCreators: "追蹤頻道",
      wbReplayBtn: "↻ 重播",
      wbPauseBtn: "❚❚ 暫停",
      wbResumeBtn: "▶ 繼續",
      wbReportsTitle: "署名輸出",
      wbFooterLeft: "範例輸出 · 虛擬資料示意",
      wbDispatching: "派發中…",
      wbNoAgents: "請在上方至少勾選一個 Agent 以查看輸出。",
      wbCountTemplate: "{active}/{total}",
      wbSingleLive: "目前僅派發給 {agent}。",
      wbDispatchedLive: "已完成向 {count} 個 Agent 派發。",
      wbHoldingsPausedNote: "已取消勾選加密持股——私密持股檔案將鎖在資料庫內，不會送出。",
      wbNoContextLabel: "僅提示詞",
      stepsKicker: "三步上手",
      stepsTitle: "流程單純，不被單一平台綁住",
      step1Title: "接上你既有的 AI",
      step1Body: "透過 MCP、個人 API Key，或先使用內建的 Gemini 免費試用額度即可開始。",
      step2Title: "任務與權限分開勾選",
      step2Body: "單靠提示詞就能執行；要附帶私有資料也只依單次任務授權，不會整座打開。",
      step3Title: "署名報告並排檢視",
      step3Body: "每份結果都會清楚標註模型與連線方式，回到同一筆任務下方對照比較。",
      connectKicker: "支援接入",
      connectTitle: "用訂閱、API Key，或混搭都能接",
      connChatgptRoutes: "MCP 背景喚醒 · 免費版本地匯入 · BYOK",
      connChatgptDesc: "支援關閉網頁後的排程自動交差、對話接單或個人 API Key。",
      connClaudeRoutes: "MCP Routine · 對話接單 · BYOK",
      connClaudeDesc: "Pro/Max 可走排程自動喚醒，也可單獨設定 Anthropic API Key。",
      connGeminiRoutes: "Vertex AI 試用額度 · BYOK",
      connGeminiDesc: "內建每月免費試用額度，也可隨時切換為你的個人 Key。",
      connMuseRoutes: "MCP 連線 · 手動或排程",
      connMuseDesc: "依排程或隨選領取待辦任務，報告直接寫回原任務。",
      colGeneralTitle: "各式通用日常任務",
      colGeneral1: "每日新聞、工程與開源動態簡報",
      colGeneral2: "重要決策讓多模型交叉覆核",
      colGeneral3: "YouTube 追蹤創作者定期重點彙整",
      colGeneral4: "純文字任務，或由 AI 先起草待你核准",
      colInvestTitle: "內建投資工具組（可視需求略過）",
      colInvest1: "瀏覽器端加密保存券商持股 CSV",
      colInvest2: "美股行情瀏覽與加拿大央行匯率",
      colInvest3: "公開追蹤清單與加密持股完全隔離",
      colInvest4: "不開啟權限時絕不存取任何市場資料",
      privacyKicker: "隱私與邊界",
      privacyTitle: "該加密的鎖好，邊界也講明白",
      priv1Title: "瀏覽器通行密鑰端對端加密",
      priv1Body: "任務內容、持股 CSV 與儲存報告皆於本機加密，透過裝置 Passkey 解鎖。",
      priv2Title: "依單一任務授權範圍",
      priv2Body: "連結帳號不等於開放整個資料庫，可隨時調整或一鍵撤銷連線。",
      priv3Title: "KMS 密封金鑰，排程零日誌",
      priv3Body: "API Key 經 Cloud KMS 保護，排程運作絕不寫入或保留明文持股日誌。",
      priv4Title: "誠實揭露平台邊界",
      priv4Body: "你同意送出的任務資料，將依對應 AI 服務商的隱私條款處理。",
      closingTitle: "把常用的 AI 帶進同一個安靜的工作區。",
      closingNote: "公開市場頁面可隨時免費瀏覽，登入後即可申請工作區邀請。",
      enterWorkspaceClosing: "開啟工作區",
      privacyPolicy: "隱私權政策",
      termsOfService: "服務條款",
    },
  };

  const scenarios = {
    "ai-brief": {
      builtin: false,
      contextOrder: ["creators"],
      defaults: { creators: true, holdings: false, watchlist: false },
      routes: {
        chatgpt: { en: "MCP · Work", "zh-Hans": "MCP · 后台唤醒", "zh-Hant": "MCP · 背景喚醒" },
        claude: { en: "MCP · Routine", "zh-Hans": "MCP · 定时", "zh-Hant": "MCP · 排程" },
        gemini: { en: "Vertex trial", "zh-Hans": "Vertex 试用", "zh-Hant": "Vertex 試用" },
        muse: { en: "MCP", "zh-Hans": "MCP", "zh-Hant": "MCP" },
      },
      copy: {
        en: {
          schedule: "Weekdays · 08:30",
          prompt:
            "Check major AI model releases and open-source tools from the past 24h; flag 3 takeaways.",
          scope: "Creators list attached for this task",
          scopeOff: "Prompt only — creators list unchecked",
          reports: {
            chatgpt:
              "Upgrade the CLI runner for latency fixes; skip unverified social benchmark hype.",
            claude:
              "Two breaking config flags changed in the SDK release—check diffs before bumping.",
            gemini:
              "Local runner v0.9 gained steady commits; bookmark release notes for weekend testing.",
            muse: "One 12-minute creator walkthrough covers the new API cleanly without filler.",
          },
        },
        "zh-Hans": {
          schedule: "工作日 · 08:30",
          prompt: "梳理过去 24 小时大模型与开源工具重要更新，区分实测和传闻，挑出 3 条重点。",
          scope: "已附带关注的频道列表",
          scopeOff: "仅提示词 —— 未附带关注频道",
          reports: {
            chatgpt: "建议先升级本地 CLI 包修复延迟问题，社交平台未经证实的跑分先略过。",
            claude: "某个主流构建插件在新版 SDK 改了两个配置字段，升级依赖前先看改动说明。",
            gemini: "开源本地 runner v0.9 本周提交活跃，适合周末留出时间实测一下。",
            muse: "关注列表里有一期 12 分钟实操视频讲透了新接口，其余搬运内容直接跳过。",
          },
        },
        "zh-Hant": {
          schedule: "週一至週五 · 08:30",
          prompt: "整理過去 24 小時大型模型與開源工具重點更新，區分實測與傳聞，列出 3 項重點。",
          scope: "已附帶追蹤的創作者清單",
          scopeOff: "僅提示詞 —— 未附帶創作者清單",
          reports: {
            chatgpt: "可優先更新本機 CLI 修正延遲；社群轉傳但未驗證的跑分消息先略過。",
            claude: "常用建置套件在新版 SDK 調整了兩個設定欄位，升級套件前先檢查差異。",
            gemini: "開源本機 runner v0.9 這週提交穩定，值得留待週末動手實測。",
            muse: "追蹤清單裡有一支 12 分鐘實測影片講解新 API，其餘重複剪輯已先過濾。",
          },
        },
      },
    },
    decision: {
      builtin: false,
      contextOrder: [],
      defaults: { creators: false, holdings: false, watchlist: false },
      routes: {
        chatgpt: { en: "BYOK", "zh-Hans": "自带 Key", "zh-Hant": "自備 Key" },
        claude: { en: "MCP", "zh-Hans": "MCP", "zh-Hant": "MCP" },
        gemini: { en: "Vertex trial", "zh-Hans": "Vertex 试用", "zh-Hant": "Vertex 試用" },
        muse: { en: "MCP", "zh-Hans": "MCP", "zh-Hant": "MCP" },
      },
      copy: {
        en: {
          schedule: "On demand",
          prompt:
            "Two senior offers: profitable mid-stage SaaS vs. founding engineer at a pre-seed startup. Stress-test blind spots.",
          scope: "Prompt only — private vault stays sealed",
          scopeOff: "Prompt only — private vault stays sealed",
          reports: {
            chatgpt:
              "Model realistic 3-year cash vs. secondary liquidity instead of paper equity marks.",
            claude:
              "Ask the startup explicitly about runway, IP ownership, and vesting cliffs before signing.",
            gemini:
              "Clarify what career upside each role buys over 18 months if the product pivots.",
            muse: "Check whether founding autonomy actually fits your day-to-day energy and risk budget.",
          },
        },
        "zh-Hans": {
          schedule: "随时触发",
          prompt:
            "手上有两个机会：已盈利中型 SaaS 核心研发 vs 种子期创业团队早期工程。帮我挑刺并找盲区。",
          scope: "仅凭提示词 —— 私有资料库保持关闭",
          scopeOff: "仅凭提示词 —— 私有资料库保持关闭",
          reports: {
            chatgpt: "别只看账面期权倍数，先把未来三年现金总包和真实变现窗口摊开对比。",
            claude: "签字前先问清这几件事：账上现金流周期、知识产权归属和归属悬崖期。",
            gemini: "设想如果一年半后业务转向，两份履历分别能给你留下一张什么底牌。",
            muse: "衡量自己这阶段更需要从零带队的空间，还是少些内耗、节奏更稳的环境。",
          },
        },
        "zh-Hant": {
          schedule: "隨選執行",
          prompt:
            "兩個工作機會二選一：已獲利中型 SaaS 資深職缺 vs 種子輪新創早期工程師。幫我壓力測試盲點。",
          scope: "僅用提示詞 —— 私密資料庫保持關閉",
          scopeOff: "僅用提示詞 —— 私密資料庫保持關閉",
          reports: {
            chatgpt: "別只比對紙上股權倍數，先把三年實際現金總包與二級變現條件算清楚。",
            claude: "簽約前先逐條確認關鍵條款：公司現金跑道、智財權歸屬與股權歸屬門檻。",
            gemini: "假設 18 個月後產品轉向，先比較兩邊各自累積下來的職涯選擇權。",
            muse: "思考現階段真正能接受的風險與試錯成本，不要替自己粉飾不確定性。",
          },
        },
      },
    },
    creators: {
      builtin: false,
      contextOrder: ["creators"],
      defaults: { creators: true, holdings: false, watchlist: false },
      routes: {
        chatgpt: { en: "MCP · Work", "zh-Hans": "MCP · 后台", "zh-Hant": "MCP · 背景" },
        claude: { en: "MCP · Routine", "zh-Hans": "MCP · 定时", "zh-Hant": "MCP · 排程" },
        gemini: { en: "BYOK", "zh-Hans": "自带 Key", "zh-Hant": "自備 Key" },
        muse: { en: "MCP", "zh-Hans": "MCP", "zh-Hant": "MCP" },
      },
      copy: {
        en: {
          schedule: "Sundays · 10:00",
          prompt:
            "Summarize this week’s uploads across saved channels; skip clickbait and pull direct demos.",
          scope: "Creators list attached",
          scopeOff: "Prompt only — creators list unchecked",
          reports: {
            chatgpt:
              "2 of 6 uploads have concrete latency numbers; the rest recycle old announcement clips.",
            claude:
              "Notes where two hardware reviewers disagreed on battery life under local workloads.",
            gemini: "Groups clips into three short chapters with the exact tool links mentioned.",
            muse: "Queues just one 18-minute deep dive worth watching with coffee tonight.",
          },
        },
        "zh-Hans": {
          schedule: "每周日 · 10:00",
          prompt: "总结我关注的几个技术频道本周更新，过滤标题党，只留真正做了实测的内容。",
          scope: "已附带关注的频道列表",
          scopeOff: "仅提示词 —— 未附带关注频道",
          reports: {
            chatgpt: "本周 6 期视频里只有 2 期给了实测耗时，其余大多是重复拼凑旧新闻。",
            claude: "整理出两位评测博主在本地负载续航结论上的分歧，并附上各自测试前提。",
            gemini: "按专题归为三小节，直接贴出视频里提到的项目和工具直达链接。",
            muse: "挑出一期 18 分钟深度拆解留给今晚慢慢看，省下一小时刷时间线。",
          },
        },
        "zh-Hant": {
          schedule: "每週日 · 10:00",
          prompt: "整理追蹤清單內頻道這週的新片重點，過濾標題黨，只留下真正有實測的片段。",
          scope: "已附帶追蹤的創作者清單",
          scopeOff: "僅提示詞 —— 未附帶創作者清單",
          reports: {
            chatgpt: "這週 6 支影片裡只有 2 支附上真實延遲數據，其餘多為舊素材重新剪輯。",
            claude: "對比兩位硬體評測者在本地負載續航測試上的分歧，標出各自實驗條件。",
            gemini: "幫你收斂成三個短章節，直接附上影片中提到的工具與專案連結。",
            muse: "精選出 1 支 18 分鐘的深度拆解留給今晚慢慢看，其餘直接略過。",
          },
        },
      },
    },
    portfolio: {
      builtin: true,
      contextOrder: ["holdings", "watchlist"],
      defaults: { creators: false, holdings: true, watchlist: true },
      routes: {
        chatgpt: { en: "MCP · Work", "zh-Hans": "MCP · 后台", "zh-Hant": "MCP · 背景" },
        claude: { en: "MCP · Routine", "zh-Hans": "MCP · 定时", "zh-Hant": "MCP · 排程" },
        gemini: { en: "Vertex trial", "zh-Hans": "Vertex 试用", "zh-Hant": "Vertex 試用" },
        muse: { en: "MCP", "zh-Hans": "MCP", "zh-Hant": "MCP" },
      },
      copy: {
        en: {
          schedule: "Weekly optional check",
          prompt:
            "Synthetic Cedar holding value dipped vs. last snapshot. Separate price drop from share count changes.",
          scope: "Encrypted CSV + watchlist attached",
          scopeOff: "Encrypted holdings unchecked — private CSV stays sealed",
          reports: {
            chatgpt: "Share count unchanged; lower closing quote accounts for the snapshot dip.",
            claude: "Filings show no split or new issuance across the window—pure price move.",
            gemini:
              "Cedar trailed sector peers over the same 5 days, pointing to company specifics.",
            muse: "Cross-check upcoming earnings date against saved creator notes before reacting.",
          },
        },
        "zh-Hans": {
          schedule: "每周复盘（可选模块）",
          prompt:
            "示例持仓 Cedar 本期市值较上次快照回落，请拆解是股数变动还是股价原因，并核对同业。",
          scope: "已解锁本次任务的持仓快照与自选股",
          scopeOff: "未授权加密持仓 —— 私密 CSV 保留在本地保险库",
          reports: {
            chatgpt: "持股数量未变，市值下降纯粹源于收市报价回落，可再核对估值时间点。",
            claude: "核对快照区间的公司公告，无拆股或增发稀释，属于单纯的市场波动。",
            gemini: "Cedar 同期跑输板块均值，显示个股层面正在出现明显分化。",
            muse: "先翻一翻财报日历和已存观察笔记，不建议看单次快照就匆忙调仓。",
          },
        },
        "zh-Hant": {
          schedule: "每週檢視（可選模組）",
          prompt: "範例持股 Cedar 本期市值較上次快照回落，請拆解是股數異動或報價下跌，並對比同業。",
          scope: "已為本任務解鎖加密持股與追蹤清單",
          scopeOff: "未授權加密持股 —— 私密 CSV 將留在資料庫內",
          reports: {
            chatgpt: "持有股數並未變動，市值下降純粹由收盤報價走低引起。",
            claude: "核查期間公司申報紀錄，並無拆股或增發稀釋，屬於價格波動。",
            gemini: "Cedar 同期表現落後產業均值，顯示資金正出現個股分化。",
            muse: "先對照財報時間表與既有研究筆記，再評估是否需要調整部位。",
          },
        },
      },
    },
  };

  const agentOrder = ["chatgpt", "claude", "gemini", "muse"];
  const agentNames = { chatgpt: "ChatGPT", claude: "Claude", gemini: "Gemini", muse: "Muse" };
  const supported = Object.keys(copy);
  const select = document.querySelector("#language");
  const primary = document.querySelector("[data-workspace-primary]");
  const mirrors = [...document.querySelectorAll("[data-workspace-mirror]")];
  const textEls = [...document.querySelectorAll("[data-text]")];
  const labelEls = [...document.querySelectorAll("[data-label]")];
  const metaDesc = document.querySelector('meta[name="description"]');

  const tabs = [...document.querySelectorAll(".wb-tab[data-scenario]")];
  const wbPanel = document.querySelector("#wb-panel");
  const wbSchedule = document.querySelector("#wb-schedule");
  const wbBuiltinNote = document.querySelector("#wb-builtin-note");
  const wbPrompt = document.querySelector("#wb-prompt");
  const wbContextNone = document.querySelector("#wb-context-none");
  const wbContextControls = document.querySelector("#wb-context-controls");
  const wbScopeNote = document.querySelector("#wb-scope-note");
  const wbRun = document.querySelector("#wb-run");
  const wbPause = document.querySelector("#wb-pause");
  const wbCount = document.querySelector("#wb-count");
  const wbEmpty = document.querySelector("#wb-empty");
  const wbReports = document.querySelector("#wb-reports");
  const wbLiveNote = document.querySelector("#wb-live-note");

  const contextRows = {};
  const contextInputs = {};
  for (const key of ["holdings", "watchlist", "creators"]) {
    contextRows[key] = wbContextControls
      ? wbContextControls.querySelector(`[data-context-row="${key}"]`)
      : null;
    contextInputs[key] = document.querySelector(`input[name="ctx-${key}"]`);
  }

  const agentInputs = {};
  const reportCards = {};
  for (const id of agentOrder) {
    agentInputs[id] = document.querySelector(`input[name="agent-${id}"]`);
    reportCards[id] = document.querySelector(`.report-card[data-report-agent="${id}"]`);
  }

  let currentLang = "en";
  let currentScenario = "ai-brief";
  let isPaused = false;
  let simTimers = [];

  function normalizeLang(value) {
    if (!value) return null;
    const raw = String(value).trim().toLowerCase();
    if (raw === "zh-tw" || raw === "zh-hk" || raw === "zh-mo" || raw.startsWith("zh-hant")) {
      return "zh-Hant";
    }
    if (raw === "zh" || raw === "zh-cn" || raw === "zh-sg" || raw.startsWith("zh-hans")) {
      return "zh-Hans";
    }
    if (raw.startsWith("en")) return "en";
    return null;
  }

  function initialLanguage() {
    const query = new URL(location.href).searchParams.get("lang");
    const explicit = normalizeLang(query);
    if (explicit) return explicit;
    if (typeof navigator !== "undefined") {
      const candidates = [
        ...(Array.isArray(navigator.languages) ? navigator.languages : []),
        navigator.language,
      ];
      for (const candidate of candidates) {
        const matched = normalizeLang(candidate);
        if (matched) return matched;
      }
    }
    return "en";
  }

  function syncWorkspaceMirrors() {
    if (!primary) return;
    const href = primary.getAttribute("href");
    if (!href) return;
    for (const el of mirrors) {
      el.setAttribute("href", href);
    }
  }

  function clearSimTimers() {
    for (const id of simTimers) clearTimeout(id);
    simTimers = [];
  }

  function stageSync(action, value) {
    const stage = window.FolioStage;
    if (!stage || typeof stage[action] !== "function") return;
    stage[action](value);
  }

  function syncStageContext() {
    stageSync("setContext", {
      creators: Boolean(contextInputs.creators && contextInputs.creators.checked),
      holdings: Boolean(contextInputs.holdings && contextInputs.holdings.checked),
      watchlist: Boolean(contextInputs.watchlist && contextInputs.watchlist.checked),
    });
  }

  function updatePauseButton() {
    if (!wbPause) return;
    const dict = copy[currentLang] || copy.en;
    wbPause.textContent = isPaused ? dict.wbResumeBtn : dict.wbPauseBtn;
    wbPause.setAttribute("aria-pressed", String(isPaused));
    wbPause.setAttribute("aria-label", wbPause.textContent);
  }

  function renderWorkbench({ animate = false } = {}) {
    clearSimTimers();
    const dict = copy[currentLang] || copy.en;
    const sc = scenarios[currentScenario];
    const scCopy = sc.copy[currentLang] || sc.copy.en;

    if (wbSchedule) wbSchedule.textContent = scCopy.schedule;
    if (wbPrompt) wbPrompt.textContent = scCopy.prompt;
    if (wbBuiltinNote) wbBuiltinNote.hidden = !sc.builtin;

    const hasContextControls = sc.contextOrder.length > 0;
    if (wbContextNone) {
      wbContextNone.textContent = dict.wbNoContextLabel;
      wbContextNone.hidden = hasContextControls;
    }
    if (wbContextControls) wbContextControls.hidden = !hasContextControls;

    for (const key of ["holdings", "watchlist", "creators"]) {
      const row = contextRows[key];
      if (row) row.hidden = !sc.contextOrder.includes(key);
    }

    const activeAgents = agentOrder.filter((id) =>
      agentInputs[id] ? agentInputs[id].checked : true,
    );
    const holdingsOn =
      currentScenario !== "portfolio" ||
      !contextInputs.holdings ||
      Boolean(contextInputs.holdings.checked);
    const creatorsOn =
      !sc.contextOrder.includes("creators") ||
      !contextInputs.creators ||
      Boolean(contextInputs.creators.checked);

    if (wbScopeNote) {
      if (currentScenario === "portfolio") {
        wbScopeNote.textContent = holdingsOn ? scCopy.scope : scCopy.scopeOff;
      } else if (sc.contextOrder.includes("creators")) {
        wbScopeNote.textContent = creatorsOn ? scCopy.scope : scCopy.scopeOff;
      } else {
        wbScopeNote.textContent = scCopy.scope;
      }
    }

    if (wbCount) {
      wbCount.textContent = dict.wbCountTemplate
        .replace("{active}", String(activeAgents.length))
        .replace("{total}", String(agentOrder.length));
    }

    const blockedPortfolio = currentScenario === "portfolio" && !holdingsOn;
    const showEmpty = activeAgents.length === 0 || blockedPortfolio;
    if (wbRun) wbRun.disabled = showEmpty;

    if (wbEmpty) {
      wbEmpty.hidden = !showEmpty;
      if (blockedPortfolio) wbEmpty.textContent = dict.wbHoldingsPausedNote;
      else if (activeAgents.length === 0) wbEmpty.textContent = dict.wbNoAgents;
    }

    if (wbReports) {
      wbReports.hidden = showEmpty;
      wbReports.dataset.single = String(activeAgents.length === 1);
    }

    for (const id of agentOrder) {
      const card = reportCards[id];
      if (!card) continue;
      const enabled = activeAgents.includes(id);
      card.hidden = !enabled || showEmpty;
      const routeEl = card.querySelector("[data-report-route]");
      const statusEl = card.querySelector("[data-report-status]");
      const summaryEl = card.querySelector("[data-report-summary]");

      if (routeEl) routeEl.textContent = sc.routes[id][currentLang] || sc.routes[id].en;
      if (summaryEl) summaryEl.textContent = scCopy.reports[id];

      if (animate && enabled && !showEmpty) {
        card.dataset.state = "running";
        if (statusEl) {
          statusEl.textContent = dict.wbDispatching;
          statusEl.hidden = false;
        }
        if (summaryEl) summaryEl.hidden = true;
      } else {
        card.dataset.state = "done";
        if (statusEl) statusEl.hidden = true;
        if (summaryEl) summaryEl.hidden = false;
      }
    }

    if (wbLiveNote) {
      if (showEmpty) {
        wbLiveNote.textContent = "";
      } else if (activeAgents.length === 1) {
        wbLiveNote.textContent = dict.wbSingleLive.replace("{agent}", agentNames[activeAgents[0]]);
      } else {
        wbLiveNote.textContent = dict.wbDispatchedLive.replace(
          "{count}",
          String(activeAgents.length),
        );
      }
    }

    if (animate && !showEmpty) {
      activeAgents.forEach((id, idx) => {
        const t = setTimeout(
          () => {
            const card = reportCards[id];
            if (!card) return;
            card.dataset.state = "done";
            const statusEl = card.querySelector("[data-report-status]");
            const summaryEl = card.querySelector("[data-report-summary]");
            if (statusEl) statusEl.hidden = true;
            if (summaryEl) summaryEl.hidden = false;
          },
          240 + idx * 140,
        );
        simTimers.push(t);
      });
    }
  }

  function applyLanguage(code, syncUrl) {
    currentLang = supported.includes(code) ? code : "en";
    const dict = copy[currentLang];
    document.documentElement.lang = currentLang;
    document.title = dict.title;
    if (metaDesc) metaDesc.setAttribute("content", dict.description);
    if (select) select.value = currentLang;

    for (const el of textEls) {
      const key = el.dataset.text;
      if (key && dict[key]) el.textContent = dict[key];
    }

    for (const el of labelEls) {
      const key = el.dataset.label;
      if (!key) continue;
      if (key === "language") el.setAttribute("aria-label", dict.languageLabel);
      else if (key === "nav") el.setAttribute("aria-label", dict.navWorkflow);
      else if (key === "scenarioTabs") el.setAttribute("aria-label", dict.wbPromptLabel);
      else if (key === "policies") el.setAttribute("aria-label", dict.privacyPolicy);
      else if (key === "stageReplay") el.setAttribute("aria-label", dict.wbReplayBtn);
      else if (key === "stagePause") el.setAttribute("aria-label", dict.wbPauseBtn);
    }

    updatePauseButton();
    stageSync("setLanguage", currentLang);
    renderWorkbench();

    if (syncUrl && location.protocol.startsWith("http")) {
      const nextUrl = new URL(location.href);
      nextUrl.searchParams.set("lang", currentLang);
      history.replaceState(null, "", nextUrl);
    }
  }

  function selectScenario(id, moveFocus = false) {
    if (!Object.hasOwn(scenarios, id)) return;
    currentScenario = id;
    const sc = scenarios[id];

    for (const tab of tabs) {
      const selected = tab.dataset.scenario === id;
      tab.setAttribute("aria-selected", String(selected));
      tab.tabIndex = selected ? 0 : -1;
      if (selected && wbPanel) wbPanel.setAttribute("aria-labelledby", tab.id);
      if (selected && moveFocus && typeof tab.focus === "function") tab.focus();
    }

    for (const key of ["holdings", "watchlist", "creators"]) {
      if (contextInputs[key]) contextInputs[key].checked = Boolean(sc.defaults[key]);
    }

    stageSync("setScenario", id);
    syncStageContext();
    stageSync("replay");
    renderWorkbench({ animate: true });
  }

  for (const tab of tabs) {
    tab.addEventListener("click", () => selectScenario(tab.dataset.scenario));
    tab.addEventListener("keydown", (event) => {
      const i = tabs.indexOf(tab);
      if (event.key === "ArrowRight" || event.key === "ArrowDown") {
        event.preventDefault();
        selectScenario(tabs[(i + 1) % tabs.length].dataset.scenario, true);
      } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
        event.preventDefault();
        selectScenario(tabs[(i - 1 + tabs.length) % tabs.length].dataset.scenario, true);
      } else if (event.key === "Home") {
        event.preventDefault();
        selectScenario(tabs[0].dataset.scenario, true);
      } else if (event.key === "End") {
        event.preventDefault();
        selectScenario(tabs[tabs.length - 1].dataset.scenario, true);
      }
    });
  }

  for (const id of agentOrder) {
    if (agentInputs[id]) {
      agentInputs[id].addEventListener("change", () => {
        const agentMap = {};
        for (const key of agentOrder) {
          agentMap[key] = agentInputs[key] ? Boolean(agentInputs[key].checked) : true;
        }
        stageSync("setAgents", agentMap);
        renderWorkbench({ animate: false });
      });
    }
  }

  for (const key of ["holdings", "watchlist", "creators"]) {
    if (contextInputs[key]) {
      contextInputs[key].addEventListener("change", () => {
        syncStageContext();
        renderWorkbench({ animate: false });
      });
    }
  }

  if (wbRun) {
    wbRun.addEventListener("click", () => {
      if (isPaused) {
        isPaused = false;
        updatePauseButton();
        stageSync("setPaused", false);
      }
      stageSync("replay");
      renderWorkbench({ animate: true });
    });
  }

  if (wbPause) {
    wbPause.addEventListener("click", () => {
      isPaused = !isPaused;
      updatePauseButton();
      stageSync("setPaused", isPaused);
    });
  }

  if (select) {
    select.addEventListener("change", () => applyLanguage(select.value, true));
  }

  syncWorkspaceMirrors();
  applyLanguage(initialLanguage(), false);
  stageSync("setScenario", currentScenario);
  syncStageContext();

  window.FolioLanding = {
    setLanguage(lang) {
      applyLanguage(lang, false);
    },
    selectScenario(id) {
      selectScenario(id, false);
    },
    getState() {
      return { lang: currentLang, scenario: currentScenario, paused: isPaused };
    },
  };
})();
