/**
 * HockeyMotion pure JS biomechanics & hybrid tracking engine (hymotion-v2).
 * Zero DOM dependencies so it runs identically in Web Workers, browsers, and Node.js tests.
 */

export const POSE_KEYS = [
  "nose", "l_eye", "r_eye", "l_ear", "r_ear",
  "l_shoulder", "r_shoulder", "l_elbow", "r_elbow", "l_wrist", "r_wrist",
  "l_hip", "r_hip", "l_knee", "r_knee", "l_ankle", "r_ankle",
  "l_heel", "r_heel", "l_foot", "r_foot",
];

export const TRACK_KEYS = ["stick_top", "stick_mid", "blade_heel", "blade_toe", "puck"];

export const TECHNIQUE_LIST = [
  "forward_stride",
  "crossover",
  "stickhandling",
  "wrist_shot",
  "slap_shot",
  "sweep_pass",
];

export const SHOOTING_TECHNIQUES = new Set(["wrist_shot", "slap_shot", "sweep_pass"]);

export const DEFAULT_SCORE_WEIGHTS = {
  forward_stride: { stance: 0.28, rom_power: 0.24, vision: 0.14, tempo_release: 0.16, stability: 0.18 },
  crossover: { stance: 0.26, rom_power: 0.22, vision: 0.16, tempo_release: 0.18, stability: 0.18 },
  stickhandling: { stance: 0.20, rom_power: 0.24, vision: 0.26, tempo_release: 0.18, stability: 0.12 },
  wrist_shot: { stance: 0.20, rom_power: 0.26, vision: 0.18, tempo_release: 0.24, stability: 0.12 },
  slap_shot: { stance: 0.20, rom_power: 0.28, vision: 0.14, tempo_release: 0.22, stability: 0.16 },
  sweep_pass: { stance: 0.18, rom_power: 0.22, vision: 0.26, tempo_release: 0.20, stability: 0.14 },
};

export const TECHNIQUE_LABELS = {
  forward_stride: "フォワードストライド",
  crossover: "クロスオーバー",
  stickhandling: "スティックハンドリング",
  wrist_shot: "リストショット",
  slap_shot: "スラップショット",
  sweep_pass: "スイープパス",
};

export function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function median(arr) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : 0.5 * (s[m - 1] + s[m]);
}

export function percentile(arr, p) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const idx = clamp((p / 100) * (s.length - 1), 0, s.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return lo === hi ? s[lo] : s[lo] + (s[hi] - s[lo]) * (idx - lo);
}

export function dist2D(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

export function angleDeg(a, b, c) {
  const bax = a[0] - b[0];
  const bay = a[1] - b[1];
  const bcx = c[0] - b[0];
  const bcy = c[1] - b[1];
  const n1 = Math.hypot(bax, bay);
  const n2 = Math.hypot(bcx, bcy);
  if (n1 < 1e-4 || n2 < 1e-4) return 115;
  const cos = clamp((bax * bcx + bay * bcy) / (n1 * n2), -1, 1);
  return (Math.acos(cos) * 180) / Math.PI;
}

export function angleFromVerticalDeg(vx, vy) {
  const n = Math.hypot(vx, vy);
  if (n < 1e-4) return 0;
  // Vertical up in screen coords is (0, -1)
  return (Math.acos(clamp(-vy / n, -1, 1)) * 180) / Math.PI;
}

export function rgbToHsv(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d > 1e-5) {
    if (max === rn) h = 60 * (((gn - bn) / d) % 6);
    else if (max === gn) h = 60 * ((bn - rn) / d + 2);
    else h = 60 * ((rn - gn) / d + 4);
    if (h < 0) h += 360;
  }
  const s = max < 1e-5 ? 0 : d / max;
  return { h, s, v: max };
}

/**
 * 2D Kalman tracker using innovation velocity update so constant-velocity motion converges accurately.
 */
export class Kalman2D {
  constructor(x = 0, y = 0, gain = 0.52) {
    this.x = x;
    this.y = y;
    this.vx = 0;
    this.vy = 0;
    this.gain = gain;
    this.initialized = false;
  }

  predict() {
    if (!this.initialized) return [this.x, this.y];
    this.x += this.vx;
    this.y += this.vy;
    this.vx *= 0.92;
    this.vy *= 0.92;
    return [this.x, this.y];
  }

  update(measX, measY, gainOverride = null) {
    if (!this.initialized) {
      this.x = measX;
      this.y = measY;
      this.vx = 0;
      this.vy = 0;
      this.initialized = true;
      return [this.x, this.y];
    }
    const g = gainOverride ?? this.gain;
    const dx = measX - this.x;
    const dy = measY - this.y;
    this.x += g * dx;
    this.y += g * dy;
    this.vx += 0.35 * dx;
    this.vy += 0.35 * dy;
    return [this.x, this.y];
  }
}

export function hsvMatchScore(h, s, v, preset, targetHsv = null, bgBrightness = 0.6) {
  if (targetHsv) {
    let dh = Math.abs(h - targetHsv.h);
    if (dh > 180) dh = 360 - dh;
    const hScore = Math.max(0, 1 - dh / 40);
    const sScore = Math.max(0, 1 - Math.abs(s - targetHsv.s) / 0.5);
    const vScore = Math.max(0, 1 - Math.abs(v - targetHsv.v) / 0.45);
    return hScore * 0.55 + sScore * 0.25 + vScore * 0.2;
  }
  const green = (h >= 65 && h <= 165 && s > 0.28 && v > 0.2)
    ? clamp(1 - Math.abs(h - 115) / 55, 0, 1) * clamp(s * 1.3, 0, 1)
    : 0;
  const orange = ((h < 38 || h > 340) && s > 0.40 && v > 0.30)
    ? clamp(1 - Math.min(h, 360 - h) / 40, 0, 1) * clamp(s * 1.2, 0, 1)
    : 0;
  const iceBlack = (v < 0.28 && s < 0.48)
    ? clamp((0.30 - v) / 0.26, 0, 1) * clamp(bgBrightness > 0.45 ? 1.0 : 0.65, 0, 1)
    : 0;

  if (preset === "inline_green") return green;
  if (preset === "inline_orange") return orange;
  if (preset === "ice_black") return iceBlack;
  return Math.max(green * 1.05, orange * 1.05, iceBlack * (bgBrightness > 0.5 ? 0.95 : 0.7));
}

function rgbaToGray(rgba, width, height) {
  const gray = new Float32Array(width * height);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    gray[i] = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
  }
  return gray;
}

function downsampleGray2x(gray, w, h) {
  const dw = Math.max(16, w >> 1);
  const dh = Math.max(16, h >> 1);
  const out = new Float32Array(dw * dh);
  for (let y = 0; y < dh; y++) {
    const sy = Math.min(h - 1, y * 2);
    for (let x = 0; x < dw; x++) {
      const sx = Math.min(w - 1, x * 2);
      out[y * dw + x] = gray[sy * w + sx];
    }
  }
  return { gray: out, w: dw, h: dh };
}

