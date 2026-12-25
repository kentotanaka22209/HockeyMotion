"""Accuracy upgrades: zero-phase filtering, confidence-aware fill,
shooting-mode metrics, and classical-CV puck tracking.

Design notes (Gemini Neon + OSS survey, 2026-12-25):
- Offline analysis, so zero-phase (filtfilt) beats causal EMA: no lag
  on release timing, peaks are not shifted. Torso 8Hz / limbs 10Hz /
  wrists 12Hz (wrists move fastest in shooting/handling).
- scipy is optional at runtime: without it we fall back to a
  forward-backward EMA, which is also zero-phase. CI unit tests run
  without scipy, production (requirements.txt) has it.
- Puck: dark-blob detection inside the blade ROI + constant-velocity
  Kalman. SAM2/GroundingDINO/CoTracker are too heavy / wrong licence
  for free CPU runners; a black puck on bright ice is exactly what
  classical CV is good at. Failure never breaks the analysis.
"""
from __future__ import annotations

import math
from typing import Dict, List, Optional, Tuple

import cv2
import numpy as np

TORSO_KEYS = {"nose", "l_eye", "r_eye", "l_ear", "r_ear",
              "l_shoulder", "r_shoulder", "l_hip", "r_hip"}
WRIST_KEYS = {"l_wrist", "r_wrist", "l_elbow", "r_elbow"}
CUTOFF_TORSO_HZ = 8.0
CUTOFF_LIMB_HZ = 10.0
CUTOFF_WRIST_HZ = 12.0
CONF_GOOD = 0.5    # at/above: trust the landmark
CONF_BLEND = 0.75  # below this, blend toward interpolation


def _cutoff_for(key: str) -> float:
    if key in TORSO_KEYS:
        return CUTOFF_TORSO_HZ
    if key in WRIST_KEYS:
        return CUTOFF_WRIST_HZ
    return CUTOFF_LIMB_HZ


def zero_phase_filter(values: np.ndarray, fps: float,
                      cutoff_hz: float) -> np.ndarray:
    """Zero-phase low-pass along axis 0. values: (n,) or (n, d).

    Uses scipy Butterworth(2)+filtfilt when available, else a
    forward-backward EMA tuned to a similar cutoff. Short series and
    degenerate fps/cutoff return the input unchanged.
    """
    x = np.asarray(values, dtype=np.float64)
    n = len(x)
    if n < 7 or not fps or fps <= 0:
        return x.copy()
    cutoff = min(float(cutoff_hz), 0.45 * fps)
    if cutoff <= 0:
        return x.copy()
    try:
        from scipy.signal import butter, filtfilt
        b, a = butter(2, cutoff / (0.5 * fps), btype="low")
        padlen = min(n - 1, 3 * max(len(a), len(b)))
        return filtfilt(b, a, x, axis=0, padlen=padlen)
    except Exception:
        # Forward-backward EMA: alpha from cutoff, applied both ways
        # so phase lag cancels (zero-phase approximation).
        alpha = 1.0 - math.exp(-2.0 * math.pi * cutoff / fps)
        alpha = min(0.9, max(0.05, alpha))

        def ema(seq):
            out = np.empty_like(seq)
            acc = seq[0].copy()
            for i in range(len(seq)):
                acc = acc + alpha * (seq[i] - acc)
                out[i] = acc
            return out

        return ema(ema(x)[::-1])[::-1]


def _interp_extrap(n: int, anchors, values) -> np.ndarray:
    """np.interp plus capped linear extrapolation at the edges.

    Flat edge-hold (np.interp default) makes a landmark missing at
    clip start/end look perfectly still, biasing velocity/tempo
    metrics toward zero. Extrapolate with the slope of the first /
    last two anchors, capped at 2x the anchor span so a noisy pair
    cannot fling the trajectory off-screen."""
    xs = np.interp(np.arange(n), anchors, values)
    if len(anchors) >= 2:
        a0, a1 = anchors[0], anchors[1]
        if a0 > 0 and a1 > a0:
            slope = (values[1] - values[0]) / (a1 - a0)
            cap = 2.0 * abs(values[1] - values[0]) + 1e-9
            for i in range(a0):
                xs[i] = values[0] + max(-cap, min(cap, slope * (i - a0)))
        b0, b1 = anchors[-2], anchors[-1]
        if b1 < n - 1 and b1 > b0:
            slope = (values[-1] - values[-2]) / (b1 - b0)
            cap = 2.0 * abs(values[-1] - values[-2]) + 1e-9
            for i in range(b1 + 1, n):
                xs[i] = values[-1] + max(-cap, min(cap, slope * (i - b1)))
    return xs


