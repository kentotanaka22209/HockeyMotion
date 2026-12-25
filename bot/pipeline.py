"""HockeyMotion analysis pipeline for the Discord bot.

Reuses scripts/build_pro_library.py (MediaPipe PoseLandmarker extraction,
stick/puck estimation, hymotion-v2 scoring) so bot numbers match the app.
"""
from __future__ import annotations

import importlib.util
import json
import math
import os
import subprocess
import sys
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parent.parent
SHARED = ROOT / "shared"
PRO_DIR = SHARED / "pro_library"
RULES_PATH = SHARED / "rules" / "biomechanics_rules.json"

TECHNIQUES = ["forward_stride", "crossover", "stickhandling",
              "wrist_shot", "slap_shot", "sweep_pass"]
FOCUS_X = {"left": 0.25, "center": 0.5, "right": 0.75}

# Genre (user-facing) -> candidate techniques for classification + axis
# weights for the overall score. Specifying a genre narrows classification
# and re-weights scoring toward what matters for that genre.
GENRES = {
    "skate": {"label": "スケート",
              "candidates": ["forward_stride", "crossover"],
              "weights": {"stance": 0.30, "rom_power": 0.25, "vision": 0.10,
                          "tempo_release": 0.10, "stability": 0.25}},
    "handling": {"label": "ハンドリング",
                 "candidates": ["stickhandling"],
                 "weights": {"stance": 0.20, "rom_power": 0.25, "vision": 0.30,
                             "tempo_release": 0.15, "stability": 0.10}},
    "skate_handling": {"label": "スケート+ハンドリング",
                       "candidates": ["stickhandling", "crossover", "forward_stride"],
                       "weights": {"stance": 0.25, "rom_power": 0.20, "vision": 0.25,
                                   "tempo_release": 0.15, "stability": 0.15}},
    "shooting": {"label": "シュート",
                 "candidates": ["wrist_shot", "slap_shot"],
                 "weights": {"stance": 0.20, "rom_power": 0.35, "vision": 0.10,
                             "tempo_release": 0.25, "stability": 0.10}},
    "passing": {"label": "パス",
                "candidates": ["sweep_pass"],
                "weights": {"stance": 0.20, "rom_power": 0.20, "vision": 0.25,
                            "tempo_release": 0.20, "stability": 0.15}},
    "auto": {"label": "自動", "candidates": TECHNIQUES, "weights": None},
}
TECHNIQUE_GENRE = {"forward_stride": "skate", "crossover": "skate",
                   "stickhandling": "handling", "wrist_shot": "shooting",
                   "slap_shot": "shooting", "sweep_pass": "passing"}


def _load_builder():
    spec = importlib.util.spec_from_file_location(
        "build_pro_library", ROOT / "scripts" / "build_pro_library.py")
    mod = importlib.util.module_from_spec(spec)
    sys.modules["build_pro_library"] = mod
    spec.loader.exec_module(mod)
    return mod


B = _load_builder()
RULES = json.loads(RULES_PATH.read_text(encoding="utf-8"))


MIN_DETECTION_RATE = 0.40


class LowDetectionError(ValueError):
    """Skeleton detection rate below the gate; do not score this clip."""

    def __init__(self, detected: int, total: int):
        self.detected, self.total = detected, total
        self.rate = detected / total if total else 0.0
        super().__init__(
            f"骨格検出率が低すぎます（{detected}/{total} フレーム、"
            f"{self.rate:.0%} < {MIN_DETECTION_RATE:.0%}）")


def check_detection_rate(detected: int, total: int) -> float:
    """Gate: raise LowDetectionError when <40% of frames have a skeleton."""
    rate = detected / total if total else 0.0
    if rate < MIN_DETECTION_RATE:
        raise LowDetectionError(detected, total)
    return rate


WARP_JUMP_RATIO = 0.25  # torso-center jump >25% of frame width = other person


def is_warp(prev_center, center, width: float) -> bool:
    """True when the tracked torso center teleports in one frame —
    almost certainly the detector switched to a different person.
    Such frames are dropped and interpolated instead of scored."""
    if prev_center is None or center is None or not width:
        return False
    return abs(center[0] - prev_center[0]) > WARP_JUMP_RATIO * width


def mirror_focus(focus: str) -> str:
    return {"left": "right", "right": "left"}.get(focus, focus)


