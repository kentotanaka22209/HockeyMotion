"""HockeyMotion analysis pipeline for the Discord bot.

Reuses scripts/build_pro_library.py (MediaPipe PoseLandmarker extraction,
stick/puck estimation, hymotion-v2 scoring) so bot numbers match the app.
"""
from __future__ import annotations

import hashlib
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

import accuracy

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


# COCO-17 index per POSE_KEYS entry (RTMPose output). heel/foot have
# no COCO equivalent and are synthesized from the ankle below.
_COCO_MAP = {"nose": 0, "l_eye": 1, "r_eye": 2, "l_ear": 3, "r_ear": 4,
             "l_shoulder": 5, "r_shoulder": 6, "l_elbow": 7, "r_elbow": 8,
             "l_wrist": 9, "r_wrist": 10, "l_hip": 11, "r_hip": 12,
             "l_knee": 13, "r_knee": 14, "l_ankle": 15, "r_ankle": 16}
RTM_DET_EVERY = 15  # YOLOX person detection cadence (frames)


def extract_poses_rtmpose(video_path: Path, focus: str = "center"):
    """EXPERIMENTAL RTMPose (rtmlib, lightweight) backend.

    Enabled only with POSE_BACKEND=rtmpose; default stays MediaPipe.
    Measured 2026-12-25 (shared-CPU VM, 165f pro clips): detection
    100% both backends, wrist jitter (2nd-diff RMS / torso) roughly
    halved vs MediaPipe, but YOLOX detection every frame costs
    ~255ms/frame vs MediaPipe ~35ms. Detecting every 15 frames and
    reusing an expanded keypoint bbox brings it to ~52ms/frame with
    jitter still well below MediaPipe. No 3D world landmarks, so
    knees_3d is None (2D knee angle path). Models auto-download to
    ~/.cache/rtmlib (~41MB lightweight: yolox_tiny 20MB +
    rtmpose-s 21MB); cache that dir in Actions before enabling.
    """
    from rtmlib import Body  # optional dep, see requirements.txt

    mode = os.environ.get("RTMPOSE_MODE", "lightweight")
    body = Body(mode=mode, backend="onnxruntime", device="cpu")
    cap = cv2.VideoCapture(str(video_path))
    w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)); h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    fps = float(cap.get(cv2.CAP_PROP_FPS)) or 30.0
    focus_x = FOCUS_X.get(focus, 0.5) * w
    raw: List[Optional[Dict]] = []; frames_bgr: List[np.ndarray] = []
    prev_center = None; detected = 0; bboxes = None; idx = 0
    while True:
        ok, bgr = cap.read()
        if not ok:
            break
        frames_bgr.append(bgr)
        if idx % RTM_DET_EVERY == 0 or bboxes is None or len(bboxes) == 0:
            bboxes = body.det_model(bgr)
        kpts, scores = body.pose_model(bgr, bboxes=bboxes)
        best = None; best_score = -1e9; best_center = None; best_kp = None
        if kpts is not None and len(kpts):
            for kp, sc in zip(kpts, scores):
                cx = 0.5 * (kp[11][0] + kp[12][0]); cy = 0.5 * (kp[11][1] + kp[12][1])
                torso_h = float(np.linalg.norm(
                    np.mean([kp[5], kp[6]], axis=0) - np.mean([kp[11], kp[12]], axis=0)))
                if torso_h < h * 0.06:
                    continue
                vis = float(np.mean([sc[i] for i in (5, 6, 11, 12, 13, 14)]))
                if prev_center is None:
                    score = torso_h / h * 2.0 + vis - abs(cx - focus_x) / max(w, 1) * 2.0
                else:
                    jump = math.hypot(cx - prev_center[0], cy - prev_center[1]) / max(w, h)
                    score = vis + torso_h / h * 1.4 - jump * 2.2
                if score > best_score:
                    best_score = score; best_center = (cx, cy); best_kp = kp
                    best = {k: [float(np.clip(kp[i][0], 0, w)),
                                float(np.clip(kp[i][1], 0, h)),
                                float(np.clip(sc[i], 0, 1))]
                            for k, i in _COCO_MAP.items()}
                    for side in ("l", "r"):  # synthesize heel/foot
                        ax, ay, ac = best[f"{side}_ankle"]
                        best[f"{side}_heel"] = [ax, min(h, ay + torso_h * 0.08), ac]
                        best[f"{side}_foot"] = [ax, min(h, ay + torso_h * 0.12), ac]
        if best is not None and is_warp(prev_center, best_center, w):
            best = None; bboxes = None  # force re-detect next frame
        if best is not None:
            prev_center = best_center; detected += 1
            mn = best_kp.min(axis=0); mx = best_kp.max(axis=0)
            pad = (mx - mn) * 0.25
            bboxes = np.array([[max(0, mn[0] - pad[0]), max(0, mn[1] - pad[1]),
                                min(w, mx[0] + pad[0]), min(h, mx[1] + pad[1])]],
                              dtype=float)
        raw.append(best); idx += 1
    cap.release()
    if detected < 4:
        raise LowDetectionError(detected, len(raw))
    smoothed = accuracy.refine_poses(raw, B.POSE_KEYS, fps)
    knees: List[Optional[Tuple[float, float]]] = [None] * len(raw)
    return smoothed, knees, frames_bgr, w, h, fps, detected


