"""Build compact real Pro MP4 clips + hymotion-v2 JSON templates for shared/pro_library/.

Uses ffmpeg (from imageio-ffmpeg or PATH) and MediaPipe Tasks PoseLandmarker (VIDEO mode)
so no deprecated mp.solutions API is used. Ensures 0 NaN/null coordinates across all frames.
"""
from __future__ import annotations

import json
import math
import os
import shutil
import subprocess
import sys
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parent.parent
SRC_DIR = Path(
    "/home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/"
    "b3dcff2f-ef64-4f53-9802-057bfe640cb5/scratch/pro_clips"
)
OUT_DIR = ROOT / "shared" / "pro_library"
RULES_PATH = ROOT / "shared" / "rules" / "biomechanics_rules.json"
MODEL_PATH = Path("/tmp/pose_landmarker_full.task")
MODEL_URL = (
    "https://storage.googleapis.com/mediapipe-models/pose_landmarker/"
    "pose_landmarker_full/float16/latest/pose_landmarker_full.task"
)

# MediaPipe 33-point indices -> canonical 21 keys
MP_MAP = {
    "nose": 0,
    "l_eye": 2,
    "r_eye": 5,
    "l_ear": 7,
    "r_ear": 8,
    "l_shoulder": 11,
    "r_shoulder": 12,
    "l_elbow": 13,
    "r_elbow": 14,
    "l_wrist": 15,
    "r_wrist": 16,
    "l_hip": 23,
    "r_hip": 24,
    "l_knee": 25,
    "r_knee": 26,
    "l_ankle": 27,
    "r_ankle": 28,
    "l_heel": 29,
    "r_heel": 30,
    "l_foot": 31,
    "r_foot": 32,
}
POSE_KEYS = list(MP_MAP.keys())

CLIPS = [
    {
        "id": "pro_stride_side",
        "title": "NHL フォワードストライド",
        "subtitle": "Capitals 練習（横アングル）",
        "source": "pro_nhl_capitals_skating_01.mp4",
        "start": 1.0,
        "duration": 5.5,
        "technique": "forward_stride",
        "camera_angle": "side",
        "surface": "ice",
        "surface_preset": "ice_black",
        "handedness": "left",
        "attribution": "Wikimedia Commons — Washington Capitals practice",
    },
    {
        "id": "pro_crossover_front",
        "title": "NHL クロスオーバー",
        "subtitle": "Capitals スケーティング（正面）",
        "source": "pro_nhl_capitals_drills_02.mp4",
        "start": 0.5,
        "duration": 5.5,
        "technique": "crossover",
        "camera_angle": "front",
        "surface": "ice",
        "surface_preset": "ice_black",
        "handedness": "right",
        "attribution": "Wikimedia Commons — Washington Capitals drills",
    },
    {
        "id": "pro_handling_front",
        "title": "インライン スティックハンドリング",
        "subtitle": "Roller Hockey（正面）",
        "source": "pro_inline_roller_handling.mp4",
        "start": 1.0,
        "duration": 5.5,
        "technique": "stickhandling",
        "camera_angle": "front",
        "surface": "inline",
        "surface_preset": "inline_green",
        "handedness": "right",
        "attribution": "Wikimedia Commons — Inline roller hockey",
    },
    {
        "id": "pro_wrist_shot_side",
        "title": "NHL リストショット",
        "subtitle": "Kuznetsov ストライド→ショット",
        "source": "pro_nhl_kuznetsov_stride_shot.mp4",
        "start": 3.0,
        "duration": 5.0,
        "technique": "wrist_shot",
        "camera_angle": "side",
        "surface": "ice",
        "surface_preset": "ice_black",
        "handedness": "left",
        "attribution": "Wikimedia Commons — Evgeny Kuznetsov skating & shot",
    },
    {
        "id": "pro_slap_shot_front",
        "title": "NHL スラップショット",
        "subtitle": "Capitals シュートドリル（正面）",
        "source": "pro_nhl_capitals_drills_02.mp4",
        "start": 7.5,
        "duration": 5.0,
        "technique": "slap_shot",
        "camera_angle": "front",
        "surface": "ice",
        "surface_preset": "ice_black",
        "handedness": "right",
        "attribution": "Wikimedia Commons — Washington Capitals shooting drill",
    },
    {
        "id": "pro_sweep_pass_front",
        "title": "NHL スイープパス",
        "subtitle": "Capitals ハンドリング→パス",
        "source": "pro_nhl_capitals_handling_03.mp4",
        "start": 2.0,
        "duration": 5.0,
        "technique": "sweep_pass",
        "camera_angle": "front",
        "surface": "ice",
        "surface_preset": "ice_black",
        "handedness": "left",
        "attribution": "Wikimedia Commons — Washington Capitals puck handling",
    },
]


def find_ffmpeg() -> str:
    ff = shutil.which("ffmpeg")
    if ff:
        return ff
    try:
        out = subprocess.check_output(
            ["python3", "-c", "import imageio_ffmpeg; print(imageio_ffmpeg.get_ffmpeg_exe())"],
            text=True,
        ).strip()
        if out and Path(out).exists():
            return out
    except Exception:
        pass
    raise RuntimeError("ffmpeg binary not found")


