/* Foliocrew's 4-agent encrypted telemetry scene. Geometry is projected directly
   from a compact 3D isometric space onto Canvas 2D so it runs smoothly without WebGL. */
(() => {
  "use strict";

  const stage = document.getElementById("flow-stage");
  if (!stage) return;
  const canvas = document.createElement("canvas");
  canvas.className = "flow-optics";
  canvas.setAttribute("aria-hidden", "true");
  stage.append(canvas);
  const ctx = typeof Path2D === "function" ? canvas.getContext("2d") : null;
  const lightMode = matchMedia("(prefers-color-scheme: light)");
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const finePointer = matchMedia("(pointer: fine)");

  const providerOrder = ["chatgpt", "claude", "gemini", "muse"];
  const providerMeta = {
    chatgpt: { name: "ChatGPT", route: "MCP v4 · WORK" },
    claude: { name: "Claude", route: "MCP v4 · ROUTINE" },
    gemini: { name: "Gemini", route: "TRIAL · VERTEX" },
    muse: { name: "Muse", route: "MCP v4 · BYOK" },
  };

  const labels = {
    en: {
      example: "Fictional holding",
      change: "Cedar moved lower",
      fullQuestion: "Why? Now What?",
      snapshot:
        "Cedar is a fictional holding. Its latest market value is lower than in the previous snapshot.",
      vaultTag: "VAULT // AES-256-GCM",
      routerTag: "ROUTER // MCP v4 + SCHEDULE",
      consoleTag: "TASK CONSOLE // 4 SIGNED",
      shieldTag: "PASSKEY PRF · CLOUD KMS",
      blades: { holdings: "HOLDINGS.CSV", watchlist: "WATCHLIST", youtube: "YOUTUBE" },
      chatgpt: {
        title: "Price impact",
        finding:
          "The share count is unchanged. A lower quote explains the fall in holding value; verifying quote timing.",
      },
      claude: {
        title: "Filing check",
        finding:
          "Issuer filings across the snapshot window show no split or dilution; the move is purely price-driven.",
      },
      gemini: {
        title: "Sector beta",
        finding:
          "Cedar lagged peer sector averages over the same window, pointing to company-specific dispersion.",
      },
      muse: {
        title: "News & signal",
        finding:
          "Compare company announcements and saved creator notes against the quote time before acting.",
      },
      single:
        "Only {agent} receives the brief. Its signed report returns to the original task with model attribution.",
    },
    "zh-Hans": {
      example: "虚构持仓",
      change: "Cedar 持仓市值回落",
      fullQuestion: "为什么跌？下一步呢？",
      snapshot: "Cedar 是一项虚构持仓。与上次快照相比，本次记录的持仓市值有所回落。",
      vaultTag: "保险库 // AES-256-GCM",
      routerTag: "路由矩阵 // MCP v4 + 定时",
      consoleTag: "任务台 // 4 份署名",
      shieldTag: "PASSKEY PRF · CLOUD KMS",
      blades: { holdings: "持仓.CSV", watchlist: "自选股", youtube: "YOUTUBE" },
      chatgpt: {
        title: "价格归因",
        finding: "持股数量未变，每股报价回落导致市值下降，建议复核报价时间戳。",
      },
      claude: {
        title: "公告核查",
        finding: "核查快照窗口内的公司公告与股本记录，排除拆股稀释，确认属于价格波动。",
      },
      gemini: {
        title: "同业对比",
        finding: "Cedar 跑输同期行业均值，呈现个股离散特征，建议关注相对强弱。",
      },
      muse: {
        title: "线索对照",
        finding: "先比对公司公告与关注的频道线索，再决定是否需要调仓操作。",
      },
      single: "仅 {agent} 接收该简报，署名报告连同模型与路由溯源归入原任务。",
    },
    "zh-Hant": {
      example: "虛構持倉",
      change: "Cedar 持倉市值回落",
      fullQuestion: "為什麼跌？下一步呢？",
      snapshot: "Cedar 是一項虛構持倉。與上次快照相比，本次記錄的持倉市值有所回落。",
      vaultTag: "保險庫 // AES-256-GCM",
      routerTag: "路由矩陣 // MCP v4 + 排程",
      consoleTag: "任務台 // 4 份署名",
      shieldTag: "PASSKEY PRF · CLOUD KMS",
      blades: { holdings: "持倉.CSV", watchlist: "自選股", youtube: "YOUTUBE" },
      chatgpt: {
        title: "價格歸因",
        finding: "持股數量未變，每股報價走低導致市值回落，建議核對報價時間戳記。",
      },
      claude: {
        title: "公告核查",
        finding: "查核快照期間的公司公告與申報紀錄，排除股數異動，確認屬價格波動。",
      },
      gemini: {
        title: "同業對照",
        finding: "Cedar 表現落後同期產業均值，顯示個股偏離特徵，建議留意相對走勢。",
      },
      muse: {
        title: "線索比對",
        finding: "先比對公司公告與追蹤頻道線索，再決定是否調整倉位。",
      },
      single: "僅 {agent} 接收該簡報，署名報告連同模型與路由溯源歸入原任務。",
    },
  };

  const studio = {
    en: {
      library: "Resource vault",
      desk: "Task console",
      context: "Authorized bundle includes encrypted holdings CSV, watchlist, and YouTube follows.",
      only: "Only selected slices leave the vault; unselected resources remain sealed.",
      none: "Holdings remain sealed in the local vault. Share the snapshot to start investigation.",
      unassigned: "No agent node is assigned. The Task console is idle.",
      scenes: [
        "Four autonomous compute pods—ChatGPT, Claude, Gemini, and Muse—pull one encrypted brief and deliver signed reports.",
        "The cryptographic vault opens to reveal modular encrypted Holdings CSV, Watchlist, and YouTube blades.",
        "The protocol router dispatches the brief across MCP v4, KMS BYOK, free Gemini trial, and scheduled routine lanes.",
        "Active agent compute pods evaluate holdings, filings, sector beta, and creator signals in parallel.",
        "All four signed report blades dock side by side on the Task console with model and route attribution.",
        "The vault locks under Passkey PRF and Cloud KMS perimeter shielding, deflecting external inspection.",
      ],
    },
    "zh-Hans": {
      library: "加密资源库",
      desk: "任务控制台",
      context: "已授权数据包包含加密持仓 CSV、自选股与 YouTube 关注列表。",
      only: "仅已勾选的数据分片离开保险库，其余资源继续保持密封隔离。",
      none: "持仓仍锁定在本地保险库中。需先授权持仓快照以启动分析。",
      unassigned: "尚未指派 Agent 节点，任务控制台处于待命状态。",
      scenes: [
        "ChatGPT、Claude、Gemini 与 Muse 四台自治计算节点领取同一份加密简报，并将署名报告送回控制台。",
        "加密保险库开启，展示持仓 CSV、自选股与 YouTube 三块模块化加密数据片。",
        "协议路由矩阵按 MCP v4、KMS 自带密钥、免费 Gemini 试用与定时触发通道分发任务。",
        "四位 Agent 节点并行分析持仓明细、公司公告、行业相对强弱与频道信号。",
        "四份附带模型与路由签名的报告片在任务控制台并排落位。",
        "保险库在 Passkey PRF 与 Cloud KMS 防护盾下闭锁，拦截外部探测并零明文落盘。",
      ],
    },
    "zh-Hant": {
      library: "加密資源庫",
      desk: "任務控制台",
      context: "已授權封包包含加密持倉 CSV、自選股與 YouTube 關注列表。",
      only: "僅已勾選的資料分片離開保險庫，其餘資源繼續保持密封隔離。",
      none: "持倉仍鎖定於本機保險庫中。需先授權持倉快照以啟動研究。",
      unassigned: "尚未指派 Agent 節點，任務控制台處於待機狀態。",
      scenes: [
        "ChatGPT、Claude、Gemini 與 Muse 四台自治運算節點領取同一份加密簡報，並將署名報告送回控制台。",
        "加密保險庫開啟，呈現持倉 CSV、自選股與 YouTube 三塊模組化加密資料片。",
        "協議路由矩陣依 MCP v4、KMS 自帶金鑰、免費 Gemini 試用與排程通道分派任務。",
        "四位 Agent 節點平行分析持倉明細、公司公告、產業相對強弱與頻道線索。",
        "四份附帶模型與路由簽章的報告片於任務控制台並排落位。",
        "保險庫在 Passkey PRF 與 Cloud KMS 防護盾下閉鎖，攔截外部探測並零明文落盤。",
      ],
    },
  };

  // [camX, camY, camZ, yaw, pitch, spanW, spanH]
  const shots = [
    [0.05, 1.05, 0.05, -0.34, 0.49, 12.6, 6.8], // 0: Overview
    [-3.15, 1.32, -0.22, -0.38, 0.36, 6.4, 4.7], // 1: Resources Vault
    [-0.18, 1.16, -0.85, -0.26, 0.52, 8.2, 5.2], // 2: Execution Routes / Router
    [0.12, 1.08, 0.28, -0.3, 0.48, 8.6, 5.2], // 3: 4 Agent Pods Working
    [2.78, 1.04, 0.36, -0.44, 0.51, 7.1, 4.35], // 4: Reports Console
    [-3.12, 1.34, -0.22, -0.26, 0.44, 6.5, 4.75], // 5: Zero-Trust Privacy Shield
  ];

  const vault = [-3.32, 0, -0.48];
  const router = [-0.28, 0, -1.78];
  const consolePos = [3.22, 0, 0.32];

  const chosen = {
    shared: true,
    watchlist: true,
    youtube: true,
    chatgpt: true,
    claude: true,
    gemini: true,
    muse: true,
  };

  const camera = shots[0].slice();
  const stillPhases = [0.58, 0.38, 0.48, 0.62, 0.92, 0.96];
  let active = 0;
  let language = "en";
  let paused = false;
  let visible = true;
  let frame = 0;
  let last = 0;
  let phase = 0.04;
  let drift = 0;
  let completedLoop = false;
  let cw = 1;
  let ch = 1;
  let ratio = 1;
  let scale = 1;
  let ca = 1;
  let sa = 0;
  let ce = 1;
  let se = 0;
  let light = lightMode.matches;
  let pointerX = 0;
  let pointerY = 0;
  let smoothPX = 0;
  let smoothPY = 0;

  const TAU = Math.PI * 2;
  const clamp = (x, min = 0, max = 1) => Math.max(min, Math.min(max, x));
  const mix = (a, b, t) => a + (b - a) * t;
  const wave = (x) => (1 - Math.cos(clamp(x) * Math.PI)) / 2;
  const tint = (c, a) => "rgba(" + c + "," + a + ")";

  const materials = {
    source: {
      accent: "96,165,250",
      top: "#6ea8fe",
      mid: "#2d5bb9",
      side: "#1a356e",
      shadow: "#0d1a38",
      paper: "#e0ecff",
      ink: "#1e3a6e",
      narrow: "#587ab5",
    },
    watchlist: {
      accent: "52,211,153",
      top: "#6ee7b7",
      mid: "#10b981",
      side: "#047857",
      shadow: "#064e3b",
      paper: "#d1fae5",
      ink: "#065f46",
      narrow: "#34d399",
    },
    coral: {
      accent: "251,113,133",
      top: "#fda4af",
      mid: "#e11d48",
      side: "#9f1239",
      shadow: "#4c0519",
      paper: "#ffe4e6",
      ink: "#881337",
      narrow: "#fb7185",
    },
    chatgpt: {
      accent: "52,211,153",
      top: "#e2e8f0",
      mid: "#64748b",
      side: "#334155",
      shadow: "#0f172a",
      paper: "#f8fafc",
      ink: "#0f172a",
      narrow: "#94a3b8",
      glow: "#10b981",
    },
    claude: {
      accent: "251,146,60",
      top: "#fdba74",
      mid: "#d97757",
      side: "#9a3412",
      shadow: "#431407",
      paper: "#fff7ed",
      ink: "#7c2d12",
      narrow: "#ea8f6e",
      glow: "#f97316",
    },
    gemini: {
      accent: "167,139,250",
      top: "#c4b5fd",
      mid: "#6366f1",
      side: "#3730a3",
      shadow: "#1e1b4b",
      paper: "#eef2ff",
      ink: "#312e81",
      narrow: "#818cf8",
      glow: "#8b5cf6",
    },
    muse: {
      accent: "56,189,248",
      top: "#7dd3fc",
      mid: "#0284c7",
      side: "#0369a1",
      shadow: "#0c2d48",
      paper: "#f0f9ff",
      ink: "#0c4a6e",
      narrow: "#38bdf8",
      glow: "#0ea5e9",
    },
    metal: {
      accent: "148,163,184",
      top: "#64748b",
      mid: "#334155",
      side: "#1e293b",
      shadow: "#0f172a",
      paper: "#e2e8f0",
      ink: "#0f172a",
      narrow: "#475569",
    },
    dark: {
      accent: "94,234,212",
      top: "#1e293b",
      mid: "#0f172a",
      side: "#090f1c",
      shadow: "#04070d",
      paper: "#cbd5e1",
      ink: "#0f172a",
      narrow: "#334155",
    },
    result: {
      accent: "94,234,212",
      top: "#99f6e4",
      mid: "#14b8a6",
      side: "#0f766e",
      shadow: "#134e4a",
      paper: "#f0fdfa",
      ink: "#115e59",
      narrow: "#5eead4",
    },
  };

  function project(x, y, z) {
    const dx = x - camera[0],
      dy = y - camera[1],
      dz = z - camera[2];
    const sideways = dx * ca + dz * sa,
      toward = dz * ca - dx * sa;
    const depth = toward * ce + dy * se;
    const size = scale / (1 - depth * 0.029);
    return [cw * 0.5 + sideways * size, ch * 0.52 + (toward * se - dy * ce) * size, depth];
  }
  function projectPoint(p) {
    return project(p[0], p[1], p[2]);
  }
  function screenPath(points, close = false) {
    ctx.beginPath();
    points.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
    if (close) ctx.closePath();
  }
  function face(points, fill, stroke, width = 0.75) {
    screenPath(points.map(projectPoint), true);
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill();
    }
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = width;
      ctx.stroke();
    }
  }
  function line(points, ink, width = 1) {
    screenPath(points.map(projectPoint));
    ctx.strokeStyle = ink;
    ctx.lineWidth = width;
    ctx.stroke();
  }
  function gradient(p, q, colors) {
    const g = ctx.createLinearGradient(p[0], p[1], q[0], q[1]);
    colors.forEach(([t, c]) => g.addColorStop(t, c));
    return g;
  }

  function footprint(x, z, w, d, r) {
    const a = w / 2,
      b = d / 2;
    return [
      [-a + r, -b],
      [a - r, -b],
      [a, -b + r],
      [a, b - r],
      [a - r, b],
      [-a + r, b],
      [-a, b - r],
      [-a, -b + r],
    ].map(([u, v]) => [x + u, z + v]);
  }

  function slab(x, y, z, w, d, h, m, style = "glass") {
    const f = footprint(x, z, w, d, Math.min(w, d) * 0.14),
      bottom = f.map(([u, v]) => [u, y, v]),
      top = f.map(([u, v]) => [u, y + h, v]);
    const sides = f
      .map((_, i) => {
        const j = (i + 1) % f.length;
        return {
          points: [bottom[i], bottom[j], top[j], top[i]],
          depth: (projectPoint(top[i])[2] + projectPoint(top[j])[2]) / 2,
        };
      })
      .sort((a, b) => a.depth - b.depth);
    for (const side of sides) {
      const a = projectPoint(side.points[0]),
        b = projectPoint(side.points[2]);
      const color =
        style === "paper"
          ? gradient(a, b, [
              [0, m.narrow],
              [1, m.paper],
            ])
          : gradient(a, b, [
              [0, m.shadow],
              [0.45, m.side],
              [0.85, m.mid],
              [1, m.top],
            ]);
      face(side.points, color, tint(m.accent, style === "paper" ? 0.28 : 0.42), 0.7);
    }
    const a = projectPoint(top[0]),
      b = projectPoint(top[4]);
    const topInk =
      style === "paper"
        ? gradient(a, b, [
            [0, m.paper],
            [0.72, m.paper],
            [1, m.narrow],
          ])
        : gradient(a, b, [
            [0, m.mid],
            [0.32, m.top],
            [0.62, m.mid],
            [0.92, m.side],
            [1, m.top],
          ]);
    face(top, topInk, tint(m.accent, 0.92), 1.0);
    if (style === "glass") {
      const inset = footprint(x, z, w * 0.89, d * 0.84, Math.min(w, d) * 0.1).map(([u, v]) => [
        u,
        y + h + 0.003,
        v,
      ]);
      face(inset, null, tint(m.accent, 0.45), 0.65);
    }
  }

  function shadow(x, z, w, d, strength = 0.45) {
    const center = project(x, 0.015, z),
      right = project(x + w, 0.015, z),
      far = project(x, 0.015, z + d);
    ctx.save();
    ctx.transform(
      right[0] - center[0],
      right[1] - center[1],
      far[0] - center[0],
      far[1] - center[1],
      center[0],
      center[1],
    );
    const g = ctx.createRadialGradient(0, 0, 0.04, 0, 0, 1);
    g.addColorStop(
      0,
      light ? "rgba(15,23,42," + strength * 0.38 + ")" : "rgba(2,6,18," + strength + ")",
    );
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.fillRect(-1, -1, 2, 2);
    ctx.restore();
  }

  function glowHalo(x, y, z, r, rgb, alpha = 0.35) {
    const center = project(x, y, z),
      right = project(x + r, y, z),
      far = project(x, y, z + r);
    ctx.save();
    ctx.transform(
      right[0] - center[0],
      right[1] - center[1],
      far[0] - center[0],
      far[1] - center[1],
      center[0],
      center[1],
    );
    const g = ctx.createRadialGradient(0, 0, 0.04, 0, 0, 1);
    g.addColorStop(0, tint(rgb, alpha));
    g.addColorStop(0.55, tint(rgb, alpha * 0.35));
    g.addColorStop(1, tint(rgb, 0));
    ctx.fillStyle = g;
    ctx.fillRect(-1, -1, 2, 2);
    ctx.restore();
  }

  function tube(a, b, ink, w = 0.055, shine = null) {
    const p = projectPoint(a),
      q = projectPoint(b);
    screenPath([p, q]);
    ctx.lineCap = "round";
    ctx.strokeStyle = ink;
    ctx.lineWidth = Math.max(0.7, w * scale);
    ctx.stroke();
    if (shine) {
      ctx.lineWidth = Math.max(0.55, w * scale * 0.28);
      ctx.strokeStyle = shine;
      ctx.stroke();
    }
  }

  function pearl(x, y, z, rx, ry, base, gleam, edge = "#1e293b") {
    const c = project(x, y, z),
      w = Math.max(0.1, rx * scale),
      h = Math.max(0.1, ry * scale);
    ctx.save();
    ctx.translate(c[0], c[1]);
    ctx.scale(w, h);
    const g = ctx.createRadialGradient(-0.31, -0.37, 0.02, 0.07, 0.13, 1.13);
    g.addColorStop(0, gleam);
    g.addColorStop(0.32, base);
    g.addColorStop(0.84, base);
    g.addColorStop(1, edge);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, 1, 0, TAU);
    ctx.fill();
    ctx.restore();
  }

  function onSurface(origin, right, down, w, h, draw) {
    const o = projectPoint(origin),
      r = projectPoint(right),
      d = projectPoint(down);
    ctx.save();
    ctx.transform(
      (r[0] - o[0]) / w,
      (r[1] - o[1]) / w,
      (d[0] - o[0]) / h,
      (d[1] - o[1]) / h,
      o[0],
      o[1],
    );
    draw();
    ctx.restore();
  }

  function rr(x, y, w, h, r, fill, stroke, strokeW = 1.5) {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill();
    }
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = strokeW;
      ctx.stroke();
    }
  }

  // Embedded first-party vector marks — zero external requests.
  const marks = ctx
    ? {
        chatgpt: new Path2D(
          "M9.94494 9.59163V8.13227C9.94494 8.00935 9.99105 7.91713 10.0985 7.85575L13.0327 6.16599C13.4321 5.93558 13.9083 5.8281 14.3998 5.8281C16.2432 5.8281 17.4108 7.25677 17.4108 8.77751C17.4108 8.885 17.4108 9.00792 17.3953 9.13083L14.3537 7.34884C14.1694 7.24135 13.985 7.24135 13.8007 7.34884L9.94494 9.59163ZM16.7963 15.2755V11.7883C16.7963 11.5732 16.704 11.4196 16.5197 11.3121L12.664 9.0693L13.9236 8.34725C14.0311 8.28587 14.1234 8.28587 14.2308 8.34725L17.165 10.037C18.0099 10.5287 18.5782 11.5732 18.5782 12.587C18.5782 13.7544 17.887 14.8298 16.7963 15.2753V15.2755ZM9.03861 12.2031L7.77896 11.4658C7.67146 11.4045 7.62535 11.3122 7.62535 11.1893V7.8098C7.62535 6.16613 8.88501 4.92176 10.5902 4.92176C11.2354 4.92176 11.8344 5.13689 12.3415 5.52089L9.31526 7.27218C9.13097 7.37968 9.03875 7.53328 9.03875 7.74841V12.2033L9.03861 12.2031ZM11.75 13.77L9.94494 12.7562V10.6056L11.75 9.59178L13.5549 10.6056V12.7562L11.75 13.77ZM12.9098 18.44C12.2645 18.44 11.6655 18.2249 11.1585 17.8409L14.1847 16.0896C14.369 15.9821 14.4612 15.8285 14.4612 15.6134V11.1585L15.7363 11.8958C15.8438 11.9572 15.8899 12.0494 15.8899 12.1723V15.5519C15.8899 17.1955 14.6148 18.44 12.9098 18.44ZM9.26901 15.0144L6.33486 13.3246C5.4899 12.833 4.92161 11.7885 4.92161 10.7746C4.92161 9.59177 5.62824 8.53183 6.71886 8.0863V11.5887C6.71886 11.8039 6.81109 11.9575 6.99538 12.065L10.8359 14.2923L9.57621 15.0144C9.46872 15.0758 9.37649 15.0758 9.26901 15.0144ZM9.10013 17.5337C7.36426 17.5337 6.08919 16.2279 6.08919 14.6149C6.08919 14.492 6.1046 14.3691 6.11988 14.2462L9.1461 15.9975C9.33039 16.105 9.51483 16.105 9.69912 15.9975L13.5549 13.7702V15.2295C13.5549 15.3524 13.5088 15.4446 13.4013 15.506L10.4671 17.1958C10.0677 17.4262 9.59148 17.5337 9.09999 17.5337H9.10013ZM12.9098 19.3616C14.7685 19.3616 16.32 18.0406 16.6735 16.2893C18.3939 15.8438 19.5 14.2308 19.5 12.5872C19.5 11.5118 19.0391 10.4673 18.2096 9.71454C18.2864 9.39192 18.3326 9.0693 18.3326 8.74682C18.3326 6.55014 16.5505 4.90634 14.4921 4.90634C14.0774 4.90634 13.6779 4.96772 13.2785 5.10605C12.5872 4.43011 11.6347 4 10.5902 4C8.7314 4 7.17996 5.32103 6.8265 7.07232C5.10605 7.51786 4 9.13083 4 10.7745C4 11.8498 4.4608 12.8944 5.29035 13.6471C5.21354 13.9697 5.16743 14.2923 5.16743 14.6148C5.16743 16.8114 6.94941 18.4552 9.00792 18.4552C9.42261 18.4552 9.82204 18.3939 10.2215 18.2556C10.9127 18.9315 11.8651 19.3616 12.9098 19.3616Z",
        ),
        gemini: new Path2D(
          "M50 4 C54 31 69 46 96 50 C69 54 54 69 50 96 C46 69 31 54 4 50 C31 46 46 31 50 4 Z",
        ),
        muse: new Path2D(
          "M24.6257 16.1214C28.2365 16.1214 30.8187 18.9408 30.8187 23.3643C30.8185 27.7868 30.1055 31.7765 28.9225 40.2466C28.0743 46.1813 26.62 55.2418 26.0132 59.0088C27.1782 56.7815 29.9074 51.5757 30.3914 50.5982C36.1081 39.061 42.0657 28.7544 43.7826 26.0254C46.0594 22.382 48.062 20.9229 51.1597 20.9229C52.7685 20.923 54.6826 21.7357 55.6315 22.819C56.9178 24.2895 57.1859 26.6602 57.1411 29.244C57.0738 33.2073 56.5599 39.5264 55.8553 46.5698C55.5416 49.7057 54.9365 56.1066 54.5288 60.4004C58.1883 53.8532 64.9609 41.8109 67.6921 37.6058C70.0727 33.9402 72.466 31.5797 75.6836 31.5796C78.4595 31.5796 81.8809 33.5416 81.6772 38.7573C81.3774 46.4556 80.2673 63.2232 79.7607 70.7479C83.1662 65.7913 87.6377 58.4543 89.3148 55.6966C91.0104 52.908 92.75 50.6542 95.3898 50.5778C98.0987 50.4995 99.913 52.341 99.9959 55.1839C100.078 58.0277 98.3835 61.2256 96.1344 64.856C93.6937 68.7957 90.9621 73.0123 87.6383 76.9491C84.3148 80.8856 81.2604 83.8782 76.5991 83.8786C72.4243 83.8786 69.4869 81.1043 69.283 76.0254C69.1768 73.364 69.6804 67.6405 70.0602 63.1673C70.5 57.9875 71.0315 52.9861 71.403 49.6786C67.7337 56.3979 60.0101 70.4676 56.5348 75.9603C53.1343 81.3339 51.4774 83.2269 47.8882 83.2275C44.2977 83.2275 42.7226 80.6416 42.6717 76.7497C42.6142 72.5285 45.7852 47.1821 46.8587 38.737C45.1183 42.4616 40.839 51.6056 38.1551 57.0435C35.5587 62.3055 31.204 71.3978 28.0436 76.6357C25.7668 80.4094 23.2092 83.2273 19.4173 83.2275C15.6252 83.2275 13.4847 80.6784 13.4847 76.5788C13.4847 72.4794 14.6716 65.6492 15.9465 57.1777C16.5839 53.0781 17.3108 48.6133 18.1315 43.8761C18.7324 40.448 19.7764 34.4169 20.4183 30.7129C17.502 35.2539 12.2536 43.4278 10.6567 45.8903C8.88113 48.6291 7.28747 50.626 4.64681 50.6266C1.7329 50.6266 0.000532901 48.3522 0 45.7113C0 43.0703 1.34323 41.0344 3.52376 37.4512C6.32403 32.8465 11.3578 26.57 14.1154 23.2747C17.3656 19.3912 20.6139 16.1219 24.6257 16.1214Z",
        ),
      }
    : null;

  function brandMark(id, x, y, width, ink = "#f8fafc") {
    if (!ctx) return;
    ctx.save();
    ctx.translate(x, y);
    if (id === "chatgpt") {
      ctx.scale(width / 15.5, width / 15.5);
      ctx.translate(-11.75, -11.68);
      ctx.fillStyle = ink;
      ctx.fill(marks.chatgpt);
    } else if (id === "claude") {
      const spokes = 12;
      ctx.strokeStyle = ink === "#f8fafc" || ink === "#ffffff" ? "#fb923c" : "#ea580c";
      ctx.lineCap = "round";
      for (let i = 0; i < spokes; i++) {
        const a = (i * TAU) / spokes + 0.12;
        const r1 = width * 0.14;
        const r2 = width * (i % 2 === 0 ? 0.5 : 0.37);
        ctx.lineWidth = Math.max(1.5, width * 0.095);
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * r1, Math.sin(a) * r1);
        ctx.lineTo(Math.cos(a) * r2, Math.sin(a) * r2);
        ctx.stroke();
      }
      ctx.fillStyle = ctx.strokeStyle;
      ctx.beginPath();
      ctx.arc(0, 0, width * 0.11, 0, TAU);
      ctx.fill();
    } else if (id === "gemini") {
      ctx.scale(width / 92, width / 92);
      ctx.translate(-50, -50);
      const gem = ctx.createLinearGradient(12, 12, 88, 88);
      gem.addColorStop(0, "#60a5fa");
      gem.addColorStop(0.55, "#818cf8");
      gem.addColorStop(1, "#c084fc");
      ctx.fillStyle = gem;
      ctx.fill(marks.gemini);
    } else {
      ctx.scale(width / 100, width / 100);
      ctx.translate(-50, -50);
      const blue = ctx.createLinearGradient(133, 109, 25, -12);
      blue.addColorStop(0.25, "#38bdf8");
      blue.addColorStop(0.7, "#0284c7");
      blue.addColorStop(1, "#0052cc");
      ctx.fillStyle = blue;
      ctx.fill(marks.muse);
    }
    ctx.restore();
  }

  // PCB optical trace routes on the floor
  const busSpecs = [
    {
      id: "vault-router",
      pts: [
        [vault[0] + 0.7, 0.02, vault[2] - 0.1],
        [-1.95, 0.02, -1.78],
        [router[0], 0.02, router[2]],
      ],
      rgb: "96,165,250",
      activeWhen: () => chosen.shared,
      phaseRange: [0.06, 0.25],
    },
    {
      id: "chatgpt",
      pts: [
        [router[0] + 0.35, 0.02, router[2] + 0.2],
        [0.42, 0.02, -1.35],
        [0.82, 0.02, -1.25],
        [2.0, 0.02, -0.35],
        [consolePos[0] - 0.6, 0.02, consolePos[2] - 0.35],
      ],
      rgb: materials.chatgpt.accent,
      activeWhen: () => chosen.shared && chosen.chatgpt,
      phaseRange: [0.22, 0.86],
    },
    {
      id: "claude",
      pts: [
        [router[0] + 0.15, 0.02, router[2] + 0.35],
        [-0.22, 0.02, -0.55],
        [-0.25, 0.02, 0.05],
        [1.55, 0.02, 0.25],
        [consolePos[0] - 0.8, 0.02, consolePos[2] - 0.1],
      ],
      rgb: materials.claude.accent,
      activeWhen: () => chosen.shared && chosen.claude,
      phaseRange: [0.25, 0.88],
    },
    {
      id: "gemini",
      pts: [
        [router[0] + 0.55, 0.02, router[2] + 0.12],
        [1.25, 0.02, -1.8],
        [2.02, 0.02, -1.62],
        [2.9, 0.02, -0.7],
        [consolePos[0] - 0.2, 0.02, consolePos[2] - 0.5],
      ],
      rgb: materials.gemini.accent,
      activeWhen: () => chosen.shared && chosen.gemini,
      phaseRange: [0.24, 0.87],
    },
    {
      id: "muse",
      pts: [
        [router[0] - 0.2, 0.02, router[2] + 0.4],
        [-1.15, 0.02, 0.4],
        [-1.18, 0.02, 1.55],
        [1.45, 0.02, 1.55],
        [consolePos[0] - 0.4, 0.02, consolePos[2] + 0.45],
      ],
      rgb: materials.muse.accent,
      activeWhen: () => chosen.shared && chosen.muse,
      phaseRange: [0.27, 0.9],
    },
  ];

  function pointAlong(pts, t) {
    const segs = [];
    let total = 0;
    for (let i = 1; i < pts.length; i++) {
      const len = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][2] - pts[i - 1][2]);
      segs.push({ a: pts[i - 1], b: pts[i], len });
      total += len;
    }
    let target = clamp(t) * total;
    for (const s of segs) {
      if (target <= s.len || s === segs[segs.length - 1]) {
        const u = s.len > 0 ? clamp(target / s.len) : 0;
        return [mix(s.a[0], s.b[0], u), mix(s.a[1], s.b[1], u), mix(s.a[2], s.b[2], u)];
      }
      target -= s.len;
    }
    return pts[pts.length - 1];
  }

  function stageFloor() {
    ctx.save();
    const center = project(0, 0, 0),
      rad = Math.max(cw, ch) * 0.58;
    const g = ctx.createRadialGradient(center[0], center[1], 0, center[0], center[1], rad);
    g.addColorStop(0, light ? "rgba(15,23,42,.15)" : "rgba(94,234,212,.22)");
    g.addColorStop(0.65, light ? "rgba(51,65,85,.08)" : "rgba(96,165,250,.11)");
    g.addColorStop(1, "rgba(30,41,59,0)");
    ctx.strokeStyle = g;
    ctx.lineWidth = 0.7;
    const segments = [];
    for (let j = -10; j <= 10; j++) {
      segments.push(
        [project(j * 0.78, 0, -7.2), project(j * 0.78, 0, 7.2)],
        [project(-8.2, 0, j * 0.78), project(8.2, 0, j * 0.78)],
      );
    }
    ctx.beginPath();
    for (const [a, b] of segments) {
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(b[0], b[1]);
    }
    ctx.stroke();

    // Radar range ring centered around the router matrix
    const ringPts = Array.from({ length: 49 }, (_, i) => {
      const a = (i * TAU) / 48;
      return project(router[0] + Math.cos(a) * 2.55, 0.01, router[2] + Math.sin(a) * 2.55);
    });
    screenPath(ringPts, true);
    ctx.setLineDash([4, 6]);
    ctx.strokeStyle = light ? "rgba(3,105,161,0.18)" : "rgba(94,234,212,0.16)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.setLineDash([]);

    // PCB Optical Bus traces & animated encrypted packets
    for (const bus of busSpecs) {
      const on = bus.activeWhen();
      const baseAlpha = on ? (light ? 0.35 : 0.42) : 0.1;
      line(bus.pts, tint(bus.rgb, baseAlpha), on ? 1.8 : 1.0);

      for (const p of bus.pts) {
        const sp = projectPoint(p);
        ctx.fillStyle = tint(bus.rgb, on ? 0.85 : 0.25);
        ctx.beginPath();
        ctx.arc(sp[0], sp[1], on ? 2.4 : 1.5, 0, TAU);
        ctx.fill();
      }

      if (on) {
        const [p0, p1] = bus.phaseRange;
        for (const offset of [0, 0.5]) {
          const cyc = ((phase - p0) / (p1 - p0) + offset) % 1;
          if (phase >= p0 && phase <= p1) {
            const pt = pointAlong(bus.pts, cyc);
            const sp = projectPoint(pt);
            const tail = pointAlong(bus.pts, Math.max(0, cyc - 0.075));
            const st = projectPoint(tail);
            const pg = ctx.createLinearGradient(st[0], st[1], sp[0], sp[1]);
            pg.addColorStop(0, tint(bus.rgb, 0));
            pg.addColorStop(1, tint(bus.rgb, 0.95));
            ctx.strokeStyle = pg;
            ctx.lineWidth = 3.2;
            ctx.beginPath();
            ctx.moveTo(st[0], st[1]);
            ctx.lineTo(sp[0], sp[1]);
            ctx.stroke();
            ctx.fillStyle = "#ffffff";
            ctx.beginPath();
            ctx.arc(sp[0], sp[1], 3.1, 0, TAU);
            ctx.fill();
          }
        }
      }
    }
    ctx.restore();
  }

  function sheet(x, y, z, w, h, kind, { tilt = 0.16, angle = 0, opacity = 1 } = {}) {
    const isYt = kind === "youtube",
      isHold = kind === "holdings",
      isWatch = kind === "watchlist",
      isReply = providerOrder.includes(kind);
    const m = isYt
      ? materials.coral
      : isHold
        ? materials.source
        : isWatch
          ? materials.watchlist
          : isReply
            ? materials[kind]
            : materials.dark;
    const u = [Math.cos(angle), 0, Math.sin(angle)],
      v = [Math.sin(angle) * Math.sin(tilt), Math.cos(tilt), -Math.cos(angle) * Math.sin(tilt)];
    const at = (i, j, depth = 0) => [
      x + (i - 0.5) * w * u[0] + (1 - j) * h * v[0],
      y + (1 - j) * h * v[1] + depth,
      z + (i - 0.5) * w * u[2] + (1 - j) * h * v[2] + depth * 0.2,
    ];
    const cut = isHold
      ? [
          [0, 0.14],
          [0.05, 0.08],
          [0.05, 0],
          [0.36, 0],
          [0.44, 0.1],
          [0.95, 0.1],
          [1, 0.16],
          [1, 0.95],
          [0.95, 1],
          [0.05, 1],
          [0, 0.95],
        ]
      : [
          [0, 0.08],
          [0.05, 0],
          [0.84, 0],
          [1, 0.18],
          [1, 0.95],
          [0.95, 1],
          [0.05, 1],
          [0, 0.95],
        ];
    const outline = cut.map(([i, j]) => at(i, j));
    ctx.save();
    ctx.globalAlpha *= opacity;
    face(
      outline.map(([a, b, c]) => [a + 0.022, b - 0.022, c - 0.018]),
      m.side,
      null,
    );
    const bladeFill =
      isYt || isHold || isWatch
        ? gradient(projectPoint(at(0, 0)), projectPoint(at(1, 1)), [
            [0, m.top],
            [0.72, m.mid],
            [1, m.side],
          ])
        : gradient(projectPoint(at(0, 0)), projectPoint(at(1, 1)), [
            [0, light ? "#ffffff" : "#111b2c"],
            [0.75, light ? "#f8fafc" : "#0b1320"],
            [1, light ? "#e2e8f0" : "#172337"],
          ]);
    face(outline, bladeFill, tint(m.accent, 0.95), 1.0);
    onSurface(at(0, 0), at(1, 0), at(0, 1), 180, 116, () => {
      if (isYt) {
        rr(48, 25, 82, 62, 13, "#be123c");
        ctx.fillStyle = "#fff1f2";
        screenPath(
          [
            [79, 39],
            [79, 73],
            [105, 56],
          ],
          true,
        );
        ctx.fill();
        if (!chosen.youtube) drawPadlock(148, 76, "#881337", "#ffe4e6");
      } else if (isWatch) {
        ctx.strokeStyle = "#ecfdf5";
        ctx.lineWidth = 6;
        ctx.lineJoin = "round";
        screenPath([
          [32, 74],
          [62, 54],
          [88, 63],
          [116, 36],
          [148, 44],
        ]);
        ctx.stroke();
        if (!chosen.watchlist) drawPadlock(148, 76, "#064e3b", "#d1fae5");
      } else if (isHold) {
        if (chosen.shared) {
          for (const [bx, by, bh] of [
            [45, 65, 22],
            [72, 50, 37],
            [99, 35, 52],
          ]) {
            rr(bx, by, 18, bh, 4, "#e0ecff");
          }
          ctx.fillStyle = "#e0ecff";
          ctx.font = "700 16px monospace";
          ctx.fillText("E2EE", 125, 42);
        } else {
          drawPadlock(90, 56, "#1e3a6e", "#e0ecff");
        }
      } else if (isReply) {
        brandMark(kind, 34, 34, kind === "chatgpt" ? 27 : 32, light ? "#0f172a" : "#ffffff");
        // Provider-distinct diagnostic graphic
        if (kind === "chatgpt") {
          ctx.strokeStyle = "#fb7185";
          ctx.lineWidth = 5;
          screenPath([
            [62, 30],
            [84, 28],
            [102, 42],
            [120, 39],
            [148, 56],
          ]);
          ctx.stroke();
          for (const bx of [64, 114]) {
            rr(bx, 72, 30, 5, 2, tint(m.accent, 0.85));
            rr(bx, 63, 30, 5, 2, tint(m.accent, 0.6));
          }
        } else if (kind === "claude") {
          rr(66, 26, 78, 52, 6, tint(m.accent, 0.14), tint(m.accent, 0.8), 2);
          ctx.strokeStyle = tint(m.accent, 0.9);
          ctx.lineWidth = 3.5;
          for (const ly of [40, 52, 64]) {
            screenPath([
              [78, ly],
              [132, ly],
            ]);
            ctx.stroke();
          }
        } else if (kind === "gemini") {
          for (const [bx, by, bh, col] of [
            [72, 50, 32, "#818cf8"],
            [98, 36, 46, "#a78bfa"],
            [124, 58, 24, "#fb7185"],
          ]) {
            rr(bx, by, 16, bh, 4, col);
          }
        } else {
          ctx.strokeStyle = "#38bdf8";
          ctx.lineWidth = 4.5;
          ctx.beginPath();
          ctx.arc(105, 55, 16, 0, TAU);
          ctx.stroke();
          screenPath([
            [117, 67],
            [138, 86],
          ]);
          ctx.stroke();
        }
        // Signature verification check badge
        ctx.fillStyle = "#10b981";
        ctx.beginPath();
        ctx.arc(154, 96, 9, 0, TAU);
        ctx.fill();
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 2.4;
        screenPath([
          [149, 96],
          [153, 100],
          [160, 92],
        ]);
        ctx.stroke();
      } else {
        // Task brief card
        ctx.strokeStyle = "#fb7185";
        ctx.lineWidth = 7;
        ctx.lineJoin = "round";
        screenPath([
          [24, 38],
          [54, 24],
          [82, 48],
          [106, 40],
          [148, 78],
        ]);
        ctx.stroke();
        screenPath([
          [126, 77],
          [149, 79],
          [148, 57],
        ]);
        ctx.stroke();
      }
    });
    ctx.restore();
  }

  function drawPadlock(cx, cy, bodyCol, keyCol) {
    ctx.strokeStyle = bodyCol;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(cx, cy - 2, 7.5, Math.PI, TAU);
    ctx.stroke();
    rr(cx - 12, cy - 2, 24, 18, 4, bodyCol);
    rr(cx - 2, cy + 3, 4, 8, 2, keyCol);
  }

  function drawVault(open) {
    const [x, , z] = vault,
      m = materials.metal,
      k = materials.dark;
    const w = 2.34,
      h = 2.7,
      d = 1.28,
      base = 0.2,
      front = z + d / 2;

    slab(x, 0.03, z, w + 0.08, d + 0.06, 0.16, k);
    slab(x, base, z, w, d, 0.14, m);
    slab(x, base + 0.13, z - d / 2 + 0.08, w, 0.16, h - 0.24, k);
    slab(x - w / 2 + 0.09, base + 0.12, z, 0.18, d, h - 0.23, m);
    slab(x + w / 2 - 0.09, base + 0.12, z, 0.18, d, h - 0.23, m);
    slab(x, base + 0.9, z, w - 0.24, d - 0.14, 0.08, k);
    slab(x, base + 1.68, z, w - 0.24, d - 0.14, 0.08, k);

    // Three modular encrypted resource blades inside the vault
    sheet(x, 0.44, front - 0.16, 1.46, 0.56, "youtube", { tilt: 0.15 });
    sheet(x, 1.19, front - 0.16, 1.46, 0.56, "watchlist", { tilt: 0.17 });
    sheet(x, 1.98, front - 0.17, 1.46, 0.62, "holdings", { tilt: 0.2 });

    slab(x, base + h - 0.13, z, w, d, 0.15, m);

    // Rotating cryptographic iris vault door
    const hinge = x - w / 2 + 0.02,
      ang = 0.02 + open * 1.98,
      cs = Math.cos(ang),
      sn = Math.sin(ang);
    const at = (u, y, n = 0) => [hinge + u * cs - n * sn, y, front + 0.08 + u * sn + n * cs];
    const wd = w - 0.055,
      lo = base + 0.08,
      hi = base + h - 0.04;
    const rect = (inset, n) => [
      at(inset, lo + inset, n),
      at(wd - inset, lo + inset, n),
      at(wd - inset, hi - inset, n),
      at(inset, hi - inset, n),
    ];
    const sides = [rect(0, 0.07), rect(0, -0.08)];
    for (let i = 0; i < 4; i++) {
      face(
        [sides[0][i], sides[0][(i + 1) % 4], sides[1][(i + 1) % 4], sides[1][i]],
        m.mid,
        tint(k.accent, 0.6),
        0.85,
      );
    }
    const facing = -sn * -sa + cs * ca,
      side = facing >= 0 ? 1 : -1;
    const outer = rect(0, 0.081 * side);
    face(
      outer,
      gradient(projectPoint(outer[2]), projectPoint(outer[0]), [
        [0, m.mid],
        [0.45, m.side],
        [1, m.shadow],
      ]),
      tint(k.accent, 0.85),
      1.4,
    );
    face(rect(0.14, 0.086 * side), null, tint(k.accent, 0.52), 1.0);

    // Cryptographic dial wheel
    const wheel = (a, r, n = 0.115 * side) =>
      at(wd * 0.5 + Math.cos(a) * r, base + 1.32 + Math.sin(a) * r, n);
    const ring = Array.from({ length: 41 }, (_, i) => wheel((i * TAU) / 40, 0.48));
    face(ring, "rgba(15,23,42,.82)", "#5eead4", Math.max(1.5, scale * 0.048));
    for (let j = 0; j < 6; j++) {
      const angle = (j * TAU) / 6 + open * 1.85;
      tube(wheel(angle, 0.08), wheel(angle, 0.45), "#5eead4", 0.036);
    }
    const hub = wheel(0, 0, 0.16 * side);
    pearl(...hub, 0.11, 0.11, "#0f766e", "#99f6e4", "#042f2e");

    // Zero-trust privacy perimeter shield when locked (Slide 5)
    if (active === 5 || open < 0.15) {
      const pulse = 0.55 + 0.45 * Math.sin(drift * 2.4);
      const shieldAlpha = active === 5 ? 0.72 * pulse : 0.25;
      const hex = Array.from({ length: 7 }, (_, i) => {
        const a = (i * TAU) / 6 + drift * 0.25;
        return project(x + Math.cos(a) * 1.48, base + 1.35 + Math.sin(a) * 1.48, front + 0.35);
      });
      screenPath(hex, true);
      ctx.strokeStyle = tint("45,212,191", shieldAlpha);
      ctx.lineWidth = 1.8;
      ctx.stroke();

      if (active === 5) {
        // Deflected external probe rays bouncing off the zero-trust boundary
        for (const offset of [-0.55, 0.55]) {
          const p0 = project(x - 2.3, base + 1.35 + offset, front + 1.15);
          const p1 = project(x - 1.25, base + 1.35 + offset * 0.5, front + 0.45);
          const p2 = project(x - 1.9, base + 1.8 + offset * 1.2, front + 0.9);
          ctx.strokeStyle = tint("251,113,133", 0.65);
          ctx.setLineDash([4, 4]);
          ctx.lineWidth = 1.4;
          screenPath([p0, p1, p2]);
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }
    }
  }

  function drawRouter() {
    const [x, , z] = router,
      k = materials.dark,
      m = materials.metal;
    slab(x, 0.03, z, 1.66, 1.0, 0.14, k);
    slab(x, 0.18, z, 0.24, 0.24, 0.92, m);
    sheet(x, 0.94, z, 1.72, 1.12, "task", { tilt: 0.14, angle: -0.02 });

    // Orbiting cron / schedule arc ring around router spire
    const ry = 2.28;
    const pts = Array.from({ length: 33 }, (_, i) => {
      const a = (i * TAU) / 32 + drift * 0.6;
      return project(x + Math.cos(a) * 0.72, ry, z + Math.sin(a) * 0.42);
    });
    screenPath(pts.slice(0, 22));
    ctx.strokeStyle = tint("52,211,153", active === 2 ? 0.85 : 0.42);
    ctx.lineWidth = 1.8;
    ctx.stroke();
    pearl(x, ry, z, 0.08, 0.08, "#34d399", "#ffffff", "#064e3b");
  }

  function drawConsole() {
    const [x, , z] = consolePos,
      k = materials.dark,
      m = materials.metal;
    for (const dx of [-1.25, 1.25]) {
      for (const dz of [-0.62, 0.62]) slab(x + dx, 0.03, z + dz, 0.12, 0.12, 0.94, k);
    }
    slab(x, 0.92, z, 3.05, 1.88, 0.14, k);
    slab(x, 1.07, z, 2.86, 1.68, 0.04, m);

    // Four illuminated docking bays on the Task Console
    const slots = [
      { id: "chatgpt", dx: -0.96, dz: -0.34 },
      { id: "claude", dx: -0.32, dz: 0.36 },
      { id: "gemini", dx: 0.34, dz: -0.34 },
      { id: "muse", dx: 0.98, dz: 0.36 },
    ];
    for (const s of slots) {
      const on = chosen.shared && chosen[s.id];
      const mat = materials[s.id];
      const bay = footprint(x + s.dx, z + s.dz, 0.82, 0.62, 0.07).map(([u, v]) => [u, 1.116, v]);
      face(
        bay,
        on ? tint(mat.accent, light ? 0.18 : 0.14) : tint("100,116,139", 0.08),
        tint(mat.accent, on ? 0.78 : 0.25),
        1.0,
      );
    }
  }

  const cast = {
    chatgpt: {
      home: [0.65, -1.25],
      pick: [0.22, -1.32],
      consult: [-1.58, -0.58],
      work: [0.62, -1.24],
      deliver: [1.92, -0.68],
      land: [consolePos[0] - 0.96, consolePos[2] - 0.34],
      offset: 0,
    },
    claude: {
      home: [-0.42, 0.15],
      pick: [-0.58, -0.52],
      consult: [-1.85, 0.35],
      work: [-0.38, 0.18],
      deliver: [1.58, 0.34],
      land: [consolePos[0] - 0.32, consolePos[2] + 0.36],
      offset: 0.015,
    },
    gemini: {
      home: [2.32, -1.78],
      pick: [1.28, -1.85],
      consult: [-1.18, -1.36],
      work: [2.28, -1.75],
      deliver: [2.85, -0.95],
      land: [consolePos[0] + 0.34, consolePos[2] - 0.34],
      offset: 0.03,
    },
    muse: {
      home: [-1.24, 1.62],
      pick: [-1.42, 0.48],
      consult: [-3.55, 1.28],
      work: [-1.2, 1.58],
      deliver: [2.35, 1.38],
      land: [consolePos[0] + 0.98, consolePos[2] + 0.36],
      offset: 0.045,
    },
  };

  function actorState(id) {
    const a = cast[id],
      t = phase - a.offset,
      on = chosen[id] && chosen.shared;
    const route = [
      [0, a.home],
      [0.04, a.home],
      [0.16, a.pick],
      [0.22, a.pick],
      [0.37, a.consult],
      [0.45, a.consult],
      [0.57, a.work],
      [0.69, a.work],
      [0.81, a.deliver],
      [0.87, a.deliver],
      [0.975, a.home],
      [1, a.home],
    ];
    let point = a.home,
      speed = 0,
      dir = 0;
    if (on && t >= 0) {
      for (let i = 1; i < route.length; i++) {
        if (t > route[i][0]) continue;
        const [start, p] = route[i - 1],
          [end, q] = route[i],
          u = clamp((t - start) / (end - start)),
          e = wave(u);
        point = [mix(p[0], q[0], e), mix(p[1], q[1], e)];
        speed = Math.min(1, Math.hypot(q[0] - p[0], q[1] - p[1])) * Math.sin(u * Math.PI);
        dir = Math.sign(q[0] - p[0]) * speed;
        break;
      }
    }
    return { id, a, on, t, x: point[0], z: point[1], speed, dir };
  }

  function drawPod(actor) {
    const { id, a, t, on, x, z, dir } = actor;
    const m = materials[id];
    const bob = on ? Math.sin(drift * 2.4 + a.offset * 40) * 0.055 : -0.08;
    const working = on && t >= 0.45 && t <= 0.72;
    const yBase = 0.62 + bob;

    // Ground thruster halo
    glowHalo(x, 0.02, z, on ? 0.65 : 0.4, m.accent, on ? 0.34 : 0.12);

    ctx.save();
    if (!on) ctx.globalAlpha *= 0.4;

    // Lower stabilizer fin & chassis
    slab(x, yBase - 0.14, z, 0.62, 0.5, 0.14, materials.dark);
    slab(x, yBase, z, 0.82, 0.68, 0.56, m);

    // Orbiting holographic compute ring when working
    if (working) {
      const ringPts = Array.from({ length: 29 }, (_, i) => {
        const ang = (i * TAU) / 28 + drift * 2.6;
        return project(
          x + Math.cos(ang) * 0.68,
          yBase + 0.3 + Math.sin(ang * 2) * 0.06,
          z + Math.sin(ang) * 0.68,
        );
      });
      screenPath(ringPts, true);
      ctx.strokeStyle = tint(m.accent, 0.85);
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }

    // Front visor faceplate with embedded provider mark
    const headCenter = project(x + dir * 0.04, yBase + 0.72, z + 0.04);
    const pw = 0.48 * scale,
      ph = 0.34 * scale;
    ctx.save();
    ctx.translate(headCenter[0], headCenter[1]);
    ctx.scale(pw / 50, ph / 34);
    const shell = ctx.createLinearGradient(-46, -34, 46, 34);
    shell.addColorStop(0, m.top);
    shell.addColorStop(0.55, m.mid);
    shell.addColorStop(1, m.shadow);
    rr(-50, -34, 100, 68, 22, shell, tint(m.accent, 0.95), 2.2);
    rr(-41, -26, 82, 52, 16, "#090f1a", tint(m.accent, 0.55), 1.4);
    ctx.scale(1, pw / 50 / (ph / 34));
    brandMark(id, 0, 0, id === "chatgpt" ? 38 : id === "claude" ? 36 : 48, "#ffffff");
    ctx.restore();

    // Carrying task brief -> authorized slices -> signed report blade
    if (on && t >= 0.14 && t < 0.855) {
      const take = wave((t - 0.14) / 0.06);
      const hold = [x + 0.48, yBase + 0.42, z + 0.34];
      const carrying = [
        mix(router[0], hold[0], take),
        mix(1.22, hold[1], take),
        mix(router[2] + 0.1, hold[2], take),
      ];
      const read = wave((t - 0.38) / 0.07);
      const signed = clamp((t - 0.62) / 0.055);
      const report = signed > 0.5;
      const size = mix(0.84, 0.62, take);

      if (read > 0 && !report) {
        const shelf = [vault[0], vault[2] + 0.46];
        sheet(
          mix(shelf[0], carrying[0] - 0.08, read),
          mix(1.98, carrying[1] + 0.1, read),
          mix(shelf[1], carrying[2] - 0.05, read),
          size * 0.88,
          0.38,
          "holdings",
          { tilt: 0.2, opacity: read },
        );
        if (chosen.watchlist) {
          sheet(
            mix(shelf[0], carrying[0], read),
            mix(1.19, carrying[1] + 0.12, read),
            mix(shelf[1], carrying[2] - 0.03, read),
            size * 0.76,
            0.34,
            "watchlist",
            { tilt: 0.2, opacity: read },
          );
        }
        if (chosen.youtube) {
          sheet(
            mix(shelf[0], carrying[0] + 0.09, read),
            mix(0.44, carrying[1] + 0.14, read),
            mix(shelf[1], carrying[2] - 0.01, read),
            size * 0.72,
            0.32,
            "youtube",
            { tilt: 0.2, opacity: read },
          );
        }
      }
      const land = wave((t - 0.81) / 0.045);
      const px = mix(carrying[0], a.land[0], land),
        py = mix(carrying[1], 1.135, land),
        pz = mix(carrying[2], a.land[1], land);
      sheet(px, py, pz, mix(size, 0.76, land), mix(0.48, 0.56, land), report ? id : "task", {
        tilt: mix(0.14, 1.38, land),
        angle: mix(-0.1, 0.04, land),
      });
    }
    ctx.restore();
  }

  function consoleReport(id) {
    const a = cast[id],
      t = phase - a.offset;
    const show = chosen.shared && chosen[id] && (t >= 0.855 || (completedLoop && t < 0.12));
    if (!show) return;
    const alpha = t >= 0.855 ? 1 : 1 - wave((t - 0.075) / 0.045);
    sheet(a.land[0], 1.135, a.land[1], 0.76, 0.56, id, {
      tilt: 1.38,
      angle: 0.04,
      opacity: alpha,
    });
  }

  function drawHudPill(wx, wy, wz, text, rgb) {
    const p = project(wx, wy, wz);
    if (p[0] < 30 || p[0] > cw - 30 || p[1] < 24 || p[1] > ch - 24) return;
    ctx.save();
    ctx.font = '600 10px "JetBrains Mono", "SF Mono", ui-monospace, Menlo, monospace';
    const w = ctx.measureText(text).width + 18;
    const x = Math.round(p[0] - w / 2),
      y = Math.round(p[1] - 11);
    rr(x, y, w, 22, 6, light ? "rgba(255,255,255,0.88)" : "rgba(7,12,22,0.86)", tint(rgb, 0.72), 1);
    ctx.fillStyle = light ? "#0f172a" : "#e2e8f0";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, p[0], p[1] + 0.5);
    ctx.restore();
  }

  function drawHudOverlay() {
    const l = labels[language];
    if (active === 1) {
      drawHudPill(vault[0], 3.18, vault[2], l.vaultTag, "96,165,250");
    } else if (active === 2) {
      drawHudPill(router[0], 2.7, router[2], l.routerTag, "52,211,153");
    } else if (active === 3) {
      for (const id of providerOrder) {
        if (!chosen[id]) continue;
        const st = actorState(id);
        drawHudPill(
          st.x,
          1.98,
          st.z,
          providerMeta[id].name.toUpperCase() + " · " + providerMeta[id].route.split(" · ")[1],
          materials[id].accent,
        );
      }
    } else if (active === 4) {
      drawHudPill(consolePos[0], 1.98, consolePos[2], l.consoleTag, "192,132,252");
    } else if (active === 5) {
      drawHudPill(vault[0], 3.22, vault[2], l.shieldTag, "45,212,191");
    }

    // Subtle corner telemetry watermark positioned above the vertical fade mask
    const count = providerOrder.filter((id) => chosen[id]).length;
    const status =
      "SYS // " +
      count +
      "/4 NODES · " +
      (chosen.shared ? "E2EE UNLOCKED" : "VAULT SEALED") +
      " · MCP v4";
    ctx.save();
    ctx.font = '500 10px "JetBrains Mono", "SF Mono", ui-monospace, Menlo, monospace';
    ctx.textAlign = "right";
    ctx.textBaseline = "bottom";
    ctx.fillStyle = light ? "rgba(51,65,85,0.78)" : "rgba(148,163,184,0.74)";
    const statusY = Math.round(ch * 0.85);
    ctx.fillText(status, cw - 24, statusY);
    ctx.restore();
  }

  function render() {
    if (!ctx || cw < 5 || ch < 5) return;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, cw, ch);
    ca = Math.cos(camera[3] + smoothPX * 0.028);
    sa = Math.sin(camera[3] + smoothPX * 0.028);
    ce = Math.cos(camera[4] + smoothPY * 0.018);
    se = Math.sin(camera[4] + smoothPY * 0.018);
    scale = Math.min(cw / camera[5], ch / camera[6]);
    ctx.lineJoin = "round";
    ctx.lineCap = "round";

    stageFloor();
    const actors = providerOrder.map(actorState);
    const open =
      active === 5
        ? 0.02
        : active === 1 && chosen.shared
          ? 0.94
          : chosen.shared && providerOrder.some((id) => chosen[id])
            ? wave((phase - 0.08) / 0.18) * (1 - wave((phase - 0.7) / 0.22))
            : 0.06;

    shadow(vault[0], vault[2], 1.78, 1.28, 0.55);
    shadow(router[0], router[2], 1.15, 0.72, 0.42);
    shadow(consolePos[0], consolePos[2], 2.05, 1.38, 0.5);
    for (const a of actors) shadow(a.x, a.z, 0.62, 0.46, 0.45);

    const objects = [
      { p: [vault[0], 1.05, vault[2]], draw: () => drawVault(open) },
      { p: [router[0], 0.92, router[2]], draw: drawRouter },
      {
        p: [consolePos[0], 0.72, consolePos[2]],
        draw: () => {
          drawConsole();
          for (const id of providerOrder) consoleReport(id);
        },
      },
      ...actors.map((a) => ({ p: [a.x, 0.82, a.z], draw: () => drawPod(a) })),
    ];
    objects.sort((a, b) => projectPoint(a.p)[2] - projectPoint(b.p)[2]).forEach((o) => o.draw());
    drawHudOverlay();
  }

  function tick(now) {
    frame = 0;
    if (paused || !visible || document.hidden || reduceMotion.matches) return;
    if (last && now - last < 24) {
      frame = requestAnimationFrame(tick);
      return;
    }
    const dt = last ? Math.min((now - last) / 1000, 0.1) : 0;
    last = now;
    drift += dt;
    const next = phase + dt / 9.2;
    if (next >= 1) completedLoop = true;
    phase = next % 1;
    const target = shots[active],
      amount = 1 - Math.exp(-dt * 4.8);
    for (let i = 0; i < camera.length; i++) {
      camera[i] = mix(
        camera[i],
        target[i] + (i === 3 ? 0.014 * Math.sin(drift * 0.52) : 0),
        amount,
      );
    }
    smoothPX = mix(smoothPX, pointerX, 1 - Math.exp(-dt * 5.0));
    smoothPY = mix(smoothPY, pointerY, 1 - Math.exp(-dt * 5.0));
    render();
    frame = requestAnimationFrame(tick);
  }

  function isStageVisible() {
    if (typeof stage.getBoundingClientRect !== "function") return true;
    const rect = stage.getBoundingClientRect();
    return (
      rect.width > 4 &&
      rect.height > 4 &&
      rect.bottom > 0 &&
      rect.right > 0 &&
      rect.top < innerHeight &&
      rect.left < innerWidth
    );
  }

  function animate() {
    cancelAnimationFrame(frame);
    last = 0;
    frame = 0;
    if (!visible && isStageVisible()) visible = true;
    render();
    if (ctx && visible && !paused && !reduceMotion.matches && !document.hidden)
      frame = requestAnimationFrame(tick);
  }

  function resize() {
    const rect = stage.getBoundingClientRect();
    cw = Math.max(1, rect.width);
    ch = Math.max(1, rect.height);
    ratio = Math.min(devicePixelRatio || 1, 1.75);
    canvas.width = Math.round(cw * ratio);
    canvas.height = Math.round(ch * ratio);
    visible = isStageVisible();
    if (!frame) animate();
    else render();
  }

  function describe() {
    const w = studio[language],
      l = labels[language];
    const agents = providerOrder.filter((id) => chosen[id]);
    const reports = agents.map((id) => providerMeta[id].name + " — " + l[id].finding);
    let text;
    if (!chosen.shared) text = w.none;
    else if (!agents.length) text = w.unassigned;
    else {
      const instruction =
        agents.length === 1
          ? l.single.replace("{agent}", providerMeta[agents[0]].name)
          : w.scenes[active];
      const findings = active === 4 || agents.length === 1 ? reports : [];
      text = [
        l.snapshot,
        l.fullQuestion,
        instruction,
        ...findings,
        chosen.youtube || chosen.watchlist ? w.context : w.only,
      ].join(" ");
    }
    stage.setAttribute("aria-label", text);
    if (!ctx) {
      const fallback = document.createElement("div");
      fallback.className = "flow-fallback";
      const signed = agents.map((id) => providerMeta[id].name + " · " + l[id].title);
      const items =
        chosen.shared && agents.length
          ? [
              l.example + " · " + l.change,
              l.fullQuestion,
              active === 4
                ? signed.join(" / ")
                : agents.map((id) => providerMeta[id].name).join(" + ") + " → " + w.desk,
            ]
          : [w.library, text];
      for (const item of items) {
        const el = document.createElement("span");
        el.textContent = item;
        fallback.append(el);
      }
      stage.replaceChildren(fallback);
    }
  }

  stage.setAttribute("role", "img");
  window.FolioFlow = {
    show(index) {
      if (!Number.isInteger(index) || index < 0 || index >= shots.length || index === active)
        return;
      active = index;
      if (paused || reduceMotion.matches) {
        camera.splice(0, camera.length, ...shots[active]);
        phase = stillPhases[active];
      }
      describe();
      animate();
    },
    setPaused(value) {
      if (paused === Boolean(value)) return;
      paused = Boolean(value);
      animate();
    },
    setLanguage(value) {
      if (!Object.hasOwn(studio, value)) return;
      language = value;
      describe();
      render();
    },
    setRecipients(values = {}) {
      for (const key of Object.keys(chosen))
        if (typeof values[key] === "boolean") chosen[key] = values[key];
      describe();
      render();
    },
  };

  if (ctx) {
    new ResizeObserver(resize).observe(stage);
    new IntersectionObserver((entries) => {
      const latest = entries[entries.length - 1];
      visible = latest ? Boolean(latest.isIntersecting) || isStageVisible() : isStageVisible();
      animate();
    }).observe(stage);
    lightMode.addEventListener("change", () => {
      light = lightMode.matches;
      render();
    });
    reduceMotion.addEventListener("change", () => {
      if (reduceMotion.matches) {
        camera.splice(0, camera.length, ...shots[active]);
        phase = stillPhases[active];
        smoothPX = 0;
        smoothPY = 0;
      }
      animate();
    });
    if (finePointer.matches) {
      window.addEventListener(
        "pointermove",
        (e) => {
          if (reduceMotion.matches || paused) return;
          pointerX = (e.clientX / Math.max(1, innerWidth) - 0.5) * 2;
          pointerY = (e.clientY / Math.max(1, innerHeight) - 0.5) * 2;
        },
        { passive: true },
      );
    }
    document.addEventListener("visibilitychange", animate);
    window.addEventListener("pageshow", animate);
    if (reduceMotion.matches) phase = stillPhases[0];
    resize();
    animate();
  }
  describe();
})();