def refine_poses(raw: List[Optional[Dict]], pose_keys: List[str],
                 fps: float) -> List[Dict]:
    """Fill missing / low-confidence landmarks, then zero-phase smooth.

    Per key: frames with visibility >= CONF_GOOD are anchors.
    Below CONF_GOOD the value is fully interpolated; between
    CONF_GOOD and CONF_BLEND it is blended toward the interpolation
    (confidence-weighted), so a half-trusted landmark cannot yank
    the trajectory. Whole missing frames interpolate between the
    nearest detected frames. Finally each key is zero-phase
    filtered at its body-part cutoff.
    """
    n = len(raw)
    filled: List[Dict] = [dict() for _ in range(n)]
    for key in pose_keys:
        def _finite(p):
            return p is not None and all(
                math.isfinite(float(v)) for v in p[key][:3])
        anchors = [i for i, p in enumerate(raw)
                   if _finite(p) and p[key][2] >= CONF_GOOD]
        if not anchors:
            anchors = [i for i, p in enumerate(raw) if _finite(p)]
        if not anchors:
            for i in range(n):
                filled[i][key] = [0.0, 0.0, 0.0]
            continue
        ax = np.array([raw[i][key][0] for i in anchors], dtype=np.float64)
        ay = np.array([raw[i][key][1] for i in anchors], dtype=np.float64)
        xs = _interp_extrap(n, anchors, ax)
        ys = _interp_extrap(n, anchors, ay)
        for i in range(n):
            p = raw[i]
            if p is None:
                filled[i][key] = [float(xs[i]), float(ys[i]), 0.25]
                continue
            if not _finite(p):
                filled[i][key] = [float(xs[i]), float(ys[i]), 0.0]
                continue
            vis = float(p[key][2])
            if vis >= CONF_BLEND:
                filled[i][key] = [float(p[key][0]), float(p[key][1]), vis]
            elif vis >= CONF_GOOD:
                w_raw = 0.5 + 0.5 * (vis - CONF_GOOD) / (CONF_BLEND - CONF_GOOD)
                filled[i][key] = [
                    float(w_raw * p[key][0] + (1 - w_raw) * xs[i]),
                    float(w_raw * p[key][1] + (1 - w_raw) * ys[i]), vis]
            else:
                filled[i][key] = [float(xs[i]), float(ys[i]), vis]
    # Spike rejection: a 1-frame landmark teleport (identity swap /
    # occlusion snap) survives low-pass as a bump and corrupts peak
    # metrics. Replace points deviating >6*MAD (min 25px) from the
    # 5-frame rolling median with that median (floor scales
    # with torso length, ~18% of torso, clamped 10-60px).
    # Scale the spike floor by torso length: a fixed 25px is too lax
    # for small/distant subjects and too strict for close-ups.
    torso_px = 100.0
    if all(k in filled[0] for k in
           ("l_shoulder", "r_shoulder", "l_hip", "r_hip")) and n:
        lens = []
        for i in range(n):
            sh = 0.5 * (np.array(filled[i]["l_shoulder"][:2])
                        + np.array(filled[i]["r_shoulder"][:2]))
            hip = 0.5 * (np.array(filled[i]["l_hip"][:2])
                         + np.array(filled[i]["r_hip"][:2]))
            lens.append(float(np.linalg.norm(sh - hip)))
        med_len = float(np.median(lens)) if lens else 0.0
        if med_len > 0:
            torso_px = med_len
    spike_floor = min(60.0, max(10.0, 0.18 * torso_px))
    for key in pose_keys:
        xy=np.array([filled[i][key][:2] for i in range(n)],dtype=np.float64)
        if n>=5:
            med=np.array([np.median(xy[max(0,i-2):i+3],axis=0) for i in range(n)])
            dev=np.linalg.norm(xy-med,axis=1)
            mad=float(np.median(dev))*1.4826
            thresh=max(spike_floor,6.0*mad)
            # Confidence-aware: a half-trusted landmark (vis near
            # CONF_GOOD) must clear a lower bar to be kept, since
            # occlusion snaps report low visibility; a clearly seen
            # fast wrist keeps the full threshold.
            vis=np.array([filled[i][key][2] for i in range(n)])
            bad=dev>thresh*(0.6+0.4*np.clip(vis,0.0,1.0))
            if bad.any() and not bad.all():
                xy[bad]=med[bad]
            # Two-frame plateau spikes survive a 5-frame median (the
            # median itself is pulled). A 7-frame median catches them;
            # only replace short runs (<=2) so sustained real motion
            # (release/follow-through) is never flattened.
            if n>=7:
                med7=np.array([np.median(xy[max(0,i-3):i+4],axis=0)
                               for i in range(n)])
                dev7=np.linalg.norm(xy-med7,axis=1)
                mad7=float(np.median(dev7))*1.4826
                bad7=dev7>max(1.5*spike_floor,8.0*mad7)
                i=0
                while i<n:
                    if not bad7[i]:
                        i+=1; continue
                    j=i
                    while j<n and bad7[j]:
                        j+=1
                    if j-i<=2 and not bad7.all():
                        xy[i:j]=med7[i:j]
                    i=j
            for i in range(n):
                filled[i][key]=[float(xy[i][0]),float(xy[i][1]),filled[i][key][2]]
    # Acceleration (jerk) spike rejection: an isolated frame whose
    # second difference dwarfs the series MAD is a detection snap,
    # not anatomy (real release accelerates over several frames).
    # Replace it with the neighbour midpoint before velocity clamp.
    for key in pose_keys:
        xy=np.array([filled[i][key][:2] for i in range(n)],dtype=np.float64)
        if n>=5:
            acc=np.linalg.norm(xy[2:]-2*xy[1:-1]+xy[:-2],axis=1)
            mad=float(np.median(acc))*1.4826
            thresh=max(1.2*spike_floor,10.0*mad)
            for j in range(len(acc)):
                if acc[j]>thresh:
                    i=j+1
                    xy[i]=0.5*(xy[i-1]+xy[i+1])
                    filled[i][key]=[float(xy[i][0]),float(xy[i][1]),filled[i][key][2]]
    # Edge spike rejection: first/last frame has no two-sided
    # neighbours, so accel/median checks miss a snap there; it
    # would anchor interpolation/extrapolation. Compare against
    # the next two frames' midpoint trend.
    for key in pose_keys:
        xy=np.array([filled[i][key][:2] for i in range(n)],dtype=np.float64)
        if n>=4:
            for edge, ref in ((0, 2*xy[1]-xy[2]), (n-1, 2*xy[n-2]-xy[n-3])):
                if float(np.linalg.norm(xy[edge]-ref)) > max(1.5*spike_floor, 30.0):
                    xy[edge]=ref
                    filled[edge][key]=[float(ref[0]),float(ref[1]),filled[edge][key][2]]

    # Bone-length consistency: segment lengths (upper arm, forearm,
    # thigh, shin) are anatomically constant; a frame where one
    # stretches >50% or shrinks >35% vs its median is a detection
    # error (occlusion snap / identity swap). Pull the child joint
    # toward the parent to the boundary, preserving direction.
    _BONES=[("l_shoulder","l_elbow"),("r_shoulder","r_elbow"),
            ("l_elbow","l_wrist"),("r_elbow","r_wrist"),
            ("l_hip","l_knee"),("r_hip","r_knee"),
            ("l_knee","l_ankle"),("r_knee","r_ankle"),
            # Foot segments (ankle-heel, ankle-toe): skate boot is
            # rigid, so a stretched foot is a blade/ice snap. This
            # matters for edge/stride metrics anchored on the foot.
            ("l_ankle","l_heel"),("r_ankle","r_heel"),
            ("l_ankle","l_foot"),("r_ankle","r_foot"),
            # Heel-toe span is the rigid boot/blade length itself.
            ("l_heel","l_foot"),("r_heel","r_foot")]
    for parent,child in _BONES:
        if parent not in pose_keys or child not in pose_keys or n<5:
            continue
        lens=[]
        for i in range(n):
            a=np.array(filled[i][parent][:2]); b=np.array(filled[i][child][:2])
            lens.append(float(np.linalg.norm(b-a)))
        med=float(np.median(lens))
        if med<=1.0:
            continue
        for i in range(n):
            if lens[i]>1.5*med or lens[i]<0.65*med:
                a=np.array(filled[i][parent][:2]); b=np.array(filled[i][child][:2])
                target=min(max(lens[i],0.65*med),1.5*med)
                if lens[i]>1e-6:
                    b=a+(b-a)*(target/lens[i])
                    filled[i][child]=[float(b[0]),float(b[1]),filled[i][child][2]]
    # Torso-width consistency: shoulder width and hip width are
    # rigid; a frame where either deviates >45% from its median is
    # a left/right swap or occlusion snap. Pull both points toward
    # their midpoint to the boundary, preserving centre/orientation.
    for left, right in (("l_shoulder", "r_shoulder"), ("l_hip", "r_hip")):
        if left not in pose_keys or right not in pose_keys or n < 5:
            continue
        widths = []
        for i in range(n):
            a = np.array(filled[i][left][:2]); b = np.array(filled[i][right][:2])
            widths.append(float(np.linalg.norm(b - a)))
        med = float(np.median(widths))
        if med <= 1.0:
            continue
        for i in range(n):
            if widths[i] > 1.45 * med or widths[i] < 0.55 * med:
                a = np.array(filled[i][left][:2]); b = np.array(filled[i][right][:2])
                mid = 0.5 * (a + b)
                target = min(max(widths[i], 0.55 * med), 1.45 * med)
                if widths[i] > 1e-6:
                    scale = target / widths[i]
                    a = mid + (a - mid) * scale; b = mid + (b - mid) * scale
                    filled[i][left] = [float(a[0]), float(a[1]), filled[i][left][2]]
                    filled[i][right] = [float(b[0]), float(b[1]), filled[i][right][2]]
    # Neck-length consistency: shoulder-midpoint to nose distance is
    # near-constant; a frame deviating >50% is a head snap to another
    # person / helmet edge. Pull nose toward the boundary.
    if "nose" in pose_keys and "l_shoulder" in pose_keys and "r_shoulder" in pose_keys and n >= 5:
        lens = []
        for i in range(n):
            mid = 0.5 * (np.array(filled[i]["l_shoulder"][:2]) + np.array(filled[i]["r_shoulder"][:2]))
            lens.append(float(np.linalg.norm(np.array(filled[i]["nose"][:2]) - mid)))
        med = float(np.median(lens))
        if med > 1.0:
            for i in range(n):
                if lens[i] > 1.5 * med or lens[i] < 0.5 * med:
                    mid = 0.5 * (np.array(filled[i]["l_shoulder"][:2]) + np.array(filled[i]["r_shoulder"][:2]))
                    b = np.array(filled[i]["nose"][:2])
                    target = min(max(lens[i], 0.5 * med), 1.5 * med)
                    if lens[i] > 1e-6:
                        b = mid + (b - mid) * (target / lens[i])
                        filled[i]["nose"] = [float(b[0]), float(b[1]), filled[i]["nose"][2]]
    # Torso-diagonal consistency: shoulder-to-opposite-hip diagonals
    # are near-rigid; a frame deviating >45% is a hip/shoulder snap
    # that width checks miss (both points moved together). Pull the
    # hip toward the shoulder to the boundary.
    for sh, hip in (("l_shoulder", "r_hip"), ("r_shoulder", "l_hip")):
        if sh not in pose_keys or hip not in pose_keys or n < 5:
            continue
        lens = []
        for i in range(n):
            a = np.array(filled[i][sh][:2]); b = np.array(filled[i][hip][:2])
            lens.append(float(np.linalg.norm(b - a)))
        med = float(np.median(lens))
        if med <= 1.0:
            continue
        for i in range(n):
            if lens[i] > 1.45 * med or lens[i] < 0.55 * med:
                a = np.array(filled[i][sh][:2]); b = np.array(filled[i][hip][:2])
                target = min(max(lens[i], 0.55 * med), 1.45 * med)
                if lens[i] > 1e-6:
                    b = a + (b - a) * (target / lens[i])
                    filled[i][hip] = [float(b[0]), float(b[1]), filled[i][hip][2]]
    # Torso-length consistency: shoulder-midpoint to hip-midpoint
    # distance only changes with crouch/perspective, so a frame
    # deviating >40% is both hips (or shoulders) snapping together,
    # which width/diagonal checks can miss. Translate both hips
    # along the torso axis to the boundary, preserving hip width.
    if all(k in pose_keys for k in
           ("l_shoulder", "r_shoulder", "l_hip", "r_hip")) and n >= 5:
        lens = []
        for i in range(n):
            sh = 0.5 * (np.array(filled[i]["l_shoulder"][:2])
                        + np.array(filled[i]["r_shoulder"][:2]))
            hip = 0.5 * (np.array(filled[i]["l_hip"][:2])
                         + np.array(filled[i]["r_hip"][:2]))
            lens.append(float(np.linalg.norm(hip - sh)))
        med = float(np.median(lens))
        if med > 1.0:
            for i in range(n):
                if lens[i] > 1.4 * med or lens[i] < 0.6 * med:
                    sh = 0.5 * (np.array(filled[i]["l_shoulder"][:2])
                                + np.array(filled[i]["r_shoulder"][:2]))
                    hip = 0.5 * (np.array(filled[i]["l_hip"][:2])
                                 + np.array(filled[i]["r_hip"][:2]))
                    target = min(max(lens[i], 0.6 * med), 1.4 * med)
                    if lens[i] > 1e-6:
                        delta = (sh + (hip - sh) * (target / lens[i])) - hip
                        for k in ("l_hip", "r_hip"):
                            b = np.array(filled[i][k][:2]) + delta
                            filled[i][k] = [float(b[0]), float(b[1]),
                                            filled[i][k][2]]
    # Same-side torso consistency: shoulder-to-same-side-hip length
    # is near-rigid; a frame deviating >40% is one hip snapping
    # vertically, which width checks miss and the diagonal check
    # only catches diluted. Pull the hip toward the shoulder.
    for sh, hip in (("l_shoulder", "l_hip"), ("r_shoulder", "r_hip")):
        if sh not in pose_keys or hip not in pose_keys or n < 5:
            continue
        lens = []
        for i in range(n):
            a_ = np.array(filled[i][sh][:2]); b_ = np.array(filled[i][hip][:2])
            lens.append(float(np.linalg.norm(b_ - a_)))
        med = float(np.median(lens))
        if med <= 1.0:
            continue
        for i in range(n):
            if lens[i] > 1.4 * med or lens[i] < 0.6 * med:
                a_ = np.array(filled[i][sh][:2]); b_ = np.array(filled[i][hip][:2])
                target = min(max(lens[i], 0.6 * med), 1.4 * med)
                if lens[i] > 1e-6:
                    b_ = a_ + (b_ - a_) * (target / lens[i])
                    filled[i][hip] = [float(b_[0]), float(b_[1]),
                                      filled[i][hip][2]]
    # Head-segment stretch clamp: nose-ear / eye-ear projected
    # lengths shrink legitimately in profile view, so only stretch
    # is policed (>80% over median = snap to helmet edge / another
    # head, which corrupts head-up / vision metrics). Pull the ear
    # (or eye) toward the nose to the boundary.
    # Eye segments included: eye-eye width and nose-eye lengths
    # also shrink in profile, so stretch-only policing applies;
    # a stretched eye pair is a snap to visor/helmet markings.
    for parent, child in (("nose", "l_ear"), ("nose", "r_ear"),
                          ("l_eye", "l_ear"), ("r_eye", "r_ear"),
                          ("l_eye", "r_eye"), ("nose", "l_eye"),
                          ("nose", "r_eye")):
        if parent not in pose_keys or child not in pose_keys or n < 5:
            continue
        lens = []
        for i in range(n):
            a = np.array(filled[i][parent][:2]); b = np.array(filled[i][child][:2])
            lens.append(float(np.linalg.norm(b - a)))
        med = float(np.median(lens))
        if med <= 1.0:
            continue
        for i in range(n):
            if lens[i] > 1.8 * med:
                a = np.array(filled[i][parent][:2]); b = np.array(filled[i][child][:2])
                b = a + (b - a) * (1.8 * med / lens[i])
                filled[i][child] = [float(b[0]), float(b[1]),
                                    filled[i][child][2]]
    # Ear-shoulder stretch clamp: when the whole head snaps to
    # another player, nose-ear lengths stay plausible and the neck
    # check only pulls the nose back, leaving ears stranded (which
    # corrupts head-up / vision metrics). Ear-to-same-shoulder
    # distance is near-rigid; stretch-only policing (>60% over
    # median) because head tilt legitimately shrinks it.
    for parent, child in (("l_shoulder", "l_ear"), ("r_shoulder", "r_ear")):
        if parent not in pose_keys or child not in pose_keys or n < 5:
            continue
        lens = []
        for i in range(n):
            a = np.array(filled[i][parent][:2]); b = np.array(filled[i][child][:2])
            lens.append(float(np.linalg.norm(b - a)))
        med = float(np.median(lens))
        if med <= 1.0:
            continue
        for i in range(n):
            if lens[i] > 1.6 * med:
                a = np.array(filled[i][parent][:2]); b = np.array(filled[i][child][:2])
                b = a + (b - a) * (1.6 * med / lens[i])
                filled[i][child] = [float(b[0]), float(b[1]),
                                    filled[i][child][2]]
    # Eye-shoulder stretch clamp: same whole-head snap as above.
    # Head-segment checks anchor eyes to nose/ears, but those are
    # pulled back afterwards (neck / ear-shoulder), which would
    # leave the eyes stranded at the other player. Eye-to-same-
    # shoulder distance is near-rigid; stretch-only policing
    # (>60% over median) because head tilt shrinks it legitimately.
    for parent, child in (("l_shoulder", "l_eye"), ("r_shoulder", "r_eye")):
        if parent not in pose_keys or child not in pose_keys or n < 5:
            continue
        lens = []
        for i in range(n):
            a = np.array(filled[i][parent][:2]); b = np.array(filled[i][child][:2])
            lens.append(float(np.linalg.norm(b - a)))
        med = float(np.median(lens))
        if med <= 1.0:
            continue
        for i in range(n):
            if lens[i] > 1.6 * med:
                a = np.array(filled[i][parent][:2]); b = np.array(filled[i][child][:2])
                b = a + (b - a) * (1.6 * med / lens[i])
                filled[i][child] = [float(b[0]), float(b[1]),
                                    filled[i][child][2]]
    # Whole-limb stretch clamp: shoulder-wrist / hip-ankle total
    # length cannot exceed the straight limb, but projected length
    # shrinks legitimately when the joint bends, so only stretch is
    # policed. Reference is the 85th percentile (near-straight
    # frames), not the median (bent frames would false-trigger).
    # Catches elbow+wrist (or knee+ankle) snapping together to a
    # stick / another player, which per-bone checks only half-fix.
    for parent, child in (("l_shoulder", "l_wrist"), ("r_shoulder", "r_wrist"),
                          ("l_hip", "l_ankle"), ("r_hip", "r_ankle")):
        if parent not in pose_keys or child not in pose_keys or n < 5:
            continue
        lens = []
        for i in range(n):
            a = np.array(filled[i][parent][:2]); b = np.array(filled[i][child][:2])
            lens.append(float(np.linalg.norm(b - a)))
        ref = float(np.percentile(lens, 85))
        if ref <= 1.0:
            continue
        cap = 1.3 * ref
        for i in range(n):
            if lens[i] > cap:
                a = np.array(filled[i][parent][:2]); b = np.array(filled[i][child][:2])
                b = a + (b - a) * (cap / lens[i])
                filled[i][child] = [float(b[0]), float(b[1]),
                                    filled[i][child][2]]
    # Velocity clamp: a landmark cannot teleport faster than a
    # body-scaled step per frame. Sustained fast motion (wrist in a
    # shot) gets a generous cap; torso keys are slow by anatomy.
    # Clamping toward the previous point (not deleting) preserves
    # direction while removing identity-swap jumps that survived
    # median spike rejection.
    for key in pose_keys:
        factor = 1.2 if key in WRIST_KEYS else 0.5 if key in TORSO_KEYS else 0.8
        max_step = max(15.0, factor * torso_px)
        prev = None
        for i in range(n):
            xy = np.array(filled[i][key][:2], dtype=np.float64)
            if prev is not None:
                step = xy - prev
                dist = float(np.linalg.norm(step))
                if dist > max_step:
                    xy = prev + step * (max_step / dist)
                    filled[i][key] = [float(xy[0]), float(xy[1]),
                                      filled[i][key][2]]
            prev = xy
    # Zero-phase smoothing per key (positions only; visibility kept).
    # Confidence blend: keys seen poorly get a lower cutoff (stronger
    # smoothing) so jitter from half-trusted landmarks is damped more.
    for key in pose_keys:
        xy = np.array([filled[i][key][:2] for i in range(n)],
                      dtype=np.float64)
        mean_vis = float(np.mean([filled[i][key][2] for i in range(n)])) if n else 1.0
        cutoff = _cutoff_for(key) * (0.55 + 0.45 * min(1.0, mean_vis / CONF_BLEND))
        sm = zero_phase_filter(xy, fps, cutoff)
        for i in range(n):
            filled[i][key] = [round(float(sm[i][0]), 2),
                              round(float(sm[i][1]), 2),
                              round(float(filled[i][key][2]), 3)]
    return filled


