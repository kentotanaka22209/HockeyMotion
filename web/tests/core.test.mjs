import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  autoDetectClipAttributes,
  compareWithReference,
  computeScores,
  dtwAlign,
  extractEvents,
  Kalman2D,
  normalizeAndComputeMetrics,
  trackPuckSequence,
} from "../js/analysis-core.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rulesPath = path.resolve(__dirname, "../../shared/rules/biomechanics_rules.json");
const rules = JSON.parse(fs.readFileSync(rulesPath, "utf-8"));

function makeBasePose({
  cx = 120, cy = 110, torso = 50, shHalf = 22,
  lWrist = null, rWrist = null, lAnkle = null, rAnkle = null,
  noseDrop = 0.08,
} = {}) {
  return {
    nose: [cx, cy - torso * (1.28 - noseDrop), 0.99],
    l_eye: [cx - 4, cy - torso * 1.32, 0.99],
    r_eye: [cx + 4, cy - torso * 1.32, 0.99],
    l_ear: [cx - 8, cy - torso * 1.24, 0.99],
    r_ear: [cx + 8, cy - torso * 1.24, 0.99],
    l_shoulder: [cx - shHalf, cy - torso, 0.99],
    r_shoulder: [cx + shHalf, cy - torso, 0.99],
    l_elbow: [cx - shHalf - 10, cy - torso * 0.5, 0.99],
    r_elbow: [cx + shHalf + 10, cy - torso * 0.5, 0.99],
    l_wrist: lWrist || [cx - 12, cy - torso * 0.25, 0.99],
    r_wrist: rWrist || [cx + 12, cy - torso * 0.08, 0.99],
    l_hip: [cx - 10, cy, 0.99],
    r_hip: [cx + 10, cy, 0.99],
    l_knee: [cx - 16, cy + torso * 0.62, 0.99],
    r_knee: [cx + 16, cy + torso * 0.62, 0.99],
    l_ankle: lAnkle || [cx - 12, cy + torso * 1.22, 0.99],
    r_ankle: rAnkle || [cx + 12, cy + torso * 1.22, 0.99],
    l_heel: [cx - 12, cy + torso * 1.28, 0.99],
    r_heel: [cx + 12, cy + torso * 1.28, 0.99],
    l_foot: [cx - 8, cy + torso * 1.32, 0.99],
    r_foot: [cx + 16, cy + torso * 1.32, 0.99],
  };
}

test("Kalman2D converges cleanly on constant-velocity motion", () => {
  const kf = new Kalman2D(0, 0, 0.6);
  let pred = [0, 0];
  for (let i = 0; i < 20; i++) {
    kf.predict();
    const targetX = i * 5;
    pred = kf.update(targetX, 10);
  }
  assert.ok(Math.abs(pred[0] - 95) < 3.0, `Expected near 95, got ${pred[0]}`);
  assert.ok(kf.vx > 3.0, `Expected positive velocity convergence, got ${kf.vx}`);
});

test("Hybrid trackPuckSequence locks green biscuit and supports 1-tap bidirectional relock", () => {
  const w = 120;
  const h = 100;
  const n = 12;
  const frames = [];
  const poses = [];
  for (let i = 0; i < n; i++) {
    const buf = new Uint8ClampedArray(w * h * 4);
    for (let p = 0; p < w * h; p++) {
      buf[p * 4] = 40; buf[p * 4 + 1] = 45; buf[p * 4 + 2] = 52; buf[p * 4 + 3] = 255;
    }
    const px = 40 + i * 3;
    const py = 78;
    for (let dy = -3; dy <= 3; dy++) {
      for (let dx = -3; dx <= 3; dx++) {
        const x = px + dx;
        const y = py + dy;
        const idx = (y * w + x) * 4;
        buf[idx] = 25; buf[idx + 1] = 225; buf[idx + 2] = 85;
      }
    }
    frames.push(buf);
    poses.push(makeBasePose({ cx: 56, cy: 40, torso: 28, shHalf: 14 }));
  }

  const autoTracks = trackPuckSequence(frames, w, h, poses, { surfacePreset: "inline_green" });
  assert.equal(autoTracks.length, n);
  assert.ok(Math.abs(autoTracks[n - 1][0] - (40 + (n - 1) * 3)) < 10);

  const relocked = trackPuckSequence(frames, w, h, poses, {
    surfacePreset: "inline_green",
    tapSeed: { frameIdx: 6, x: 58, y: 78, hsv: { h: 136, s: 0.89, v: 0.88 } },
  });
  assert.equal(relocked[6][0], 58);
  assert.ok(Math.abs(relocked[0][0] - 40) < 10);
  assert.ok(Math.abs(relocked[n - 1][0] - 73) < 10);
});