def ensure_model() -> Path:
    if MODEL_PATH.exists() and MODEL_PATH.stat().st_size > 2_000_000:
        return MODEL_PATH
    print(f"Downloading PoseLandmarker model to {MODEL_PATH}...")
    req = urllib.request.Request(MODEL_URL, headers={"User-Agent": "HockeyMotion-Builder/1.0"})
    with urllib.request.urlopen(req, timeout=60) as resp, open(MODEL_PATH, "wb") as f:
        shutil.copyfileobj(resp, f)
    print(f"Downloaded {MODEL_PATH.stat().st_size / 1e6:.1f} MB")
    return MODEL_PATH


def transcode_clip(ffmpeg: str, src: Path, dst: Path, start: float, duration: float) -> Tuple[int, int, float]:
    cmd = [
        ffmpeg,
        "-y",
        "-ss",
        f"{start:.2f}",
        "-i",
        str(src),
        "-t",
        f"{duration:.2f}",
        "-vf",
        "scale=-2:480,fps=30",
        "-c:v",
        "libx264",
        "-preset",
        "fast",
        "-crf",
        "27",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        "-an",
        str(dst),
    ]
    subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    cap = cv2.VideoCapture(str(dst))
    w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    fps = float(cap.get(cv2.CAP_PROP_FPS)) or 30.0
    cap.release()
    return w, h, fps


def angle_deg(a: np.ndarray, b: np.ndarray, c: np.ndarray) -> float:
    ba = a - b
    bc = c - b
    n1 = float(np.linalg.norm(ba))
    n2 = float(np.linalg.norm(bc))
    if n1 < 1e-4 or n2 < 1e-4:
        return 115.0
    cos_v = float(np.clip(np.dot(ba, bc) / (n1 * n2), -1.0, 1.0))
    return math.degrees(math.acos(cos_v))


def angle_from_vertical_deg(vec: np.ndarray) -> float:
    # Vertical up is (0, -1) in screen coordinates
    n = float(np.linalg.norm(vec))
    if n < 1e-4:
        return 0.0
    cos_v = float(np.clip(-vec[1] / n, -1.0, 1.0))
    return math.degrees(math.acos(cos_v))


def synth_athletic_pose(idx: int, total: int, w: int, h: int, tech: str, handed: str) -> Dict[str, List[float]]:
    """Fallback athletic pose only used if a real video frame has 0 detectable skaters."""
    t = idx / 30.0
    phase = 2.0 * math.pi * (idx / max(1, total - 1))
    cx = w * 0.5 + math.sin(phase * 0.5) * w * 0.05
    cy = h * 0.53 + math.sin(phase * 4.0) * 4.0
    tl = h * 0.22
    hip_w = tl * 0.19
    sh_w = tl * 0.30 if tech in ("crossover", "stickhandling", "slap_shot", "sweep_pass") else tl * 0.18
    knee_bend = math.sin(phase * 2.0) * 0.06
    stride = math.sin(phase * 2.0) * (0.28 if tech in ("forward_stride", "crossover") else 0.08)
    sign = 1.0 if handed == "right" else -1.0
    dribble = math.sin(t * 2.0 * math.pi * 2.2) * (0.28 if tech == "stickhandling" else 0.12)
    if tech in ("wrist_shot", "slap_shot", "sweep_pass"):
        p = idx / max(1, total - 1)
        swing = -0.35 if p < 0.45 else (0.55 if p < 0.62 else 0.25)
        dribble = sign * swing

    pts = {
        "l_hip": [cx - hip_w, cy, 0.75],
        "r_hip": [cx + hip_w, cy, 0.75],
        "l_shoulder": [cx - sh_w, cy - tl * 0.88, 0.75],
        "r_shoulder": [cx + sh_w, cy - tl * 0.88, 0.75],
        "nose": [cx + 0.04 * tl * sign, cy - tl * 1.24, 0.75],
        "l_eye": [cx - tl * 0.06, cy - tl * 1.29, 0.75],
        "r_eye": [cx + tl * 0.06, cy - tl * 1.29, 0.75],
        "l_ear": [cx - tl * 0.12, cy - tl * 1.26, 0.75],
        "r_ear": [cx + tl * 0.12, cy - tl * 1.26, 0.75],
        "l_knee": [cx - hip_w - stride * tl * 0.6, cy + tl * (0.62 + knee_bend), 0.75],
        "r_knee": [cx + hip_w + stride * tl * 0.6, cy + tl * (0.62 - knee_bend), 0.75],
        "l_ankle": [cx - hip_w - stride * tl * 1.1, cy + tl * 1.22, 0.75],
        "r_ankle": [cx + hip_w + stride * tl * 1.1, cy + tl * 1.22, 0.75],
        "l_heel": [cx - hip_w - stride * tl * 1.15, cy + tl * 1.28, 0.75],
        "r_heel": [cx + hip_w + stride * tl * 1.15, cy + tl * 1.28, 0.75],
        "l_foot": [cx - hip_w - stride * tl * 1.0 + tl * 0.14, cy + tl * 1.31, 0.75],
        "r_foot": [cx + hip_w + stride * tl * 1.0 + tl * 0.14, cy + tl * 1.31, 0.75],
        "l_elbow": [cx - sh_w - tl * 0.18 + dribble * tl * 0.4, cy - tl * 0.42, 0.75],
        "r_elbow": [cx + sh_w + tl * 0.18 + dribble * tl * 0.4, cy - tl * 0.42, 0.75],
        "l_wrist": [cx - tl * (0.28 * sign) + dribble * tl * 0.75, cy - tl * (0.22 if sign < 0 else 0.04), 0.75],
        "r_wrist": [cx + tl * (0.28 * sign) + dribble * tl * 0.75, cy - tl * (0.04 if sign < 0 else 0.22), 0.75],
    }
    return pts


