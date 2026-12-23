/**
 * On-device dual "Mine Real+Skeleton vs Pro Real+Skeleton" comparison video exporter (1280x720).
 * Uses offscreen Canvas + captureStream + MediaRecorder preferring MP4/H.264 with WebM/VP9 fallback.
 */
const BONE_PAIRS = [
  ["l_shoulder", "r_shoulder"], ["l_shoulder", "l_elbow"], ["l_elbow", "l_wrist"],
  ["r_shoulder", "r_elbow"], ["r_elbow", "r_wrist"], ["l_shoulder", "l_hip"],
  ["r_shoulder", "r_hip"], ["l_hip", "r_hip"], ["l_hip", "l_knee"],
  ["l_knee", "l_ankle"], ["r_hip", "r_knee"], ["r_knee", "r_ankle"],
  ["l_ankle", "l_foot"], ["r_ankle", "r_foot"],
];

function drawOverlay(ctx, frame, metaW, metaH, ox, oy, tw, th, skColor, label) {
  if (!frame?.pose_px) return;
  const sx = tw / (metaW || tw);
  const sy = th / (metaH || th);
  const map = (pt) => [ox + pt[0] * sx, oy + pt[1] * sy];

  ctx.save();
  ctx.lineWidth = 3;
  ctx.lineCap = "round";
  ctx.strokeStyle = skColor;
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
  // Stick + blade
  const tr = frame.tracks_px;
  if (tr?.stick_top && tr?.blade_heel && tr?.blade_toe) {
    ctx.strokeStyle = "#e2e8f0";
    ctx.lineWidth = 2.5;
    const p1 = map(tr.stick_top);
    const p2 = map(tr.blade_heel);
    const p3 = map(tr.blade_toe);
    ctx.beginPath();
    ctx.moveTo(p1[0], p1[1]);
    ctx.lineTo(p2[0], p2[1]);
    ctx.lineTo(p3[0], p3[1]);
    ctx.stroke();
  }
  // Puck
  if (tr?.puck) {
    const [px, py] = map(tr.puck);
    ctx.fillStyle = "#4ade80";
    ctx.beginPath();
    ctx.arc(px, py, 6, 0, Math.PI * 2);
    ctx.fill();
  }
  // Corner badge
  ctx.fillStyle = "rgba(9, 13, 20, 0.78)";
  ctx.fillRect(ox + 14, oy + 14, 190, 48);
  ctx.fillStyle = skColor;
  ctx.font = "bold 16px -apple-system, system-ui, sans-serif";
  ctx.fillText(label, ox + 24, oy + 36);
  ctx.fillStyle = "#e2e8f0";
  ctx.font = "13px -apple-system, system-ui, sans-serif";
  const knee = ((frame.metrics.l_knee_angle + frame.metrics.r_knee_angle) * 0.5).toFixed(0);
  ctx.fillText(`膝 ${knee}°  前傾 ${frame.metrics.torso_lean_deg.toFixed(0)}°`, ox + 24, oy + 54);
  ctx.restore();
}