def extract_poses_focus(video_path: Path, focus: str = "center"):
    """MediaPipe PoseLandmarker VIDEO mode; first frame picks the person
    nearest the focus x position, then tracks by continuity.
    Returns (poses, knees_3d, frames_bgr, w, h, fps, detected).
    POSE_BACKEND=rtmpose switches to the experimental RTMPose path."""
    if os.environ.get("POSE_BACKEND", "mediapipe").lower() == "rtmpose":
        return extract_poses_rtmpose(video_path, focus)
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
    # Confidence-aware fill + zero-phase filtering (torso 8Hz /
    # limbs 10Hz / wrists 12Hz). Replaces causal EMA: no lag, so
    # release timing and peaks stay where they happened.
    smoothed = accuracy.refine_poses(raw, B.POSE_KEYS, fps)
    # interpolate 3D knee angles, then zero-phase smooth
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
    if vk:
        kl = accuracy.smooth_scalar_series(
            [k[0] if k else None for k in knees], fps)
        kr = accuracy.smooth_scalar_series(
            [k[1] if k else None for k in knees], fps)
        knees_smooth = [(kl[i], kr[i]) for i in range(len(knees))]
    else:
        knees_smooth = knees
    return smoothed, knees_smooth, frames_bgr, w, h, fps, detected


# ---- Pose JSON cache: reruns (pro change / mirror check) reuse the
# expensive MediaPipe extraction when the normalized video is identical.
def _video_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()

def pose_cache_key(video_path: Path, focus: str) -> str:
    backend = os.environ.get("POSE_BACKEND", "mediapipe").lower()
    return f"{_video_sha256(video_path)}:{focus}:{backend}:v1"

def save_pose_cache(cache_path: Path, key: str, poses, knees, w, h, fps, detected):
    try:
        Path(cache_path).parent.mkdir(parents=True, exist_ok=True)
        Path(cache_path).write_text(json.dumps({
            "key": key, "poses": poses,
            "knees": [list(k) if k else None for k in knees],
            "w": w, "h": h, "fps": fps, "detected": detected}),
            encoding="utf-8")
        prune_pose_cache(Path(cache_path).parent)
    except Exception:
        pass

def prune_pose_cache(cache_dir: Path, max_files: int = 40,
                     max_bytes: int = 200 * 1024 * 1024):
    """Keep Actions cache bounded: newest max_files / max_bytes."""
    try:
        files = sorted(Path(cache_dir).glob("*.json"),
                       key=lambda f: f.stat().st_mtime, reverse=True)
        total = 0
        for i, f in enumerate(files):
            total += f.stat().st_size
            if i >= max_files or total > max_bytes:
                f.unlink(missing_ok=True)
    except Exception:
        pass

def load_pose_cache(cache_path: Path, key: str):
    try:
        d = json.loads(Path(cache_path).read_text(encoding="utf-8"))
        if d.get("key") != key or not d.get("poses"):
            return None
        knees = [tuple(k) if k else None for k in d["knees"]]
        return d["poses"], knees, d["w"], d["h"], d["fps"], d["detected"]
    except Exception:
        return None

