/**
 * Web Worker for non-blocking OpticalFlow+NCC+HSV+Kalman tracking, 6-technique classification,
 * hymotion-v2 metric extraction, 5-axis radar scoring, and instant 1-tap puck re-lock.
 */
import {
  autoDetectClipAttributes,
  compareWithReference,
  computeScores,
  detectActiveRange,
  estimateStickPoints,
  Kalman2D,
  normalizeAndComputeMetrics,
  trackPuckSequence,
} from "../js/analysis-core.js";

let cachedFramesRgba = [];
let cachedWidth = 0;
let cachedHeight = 0;
let cachedPoseFramesPx = [];
let cachedStickFramesPx = [];
let cachedFps = 30;

function runFullPipeline(payload, onProgress = () => {}) {
  const {
    framesBuffers,
    width,
    height,
    poseFramesPx,
    stickFramesPx,
    fps,
    surfacePreset,
    proTemplates,
    selectedTemplateKey,
    autoTrim,
    clipId,
    title,
    rules,
    headDownPitch,
  } = payload;

  cachedFramesRgba = framesBuffers.map((buf) => (buf instanceof Uint8ClampedArray ? buf : new Uint8ClampedArray(buf)));
  cachedWidth = width;
  cachedHeight = height;
  cachedPoseFramesPx = poseFramesPx;
  cachedFps = fps;

  // Refine stick/blade points with Sobel gradient if not already provided
  if (stickFramesPx && stickFramesPx.length === poseFramesPx.length) {
    cachedStickFramesPx = stickFramesPx;
  } else {
    const sk = {
      stick_top: new Kalman2D(),
      stick_mid: new Kalman2D(),
      blade_heel: new Kalman2D(),
      blade_toe: new Kalman2D(),
    };
    cachedStickFramesPx = poseFramesPx.map((pose, i) =>
      estimateStickPoints(pose, cachedFramesRgba[i], width, height, sk)
    );
  }

  onProgress("ハイブリッドパック追跡 (LKフロー + NCC + HSV + Kalman)...", 0.78);
  const puckTracksPx = trackPuckSequence(cachedFramesRgba, width, height, cachedPoseFramesPx, {
    surfacePreset,
  });

  onProgress("6種目・利き手・アクティブ区間を自動判定...", 0.86);
  const autoAttr = autoDetectClipAttributes(cachedPoseFramesPx, puckTracksPx, fps);
  const range = autoTrim
    ? detectActiveRange(cachedPoseFramesPx, puckTracksPx, fps)
    : { startIdx: 0, endIdx: Math.max(0, cachedPoseFramesPx.length - 1) };

  const slicePose = cachedPoseFramesPx.slice(range.startIdx, range.endIdx + 1);
  const sliceStick = cachedStickFramesPx.slice(range.startIdx, range.endIdx + 1);
  const slicePuck = puckTracksPx.slice(range.startIdx, range.endIdx + 1);

  const selKey = selectedTemplateKey || "auto";
  let proTemplate = null;
  let tech = autoAttr.technique;
  if (selKey === "auto") {
    proTemplate = Object.values(proTemplates).find((t) => t?.meta?.technique === tech)
      || Object.values(proTemplates)[0];
  } else {
    proTemplate = proTemplates[selKey]
      || Object.values(proTemplates).find((t) => t?.meta?.clip_id === selKey || t?.meta?.technique === selKey)
      || Object.values(proTemplates)[0];
    if (proTemplate?.meta?.technique) tech = proTemplate.meta.technique;
  }

  const proHand = proTemplate?.meta?.handedness || "right";
  const mirrorX = autoAttr.handedness !== proHand;

  onProgress("DTW同期・5軸スコア算出・改善診断...", 0.94);
  const { frames, summary, events } = normalizeAndComputeMetrics(slicePose, sliceStick, slicePuck, {
    fps,
    mirrorX,
    technique: tech,
    headDownPitch: headDownPitch ?? 0.18,
  });

  frames.forEach((f, idx) => {
    f.video_t = Number(((range.startIdx + idx) / fps).toFixed(4));
  });

  const scores = computeScores(summary, tech, rules);
  const comparison = compareWithReference(frames, summary, proTemplate, tech, rules);

  const result = {
    format_version: "hymotion-v2",
    meta: {
      clip_id: clipId || `clip_${Date.now()}`,
      title: title || `${tech} 練習クリップ`,
      surface: surfacePreset === "ice_black" ? "ice" : "inline",
      surface_preset: surfacePreset || "auto",
      technique: tech,
      camera_angle: autoAttr.camera_angle,
      handedness: autoAttr.handedness,
      mirrored: mirrorX,
      fps,
      frame_count: frames.length,
      trim_start_frame: range.startIdx,
      trim_end_frame: range.endIdx,
      video_width: width,
      video_height: height,
      scale_unit: "torso_length",
      created_at: new Date().toISOString(),
    },
    scores,
    summary,
    events,
    frames,
    comparison,
  };

  return { result, selectedTech: tech, autoAttr, proTemplateId: proTemplate?.meta?.clip_id };
}