def normalize_video(src: Path, dst: Path, start: float = 0.0,
                    end: Optional[float] = None, max_sec: float = 15.0,
                    mirror: bool = False) -> Path:
    """Trim to [start, end] (max 15s), fit within 1280x720, 30fps, no audio.
    mirror=True horizontally flips (L/R re-analysis, handedness swaps)."""
    dur = max_sec
    if end is not None and end > start:
        dur = min(max_sec, end - start)
    # ffmpeg autorotate (default on) applies phone rotation metadata
    # during transcode; output is upright 720p/30fps, rotate tag cleared.
    cmd = [B.find_ffmpeg(), "-y", "-ss", f"{max(0.0, start):.2f}", "-i", str(src),
           "-t", f"{dur:.2f}",
           "-vf", ("hflip," if mirror else "") +
                  "scale=1280:720:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1,fps=30",
           "-metadata:s:v", "rotate=0",
           "-c:v", "libx264", "-preset", "fast", "-crf", "23",
           "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-an", str(dst)]
    subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    return dst


def extract_poses_focus(video_path: Path, focus: str = "center"):
    """MediaPipe PoseLandmarker VIDEO mode; first frame picks the person
    nearest the focus x position, then tracks by continuity.
    Returns (poses, knees_3d, frames_bgr, w, h, fps, detected)."""
    import mediapipe as mp
    from mediapipe.tasks import python as mp_python
    from mediapipe.tasks.python import vision

    model_path = Path(os.environ.get("POSE_MODEL_PATH", "/tmp/pose_landmarker_full.task"))
    if not (model_path.exists() and model_path.stat().st_size > 2_000_000):
        model_path = B.ensure_model()

    cap = cv2.VideoCapture(str(video_path))
    w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)); h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    fps = float(cap.get(cv2.CAP_PROP_FPS)) or 30.0
    options = vision.PoseLandmarkerOptions(
        base_options=mp_python.BaseOptions(model_asset_path=str(model_path)),
        running_mode=vision.RunningMode.VIDEO, num_poses=5,
        min_pose_detection_confidence=0.35, min_pose_presence_confidence=0.35,
        min_tracking_confidence=0.35)
    focus_x = FOCUS_X.get(focus, 0.5) * w
    raw: List[Optional[Dict]] = []; raw_k3: List[Optional[Tuple[float, float]]] = []
    frames_bgr: List[np.ndarray] = []
    prev_center = None; last_ts = -1; detected = 0
    with vision.PoseLandmarker.create_from_options(options) as landmarker:
        idx = 0
        while True:
            ok, bgr = cap.read()
            if not ok:
                break
            frames_bgr.append(bgr)
            ts = max(int(round(idx * 1000.0 / fps)), last_ts + 1); last_ts = ts
            res = landmarker.detect_for_video(
                mp.Image(image_format=mp.ImageFormat.SRGB,
                         data=cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)), ts)
            best = None; best_k3 = None; best_score = -1e9; best_center = None
            world = res.pose_world_landmarks or []
            for p_idx, lms in enumerate(res.pose_landmarks or []):
                cx = 0.5 * (lms[23].x + lms[24].x) * w
                cy = 0.5 * (lms[23].y + lms[24].y) * h
                torso_h = math.hypot((0.5 * (lms[11].x + lms[12].x) - 0.5 * (lms[23].x + lms[24].x)) * w,
                                     (0.5 * (lms[11].y + lms[12].y) - 0.5 * (lms[23].y + lms[24].y)) * h)
                if torso_h < h * 0.06:
                    continue
                vis = float(np.mean([lms[i].visibility for i in (11, 12, 23, 24, 25, 26)]))
                if prev_center is None:
                    score = torso_h / h * 2.0 + vis - abs(cx - focus_x) / max(w, 1) * 2.0
                else:
                    jump = math.hypot(cx - prev_center[0], cy - prev_center[1]) / max(w, h)
                    score = vis + torso_h / h * 1.4 - jump * 2.2
                if score > best_score:
                    best_score = score; best_center = (cx, cy)
                    best = {k: [float(np.clip(lms[i].x * w, 0, w)),
                                float(np.clip(lms[i].y * h, 0, h)),
                                float(np.clip(lms[i].visibility, 0, 1))]
                            for k, i in B.MP_MAP.items()}
                    if p_idx < len(world):
                        wl = world[p_idx]
                        best_k3 = tuple(
                            B.angle_3d_deg(np.array([wl[a].x, wl[a].y, wl[a].z]),
                                           np.array([wl[b].x, wl[b].y, wl[b].z]),
                                           np.array([wl[c].x, wl[c].y, wl[c].z]))
                            for a, b, c in ((23, 25, 27), (24, 26, 28)))
            if best is not None and is_warp(prev_center, best_center, w):
                # Detector switched person: drop frame (interpolated
                # later), keep tracking the original center.
                best = None; best_k3 = None
            if best is not None:
                prev_center = best_center; detected += 1
            raw.append(best); raw_k3.append(best_k3); idx += 1
    cap.release()
    if detected < 4:
        raise LowDetectionError(detected, len(raw))
    # Low-confidence landmarks (visibility<0.5) are treated as missing
    # per-key and linearly interpolated between confident frames.
    for key in B.POSE_KEYS:
        good = [i for i, p in enumerate(raw)
                if p is not None and p[key][2] >= 0.5]
        if not good:
            continue
        for i, p in enumerate(raw):
            if p is None or p[key][2] >= 0.5:
                continue
            pi = max([v for v in good if v < i], default=None)
            ni = min([v for v in good if v > i], default=None)
            if pi is None:
                p[key] = [raw[ni][key][0], raw[ni][key][1], p[key][2]]
            elif ni is None:
                p[key] = [raw[pi][key][0], raw[pi][key][1], p[key][2]]
            else:
                a = (i - pi) / (ni - pi)
                p[key] = [raw[pi][key][0] * (1 - a) + raw[ni][key][0] * a,
                          raw[pi][key][1] * (1 - a) + raw[ni][key][1] * a,
                          p[key][2]]
    # interpolate missing + EMA smooth (same approach as build_pro_library)
    valid = [i for i, p in enumerate(raw) if p is not None]
    filled = []
    for i in range(len(raw)):
        if raw[i] is not None:
            filled.append(raw[i]); continue
        pi = max([v for v in valid if v < i], default=None)
        ni = min([v for v in valid if v > i], default=None)
        if pi is None:
            filled.append({k: list(v) for k, v in raw[ni].items()})
        elif ni is None:
            filled.append({k: list(v) for k, v in raw[pi].items()})
        else:
            a = (i - pi) / (ni - pi)
            filled.append({k: [raw[pi][k][0] * (1 - a) + raw[ni][k][0] * a,
                               raw[pi][k][1] * (1 - a) + raw[ni][k][1] * a,
                               max(0.25, raw[pi][k][2] * (1 - a) + raw[ni][k][2] * a)]
                           for k in B.POSE_KEYS})
    smoothed = []
    for i, pose in enumerate(filled):
        if i == 0:
            smoothed.append({k: [round(v[0], 2), round(v[1], 2), round(v[2], 3)] for k, v in pose.items()})
        else:
            prev = smoothed[-1]
            smoothed.append({k: [round(prev[k][0] * 0.55 + pose[k][0] * 0.45, 2),
                                 round(prev[k][1] * 0.55 + pose[k][1] * 0.45, 2),
                                 round(pose[k][2], 3)] for k in B.POSE_KEYS})
    # interpolate 3D knee angles
    vk = [i for i, v in enumerate(raw_k3) if v is not None]
    knees: List[Optional[Tuple[float, float]]] = []
    for i in range(len(raw)):
        kv = raw_k3[i]
        if kv is None and vk:
            pi = max([v for v in vk if v < i], default=None)
            ni = min([v for v in vk if v > i], default=None)
            if pi is None: kv = raw_k3[ni]
            elif ni is None: kv = raw_k3[pi]
            else:
                a = (i - pi) / (ni - pi)
                kv = (raw_k3[pi][0] * (1 - a) + raw_k3[ni][0] * a,
                      raw_k3[pi][1] * (1 - a) + raw_k3[ni][1] * a)
        knees.append(kv)
    # EMA-smooth 3D knee angles (alpha 0.45, same as pose smoothing)
    ema = None; knees_smooth = []
    for kv in knees:
        if kv is None:
            knees_smooth.append(None); continue
        ema = kv if ema is None else (
            ema[0] * 0.55 + kv[0] * 0.45, ema[1] * 0.55 + kv[1] * 0.45)
        knees_smooth.append(ema)
    return smoothed, knees_smooth, frames_bgr, w, h, fps, detected