export async function exportComparisonVideo(mineDoc, mineVideoEl, proDoc, proVideoEl, onProgress = () => {}) {
  const width = 1280;
  const height = 720;
  const halfW = width / 2;
  const stageTop = 64;
  const stageH = height - stageTop - 52;

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");

  const preferredMimes = [
    "video/mp4;codecs=avc1.42E01E",
    "video/mp4",
    "video/webm;codecs=vp9",
    "video/webm;codecs=vp8",
    "video/webm",
  ];
  const mimeType = preferredMimes.find((m) => window.MediaRecorder?.isTypeSupported?.(m)) || "";
  if (!window.MediaRecorder || !canvas.captureStream) {
    throw new Error("このブラウザは動画書き出し（MediaRecorder）に対応していません。iOSアプリ版をお使いください。");
  }

  const stream = canvas.captureStream(30);
  const recorder = mimeType ? new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 3_500_000 }) : new MediaRecorder(stream);
  const chunks = [];
  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };

  const donePromise = new Promise((resolve) => {
    recorder.onstop = () => {
      const ext = mimeType.includes("mp4") ? "mp4" : "webm";
      const blob = new Blob(chunks, { type: mimeType || "video/webm" });
      resolve({ blob, filename: `HockeyMotion_compare_${Date.now()}.${ext}` });
    };
  });

  const frames = mineDoc.frames || [];
  const proFrames = proDoc?.frames || [];
  const dtwMap = mineDoc.comparison?.dtw_align_map || [];
  const step = Math.max(1, Math.floor(frames.length / 90)); // ~3s-4s smooth fast export
  const totalOut = Math.ceil(frames.length / step);

  mineVideoEl.pause();
  proVideoEl.pause();
  recorder.start(200);

  const seekVideo = (vid, sec) =>
    new Promise((resolve) => {
      if (!vid || !vid.src || !Number.isFinite(sec)) {
        resolve();
        return;
      }
      const clamped = Math.max(0, Math.min((vid.duration || 10) - 0.04, sec));
      if (Math.abs(vid.currentTime - clamped) < 0.015) {
        resolve();
        return;
      }
      const timer = setTimeout(resolve, 180);
      const onSeek = () => {
        clearTimeout(timer);
        vid.removeEventListener("seeked", onSeek);
        resolve();
      };
      vid.addEventListener("seeked", onSeek);
      try {
        vid.currentTime = clamped;
      } catch {
        clearTimeout(timer);
        resolve();
      }
    });

  for (let k = 0; k < totalOut; k++) {
    const idx = Math.min(frames.length - 1, k * step);
    const mf = frames[idx];
    const pIdx = proFrames.length ? Math.min(proFrames.length - 1, dtwMap[idx] ?? idx) : 0;
    const pf = proFrames[pIdx];

    await Promise.all([
      seekVideo(mineVideoEl, mf?.video_t ?? mf?.t ?? 0),
      seekVideo(proVideoEl, pf?.video_t ?? pf?.t ?? 0),
    ]);

    // Header
    ctx.fillStyle = "#090d14";
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = "#111824";
    ctx.fillRect(0, 0, width, stageTop);
    ctx.fillStyle = "#22d3ee";
    ctx.font = "bold 24px -apple-system, system-ui, sans-serif";
    ctx.fillText("HockeyMotion", 22, 41);
    ctx.fillStyle = "#cbd5e1";
    ctx.font = "16px -apple-system, system-ui, sans-serif";
    ctx.fillText(`${mineDoc.meta?.title || mineDoc.meta?.technique}  |  総合スコア ${mineDoc.scores?.overall ?? "--"} / 100`, 200, 40);

    // Left: Mine Real + Skeleton
    if (mineVideoEl.readyState >= 2) {
      ctx.drawImage(mineVideoEl, 0, stageTop, halfW - 2, stageH);
    }
    drawOverlay(ctx, mf, mineDoc.meta?.video_width, mineDoc.meta?.video_height, 0, stageTop, halfW - 2, stageH, "#22d3ee", "MINE (自分)");

    // Divider
    ctx.fillStyle = "#1e293b";
    ctx.fillRect(halfW - 2, stageTop, 4, stageH);

    // Right: Pro Real + Skeleton
    if (proVideoEl.readyState >= 2) {
      ctx.drawImage(proVideoEl, halfW + 2, stageTop, halfW - 2, stageH);
    }
    drawOverlay(ctx, pf, proDoc?.meta?.video_width, proDoc?.meta?.video_height, halfW + 2, stageTop, halfW - 2, stageH, "#fb923c", "PRO (お手本)");

    // Footer tip + progress bar
    const tip = mineDoc.comparison?.diffs?.[0]?.message || "";
    ctx.fillStyle = "#111824";
    ctx.fillRect(0, height - 52, width, 52);
    ctx.fillStyle = "#e2e8f0";
    ctx.font = "15px -apple-system, system-ui, sans-serif";
    ctx.fillText(tip.slice(0, 62), 22, height - 20);

    onProgress(Math.round(((k + 1) / totalOut) * 100));
    await new Promise((r) => setTimeout(r, 34));
  }

  recorder.stop();
  return donePromise;
}