function extractPatch(gray, w, h, cx, cy, half = 4) {
  const size = half * 2 + 1;
  const patch = new Float32Array(size * size);
  let mean = 0;
  let k = 0;
  for (let dy = -half; dy <= half; dy++) {
    const y = clamp(Math.round(cy + dy), 0, h - 1);
    for (let dx = -half; dx <= half; dx++) {
      const x = clamp(Math.round(cx + dx), 0, w - 1);
      const val = gray[y * w + x];
      patch[k++] = val;
      mean += val;
    }
  }
  mean /= patch.length;
  let norm = 0;
  for (let i = 0; i < patch.length; i++) {
    patch[i] -= mean;
    norm += patch[i] * patch[i];
  }
  return { patch, norm: Math.sqrt(norm) + 1e-4 };
}

function computeNCC(gray, w, h, cx, cy, tpl, half = 4) {
  const size = half * 2 + 1;
  let mean = 0;
  const vals = new Float32Array(size * size);
  let k = 0;
  for (let dy = -half; dy <= half; dy++) {
    const y = clamp(Math.round(cy + dy), 0, h - 1);
    for (let dx = -half; dx <= half; dx++) {
      const x = clamp(Math.round(cx + dx), 0, w - 1);
      const val = gray[y * w + x];
      vals[k++] = val;
      mean += val;
    }
  }
  mean /= vals.length;
  let dot = 0;
  let norm = 0;
  for (let i = 0; i < vals.length; i++) {
    const d = vals[i] - mean;
    dot += d * tpl.patch[i];
    norm += d * d;
  }
  const denom = tpl.norm * (Math.sqrt(norm) + 1e-4);
  return clamp((dot / denom + 1) * 0.5, 0, 1);
}

/**
 * Single-level Lucas-Kanade optical flow displacement estimator on 9x9 patch.
 */
function lucasKanadeStep(prevGray, curGray, w, h, cx, cy, half = 4) {
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  let sxt = 0;
  let syt = 0;
  for (let dy = -half; dy <= half; dy++) {
    const y = clamp(Math.round(cy + dy), 1, h - 2);
    for (let dx = -half; dx <= half; dx++) {
      const x = clamp(Math.round(cx + dx), 1, w - 2);
      const ix = 0.5 * (prevGray[y * w + (x + 1)] - prevGray[y * w + (x - 1)]);
      const iy = 0.5 * (prevGray[(y + 1) * w + x] - prevGray[(y - 1) * w + x]);
      const it = curGray[y * w + x] - prevGray[y * w + x];
      sxx += ix * ix;
      syy += iy * iy;
      sxy += ix * iy;
      sxt += ix * it;
      syt += iy * it;
    }
  }
  const det = sxx * syy - sxy * sxy;
  if (Math.abs(det) < 1e-2) return [0, 0];
  const vx = (-syy * sxt + sxy * syt) / det;
  const vy = (sxy * sxt - sxx * syt) / det;
  return [clamp(vx, -20, 20), clamp(vy, -20, 20)];
}

/**
 * Estimate stick shaft & blade points from wrist geometry with optional Sobel gradient refinement.
 */
export function estimateStickPoints(posePx, rgba = null, width = 0, height = 0, prevKalman = null) {
  const lw = posePx.l_wrist;
  const rw = posePx.r_wrist;
  const lh = posePx.l_hip;
  const rh = posePx.r_hip;
  const ls = posePx.l_shoulder;
  const rs = posePx.r_shoulder;
  const la = posePx.l_ankle;
  const ra = posePx.r_ankle;

  const hipC = [0.5 * (lh[0] + rh[0]), 0.5 * (lh[1] + rh[1])];
  const shC = [0.5 * (ls[0] + rs[0]), 0.5 * (ls[1] + rs[1])];
  const torso = Math.max(16, dist2D(hipC, shC));

  const topW = lw[1] < rw[1] ? lw : rw;
  const botW = lw[1] < rw[1] ? rw : lw;
  let ux = botW[0] - topW[0];
  let uy = botW[1] - topW[1];
  const un = Math.hypot(ux, uy);
  if (un < 6) {
    ux = 0.35;
    uy = 0.94;
  } else {
    ux /= un;
    uy /= un;
    if (uy < 0.25) {
      ux = ux * 0.5 + (ux >= 0 ? 0.32 : -0.32);
      uy = 0.92;
      const n2 = Math.hypot(ux, uy);
      ux /= n2;
      uy /= n2;
    }
  }

  // Sobel perpendicular edge gradient refinement around ±16°
  const yGround = Math.max(la[1], ra[1]) + 0.08 * torso;
  if (rgba && width > 16 && height > 16) {
    const baseTheta = Math.atan2(uy, ux);
    let bestTheta = baseTheta;
    let bestEdge = -1;
    const sampleDist = Math.max(torso * 0.6, Math.min(torso * 2.0, (yGround - botW[1]) / Math.max(0.35, uy)));
    for (let deg = -16; deg <= 16; deg += 4) {
      const th = baseTheta + (deg * Math.PI) / 180;
      const dx = Math.cos(th);
      const dy = Math.sin(th);
      if (dy < 0.22) continue;
      const nx = -dy;
      const ny = dx;
      let edgeSum = 0;
      for (let s = 1; s <= 10; s++) {
        const dist = (s / 11) * sampleDist;
        const px = Math.round(botW[0] + dx * dist);
        const py = Math.round(botW[1] + dy * dist);
        if (px < 2 || px >= width - 2 || py < 2 || py >= height - 2) continue;
        const i1 = (Math.round(py + ny) * width + Math.round(px + nx)) * 4;
        const i2 = (Math.round(py - ny) * width + Math.round(px - nx)) * 4;
        const g1 = 0.3 * rgba[i1] + 0.59 * rgba[i1 + 1] + 0.11 * rgba[i1 + 2];
        const g2 = 0.3 * rgba[i2] + 0.59 * rgba[i2 + 1] + 0.11 * rgba[i2 + 2];
        edgeSum += Math.abs(g1 - g2);
      }
      if (edgeSum > bestEdge) {
        bestEdge = edgeSum;
        bestTheta = th;
      }
    }
    ux = Math.cos(bestTheta);
    uy = Math.sin(bestTheta);
  }

  const rayLen = clamp((yGround - botW[1]) / Math.max(0.35, uy), torso * 0.6, torso * 2.2);
  let stickTop = [topW[0] - 0.12 * torso * ux, topW[1] - 0.12 * torso * uy];
  let bladeHeel = [botW[0] + rayLen * ux, botW[1] + rayLen * uy];
  let stickMid = [0.5 * (botW[0] + bladeHeel[0]), 0.5 * (botW[1] + bladeHeel[1])];
  const bx = ux >= 0 ? 1 : -1;
  let bladeToe = [bladeHeel[0] + 0.30 * torso * bx, bladeHeel[1] + 0.025 * torso];

  if (prevKalman) {
    stickTop = prevKalman.stick_top.update(stickTop[0], stickTop[1], 0.55);
    stickMid = prevKalman.stick_mid.update(stickMid[0], stickMid[1], 0.55);
    bladeHeel = prevKalman.blade_heel.update(bladeHeel[0], bladeHeel[1], 0.55);
    bladeToe = prevKalman.blade_toe.update(bladeToe[0], bladeToe[1], 0.55);
  }

  const clampPt = (pt, conf) => [
    width > 0 ? clamp(pt[0], 0, width) : pt[0],
    height > 0 ? clamp(pt[1], 0, height) : pt[1],
    conf,
  ];

  return {
    stick_top: clampPt(stickTop, 0.85),
    stick_mid: clampPt(stickMid, 0.82),
    blade_heel: clampPt(bladeHeel, 0.80),
    blade_toe: clampPt(bladeToe, 0.80),
  };
}