def classify(poses, tracks, w, h, fps, candidates=None) -> str:
    """Heuristic technique guess; explicit drill always wins upstream."""
    n = len(poses)
    if n < 10:
        return "stickhandling"
    hip_x = np.array([0.5 * (p["l_hip"][0] + p["r_hip"][0]) for p in poses]) / max(w, 1)
    hip_travel = float(np.percentile(hip_x, 95) - np.percentile(hip_x, 5))
    ankle_gap = np.array([p["l_ankle"][0] - p["r_ankle"][0] for p in poses])
    crossings = int(np.sum(np.diff(np.sign(ankle_gap)) != 0))
    puck_x = np.array([t["puck"][0] for t in tracks]) / max(w, 1)
    puck_travel = float(np.percentile(puck_x, 98) - np.percentile(puck_x, 2))
    wrist_y = np.array([min(p["l_wrist"][1], p["r_wrist"][1]) for p in poses]) / max(h, 1)
    wrist_lift = float(np.percentile(wrist_y, 95) - np.percentile(wrist_y, 2))
    # puck direction reversals (dribble tempo)
    sm = np.convolve(np.pad(puck_x, (1, 1), mode="edge"), [0.25, 0.5, 0.25], mode="valid")
    rev = 0; last = 0
    for i in range(1, n):
        d = sm[i] - sm[i - 1]
        if abs(d) < 0.004:
            continue
        cur = 1 if d > 0 else -1
        if last and cur != last:
            rev += 1
        last = cur
    dur = n / fps
    # Per-technique heuristic scores; genre restricts the candidate set.
    scores = {
        "slap_shot": (2.0 if wrist_lift > 0.35 else 0) + puck_travel,
        "crossover": crossings * 0.5 + hip_travel,
        "forward_stride": hip_travel * 1.5 + (0.5 if crossings >= 2 else 0),
        "stickhandling": rev / max(dur, 0.1) * 0.8,
        "wrist_shot": puck_travel * 1.2,
        "sweep_pass": puck_travel * 0.9 + 0.1,
    }
    cands = [c for c in (candidates or TECHNIQUES) if c in scores] or TECHNIQUES
    if len(cands) == len(TECHNIQUES):
        # auto: keep the original rule order (validated behavior)
        if wrist_lift > 0.35 and puck_travel > 0.25:
            return "slap_shot"
        if hip_travel > 0.35 and crossings >= 2:
            return "crossover" if crossings >= 4 else "forward_stride"
        if hip_travel > 0.45:
            return "forward_stride"
        if rev / max(dur, 0.1) >= 1.2:
            return "stickhandling"
        if puck_travel > 0.4:
            return "wrist_shot"
        if puck_travel > 0.25:
            return "sweep_pass"
        return "stickhandling"
    return max(cands, key=lambda c: scores[c])