def _decode_frames(video_path: Path):
    cap = cv2.VideoCapture(str(video_path)); frames = []
    while True:
        ok, bgr = cap.read()
        if not ok: break
        frames.append(bgr)
    cap.release(); return frames

def extract_poses_cached(video_path: Path, focus: str, cache_path: Path,
                         key_override: Optional[str] = None):
    # Normalized mp4 bytes differ per encode (metadata), so callers
    # pass a key from the ORIGINAL source hash + trim/mirror params.
    key = key_override or pose_cache_key(video_path, focus)
    hit = load_pose_cache(cache_path, key)
    if hit:
        poses, knees, w, h, fps, detected = hit
        return poses, knees, _decode_frames(video_path), w, h, fps, detected
    poses, knees, frames, w, h, fps, detected = extract_poses_focus(video_path, focus)
    save_pose_cache(cache_path, key, poses, knees, w, h, fps, detected)
    return poses, knees, frames, w, h, fps, detected


def _classify_signals(poses, tracks, w, h, fps):
    """Shared heuristic signals + per-technique scores."""
    n=len(poses)
    hip_x=np.array([0.5*(p["l_hip"][0]+p["r_hip"][0]) for p in poses])/max(w,1)
    hip_travel=float(np.percentile(hip_x,95)-np.percentile(hip_x,5))
    ankle_gap=np.array([p["l_ankle"][0]-p["r_ankle"][0] for p in poses])
    crossings=int(np.sum(np.diff(np.sign(ankle_gap))!=0))
    puck_x=np.array([t["puck"][0] for t in tracks])/max(w,1)
    puck_travel=float(np.percentile(puck_x,98)-np.percentile(puck_x,2))
    wrist_y=np.array([min(p["l_wrist"][1],p["r_wrist"][1]) for p in poses])/max(h,1)
    wrist_lift=float(np.percentile(wrist_y,95)-np.percentile(wrist_y,2))
    sm=np.convolve(np.pad(puck_x,(1,1),mode="edge"),[0.25,0.5,0.25],mode="valid")
    rev=0; last=0
    for i in range(1,n):
        d=sm[i]-sm[i-1]
        if abs(d)<0.004: continue
        cur=1 if d>0 else -1
        if last and cur!=last: rev+=1
        last=cur
    dur=n/max(fps,1)
    scores={"slap_shot":(2.0 if wrist_lift>0.35 else 0)+puck_travel,
      "crossover":crossings*0.5+hip_travel,
      "forward_stride":hip_travel*1.5+(0.5 if crossings>=2 else 0),
      "stickhandling":rev/max(dur,0.1)*0.8,
      "wrist_shot":puck_travel*1.2,"sweep_pass":puck_travel*0.9+0.1}
    sig=dict(hip_travel=hip_travel,crossings=crossings,puck_travel=puck_travel,
             wrist_lift=wrist_lift,rev=rev,dur=dur)
    return sig,scores


def classify_with_confidence(poses, tracks, w, h, fps, candidates=None):
    """(technique, confidence, runner_up) from real score margin.

    Confidence maps top-vs-second margin: tie~0.45, clear~0.95.
    Runner-up is the actual second-ranked candidate."""
    technique=classify(poses,tracks,w,h,fps,candidates)
    if len(poses)<10: return technique,0.3,None
    _,scores=_classify_signals(poses,tracks,w,h,fps)
    cands=[c for c in (candidates or TECHNIQUES) if c in scores] or TECHNIQUES
    ranked=sorted(cands,key=lambda c:-scores[c])
    runner=next((c for c in ranked if c!=technique),None)
    top=scores.get(technique,0.0); second=scores.get(runner,0.0) if runner else 0.0
    margin=max(0.0,top-second)
    conf=min(0.95,0.45+0.5*(margin/(margin+0.35)))
    return technique,round(float(conf),2),runner