/**
 * Hybrid Puck Tracker: Pyramidal LK Optical Flow + 9x9 NCC + HSV color preset + Frame Diff + Kalman2D.
 * Supports bidirectional 1-tap re-lock via tapSeed: { frameIdx, x, y, hsv }.
 */
export function trackPuckSequence(framesRgba, width, height, poseFramesPx, options = {}) {
  const n = framesRgba.length;
  if (n === 0) return [];
  const surfacePreset = options.surfacePreset || "auto";
  const tapSeed = options.tapSeed || null;

  const grays = framesRgba.map((rgba) => rgbaToGray(rgba, width, height));
  const downs = grays.map((g) => downsampleGray2x(g, width, height));

  // Estimate global background brightness from frame 0
  let bgSum = 0;
  const g0 = grays[0];
  const step0 = Math.max(1, Math.floor(g0.length / 400));
  let cnt0 = 0;
  for (let i = 0; i < g0.length; i += step0) {
    bgSum += g0[i] / 255;
    cnt0++;
  }
  const bgBrightness = cnt0 ? bgSum / cnt0 : 0.5;

  const trackPass = (indices, seedX, seedY, seedHsv, seedFrameIdx) => {
    const kf = new Kalman2D(seedX, seedY, 0.58);
    let hasLock = seedX !== null && seedY !== null;
    if (hasLock) kf.update(seedX, seedY, 1.0);
    let tpl = hasLock ? extractPatch(grays[seedFrameIdx], width, height, seedX, seedY, 4) : null;
    let prevIdx = seedFrameIdx;
    const out = new Array(n);

    for (const i of indices) {
      const pose = poseFramesPx[i] || poseFramesPx[0];
      const rgba = framesRgba[i];
      const gray = grays[i];
      const prevGray = grays[prevIdx];
      const lh = pose.l_hip;
      const rh = pose.r_hip;
      const ls = pose.l_shoulder;
      const rs = pose.r_shoulder;
      const la = pose.l_ankle;
      const ra = pose.r_ankle;
      const hipC = [0.5 * (lh[0] + rh[0]), 0.5 * (lh[1] + rh[1])];
      const shC = [0.5 * (ls[0] + rs[0]), 0.5 * (ls[1] + rs[1])];
      const torso = Math.max(16, dist2D(hipC, shC));

      const minFootX = Math.min(la[0], ra[0]);
      const maxFootX = Math.max(la[0], ra[0]);
      const maxFootY = Math.max(la[1], ra[1]);

      if (i === seedFrameIdx && hasLock) {
        out[i] = [seedX, seedY, 0.96];
        prevIdx = i;
        continue;
      }

      // Predict via Kalman + 1-level coarse-to-fine LK flow
      let predX = hasLock ? kf.x : 0.5 * (minFootX + maxFootX);
      let predY = hasLock ? kf.y : maxFootY + 0.08 * torso;
      if (hasLock) {
        const [kx, ky] = kf.predict();
        const dPrev = downs[prevIdx];
        const dCur = downs[i];
        const [dvx, dvy] = lucasKanadeStep(dPrev.gray, dCur.gray, dCur.w, dCur.h, kf.x * 0.5, kf.y * 0.5, 3);
        const [fvx, fvy] = lucasKanadeStep(prevGray, gray, width, height, kf.x + dvx * 2, kf.y + dvy * 2, 4);
        predX = 0.55 * kx + 0.45 * (kf.x + dvx * 2 + fvx);
        predY = 0.55 * ky + 0.45 * (kf.y + dvy * 2 + fvy);
      }

      const x0 = clamp(Math.floor(hasLock ? predX - 24 : minFootX - 1.3 * torso), 2, width - 3);
      const x1 = clamp(Math.ceil(hasLock ? predX + 24 : maxFootX + 1.3 * torso), 3, width - 2);
      const y0 = clamp(Math.floor(hasLock ? predY - 22 : hipC[1] + 0.25 * torso), 2, height - 3);
      const y1 = clamp(Math.ceil(hasLock ? predY + 22 : maxFootY + 0.42 * torso), 3, height - 2);

      const stride = hasLock ? 2 : 3;
      let bestScore = -1;
      let bestX = predX;
      let bestY = predY;

      for (let y = y0; y <= y1; y += stride) {
        for (let x = x0; x <= x1; x += stride) {
          const idx = (y * width + x) * 4;
          const { h, s, v } = rgbToHsv(rgba[idx], rgba[idx + 1], rgba[idx + 2]);
          const hsvS = hsvMatchScore(h, s, v, surfacePreset, seedHsv, bgBrightness);
          const motionS = prevIdx === i ? 0 : Math.min(1, Math.abs(gray[y * width + x] - prevGray[y * width + x]) / 55);
          const nccS = (hasLock && tpl) ? computeNCC(gray, width, height, x, y, tpl, 4) : 0.5;
          const dNorm = hasLock ? Math.hypot(x - predX, y - predY) / 30 : 0;
          const score = hasLock
            ? 0.40 * nccS + 0.35 * hsvS + 0.25 * motionS - 0.18 * dNorm
            : 0.62 * hsvS + 0.38 * motionS;
          if (score > bestScore) {
            bestScore = score;
            bestX = x;
            bestY = y;
          }
        }
      }

      if (bestScore > (hasLock ? 0.32 : 0.26)) {
        const [ux, uy] = kf.update(bestX, bestY);
        hasLock = true;
        // Gently refresh patch template only on high-confidence frames
        if (bestScore > 0.56) {
          tpl = extractPatch(gray, width, height, ux, uy, 4);
        }
        out[i] = [clamp(ux, 0, width), clamp(uy, 0, height), clamp(bestScore, 0.3, 0.96)];
      } else {
        out[i] = [clamp(predX, 0, width), clamp(predY, 0, height), 0.32];
        if (!hasLock) {
          kf.update(predX, predY, 0.4);
        }
      }
      prevIdx = i;
    }
    return out;
  };

  if (tapSeed && tapSeed.frameIdx >= 0 && tapSeed.frameIdx < n) {
    const sIdx = tapSeed.frameIdx;
    const fwdIndices = [];
    for (let i = sIdx; i < n; i++) fwdIndices.push(i);
    const bwdIndices = [];
    for (let i = sIdx; i >= 0; i--) bwdIndices.push(i);
    const fwd = trackPass(fwdIndices, tapSeed.x, tapSeed.y, tapSeed.hsv || null, sIdx);
    const bwd = trackPass(bwdIndices, tapSeed.x, tapSeed.y, tapSeed.hsv || null, sIdx);
    const merged = new Array(n);
    for (let i = 0; i < n; i++) merged[i] = i >= sIdx ? fwd[i] : bwd[i];
    return merged;
  }

  const seq = [];
  for (let i = 0; i < n; i++) seq.push(i);
  return trackPass(seq, null, null, null, 0);
}

