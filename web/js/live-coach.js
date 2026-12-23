/**
 * Live Camera Voice Coach + Full-Screen Neon Border Glow + Head-Up Streak/Rep Counter
 * + Rolling Worst-3 Moments Auto-Replay Ring Buffer.
 * Includes a Demo Simulation mode so users without a webcam can test live coaching instantly.
 */
import { angleDeg, dist2D } from "./analysis-core.js";
import { getPoseLandmarker, landmarksToPosePx } from "./pose-engine.js";

const BONE_PAIRS = [
  ["l_shoulder", "r_shoulder"], ["l_shoulder", "l_elbow"], ["l_elbow", "l_wrist"],
  ["r_shoulder", "r_elbow"], ["r_elbow", "r_wrist"], ["l_shoulder", "l_hip"],
  ["r_shoulder", "r_hip"], ["l_hip", "r_hip"], ["l_hip", "l_knee"],
  ["l_knee", "l_ankle"], ["r_hip", "r_knee"], ["r_knee", "r_ankle"],
];

export class LiveCoachController {
  constructor(els, callbacks = {}) {
    this.els = els; // { video, canvas, stage, statusText, kneeVal, headVal, streakVal, bestStreakVal, repVal, worstList }
    this.onStop = callbacks.onStop || (() => {});
    this.running = false;
    this.demoMode = false;
    this.demoData = null;
    this.facingMode = "user";
    this.stream = null;
    this.rafId = null;
    this.landmarker = null;
    this.audioCtx = null;

    // Settings
    this.voiceEnabled = true;
    this.drillMode = "handling";
    this.headPitchThresh = 0.18;
    this.kneeAlertThresh = 145;
    this.cooldownSec = 2.5;

    // Live telemetry state
    this.lastAlertTime = 0;
    this.headUpStreakSec = 0;
    this.bestStreakSec = 0;
    this.repCount = 0;
    this.lastFrameTime = 0;
    this.lastTsMs = -1;
    this.prevWristX = null;
    this.lastWristDir = 0;
    this.lastSnapshotAt = 0;
    this.worstMoments = []; // top 3 worst moments { score, reason, kneeDeg, pitch, timeStr, dataUrl }
  }

  configure(opts = {}) {
    if (opts.voiceEnabled !== undefined) this.voiceEnabled = !!opts.voiceEnabled;
    if (opts.drillMode) this.drillMode = opts.drillMode;
    if (opts.headPitchThresh !== undefined) this.headPitchThresh = Number(opts.headPitchThresh);
    if (opts.kneeAlertThresh !== undefined) this.kneeAlertThresh = Number(opts.kneeAlertThresh);
    if (opts.cooldownSec !== undefined) this.cooldownSec = Number(opts.cooldownSec);
  }

  speakAlert(text, toneHz = 660) {
    if (!this.voiceEnabled) return;
    const now = performance.now() / 1000;
    if (now - this.lastAlertTime < this.cooldownSec) return;
    this.lastAlertTime = now;

    // WebAudio short beep cue (visible/audible even on quiet links)
    try {
      if (!this.audioCtx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (AC) this.audioCtx = new AC();
      }
      if (this.audioCtx) {
        const osc = this.audioCtx.createOscillator();
        const gain = this.audioCtx.createGain();
        osc.frequency.value = toneHz;
        osc.type = "triangle";
        gain.gain.setValueAtTime(0.14, this.audioCtx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, this.audioCtx.currentTime + 0.16);
        osc.connect(gain);
        gain.connect(this.audioCtx.destination);
        osc.start();
        osc.stop(this.audioCtx.currentTime + 0.18);
      }
    } catch { /* audio blocked */ }

    try {
      if ("speechSynthesis" in window) {
        window.speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(text);
        u.lang = "ja-JP";
        u.rate = 1.15;
        window.speechSynthesis.speak(u);
      }
    } catch { /* speech blocked */ }
  }

  resetStats() {
    this.headUpStreakSec = 0;
    this.bestStreakSec = 0;
    this.repCount = 0;
    this.lastFrameTime = performance.now();
    this.lastAlertTime = 0;
    this.prevWristX = null;
    this.lastWristDir = 0;
    this.lastSnapshotAt = 0;
    this.worstMoments = [];
    this.updateHUD({ state: "good", knee: null, headDown: false, label: "準備完了" });
    this.renderWorstMoments([]);
  }