def smooth_scalar_series(values: List[Optional[float]], fps: float,
                         cutoff_hz: float = CUTOFF_TORSO_HZ
                         ) -> List[Optional[float]]:
    """Interpolate None gaps, zero-phase filter, restore None pattern
    only where the whole series is missing."""
    idx = [i for i, v in enumerate(values) if v is not None]
    if not idx:
        return list(values)
    arr = np.interp(np.arange(len(values)), idx,
                    [values[i] for i in idx]).astype(np.float64)
    sm = zero_phase_filter(arr, fps, cutoff_hz)
    return [float(v) for v in sm]


# ---------------------------------------------------------------- puck

class _KalmanCV:
    """Constant-velocity Kalman filter for 2D puck position."""

    def __init__(self, pos: np.ndarray, dt: float = 1.0):
        self.x = np.array([pos[0], pos[1], 0.0, 0.0], dtype=np.float64)
        self.P = np.diag([25.0, 25.0, 100.0, 100.0])
        self.dt = dt
        self.F = np.array([[1, 0, dt, 0], [0, 1, 0, dt],
                           [0, 0, 1, 0], [0, 0, 0, 1]], dtype=np.float64)
        self.H = np.array([[1, 0, 0, 0], [0, 1, 0, 0]], dtype=np.float64)
        q = 8.0  # process noise (px/frame^2-ish), puck accelerates hard
        self.Q = np.diag([q, q, q * 4, q * 4])
        self.R = np.diag([9.0, 9.0])

    def predict(self) -> np.ndarray:
        self.x = self.F @ self.x
        self.P = self.F @ self.P @ self.F.T + self.Q
        return self.x[:2].copy()

    def update(self, z: np.ndarray) -> np.ndarray:
        y = z - self.H @ self.x
        S = self.H @ self.P @ self.H.T + self.R
        K = self.P @ self.H.T @ np.linalg.inv(S)
        self.x = self.x + K @ y
        self.P = (np.eye(4) - K @ self.H) @ self.P
        return self.x[:2].copy()