def classify(poses, tracks, w, h, fps, candidates=None) -> str:
    """Heuristic technique guess; explicit drill always wins upstream."""
    if len(poses)<10: return "stickhandling"
    sig,scores=_classify_signals(poses,tracks,w,h,fps)
    cands=[c for c in (candidates or TECHNIQUES) if c in scores] or TECHNIQUES
    if len(cands)==len(TECHNIQUES):
        if sig["wrist_lift"]>0.35 and sig["puck_travel"]>0.25: return "slap_shot"
        if sig["hip_travel"]>0.35 and sig["crossings"]>=2:
            return "crossover" if sig["crossings"]>=4 else "forward_stride"
        if sig["hip_travel"]>0.45: return "forward_stride"
        if sig["rev"]/max(sig["dur"],0.1)>=1.2: return "stickhandling"
        if sig["puck_travel"]>0.4: return "wrist_shot"
        if sig["puck_travel"]>0.25: return "sweep_pass"
        return "stickhandling"
    return max(cands,key=lambda c:scores[c])


def _load_template_doc(template_id: str, pro_dir: Path = PRO_DIR
                       ) -> Tuple[Optional[Dict], Optional[Path]]:
    doc_path, video_path = (pro_dir / f"{template_id}.json",
                            pro_dir / f"{template_id}.mp4")
    if not (doc_path.exists() and video_path.exists()):
        return None, None
    try:
        return json.loads(doc_path.read_text(encoding="utf-8")), video_path
    except Exception:
        return None, None


def load_manifest(pro_dir: Path = PRO_DIR,
                  manifest_path: Optional[Path] = None) -> List[Dict]:
    manifest_path = manifest_path or (pro_dir / "manifest.json")
    try:
        return json.loads(
            Path(manifest_path).read_text(encoding="utf-8")).get(
                "templates", [])
    except Exception:
        return []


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
    templates = load_manifest(pro_dir, manifest_path)
    if not any(t.get("id") == pro_id for t in templates):
        return None, None
    return _load_template_doc(pro_id, pro_dir)


def load_pro_template(template_id: str, pro_dir: Path = PRO_DIR,
                      manifest_path: Optional[Path] = None
                      ) -> Tuple[Optional[Dict], Optional[Path], Optional[Dict]]:
    """Manifest template chosen explicitly by the user (pro_mode=template).

    Returns (doc, video, template_meta); doc/video are None when the
    template is unknown or has no local doc/video (external-URL-only
    custom templates added via /admin cannot be compared frame-wise).
    """
    template = next((t for t in load_manifest(pro_dir, manifest_path)
                     if t.get("id") == template_id), None)
    if template is None:
        return None, None, None
    doc, video = _load_template_doc(template_id, pro_dir)
    return doc, video, template


def analyze_custom_pro(pro_src: Path, workdir: Path, technique: str,
                       handed: str) -> Tuple[Dict, Path]:
    """Analyze a user-uploaded pro clip with the same pipeline and
    build its hymotion doc, so DTW/diffs compare like with like.
    Raises LowDetectionError when the pro clip has no usable skeleton
    (caller falls back to the auto template)."""
    norm = normalize_video(pro_src, workdir / "pro_normalized.mp4")
    poses, knees, frames_bgr, w, h, fps, detected = extract_poses_focus(norm)
    check_detection_rate(detected, len(poses))
    tracks = B.estimate_stick_and_puck(poses, frames_bgr, "ice_black",
                                       handed, w, h)
    try:
        puck_track = accuracy.detect_puck_track(frames_bgr, poses, tracks)
    except Exception:
        puck_track = None
    if puck_track:
        for tr, pt in zip(tracks, puck_track["points"]):
            tr["puck"] = [pt["x"], pt["y"], pt["conf"]]
    spec = {"id": "custom_pro", "title": "自前プロ", "surface": "ice",
            "surface_preset": "ice_black", "technique": technique,
            "camera_angle": RULES["techniques"][technique].get(
                "required_angle", "front"),
            "handedness": handed,
            "attribution": "ユーザーアップロード（自前プロ）"}
    doc = B.build_hymotion_json(spec, poses, knees, tracks, w, h, fps, RULES)
    return doc, norm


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
        row = [c for k in _FEATURE_KEYS
               for c in (np.array(pn[k]) - hip) / torso]
        # Joint angles (camera-translation invariant): knee/elbow/hip
        # flexion distinguishes stride depth and shot load better than
        # raw positions alone. Scaled so ~60deg ~= 0.5 feature units.
        for a, b, c in _ANGLE_TRIPLES:
            # Older docs may lack elbows; neutral 180deg then.
            row.append((_joint_angle(pn[a], pn[b], pn[c])
                        if a in pn and b in pn and c in pn else 180.0)
                       / 120.0)
        rows.append(row)
    return np.array(rows, dtype=np.float64)