/**
 * Normalize one pose + track dictionary around hip_center with torso_length = 1.0.
 */
export function normalizeFrame(posePx, tracksPx, mirrorX = false) {
  const lh = posePx.l_hip;
  const rh = posePx.r_hip;
  const ls = posePx.l_shoulder;
  const rs = posePx.r_shoulder;
  const hipC = [0.5 * (lh[0] + rh[0]), 0.5 * (lh[1] + rh[1])];
  const shC = [0.5 * (ls[0] + rs[0]), 0.5 * (ls[1] + rs[1])];
  const torso = Math.max(12, dist2D(hipC, shC));
  const sx = mirrorX ? -1 : 1;

  const swapKey = (k) => {
    if (!mirrorX) return k;
    if (k.startsWith("l_")) return "r_" + k.slice(2);
    if (k.startsWith("r_")) return "l_" + k.slice(2);
    return k;
  };

  const poseNorm = {};
  for (const k of POSE_KEYS) {
    const pt = posePx[k] || [hipC[0], hipC[1], 0];
    poseNorm[swapKey(k)] = [
      Number((((pt[0] - hipC[0]) / torso) * sx).toFixed(4)),
      Number(((pt[1] - hipC[1]) / torso).toFixed(4)),
    ];
  }

  const tracksNorm = {};
  for (const k of TRACK_KEYS) {
    const pt = tracksPx?.[k];
    if (!pt) continue;
    tracksNorm[k] = [
      Number((((pt[0] - hipC[0]) / torso) * sx).toFixed(4)),
      Number(((pt[1] - hipC[1]) / torso).toFixed(4)),
    ];
  }

  return { poseNorm, tracksNorm, hipC, torso };
}

/**
 * Auto-detect active clip range based on hip & wrist motion.
 */
export function detectActiveRange(poseFramesPx, puckTracksPx, fps = 30) {
  const n = poseFramesPx.length;
  if (n < 12) return { startIdx: 0, endIdx: Math.max(0, n - 1) };

  const speeds = new Array(n).fill(0);
  for (let i = 1; i < n; i++) {
    const p0 = poseFramesPx[i - 1];
    const p1 = poseFramesPx[i];
    const hip0 = [0.5 * (p0.l_hip[0] + p0.r_hip[0]), 0.5 * (p0.l_hip[1] + p0.r_hip[1])];
    const hip1 = [0.5 * (p1.l_hip[0] + p1.r_hip[0]), 0.5 * (p1.l_hip[1] + p1.r_hip[1])];
    const torso = Math.max(16, dist2D(hip1, [0.5 * (p1.l_shoulder[0] + p1.r_shoulder[0]), 0.5 * (p1.l_shoulder[1] + p1.r_shoulder[1])]));
    const hipV = dist2D(hip0, hip1) / torso * fps;
    const lwV = dist2D(p0.l_wrist, p1.l_wrist) / torso * fps;
    const rwV = dist2D(p0.r_wrist, p1.r_wrist) / torso * fps;
    const puckV = puckTracksPx?.[i] && puckTracksPx?.[i - 1]
      ? dist2D(puckTracksPx[i - 1], puckTracksPx[i]) / torso * fps * 0.4
      : 0;
    speeds[i] = Math.max(hipV * 1.4, lwV, rwV, puckV);
  }
  const thresh = Math.max(0.35, percentile(speeds, 35) * 0.8);
  let startIdx = speeds.findIndex((s) => s >= thresh);
  let endIdx = -1;
  for (let i = n - 1; i >= 0; i--) {
    if (speeds[i] >= thresh) {
      endIdx = i;
      break;
    }
  }
  if (startIdx < 0 || endIdx <= startIdx + 5) return { startIdx: 0, endIdx: n - 1 };
  const margin = Math.round(0.4 * fps);
  startIdx = Math.max(0, startIdx - margin);
  endIdx = Math.min(n - 1, endIdx + margin);
  const maxFrames = Math.round(20 * fps);
  if (endIdx - startIdx > maxFrames) endIdx = startIdx + maxFrames;
  return { startIdx, endIdx };
}

/**
 * 6-Technique Auto Classifier + Camera Angle + Handedness.
 */
export function autoDetectClipAttributes(poseFramesPx, puckTracksPx = [], fps = 30) {
  const n = poseFramesPx.length;
  if (!n) {
    return { camera_angle: "front", handedness: "right", technique: "stickhandling" };
  }

  const shRatios = [];
  const handDiffs = [];
  const hipXs = [];
  const wristSpeeds = [];
  const botWristRelXs = [];
  const botWristRelYs = [];
  const topHandReaches = [];
  const ankleSpreads = [];
  let crossoverCount = 0;
  let hipTravel = 0;
  let prevHip = null;
  let prevBotW = null;

  for (let i = 0; i < n; i++) {
    const p = poseFramesPx[i];
    const hipC = [0.5 * (p.l_hip[0] + p.r_hip[0]), 0.5 * (p.l_hip[1] + p.r_hip[1])];
    const shC = [0.5 * (p.l_shoulder[0] + p.r_shoulder[0]), 0.5 * (p.l_shoulder[1] + p.r_shoulder[1])];
    const tl = Math.max(12, dist2D(hipC, shC));

    shRatios.push(Math.abs(p.l_shoulder[0] - p.r_shoulder[0]) / tl);
    handDiffs.push((p.l_wrist[1] - p.r_wrist[1]) / tl);
    hipXs.push(hipC[0] / tl);

    const topW = p.l_wrist[1] < p.r_wrist[1] ? p.l_wrist : p.r_wrist;
    const botW = p.l_wrist[1] < p.r_wrist[1] ? p.r_wrist : p.l_wrist;
    botWristRelXs.push((botW[0] - hipC[0]) / tl);
    botWristRelYs.push((botW[1] - hipC[1]) / tl);
    topHandReaches.push(Math.abs(topW[0] - shC[0]) / tl);

    const ankleDiff = (p.l_ankle[0] - p.r_ankle[0]) / tl;
    const hipDiff = (p.l_hip[0] - p.r_hip[0]) / tl;
    ankleSpreads.push(Math.abs(ankleDiff));
    if (Math.abs(hipDiff) > 0.08 && ankleDiff * hipDiff < -0.02) crossoverCount++;

    if (prevHip) {
      hipTravel += Math.hypot(hipC[0] - prevHip[0], hipC[1] - prevHip[1]) / tl;
      wristSpeeds.push(Math.hypot(botW[0] - prevBotW[0], botW[1] - prevBotW[1]) / tl * fps);
    }
    prevHip = hipC;
    prevBotW = botW;
  }

  const cameraAngle = median(shRatios) >= 0.42 ? "front" : "side";
  // Smaller y = higher wrist = top hand. If l_wrist.y > r_wrist.y -> r_wrist is higher -> left-handed stick
  const handedness = median(handDiffs) > 0 ? "left" : "right";

  // Zero-crossing oscillation frequency of bottom wrist X around its median
  const medWX = median(botWristRelXs);
  let crossings = 0;
  let lastSign = 0;
  for (let i = 0; i < botWristRelXs.length; i++) {
    const v = botWristRelXs[i] - medWX;
    if (Math.abs(v) < 0.05) continue;
    const s = v > 0 ? 1 : -1;
    if (lastSign !== 0 && s !== lastSign) crossings++;
    lastSign = s;
  }
  const dur = Math.max(0.5, n / fps);
  const wristOscHz = crossings / (2 * dur);
  const peakWristSpeed = percentile(wristSpeeds, 97);
  const medianWristSpeed = median(wristSpeeds);
  const impulseRatio = peakWristSpeed / (medianWristSpeed + 0.25);
  const maxBackswingHeight = Math.min(...botWristRelYs);
  const maxTopHandHoriz = Math.max(...topHandReaches);
  const crossoverRatio = crossoverCount / Math.max(1, n);
  const ankleSpreadMax = percentile(ankleSpreads, 95);

  let technique = "forward_stride";
  if (peakWristSpeed >= 4.2 && impulseRatio >= 2.6 && wristOscHz < 1.9) {
    if (maxBackswingHeight < -0.25 && peakWristSpeed >= 6.0) {
      technique = "slap_shot";
    } else if (peakWristSpeed >= 4.6 && maxTopHandHoriz >= 0.32) {
      technique = "wrist_shot";
    } else {
      technique = "sweep_pass";
    }
  } else if (wristOscHz >= 1.35 && hipTravel < 2.2) {
    technique = "stickhandling";
  } else if (cameraAngle === "front" && crossoverRatio >= 0.12) {
    technique = "crossover";
  } else if (hipTravel >= 1.3 || ankleSpreadMax >= 0.75) {
    technique = "forward_stride";
  } else {
    technique = wristOscHz >= 0.9 ? "stickhandling" : "forward_stride";
  }

  return {
    camera_angle: cameraAngle,
    handedness,
    technique,
    debug: {
      hipTravel: Number(hipTravel.toFixed(2)),
      wristOscHz: Number(wristOscHz.toFixed(2)),
      peakWristSpeed: Number(peakWristSpeed.toFixed(2)),
      impulseRatio: Number(impulseRatio.toFixed(2)),
      crossoverRatio: Number(crossoverRatio.toFixed(2)),
      maxBackswingHeight: Number(maxBackswingHeight.toFixed(2)),
    },
  };
}