def _torso_px(pose: Dict) -> float:
    hip = 0.5 * (np.array(pose["l_hip"][:2]) + np.array(pose["r_hip"][:2]))
    sh = 0.5 * (np.array(pose["l_shoulder"][:2])
                + np.array(pose["r_shoulder"][:2]))
    return max(16.0, float(np.linalg.norm(sh - hip)))


def _dark_blob_candidates(bgr: np.ndarray, cx: float, cy: float,
                          radius: float, torso: float
                          ) -> List[Tuple[np.ndarray, float]]:
    """Dark, roundish blobs near (cx, cy). Returns [(pos, score)]."""
    h, w = bgr.shape[:2]
    x0, x1 = max(0, int(cx - radius)), min(w, int(cx + radius))
    y0, y1 = max(0, int(cy - radius * 0.75)), min(h, int(cy + radius * 0.75))
    if x1 - x0 < 8 or y1 - y0 < 8:
        return []
    roi = bgr[y0:y1, x0:x1]
    hsv = cv2.cvtColor(roi, cv2.COLOR_BGR2HSV)
    # Black puck: low value, not strongly saturated (excludes colored
    # jerseys / boards); ice is bright so this separates well.
    mask = cv2.inRange(hsv, np.array([0, 0, 0]), np.array([180, 140, 85]))
    k = max(3, int(torso * 0.02) | 1)
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k))
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, kernel)
    mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, kernel)
    contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL,
                                   cv2.CHAIN_APPROX_SIMPLE)
    out = []
    # Puck diameter ~0.15 torso lengths; allow perspective/blur slack.
    min_area, max_area = 0.0015 * torso ** 2, 0.055 * torso ** 2
    for c in contours:
        area = cv2.contourArea(c)
        if area < max(12.0, min_area) or area > max_area:
            continue
        per = cv2.arcLength(c, True)
        if per <= 0:
            continue
        circularity = 4 * math.pi * area / (per * per)
        if circularity < 0.45:
            continue
        x, y, bw, bh = cv2.boundingRect(c)
        if bw == 0 or bh == 0 or not (0.45 <= bw / bh <= 2.2):
            continue
        m = cv2.moments(c)
        if m["m00"] == 0:
            continue
        pos = np.array([x0 + m["m10"] / m["m00"],
                        y0 + m["m01"] / m["m00"]], dtype=np.float64)
        # Puck sits at/below blade height, not up by the hands.
        if pos[1] < cy - 0.55 * torso:
            continue
        dist = float(np.linalg.norm(pos - np.array([cx, cy])))
        # Area plausibility: puck diameter ~0.15 torso lengths, so
        # expected area ~pi*(0.075*torso)^2. A big dark skate/shadow
        # blob near the blade otherwise outranks the real puck on
        # circularity alone; penalize log-area deviation.
        expected = math.pi * (0.075 * torso) ** 2
        area_pen = 0.35 * abs(math.log(max(area, 1.0) / expected))
        # A puck seen side-on is wider than tall (ellipse); a tall
        # blob is a skate boot / shin guard. Penalize only tallness
        # so legitimate wide puck ellipses keep their score.
        aspect_pen = 0.45 * math.log(bh / bw) if bh > bw else 0.0
        score = (circularity - 0.5 * dist / max(radius, 1.0)
                 - area_pen - aspect_pen)
        out.append((pos, score))
    return sorted(out, key=lambda t: -t[1])