_ANGLE_TRIPLES = [("l_hip", "l_knee", "l_ankle"),
                  ("r_hip", "r_knee", "r_ankle"),
                  ("l_shoulder", "l_elbow", "l_wrist"),
                  ("r_shoulder", "r_elbow", "r_wrist"),
                  ("l_shoulder", "l_hip", "l_knee"),
                  ("r_shoulder", "r_hip", "r_knee")]


def _joint_angle(a, b, c) -> float:
    """Angle ABC in degrees (0-180); degenerate segments -> 180."""
    v1 = np.array(a, dtype=float) - np.array(b, dtype=float)
    v2 = np.array(c, dtype=float) - np.array(b, dtype=float)
    n1, n2 = np.linalg.norm(v1), np.linalg.norm(v2)
    if n1 == 0 or n2 == 0:
        return 180.0
    cos = float(np.clip(np.dot(v1, v2) / (n1 * n2), -1.0, 1.0))
    return float(np.degrees(np.arccos(cos)))


def _dtw_full(a, b, ai, bi):
    """Unbanded DTW fallback (identical to pre-band behaviour)."""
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
    return _dtw_backtrack(D, ai, bi, len(a), len(b))


def _dtw_backtrack(D, ai, bi, n, m):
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
    # Sakoe-Chiba band (25% of sequence, in normalized index space):
    # unconstrained DTW can warp the whole pro clip onto one held pose,
    # giving a falsely low distance. Band keeps tempo differences
    # plausible while still allowing ~4x speed variation.
    na, nb = len(ai), len(bi)
    band = 0.25
    allowed = np.abs(np.arange(na)[:, None] / max(1, na - 1)
                     - np.arange(nb)[None, :] / max(1, nb - 1)) <= band
    if na == 1 or nb == 1:
        allowed[:] = True
    cost = np.where(allowed, cost, np.inf)
    D = np.full(cost.shape, np.inf); D[0, 0] = cost[0, 0]
    for i in range(len(ai)):
        for j in range(len(bi)):
            if i == 0 and j == 0:
                continue
            if not allowed[i, j]:
                continue
            best = min(D[i - 1, j] if i else np.inf,
                       D[i, j - 1] if j else np.inf,
                       D[i - 1, j - 1] if i and j else np.inf)
            D[i, j] = cost[i, j] + best
    if not np.isfinite(D[-1, -1]):  # band too tight for odd lengths: retry full
        return _dtw_full(a, b, ai, bi)
    return _dtw_backtrack(D, ai, bi, n, m)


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


TIERS = ("standard", "pro")
TIER_LABELS = {"standard": "通常版", "pro": "上位版（Colab GPU・RTMPose）"}


def normalize_tier(value) -> str:
    """Unknown/legacy tier values are the standard tier."""
    return "pro" if value == "pro" else "standard"


def _align_colab_poses(raw_poses, colab_w, colab_h, local_frames,
                       local_w, local_h):
    """Map Colab landmarks onto the locally normalized video.

    Both sides apply identical ffmpeg normalization, so dimensions
    and frame counts should already match; scale/resample defensively
    so a small ffmpeg version difference cannot shift the overlay."""
    sx = (local_w / colab_w) if colab_w else 1.0
    sy = (local_h / colab_h) if colab_h else 1.0
    n_local, n_colab = local_frames, len(raw_poses)
    aligned = []
    for i in range(n_local):
        j = i if n_colab == n_local else min(
            n_colab - 1, round(i * (n_colab - 1) / max(1, n_local - 1)))
        pose = raw_poses[j]
        if pose is None:
            aligned.append(None)
        else:
            aligned.append({k: [v[0] * sx, v[1] * sy, v[2]]
                            for k, v in pose.items()})
    return aligned