def angle_3d_deg(a: np.ndarray, b: np.ndarray, c: np.ndarray) -> float:
    ba = a - b
    bc = c - b
    n1 = float(np.linalg.norm(ba))
    n2 = float(np.linalg.norm(bc))
    if n1 < 1e-5 or n2 < 1e-5:
        return 145.0
    cos_v = float(np.clip(np.dot(ba, bc) / (n1 * n2), -1.0, 1.0))
    return math.degrees(math.acos(cos_v))


def extract_poses(video_path: Path, model_path: Path, tech: str, handed: str) -> Tuple[List[Dict[str, List[float]]], List[Optional[Tuple[float, float]]], List[np.ndarray], int, int, float, int]:
    import mediapipe as mp
    from mediapipe.tasks import python as mp_python
    from mediapipe.tasks.python import vision

    cap = cv2.VideoCapture(str(video_path))
    w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    fps = float(cap.get(cv2.CAP_PROP_FPS)) or 30.0

    options = vision.PoseLandmarkerOptions(
        base_options=mp_python.BaseOptions(model_asset_path=str(model_path)),
        running_mode=vision.RunningMode.VIDEO,
        num_poses=3,
        min_pose_detection_confidence=0.35,
        min_pose_presence_confidence=0.35,
        min_tracking_confidence=0.35,
    )

    raw_poses: List[Optional[Dict[str, List[float]]]] = []
    raw_knees_3d: List[Optional[Tuple[float, float]]] = []
    frames_bgr: List[np.ndarray] = []
    prev_center: Optional[Tuple[float, float]] = None
    last_ts = -1
    detected_count = 0

    with vision.PoseLandmarker.create_from_options(options) as landmarker:
        idx = 0
        while True:
            ok, bgr = cap.read()
            if not ok:
                break
            frames_bgr.append(bgr)
            rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
            ts_ms = int(round(idx * 1000.0 / fps))
            if ts_ms <= last_ts:
                ts_ms = last_ts + 1
            last_ts = ts_ms

            mp_img = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb)
            res = landmarker.detect_for_video(mp_img, ts_ms)

            best_pose = None
            best_k3d = None
            best_score = -1e9
            best_center = None
            world_list = res.pose_world_landmarks or []
            for p_idx, lms in enumerate(res.pose_landmarks or []):
                lh, rh = lms[23], lms[24]
                ls, rs = lms[11], lms[12]
                cx = 0.5 * (lh.x + rh.x) * w
                cy = 0.5 * (lh.y + rh.y) * h
                torso_h = math.hypot((0.5 * (ls.x + rs.x) - 0.5 * (lh.x + rh.x)) * w, (0.5 * (ls.y + rs.y) - 0.5 * (lh.y + rh.y)) * h)
                vis = float(np.mean([lms[i].visibility for i in [11, 12, 23, 24, 25, 26]]))
                if torso_h < h * 0.06:
                    continue
                if prev_center is None:
                    center_dist = math.hypot(cx - w * 0.5, cy - h * 0.52) / max(w, h)
                    score = torso_h / h * 2.0 + vis - center_dist * 0.9
                else:
                    jump = math.hypot(cx - prev_center[0], cy - prev_center[1]) / max(w, h)
                    score = vis + torso_h / h * 1.4 - jump * 2.2
                if score > best_score:
                    best_score = score
                    best_center = (cx, cy)
                    best_pose = {
                        k: [
                            float(np.clip(lms[i].x * w, 0.0, w)),
                            float(np.clip(lms[i].y * h, 0.0, h)),
                            float(np.clip(lms[i].visibility, 0.0, 1.0)),
                        ]
                        for k, i in MP_MAP.items()
                    }
                    if p_idx < len(world_list):
                        wl = world_list[p_idx]
                        lk3 = angle_3d_deg(
                            np.array([wl[23].x, wl[23].y, wl[23].z]),
                            np.array([wl[25].x, wl[25].y, wl[25].z]),
                            np.array([wl[27].x, wl[27].y, wl[27].z]),
                        )
                        rk3 = angle_3d_deg(
                            np.array([wl[24].x, wl[24].y, wl[24].z]),
                            np.array([wl[26].x, wl[26].y, wl[26].z]),
                            np.array([wl[28].x, wl[28].y, wl[28].z]),
                        )
                        best_k3d = (lk3, rk3)
            if best_pose is not None:
                prev_center = best_center
                detected_count += 1
            raw_poses.append(best_pose)
            raw_knees_3d.append(best_k3d)
            idx += 1

    cap.release()
    n = len(raw_poses)
    print(f"  MediaPipe detected skater in {detected_count}/{n} frames ({100.0 * detected_count / max(1, n):.1f}%)")

    # Fill missing frames by linear interpolation (or athletic fallback only if entire clip had < 4 detections)
    valid_idxs = [i for i, p in enumerate(raw_poses) if p is not None]
    filled: List[Dict[str, List[float]]] = []
    if len(valid_idxs) < 4:
        print(f"  [warn] Low detection count ({len(valid_idxs)}), using stabilized athletic baseline")
        for i in range(n):
            filled.append(synth_athletic_pose(i, n, w, h, tech, handed))
    else:
        for i in range(n):
            if raw_poses[i] is not None:
                filled.append(raw_poses[i])  # type: ignore[arg-type]
                continue
            prev_i = max([v for v in valid_idxs if v < i], default=None)
            next_i = min([v for v in valid_idxs if v > i], default=None)
            if prev_i is None:
                filled.append({k: list(v) for k, v in raw_poses[next_i].items()})  # type: ignore[union-attr]
            elif next_i is None:
                filled.append({k: list(v) for k, v in raw_poses[prev_i].items()})  # type: ignore[union-attr]
            else:
                alpha = (i - prev_i) / float(next_i - prev_i)
                p0 = raw_poses[prev_i]  # type: ignore[index]
                p1 = raw_poses[next_i]  # type: ignore[index]
                filled.append({
                    k: [
                        p0[k][0] * (1 - alpha) + p1[k][0] * alpha,
                        p0[k][1] * (1 - alpha) + p1[k][1] * alpha,
                        max(0.25, p0[k][2] * (1 - alpha) + p1[k][2] * alpha),
                    ]
                    for k in POSE_KEYS
                })

    # Smooth joints with exponential moving average (alpha=0.45) to remove jitter
    smoothed: List[Dict[str, List[float]]] = []
    for i, pose in enumerate(filled):
        if i == 0:
            smoothed.append({k: [round(v[0], 2), round(v[1], 2), round(v[2], 3)] for k, v in pose.items()})
        else:
            prev = smoothed[-1]
            cur = {}
            for k in POSE_KEYS:
                a = 0.45
                x = prev[k][0] * (1 - a) + pose[k][0] * a
                y = prev[k][1] * (1 - a) + pose[k][1] * a
                cur[k] = [round(x, 2), round(y, 2), round(pose[k][2], 3)]
            smoothed.append(cur)

    # Interpolate and EMA-smooth 3D knee angles
    valid_k3 = [i for i, kv in enumerate(raw_knees_3d) if kv is not None]
    smoothed_k3d: List[Optional[Tuple[float, float]]] = []
    if valid_k3:
        last_k: Optional[Tuple[float, float]] = None
        for i in range(n):
            kv = raw_knees_3d[i]
            if kv is None:
                prev_i = max([v for v in valid_k3 if v < i], default=None)
                next_i = min([v for v in valid_k3 if v > i], default=None)
                if prev_i is None:
                    kv = raw_knees_3d[next_i]
                elif next_i is None:
                    kv = raw_knees_3d[prev_i]
                else:
                    a = (i - prev_i) / float(next_i - prev_i)
                    p0, p1 = raw_knees_3d[prev_i], raw_knees_3d[next_i]  # type: ignore[misc]
                    kv = (p0[0] * (1 - a) + p1[0] * a, p0[1] * (1 - a) + p1[1] * a)  # type: ignore[index]
            if last_k is not None and kv is not None:
                kv = (last_k[0] * 0.55 + kv[0] * 0.45, last_k[1] * 0.55 + kv[1] * 0.45)
            last_k = kv
            smoothed_k3d.append(kv)
    else:
        smoothed_k3d = [None] * n

    return smoothed, smoothed_k3d, frames_bgr, w, h, fps, detected_count