def detect_puck_track(frames_bgr: List[np.ndarray], poses: List[Dict],
                      tracks: List[Dict]) -> Optional[Dict]:
    """Track the puck in the blade ROI. Returns None when too few
    frames have a confident detection (caller keeps the geometric
    estimate). Never raises on bad frames."""
    n = min(len(frames_bgr), len(poses), len(tracks))
    if n < 8:
        return None
    kalman: Optional[_KalmanCV] = None
    points: List[Dict] = []
    detected = 0
    misses = 0
    for i in range(n):
        torso = _torso_px(poses[i])
        heel = np.array(tracks[i]["blade_heel"][:2], dtype=np.float64)
        toe = np.array(tracks[i]["blade_toe"][:2], dtype=np.float64)
        blade_c = 0.5 * (heel + toe)
        predicted = kalman.predict() if kalman is not None else None
        # Search around the Kalman prediction once locked, else blade.
        center = predicted if (predicted is not None and misses <= 6) \
            else blade_c
        radius = max(30.0, 0.85 * torso)
        cands = _dark_blob_candidates(frames_bgr[i], center[0], center[1],
                                      radius, torso)
        best = None
        for pos, score in cands:
            gate = 0.65 * torso if predicted is not None else 1.1 * torso
            ref = predicted if predicted is not None else blade_c
            # Puck must stay near the blade; without this the Kalman
            # lock drifts onto a skate/shadow and walks away.
            if float(np.linalg.norm(pos - blade_c)) > 1.05 * torso:
                continue
            if float(np.linalg.norm(pos - ref)) <= gate:
                best = pos
                break
        if best is not None:
            if kalman is None:
                kalman = _KalmanCV(best)
                pos = best
            else:
                pos = kalman.update(best)
            detected += 1
            misses = 0
            points.append({"x": round(float(pos[0]), 2),
                           "y": round(float(pos[1]), 2),
                           "conf": 0.9, "detected": True})
        elif kalman is not None and misses < 10:
            misses += 1
            pos = predicted
            points.append({"x": round(float(pos[0]), 2),
                           "y": round(float(pos[1]), 2),
                           "conf": 0.4, "detected": False})
        else:
            kalman = None
            misses = 0
            puck = tracks[i]["puck"]
            points.append({"x": float(puck[0]), "y": float(puck[1]),
                           "conf": 0.2, "detected": False})
    rate = detected / n
    if detected < 5 or rate < 0.25:
        return None
    return {"points": points, "detected": detected, "frames": n,
            "rate": round(rate, 3)}