def load_pro(technique: str, pro_dir: Path = PRO_DIR,
             manifest_path: Optional[Path] = None
             ) -> Tuple[Optional[Dict], Optional[Path]]:
    """Pro template for a technique, or (None, None) when unregistered.

    Unregistered = no default_pro_id in the rules, the template was
    removed from the manifest (admin panel delete), or its local
    doc/video files are missing (e.g. only an external-URL custom
    template exists). Callers then run score-only analysis instead
    of crashing or comparing against a deleted pro.
    """
    pro_id = (RULES["techniques"].get(technique) or {}).get("default_pro_id")
    if not pro_id:
        return None, None
    manifest_path = manifest_path or (pro_dir / "manifest.json")
    try:
        templates = json.loads(
            Path(manifest_path).read_text(encoding="utf-8")).get(
                "templates", [])
    except Exception:
        return None, None
    if not any(t.get("id") == pro_id for t in templates):
        return None, None
    doc_path, video_path = pro_dir / f"{pro_id}.json", pro_dir / f"{pro_id}.mp4"
    if not (doc_path.exists() and video_path.exists()):
        return None, None
    try:
        doc = json.loads(doc_path.read_text(encoding="utf-8"))
    except Exception:
        return None, None
    return doc, video_path


_FEATURE_KEYS = ["nose", "l_shoulder", "r_shoulder", "l_wrist", "r_wrist",
                 "l_hip", "r_hip", "l_knee", "r_knee", "l_ankle", "r_ankle"]