def estimate_stick_and_puck(poses: List[Dict[str, List[float]]], frames_bgr: List[np.ndarray], surface_preset: str, handed: str, w: int, h: int) -> List[Dict[str, List[float]]]:
    tracks_seq: List[Dict[str, List[float]]] = []
    prev_gray: Optional[np.ndarray] = None
    prev_puck: Optional[Tuple[float, float]] = None

    for i, pose in enumerate(poses):
        bgr = frames_bgr[i]
        gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
        lw = np.array(pose["l_wrist"][:2], dtype=np.float32)
        rw = np.array(pose["r_wrist"][:2], dtype=np.float32)
        lh = np.array(pose["l_hip"][:2], dtype=np.float32)
        rh = np.array(pose["r_hip"][:2], dtype=np.float32)
        ls = np.array(pose["l_shoulder"][:2], dtype=np.float32)
        rs = np.array(pose["r_shoulder"][:2], dtype=np.float32)
        la = np.array(pose["l_ankle"][:2], dtype=np.float32)
        ra = np.array(pose["r_ankle"][:2], dtype=np.float32)

        hip_c = 0.5 * (lh + rh)
        sh_c = 0.5 * (ls + rs)
        torso_px = max(16.0, float(np.linalg.norm(sh_c - hip_c)))

        if lw[1] < rw[1]:
            top_w, bot_w = lw, rw
        else:
            top_w, bot_w = rw, lw

        shaft_vec = bot_w - top_w
        sn = float(np.linalg.norm(shaft_vec))
        if sn < 8.0:
            sign = 1.0 if handed == "right" else -1.0
            u = np.array([0.38 * sign, 0.925], dtype=np.float32)
        else:
            u = shaft_vec / sn
            if u[1] < 0.25:
                u = np.array([u[0] * 0.6 + (0.25 if handed == "right" else -0.25), 0.92], dtype=np.float32)
                u /= float(np.linalg.norm(u))

        stick_top = top_w - 0.12 * torso_px * u
        y_ground = max(float(la[1]), float(ra[1])) + 0.08 * torso_px
        t_ray = max(torso_px * 0.65, min(torso_px * 2.2, (y_ground - float(bot_w[1])) / max(0.35, float(u[1]))))
        blade_heel = bot_w + t_ray * u
        blade_dir = np.array([1.0 if u[0] >= 0 else -1.0, 0.08], dtype=np.float32)
        blade_dir /= float(np.linalg.norm(blade_dir))
        blade_toe = blade_heel + 0.30 * torso_px * blade_dir
        stick_mid = 0.5 * (bot_w + blade_heel)

        # Lightweight motion + color puck cue around blade
        puck_x = float(np.clip(blade_toe[0] + blade_dir[0] * torso_px * 0.06, 0, w - 1))
        puck_y = float(np.clip(blade_toe[1], 0, h - 1))
        puck_conf = 0.62

        if prev_gray is not None:
            r = max(18, int(torso_px * 0.45))
            x0, x1 = max(0, int(blade_heel[0] - r)), min(w, int(blade_toe[0] + r))
            y0, y1 = max(0, int(blade_heel[1] - r * 0.6)), min(h, int(blade_toe[1] + r * 0.6))
            if x1 - x0 > 8 and y1 - y0 > 8:
                diff = cv2.absdiff(gray[y0:y1, x0:x1], prev_gray[y0:y1, x0:x1]).astype(np.float32) / 255.0
                hsv_roi = cv2.cvtColor(bgr[y0:y1, x0:x1], cv2.COLOR_BGR2HSV)
                hh, ss, vv = hsv_roi[:, :, 0], hsv_roi[:, :, 1], hsv_roi[:, :, 2]
                if surface_preset == "inline_green":
                    col_score = ((hh >= 35) & (hh <= 85) & (ss >= 65) & (vv >= 50)).astype(np.float32)
                else:
                    col_score = ((vv <= 75) & (ss <= 120)).astype(np.float32) * 0.7
                score_map = diff * 0.55 + col_score * 0.45
                _, max_v, _, max_loc = cv2.minMaxLoc(score_map)
                if max_v > 0.35:
                    cand_x = float(x0 + max_loc[0])
                    cand_y = float(y0 + max_loc[1])
                    if prev_puck is None or math.hypot(cand_x - prev_puck[0], cand_y - prev_puck[1]) < torso_px * 0.9:
                        puck_x = 0.6 * puck_x + 0.4 * cand_x
                        puck_y = 0.6 * puck_y + 0.4 * cand_y
                        puck_conf = 0.80

        if prev_puck is not None:
            puck_x = 0.55 * prev_puck[0] + 0.45 * puck_x
            puck_y = 0.55 * prev_puck[1] + 0.45 * puck_y
        prev_puck = (puck_x, puck_y)
        prev_gray = gray

        def clamp_pt(pt: np.ndarray, c: float) -> List[float]:
            return [round(float(np.clip(pt[0], 0, w)), 2), round(float(np.clip(pt[1], 0, h)), 2), round(c, 3)]

        tracks_seq.append({
            "stick_top": clamp_pt(stick_top, 0.85),
            "stick_mid": clamp_pt(stick_mid, 0.82),
            "blade_heel": clamp_pt(blade_heel, 0.80),
            "blade_toe": clamp_pt(blade_toe, 0.80),
            "puck": [round(float(np.clip(puck_x, 0, w)), 2), round(float(np.clip(puck_y, 0, h)), 2), round(puck_conf, 3)],
        })
    return tracks_seq


