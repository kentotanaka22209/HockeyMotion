/**
 * MediaPipe Pose Landmarker (Tasks Vision 0.10.18) wrapper supporting VIDEO and LIVE_STREAM modes.
 * Downscales input frames to max 480px long edge for fast mobile/Safari inference without crashes.
 */
import { POSE_KEYS } from "./analysis-core.js";

const MP_INDEX = {
  nose: 0, l_eye: 2, r_eye: 5, l_ear: 7, r_ear: 8,
  l_shoulder: 11, r_shoulder: 12, l_elbow: 13, r_elbow: 14, l_wrist: 15, r_wrist: 16,
  l_hip: 23, r_hip: 24, l_knee: 25, r_knee: 26, l_ankle: 27, r_ankle: 28,
  l_heel: 29, r_heel: 30, l_foot: 31, r_foot: 32,
};

let videoLandmarker = null;
let liveLandmarker = null;
let visionModulePromise = null;

const WASM_URL = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/wasm";
const MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task";

async function loadVisionModule() {
  if (!visionModulePromise) {
    visionModulePromise = import("https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/+esm");
  }
  return visionModulePromise;
}

export async function getPoseLandmarker(mode = "VIDEO") {
  if (mode === "VIDEO" && videoLandmarker) return videoLandmarker;
  if (mode === "LIVE_STREAM" && liveLandmarker) return liveLandmarker;

  const { FilesetResolver, PoseLandmarker } = await loadVisionModule();
  const vision = await FilesetResolver.forVisionTasks(WASM_URL);
  const createWith = async (delegate) =>
    PoseLandmarker.createFromOptions(vision, {
      baseOptions: { modelAssetPath: MODEL_URL, delegate },
      runningMode: mode === "LIVE_STREAM" ? "VIDEO" : "VIDEO", // VIDEO mode works cleanly with requestAnimationFrame timestamps
      numPoses: 1,
      minPoseDetectionConfidence: 0.35,
      minPosePresenceConfidence: 0.35,
      minTrackingConfidence: 0.35,
    });

  let inst;
  try {
    inst = await createWith("GPU");
  } catch {
    inst = await createWith("CPU");
  }
  if (mode === "LIVE_STREAM") liveLandmarker = inst;
  else videoLandmarker = inst;
  return inst;
}

export function landmarksToPosePx(landmarks, width, height) {
  const pose = {};
  for (const key of POSE_KEYS) {
    const lm = landmarks[MP_INDEX[key]];
    if (lm) {
      pose[key] = [
        Math.max(0, Math.min(width, lm.x * width)),
        Math.max(0, Math.min(height, lm.y * height)),
        lm.visibility ?? 0.8,
      ];
    } else {
      pose[key] = [width * 0.5, height * 0.5, 0.1];
    }
  }
  return pose;
}

/**
 * Fallback pose interpolation when a frame temporarily loses MediaPipe lock.
 */
export function fillMissingPoses(rawPoses, width, height) {
  const valid = rawPoses.map((p, i) => (p ? i : -1)).filter((i) => i >= 0);
  if (!valid.length) {
    throw new Error("人物の骨格を検出できませんでした。全身が映っている明るい動画をお選びください。");
  }
  return rawPoses.map((p, i) => {
    if (p) return p;
    const prev = [...valid].reverse().find((v) => v < i);
    const next = valid.find((v) => v > i);
    if (prev === undefined) return rawPoses[next];
    if (next === undefined) return rawPoses[prev];
    const alpha = (i - prev) / (next - prev);
    const out = {};
    for (const k of POSE_KEYS) {
      const a = rawPoses[prev][k];
      const b = rawPoses[next][k];
      out[k] = [
        a[0] * (1 - alpha) + b[0] * alpha,
        a[1] * (1 - alpha) + b[1] * alpha,
        Math.max(0.2, a[2] * (1 - alpha) + b[2] * alpha),
      ];
    }
    return out;
  });
}

/**
 * Decode a local video File/Blob into downscaled RGBA frames (max 480px long edge, 30fps cap, 20s cap)
 * and extract MediaPipe 33->21 pose landmarks per frame.
 */
export async function extractVideoFramesAndPose(fileOrUrl, onProgress = () => {}) {
  const url = typeof fileOrUrl === "string" ? fileOrUrl : URL.createObjectURL(fileOrUrl);
  const ownsUrl = typeof fileOrUrl !== "string";
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.crossOrigin = "anonymous";
  video.preload = "auto";
  video.src = url;

  await new Promise((resolve, reject) => {
    video.onloadedmetadata = resolve;
    video.onerror = () => reject(new Error("動画の読み込みに失敗しました。MP4/MOV形式をお試しください。"));
  });

  const maxEdge = 480;
  const origW = video.videoWidth || 640;
  const origH = video.videoHeight || 360;
  const scale = Math.min(1, maxEdge / Math.max(origW, origH));
  const width = Math.max(160, Math.round((origW * scale) / 2) * 2);
  const height = Math.max(120, Math.round((origH * scale) / 2) * 2);
  const duration = Math.min(20, Math.max(0.5, video.duration || 5));
  const fps = duration > 12 ? 20 : 30;
  const totalFrames = Math.max(10, Math.floor(duration * fps));

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });

  onProgress("AI骨格モデルを読み込み中 (MediaPipe)...", 0.08);
  const landmarker = await getPoseLandmarker("VIDEO");

  const framesBuffers = [];
  const rawPoses = [];
  let lastTs = -1;

  for (let i = 0; i < totalFrames; i++) {
    const t = Math.min(duration - 0.02, i / fps);
    video.currentTime = t;
    await new Promise((resolve) => {
      const done = () => {
        video.removeEventListener("seeked", done);
        resolve();
      };
      video.addEventListener("seeked", done);
    });

    ctx.drawImage(video, 0, 0, width, height);
    const imgData = ctx.getImageData(0, 0, width, height);
    framesBuffers.push(imgData.data.buffer.slice(0));

    let tsMs = Math.round(t * 1000);
    if (tsMs <= lastTs) tsMs = lastTs + 1;
    lastTs = tsMs;

    const res = landmarker.detectForVideo(canvas, tsMs);
    const lms = res?.landmarks?.[0];
    rawPoses.push(lms ? landmarksToPosePx(lms, width, height) : null);

    if (i % 4 === 0 || i === totalFrames - 1) {
      onProgress(`フレーム解析中 (${i + 1}/${totalFrames})...`, 0.1 + 0.64 * ((i + 1) / totalFrames));
    }
  }

  const poseFramesPx = fillMissingPoses(rawPoses, width, height);
  return {
    framesBuffers,
    poseFramesPx,
    width,
    height,
    fps,
    videoUrl: url,
    ownsUrl,
  };
}
