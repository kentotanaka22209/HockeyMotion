/**
 * HockeyMotion unified 4-Tab Web PWA controller.
 * Connects Analyze (Overlay / Side-by-Side Real / 1-tap relock / MP4 export / 5-axis radar / keyframe pins),
 * Live Coach (camera + demo simulation + neon glow + worst-3 replay), Pro Library (1-tap registration),
 * and History & Sync (IndexedDB growth chart + .hymotion.json + optional GitHub Contents API).
 */
import {
  clamp,
  compareWithReference,
  computeScores,
  rgbToHsv,
  TECHNIQUE_LABELS,
} from "./analysis-core.js";
import { extractVideoFramesAndPose } from "./pose-engine.js";
import { LiveCoachController } from "./live-coach.js";
import { importProVideoFile } from "./pro-importer.js";
import { exportComparisonVideo } from "./video-exporter.js";
import {
  deleteCustomProTemplate,
  deletePracticeSession,
  downloadJsonFile,
  listCustomProTemplates,
  listPracticeSessions,
  loadGitHubSyncConfig,
  pullHistoryFromGitHub,
  pushHistoryToGitHub,
  saveGitHubSyncConfig,
  savePracticeSession,
} from "./storage-sync.js";
import { runFullPipeline, runRelockPipeline } from "../workers/analyzer-worker.js";

const BONE_PAIRS = [
  ["l_shoulder", "r_shoulder"], ["l_shoulder", "l_elbow"], ["l_elbow", "l_wrist"],
  ["r_shoulder", "r_elbow"], ["r_elbow", "r_wrist"], ["l_shoulder", "l_hip"],
  ["r_shoulder", "r_hip"], ["l_hip", "r_hip"], ["l_hip", "l_knee"],
  ["l_knee", "l_ankle"], ["r_hip", "r_knee"], ["r_knee", "r_ankle"],
  ["l_ankle", "l_foot"], ["r_ankle", "r_foot"],
];

const state = {
  rules: null,
  manifest: null,
  bundledPro: {},    // clip_id -> { meta, doc, videoUrl, isCustom: false }
  customPro: {},     // clip_id -> { meta, doc, videoUrl, isCustom: true }
  allProDocs: {},    // clip_id -> doc
  surfacePreset: "auto",
  selectedProKey: "auto",
  viewMode: "sidebyside",
  chartMetric: "knee",
  speed: 1.0,
  offsetFrames: 0,
  playing: false,
  curFrame: 0,
  relockMode: false,
  mineDoc: null,
  proDoc: null,
  mineVideoUrl: null,
  proVideoUrl: null,
  mineOwnsUrl: false,
  cachedFramesForRelock: null, // fallback main-thread cache
  rafId: null,
  lastTick: 0,
  sessions: [],
  customizer: {
    showMineSkel: true,
    showProSkel: true,
    showStick: true,
    showTrail: true,
    headPitchThresh: 0.18,
    kneeAlertThresh: 145,
    cooldownSec: 2.5,
  },
};

const $ = (id) => document.getElementById(id);

let worker = null;
let workerReqId = 0;
const workerWaiters = new Map();

function initWorker() {
  try {
    const url = new URL("../workers/analyzer-worker.js", import.meta.url);
    worker = new Worker(url, { type: "module" });
    worker.onmessage = (e) => {
      const { id, type, stage, progress, message, ...rest } = e.data;
      const waiter = workerWaiters.get(id);
      if (!waiter) return;
      if (type === "PROGRESS") {
        waiter.onProgress?.(stage, progress);
      } else if (type === "RESULT") {
        workerWaiters.delete(id);
        waiter.resolve(rest);
      } else if (type === "ERROR") {
        workerWaiters.delete(id);
        waiter.reject(new Error(message || "Worker error"));
      }
    };
    worker.onerror = (err) => {
      console.warn("Worker unavailable, switching to main-thread fallback:", err);
      worker = null;
      for (const [, w] of workerWaiters) w.reject(new Error("worker_fallback"));
      workerWaiters.clear();
    };
  } catch {
    worker = null;
  }
}

function callWorkerOrFallback(type, payload, onProgress) {
  if (worker) {
    return new Promise((resolve, reject) => {
      const id = ++workerReqId;
      workerWaiters.set(id, { resolve, reject, onProgress });
      worker.postMessage({ id, type, payload });
    }).catch((err) => {
      if (err.message === "worker_fallback" || !worker) {
        return type === "ANALYZE_FULL"
          ? runFullPipeline(payload, onProgress)
          : { result: runRelockPipeline(payload) };
      }
      throw err;
    });
  }
  return Promise.resolve(
    type === "ANALYZE_FULL"
      ? runFullPipeline(payload, onProgress)
      : { result: runRelockPipeline(payload) }
  );
}

function showToast(msg) {
  const t = $("toast");
  t.textContent = msg;
  t.classList.remove("hidden");
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => t.classList.add("hidden"), 2800);
}

function setProgress(stage, ratio) {
  const wrap = $("progressBarWrap");
  if (ratio === null) {
    wrap.classList.add("hidden");
    return;
  }
  wrap.classList.remove("hidden");
  $("progressStage").textContent = stage;
  const pct = Math.round(clamp(ratio, 0, 1) * 100);
  $("progressPct").textContent = `${pct}%`;
  $("progressFill").style.width = `${pct}%`;
}

// Live Coach controller
let liveCoach = null;

function initLiveCoach() {
  liveCoach = new LiveCoachController({
    video: $("liveVideoEl"),
    canvas: $("liveCanvas"),
    stage: $("liveStage"),
    statusText: $("liveStatusText"),
    kneeVal: $("liveKneeVal"),
    headVal: $("liveHeadVal"),
    streakVal: $("liveStreakVal"),
    bestStreakVal: $("liveBestStreakVal"),
    repVal: $("liveRepVal"),
    worstList: $("liveWorstList"),
  }, {
    onStop: () => {
      $("liveStopBtn").disabled = true;
      $("liveStartBtn").disabled = false;
      $("liveDemoBtn").disabled = false;
      showToast("ライブ練習を終了しました（ワースト3瞬間を確認できます）");
    },
  });

  $("liveStartBtn").addEventListener("click", async () => {
    try {
      syncLiveConfig();
      $("liveStartBtn").disabled = true;
      $("liveDemoBtn").disabled = true;
      $("liveStopBtn").disabled = false;
      await liveCoach.startCamera(liveCoach.facingMode);
    } catch (e) {
      $("liveStartBtn").disabled = false;
      $("liveDemoBtn").disabled = false;
      $("liveStopBtn").disabled = true;
      showToast(e.message);
    }
  });

  $("liveDemoBtn").addEventListener("click", async () => {
    const sample = state.bundledPro.pro_handling_front || Object.values(state.bundledPro)[0];
    if (!sample) return showToast("デモ映像がまだ読み込まれていません");
    syncLiveConfig();
    $("liveStartBtn").disabled = true;
    $("liveDemoBtn").disabled = true;
    $("liveStopBtn").disabled = false;
    await liveCoach.startDemo(sample.videoUrl, sample.doc);
  });

  $("liveStopBtn").addEventListener("click", () => liveCoach.stop(true));
  $("liveFlipBtn").addEventListener("click", async () => {
    const next = liveCoach.facingMode === "user" ? "environment" : "user";
    liveCoach.facingMode = next;
    if (liveCoach.running && !liveCoach.demoMode) {
      await liveCoach.startCamera(next);
    } else {
      showToast(next === "user" ? "前面カメラに設定しました" : "背面カメラに設定しました");
    }
  });
  $("liveDrillSelect").addEventListener("change", syncLiveConfig);
  $("liveVoiceToggle").addEventListener("change", syncLiveConfig);
}