function movingAverage(arr, win) {
  const half = Math.floor(win / 2);
  return arr.map((_, i) => {
    let sum = 0;
    let cnt = 0;
    for (let j = i - half; j <= i + half; j++) {
      const k = clamp(j, 0, arr.length - 1);
      sum += arr[k];
      cnt++;
    }
    return sum / cnt;
  });
}

/**
 * Extract keyframe event jump pins (up to 6 non-overlapping pins).
 */
export function extractEvents(frames, tech, fps = 30) {
  const n = frames.length;
  if (!n) return [];
  const isShot = SHOOTING_TECHNIQUES.has(tech);
  const events = [];

  if (isShot) {
    const wristVels = movingAverage(frames.map((f) => f.metrics.wrist_vel), 5);
    const lo = Math.max(1, Math.floor(n * 0.1));
    const hi = Math.max(lo + 1, Math.floor(n * 0.92));
    let relIdx = lo;
    let relMax = -1;
    for (let i = lo; i < hi; i++) {
      if (wristVels[i] > relMax) {
        relMax = wristVels[i];
        relIdx = i;
      }
    }
    const backLo = Math.max(0, relIdx - Math.round(0.75 * fps));
    let backIdx = backLo;
    let minPx = Infinity;
    for (let i = backLo; i <= relIdx; i++) {
      if (frames[i].metrics.puck_x < minPx) {
        minPx = frames[i].metrics.puck_x;
        backIdx = i;
      }
    }
    const loadLo = Math.max(0, backIdx - Math.round(0.6 * fps));
    let loadIdx = Math.max(0, backIdx - 3);
    for (let i = loadLo; i <= backIdx; i++) {
      if (wristVels[i] >= 0.20 * Math.max(0.1, relMax)) {
        loadIdx = i;
        break;
      }
    }
    events.push({ type: "load_start", label: "タメ開始", frame: loadIdx, t: Number((loadIdx / fps).toFixed(3)), severity: "info" });
    events.push({ type: "max_backswing", label: "最大バックスイング", frame: backIdx, t: Number((backIdx / fps).toFixed(3)), severity: "info" });
    events.push({ type: "release", label: "リリース", frame: relIdx, t: Number((relIdx / fps).toFixed(3)), severity: "good" });
  }

  const avgKnees = frames.map((f) => 0.5 * (f.metrics.l_knee_angle + f.metrics.r_knee_angle));
  let deepIdx = 0;
  let shallowIdx = 0;
  let hdIdx = 0;
  for (let i = 1; i < n; i++) {
    if (avgKnees[i] < avgKnees[deepIdx]) deepIdx = i;
    if (avgKnees[i] > avgKnees[shallowIdx]) shallowIdx = i;
    if (frames[i].metrics.head_pitch_score > frames[hdIdx].metrics.head_pitch_score) hdIdx = i;
  }
  events.push({ type: "deepest_knee", label: "最深スタンス", frame: deepIdx, t: Number((deepIdx / fps).toFixed(3)), severity: "good" });
  if (avgKnees[shallowIdx] > 125) {
    events.push({ type: "shallowest_knee", label: "腰が高い", frame: shallowIdx, t: Number((shallowIdx / fps).toFixed(3)), severity: "warn" });
  }
  if (frames[hdIdx].metrics.head_down) {
    events.push({ type: "head_down_peak", label: "ヘッドダウン", frame: hdIdx, t: Number((hdIdx / fps).toFixed(3)), severity: "warn" });
  }
  if (!isShot) {
    let wrIdx = 0;
    let wrVal = -1;
    for (let i = 0; i < n; i++) {
      const val = tech === "stickhandling"
        ? Math.abs(frames[i].metrics.puck_x)
        : Math.abs(frames[i].pose_norm.l_ankle[0] - frames[i].pose_norm.r_ankle[0]);
      if (val > wrVal) {
        wrVal = val;
        wrIdx = i;
      }
    }
    events.push({ type: "wide_reach", label: "最大リーチ", frame: wrIdx, t: Number((wrIdx / fps).toFixed(3)), severity: "good" });
  }

  return events.sort((a, b) => a.frame - b.frame).slice(0, 6);
}

/**
 * Compute normalized frames, all 16 summary metrics, and keyframe events.
 */