def _features(doc: Dict) -> np.ndarray:
    """Pose features re-normalized per frame: hip-center origin,
    torso-length scale. pose_norm is already torso-normalized by the
    builder; re-normalizing here makes DTW robust to older docs and
    to camera distance / body size differences vs the pro."""
    rows = []
    for f in doc["frames"]:
        pn = f["pose_norm"]
        hip = 0.5 * (np.array(pn["l_hip"]) + np.array(pn["r_hip"]))
        sh = 0.5 * (np.array(pn["l_shoulder"]) + np.array(pn["r_shoulder"]))
        torso = float(np.linalg.norm(sh - hip)) or 1.0
        rows.append([c for k in _FEATURE_KEYS
                     for c in (np.array(pn[k]) - hip) / torso])
    return np.array(rows, dtype=np.float64)


def dtw_align(mine: Dict, pro: Dict) -> Tuple[List[int], float]:
    """Classic DTW on normalized pose features. Returns mine->pro index map
    and mean per-step distance."""
    a, b = _features(mine), _features(pro)
    n, m = len(a), len(b)
    # subsample very long sequences for the DP table
    step_a = max(1, n // 300); step_b = max(1, m // 300)
    ai = list(range(0, n, step_a)); bi = list(range(0, m, step_b))
    A, Bp = a[ai], b[bi]
    cost = np.sqrt(((A[:, None, :] - Bp[None, :, :]) ** 2).sum(axis=2))
    D = np.full(cost.shape, np.inf); D[0, 0] = cost[0, 0]
    for i in range(len(ai)):
        for j in range(len(bi)):
            if i == 0 and j == 0:
                continue
            best = min(D[i - 1, j] if i else np.inf,
                       D[i, j - 1] if j else np.inf,
                       D[i - 1, j - 1] if i and j else np.inf)
            D[i, j] = cost[i, j] + best
    i, j = len(ai) - 1, len(bi) - 1
    pairs = [(ai[i], bi[j])]
    while i > 0 or j > 0:
        opts = [(D[i - 1, j - 1], i - 1, j - 1) if i and j else (np.inf, i, j),
                (D[i - 1, j], i - 1, j) if i else (np.inf, i, j),
                (D[i, j - 1], i, j - 1) if j else (np.inf, i, j)]
        _, i, j = min(opts)
        pairs.append((ai[i], bi[j]))
    pairs.reverse()
    amap = np.zeros(n, dtype=int)
    xs = np.array([p[0] for p in pairs]); ys = np.array([p[1] for p in pairs])
    amap[:] = np.interp(np.arange(n), xs, ys).round().astype(int)
    amap = np.clip(np.maximum.accumulate(amap), 0, m - 1)
    return amap.tolist(), float(D[-1, -1] / max(1, len(pairs)))


def comparison_diffs(mine: Dict, pro: Dict) -> List[Dict]:
    """Rule checks from biomechanics_rules.json vs the pro template."""
    tech = mine["meta"]["technique"]
    out = []
    for chk in RULES["techniques"][tech].get("checks", []):
        metric = chk["metric"]
        mv = mine["summary"].get(metric); pv = pro["summary"].get(metric)
        if mv is None or pv is None:
            continue
        delta = mv - pv; mode = chk["mode"]
        fmt = dict(delta=delta, abs_delta=abs(delta), mine=mv, pro=pv,
                   ratio_pct=100.0 * mv / pv if pv else 0.0, mine_pct=100.0 * mv)
        severity = "good"; msg = None
        if mode == "delta_from_pro":
            ad = abs(delta)
            if ad >= chk["bad_delta"]: severity = "bad"
            elif ad >= chk["warn_delta"]: severity = "warn"
            if severity != "good":
                tmpl = chk.get("msg_high") if delta > 0 else chk.get("msg_low")
                if tmpl:
                    msg = tmpl.format(**fmt)
        elif mode == "max_threshold":
            if mv >= chk["bad_value"]: severity = "bad"
            elif mv >= chk["warn_value"]: severity = "warn"
            if severity != "good" and chk.get("msg_high"):
                msg = chk["msg_high"].format(**fmt)
        elif mode == "min_threshold":
            if mv <= chk["bad_value"]: severity = "bad"
            elif mv <= chk["warn_value"]: severity = "warn"
            if severity != "good" and chk.get("msg_low"):
                msg = chk["msg_low"].format(**fmt)
        elif mode == "ratio_to_pro":
            ratio = mv / pv if pv else 1.0
            if ratio <= chk["bad_ratio"]: severity = "bad"
            elif ratio <= chk["warn_ratio"]: severity = "warn"
            if severity != "good" and chk.get("msg_low"):
                msg = chk["msg_low"].format(**fmt)
        label = RULES["metric_labels"].get(metric, {}).get("label", metric)
        out.append({"metric": metric, "label": label, "mine": mv, "pro": pv,
                    "delta": round(delta, 3), "severity": severity, "message": msg})
    return out


def analyze_video(src: Path, workdir: Path, drill: Optional[str] = None,
                  start: float = 0.0, end: Optional[float] = None,
                  focus: str = "center", title: str = "解析",
                  mirror: bool = False, hand: Optional[str] = None) -> Dict:
    """Full pipeline. Returns dict with doc (hymotion-v2), pro_doc,
    pro_video path, normalized video path, dtw map/distance, diffs,
    detection rate."""
    workdir.mkdir(parents=True, exist_ok=True)
    norm = normalize_video(src, workdir / "normalized.mp4", start, end,
                           mirror=mirror)
    if mirror:
        focus = mirror_focus(focus)
    poses, knees, frames_bgr, w, h, fps, detected = extract_poses_focus(norm, focus)
    rate = check_detection_rate(detected, len(poses))  # gate before scoring
    base_hand = hand if hand in ("left", "right") else "right"
    handed = ("left" if base_hand == "right" else "right") if mirror else base_hand
    tracks = B.estimate_stick_and_puck(poses, frames_bgr, "ice_black", handed, w, h)
    genre = drill if drill in GENRES else (
        TECHNIQUE_GENRE.get(drill) if drill in TECHNIQUES else "auto")
    if drill in TECHNIQUES:
        technique = drill
    else:
        technique = classify(poses, tracks, w, h, fps,
                             GENRES[genre]["candidates"])
    spec = {"id": "discord_analysis", "title": title, "surface": "ice",
            "surface_preset": "ice_black", "technique": technique,
            "camera_angle": RULES["techniques"][technique].get("required_angle", "front"),
            "handedness": handed, "attribution": "HockeyMotion Discord Bot"}
    doc = B.build_hymotion_json(spec, poses, knees, tracks, w, h, fps, RULES)
    weights = GENRES[genre]["weights"]
    if weights:
        axes = doc["scores"]["axes"]
        doc["scores"]["overall"] = int(round(
            sum(axes[a] * wgt for a, wgt in weights.items())))
    doc["meta"]["genre"] = genre
    doc["meta"]["genre_label"] = GENRES[genre]["label"]
    doc["meta"]["mirror"] = bool(mirror)
    doc["meta"]["hand"] = handed
    doc["meta"]["detection_rate"] = round(rate, 3)
    pro_doc, pro_video = load_pro(technique)
    if pro_doc is not None:
        amap, dist = dtw_align(doc, pro_doc)
        diffs = comparison_diffs(doc, pro_doc)
        doc["comparison"] = {"pro_id": pro_doc["meta"]["clip_id"],
                             "pro_available": True,
                             "dtw_align_map": amap,
                             "dtw_distance": round(dist, 4),
                             "diffs": diffs}
    else:
        # No pro registered for this technique/genre: score-only
        # fallback (no DTW compare video, no pro diffs).
        amap, dist, diffs = list(range(len(doc["frames"]))), None, []
        doc["comparison"] = {"pro_id": None, "pro_available": False,
                             "dtw_align_map": amap, "dtw_distance": None,
                             "diffs": diffs}
    return {"doc": doc, "pro_doc": pro_doc, "pro_video": pro_video,
            "pro_available": pro_doc is not None,
            "normalized": norm, "frames_bgr": frames_bgr,
            "dtw_map": amap, "dtw_distance": dist, "diffs": diffs,
            "detected": detected, "frame_count": len(poses),
            "detection_rate": rate, "mirror": bool(mirror),
            "technique": technique, "genre": genre, "hand": handed,
            "fps": fps, "duration_sec": round(len(poses) / fps, 1) if fps else None}