function syncLiveConfig() {
  if (!liveCoach) return;
  liveCoach.configure({
    voiceEnabled: $("liveVoiceToggle").checked,
    drillMode: $("liveDrillSelect").value,
    headPitchThresh: state.customizer.headPitchThresh,
    kneeAlertThresh: state.customizer.kneeAlertThresh,
    cooldownSec: state.customizer.cooldownSec,
  });
}

// Tabs
function switchTab(tab) {
  document.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
  document.querySelectorAll(".tab-panel").forEach((p) => p.classList.toggle("active", p.id === `tab-${tab}`));
  if (tab === "history") {
    renderGrowthChart();
  } else if (tab === "analyze") {
    renderStageFrame();
    drawWaveformChart();
    drawRadarChart();
  }
}

// Load shared rules, bundled pro library, and IndexedDB custom items
async function loadLibraryData() {
  try {
    const [rulesRes, manifestRes] = await Promise.all([
      fetch("./shared/rules/biomechanics_rules.json"),
      fetch("./shared/pro_library/manifest.json"),
    ]);
    state.rules = await rulesRes.json();
    state.manifest = await manifestRes.json();
    const docs = await Promise.all(
      state.manifest.templates.map(async (item) => {
        const doc = await (await fetch(`./shared/pro_library/${item.json_file}`)).json();
        return { item, doc, videoUrl: `./shared/pro_library/${item.video_file}` };
      })
    );
    state.bundledPro = {};
    for (const { item, doc, videoUrl } of docs) {
      state.bundledPro[item.id] = { meta: item, doc, videoUrl, isCustom: false };
    }
  } catch (err) {
    console.error("Failed loading shared library:", err);
    showToast("プロお手本の読み込みに失敗しました");
  }

  await reloadCustomPro();
  await reloadHistory();
  rebuildProDropdownAndGrid();
}

async function reloadCustomPro() {
  const rows = await listCustomProTemplates();
  for (const prev of Object.values(state.customPro)) {
    if (prev.videoUrl?.startsWith("blob:")) URL.revokeObjectURL(prev.videoUrl);
  }
  state.customPro = {};
  for (const row of rows) {
    const videoUrl = row.videoBlob ? URL.createObjectURL(row.videoBlob) : "";
    state.customPro[row.id] = {
      meta: {
        id: row.id,
        title: row.title,
        subtitle: "端末登録カスタムお手本",
        technique: row.technique,
        camera_angle: row.doc.meta?.camera_angle || "front",
        surface: row.doc.meta?.surface || "inline",
        handedness: row.doc.meta?.handedness || "right",
        overall_score: row.doc.scores?.overall ?? 0,
        frame_count: row.doc.meta?.frame_count || 0,
      },
      doc: row.doc,
      videoUrl,
      isCustom: true,
    };
  }
  state.allProDocs = {};
  for (const [k, v] of Object.entries({ ...state.bundledPro, ...state.customPro })) {
    state.allProDocs[k] = v.doc;
  }
}

function getAllProEntries() {
  return [...Object.values(state.bundledPro), ...Object.values(state.customPro)];
}

function rebuildProDropdownAndGrid() {
  const sel = $("proSelect");
  const curVal = sel.value || "auto";
  const entries = getAllProEntries();
  sel.innerHTML = `<option value="auto">プロ比較: 自動マッチング</option>` +
    entries.map((e) => `<option value="${e.meta.id}">${e.meta.title} (${TECHNIQUE_LABELS[e.meta.technique] || e.meta.technique})</option>`).join("");
  if ([...sel.options].some((o) => o.value === curVal)) sel.value = curVal;

  const grid = $("proGrid");
  grid.innerHTML = entries.map((e) => `
    <div class="pro-card">
      <div class="pro-video-box">
        ${e.videoUrl ? `<video src="${e.videoUrl}" muted playsinline loop preload="metadata" onmouseenter="this.play()" onmouseleave="this.pause()"></video>` : ""}
        <span class="pro-score-chip num">${e.meta.overall_score ?? "--"} pt</span>
      </div>
      <div class="pro-body">
        <div class="pro-title">${e.meta.title}</div>
        <div class="muted small">${e.meta.subtitle || ""}</div>
        <div class="chip-row">
          <span class="badge info">${TECHNIQUE_LABELS[e.meta.technique] || e.meta.technique}</span>
          <span class="badge good">${e.meta.camera_angle === "front" ? "正面" : "横"}</span>
          <span class="badge warn">${e.meta.handedness === "left" ? "左打ち" : "右打ち"}</span>
          ${e.isCustom ? `<span class="badge info">カスタム</span>` : ""}
        </div>
        <div class="pro-actions">
          <button class="btn btn-primary btn-use-pro" data-id="${e.meta.id}" type="button">解析で比較に使う</button>
          <button class="btn btn-ghost btn-dl-pro" data-id="${e.meta.id}" type="button">JSON</button>
          ${e.isCustom ? `<button class="btn btn-danger btn-del-pro" data-id="${e.meta.id}" type="button">削除</button>` : ""}
        </div>
      </div>
    </div>
  `).join("");

  grid.querySelectorAll(".btn-use-pro").forEach((b) =>
    b.addEventListener("click", () => {
      state.selectedProKey = b.dataset.id;
      $("proSelect").value = b.dataset.id;
      if (state.mineDoc) applyProReference(b.dataset.id);
      switchTab("analyze");
      showToast("比較用プロお手本を切り替えました");
    })
  );
  grid.querySelectorAll(".btn-dl-pro").forEach((b) =>
    b.addEventListener("click", () => {
      const entry = state.bundledPro[b.dataset.id] || state.customPro[b.dataset.id];
      if (entry) downloadJsonFile(entry.doc, `${entry.meta.id}.hymotion.json`);
    })
  );
  grid.querySelectorAll(".btn-del-pro").forEach((b) =>
    b.addEventListener("click", async () => {
      await deleteCustomProTemplate(b.dataset.id);
      await reloadCustomPro();
      rebuildProDropdownAndGrid();
      showToast("カスタムお手本を削除しました");
    })
  );
}