def _extract_poses_pro(norm: Path, video_url: str, start, end,
                       mirror, focus):
    """上位版: RTMPose extraction on Colab GPU, landmarks only.

    Returns the extract_poses_focus tuple shape plus an info dict.
    Raises colab_pro.ColabError (incl. not-configured) for fallback.
    Frames are decoded locally so rendering/puck tracking are
    byte-identical to the standard tier."""
    import colab_pro
    frames_bgr = _decode_frames(norm)
    if not frames_bgr:
        raise colab_pro.ColabError("正規化動画を読み取れませんでした")
    h, w = frames_bgr[0].shape[:2]
    cap = cv2.VideoCapture(str(norm))
    fps = float(cap.get(cv2.CAP_PROP_FPS)) or 30.0
    cap.release()
    # focus arrives already mirror-adjusted by analyze_video; the
    # remote code mirrors the video itself, matching that focus.
    remote = colab_pro.extract_poses_colab(
        video_url, start=start or 0.0, end=end, mirror=mirror,
        focus=focus)
    raw = _align_colab_poses(remote["poses"], remote["w"], remote["h"],
                             len(frames_bgr), w, h)
    detected = sum(1 for p in raw if p is not None)
    if detected < 4:
        raise LowDetectionError(detected, len(raw))
    smoothed = accuracy.refine_poses(raw, B.POSE_KEYS, fps)
    knees: List[Optional[Tuple[float, float]]] = [None] * len(raw)
    info = {"backend": remote.get("backend") or "rtmpose-colab",
            "device": remote.get("device") or "",
            "mode": remote.get("mode") or "",
            "runtime_spec": remote.get("runtime_spec") or ""}
    return smoothed, knees, frames_bgr, w, h, fps, detected, info