export function normalizeAndComputeMetrics(poseFramesPx, stickFramesPx, puckTracksPx, options = {}) {
  const fps = options.fps || 30;
  const mirrorX = !!options.mirrorX;
  const headDownPitch = options.headDownPitch ?? 0.18;
  const tech = options.technique || "stickhandling";
  const n = poseFramesPx.length;
  if (!n) return { frames: [], summary: {}, events: [] };

  const frames = [];
  const lKnees = [];
  const rKnees = [];
  const leans = [];
  const shins = [];
  const headDowns = [];
  const handSpacings = [];
  const hipYsPx = [];
  const hipVels = [];
  const wristVels = [];
  const topReaches = [];
  const puckXs = [];
  const lExts = [];
  const rExts = [];
  const torsos = [];

  const rawTorsos = poseFramesPx.map((p) => {
    const hipC = [0.5 * (p.l_hip[0] + p.r_hip[0]), 0.5 * (p.l_hip[1] + p.r_hip[1])];
    const shC = [0.5 * (p.l_shoulder[0] + p.r_shoulder[0]), 0.5 * (p.l_shoulder[1] + p.r_shoulder[1])];
    return Math.max(12, dist2D(hipC, shC));
  });
  const medTorso = Math.max(16, median(rawTorsos));

  let prevHipPx = null;
  let prevBotW = null;

  for (let i = 0; i < n; i++) {
    const posePx = poseFramesPx[i];
    const trPx = {
      ...(stickFramesPx?.[i] || estimateStickPoints(posePx)),
      puck: puckTracksPx?.[i] || [posePx.r_ankle[0] + 15, posePx.r_ankle[1] + 4, 0.4],
    };
    const { poseNorm: rawNorm, tracksNorm: rawTrNorm, hipC } = normalizeFrame(posePx, trPx, mirrorX);
    const rawTl = rawTorsos[i];
    const torso = clamp(rawTl, 0.72 * medTorso, 1.35 * medTorso);
    const rescale = rawTl / torso;
    const poseNorm = {};
    for (const k of Object.keys(rawNorm)) {
      poseNorm[k] = [Number((rawNorm[k][0] * rescale).toFixed(4)), Number((rawNorm[k][1] * rescale).toFixed(4))];
    }
    const tracksNorm = {};
    for (const k of Object.keys(rawTrNorm)) {
      tracksNorm[k] = [Number((rawTrNorm[k][0] * rescale).toFixed(4)), Number((rawTrNorm[k][1] * rescale).toFixed(4))];
    }
    torsos.push(torso);

    const lk = angleDeg(poseNorm.l_hip, poseNorm.l_knee, poseNorm.l_ankle);
    const rk = angleDeg(poseNorm.r_hip, poseNorm.r_knee, poseNorm.r_ankle);
    const shMid = [0.5 * (poseNorm.l_shoulder[0] + poseNorm.r_shoulder[0]), 0.5 * (poseNorm.l_shoulder[1] + poseNorm.r_shoulder[1])];
    const lean = angleFromVerticalDeg(shMid[0], shMid[1]);
    const lShin = angleFromVerticalDeg(poseNorm.l_knee[0] - poseNorm.l_ankle[0], poseNorm.l_knee[1] - poseNorm.l_ankle[1]);
    const rShin = angleFromVerticalDeg(poseNorm.r_knee[0] - poseNorm.r_ankle[0], poseNorm.r_knee[1] - poseNorm.r_ankle[1]);
    const shin = 0.5 * (lShin + rShin);

    const earMidY = 0.5 * (poseNorm.l_ear[1] + poseNorm.r_ear[1]);
    const headPitch = poseNorm.nose[1] - earMidY;
    const headDown = headPitch > headDownPitch;

    const lw = poseNorm.l_wrist;
    const rw = poseNorm.r_wrist;
    const handSpacing = dist2D(lw, rw);
    const topW = lw[1] < rw[1] ? lw : rw;
    const botW = lw[1] < rw[1] ? rw : lw;
    const topReach = Math.min(1.85, dist2D(topW, shMid));

    const hipVel = prevHipPx ? Math.min(6.0, (dist2D(hipC, prevHipPx) / medTorso) * fps) : 0;
    const wristVel = prevBotW ? Math.min(18.0, dist2D(botW, prevBotW) * fps) : 0;
    prevHipPx = hipC;
    prevBotW = botW;

    const puckX = tracksNorm.puck ? tracksNorm.puck[0] : 0;

    lKnees.push(lk);
    rKnees.push(rk);
    leans.push(lean);
    shins.push(shin);
    headDowns.push(headDown);
    handSpacings.push(handSpacing);
    hipYsPx.push(hipC[1]);
    hipVels.push(hipVel);
    wristVels.push(wristVel);
    topReaches.push(topReach);
    puckXs.push(puckX);
    lExts.push(Math.abs(poseNorm.l_ankle[0]));
    rExts.push(Math.abs(poseNorm.r_ankle[0]));

    const t = i / fps;
    frames.push({
      idx: i,
      t: Number(t.toFixed(4)),
      video_t: Number(t.toFixed(4)),
      pose_px: posePx,
      pose_norm: poseNorm,
      tracks_px: trPx,
      tracks_norm: tracksNorm,
      metrics: {
        l_knee_angle: Number(lk.toFixed(1)),
        r_knee_angle: Number(rk.toFixed(1)),
        torso_lean_deg: Number(lean.toFixed(1)),
        shin_angle_deg: Number(shin.toFixed(1)),
        head_pitch_score: Number(headPitch.toFixed(3)),
        head_down: headDown,
        hand_spacing: Number(handSpacing.toFixed(3)),
        top_hand_reach: Number(topReach.toFixed(3)),
        hip_vel: Number(hipVel.toFixed(3)),
        wrist_vel: Number(wristVel.toFixed(3)),
        puck_x: Number(puckX.toFixed(3)),
      },
    });
  }

  const hipNormArr = hipYsPx.map((y) => y / medTorso);
  const trend = movingAverage(hipNormArr, Math.max(5, Math.round(fps)));
  const detrend = hipNormArr.map((v, i) => v - trend[i]);
  const meanD = detrend.reduce((a, b) => a + b, 0) / n;
  const hipStd = Math.sqrt(detrend.reduce((a, b) => a + (b - meanD) ** 2, 0) / n);

  const avgKnees = lKnees.map((l, i) => 0.5 * (l + rKnees[i]));
  const avgKnee = avgKnees.reduce((a, b) => a + b, 0) / n;
  const minKnee = Math.min(...avgKnees);
  const avgLean = leans.reduce((a, b) => a + b, 0) / n;
  const avgShin = shins.reduce((a, b) => a + b, 0) / n;
  const maxL = Math.max(...lExts, 0.05);
  const maxR = Math.max(...rExts, 0.05);
  const symPct = (100 * Math.min(maxL, maxR)) / Math.max(maxL, maxR);
  const lookUpRatio = 1 - headDowns.filter(Boolean).length / n;
  const avgHandSpacing = handSpacings.reduce((a, b) => a + b, 0) / n;
  const puckZoneWidth = percentile(puckXs, 95) - percentile(puckXs, 5);

  const smPx = movingAverage(puckXs, 3);
  let reversals = 0;
  let lastDir = 0;
  for (let i = 1; i < n; i++) {
    const d = smPx[i] - smPx[i - 1];
    if (Math.abs(d) < 0.03) continue;
    const dir = d > 0 ? 1 : -1;
    if (lastDir !== 0 && dir !== lastDir) reversals++;
    lastDir = dir;
  }
  const dribbleHz = reversals / Math.max(0.5, n / fps);

  // Shooting & passing release event metrics
  const events = extractEvents(frames, tech, fps);
  const relEv = events.find((e) => e.type === "release");
  const loadEv = events.find((e) => e.type === "load_start");
  const smWv = movingAverage(wristVels, 5);
  let relIdx = relEv ? relEv.frame : 0;
  if (!relEv) {
    let bestV = -1;
    for (let i = 0; i < n; i++) {
      if (smWv[i] > bestV) {
        bestV = smWv[i];
        relIdx = i;
      }
    }
  }
  const loadIdx = loadEv ? loadEv.frame : Math.max(0, relIdx - Math.round(0.28 * fps));
  const wtSlice = hipVels.slice(loadIdx, relIdx + 1);
  const weightTransferVel = wtSlice.length ? percentile(wtSlice, 95) : 0;
  const reachSlice = topReaches.slice(loadIdx, Math.min(n, relIdx + Math.round(0.15 * fps) + 1));
  const topHandExtension = reachSlice.length ? percentile(reachSlice, 95) : 0;
  const releaseKneeAngle = Math.min(lKnees[relIdx], rKnees[relIdx]);
  const releaseTorsoLeanDeg = leans[relIdx];
  const quickReleaseMs = (1000 * Math.max(1, relIdx - loadIdx)) / fps;
  const winLo = Math.max(0, relIdx - Math.round(0.25 * fps));
  const winHi = Math.min(n, relIdx + Math.round(0.25 * fps) + 1);
  const relHeadSlice = headDowns.slice(winLo, winHi);
  const releaseHeadUpRatio = relHeadSlice.length ? 1 - relHeadSlice.filter(Boolean).length / relHeadSlice.length : lookUpRatio;

  const summary = {
    avg_knee_angle: Number(avgKnee.toFixed(1)),
    min_knee_angle: Number(minKnee.toFixed(1)),
    avg_torso_lean_deg: Number(avgLean.toFixed(1)),
    hip_vertical_std: Number(hipStd.toFixed(4)),
    stride_symmetry_pct: Number(symPct.toFixed(1)),
    avg_shin_angle_deg: Number(avgShin.toFixed(1)),
    look_up_ratio: Number(lookUpRatio.toFixed(3)),
    avg_hand_spacing: Number(avgHandSpacing.toFixed(3)),
    puck_zone_width: Number(puckZoneWidth.toFixed(3)),
    dribble_hz: Number(dribbleHz.toFixed(2)),
    weight_transfer_vel: Number(weightTransferVel.toFixed(3)),
    top_hand_extension: Number(topHandExtension.toFixed(3)),
    release_knee_angle: Number(releaseKneeAngle.toFixed(1)),
    release_torso_lean_deg: Number(releaseTorsoLeanDeg.toFixed(1)),
    quick_release_ms: Number(quickReleaseMs.toFixed(1)),
    release_head_up_ratio: Number(releaseHeadUpRatio.toFixed(3)),
  };

  return { frames, summary, events };
}