function applyProReference(proIdOrDoc, customTitle = null) {
  let targetDoc = null;
  let targetUrl = "";
  if (typeof proIdOrDoc === "string") {
    const entry = state.bundledPro[proIdOrDoc] || state.customPro[proIdOrDoc];
    if (!entry) return;
    targetDoc = entry.doc;
    targetUrl = entry.videoUrl;
  } else if (proIdOrDoc) {
    targetDoc = proIdOrDoc;
    targetUrl = "";
  }
  if (!state.mineDoc || !targetDoc) return;
  state.proDoc = targetDoc;
  state.proVideoUrl = targetUrl;
  const proVid = $("proVideoEl");
  if (targetUrl) {
    proVid.src = targetUrl;
    proVid.load();
  } else {
    proVid.removeAttribute("src");
  }
  const tech = state.mineDoc.meta.technique;
  state.mineDoc.comparison = compareWithReference(
    state.mineDoc.frames,
    state.mineDoc.summary,
    targetDoc,
    tech,
    state.rules
  );
  if (customTitle) state.mineDoc.comparison.pro_template_title = customTitle;
  renderDashboard();
  renderStageFrame();
  drawWaveformChart();
}

// Load demo sample (uses bundled wrist shot vs sweep pass or stride vs crossover so user immediately sees real dual video comparison)
async function loadDemoSample() {
  const mineEntry = state.bundledPro.pro_wrist_shot_side || Object.values(state.bundledPro)[0];
  const proEntry = state.bundledPro.pro_stride_side || Object.values(state.bundledPro)[1] || mineEntry;
  if (!mineEntry) return showToast("プロライブラリを読み込み中です");

  const mineCopy = structuredClone(mineEntry.doc);
  mineCopy.meta.clip_id = `demo_session_${Date.now()}`;
  mineCopy.meta.title = "サンプル実演（リストショット実写解析）";
  const tech = mineCopy.meta.technique;
  mineCopy.scores = computeScores(mineCopy.summary, tech, state.rules);
  mineCopy.comparison = compareWithReference(mineCopy.frames, mineCopy.summary, proEntry.doc, tech, state.rules);

  // Use wrist shot as pro comparison reference slightly time-shifted? Better: show wrist shot vs sweep pass so both real videos are distinct!
  const compareTarget = state.bundledPro.pro_sweep_pass_front || proEntry;
  mineCopy.comparison = compareWithReference(mineCopy.frames, mineCopy.summary, compareTarget.doc, tech, state.rules);

  await displayAnalysisResult(mineCopy, mineEntry.videoUrl, false, compareTarget.doc, compareTarget.videoUrl);
  await savePracticeSession(mineCopy).catch(() => {});
  await reloadHistory();
  showToast("サンプル実演を読み込みました（実写+骨格・5軸スコア・ピン操作をお試しください）");
}

async function analyzeUserVideoFile(file) {
  try {
    setProgress("動画デコード準備中...", 0.03);
    const extracted = await extractVideoFramesAndPose(file, (stage, p) => setProgress(stage, p));
    state.cachedFramesForRelock = extracted;

    const payload = {
      framesBuffers: extracted.framesBuffers,
      width: extracted.width,
      height: extracted.height,
      poseFramesPx: extracted.poseFramesPx,
      fps: extracted.fps,
      surfacePreset: state.surfacePreset,
      proTemplates: state.allProDocs,
      selectedTemplateKey: state.selectedProKey,
      autoTrim: true,
      clipId: `clip_${Date.now()}`,
      title: file.name.replace(/\.[^.]+$/, ""),
      rules: state.rules,
      headDownPitch: state.customizer.headPitchThresh,
    };

    const out = await callWorkerOrFallback("ANALYZE_FULL", payload, (stage, p) => setProgress(stage, p));
    const proEntry = state.bundledPro[out.proTemplateId] || state.customPro[out.proTemplateId] || Object.values(state.bundledPro)[0];
    setProgress(null, null);

    await displayAnalysisResult(out.result, extracted.videoUrl, extracted.ownsUrl, proEntry?.doc, proEntry?.videoUrl);
    await savePracticeSession(out.result).catch(() => {});
    await reloadHistory();
    showToast(`解析完了: ${TECHNIQUE_LABELS[out.result.meta.technique] || out.result.meta.technique} (${out.result.scores.overall}点)`);
  } catch (err) {
    setProgress(null, null);
    console.error(err);
    showToast(err.message || "解析に失敗しました");
  }
}

async function displayAnalysisResult(mineDoc, mineVideoUrl, mineOwnsUrl, proDoc, proVideoUrl) {
  stopPlayback();
  if (state.mineOwnsUrl && state.mineVideoUrl) URL.revokeObjectURL(state.mineVideoUrl);
  state.mineDoc = mineDoc;
  state.mineVideoUrl = mineVideoUrl;
  state.mineOwnsUrl = mineOwnsUrl;
  state.proDoc = proDoc || null;
  state.proVideoUrl = proVideoUrl || "";
  state.curFrame = 0;
  state.offsetFrames = 0;

  $("stageEmpty").classList.add("hidden");
  $("offsetSlider").value = "0";
  $("offsetVal").textContent = "0F";
  const maxF = Math.max(0, (mineDoc.frames?.length || 1) - 1);
  $("timelineSlider").max = String(maxF);
  $("timelineSlider").value = "0";

  const mv = $("mineVideoEl");
  const pv = $("proVideoEl");
  if (mineVideoUrl) { mv.src = mineVideoUrl; mv.load(); }
  if (proVideoUrl) { pv.src = proVideoUrl; pv.load(); } else { pv.removeAttribute("src"); }

  // Wait briefly for initial video frame readiness
  await new Promise((resolve) => {
    let done = false;
    const fin = () => { if (!done) { done = true; resolve(); } };
    setTimeout(fin, 450);
    mv.addEventListener("loadeddata", fin, { once: true });
  });

  renderDashboard();
  renderEventPins();
  drawWaveformChart();
  drawRadarChart();
  await seekSyncedVideos(0);
  renderStageFrame();
}

function renderEventPins() {
  const host = $("eventPinRow");
  const events = state.mineDoc?.events || [];
  if (!events.length) {
    host.innerHTML = `<span class="muted small">検出されたイベントピンはありません</span>`;
    return;
  }
  host.innerHTML = events.map((ev) => `
    <button class="pin-btn ${ev.severity || "info"}" data-frame="${ev.frame}" type="button">
      ${ev.label} <span class="num">(${ev.t.toFixed(1)}s)</span>
    </button>
  `).join("");
  host.querySelectorAll(".pin-btn").forEach((b) =>
    b.addEventListener("click", () => jumpToFrame(Number(b.dataset.frame)))
  );
}