def analyze_video(src: Path, workdir: Path, drill: Optional[str] = None,
                  start: float = 0.0, end: Optional[float] = None,
                  focus: str = "center", title: str = "解析",
                  mirror: bool = False, hand: Optional[str] = None,
                  pro_mode: str = "auto",
                  pro_template: Optional[str] = None,
                  pro_video_path: Optional[Path] = None,
                  tier: str = "standard",
                  colab_video_url: Optional[str] = None) -> Dict:
    """Full pipeline. Returns dict with doc (hymotion-v2), pro_doc,
    pro_video path, normalized video path, dtw map/distance, diffs,
    detection rate.

    Comparison target (pro_mode): "auto" = technique default template,
    "template" = manifest template pro_template, "custom" = analyze
    the uploaded pro_video_path as the pro. Template/custom failures
    fall back to auto (then to score-only) with pro_fallback set,
    never failing the whole analysis.

    Tier: "standard" (default, MediaPipe on the Actions runner) or
    "pro" （上位版: RTMPose extraction on a Colab GPU via
    bot/colab_pro.py, needs colab_video_url = the Discord CDN URL).
    Pro failures -- unconfigured secrets, no GPU quota, MCP errors --
    fall back to standard with tier_fallback set, never failing the
    whole analysis. Result/doc carry tier (actually used),
    tier_requested and tier_fallback."""
    workdir.mkdir(parents=True, exist_ok=True)
    norm = normalize_video(src, workdir / "normalized.mp4", start, end,
                           mirror=mirror)
    if mirror:
        focus = mirror_focus(focus)
    tier_requested = normalize_tier(tier)
    tier_used, tier_fallback, tier_info = "standard", None, {}
    poses = None
    if tier_requested == "pro":
        if not colab_video_url:
            tier_fallback = ("上位版は動画URL経由でのみ使えるため、"
                             "通常版で実行しました")
        else:
            try:
                (poses, knees, frames_bgr, w, h, fps, detected,
                 tier_info) = _extract_poses_pro(
                     norm, colab_video_url, start, end, mirror, focus)
                tier_used = "pro"
            except LowDetectionError:
                raise  # genuine low detection: same gate as standard
            except Exception as exc:
                import colab_pro
                if isinstance(exc, colab_pro.ColabNotConfigured):
                    tier_fallback = ("上位版は未設定のため、"
                                     "通常版で実行しました")
                else:
                    tier_fallback = (
                        "上位版（Colab GPU）で解析できなかったため、"
                        f"通常版で実行しました（{exc}）")
                poses = None
    if poses is None:
        poses, knees, frames_bgr, w, h, fps, detected = extract_poses_cached(
            norm, focus,
            Path(os.environ.get("POSE_CACHE_DIR", "/tmp/hm-pose-cache")) /
            (hashlib.sha256(_video_sha256(Path(src)).encode()).hexdigest()[:16]
             + ".json"),
            key_override=(f"{_video_sha256(Path(src))}:{start}:{end}:"
                          f"{mirror}:{focus}:" +
                          os.environ.get("POSE_BACKEND", "mediapipe")))
    rate = check_detection_rate(detected, len(poses))  # gate before scoring
    base_hand = hand if hand in ("left", "right") else "right"
    handed = ("left" if base_hand == "right" else "right") if mirror else base_hand
    tracks = B.estimate_stick_and_puck(poses, frames_bgr, "ice_black", handed, w, h)
    # Classical-CV puck tracking in the blade ROI; on success it
    # overrides the geometric puck estimate frame by frame. Any
    # failure keeps the estimate — analysis never dies on the puck.
    puck_track = None
    try:
        puck_track = accuracy.detect_puck_track(frames_bgr, poses, tracks)
    except Exception:
        puck_track = None
    if puck_track:
        for tr, pt in zip(tracks, puck_track["points"]):
            tr["puck"] = [pt["x"], pt["y"], pt["conf"]]
    genre = drill if drill in GENRES else (
        TECHNIQUE_GENRE.get(drill) if drill in TECHNIQUES else "auto")
    class_conf, runner_up = 1.0, None
    if drill in TECHNIQUES:
        technique = drill
    else:
        technique, class_conf, runner_up = classify_with_confidence(
            poses, tracks, w, h, fps, GENRES[genre]["candidates"])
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
    doc["meta"]["tier"] = tier_used
    doc["meta"]["tier_requested"] = tier_requested
    doc["meta"]["tier_fallback"] = tier_fallback
    doc["meta"]["pose_backend"] = tier_info.get(
        "backend", os.environ.get("POSE_BACKEND", "mediapipe"))
    doc["meta"]["genre"] = genre
    doc["meta"]["genre_label"] = GENRES[genre]["label"]
    doc["meta"]["mirror"] = bool(mirror)
    doc["meta"]["hand"] = handed
    doc["meta"]["detection_rate"] = round(rate, 3)
    doc["meta"]["classify_confidence"] = class_conf
    doc["meta"]["classify_runner_up"] = runner_up
    doc["meta"]["puck_detection_rate"] = (
        puck_track["rate"] if puck_track else None)
    _vis_keys = ("l_shoulder", "r_shoulder", "l_hip", "r_hip",
                 "l_knee", "r_knee", "l_wrist", "r_wrist")
    _vis = [float(p[k][2]) for p in poses for k in _vis_keys
            if k in p and len(p[k]) > 2]
    mean_visibility = sum(_vis) / len(_vis) if _vis else None
    doc["meta"]["mean_visibility"] = (
        round(mean_visibility, 3) if mean_visibility is not None else None)
    reliability = accuracy.reliability_grade(
        rate, len(poses), puck_track["rate"] if puck_track else None,
        mean_visibility=mean_visibility)
    doc["meta"]["reliability"] = reliability
    # Shooting mode: dedicated metrics when the user picked the
    # shooting genre or the clip classified as a shot.
    shooting = None
    if genre == "shooting" or technique in ("wrist_shot", "slap_shot"):
        try:
            shooting = accuracy.shooting_metrics(poses, tracks, fps, handed)
        except Exception:
            shooting = None
    if shooting:
        doc["shooting"] = shooting
        for k, v in shooting.items():
            doc["summary"][f"shoot_{k}"] = v
    pro_mode = pro_mode if pro_mode in ("auto", "template", "custom") else "auto"
    pro_doc = pro_video = None
    pro_label = None
    pro_fallback = None
    if pro_mode == "template" and pro_template:
        pro_doc, pro_video, template = load_pro_template(pro_template)
        if pro_doc is not None:
            pro_label = template.get("title") or pro_template
        else:
            pro_fallback = (f"テンプレート「{pro_template}」は比較に使えない"
                            "ため、自動選択のお手本で比較しました")
    elif pro_mode == "custom" and pro_video_path:
        try:
            pro_doc, pro_video = analyze_custom_pro(
                Path(pro_video_path), workdir, technique, handed)
            pro_label = "自前プロ"
        except Exception:
            pro_doc = pro_video = None
            pro_fallback = ("自前プロ動画から骨格を十分に検出できなかった"
                            "ため、自動選択のお手本で比較しました")
    elif pro_mode != "auto":
        pro_fallback = ("比較対象の指定が不足していたため、"
                        "自動選択のお手本で比較しました")
    if pro_doc is None:
        pro_doc, pro_video = load_pro(technique)
        if pro_doc is not None and pro_label is None:
            pro_label = "自動選択プロ"
            if pro_mode == "auto":
                pro_fallback = None
    if pro_doc is not None:
        amap, dist = dtw_align(doc, pro_doc)
        diffs = comparison_diffs(doc, pro_doc)
        doc["comparison"] = {"pro_id": pro_doc["meta"]["clip_id"],
                             "pro_available": True,
                             "pro_mode": pro_mode,
                             "pro_template": pro_template,
                             "pro_label": pro_label,
                             "pro_fallback": pro_fallback,
                             "dtw_align_map": amap,
                             "dtw_distance": round(dist, 4),
                             "diffs": diffs}
    else:
        # No pro registered for this technique/genre: score-only
        # fallback (no DTW compare video, no pro diffs).
        amap, dist, diffs = list(range(len(doc["frames"]))), None, []
        doc["comparison"] = {"pro_id": None, "pro_available": False,
                             "pro_mode": pro_mode,
                             "pro_template": pro_template,
                             "pro_label": None,
                             "pro_fallback": pro_fallback,
                             "dtw_align_map": amap, "dtw_distance": None,
                             "diffs": diffs}
    return {"doc": doc, "pro_doc": pro_doc, "pro_video": pro_video,
            "pro_available": pro_doc is not None,
            "normalized": norm, "frames_bgr": frames_bgr,
            "dtw_map": amap, "dtw_distance": dist, "diffs": diffs,
            "detected": detected, "frame_count": len(poses),
            "detection_rate": rate, "mirror": bool(mirror),
            "technique": technique, "genre": genre, "hand": handed,
            "classify_confidence": class_conf,
            "classify_runner_up": runner_up,
            "shooting": shooting, "puck_track": puck_track,
            "pro_mode": pro_mode, "pro_template": pro_template,
            "pro_label": pro_label, "pro_fallback": pro_fallback,
            "reliability": reliability,
            "tier": tier_used, "tier_requested": tier_requested,
            "tier_fallback": tier_fallback, "tier_info": tier_info,
            "fps": fps, "duration_sec": round(len(poses) / fps, 1) if fps else None}


def worst_frame(mine: Dict, pro: Dict, amap) -> int:
    """Frame where mine diverges most from the DTW-matched pro frame.

    Smoothed over a small window so a single detection glitch does not
    win; edges are deprioritised (setup/finish poses differ naturally).
    Returns 0 when there is nothing to compare.
    """
    if not mine.get("frames") or not pro.get("frames") or not amap:
        return 0
    a, b = _features(mine), _features(pro)
    n = min(len(a), len(amap))
    dist = np.array([float(np.linalg.norm(
        a[i] - b[min(int(amap[i]), len(b) - 1)])) for i in range(n)])
    if n >= 9:
        kernel = np.ones(5) / 5
        dist = np.convolve(dist, kernel, mode="same")
    margin = max(1, n // 10)
    core = dist[margin:n - margin] if n > 2 * margin else dist
    offset = margin if n > 2 * margin else 0
    return int(offset + int(np.argmax(core)))