/**
 * 100-Point Overall Form Score & 5-Axis Radar Sub-Scores.
 */
export function computeScores(summary, tech = "stickhandling", rules = null) {
  const isShot = SHOOTING_TECHNIQUES.has(tech);
  const kneeRef = isShot ? (summary.release_knee_angle ?? summary.avg_knee_angle) : summary.avg_knee_angle;
  const leanRef = isShot ? (summary.release_torso_lean_deg ?? summary.avg_torso_lean_deg) : summary.avg_torso_lean_deg;

  const stance = clamp(
    100 - 1.35 * Math.max(0, kneeRef - 138) - 0.8 * Math.max(0, 90 - kneeRef) - 0.9 * Math.max(0, Math.abs(leanRef - 26) - 14),
    35, 100
  );

  let romPower;
  let vision;
  let tempoRelease;
  if (isShot) {
    romPower = clamp(
      0.55 * Math.min(100, (100 * (summary.weight_transfer_vel || 0)) / 1.35) +
      0.45 * Math.min(100, (100 * (summary.top_hand_extension || 0)) / 0.90),
      30, 100
    );
    vision = clamp(100 * (0.4 * (summary.look_up_ratio ?? 1) + 0.6 * (summary.release_head_up_ratio ?? 1)), 25, 100);
    tempoRelease = clamp(100 - 0.22 * Math.max(0, (summary.quick_release_ms ?? 230) - 230), 25, 100);
  } else if (tech === "stickhandling") {
    romPower = clamp((100 * (summary.puck_zone_width || 0)) / 1.65, 30, 100);
    vision = clamp(100 * (summary.look_up_ratio ?? 1), 25, 100);
    tempoRelease = clamp((100 * (summary.dribble_hz || 0)) / 2.4, 30, 100);
  } else {
    romPower = clamp(0.6 * (summary.stride_symmetry_pct ?? 80) + 40, 30, 100);
    vision = clamp(100 * (summary.look_up_ratio ?? 1), 25, 100);
    tempoRelease = clamp(60 + 1.6 * (summary.avg_shin_angle_deg ?? 15), 30, 100);
  }

  let stability = clamp(100 - 650 * Math.max(0, (summary.hip_vertical_std ?? 0.03) - 0.032), 30, 100);
  if (tech === "forward_stride" || tech === "crossover") {
    stability = clamp(0.65 * stability + 0.35 * (summary.stride_symmetry_pct ?? 80), 30, 100);
  }

  const weights = rules?.techniques?.[tech]?.score_weights || DEFAULT_SCORE_WEIGHTS[tech] || DEFAULT_SCORE_WEIGHTS.stickhandling;
  const axes = {
    stance: Math.round(stance),
    rom_power: Math.round(romPower),
    vision: Math.round(vision),
    tempo_release: Math.round(tempoRelease),
    stability: Math.round(stability),
  };
  const overall = Math.round(
    axes.stance * weights.stance +
    axes.rom_power * weights.rom_power +
    axes.vision * weights.vision +
    axes.tempo_release * weights.tempo_release +
    axes.stability * weights.stability
  );
  return { overall: clamp(overall, 0, 100), axes };
}

/**
 * Sakoe-Chiba banded Dynamic Time Warping mapping mineFrame -> proFrame.
 */
