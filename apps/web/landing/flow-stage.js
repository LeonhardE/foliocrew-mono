/* Foliocrew's 2.5D studio flow stage. Projects clean ceramic/paper geometry onto Canvas 2D
   without WebGL or remote assets, showing prompt + optional vault slices dispatched to
   selected user-owned agents and returned as signed reports. */
(() => {
  "use strict";

  const stage = document.getElementById("flow-stage");
  if (!stage) return;

  const canvas = document.createElement("canvas");
  canvas.className = "flow-canvas";
  canvas.setAttribute("aria-hidden", "true");
  stage.append(canvas);

  const ctx = typeof Path2D === "function" ? canvas.getContext("2d") : null;
  const darkMedia =
    typeof matchMedia === "function"
      ? matchMedia("(prefers-color-scheme: dark)")
      : { matches: false, addEventListener() {} };
  const reduceMotion =
    typeof matchMedia === "function"
      ? matchMedia("(prefers-reduced-motion: reduce)")
      : { matches: false, addEventListener() {} };
  const finePointer =
    typeof matchMedia === "function" ? matchMedia("(pointer: fine)") : { matches: false };

  const providerOrder = ["chatgpt", "claude", "gemini", "muse"];
  const providerInfo = {
    chatgpt: {
      name: "ChatGPT",
      color: "#108a65",
      tint: "16,138,101",
      top: "#e6f5ef",
      darkTop: "#1b302a",
    },
    claude: {
      name: "Claude",
      color: "#c75b39",
      tint: "199,91,57",
      top: "#fbefe9",
      darkTop: "#33221d",
    },
    gemini: {
      name: "Gemini",
      color: "#4f5bd5",
      tint: "79,91,213",
      top: "#eef0fc",
      darkTop: "#22253a",
    },
    muse: {
      name: "Muse",
      color: "#0284c7",
      tint: "2,132,199",
      top: "#e8f5fc",
      darkTop: "#1a2b38",
    },
  };

  const contextMeta = {
    creators: { color: "#d97706", paper: "#fef3c7" },
    holdings: { color: "#2855c5", paper: "#dbeafe" },
    watchlist: { color: "#0d9488", paper: "#ccfbf1" },
  };

  const stageCopy = {
    en: {
      task: "Task",
      reports: "Signed reports",
      vaultClosed: "Vault · sealed",
      vaultOpen: "Vault · task scope",
      promptOnly: "Prompt only",
      idle: "Select an agent below",
      ariaPrefix: "Interactive diagram:",
      ariaDispatched: "dispatched to",
      ariaWithContext: "with scoped context",
      ariaPromptOnly: "from prompt only",
      ariaReports: "returning signed reports.",
    },
    "zh-Hans": {
      task: "任务指令",
      reports: "署名报告",
      vaultClosed: "资料库 · 未授权",
      vaultOpen: "资料库 · 按任务授权",
      promptOnly: "仅提示词",
      idle: "请在下方启用至少一个 Agent",
      ariaPrefix: "运行示意图：",
      ariaDispatched: "派发给",
      ariaWithContext: "（携带授权资料）",
      ariaPromptOnly: "（仅使用提示词）",
      ariaReports: "并回传署名报告。",
    },
    "zh-Hant": {
      task: "任務指令",
      reports: "署名報告",
      vaultClosed: "資料庫 · 未授權",
      vaultOpen: "資料庫 · 依任務授權",
      promptOnly: "僅提示詞",
      idle: "請在下方啟用至少一個 Agent",
      ariaPrefix: "執行示意圖：",
      ariaDispatched: "派發給",
      ariaWithContext: "（附帶授權資料）",
      ariaPromptOnly: "（僅使用提示詞）",
      ariaReports: "並回傳署名報告。",
    },
  };

  const state = {
    scenario: "ai-brief",
    language: "en",
    agents: { chatgpt: true, claude: true, gemini: true, muse: true },
    context: { creators: true, holdings: false, watchlist: false },
    paused: false,
  };

  const TAU = Math.PI * 2;
  const clamp = (x, min = 0, max = 1) => Math.max(min, Math.min(max, x));
  const mix = (a, b, t) => a + (b - a) * t;
  const smooth = (x) => {
    const t = clamp(x);
    return t * t * (3 - 2 * t);
  };
  const rgba = (rgb, a) => "rgba(" + rgb + "," + a + ")";

  // Gentle three-quarter tabletop perspective tailored for wide hero framing
  const baseYaw = 0.17;
  const basePitch = 0.56;
  let ca = Math.cos(baseYaw);
  let sa = Math.sin(baseYaw);
  let ce = Math.cos(basePitch);
  let se = Math.sin(basePitch);

  // Start at 0.85 with completedLoop = true so initial frame shows one landed report,
  // two returning report cards in transit, and one active processing ring simultaneously.
  let phase = 0.85;
  let completedLoop = true;
  let drift = 1.4;
  let visible = true;
  let frame = 0;
  let lastTs = 0;
  let cw = 1;
  let ch = 1;
  let dpr = 1;
  let scale = 1;
  let dark = Boolean(darkMedia.matches);
  let pointerX = 0;
  let pointerY = 0;
  let smoothPX = 0;
  let smoothPY = 0;

  const hubPos = [-2.55, 0.76];
  const vaultPos = [-2.55, -0.7];
  const deskPos = [2.52, 0.02];

  const agentStations = {
    chatgpt: { tile: [-0.62, -1.04], offset: 0.0, slot: [2.2, -0.44], labelPos: "above" },
    claude: { tile: [0.56, -0.66], offset: 0.1, slot: [2.82, -0.24], labelPos: "above" },
    gemini: { tile: [-0.56, 0.58], offset: 0.2, slot: [2.2, 0.34], labelPos: "below" },
    muse: { tile: [0.58, 0.96], offset: 0.3, slot: [2.82, 0.54], labelPos: "below" },
  };

  function project(x, y, z) {
    const dx = x;
    const dy = y - 0.18;
    const dz = z;
    const sideways = dx * ca + dz * sa;
    const toward = dz * ca - dx * sa;
    const depth = toward * ce + dy * se;
    const size = scale / (1 - depth * 0.024);
    return [cw * 0.5 + sideways * size, ch * 0.53 + (toward * se - dy * ce) * size, depth];
  }

  function projPt(p) {
    return project(p[0], p[1], p[2]);
  }

  function poly(points, fill, stroke, width = 1) {
    if (!ctx || !points.length) return;
    ctx.beginPath();
    for (let i = 0; i < points.length; i++) {
      const pt = projPt(points[i]);
      if (i === 0) ctx.moveTo(pt[0], pt[1]);
      else ctx.lineTo(pt[0], pt[1]);
    }
    ctx.closePath();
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

  function rr(x, y, w, h, r, fill, stroke, width = 1) {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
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

  function ellipseShadow(x, z, rx, rz, alpha = 0.09) {
    const c = project(x, 0.005, z);
    const w = Math.max(4, rx * scale);
    const h = Math.max(3, rz * scale * se * 1.15);
    ctx.save();
    ctx.translate(c[0], c[1]);
    ctx.scale(w, h);
    const g = ctx.createRadialGradient(0, 0, 0.15, 0, 0, 1);
    const tone = dark ? "0,0,0" : "24,24,22";
    g.addColorStop(0, rgba(tone, dark ? alpha * 3.8 : alpha));
    g.addColorStop(1, rgba(tone, 0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, 1, 0, TAU);
    ctx.fill();
    ctx.restore();
  }

  function palette() {
    if (dark) {
      return {
        bgTop: "#171920",
        bgBot: "#12141a",
        top: "#242834",
        front: "#1c202a",
        side: "#171a23",
        edge: "rgba(236,234,228,0.14)",
        paper: "#2a2f3d",
        paperEdge: "rgba(236,234,228,0.22)",
        ink: "#eceae4",
        muted: "#9ca0ac",
        track: "rgba(236,234,228,0.14)",
        pillBg: "rgba(26,29,37,0.92)",
        pillBorder: "rgba(236,234,228,0.16)",
        accent: "#6b9bf8",
        vaultWell: "#14171f",
      };
    }
    return {
      bgTop: "#f4f2eb",
      bgBot: "#ece8dd",
      top: "#ffffff",
      front: "#eae6db",
      side: "#dfd9cb",
      edge: "rgba(24,24,22,0.14)",
      paper: "#ffffff",
      paperEdge: "rgba(24,24,22,0.18)",
      ink: "#181816",
      muted: "#65635c",
      track: "rgba(24,24,22,0.13)",
      pillBg: "rgba(255,255,255,0.92)",
      pillBorder: "rgba(24,24,22,0.13)",
      accent: "#2855c5",
      vaultWell: "#dedad0",
    };
  }

  function box(cx, y, cz, w, d, h, colors, radius = 0.08) {
    const p = colors || palette();
    const hw = w / 2;
    const hd = d / 2;
    const r = Math.min(radius, hw * 0.4, hd * 0.4);
    const pts = [
      [-hw + r, -hd],
      [hw - r, -hd],
      [hw, -hd + r],
      [hw, hd - r],
      [hw - r, hd],
      [-hw + r, hd],
      [-hw, hd - r],
      [-hw, -hd + r],
    ].map(([u, v]) => [cx + u, cz + v]);

    const bottom = pts.map(([u, v]) => [u, y, v]);
    const top = pts.map(([u, v]) => [u, y + h, v]);

    const sides = pts
      .map((_, i) => {
        const j = (i + 1) % pts.length;
        const sidePts = [bottom[i], bottom[j], top[j], top[i]];
        const depth = (projPt(top[i])[2] + projPt(top[j])[2]) / 2;
        const isRight = pts[i][0] > cx || pts[j][0] > cx;
        return { sidePts, depth, isRight };
      })
      .sort((a, b) => a.depth - b.depth);

    for (const s of sides) {
      poly(s.sidePts, s.isRight ? p.side : p.front, p.edge, 0.75);
    }
    poly(top, p.top, p.edge, 0.9);
  }

  function sheet(x, y, z, w, d, bandColor, angle = 0, opacity = 1) {
    const p = palette();
    const caSheet = Math.cos(angle);
    const saSheet = Math.sin(angle);
    const rot = (u, v) => [x + u * caSheet - v * saSheet, y, z + u * saSheet + v * caSheet];
    const hw = w / 2;
    const hd = d / 2;
    ctx.save();
    ctx.globalAlpha *= opacity;
    poly([rot(-hw, -hd), rot(hw, -hd), rot(hw, hd), rot(-hw, hd)], p.paper, p.paperEdge, 0.9);
    // Colored top/left accent strip
    poly(
      [rot(-hw, -hd), rot(hw, -hd), rot(hw, -hd + d * 0.22), rot(-hw, -hd + d * 0.22)],
      bandColor,
      null,
      0,
    );
    // Subtle paper lines
    ctx.strokeStyle = dark ? "rgba(236,234,228,0.22)" : "rgba(24,24,22,0.16)";
    ctx.lineWidth = 1;
    for (let i = 0; i < 2; i++) {
      const ly = -hd + d * (0.48 + i * 0.24);
      const a = projPt(rot(-hw * 0.72, ly));
      const b = projPt(rot(hw * (i === 0 ? 0.72 : 0.46), ly));
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(b[0], b[1]);
      ctx.stroke();
    }
    ctx.restore();
  }

  // First-party geometric vector emblems — zero remote assets.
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

  function drawMark(id, x, y, size) {
    if (!ctx) return;
    const info = providerInfo[id];
    ctx.save();
    ctx.translate(x, y);
    if (id === "chatgpt") {
      ctx.scale(size / 15.5, size / 15.5);
      ctx.translate(-11.75, -11.68);
      ctx.fillStyle = info.color;
      ctx.fill(marks.chatgpt);
    } else if (id === "claude") {
      ctx.strokeStyle = info.color;
      ctx.lineCap = "round";
      for (let i = 0; i < 12; i++) {
        const a = (i * TAU) / 12 + 0.12;
        const r1 = size * 0.15;
        const r2 = size * (i % 2 === 0 ? 0.5 : 0.37);
        ctx.lineWidth = Math.max(1.3, size * 0.095);
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * r1, Math.sin(a) * r1);
        ctx.lineTo(Math.cos(a) * r2, Math.sin(a) * r2);
        ctx.stroke();
      }
      ctx.fillStyle = info.color;
      ctx.beginPath();
      ctx.arc(0, 0, size * 0.11, 0, TAU);
      ctx.fill();
    } else if (id === "gemini") {
      ctx.scale(size / 92, size / 92);
      ctx.translate(-50, -50);
      ctx.fillStyle = info.color;
      ctx.fill(marks.gemini);
    } else {
      ctx.scale(size / 100, size / 100);
      ctx.translate(-50, -50);
      ctx.fillStyle = info.color;
      ctx.fill(marks.muse);
    }
    ctx.restore();
  }

  function pill(x, y, text, muted = false, compact = false) {
    const p = palette();
    ctx.save();
    const fontSize = cw < 440 ? (compact ? 9 : 9.5) : compact ? 10 : 10.5;
    ctx.font =
      "600 " +
      fontSize +
      'px "Instrument Sans", "PingFang SC", "PingFang TC", system-ui, sans-serif';
    const padX = compact ? 10 : 14;
    const w = Math.round(ctx.measureText(text).width + padX);
    const h = compact ? 17 : 20;
    const px = Math.round(clamp(x - w / 2, 8, cw - w - 8));
    const py = Math.round(clamp(y - h / 2, 8, ch - h - 8));
    rr(px, py, w, h, 999, p.pillBg, p.pillBorder, 1);
    ctx.fillStyle = muted ? p.muted : p.ink;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, px + w / 2, py + h / 2 + 0.5);
    ctx.restore();
  }

  function activeContextKeys() {
    if (state.scenario === "decision") return [];
    if (state.scenario === "portfolio") {
      const list = [];
      if (state.context.holdings) list.push("holdings");
      if (state.context.watchlist) list.push("watchlist");
      if (state.context.creators) list.push("creators");
      return list;
    }
    return state.context.creators ? ["creators"] : [];
  }

  function quadPoint(p0, p1, p2, t) {
    const u = 1 - t;
    return [
      u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0],
      u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1],
    ];
  }

  function drawTracks(activeAgents, ctxKeys) {
    const p = palette();
    const hasCtx = ctxKeys.length > 0;
    for (const id of providerOrder) {
      const st = agentStations[id];
      const on = Boolean(state.agents[id]);
      const t = (phase - st.offset + 1) % 1;
      const info = providerInfo[id];

      // Hub -> Agent track
      const a0 = projPt([hubPos[0] + 0.56, 0.18, hubPos[1]]);
      const a2 = projPt([st.tile[0] - 0.34, 0.14, st.tile[1]]);
      const a1 = [(a0[0] + a2[0]) / 2, (a0[1] + a2[1]) / 2 - (st.tile[1] < 0 ? 18 : -10)];

      ctx.save();
      ctx.strokeStyle = on ? rgba(info.tint, dark ? 0.38 : 0.34) : p.track;
      ctx.lineWidth = on ? 1.35 : 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(a0[0], a0[1]);
      ctx.quadraticCurveTo(a1[0], a1[1], a2[0], a2[1]);
      ctx.stroke();

      // Vault -> Agent track (visible when authorized context participates)
      if (on && hasCtx) {
        const v0 = projPt([vaultPos[0] + 0.5, 0.34, vaultPos[1] + 0.14]);
        const v1 = [(v0[0] + a2[0]) / 2, (v0[1] + a2[1]) / 2 - 14];
        ctx.strokeStyle = rgba(dark ? "107,155,248" : "40,85,197", dark ? 0.32 : 0.25);
        ctx.beginPath();
        ctx.moveTo(v0[0], v0[1]);
        ctx.quadraticCurveTo(v1[0], v1[1], a2[0], a2[1]);
        ctx.stroke();
      }

      // Agent -> Desk track
      const r0 = projPt([st.tile[0] + 0.34, 0.14, st.tile[1]]);
      const r2 = projPt([st.slot[0] - 0.18, 0.22, st.slot[1]]);
      const r1 = [(r0[0] + r2[0]) / 2, (r0[1] + r2[1]) / 2 - 12];
      ctx.strokeStyle = on ? rgba(info.tint, dark ? 0.42 : 0.36) : p.track;
      ctx.beginPath();
      ctx.moveTo(r0[0], r0[1]);
      ctx.quadraticCurveTo(r1[0], r1[1], r2[0], r2[1]);
      ctx.stroke();
      ctx.restore();

      // Traveling sheets (prompt + optional context slip)
      if (!on || !activeAgents.length) continue;

      if (t >= 0.04 && t <= 0.35) {
        const u = smooth((t - 0.04) / 0.31);
        const pos = quadPoint(
          [hubPos[0] + 0.48, hubPos[1]],
          [(hubPos[0] + st.tile[0]) / 2, st.tile[1] * 0.6],
          [st.tile[0] - 0.32, st.tile[1]],
          u,
        );
        const lift = 0.28 + Math.sin(u * Math.PI) * 0.28;
        sheet(pos[0], lift, pos[1], 0.44, 0.32, p.accent, -0.06, 0.96);

        if (hasCtx) {
          const cKey = ctxKeys[0];
          const vPos = quadPoint(
            [vaultPos[0] + 0.46, vaultPos[1] + 0.16],
            [(vaultPos[0] + st.tile[0]) / 2, (vaultPos[1] + st.tile[1]) / 2 - 0.1],
            [st.tile[0] - 0.28, st.tile[1] - 0.08],
            u,
          );
          sheet(
            vPos[0],
            0.34 + Math.sin(u * Math.PI) * 0.32,
            vPos[1],
            0.34,
            0.24,
            contextMeta[cKey].color,
            0.08,
            0.94,
          );
        }
      }

      // Signed report card gliding onto desk
      if (t >= 0.58 && t <= 0.86) {
        const u = smooth((t - 0.58) / 0.28);
        const pos = quadPoint(
          [st.tile[0] + 0.32, st.tile[1]],
          [(st.tile[0] + st.slot[0]) / 2, st.slot[1] * 0.72],
          st.slot,
          u,
        );
        const lift = mix(0.28, 0.255, u) + Math.sin(u * Math.PI) * 0.3;
        sheet(pos[0], lift, pos[1], 0.52, 0.38, info.color, mix(0.05, 0.03, u), 0.98);
      }
    }
  }

  function drawVault(ctxKeys) {
    const p = palette();
    const open = ctxKeys.length > 0 && providerOrder.some((id) => state.agents[id]);
    const [vx, vz] = vaultPos;
    ellipseShadow(vx, vz, 0.82, 0.64, 0.1);
    box(vx, 0, vz, 1.12, 0.82, 0.42, p, 0.09);

    if (open) {
      // Dark interior well
      const hw = 0.44;
      const hd = 0.29;
      poly(
        [
          [vx - hw, 0.422, vz - hd],
          [vx + hw, 0.422, vz - hd],
          [vx + hw, 0.422, vz + hd],
          [vx - hw, 0.422, vz + hd],
        ],
        p.vaultWell,
        p.edge,
        0.75,
      );
      // Visible color-coded context slices standing cleanly inside open tray
      ctxKeys.forEach((key, idx) => {
        const offsetX = (idx - (ctxKeys.length - 1) / 2) * 0.22;
        sheet(
          vx + offsetX,
          0.48 + idx * 0.03,
          vz + 0.02,
          0.38,
          0.26,
          contextMeta[key].color,
          -0.08 + idx * 0.06,
        );
      });
      // Slid-back lid
      box(
        vx,
        0.54,
        vz - 0.28,
        1.1,
        0.48,
        0.09,
        {
          ...p,
          top: dark ? "#2a3142" : "#f0f4fd",
          front: dark ? "#212636" : "#dce5fa",
          side: dark ? "#1b1f2c" : "#ced9f6",
        },
        0.07,
      );
    } else {
      // Closed lid + subtle minimalist lock mark
      box(
        vx,
        0.42,
        vz,
        1.12,
        0.82,
        0.1,
        {
          ...p,
          top: dark ? "#232732" : "#f7f5ef",
          front: dark ? "#1a1e28" : "#e3dfd4",
          side: dark ? "#151820" : "#d7d2c4",
        },
        0.08,
      );
      const lockC = project(vx, 0.53, vz);
      ctx.save();
      ctx.strokeStyle = p.muted;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(lockC[0], lockC[1] - 3, 4, Math.PI, 0);
      ctx.stroke();
      rr(lockC[0] - 5.5, lockC[1] - 2.5, 11, 8, 2, p.muted, null, 0);
      ctx.restore();
    }

    return { open, vx, vz };
  }

  function drawTaskHub() {
    const p = palette();
    const [hx, hz] = hubPos;
    ellipseShadow(hx, hz, 0.9, 0.72, 0.11);
    box(hx, 0, hz, 1.24, 0.92, 0.28, p, 0.1);
    sheet(hx, 0.295, hz - 0.03, 0.78, 0.56, p.accent, -0.04);
  }

  function drawAgentTile(id) {
    const p = palette();
    const st = agentStations[id];
    const info = providerInfo[id];
    const on = Boolean(state.agents[id]);
    const t = (phase - st.offset + 1) % 1;
    const working = on && t >= 0.34 && t <= 0.6;
    const bob = on ? Math.sin(drift * 2.1 + st.offset * 18) * 0.025 : 0;
    const liftY = (working ? 0.08 : 0) + bob;

    ellipseShadow(st.tile[0], st.tile[1], 0.56, 0.45, on ? 0.1 : 0.05);

    ctx.save();
    if (!on) ctx.globalAlpha *= 0.38;

    box(
      st.tile[0],
      liftY,
      st.tile[1],
      0.8,
      0.66,
      0.18,
      {
        ...p,
        top: dark ? info.darkTop : info.top,
        edge: on ? rgba(info.tint, dark ? 0.5 : 0.38) : p.edge,
      },
      0.09,
    );

    // Circular badge & crisp provider mark on tile top
    const topC = project(st.tile[0], liftY + 0.19, st.tile[1]);
    const r = Math.max(10, Math.min(18, scale * 0.22));
    ctx.beginPath();
    ctx.arc(topC[0], topC[1], r, 0, TAU);
    ctx.fillStyle = dark ? "#181b23" : "#ffffff";
    ctx.fill();
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = rgba(info.tint, on ? 0.5 : 0.22);
    ctx.stroke();

    // Subtle progress arc during active work phase
    if (working) {
      const prog = clamp((t - 0.34) / 0.26);
      ctx.beginPath();
      ctx.arc(topC[0], topC[1], r + 3.5, -Math.PI / 2, -Math.PI / 2 + prog * TAU);
      ctx.strokeStyle = info.color;
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    drawMark(id, topC[0], topC[1], r * 1.15);
    ctx.restore();
  }

  function drawReportDesk(activeAgents) {
    const p = palette();
    const [dx, dz] = deskPos;
    ellipseShadow(dx, dz, 1.05, 1.22, 0.11);
    box(dx, 0, dz, 1.48, 1.66, 0.24, p, 0.1);

    // Subtle slot outlines
    for (const id of providerOrder) {
      const sl = agentStations[id].slot;
      const hw = 0.26;
      const hd = 0.19;
      poly(
        [
          [sl[0] - hw, 0.242, sl[1] - hd],
          [sl[0] + hw, 0.242, sl[1] - hd],
          [sl[0] + hw, 0.242, sl[1] + hd],
          [sl[0] - hw, 0.242, sl[1] + hd],
        ],
        dark ? "rgba(255,255,255,0.03)" : "rgba(24,24,22,0.03)",
        p.edge,
        0.65,
      );
    }

    // Landed signed reports on the desk
    if (activeAgents.length) {
      for (const id of providerOrder) {
        if (!state.agents[id]) continue;
        const st = agentStations[id];
        const t = (phase - st.offset + 1) % 1;
        const landed = t >= 0.84 || (completedLoop && t < 0.18);
        if (!landed) continue;
        const alpha = t >= 0.84 ? 1 : 1 - smooth((t - 0.1) / 0.08);
        sheet(st.slot[0], 0.255, st.slot[1], 0.52, 0.38, providerInfo[id].color, 0.02, alpha);
      }
    }
  }

  function drawForegroundLabels(vaultState, activeAgents, l) {
    // Draw all station & agent labels in a clean top pass so tiles never clip text.
    const vaultPt = project(vaultState.vx, 0.7, vaultState.vz - 0.38);
    const vaultText =
      state.scenario === "decision" ? l.promptOnly : vaultState.open ? l.vaultOpen : l.vaultClosed;
    pill(vaultPt[0], vaultPt[1] - 9, vaultText, !vaultState.open);

    const hubPt = project(hubPos[0], 0, hubPos[1] + 0.62);
    pill(hubPt[0], hubPt[1] + 9, l.task);

    const deskPt = project(deskPos[0], 0, deskPos[1] + 0.96);
    pill(deskPt[0], deskPt[1] + 10, l.reports);

    for (const id of providerOrder) {
      const st = agentStations[id];
      const info = providerInfo[id];
      const on = Boolean(state.agents[id]);
      const pt =
        st.labelPos === "above"
          ? project(st.tile[0], 0.36, st.tile[1] - 0.32)
          : project(st.tile[0], 0, st.tile[1] + 0.46);
      const yOff = st.labelPos === "above" ? -10 : 10;
      pill(pt[0], pt[1] + yOff, info.name, !on, true);
    }

    if (!activeAgents.length) {
      pill(cw / 2, ch * 0.14, l.idle, true);
    }
  }

  function render() {
    if (!ctx || cw < 8 || ch < 8) return;
    const p = palette();
    const l = stageCopy[state.language] || stageCopy.en;
    const ctxKeys = activeContextKeys();
    const activeAgents = providerOrder.filter((id) => state.agents[id]);

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cw, ch);

    // Subtle paper / slate studio backdrop
    const bg = ctx.createLinearGradient(0, 0, 0, ch);
    bg.addColorStop(0, p.bgTop);
    bg.addColorStop(1, p.bgBot);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, cw, ch);

    ca = Math.cos(baseYaw + smoothPX * 0.024);
    sa = Math.sin(baseYaw + smoothPX * 0.024);
    ce = Math.cos(basePitch + smoothPY * 0.016);
    se = Math.sin(basePitch + smoothPY * 0.016);
    scale = Math.min(cw / 8.0, ch / 4.35);
    ctx.lineJoin = "round";
    ctx.lineCap = "round";

    // Draw base objects & studio tracks sorted cleanly back-to-front
    const vaultState = drawVault(ctxKeys);
    drawTracks(activeAgents, ctxKeys);

    const middleItems = [
      { depth: projPt([hubPos[0], 0.15, hubPos[1]])[2], draw: () => drawTaskHub() },
      {
        depth: projPt([deskPos[0], 0.12, deskPos[1]])[2],
        draw: () => drawReportDesk(activeAgents),
      },
      ...providerOrder.map((id) => ({
        depth: projPt([agentStations[id].tile[0], 0.1, agentStations[id].tile[1]])[2],
        draw: () => drawAgentTile(id),
      })),
    ];

    middleItems.sort((a, b) => a.depth - b.depth);
    for (const item of middleItems) item.draw();

    drawForegroundLabels(vaultState, activeAgents, l);
  }

  function describe() {
    const l = stageCopy[state.language] || stageCopy.en;
    const activeAgents = providerOrder.filter((id) => state.agents[id]);
    const ctxKeys = activeContextKeys();
    const names = activeAgents.map((id) => providerInfo[id].name).join(", ");
    const text = activeAgents.length
      ? [
          l.ariaPrefix,
          l.task,
          l.ariaDispatched,
          names,
          ctxKeys.length ? l.ariaWithContext : l.ariaPromptOnly,
          l.ariaReports,
        ].join(" ")
      : l.idle;

    stage.setAttribute("role", "img");
    stage.setAttribute("aria-label", text);

    if (!ctx) {
      const boxEl = document.createElement("div");
      boxEl.className = "flow-fallback";
      const summary = document.createElement("p");
      summary.textContent = text;
      boxEl.append(summary);
      stage.replaceChildren(canvas, boxEl);
    }
  }

  function isStageVisible() {
    if (typeof stage.getBoundingClientRect !== "function") return true;
    const rect = stage.getBoundingClientRect();
    return (
      rect.width > 4 &&
      rect.height > 4 &&
      rect.bottom > 0 &&
      rect.right > 0 &&
      rect.top < (typeof innerHeight === "number" ? innerHeight : 1080) &&
      rect.left < (typeof innerWidth === "number" ? innerWidth : 1440)
    );
  }

  function tick(now) {
    frame = 0;
    if (state.paused || !visible || document.hidden || reduceMotion.matches) return;
    if (lastTs && now - lastTs < 24) {
      frame = requestAnimationFrame(tick);
      return;
    }
    const dt = lastTs ? Math.min((now - lastTs) / 1000, 0.1) : 0;
    lastTs = now;
    drift += dt;
    const next = phase + dt / 8.2;
    if (next >= 1) completedLoop = true;
    phase = next % 1;
    smoothPX = mix(smoothPX, pointerX, 1 - Math.exp(-dt * 4.5));
    smoothPY = mix(smoothPY, pointerY, 1 - Math.exp(-dt * 4.5));
    render();
    frame = requestAnimationFrame(tick);
  }

  function animate() {
    if (typeof cancelAnimationFrame === "function" && frame) cancelAnimationFrame(frame);
    lastTs = 0;
    frame = 0;
    if (!visible && isStageVisible()) visible = true;
    render();
    if (
      ctx &&
      visible &&
      !state.paused &&
      !reduceMotion.matches &&
      !document.hidden &&
      typeof requestAnimationFrame === "function"
    ) {
      frame = requestAnimationFrame(tick);
    }
  }

  function resize() {
    const rect =
      typeof stage.getBoundingClientRect === "function"
        ? stage.getBoundingClientRect()
        : { width: 640, height: 320 };
    cw = Math.max(1, rect.width || 640);
    ch = Math.max(1, rect.height || 320);
    dpr = Math.min(typeof devicePixelRatio === "number" ? devicePixelRatio : 1, 2);
    canvas.width = Math.round(cw * dpr);
    canvas.height = Math.round(ch * dpr);
    visible = isStageVisible();
    if (!frame) animate();
    else render();
  }

  window.FolioStage = {
    setScenario(id) {
      if (["ai-brief", "decision", "creators", "portfolio"].includes(id)) {
        state.scenario = id;
        describe();
        render();
      }
    },
    setLanguage(lang) {
      if (Object.hasOwn(stageCopy, lang)) {
        state.language = lang;
        describe();
        render();
      }
    },
    setAgents(map = {}) {
      for (const id of providerOrder) {
        if (typeof map[id] === "boolean") state.agents[id] = map[id];
      }
      describe();
      render();
    },
    setContext(map = {}) {
      for (const key of ["creators", "holdings", "watchlist"]) {
        if (typeof map[key] === "boolean") state.context[key] = map[key];
      }
      describe();
      render();
    },
    replay() {
      phase = 0.05;
      completedLoop = false;
      animate();
    },
    setPaused(value) {
      state.paused = Boolean(value);
      animate();
    },
    getState() {
      return {
        scenario: state.scenario,
        language: state.language,
        agents: { ...state.agents },
        context: { ...state.context },
        paused: state.paused,
      };
    },
  };

  if (ctx) {
    if (typeof ResizeObserver === "function") {
      new ResizeObserver(resize).observe(stage);
    }
    if (typeof IntersectionObserver === "function") {
      new IntersectionObserver((entries) => {
        const latest = entries[entries.length - 1];
        visible = latest ? Boolean(latest.isIntersecting) || isStageVisible() : isStageVisible();
        animate();
      }).observe(stage);
    }
    darkMedia.addEventListener("change", () => {
      dark = Boolean(darkMedia.matches);
      render();
    });
    reduceMotion.addEventListener("change", () => {
      if (reduceMotion.matches) {
        smoothPX = 0;
        smoothPY = 0;
        phase = 0.85;
        completedLoop = true;
      }
      animate();
    });
    if (finePointer.matches && typeof window.addEventListener === "function") {
      window.addEventListener(
        "pointermove",
        (e) => {
          if (reduceMotion.matches || state.paused) return;
          pointerX = (e.clientX / Math.max(1, innerWidth) - 0.5) * 2;
          pointerY = (e.clientY / Math.max(1, innerHeight) - 0.5) * 2;
        },
        { passive: true },
      );
    }
    document.addEventListener("visibilitychange", animate);
    if (typeof window.addEventListener === "function") {
      window.addEventListener("pageshow", animate);
    }
    resize();
    animate();
  }
  describe();
})();