# ------------------------------------------------------------ shooting

def _shaft_angle_deg(track: Dict) -> float:
    """Shaft angle from vertical (0 = upright stick)."""
    top = np.array(track["stick_top"][:2], dtype=np.float64)
    heel = np.array(track["blade_heel"][:2], dtype=np.float64)
    v = heel - top
    n = float(np.linalg.norm(v))
    if n < 1e-6:
        return 0.0
    return float(math.degrees(math.acos(
        float(np.clip(v[1] / n, -1.0, 1.0)))))


def shooting_metrics(poses: List[Dict], tracks: List[Dict], fps: float,
                     handed: str = "right") -> Optional[Dict]:
    """Shooting-only metrics. Speeds are in torso-lengths/sec with an
    explicit error band: single-camera 2D speed is a reference value,
    not a radar gun."""
    n = len(poses)
    if n < 12 or not fps:
        return None
    torso = float(np.median([_torso_px(p) for p in poses])) or 100.0
    # Right-handed shooter: left hand on top, right hand is the
    # bottom (power) hand. Mirror flips handed upstream already.
    top_key, bot_key = (("l_wrist", "r_wrist") if handed == "right"
                        else ("r_wrist", "l_wrist"))
    bot = np.array([p[bot_key][:2] for p in poses], dtype=np.float64)
    top = np.array([p[top_key][:2] for p in poses], dtype=np.float64)
    hip = np.array([0.5 * (np.array(p["l_hip"][:2])
                           + np.array(p["r_hip"][:2])) for p in poses],
                   dtype=np.float64)
    bot_s = zero_phase_filter(bot, fps, CUTOFF_WRIST_HZ)
    vel_raw = np.linalg.norm(np.gradient(bot_s, axis=0), axis=1) * fps / torso
    # 3-frame rolling median: one-frame landmark snaps can otherwise
    # become the "release" and inflate peak speed. Median keeps the
    # real release plateau while rejecting isolated spikes.
    vel = np.array([np.median(vel_raw[max(0, i - 1):i + 2])
                    for i in range(len(vel_raw))])
    lo, hi = max(1, int(n * 0.08)), max(2, int(n * 0.97))
    release = lo + int(np.argmax(vel[lo:hi]))
    peak = float(vel[release])
    if peak <= 0:
        return None
    # Load start: walk back from release to where speed drops under
    # 20% of peak (max 1.5s back) — the wind-up / drag start.
    load = release
    floor = max(0, release - int(round(1.5 * fps)))
    for j in range(release, floor - 1, -1):
        load = j
        if vel[j] < 0.20 * peak:
            break
    release_ms = 1000.0 * max(1, release - load) / fps
    # Weight transfer: hip shift toward shot direction between load
    # and just after release, as a ratio of stance width at load.
    direction = np.sign(bot_s[release][0] - bot_s[load][0]) or 1.0
    after = min(n - 1, release + int(round(0.15 * fps)))
    hip_shift = float(direction * (hip[after][0] - hip[load][0]))
    stance_w = abs(float(poses[load]["l_ankle"][0]
                         - poses[load]["r_ankle"][0]))
    stance_w = max(stance_w, 0.35 * torso)
    wt_ratio = float(np.clip(hip_shift / stance_w, 0.0, 1.0))
    hip_vel = np.linalg.norm(np.gradient(
        zero_phase_filter(hip, fps, CUTOFF_TORSO_HZ), axis=0),
        axis=1) * fps / torso
    wt_vel = float(np.percentile(hip_vel[load:after + 1], 95)) \
        if after >= load else 0.0
    shaft_release = _shaft_angle_deg(tracks[release])
    shaft_load = _shaft_angle_deg(tracks[load])
    ft_end = min(n - 1, release + int(round(0.35 * fps)))
    shaft_ft = max((_shaft_angle_deg(tracks[j])
                    for j in range(release, ft_end + 1)),
                   default=shaft_release)
    # Follow-through: shaft sweep after release + bottom-hand rise.
    follow_deg = max(0.0, shaft_ft - shaft_release)
    wrist_rise = float((bot_s[release][1]
                        - np.min(bot_s[release:ft_end + 1, 1])) / torso) \
        if ft_end > release else 0.0
    # Backswing: how far the puck/bottom hand is dragged back.
    backswing = float(abs(bot_s[load][0]
                          - bot_s[max(0, load - int(round(0.1 * fps)))][0])
                      / torso)
    vis = float(np.mean([poses[j][bot_key][2]
                         for j in range(load, release + 1)]))
    # Error band widens when the bottom hand was poorly seen.
    err_pct = 15 if vis >= 0.75 else (25 if vis >= 0.5 else 40)
    return {
        "release_time_ms": round(release_ms, 0),
        "release_frame": int(release),
        "load_frame": int(load),
        "weight_transfer_ratio": round(wt_ratio, 3),
        "weight_transfer_vel_tl_s": round(wt_vel, 2),
        "shaft_angle_release_deg": round(shaft_release, 1),
        "shaft_angle_load_deg": round(shaft_load, 1),
        "follow_through_deg": round(follow_deg, 1),
        "follow_wrist_rise_tl": round(max(0.0, wrist_rise), 2),
        "peak_wrist_speed_tl_s": round(peak, 2),
        "peak_wrist_speed_err_pct": err_pct,
        "backswing_tl": round(backswing, 2),
    }