export function dtwAlign(mineSeq, proSeq, bandRatio = 0.25) {
  const n = mineSeq.length;
  const m = proSeq.length;
  if (!n || !m) return [];
  const band = Math.max(6, Math.round(Math.max(n, m) * bandRatio));
  const INF = 1e12;
  const dp = new Float64Array((n + 1) * (m + 1)).fill(INF);
  dp[0] = 0;

  for (let i = 1; i <= n; i++) {
    const center = Math.round((i * m) / n);
    const jStart = Math.max(1, center - band);
    const jEnd = Math.min(m, center + band);
    for (let j = jStart; j <= jEnd; j++) {
      const a = mineSeq[i - 1];
      const b = proSeq[j - 1];
      const cost = Array.isArray(a)
        ? a.reduce((acc, v, k) => acc + Math.abs(v - b[k]), 0)
        : Math.abs(a - b);
      const prev = Math.min(
        dp[(i - 1) * (m + 1) + j],
        dp[i * (m + 1) + (j - 1)],
        dp[(i - 1) * (m + 1) + (j - 1)]
      );
      dp[i * (m + 1) + j] = cost + prev;
    }
  }

  const map = new Array(n).fill(0);
  let i = n;
  let j = m;
  while (i > 0 && j > 0) {
    map[i - 1] = j - 1;
    const dDiag = dp[(i - 1) * (m + 1) + (j - 1)];
    const dUp = dp[(i - 1) * (m + 1) + j];
    const dLeft = dp[i * (m + 1) + (j - 1)];
    if (dDiag <= dUp && dDiag <= dLeft) {
      i--; j--;
    } else if (dUp <= dLeft) {
      i--;
    } else {
      j--;
    }
  }
  return map;
}

function formatTemplate(tpl, ctx) {
  return tpl.replace(/\{(\w+)(?::\.(\d+)f)?\}/g, (_, key, dec) => {
    const v = ctx[key];
    if (typeof v !== "number") return String(v ?? "");
    return dec !== undefined ? v.toFixed(Number(dec)) : String(Math.round(v));
  });
}

function findWorstFrameForMetric(frames, metric) {
  if (!frames.length) return 0;
  let worst = 0;
  let bestVal = -Infinity;
  for (let i = 0; i < frames.length; i++) {
    const m = frames[i].metrics;
    let score = -Infinity;
    if (metric === "avg_knee_angle" || metric === "release_knee_angle") {
      score = 0.5 * (m.l_knee_angle + m.r_knee_angle);
    } else if (metric === "look_up_ratio" || metric === "release_head_up_ratio") {
      score = m.head_pitch_score;
    } else if (metric === "avg_torso_lean_deg") {
      score = Math.abs(m.torso_lean_deg - 33);
    } else if (metric === "quick_release_ms" || metric === "weight_transfer_vel") {
      score = m.wrist_vel;
    } else if (metric === "puck_zone_width") {
      score = -Math.abs(m.puck_x);
    } else {
      score = m.hip_vel;
    }
    if (score > bestVal) {
      bestVal = score;
      worst = i;
    }
  }
  return worst;
}

/**
 * Align mine vs pro using DTW and generate Japanese rule-based coaching diagnostics.
 */
export function compareWithReference(mineFrames, mineSummary, proTemplate, tech = "stickhandling", rules = null) {
  const proFrames = proTemplate?.frames || [];
  const proSummary = proTemplate?.summary || {};
  const isShot = SHOOTING_TECHNIQUES.has(tech);

  const featureOf = (f) => {
    if (tech === "stickhandling") return [f.metrics.puck_x * 1.4, f.metrics.hand_spacing];
    if (isShot) return [f.metrics.wrist_vel * 0.45, f.metrics.l_knee_angle / 40];
    return [f.metrics.l_knee_angle / 40, f.metrics.r_knee_angle / 40, f.metrics.torso_lean_deg / 30];
  };
  const dtwMap = proFrames.length
    ? dtwAlign(mineFrames.map(featureOf), proFrames.map(featureOf))
    : mineFrames.map((_, i) => i);

  const techRule = rules?.techniques?.[tech];
  const metricLabels = rules?.metric_labels || {};
  const checks = techRule?.checks || [];
  const diffs = [];

  for (const ck of checks) {
    const key = ck.metric;
    const mineVal = mineSummary[key];
    const proVal = proSummary[key];
    if (mineVal === undefined || mineVal === null) continue;
    const delta = proVal !== undefined ? mineVal - proVal : 0;
    const ratio = proVal ? mineVal / proVal : 1;
    const ctx = {
      mine: mineVal,
      pro: proVal ?? 0,
      delta,
      abs_delta: Math.abs(delta),
      mine_pct: mineVal * 100,
      ratio_pct: ratio * 100,
    };
    let severity = "good";
    let msg = "";

    if (ck.mode === "delta_from_pro" && proVal !== undefined) {
      if (ck.bad_delta && delta >= ck.bad_delta && ck.msg_high) {
        severity = "bad"; msg = formatTemplate(ck.msg_high, ctx);
      } else if (ck.warn_delta && delta >= ck.warn_delta && ck.msg_high) {
        severity = "warn"; msg = formatTemplate(ck.msg_high, ctx);
      } else if (ck.bad_delta && -delta >= ck.bad_delta && ck.msg_low) {
        severity = "bad"; msg = formatTemplate(ck.msg_low, ctx);
      } else if (ck.warn_delta && -delta >= ck.warn_delta && ck.msg_low) {
        severity = "warn"; msg = formatTemplate(ck.msg_low, ctx);
      }
    } else if (ck.mode === "min_threshold") {
      if (ck.bad_value !== undefined && mineVal < ck.bad_value) {
        severity = "bad"; msg = formatTemplate(ck.msg_low || "", ctx);
      } else if (ck.warn_value !== undefined && mineVal < ck.warn_value) {
        severity = "warn"; msg = formatTemplate(ck.msg_low || "", ctx);
      }
    } else if (ck.mode === "max_threshold") {
      if (ck.bad_value !== undefined && mineVal > ck.bad_value) {
        severity = "bad"; msg = formatTemplate(ck.msg_high || "", ctx);
      } else if (ck.warn_value !== undefined && mineVal > ck.warn_value) {
        severity = "warn"; msg = formatTemplate(ck.msg_high || "", ctx);
      }
    } else if (ck.mode === "ratio_to_pro" && proVal > 0.01) {
      if (ck.bad_ratio !== undefined && ratio < ck.bad_ratio) {
        severity = "bad"; msg = formatTemplate(ck.msg_low || "", ctx);
      } else if (ck.warn_ratio !== undefined && ratio < ck.warn_ratio) {
        severity = "warn"; msg = formatTemplate(ck.msg_low || "", ctx);
      }
    }

    if (severity !== "good" && msg) {
      diffs.push({
        metric: key,
        label: metricLabels[key]?.label || key,
        mine: Number(mineVal.toFixed(3)),
        pro: proVal !== undefined ? Number(proVal.toFixed(3)) : null,
        delta: Number(delta.toFixed(3)),
        severity,
        worst_frame: findWorstFrameForMetric(mineFrames, key),
        message: msg,
      });
    }
  }

  // Always show a positive card if everything passed
  if (!diffs.length) {
    diffs.push({
      metric: "overall",
      label: "フォーム総合",
      mine: mineSummary.avg_knee_angle,
      pro: proSummary.avg_knee_angle ?? null,
      delta: 0,
      severity: "good",
      worst_frame: 0,
      message: "プロお手本に近い非常に良いフォームです！同じテンポで反復しましょう。",
    });
  }

  const order = { bad: 0, warn: 1, good: 2 };
  diffs.sort((a, b) => order[a.severity] - order[b.severity]);

  return {
    pro_template_id: proTemplate?.meta?.clip_id || "unknown",
    dtw_align_map: dtwMap,
    diffs,
  };
}