function renderDashboard() {
  const doc = state.mineDoc;
  if (!doc) return;
  const tech = doc.meta?.technique || "stickhandling";
  $("detectedBadge").textContent = `${TECHNIQUE_LABELS[tech] || tech} ・ ${doc.meta?.camera_angle === "front" ? "正面" : "横"} ・ ${doc.meta?.handedness === "left" ? "左" : "右"}`;
  const overall = doc.scores?.overall ?? 0;
  $("overallScoreVal").textContent = String(overall);
  const circ = 314.16;
  const arc = $("scoreRingArc");
  arc.setAttribute("stroke-dashoffset", String(circ * (1 - overall / 100)));
  arc.style.stroke = overall >= 80 ? "#4ade80" : overall >= 62 ? "#22d3ee" : "#facc15";

  // KPIs tailored by category
  const s = doc.summary || {};
  const isShot = ["wrist_shot", "slap_shot", "sweep_pass"].includes(tech);
  const kpis = isShot
    ? [
        ["クイックリリース", `${Math.round(s.quick_release_ms || 0)} ms`],
        ["体重移動速度", `${(s.weight_transfer_vel || 0).toFixed(2)} TL/s`],
        ["トップハンド伸展", `${(s.top_hand_extension || 0).toFixed(2)} TL`],
        ["リリース視野率", `${Math.round((s.release_head_up_ratio || 0) * 100)}%`],
      ]
    : tech === "stickhandling"
    ? [
        ["ルックアップ率", `${Math.round((s.look_up_ratio || 0) * 100)}%`],
        ["パック可動幅", `${(s.puck_zone_width || 0).toFixed(2)} TL`],
        ["切り返しテンポ", `${(s.dribble_hz || 0).toFixed(2)} Hz`],
        ["平均膝屈曲角", `${(s.avg_knee_angle || 0).toFixed(1)}°`],
      ]
    : [
        ["平均膝屈曲角", `${(s.avg_knee_angle || 0).toFixed(1)}°`],
        ["上体前傾角", `${(s.avg_torso_lean_deg || 0).toFixed(1)}°`],
        ["左右対称性", `${(s.stride_symmetry_pct || 0).toFixed(0)}%`],
        ["重心上下ブレ", `${(s.hip_vertical_std || 0).toFixed(3)}`],
      ];
  $("kpiGrid").innerHTML = kpis.map(([l, v]) => `
    <div class="kpi-box"><div class="kpi-label">${l}</div><div class="kpi-val num">${v}</div></div>
  `).join("");

  // Diff cards
  const diffs = doc.comparison?.diffs || [];
  $("diffsList").innerHTML = diffs.map((d) => `
    <button class="diff-card ${d.severity}" data-frame="${d.worst_frame || 0}" type="button">
      <div class="diff-top">
        <strong>${d.label}</strong>
        <span class="badge ${d.severity}">${d.severity === "bad" ? "要改善" : d.severity === "warn" ? "注意" : "良好"}</span>
      </div>
      <div class="diff-msg">${d.message}</div>
    </button>
  `).join("");
  $("diffsList").querySelectorAll(".diff-card").forEach((c) =>
    c.addEventListener("click", () => jumpToFrame(Number(c.dataset.frame)))
  );

  drawRadarChart();
}

function drawRadarChart() {
  const canvas = $("radarCanvas");
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  const cx = w * 0.5;
  const cy = h * 0.54;
  const R = Math.min(w, h) * 0.34;
  const keys = ["stance", "rom_power", "vision", "tempo_release", "stability"];
  const labels = ["姿勢・膝", "可動/移動", "視野", "テンポ", "安定性"];
  const N = keys.length;

  const angleFor = (i) => -Math.PI / 2 + (i * 2 * Math.PI) / N;

  // Concentric pentagons
  ctx.strokeStyle = "rgba(148,163,184,0.18)";
  ctx.lineWidth = 1;
  for (const level of [0.25, 0.5, 0.75, 1.0]) {
    ctx.beginPath();
    for (let i = 0; i < N; i++) {
      const a = angleFor(i);
      const x = cx + Math.cos(a) * R * level;
      const y = cy + Math.sin(a) * R * level;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.stroke();
  }
  // Spokes + labels
  ctx.fillStyle = "#94a3b8";
  ctx.font = "11px -apple-system, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (let i = 0; i < N; i++) {
    const a = angleFor(i);
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R);
    ctx.stroke();
    ctx.fillText(labels[i], cx + Math.cos(a) * (R + 20), cy + Math.sin(a) * (R + 18));
  }

  const drawPoly = (axes, stroke, fill) => {
    if (!axes) return;
    ctx.beginPath();
    for (let i = 0; i < N; i++) {
      const a = angleFor(i);
      const val = clamp((axes[keys[i]] ?? 0) / 100, 0.08, 1);
      const x = cx + Math.cos(a) * R * val;
      const y = cy + Math.sin(a) * R * val;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 2;
    ctx.stroke();
  };

  if (state.proDoc?.scores?.axes) {
    drawPoly(state.proDoc.scores.axes, "#fb923c", "rgba(251,146,60,0.16)");
  }
  if (state.mineDoc?.scores?.axes) {
    drawPoly(state.mineDoc.scores.axes, "#22d3ee", "rgba(34,211,238,0.22)");
  }
}

function getProFrameIndexForMine(mineIdx) {
  const pf = state.proDoc?.frames || [];
  if (!pf.length) return 0;
  const dtw = state.mineDoc?.comparison?.dtw_align_map;
  const base = dtw && dtw[mineIdx] !== undefined ? dtw[mineIdx] : Math.round((mineIdx / Math.max(1, (state.mineDoc.frames.length - 1))) * (pf.length - 1));
  return clamp(base + state.offsetFrames, 0, pf.length - 1);
}