test("6-technique autoDetectClipAttributes differentiates skating, handling, and shots", () => {
  // 1. Stickhandling (rapid wrist oscillation, stationary hips, front angle)
  const handlingPoses = Array.from({ length: 90 }, (_, i) => {
    const t = i / 30;
    const osc = Math.sin(t * 2 * Math.PI * 2.2) * 26;
    return makeBasePose({ cx: 120, cy: 110, torso: 50, shHalf: 24, rWrist: [120 + osc, 108, 0.99], lWrist: [108 + osc * 0.6, 94, 0.99] });
  });
  assert.equal(autoDetectClipAttributes(handlingPoses, [], 30).technique, "stickhandling");

  // 2. Forward stride (side angle, traveling hips)
  const stridePoses = Array.from({ length: 90 }, (_, i) =>
    makeBasePose({ cx: 40 + i * 2.0, cy: 110, torso: 50, shHalf: 8, lAnkle: [40 + i * 2 + Math.sin(i * 0.25) * 28, 170, 0.99] })
  );
  assert.equal(autoDetectClipAttributes(stridePoses, [], 30).technique, "forward_stride");

  // 3. Crossover (front angle, ankles crossing midline)
  const crossPoses = Array.from({ length: 90 }, (_, i) => {
    const cross = Math.sin(i * 0.18) * 32;
    return makeBasePose({
      cx: 120 + i * 0.4,
      cy: 110,
      torso: 50,
      shHalf: 24,
      lAnkle: [120 + i * 0.4 + cross, 172, 0.99],
      rAnkle: [120 + i * 0.4 - cross, 172, 0.99],
    });
  });
  assert.equal(autoDetectClipAttributes(crossPoses, [], 30).technique, "crossover");

  // 4. Slap shot (big windup above hip + explosive peak wrist speed)
  const slapPoses = Array.from({ length: 90 }, (_, i) => {
    let rx = 128; let ry = 108; let lx = 108; let ly = 96;
    if (i >= 36 && i <= 42) { rx = 90; ry = 66; lx = 100; ly = 72; } // raised high above hip
    if (i === 44) { rx = 115; ry = 102; }
    if (i === 45) { rx = 148; ry = 112; }
    if (i >= 46 && i <= 50) { rx = 165; ry = 104; }
    return makeBasePose({ cx: 120, cy: 110, torso: 50, shHalf: 24, lWrist: [lx, ly, 0.99], rWrist: [rx, ry, 0.99] });
  });
  assert.equal(autoDetectClipAttributes(slapPoses, [], 30).technique, "slap_shot");

  // 5. Wrist shot (moderate windup height, fast release with strong top-hand reach)
  const wristPoses = Array.from({ length: 90 }, (_, i) => {
    let rx = 124; let ry = 110; let lx = 108; let ly = 96;
    if (i >= 35 && i <= 42) { rx = 95; ry = 106; lx = 90; ly = 90; }
    if (i === 44) { rx = 120; ry = 108; lx = 102; ly = 85; }
    if (i === 45) { rx = 148; ry = 106; lx = 132; ly = 76; }
    if (i >= 46 && i <= 52) { rx = 158; ry = 104; lx = 146; ly = 72; }
    return makeBasePose({ cx: 120, cy: 110, torso: 50, shHalf: 14, lWrist: [lx, ly, 0.99], rWrist: [rx, ry, 0.99] });
  });
  assert.equal(autoDetectClipAttributes(wristPoses, [], 30).technique, "wrist_shot");

  // 6. Sweep pass (impulse below slap speed, compact reach)
  const passPoses = Array.from({ length: 90 }, (_, i) => {
    let rx = 122; let ry = 112; let lx = 112; let ly = 96;
    if (i >= 36 && i <= 42) { rx = 104; ry = 112; }
    if (i === 44) { rx = 116; ry = 112; }
    if (i === 45) { rx = 129; ry = 112; }
    if (i >= 46 && i <= 50) { rx = 136; ry = 110; }
    return makeBasePose({ cx: 120, cy: 110, torso: 50, shHalf: 24, lWrist: [lx, ly, 0.99], rWrist: [rx, ry, 0.99] });
  });
  assert.equal(autoDetectClipAttributes(passPoses, [], 30).technique, "sweep_pass");
});