function runRelockPipeline(payload) {
  const { tapSeed, existingResult, proTemplate, rules, headDownPitch } = payload;
  if (!cachedFramesRgba.length) {
    throw new Error("動画フレームキャッシュがありません。動画を再選択してください。");
  }
  const trimStart = existingResult.meta?.trim_start_frame || 0;
  const trimEnd = existingResult.meta?.trim_end_frame ?? cachedPoseFramesPx.length - 1;
  const globalSeed = {
    frameIdx: Math.max(0, Math.min(cachedFramesRgba.length - 1, trimStart + tapSeed.frameIdx)),
    x: tapSeed.x,
    y: tapSeed.y,
    hsv: tapSeed.hsv,
  };

  const puckTracksPx = trackPuckSequence(
    cachedFramesRgba,
    cachedWidth,
    cachedHeight,
    cachedPoseFramesPx,
    { surfacePreset: existingResult.meta?.surface_preset || "auto", tapSeed: globalSeed }
  );

  const tech = existingResult.meta.technique;
  const { frames, summary, events } = normalizeAndComputeMetrics(
    cachedPoseFramesPx.slice(trimStart, trimEnd + 1),
    cachedStickFramesPx.slice(trimStart, trimEnd + 1),
    puckTracksPx.slice(trimStart, trimEnd + 1),
    {
      fps: cachedFps,
      mirrorX: existingResult.meta.mirrored,
      technique: tech,
      headDownPitch: headDownPitch ?? 0.18,
    }
  );
  frames.forEach((f, idx) => {
    f.video_t = Number(((trimStart + idx) / cachedFps).toFixed(4));
  });
  const scores = computeScores(summary, tech, rules);
  const comparison = compareWithReference(frames, summary, proTemplate, tech, rules);
  return {
    ...existingResult,
    scores,
    summary,
    events,
    frames,
    comparison,
  };
}

if (typeof self !== "undefined" && typeof WorkerGlobalScope !== "undefined" && self instanceof WorkerGlobalScope) {
  self.onmessage = (event) => {
    const { id, type, payload } = event.data;
    try {
      if (type === "ANALYZE_FULL") {
        const res = runFullPipeline(payload, (stage, progress) => {
          self.postMessage({ id, type: "PROGRESS", stage, progress });
        });
        self.postMessage({ id, type: "RESULT", ...res });
      } else if (type === "RELOCK_PUCK") {
        const result = runRelockPipeline(payload);
        self.postMessage({ id, type: "RESULT", result });
      }
    } catch (err) {
      self.postMessage({ id, type: "ERROR", message: err?.message || String(err) });
    }
  };
}

export { runFullPipeline, runRelockPipeline };