  async startCamera(facing = this.facingMode) {
    this.stop(false);
    this.facingMode = facing;
    this.demoMode = false;
    this.resetStats();

    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("このブラウザではカメラAPIが利用できません。「デモ映像で試す」をお使いください。");
    }
    this.stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: facing }, width: { ideal: 640 }, height: { ideal: 480 } },
      audio: false,
    });
    const { video } = this.els;
    video.srcObject = this.stream;
    video.removeAttribute("src");
    await video.play();

    this.els.statusText.textContent = "骨格モデル準備中...";
    this.landmarker = await getPoseLandmarker("LIVE_STREAM");
    this.running = true;
    this.lastFrameTime = performance.now();
    this.loopCamera();
  }

  async startDemo(videoUrl, templateDoc) {
    this.stop(false);
    this.demoMode = true;
    this.demoData = templateDoc;
    this.resetStats();

    const { video } = this.els;
    video.srcObject = null;
    video.src = videoUrl;
    video.loop = true;
    video.muted = true;
    video.playsInline = true;
    await video.play();

    this.running = true;
    this.lastFrameTime = performance.now();
    this.els.statusText.textContent = "デモ映像コーチング稼働中";
    this.loopDemo();
  }

  stop(triggerCallback = true) {
    this.running = false;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    const { video } = this.els;
    if (video) {
      video.pause();
      video.srcObject = null;
    }
    this.els.stage.dataset.glow = "idle";
    this.renderWorstMoments(this.worstMoments);
    if (triggerCallback) this.onStop(this.worstMoments);
  }

  loopCamera() {
    if (!this.running) return;
    const { video, canvas } = this.els;
    if (video.readyState >= 2 && this.landmarker) {
      const vw = video.videoWidth || 640;
      const vh = video.videoHeight || 480;
      if (canvas.width !== vw || canvas.height !== vh) {
        canvas.width = vw;
        canvas.height = vh;
      }
      const ctx = canvas.getContext("2d");
      ctx.save();
      if (this.facingMode === "user") {
        ctx.translate(vw, 0);
        ctx.scale(-1, 1);
      }
      ctx.drawImage(video, 0, 0, vw, vh);
      ctx.restore();

      const now = performance.now();
      let tsMs = Math.round(now);
      if (tsMs <= this.lastTsMs) tsMs = this.lastTsMs + 1;
      this.lastTsMs = tsMs;

      const res = this.landmarker.detectForVideo(canvas, tsMs);
      const lms = res?.landmarks?.[0];
      if (lms) {
        const pose = landmarksToPosePx(lms, vw, vh);
        this.processPoseFrame(ctx, pose, vw, vh, now);
      } else {
        this.updateHUD({ state: "idle", knee: null, headDown: false, label: "全身を映してください" });
      }
    }
    this.rafId = requestAnimationFrame(() => this.loopCamera());
  }

  loopDemo() {
    if (!this.running || !this.demoData) return;
    const { video, canvas } = this.els;
    const frames = this.demoData.frames || [];
    const fps = this.demoData.meta?.fps || 30;
    const vw = video.videoWidth || this.demoData.meta?.video_width || 640;
    const vh = video.videoHeight || this.demoData.meta?.video_height || 360;
    if (canvas.width !== vw || canvas.height !== vh) {
      canvas.width = vw;
      canvas.height = vh;
    }
    const ctx = canvas.getContext("2d");
    if (video.readyState >= 2) {
      ctx.drawImage(video, 0, 0, vw, vh);
    } else {
      ctx.fillStyle = "#0b1120";
      ctx.fillRect(0, 0, vw, vh);
    }
    if (frames.length) {
      const idx = Math.floor((video.currentTime || 0) * fps) % frames.length;
      const pose = frames[idx].pose_px;
      // Scale pose coordinates if display video dimensions differ from metadata
      const mw = this.demoData.meta?.video_width || vw;
      const mh = this.demoData.meta?.video_height || vh;
      const scaled = {};
      for (const [k, pt] of Object.entries(pose)) {
        scaled[k] = [pt[0] * (vw / mw), pt[1] * (vh / mh), pt[2]];
      }
      this.processPoseFrame(ctx, scaled, vw, vh, performance.now(), idx);
    }
    this.rafId = requestAnimationFrame(() => this.loopDemo());
  }

  processPoseFrame(ctx, pose, vw, vh, nowMs, demoFrameIdx = null) {
    const dt = Math.min(0.2, Math.max(0.001, (nowMs - this.lastFrameTime) / 1000));
    this.lastFrameTime = nowMs;

    const lk = angleDeg(pose.l_hip, pose.l_knee, pose.l_ankle);
    const rk = angleDeg(pose.r_hip, pose.r_knee, pose.r_ankle);
    const avgKnee = 0.5 * (lk + rk);
    const hipC = [0.5 * (pose.l_hip[0] + pose.r_hip[0]), 0.5 * (pose.l_hip[1] + pose.r_hip[1])];
    const shC = [0.5 * (pose.l_shoulder[0] + pose.r_shoulder[0]), 0.5 * (pose.l_shoulder[1] + pose.r_shoulder[1])];
    const torso = Math.max(12, dist2D(hipC, shC));
    const earMidY = 0.5 * (pose.l_ear[1] + pose.r_ear[1]);
    let headPitch = (pose.nose[1] - earMidY) / torso;

    // In demo mode, subtly cycle simulated checks if the pro clip itself stays perfect
    if (this.demoMode && demoFrameIdx !== null) {
      const m = demoFrameIdx % 120;
      if (m > 75 && m < 92) headPitch = Math.max(headPitch, this.headPitchThresh + 0.08);
    }

    const headDown = headPitch > this.headPitchThresh;
    const shallowKnee = avgKnee > this.kneeAlertThresh;

    let state = "good";
    let label = "GOOD STANCE / HEAD UP";
    let stroke = "#4ade80";
    let worstScore = 0;
    let reason = "";

    if (headDown) {
      state = "bad";
      label = "ヘッドアップ！顔を起こす";
      stroke = "#f43f5e";
      worstScore = 100 + (headPitch - this.headPitchThresh) * 200;
      reason = "ヘッドダウン検出";
      this.headUpStreakSec = 0;
      this.speakAlert("ヘッドアップ", 420);
    } else if (shallowKnee && (this.drillMode !== "handling" || avgKnee > this.kneeAlertThresh + 4)) {
      state = "warn";
      label = "腰を落として！膝を曲げる";
      stroke = "#facc15";
      worstScore = 40 + (avgKnee - this.kneeAlertThresh) * 2.5;
      reason = `膝が浅い (${Math.round(avgKnee)}°)`;
      this.headUpStreakSec += dt;
      this.speakAlert("腰を落として", 540);
    } else {
      this.headUpStreakSec += dt;
    }
    if (this.headUpStreakSec > this.bestStreakSec) this.bestStreakSec = this.headUpStreakSec;

    // Rep / dribble counter from wrist lateral reversals
    const wx = (pose.l_wrist[0] + pose.r_wrist[0]) * 0.5 - hipC[0];
    if (this.prevWristX !== null) {
      const dx = wx - this.prevWristX;
      if (Math.abs(dx) > torso * 0.04) {
        const dir = dx > 0 ? 1 : -1;
        if (this.lastWristDir !== 0 && dir !== this.lastWristDir) {
          this.repCount += 1;
        }
        this.lastWristDir = dir;
      }
    }
    this.prevWristX = wx;

    // Draw live skeleton overlay
    ctx.save();
    ctx.lineWidth = Math.max(3, vw * 0.006);
    ctx.strokeStyle = stroke;
    ctx.lineCap = "round";
    for (const [a, b] of BONE_PAIRS) {
      const pa = pose[a];
      const pb = pose[b];
      if (!pa || !pb) continue;
      ctx.beginPath();
      ctx.moveTo(pa[0], pa[1]);
      ctx.lineTo(pb[0], pb[1]);
      ctx.stroke();
    }
    ctx.fillStyle = "#e2e8f0";
    for (const k of ["nose", "l_shoulder", "r_shoulder", "l_wrist", "r_wrist", "l_knee", "r_knee", "l_ankle", "r_ankle"]) {
      const pt = pose[k];
      if (!pt) continue;
      ctx.beginPath();
      ctx.arc(pt[0], pt[1], Math.max(4, vw * 0.008), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // Rolling worst-3 snapshot buffer (throttle captures to >= 0.7s apart)
    if (worstScore > 25 && nowMs - this.lastSnapshotAt > 700) {
      this.lastSnapshotAt = nowMs;
      let dataUrl = "";
      try {
        dataUrl = this.els.canvas.toDataURL("image/jpeg", 0.65);
      } catch {
        dataUrl = "";
      }
      const entry = {
        score: Number(worstScore.toFixed(1)),
        reason,
        kneeDeg: Math.round(avgKnee),
        pitch: Number(headPitch.toFixed(2)),
        timeStr: new Date().toLocaleTimeString("ja-JP"),
        dataUrl,
      };
      this.worstMoments.push(entry);
      this.worstMoments.sort((a, b) => b.score - a.score);
      if (this.worstMoments.length > 3) this.worstMoments.length = 3;
      this.renderWorstMoments(this.worstMoments);
    }

    this.updateHUD({ state, knee: Math.round(avgKnee), headDown, label });
  }

  updateHUD({ state, knee, headDown, label }) {
    this.els.stage.dataset.glow = state;
    this.els.statusText.textContent = label;
    this.els.kneeVal.textContent = knee !== null ? `${knee}°` : "--°";
    this.els.headVal.textContent = headDown ? "HEAD DOWN" : "HEAD UP";
    this.els.headVal.style.color = headDown ? "#f43f5e" : "#4ade80";
    this.els.streakVal.textContent = `${this.headUpStreakSec.toFixed(1)}s`;
    this.els.bestStreakVal.textContent = `${this.bestStreakSec.toFixed(1)}s`;
    this.els.repVal.textContent = `${this.repCount}`;
  }

  renderWorstMoments(items) {
    const host = this.els.worstList;
    if (!host) return;
    if (!items.length) {
      host.innerHTML = `<div class="empty-note">練習中にヘッドダウンや腰高が検出されると、ワースト3瞬間が自動でここに記録されます。</div>`;
      return;
    }
    host.innerHTML = items.map((item, idx) => `
      <div class="worst-card">
        <div class="worst-thumb">
          ${item.dataUrl ? `<img src="${item.dataUrl}" alt="ワースト${idx + 1}" />` : `<div class="worst-placeholder">Frame #${idx + 1}</div>`}
          <span class="badge bad">#${idx + 1}</span>
        </div>
        <div class="worst-meta">
          <strong>${item.reason}</strong>
          <div class="muted">膝角 ${item.kneeDeg}° ・ ピッチ ${item.pitch} ・ ${item.timeStr}</div>
        </div>
      </div>
    `).join("");
  }
}