test("Shooting metrics, 100-pt 5-axis radar scores, events, DTW, and rule diffs work end-to-end", () => {
  const poses = Array.from({ length: 90 }, (_, i) => {
    const shift = i >= 38 && i <= 48 ? (i - 38) * 1.8 : 0;
    const rwX = i < 38 ? 110 : i < 46 ? 110 + (i - 38) * 9 : 178;
    const lwX = i < 38 ? 98 : i < 46 ? 98 + (i - 38) * 6 : 148;
    return makeBasePose({
      cx: 100 + shift,
      cy: 110,
      torso: 50,
      shHalf: 14,
      lWrist: [lwX + shift, 88, 0.99],
      rWrist: [rwX + shift, 106, 0.99],
      noseDrop: i === 65 ? 0.42 : 0.05,
    });
  });
  const sticks = poses.map((p) => ({
    stick_top: [p.l_wrist[0] - 4, p.l_wrist[1] - 6, 0.9],
    stick_mid: [p.r_wrist[0] + 6, p.r_wrist[1] + 20, 0.9],
    blade_heel: [p.r_wrist[0] + 18, p.r_ankle[1] + 4, 0.9],
    blade_toe: [p.r_wrist[0] + 32, p.r_ankle[1] + 5, 0.9],
  }));
  const pucks = poses.map((p) => [p.r_wrist[0] + 30, p.r_ankle[1] + 5, 0.9]);

  const { frames, summary, events } = normalizeAndComputeMetrics(poses, sticks, pucks, {
    fps: 30,
    technique: "wrist_shot",
  });
  assert.equal(frames.length, 90);
  assert.ok(summary.quick_release_ms > 0);
  assert.ok(summary.weight_transfer_vel > 0);
  assert.ok(summary.top_hand_extension > 0.5);
  assert.ok(summary.release_head_up_ratio >= 0.8);
  assert.ok(events.some((e) => e.type === "release"));
  assert.ok(events.some((e) => e.type === "head_down_peak"));

  const scores = computeScores(summary, "wrist_shot", rules);
  assert.ok(scores.overall >= 0 && scores.overall <= 100);
  for (const k of ["stance", "rom_power", "vision", "tempo_release", "stability"]) {
    assert.ok(scores.axes[k] >= 0 && scores.axes[k] <= 100);
  }

  const aligned = dtwAlign([1, 2, 3, 4], [1, 2, 2, 3, 4]);
  assert.equal(aligned.length, 4);

  const proTpl = {
    meta: { clip_id: "pro_wrist_shot_side" },
    frames,
    summary: { ...summary, quick_release_ms: 140, release_knee_angle: 102 },
  };
  const cmp = compareWithReference(frames, { ...summary, quick_release_ms: 340, release_knee_angle: 130 }, proTpl, "wrist_shot", rules);
  assert.ok(cmp.diffs.length >= 2);
  assert.equal(cmp.diffs[0].severity, "bad");
});