function drawSkeletonPx(ctx, frame, metaW, metaH, ox, oy, tw, th, color, isMine, trailFrames = []) {
  if (!frame?.pose_px) return;
  const sx = tw / (metaW || tw);
  const sy = th / (metaH || th);
  const map = (pt) => [ox + pt[0] * sx, oy + pt[1] * sy];

  ctx.save();
  if (state.customizer.showTrail && trailFrames.length > 1) {
    ctx.strokeStyle = "rgba(74, 222, 128, 0.72)";
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    trailFrames.forEach((tf, i) => {
      const pk = tf?.tracks_px?.puck;
      if (!pk) return;
      const [px, py] = map(pk);
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    });
    ctx.stroke();
  }

  const drawSkel = isMine ? state.customizer.showMineSkel : state.customizer.showProSkel;
  if (drawSkel) {
    ctx.strokeStyle = color;
    ctx.lineWidth = 3;
    ctx.lineCap = "round";
    for (const [a, b] of BONE_PAIRS) {
      const pa = frame.pose_px[a];
      const pb = frame.pose_px[b];
      if (!pa || !pb) continue;
      const [x1, y1] = map(pa);
      const [x2, y2] = map(pb);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }
    ctx.fillStyle = color;
    for (const k of ["nose", "l_shoulder", "r_shoulder", "l_wrist", "r_wrist", "l_hip", "r_hip", "l_knee", "r_knee", "l_ankle", "r_ankle"]) {
      const pt = frame.pose_px[k];
      if (!pt) continue;
      const [x, y] = map(pt);
      ctx.beginPath();
      ctx.arc(x, y, 3.8, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  if (state.customizer.showStick && frame.tracks_px) {
    const tr = frame.tracks_px;
    if (tr.stick_top && tr.blade_heel && tr.blade_toe) {
      ctx.strokeStyle = "#f1f5f9";
      ctx.lineWidth = 2.6;
      const p1 = map(tr.stick_top);
      const p2 = map(tr.blade_heel);
      const p3 = map(tr.blade_toe);
      ctx.beginPath();
      ctx.moveTo(p1[0], p1[1]);
      ctx.lineTo(p2[0], p2[1]);
      ctx.lineTo(p3[0], p3[1]);
      ctx.stroke();
    }
    if (tr.puck) {
      const [px, py] = map(tr.puck);
      ctx.fillStyle = "#4ade80";
      ctx.beginPath();
      ctx.arc(px, py, 5.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#05131a";
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  }
  ctx.restore();
}

function drawNormalizedSkeleton(ctx, frame, cx, cy, scale, color) {
  if (!frame?.pose_norm) return;
  const map = (pt) => [cx + pt[0] * scale, cy + pt[1] * scale];
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 3;
  ctx.lineCap = "round";
  for (const [a, b] of BONE_PAIRS) {
    const pa = frame.pose_norm[a];
    const pb = frame.pose_norm[b];
    if (!pa || !pb) continue;
    const [x1, y1] = map(pa);
    const [x2, y2] = map(pb);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }
  if (state.customizer.showStick && frame.tracks_norm) {
    const tr = frame.tracks_norm;
    if (tr.stick_top && tr.blade_heel && tr.blade_toe) {
      ctx.strokeStyle = color === "#22d3ee" ? "#e0f2fe" : "#ffedd5";
      ctx.lineWidth = 2.4;
      const p1 = map(tr.stick_top);
      const p2 = map(tr.blade_heel);
      const p3 = map(tr.blade_toe);
      ctx.beginPath();
      ctx.moveTo(p1[0], p1[1]);
      ctx.lineTo(p2[0], p2[1]);
      ctx.lineTo(p3[0], p3[1]);
      ctx.stroke();
    }
  }
  ctx.restore();
}

function renderStageFrame() {
  const canvas = $("stageCanvas");
  const ctx = canvas.getContext("2d");
  const cw = canvas.width;
  const ch = canvas.height;
  ctx.fillStyle = "#05080f";
  ctx.fillRect(0, 0, cw, ch);

  if (!state.mineDoc?.frames?.length) return;
  const mIdx = clamp(state.curFrame, 0, state.mineDoc.frames.length - 1);
  const mf = state.mineDoc.frames[mIdx];
  const pIdx = getProFrameIndexForMine(mIdx);
  const pf = state.proDoc?.frames?.[pIdx];
  const mv = $("mineVideoEl");
  const pv = $("proVideoEl");
  const mTrail = state.mineDoc.frames.slice(Math.max(0, mIdx - 12), mIdx + 1);
  const pTrail = state.proDoc?.frames?.slice(Math.max(0, pIdx - 12), pIdx + 1) || [];

  $("frameLabel").textContent = `${mIdx + 1} / ${state.mineDoc.frames.length}`;
  $("timelineSlider").value = String(mIdx);

  if (state.viewMode === "sidebyside") {
    const half = cw / 2 - 2;
    if (mv.readyState >= 2) ctx.drawImage(mv, 0, 0, half, ch);
    drawSkeletonPx(ctx, mf, state.mineDoc.meta?.video_width, state.mineDoc.meta?.video_height, 0, 0, half, ch, "#22d3ee", true, mTrail);

    ctx.fillStyle = "#1e293b";
    ctx.fillRect(half, 0, 4, ch);

    if (pv.readyState >= 2 && state.proVideoUrl) ctx.drawImage(pv, half + 4, 0, half, ch);
    if (pf) {
      if (pv.readyState >= 2 && state.proVideoUrl) {
        drawSkeletonPx(ctx, pf, state.proDoc.meta?.video_width, state.proDoc.meta?.video_height, half + 4, 0, half, ch, "#fb923c", false, pTrail);
      } else {
        drawNormalizedSkeleton(ctx, pf, half + 4 + half * 0.5, ch * 0.45, ch * 0.25, "#fb923c");
      }
    }

    // Labels
    ctx.fillStyle = "rgba(9,13,20,0.78)";
    ctx.fillRect(10, 10, 210, 48);
    ctx.fillRect(half + 14, 10, 220, 48);
    ctx.fillStyle = "#22d3ee";
    ctx.font = "bold 15px -apple-system, sans-serif";
    ctx.fillText("MINE (自分・実写＋骨格)", 18, 30);
    ctx.fillStyle = "#f1f5f9";
    ctx.font = "13px -apple-system, sans-serif";
    ctx.fillText(`膝 ${((mf.metrics.l_knee_angle + mf.metrics.r_knee_angle) * 0.5).toFixed(0)}° / 前傾 ${mf.metrics.torso_lean_deg.toFixed(0)}°`, 18, 49);

    ctx.fillStyle = "#fb923c";
    ctx.font = "bold 15px -apple-system, sans-serif";
    ctx.fillText(`PRO (${state.proDoc?.meta?.title?.slice(0, 12) || "お手本"})`, half + 22, 30);
    if (pf) {
      ctx.fillStyle = "#f1f5f9";
      ctx.font = "13px -apple-system, sans-serif";
      ctx.fillText(`膝 ${((pf.metrics.l_knee_angle + pf.metrics.r_knee_angle) * 0.5).toFixed(0)}° / 前傾 ${pf.metrics.torso_lean_deg.toFixed(0)}°`, half + 22, 49);
    }
  } else if (state.viewMode === "overlay") {
    if (mv.readyState >= 2) ctx.drawImage(mv, 0, 0, cw, ch);
    drawSkeletonPx(ctx, mf, state.mineDoc.meta?.video_width, state.mineDoc.meta?.video_height, 0, 0, cw, ch, "#22d3ee", true, mTrail);
    if (pf && state.customizer.showProSkel) {
      const hip = mf.pose_px.l_hip && mf.pose_px.r_hip
        ? [0.5 * (mf.pose_px.l_hip[0] + mf.pose_px.r_hip[0]), 0.5 * (mf.pose_px.l_hip[1] + mf.pose_px.r_hip[1])]
        : [cw * 0.5, ch * 0.5];
      const sh = mf.pose_px.l_shoulder && mf.pose_px.r_shoulder
        ? [0.5 * (mf.pose_px.l_shoulder[0] + mf.pose_px.r_shoulder[0]), 0.5 * (mf.pose_px.l_shoulder[1] + mf.pose_px.r_shoulder[1])]
        : [cw * 0.5, ch * 0.3];
      const sx = cw / (state.mineDoc.meta?.video_width || cw);
      const sy = ch / (state.mineDoc.meta?.video_height || ch);
      const torsoPx = Math.max(24, Math.hypot((hip[0] - sh[0]) * sx, (hip[1] - sh[1]) * sy));
      drawNormalizedSkeleton(ctx, pf, hip[0] * sx, hip[1] * sy, torsoPx, "rgba(251,146,60,0.85)");
    }
  } else {
    // Skeleton Focus mode (pelvis-centered normalized comparison)
    ctx.strokeStyle = "rgba(148,163,184,0.14)";
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(0, ch * 0.45); ctx.lineTo(cw, ch * 0.45); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(cw * 0.5, 0); ctx.lineTo(cw * 0.5, ch); ctx.stroke();
    if (pf && state.customizer.showProSkel) drawNormalizedSkeleton(ctx, pf, cw * 0.5, ch * 0.45, ch * 0.28, "rgba(251,146,60,0.88)");
    if (state.customizer.showMineSkel) drawNormalizedSkeleton(ctx, mf, cw * 0.5, ch * 0.45, ch * 0.28, "#22d3ee");
  }
}

function drawWaveformChart() {
  const canvas = $("waveCanvas");
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = "#090d14";
  ctx.fillRect(0, 0, w, h);

  const mf = state.mineDoc?.frames || [];
  if (!mf.length) return;
  const pf = state.proDoc?.frames || [];
  const metric = state.chartMetric;

  const extract = (f) => {
    if (!f?.metrics) return 0;
    if (metric === "knee") return 0.5 * (f.metrics.l_knee_angle + f.metrics.r_knee_angle);
    if (metric === "lean") return f.metrics.torso_lean_deg;
    if (metric === "head") return f.metrics.head_pitch_score;
    if (metric === "puck_x") return f.metrics.puck_x;
    return f.metrics.wrist_vel;
  };
  const mSeries = mf.map(extract);
  const pSeries = mf.map((_, i) => (pf.length ? extract(pf[getProFrameIndexForMine(i)]) : 0));
  const allVals = pf.length ? [...mSeries, ...pSeries] : mSeries;
  let lo = Math.min(...allVals);
  let hi = Math.max(...allVals);
  if (hi - lo < 0.05) { lo -= 0.5; hi += 0.5; }
  const padL = 44;
  const padR = 16;
  const padT = 18;
  const padB = 22;
  const xOf = (i) => padL + (i / Math.max(1, mf.length - 1)) * (w - padL - padR);
  const yOf = (v) => padT + (1 - (v - lo) / (hi - lo)) * (h - padT - padB);

  // Horizontal grid ticks
  ctx.strokeStyle = "rgba(148,163,184,0.12)";
  ctx.fillStyle = "#94a3b8";
  ctx.font = "11px -apple-system, sans-serif";
  ctx.textAlign = "right";
  for (let t = 0; t <= 2; t++) {
    const val = lo + ((hi - lo) * t) / 2;
    const y = yOf(val);
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
    ctx.fillText(val.toFixed(metric === "head" || metric === "puck_x" ? 2 : 0), padL - 6, y + 4);
  }

  const drawLine = (arr, color, dash = []) => {
    ctx.save();
    ctx.setLineDash(dash);
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    arr.forEach((v, i) => {
      const x = xOf(i);
      const y = yOf(v);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.restore();
  };

  if (pf.length) drawLine(pSeries, "#fb923c", [6, 4]);
  drawLine(mSeries, "#22d3ee");

  // Playhead
  const cx = xOf(state.curFrame);
  ctx.strokeStyle = "#4ade80";
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(cx, padT); ctx.lineTo(cx, h - padB); ctx.stroke();
}

async function seekSyncedVideos(mineIdx) {
  const mv = $("mineVideoEl");
  const pv = $("proVideoEl");
  const mf = state.mineDoc?.frames?.[mineIdx];
  const pIdx = getProFrameIndexForMine(mineIdx);
  const pf = state.proDoc?.frames?.[pIdx];
  const seekOne = (vid, t) =>
    new Promise((resolve) => {
      if (!vid?.src || !Number.isFinite(t)) return resolve();
      const target = Math.max(0, Math.min((vid.duration || 10) - 0.03, t));
      if (Math.abs(vid.currentTime - target) < 0.02) return resolve();
      const timer = setTimeout(resolve, 120);
      vid.addEventListener("seeked", () => { clearTimeout(timer); resolve(); }, { once: true });
      try { vid.currentTime = target; } catch { clearTimeout(timer); resolve(); }
    });
  await Promise.all([
    seekOne(mv, mf?.video_t ?? mf?.t ?? 0),
    seekOne(pv, pf?.video_t ?? pf?.t ?? 0),
  ]);
}

async function jumpToFrame(idx) {
  if (!state.mineDoc?.frames?.length) return;
  state.curFrame = clamp(Math.round(idx), 0, state.mineDoc.frames.length - 1);
  await seekSyncedVideos(state.curFrame);
  renderStageFrame();
  drawWaveformChart();
}

function togglePlayback() {
  if (!state.mineDoc?.frames?.length) return;
  if (state.playing) {
    stopPlayback();
  } else {
    state.playing = true;
    $("playPauseBtn").textContent = "❚❚";
    state.lastTick = performance.now();
    const tick = (now) => {
      if (!state.playing) return;
      const fps = state.mineDoc.meta?.fps || 30;
      const dt = (now - state.lastTick) / 1000;
      if (dt >= (1 / fps) / state.speed) {
        state.lastTick = now;
        state.curFrame = (state.curFrame + 1) % state.mineDoc.frames.length;
        const mv = $("mineVideoEl");
        const pv = $("proVideoEl");
        const mf = state.mineDoc.frames[state.curFrame];
        const pf = state.proDoc?.frames?.[getProFrameIndexForMine(state.curFrame)];
        if (mv.src && mf) mv.currentTime = Math.min((mv.duration || 10) - 0.03, mf.video_t ?? mf.t ?? 0);
        if (pv.src && pf) pv.currentTime = Math.min((pv.duration || 10) - 0.03, pf.video_t ?? pf.t ?? 0);
        renderStageFrame();
        drawWaveformChart();
      }
      state.rafId = requestAnimationFrame(tick);
    };
    state.rafId = requestAnimationFrame(tick);
  }
}

function stopPlayback() {
  state.playing = false;
  $("playPauseBtn").textContent = "▶";
  if (state.rafId) {
    cancelAnimationFrame(state.rafId);
    state.rafId = null;
  }
}

// 1-Tap Puck Re-Lock handler
async function handleStageClickForRelock(e) {
  if (!state.relockMode || !state.mineDoc) return;
  const canvas = $("stageCanvas");
  const rect = canvas.getBoundingClientRect();
  const nx = (e.clientX - rect.left) / rect.width;
  const ny = (e.clientY - rect.top) / rect.height;
  // In side-by-side mode only left half is Mine
  const relX = state.viewMode === "sidebyside" ? nx * 2 : nx;
  if (relX < 0 || relX > 1) return showToast("左側の自分の動画上のパックをタップしてください");

  const mw = state.mineDoc.meta?.video_width || 480;
  const mh = state.mineDoc.meta?.video_height || 270;
  const px = relX * mw;
  const py = ny * mh;

  // Sample HSV at tap point from mineVideoEl
  const tmp = document.createElement("canvas");
  tmp.width = mw;
  tmp.height = mh;
  const tctx = tmp.getContext("2d");
  tctx.drawImage($("mineVideoEl"), 0, 0, mw, mh);
  const d = tctx.getImageData(clamp(Math.round(px), 0, mw - 1), clamp(Math.round(py), 0, mh - 1), 1, 1).data;
  const hsv = rgbToHsv(d[0], d[1], d[2]);

  state.relockMode = false;
  $("relockBtn").classList.remove("active");
  $("relockBanner").classList.add("hidden");

  if (!state.cachedFramesForRelock && !worker) {
    showToast("このサンプルには生フレームキャッシュがありません。自分の動画で再ロックできます。");
    return;
  }
  try {
    setProgress("前後フレームへパック再追跡中...", 0.6);
    const out = await callWorkerOrFallback("RELOCK_PUCK", {
      tapSeed: { frameIdx: state.curFrame, x: px, y: py, hsv },
      existingResult: state.mineDoc,
      proTemplate: state.proDoc,
      rules: state.rules,
      headDownPitch: state.customizer.headPitchThresh,
    });
    state.mineDoc = out.result;
    setProgress(null, null);
    renderDashboard();
    renderEventPins();
    renderStageFrame();
    drawWaveformChart();
    showToast("パックを再ロックして前後フレームを追跡し直しました！");
  } catch (err) {
    setProgress(null, null);
    showToast(err.message || "パック再ロックには動画選択が必要です");
  }
}

// History & Growth Chart
async function reloadHistory() {
  state.sessions = await listPracticeSessions();
  $("historyCount").textContent = `${state.sessions.length}件`;
  const host = $("historyList");
  if (!state.sessions.length) {
    host.innerHTML = `<div class="empty-note">解析を実行すると、自動的に練習ログが端末のIndexedDBに保存されます。</div>`;
  } else {
    host.innerHTML = state.sessions.map((s) => `
      <div class="history-row">
        <div>
          <strong>${s.title}</strong>
          <div class="muted small">${TECHNIQUE_LABELS[s.technique] || s.technique} ・ ${new Date(s.created_at).toLocaleString("ja-JP")} ・ 膝 ${(s.summary?.avg_knee_angle ?? 0).toFixed(1)}° ・ 視野 ${Math.round((s.summary?.look_up_ratio ?? 0) * 100)}%</div>
        </div>
        <div class="control-group">
          <span class="badge ${s.overall >= 80 ? "good" : "info"} num">${s.overall} pt</span>
          <button class="btn btn-secondary btn-compare-past" data-id="${s.id}" type="button">過去の自分と比較</button>
          <button class="btn btn-ghost btn-dl-hist" data-id="${s.id}" type="button">JSON</button>
          <button class="btn btn-danger btn-del-hist" data-id="${s.id}" type="button">削除</button>
        </div>
      </div>
    `).join("");

    host.querySelectorAll(".btn-compare-past").forEach((b) =>
      b.addEventListener("click", () => {
        const s = state.sessions.find((x) => x.id === b.dataset.id);
        if (!s) return;
        if (!state.mineDoc) {
          displayAnalysisResult(s.doc, "", false, Object.values(state.bundledPro)[0]?.doc, Object.values(state.bundledPro)[0]?.videoUrl);
        } else {
          applyProReference(s.doc, `過去の自分 (${s.title})`);
        }
        switchTab("analyze");
        showToast("過去のセッションを比較対象に読み込みました");
      })
    );
    host.querySelectorAll(".btn-dl-hist").forEach((b) =>
      b.addEventListener("click", () => {
        const s = state.sessions.find((x) => x.id === b.dataset.id);
        if (s) downloadJsonFile(s.doc, `${s.id}.hymotion.json`);
      })
    );
    host.querySelectorAll(".btn-del-hist").forEach((b) =>
      b.addEventListener("click", async () => {
        await deletePracticeSession(b.dataset.id);
        await reloadHistory();
      })
    );
  }
  renderGrowthChart();
}

function renderGrowthChart() {
  const canvas = $("growthCanvas");
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  const w = canvas.width;
  const h = canvas.height;
  ctx.fillStyle = "#090d14";
  ctx.fillRect(0, 0, w, h);

  const items = [...state.sessions].reverse();
  if (!items.length) {
    ctx.fillStyle = "#94a3b8";
    ctx.font = "14px -apple-system, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("練習ログが溜まると、総合スコアとルックアップ率の成長グラフがここに描画されます。", w / 2, h / 2);
    return;
  }

  const pad = { l: 48, r: 22, t: 26, b: 28 };
  const xOf = (i) => pad.l + (items.length === 1 ? (w - pad.l - pad.r) / 2 : (i / (items.length - 1)) * (w - pad.l - pad.r));
  const yOf = (v) => pad.t + (1 - clamp(v, 0, 100) / 100) * (h - pad.t - pad.b);

  ctx.strokeStyle = "rgba(148,163,184,0.14)";
  ctx.fillStyle = "#94a3b8";
  ctx.font = "11px -apple-system, sans-serif";
  ctx.textAlign = "right";
  for (const tick of [0, 50, 100]) {
    ctx.beginPath(); ctx.moveTo(pad.l, yOf(tick)); ctx.lineTo(w - pad.r, yOf(tick)); ctx.stroke();
    ctx.fillText(String(tick), pad.l - 8, yOf(tick) + 4);
  }

  const plot = (vals, color) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    vals.forEach((v, i) => {
      const x = xOf(i);
      const y = yOf(v);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.fillStyle = color;
    vals.forEach((v, i) => {
      ctx.beginPath(); ctx.arc(xOf(i), yOf(v), 4.5, 0, Math.PI * 2); ctx.fill();
    });
  };
  plot(items.map((s) => s.overall || 0), "#22d3ee");
  plot(items.map((s) => Math.round((s.summary?.look_up_ratio ?? 0) * 100)), "#4ade80");

  ctx.textAlign = "left";
  ctx.fillStyle = "#22d3ee";
  ctx.fillText("● 総合スコア (0-100)", pad.l, 15);
  ctx.fillStyle = "#4ade80";
  ctx.fillText("● ルックアップ率 (%)", pad.l + 150, 15);
}

// Event Wiring
function wireEvents() {
  document.querySelectorAll(".tab-btn").forEach((b) =>
    b.addEventListener("click", () => switchTab(b.dataset.tab))
  );

  $("mineVideoInput").addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (file) analyzeUserVideoFile(file);
    e.target.value = "";
  });
  $("demoSampleBtn").addEventListener("click", loadDemoSample);

  $("surfaceChips").querySelectorAll(".chip").forEach((c) =>
    c.addEventListener("click", () => {
      $("surfaceChips").querySelectorAll(".chip").forEach((x) => x.classList.remove("active"));
      c.classList.add("active");
      state.surfacePreset = c.dataset.surface;
    })
  );

  $("proSelect").addEventListener("change", (e) => {
    state.selectedProKey = e.target.value;
    if (state.mineDoc && e.target.value !== "auto") {
      applyProReference(e.target.value);
    }
  });

  $("viewModeSeg").querySelectorAll(".seg-btn").forEach((b) =>
    b.addEventListener("click", () => {
      $("viewModeSeg").querySelectorAll(".seg-btn").forEach((x) => x.classList.remove("active"));
      b.classList.add("active");
      state.viewMode = b.dataset.mode;
      renderStageFrame();
    })
  );

  $("playPauseBtn").addEventListener("click", togglePlayback);
  $("prevFrameBtn").addEventListener("click", () => jumpToFrame(state.curFrame - 1));
  $("nextFrameBtn").addEventListener("click", () => jumpToFrame(state.curFrame + 1));
  $("timelineSlider").addEventListener("input", (e) => jumpToFrame(Number(e.target.value)));

  $("speedChips").querySelectorAll(".chip").forEach((c) =>
    c.addEventListener("click", () => {
      $("speedChips").querySelectorAll(".chip").forEach((x) => x.classList.remove("active"));
      c.classList.add("active");
      state.speed = Number(c.dataset.speed);
    })
  );

  $("offsetSlider").addEventListener("input", (e) => {
    state.offsetFrames = Number(e.target.value);
    $("offsetVal").textContent = `${state.offsetFrames >= 0 ? "+" : ""}${state.offsetFrames}F`;
    seekSyncedVideos(state.curFrame).then(() => {
      renderStageFrame();
      drawWaveformChart();
    });
  });

  $("relockBtn").addEventListener("click", () => {
    state.relockMode = !state.relockMode;
    $("relockBtn").classList.toggle("active", state.relockMode);
    $("relockBanner").classList.toggle("hidden", !state.relockMode);
  });
  $("stageCanvas").addEventListener("click", handleStageClickForRelock);

  $("exportVideoBtn").addEventListener("click", async () => {
    if (!state.mineDoc) return showToast("先に動画を解析またはサンプル実演を再生してください");
    try {
      stopPlayback();
      setProgress("比較動画を端末内でエンコード中...", 0.05);
      const { blob, filename } = await exportComparisonVideo(
        state.mineDoc, $("mineVideoEl"), state.proDoc, $("proVideoEl"),
        (pct) => setProgress(`比較動画を書き出し中 (${pct}%)...`, pct / 100)
      );
      setProgress(null, null);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      showToast(`書き出し完了: ${filename}`);
    } catch (e) {
      setProgress(null, null);
      showToast(e.message || "動画書き出しに失敗しました");
    }
  });

  $("chartMetricChips").querySelectorAll(".chip").forEach((c) =>
    c.addEventListener("click", () => {
      $("chartMetricChips").querySelectorAll(".chip").forEach((x) => x.classList.remove("active"));
      c.classList.add("active");
      state.chartMetric = c.dataset.metric;
      drawWaveformChart();
    })
  );

  // Pro Registration
  $("proVideoInput").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const status = $("proImportStatus");
    try {
      const title = $("proTitleInput").value.trim() || file.name.replace(/\.[^.]+$/, "");
      const tech = $("proTechOverride").value;
      status.textContent = "解析・登録を開始しています...";
      const doc = await importProVideoFile(file, { title, techniqueOverride: tech, rules: state.rules }, (st, p) => {
        status.textContent = `${st} (${Math.round(p * 100)}%)`;
      });
      await reloadCustomPro();
      rebuildProDropdownAndGrid();
      $("proTitleInput").value = "";
      status.textContent = `✅ 「${doc.meta.title}」をプロお手本に登録しました（${doc.meta.frame_count}フレーム）`;
      showToast("プロお手本に登録しました");
    } catch (err) {
      status.textContent = `エラー: ${err.message}`;
      showToast(err.message);
    }
    e.target.value = "";
  });

  // History JSON Export/Import
  $("exportJsonBtn").addEventListener("click", () => {
    if (state.mineDoc) downloadJsonFile(state.mineDoc);
    else showToast("出力する解析結果がありません");
  });
  $("importJsonInput").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const doc = JSON.parse(await file.text());
      if (!doc.frames || !doc.summary) throw new Error("hymotion-v2 JSON形式ではありません");
      await savePracticeSession(doc);
      await reloadHistory();
      const proEntry = Object.values(state.bundledPro).find((p) => p.meta.technique === doc.meta?.technique) || Object.values(state.bundledPro)[0];
      await displayAnalysisResult(doc, "", false, proEntry?.doc, proEntry?.videoUrl);
      switchTab("analyze");
      showToast("JSONデータをインポートしました");
    } catch (err) {
      showToast(err.message || "JSON読込エラー");
    }
    e.target.value = "";
  });

  // GitHub optional sync
  const cfg = loadGitHubSyncConfig();
  $("syncRepoInput").value = cfg.repo || "";
  $("syncPathInput").value = cfg.path || "user_sync/history.json";
  $("syncTokenInput").value = cfg.token || "";
  const readCfg = () => ({
    repo: $("syncRepoInput").value.trim(),
    path: $("syncPathInput").value.trim(),
    token: $("syncTokenInput").value.trim(),
  });
  $("syncSaveBtn").addEventListener("click", () => { saveGitHubSyncConfig(readCfg()); showToast("同期設定を保存しました"); });
  $("syncPushBtn").addEventListener("click", async () => {
    try {
      const c = readCfg(); saveGitHubSyncConfig(c);
      const cnt = await pushHistoryToGitHub(state.sessions, c);
      $("syncStatus").textContent = `✅ GitHubへ ${cnt} 件のログを送信しました`;
    } catch (err) { $("syncStatus").textContent = `エラー: ${err.message}`; }
  });
  $("syncPullBtn").addEventListener("click", async () => {
    try {
      const c = readCfg(); saveGitHubSyncConfig(c);
      const cnt = await pullHistoryFromGitHub(c);
      await reloadHistory();
      $("syncStatus").textContent = `✅ GitHubから ${cnt} 件のログを取得しました`;
    } catch (err) { $("syncStatus").textContent = `エラー: ${err.message}`; }
  });

  // Customizer Modal
  const closeModal = () => $("customizerModal").classList.add("hidden");
  $("openCustomizerBtn").addEventListener("click", () => $("customizerModal").classList.remove("hidden"));
  $("closeCustomizerBtn").addEventListener("click", closeModal);
  $("closeCustomizerBackdrop").addEventListener("click", closeModal);

  $("optShowMineSkel").addEventListener("change", (e) => { state.customizer.showMineSkel = e.target.checked; renderStageFrame(); });
  $("optShowProSkel").addEventListener("change", (e) => { state.customizer.showProSkel = e.target.checked; renderStageFrame(); });
  $("optShowStick").addEventListener("change", (e) => { state.customizer.showStick = e.target.checked; renderStageFrame(); });
  $("optShowTrail").addEventListener("change", (e) => { state.customizer.showTrail = e.target.checked; renderStageFrame(); });
  $("optPitchSlider").addEventListener("input", (e) => {
    state.customizer.headPitchThresh = Number(e.target.value);
    $("optPitchVal").textContent = state.customizer.headPitchThresh.toFixed(2);
    syncLiveConfig();
  });
  $("optKneeSlider").addEventListener("input", (e) => {
    state.customizer.kneeAlertThresh = Number(e.target.value);
    $("optKneeVal").textContent = `${state.customizer.kneeAlertThresh}°`;
    syncLiveConfig();
  });
  $("optCoolSlider").addEventListener("input", (e) => {
    state.customizer.cooldownSec = Number(e.target.value);
    $("optCoolVal").textContent = `${state.customizer.cooldownSec.toFixed(1)}s`;
    syncLiveConfig();
  });
}

async function boot() {
  initWorker();
  initLiveCoach();
  wireEvents();
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }
  await loadLibraryData();
}

boot();