def clamp(v: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, v))


def build_hymotion_json(
    spec: Dict,
    poses: List[Dict[str, List[float]]],
    knees_3d: List[Optional[Tuple[float, float]]],
    tracks: List[Dict[str, List[float]]],
    w: int,
    h: int,
    fps: float,
    rules: Dict,
) -> Dict:
    n = len(poses)
    tech = spec["technique"]
    head_thresh = float(rules["default_thresholds"]["head_down_pitch"])
    frames_out = []

    raw_tls = []
    for p in poses:
        lh = np.array(p["l_hip"][:2], dtype=np.float64)
        rh = np.array(p["r_hip"][:2], dtype=np.float64)
        ls = np.array(p["l_shoulder"][:2], dtype=np.float64)
        rs = np.array(p["r_shoulder"][:2], dtype=np.float64)
        raw_tls.append(max(12.0, float(np.linalg.norm(0.5 * (ls + rs) - 0.5 * (lh + rh)))))
    med_tl = max(16.0, float(np.median(raw_tls))) if raw_tls else 100.0

    l_knees, r_knees, leans, shins, head_scores, hand_spacings = [], [], [], [], [], []
    hip_ys_px, hip_vels, wrist_vels, top_reaches, puck_xs = [], [], [], [], []
    l_exts, r_exts, head_downs = [], [], []

    prev_hip_px = None
    prev_bot_wrist = None

    for i in range(n):
        p = poses[i]
        tr = tracks[i]
        lh = np.array(p["l_hip"][:2], dtype=np.float64)
        rh = np.array(p["r_hip"][:2], dtype=np.float64)
        hip_c = 0.5 * (lh + rh)
        tl = clamp(raw_tls[i], 0.72 * med_tl, 1.35 * med_tl)

        pose_norm = {
            k: [round((p[k][0] - hip_c[0]) / tl, 4), round((p[k][1] - hip_c[1]) / tl, 4)]
            for k in POSE_KEYS
        }
        tracks_norm = {
            k: [round((tr[k][0] - hip_c[0]) / tl, 4), round((tr[k][1] - hip_c[1]) / tl, 4)]
            for k in ["stick_top", "stick_mid", "blade_heel", "blade_toe", "puck"]
        }

        lk_2d = angle_deg(np.array(pose_norm["l_hip"]), np.array(pose_norm["l_knee"]), np.array(pose_norm["l_ankle"]))
        rk_2d = angle_deg(np.array(pose_norm["r_hip"]), np.array(pose_norm["r_knee"]), np.array(pose_norm["r_ankle"]))
        k3 = knees_3d[i] if i < len(knees_3d) else None
        if k3 is not None:
            lk = min(lk_2d, float(k3[0]))
            rk = min(rk_2d, float(k3[1]))
        else:
            lk, rk = lk_2d, rk_2d

        lean = angle_from_vertical_deg(np.array([0.5 * (pose_norm["l_shoulder"][0] + pose_norm["r_shoulder"][0]), 0.5 * (pose_norm["l_shoulder"][1] + pose_norm["r_shoulder"][1])]))
        l_shin = angle_from_vertical_deg(np.array(pose_norm["l_knee"]) - np.array(pose_norm["l_ankle"]))
        r_shin = angle_from_vertical_deg(np.array(pose_norm["r_knee"]) - np.array(pose_norm["r_ankle"]))
        shin = 0.5 * (l_shin + r_shin)

        ear_mid_y = 0.5 * (pose_norm["l_ear"][1] + pose_norm["r_ear"][1])
        head_pitch = float(pose_norm["nose"][1] - ear_mid_y)
        is_head_down = head_pitch > head_thresh

        lw = np.array(pose_norm["l_wrist"])
        rw = np.array(pose_norm["r_wrist"])
        hand_sp = float(np.linalg.norm(lw - rw))
        top_w = lw if lw[1] < rw[1] else rw
        bot_w = rw if lw[1] < rw[1] else lw
        sh_mid = 0.5 * (np.array(pose_norm["l_shoulder"]) + np.array(pose_norm["r_shoulder"]))
        top_reach = min(1.85, float(np.linalg.norm(top_w - sh_mid)))

        if prev_hip_px is None:
            h_vel = 0.0
            w_vel = 0.0
        else:
            h_vel = min(6.0, float(np.linalg.norm(hip_c - prev_hip_px) / med_tl * fps))
            w_vel = min(18.0, float(np.linalg.norm(bot_w - prev_bot_wrist) * fps))
        prev_hip_px = hip_c
        prev_bot_wrist = bot_w

        px = float(tracks_norm["puck"][0])
        l_knees.append(lk)
        r_knees.append(rk)
        leans.append(lean)
        shins.append(shin)
        head_scores.append(head_pitch)
        head_downs.append(is_head_down)
        hand_spacings.append(hand_sp)
        hip_ys_px.append(float(hip_c[1]))
        hip_vels.append(h_vel)
        wrist_vels.append(w_vel)
        top_reaches.append(top_reach)
        puck_xs.append(px)
        l_exts.append(abs(float(pose_norm["l_ankle"][0])))
        r_exts.append(abs(float(pose_norm["r_ankle"][0])))

        t = i / fps
        frames_out.append({
            "idx": i,
            "t": round(t, 4),
            "video_t": round(t, 4),
            "pose_px": p,
            "pose_norm": pose_norm,
            "tracks_px": tr,
            "tracks_norm": tracks_norm,
            "metrics": {
                "l_knee_angle": round(lk, 1),
                "r_knee_angle": round(rk, 1),
                "torso_lean_deg": round(lean, 1),
                "shin_angle_deg": round(shin, 1),
                "head_pitch_score": round(head_pitch, 3),
                "head_down": bool(is_head_down),
                "hand_spacing": round(hand_sp, 3),
                "top_hand_reach": round(top_reach, 3),
                "hip_vel": round(h_vel, 3),
                "wrist_vel": round(w_vel, 3),
                "puck_x": round(px, 3),
            },
        })

    hip_arr = np.array(hip_ys_px) / med_tl
    win = max(5, int(round(fps)))
    kernel = np.ones(win) / win
    trend = np.convolve(np.pad(hip_arr, (win // 2, win - 1 - win // 2), mode="edge"), kernel, mode="valid")
    hip_std = float(np.std(hip_arr - trend))

    avg_knees = [0.5 * (l_knees[i] + r_knees[i]) for i in range(n)]
    avg_knee = float(np.mean(avg_knees))
    min_knee = float(np.min(avg_knees))
    avg_lean = float(np.mean(leans))
    avg_shin = float(np.mean(shins))
    max_le = float(np.max(l_exts)) if l_exts else 0.1
    max_re = float(np.max(r_exts)) if r_exts else 0.1
    sym_pct = 100.0 * min(max_le, max_re) / max(1e-3, max(max_le, max_re))
    look_up = float(1.0 - np.mean([1.0 if hd else 0.0 for hd in head_downs]))
    avg_hs = float(np.mean(hand_spacings))
    puck_width = float(np.percentile(puck_xs, 95) - np.percentile(puck_xs, 5))

    # Dribble Hz (direction reversals per second of smoothed puck_x)
    sm_px = np.convolve(np.pad(puck_xs, (1, 1), mode="edge"), [0.25, 0.5, 0.25], mode="valid")
    reversals = 0
    last_dir = 0
    for i in range(1, n):
        d = sm_px[i] - sm_px[i - 1]
        if abs(d) < 0.03:
            continue
        cur_dir = 1 if d > 0 else -1
        if last_dir != 0 and cur_dir != last_dir:
            reversals += 1
        last_dir = cur_dir
    dur_s = max(0.5, n / fps)
    dribble_hz = float(reversals / dur_s)

    # Shooting / Passing release detection
    sm_wv = np.convolve(np.pad(wrist_vels, (2, 2), mode="edge"), np.ones(5) / 5.0, mode="valid")
    search_lo = max(2, int(n * 0.12))
    search_hi = max(search_lo + 1, int(n * 0.90))
    release_idx = search_lo + int(np.argmax(sm_wv[search_lo:search_hi]))
    back_lo = max(0, release_idx - int(round(0.75 * fps)))
    max_back_idx = back_lo + int(np.argmin(np.array(puck_xs[back_lo : release_idx + 1])))
    peak_wv = max(0.1, float(sm_wv[release_idx]))
    load_lo = max(0, max_back_idx - int(round(0.6 * fps)))
    load_idx = max(0, max_back_idx - 4)
    for j in range(load_lo, max_back_idx + 1):
        if sm_wv[j] >= 0.20 * peak_wv:
            load_idx = j
            break

    wt_slice = hip_vels[load_idx : release_idx + 1]
    th_slice = top_reaches[load_idx : min(n, release_idx + int(round(0.15 * fps)) + 1)]
    wt_vel = float(np.percentile(wt_slice, 95)) if wt_slice else 0.0
    th_ext = float(np.percentile(th_slice, 95)) if th_slice else 0.0
    rel_knee = float(min(l_knees[release_idx], r_knees[release_idx]))
    rel_lean = float(leans[release_idx])
    qr_ms = float(1000.0 * max(1, release_idx - load_idx) / fps)
    w_lo = max(0, release_idx - int(round(0.25 * fps)))
    w_hi = min(n, release_idx + int(round(0.25 * fps)) + 1)
    rel_head_up = float(1.0 - np.mean([1.0 if hd else 0.0 for hd in head_downs[w_lo:w_hi]]))

    summary = {
        "avg_knee_angle": round(avg_knee, 1),
        "min_knee_angle": round(min_knee, 1),
        "avg_torso_lean_deg": round(avg_lean, 1),
        "hip_vertical_std": round(hip_std, 4),
        "stride_symmetry_pct": round(sym_pct, 1),
        "avg_shin_angle_deg": round(avg_shin, 1),
        "look_up_ratio": round(look_up, 3),
        "avg_hand_spacing": round(avg_hs, 3),
        "puck_zone_width": round(puck_width, 3),
        "dribble_hz": round(dribble_hz, 2),
        "weight_transfer_vel": round(wt_vel, 3),
        "top_hand_extension": round(th_ext, 3),
        "release_knee_angle": round(rel_knee, 1),
        "release_torso_lean_deg": round(rel_lean, 1),
        "quick_release_ms": round(qr_ms, 1),
        "release_head_up_ratio": round(rel_head_up, 3),
    }

    # 5-axis radar scores
    is_shot = tech in ("wrist_shot", "slap_shot", "sweep_pass")
    knee_ref = rel_knee if is_shot else avg_knee
    lean_ref = rel_lean if is_shot else avg_lean
    stance_s = clamp(100.0 - 1.35 * max(0.0, knee_ref - 138.0) - 0.8 * max(0.0, 90.0 - knee_ref) - 0.9 * max(0.0, abs(lean_ref - 26.0) - 14.0), 35.0, 100.0)
    if is_shot:
        rom_s = clamp(0.55 * min(100.0, 100.0 * wt_vel / 1.35) + 0.45 * min(100.0, 100.0 * th_ext / 0.90), 30.0, 100.0)
        vis_s = clamp(100.0 * (0.4 * look_up + 0.6 * rel_head_up), 25.0, 100.0)
        tempo_s = clamp(100.0 - 0.22 * max(0.0, qr_ms - 230.0), 25.0, 100.0)
    elif tech == "stickhandling":
        rom_s = clamp(100.0 * puck_width / 1.65, 30.0, 100.0)
        vis_s = clamp(100.0 * look_up, 25.0, 100.0)
        tempo_s = clamp(100.0 * dribble_hz / 2.4, 30.0, 100.0)
    else:
        rom_s = clamp(0.6 * sym_pct + 0.4 * min(100.0, 100.0 * max(max_le, max_re) / 0.85), 30.0, 100.0)
        vis_s = clamp(100.0 * look_up, 25.0, 100.0)
        tempo_s = clamp(60.0 + 1.6 * avg_shin, 30.0, 100.0)
    stab_s = clamp(100.0 - 650.0 * max(0.0, hip_std - 0.032), 30.0, 100.0)
    if tech in ("forward_stride", "crossover"):
        stab_s = clamp(0.65 * stab_s + 0.35 * sym_pct, 30.0, 100.0)

    weights = rules["techniques"][tech]["score_weights"]
    axes = {
        "stance": int(round(stance_s)),
        "rom_power": int(round(rom_s)),
        "vision": int(round(vis_s)),
        "tempo_release": int(round(tempo_s)),
        "stability": int(round(stab_s)),
    }
    overall = int(round(sum(axes[k] * float(weights[k]) for k in axes)))

    # Keyframe events
    events = []
    if is_shot:
        events.append({"type": "load_start", "label": "タメ開始", "frame": int(load_idx), "t": round(load_idx / fps, 3), "severity": "info"})
        events.append({"type": "max_backswing", "label": "最大バックスイング", "frame": int(max_back_idx), "t": round(max_back_idx / fps, 3), "severity": "info"})
        events.append({"type": "release", "label": "リリース", "frame": int(release_idx), "t": round(release_idx / fps, 3), "severity": "good"})
    deep_idx = int(np.argmin(avg_knees))
    events.append({"type": "deepest_knee", "label": "最深スタンス", "frame": deep_idx, "t": round(deep_idx / fps, 3), "severity": "good"})
    shallow_idx = int(np.argmax(avg_knees))
    if avg_knees[shallow_idx] > 125.0:
        events.append({"type": "shallowest_knee", "label": "腰が高い", "frame": shallow_idx, "t": round(shallow_idx / fps, 3), "severity": "warn"})
    hd_idx = int(np.argmax(head_scores))
    if head_downs[hd_idx]:
        events.append({"type": "head_down_peak", "label": "ヘッドダウン", "frame": hd_idx, "t": round(hd_idx / fps, 3), "severity": "warn"})
    if not is_shot:
        reach_arr = [abs(px) for px in puck_xs] if tech == "stickhandling" else [abs(l_exts[i] - r_exts[i]) for i in range(n)]
        wr_idx = int(np.argmax(reach_arr))
        events.append({"type": "wide_reach", "label": "最大リーチ", "frame": wr_idx, "t": round(wr_idx / fps, 3), "severity": "good"})

    events = sorted(events, key=lambda e: e["frame"])[:6]

    return {
        "format_version": "hymotion-v2",
        "meta": {
            "clip_id": spec["id"],
            "title": spec["title"],
            "surface": spec["surface"],
            "surface_preset": spec["surface_preset"],
            "technique": tech,
            "camera_angle": spec["camera_angle"],
            "handedness": spec["handedness"],
            "mirrored": False,
            "fps": round(fps, 2),
            "frame_count": n,
            "trim_start_frame": 0,
            "trim_end_frame": max(0, n - 1),
            "video_width": w,
            "video_height": h,
            "video_file": f"{spec['id']}.mp4",
            "scale_unit": "torso_length",
            "created_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "attribution": spec["attribution"],
        },
        "scores": {"overall": overall, "axes": axes},
        "summary": summary,
        "events": events,
        "frames": frames_out,
        "comparison": None,
    }


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    ffmpeg = find_ffmpeg()
    model_path = ensure_model()
    rules = json.loads(RULES_PATH.read_text(encoding="utf-8"))

    manifest_items = []
    for spec in CLIPS:
        src = SRC_DIR / spec["source"]
        if not src.exists():
            raise FileNotFoundError(f"Missing source clip: {src}")
        dst_mp4 = OUT_DIR / f"{spec['id']}.mp4"
        dst_json = OUT_DIR / f"{spec['id']}.json"
        print(f"Processing {spec['id']} ({spec['technique']}) from {spec['source']} [{spec['start']}s +{spec['duration']}s]...")
        transcode_clip(ffmpeg, src, dst_mp4, spec["start"], spec["duration"])
        poses, knees_3d, frames_bgr, w, h, fps, det = extract_poses(dst_mp4, model_path, spec["technique"], spec["handedness"])
        tracks = estimate_stick_and_puck(poses, frames_bgr, spec["surface_preset"], spec["handedness"], w, h)
        doc = build_hymotion_json(spec, poses, knees_3d, tracks, w, h, fps, rules)
        dst_json.write_text(json.dumps(doc, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

        manifest_items.append({
            "id": spec["id"],
            "title": spec["title"],
            "subtitle": spec["subtitle"],
            "technique": spec["technique"],
            "camera_angle": spec["camera_angle"],
            "surface": spec["surface"],
            "surface_preset": spec["surface_preset"],
            "handedness": spec["handedness"],
            "video_file": f"{spec['id']}.mp4",
            "json_file": f"{spec['id']}.json",
            "fps": doc["meta"]["fps"],
            "frame_count": doc["meta"]["frame_count"],
            "overall_score": doc["scores"]["overall"],
            "video_size_kb": round(dst_mp4.stat().st_size / 1024, 1),
            "json_size_kb": round(dst_json.stat().st_size / 1024, 1),
            "detected_frames": det,
            "attribution": spec["attribution"],
        })
        print(f"  -> {dst_mp4.name}: {dst_mp4.stat().st_size/1024:.0f}KB, {dst_json.name}: {dst_json.stat().st_size/1024:.0f}KB, score={doc['scores']['overall']}")

    manifest = {
        "schema_version": "hymotion-manifest-v2",
        "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "templates": manifest_items,
    }
    (OUT_DIR / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    total_mb = sum(p.stat().st_size for p in OUT_DIR.iterdir() if p.is_file()) / (1024 * 1024)
    print(f"Done! Total shared/pro_library size: {total_mb:.2f} MB")


if __name__ == "__main__":
    main()