SHOOTING_LABELS = [
    ("release_time_ms", "リリース時間", "{:.0f}ms"),
    ("weight_transfer_ratio", "体重移動率", "{:.0%}"),
    ("shaft_angle_release_deg", "リリース時シャフト角", "{:.0f}°"),
    ("follow_through_deg", "フォロースルー", "{:.0f}°"),
    ("peak_wrist_speed_tl_s", "ピーク手首速度（参考）", "{:.1f} TL/s"),
]


def shooting_text(metrics: Optional[Dict]) -> str:
    """One-block Japanese summary for Embed / cues. '' when absent."""
    if not metrics:
        return ""
    parts = []
    for key, label, fmt in SHOOTING_LABELS:
        if key in metrics:
            parts.append(f"{label} {fmt.format(metrics[key])}")
    err = metrics.get("peak_wrist_speed_err_pct")
    if err:
        parts[-1] += f"（±{err}%）" if parts else ""
    return "🥅 **シュート指標** " + " / ".join(parts) if parts else ""


def reliability_grade(detection_rate: float, frame_count: int,
                      puck_rate=None, mean_visibility=None) -> Dict:
    """Human-readable confidence in this analysis.

    Score trust depends mostly on pose detection coverage and clip
    length; puck tracking only matters for stick/puck metrics, so it
    is reported but does not drag the grade down on its own.
    Returns {grade: 高|中|低, label, note}.
    """
    rate = max(0.0, min(1.0, float(detection_rate or 0.0)))
    frames = int(frame_count or 0)
    vis = None if mean_visibility is None else max(
        0.0, min(1.0, float(mean_visibility)))
    if rate >= 0.9 and frames >= 60 and (vis is None or vis >= 0.65):
        grade, note = "高", "骨格検出が安定しています"
    elif rate >= 0.7 and frames >= 30 and (vis is None or vis >= 0.45):
        grade, note = "中", "概ね信頼できます。全身が大きく映るとさらに安定します"
    else:
        grade, note = "低", "参考値です。全身が画面いっぱいに映る動画で再解析がおすすめ"
    # Score uncertainty band: poor detection / short clips widen it.
    margin = 3 if grade == "高" else 6 if grade == "中" else 12
    label = f"信頼度 {grade}（スコア±{margin}点目安）"
    if vis is not None:
        label += f"（関節信頼度 {vis:.0%}）"
    if puck_rate is not None:
        label += f"（パック追跡 {float(puck_rate):.0%}）"
    return {"grade": grade, "label": label, "note": note, "score_margin": margin}
