"""Render deliverables: overlay MP4, pro comparison MP4, score card PNG,
rule-based coaching cues (optional Gemini hook)."""
from __future__ import annotations

import json
import math
import os
import subprocess
import urllib.request
from pathlib import Path
from typing import Dict, List, Optional

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

from pipeline import B, RULES
import accuracy
import security

BONES = [("l_shoulder", "r_shoulder"), ("l_shoulder", "l_elbow"), ("l_elbow", "l_wrist"),
         ("r_shoulder", "r_elbow"), ("r_elbow", "r_wrist"), ("l_shoulder", "l_hip"),
         ("r_shoulder", "r_hip"), ("l_hip", "r_hip"), ("l_hip", "l_knee"),
         ("l_knee", "l_ankle"), ("r_hip", "r_knee"), ("r_knee", "r_ankle"),
         ("nose", "l_shoulder"), ("nose", "r_shoulder")]
CYAN = (238, 211, 34)      # BGR
ORANGE = (60, 146, 251)
GREEN = (128, 222, 74)
RED = (68, 68, 239)
WHITE = (255, 255, 255)
MAX_BYTES = 12 * 1024 * 1024


def _encode(frames: List[np.ndarray], dst: Path, fps: float) -> Path:
    """Pipe BGR frames to ffmpeg libx264 crf28; re-encode 540p if >12MB."""
    h, w = frames[0].shape[:2]

    def run(out: Path, scale_h: Optional[int], crf: int):
        vf = f"scale=-2:{scale_h},fps={fps:.0f}" if scale_h else f"fps={fps:.0f}"
        cmd = [B.find_ffmpeg(), "-y", "-f", "rawvideo", "-pix_fmt", "bgr24",
               "-s", f"{w}x{h}", "-r", f"{fps:.0f}", "-i", "-",
               "-vf", vf, "-c:v", "libx264", "-preset", "fast", "-crf", str(crf),
               "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-an", str(out)]
        proc = subprocess.Popen(cmd, stdin=subprocess.PIPE,
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for fr in frames:
            proc.stdin.write(np.ascontiguousarray(fr).tobytes())
        proc.stdin.close(); proc.wait()
        if proc.returncode != 0:
            raise RuntimeError(f"ffmpeg encode failed: {out}")

    run(dst, None, 28)
    if dst.stat().st_size > MAX_BYTES:
        small = dst.with_name(dst.stem + "_540.mp4")
        run(small, 540, 32)
        small.replace(dst)
    return dst


def _draw_skeleton(img: np.ndarray, frame: Dict, color, ox: int = 0, oy: int = 0,
                   sx: float = 1.0, sy: float = 1.0):
    pose = frame["pose_px"]
    def pt(k):
        return (int(ox + pose[k][0] * sx), int(oy + pose[k][1] * sy))
    for a, b in BONES:
        if a in pose and b in pose:
            cv2.line(img, pt(a), pt(b), color, 3, cv2.LINE_AA)
    for k in pose:
        cv2.circle(img, pt(k), 4, color, -1, cv2.LINE_AA)
    tr = frame.get("tracks_px", {})
    if "stick_top" in tr and "blade_toe" in tr:
        p1 = (int(ox + tr["stick_top"][0] * sx), int(oy + tr["stick_top"][1] * sy))
        p2 = (int(ox + tr["blade_toe"][0] * sx), int(oy + tr["blade_toe"][1] * sy))
        cv2.line(img, p1, p2, WHITE, 2, cv2.LINE_AA)
    if "puck" in tr:
        cv2.circle(img, (int(ox + tr["puck"][0] * sx), int(oy + tr["puck"][1] * sy)),
                   6, GREEN, -1, cv2.LINE_AA)


def overlay_video(result: Dict, dst: Path) -> Path:
    doc, frames = result["doc"], result["frames_bgr"]
    fps = doc["meta"]["fps"]
    out = []
    for i, bgr in enumerate(frames):
        img = bgr.copy()
        fr = doc["frames"][min(i, len(doc["frames"]) - 1)]
        _draw_skeleton(img, fr, CYAN)
        if doc["meta"].get("puck_detection_rate"):
            # Detected puck trail (last ~0.5s), fading polyline.
            trail = [doc["frames"][j]["tracks_px"]["puck"][:2]
                     for j in range(max(0, i - 14), i + 1)
                     if "puck" in doc["frames"][j].get("tracks_px", {})]
            for a, b in zip(trail, trail[1:]):
                cv2.line(img, (int(a[0]), int(a[1])),
                         (int(b[0]), int(b[1])), GREEN, 2, cv2.LINE_AA)
        head_down = fr["metrics"]["head_down"]
        label = "HEAD DOWN" if head_down else "LOOK UP"
        col = RED if head_down else GREEN
        cv2.rectangle(img, (12, 12), (190, 52), (20, 20, 20), -1)
        cv2.circle(img, (34, 32), 10, col, -1, cv2.LINE_AA)
        cv2.putText(img, label, (54, 40), cv2.FONT_HERSHEY_SIMPLEX, 0.65, col, 2, cv2.LINE_AA)
        knee = 0.5 * (fr["metrics"]["l_knee_angle"] + fr["metrics"]["r_knee_angle"])
        cv2.putText(img, f"knee {knee:.0f}deg  t={fr['t']:.1f}s", (12, img.shape[0] - 16),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.6, WHITE, 2, cv2.LINE_AA)
        out.append(img)
    return _encode(out, dst, fps)


def _read_frames(path: Path) -> List[np.ndarray]:
    cap = cv2.VideoCapture(str(path)); frames = []
    while True:
        ok, fr = cap.read()
        if not ok:
            break
        frames.append(fr)
    cap.release()
    return frames


def _fit(img: np.ndarray, tw: int, th: int) -> np.ndarray:
    h, w = img.shape[:2]
    scale = min(tw / w, th / h)
    nw, nh = max(2, int(w * scale) // 2 * 2), max(2, int(h * scale) // 2 * 2)
    resized = cv2.resize(img, (nw, nh))
    canvas = np.full((th, tw, 3), 24, dtype=np.uint8)
    y, x = (th - nh) // 2, (tw - nw) // 2
    canvas[y:y + nh, x:x + nw] = resized
    return canvas


def compare_video(result: Dict, dst: Path) -> Optional[Path]:
    """Side-by-side mine (left) vs pro (right), DTW-synced, 1280x720 canvas.
    Returns None when no pro is registered (score-only fallback)."""
    if not result.get("pro_doc") or not result.get("pro_video"):
        return None
    doc, pro = result["doc"], result["pro_doc"]
    mine_frames, pro_frames = result["frames_bgr"], _read_frames(result["pro_video"])
    amap, fps = result["dtw_map"], doc["meta"]["fps"]
    half_w, stage_h, top_h = 640, 640, 80
    mw, mh = doc["meta"]["video_width"], doc["meta"]["video_height"]
    pw, ph = pro["meta"]["video_width"], pro["meta"]["video_height"]
    out = []
    for i, bgr in enumerate(mine_frames):
        canvas = np.full((top_h + stage_h, half_w * 2, 3), 16, dtype=np.uint8)
        left = _fit(bgr, half_w, stage_h)
        # skeleton scale into fitted rect
        s = min(half_w / mw, stage_h / mh)
        ox, oy = (half_w - mw * s) / 2, (stage_h - mh * s) / 2
        _draw_skeleton(left, doc["frames"][min(i, len(doc["frames"]) - 1)], CYAN,
                       int(ox), int(oy), s, s)
        pi = amap[min(i, len(amap) - 1)]
        pimg = pro_frames[min(pi, len(pro_frames) - 1)] if pro_frames else np.zeros((ph, pw, 3), np.uint8)
        right = _fit(pimg, half_w, stage_h)
        s2 = min(half_w / pw, stage_h / ph)
        ox2, oy2 = (half_w - pw * s2) / 2, (stage_h - ph * s2) / 2
        _draw_skeleton(right, pro["frames"][min(pi, len(pro["frames"]) - 1)], ORANGE,
                       int(ox2), int(oy2), s2, s2)
        canvas[top_h:, :half_w] = left
        canvas[top_h:, half_w:] = right
        cv2.putText(canvas, "MINE", (20, 52), cv2.FONT_HERSHEY_SIMPLEX, 1.1, CYAN, 3, cv2.LINE_AA)
        cv2.putText(canvas, "PRO", (half_w + 20, 52), cv2.FONT_HERSHEY_SIMPLEX, 1.1, ORANGE, 3, cv2.LINE_AA)
        out.append(canvas)
    return _encode(out, dst, fps)


_FONT_CANDIDATES = ([os.environ["HM_FONT_PATH"]] if os.environ.get("HM_FONT_PATH") else []) + [
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/opentype/noto/NotoSerifCJK-Bold.ttc",
    "/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
]


def _font(size: int):
    for p in _FONT_CANDIDATES:
        if Path(p).exists():
            try:
                return ImageFont.truetype(p, size)
            except Exception:
                pass
    return ImageFont.load_default()


AXES = ["stance", "rom_power", "vision", "tempo_release", "stability"]
METRIC_ROWS = ["avg_knee_angle", "look_up_ratio", "weight_transfer_vel",
               "top_hand_extension", "quick_release_ms", "release_head_up_ratio",
               "dribble_hz", "puck_zone_width"]


def _fit_font(draw: ImageDraw.ImageDraw, text: str, max_width: int,
              start_size: int, min_size: int = 12):
    """Largest font (<= start_size) whose rendered text fits max_width."""
    size = start_size
    while size > min_size and draw.textlength(text, font=_font(size)) > max_width:
        size -= 2
    return _font(size)


def _badge(draw: ImageDraw.ImageDraw, x: int, y: int, text: str,
           fg, max_width: int, size: int = 24) -> None:
    """Dark pill label so text stays readable over video frames."""
    font = _fit_font(draw, text, max_width - 24, size)
    w = int(draw.textlength(text, font=font)) + 24
    h = size + 16
    draw.rounded_rectangle([x, y, x + w, y + h], radius=h // 2,
                           fill=(10, 14, 22))
    draw.text((x + w // 2, y + h // 2), text, font=font, fill=fg,
              anchor="mm")


def _fmt_metric(key: str, v: float) -> str:
    info = RULES["metric_labels"].get(key, {})
    if info.get("is_ratio"):
        return f"{v * 100:.0f}%"
    return f"{v:.2f}{info.get('unit', '')}" if abs(v) < 10 else f"{v:.0f}{info.get('unit', '')}"


def score_card(result: Dict, dst: Path, best: Optional[Dict] = None) -> Path:
    doc, pro = result["doc"], result["pro_doc"]
    W, H = 1200, 675
    img = Image.new("RGB", (W, H), (13, 18, 28))
    d = ImageDraw.Draw(img)
    cyan, orange, gray, white = (34, 211, 238), (251, 146, 60), (148, 163, 184), (241, 245, 249)
    panel_fill, panel_edge = (17, 24, 39), (38, 50, 70)
    tech_label = RULES["techniques"][doc["meta"]["technique"]]["label"]
    genre_label = doc["meta"].get("genre_label", "")
    title = (f"HockeyMotion  {genre_label} / {tech_label}" if genre_label
             else f"HockeyMotion  {tech_label}")
    # Shrink the title instead of letting it run into the metric panel.
    d.text((48, 28), title, font=_fit_font(d, title, 760, 38), fill=white)
    d.text((1152, 34), "自分 / プロ" if pro else "自分のみ（プロ未登録）",
           font=_font(22), fill=gray, anchor="ra")

    # Three panels: overall gauge / radar / metric table.
    for x0, x1 in ((36, 324), (348, 828), (852, 1164)):
        d.rounded_rectangle([x0, 96, x1, 639], radius=18,
                            fill=panel_fill, outline=panel_edge, width=2)

    overall = doc["scores"]["overall"]
    pro_overall = pro["scores"]["overall"] if pro else None
    d.text((180, 118), "総合スコア", font=_font(24), fill=gray, anchor="ma")
    d.ellipse([75, 158, 285, 368], outline=(51, 65, 85), width=14)
    d.arc([75, 158, 285, 368], start=-90, end=-90 + 360 * overall / 100,
          fill=cyan, width=14)
    d.text((180, 248), str(overall), font=_font(80), fill=white, anchor="mm")
    d.text((180, 308), "/ 100", font=_font(26), fill=gray, anchor="mm")
    pro_line = (f"プロ {pro_overall} 点（差 {overall - pro_overall:+d}）"
                if pro else "プロ未登録のため単体解析")
    d.text((180, 392), pro_line, font=_fit_font(d, pro_line, 264, 26),
           fill=orange, anchor="ma")
    y = 436
    if best:
        best_line = (f"自己ベスト {best['overall']} 点"
                     f"（差 {overall - best['overall']:+d}）")
        d.text((180, y), best_line, font=_fit_font(d, best_line, 264, 26),
               fill=cyan, anchor="ma")
        y += 44
    head_line = f"ヘッドアップ率 {doc['summary']['look_up_ratio'] * 100:.0f}%" + (
        f"（プロ {pro['summary']['look_up_ratio'] * 100:.0f}%）" if pro else "")
    d.text((180, y), head_line,
           font=_fit_font(d, head_line, 264, 24),
           fill=white, anchor="ma")
    weakest = min(AXES, key=lambda a: doc["scores"]["axes"][a])
    weak_label = ["姿勢・膝", "可動・移動", "視野", "テンポ", "安定性"][AXES.index(weakest)]
    d.text((180, 580), f"最弱: {weak_label} {doc['scores']['axes'][weakest]}点",
           font=_font(24), fill=(251, 191, 36), anchor="ma")

    # Radar: axis name + score on one line, placed radially outside the
    # polygon so labels never sit on the lines or each other.
    d.text((588, 118), "5軸スコア", font=_font(24), fill=gray, anchor="ma")
    cx, cy, r = 588, 368, 128
    labels = ["姿勢・膝", "可動・移動", "視野", "テンポ", "安定性"]
    def pt(i, v):
        ang = -math.pi / 2 + i * 2 * math.pi / 5
        return (cx + math.cos(ang) * r * v, cy + math.sin(ang) * r * v)
    for level in (0.25, 0.5, 0.75, 1.0):
        d.line([pt(i, level) for i in range(5)] + [pt(0, level)],
               fill=(51, 65, 85), width=2)
    for i in range(5):
        d.line([pt(i, 0), pt(i, 1.0)], fill=(38, 50, 70), width=1)
    radar_series = ([(pro["scores"]["axes"], orange)] if pro else []) + \
        [(doc["scores"]["axes"], cyan)]
    for axes, col in radar_series:
        pts = [pt(i, max(0.05, axes[a] / 100)) for i, a in enumerate(AXES)]
        d.polygon(pts, outline=col, width=4)
        for x, yv in pts:
            d.ellipse([x - 4, yv - 4, x + 4, yv + 4], fill=col)
    for i, lab in enumerate(labels):
        # Name over score, stacked around a point outside the polygon:
        # short lines keep side labels inside the panel and off vertices.
        x, yv = pt(i, 1.30)
        d.text((x, yv - 15), lab, font=_fit_font(d, lab, 150, 23),
               fill=gray, anchor="mm")
        d.text((x, yv + 15), str(doc["scores"]["axes"][AXES[i]]),
               font=_font(23), fill=cyan, anchor="mm")
    # Legend under the radar.
    legend = [(500, cyan, "自分")] + ([(620, orange, "プロ")] if pro else [])
    for lx, col, name in legend:
        d.line([lx, 592, lx + 36, 592], fill=col, width=5)
        d.text((lx + 46, 592), name, font=_font(22), fill=white, anchor="lm")

    # Metric table with row dividers.
    x0 = 880
    shooting = doc.get("shooting")
    if not shooting:
        d.text((x0, 118), "指標（自分 / プロ）" if pro else "指標（自分）",
               font=_font(24), fill=white)
    if shooting:
        rows = [(label, fmt.format(shooting[key]) +
                 (f" (±{shooting['peak_wrist_speed_err_pct']}%)"
                  if key == "peak_wrist_speed_tl_s" else ""))
                for key, label, fmt in accuracy.SHOOTING_LABELS
                if key in shooting]
        rows.append(("ヘッドアップ率",
                     f"{doc['summary']['look_up_ratio'] * 100:.0f}%"))
        rows.append(("平均膝角", f"{doc['summary']['avg_knee_angle']:.0f}°"))
        d.text((x0, 118), "シュート指標", font=_font(24), fill=white)
    else:
        rows = [(RULES["metric_labels"].get(key, {}).get("label", key),
                 _fmt_metric(key, doc['summary'][key]) + (
                     f" / {_fmt_metric(key, pro['summary'][key])}"
                     if pro else ""))
                for key in METRIC_ROWS]
    for j, (lab, value) in enumerate(rows):
        y = 158 + j * 59
        if j:
            d.line([x0, y - 8, 1136, y - 8], fill=(30, 41, 59), width=1)
        d.text((x0, y), lab, font=_fit_font(d, lab, 256, 21), fill=gray)
        d.text((x0, y + 26), value, font=_fit_font(d, value, 256, 24),
               fill=white)
    img.save(dst)
    return dst

def coaching_cues(result: Dict, best: Optional[Dict] = None) -> str:
    """Number-first rule-based cues. Uses Gemini only if GEMINI_API_KEY set."""
    doc, pro = result["doc"], result["pro_doc"]
    genre_label = doc["meta"].get("genre_label", "")
    tech_label = RULES['techniques'][doc['meta']['technique']]['label']
    if pro:
        lines = [f"**{genre_label + ' / ' if genre_label else ''}"
                 f"{tech_label} "
                 f"{doc['scores']['overall']}/100**（プロ {pro['scores']['overall']}、"
                 f"差 {doc['scores']['overall'] - pro['scores']['overall']:+d}）"]
    else:
        lines = [f"**{genre_label + ' / ' if genre_label else ''}"
                 f"{tech_label} {doc['scores']['overall']}/100**"
                 "（このジャンルはプロ未登録のため単体解析です。"
                 "プロ比較動画は省略し、スコアのみ表示します）"]
    conf = doc["meta"].get("classify_confidence")
    if conf is not None and conf < 0.7:
        lines.append(f"⚠️ 種目自動判定の確信度 {conf:.0%}（低め）。"
                     "違う種目ならジャンルを指定して再解析してください。")
    elif conf is not None and conf < 1.0:
        lines.append(f"種目自動判定の確信度 {conf:.0%}")
    if best:
        lines.append(f"自己ベスト {best['overall']} 点との差 "
                     f"{doc['scores']['overall'] - best['overall']:+d} 点")
    if pro:
        lines.append(f"ヘッドアップ率 {doc['summary']['look_up_ratio'] * 100:.0f}%"
                     f"（プロ {pro['summary']['look_up_ratio'] * 100:.0f}%） / "
                     f"平均膝角 {doc['summary']['avg_knee_angle']:.0f}°"
                     f"（プロ {pro['summary']['avg_knee_angle']:.0f}°）")
    else:
        lines.append(f"ヘッドアップ率 {doc['summary']['look_up_ratio'] * 100:.0f}% / "
                     f"平均膝角 {doc['summary']['avg_knee_angle']:.0f}°")
    shoot_line = accuracy.shooting_text(doc.get("shooting"))
    if shoot_line:
        lines.append(shoot_line)
    warns = [x for x in result.get("diffs", []) if x["severity"] in ("warn", "bad") and x["message"]]
    goods = [x for x in result.get("diffs", []) if x["severity"] == "good"]
    if warns:
        lines.append("**次の1本で意識するキュー**")
        for x in warns[:2]:
            lines.append(f"- {x['message']}")
    elif pro:
        lines.append("プロ比で大きな崩れなし。この形を再現する回数を増やす段階。")
    else:
        lines.append("下の「今週直す1点」を意識して、同じ動きをもう1本撮ると"
                     "自分の前回と比較できます。")
    if goods:
        lines.append("プロ水準: " + "、".join(x["label"] for x in goods[:3]))
    text = "\n".join(lines)
    if not pro:
        return text  # Gemini cue prompt assumes a pro template
    gemini = _gemini_cues(doc, pro, result.get("diffs", []))
    return gemini or text


def _gemini_cues(doc: Dict, pro: Dict, diffs: List[Dict]) -> Optional[str]:
    key = os.environ.get("GEMINI_API_KEY")
    if not key:
        return None
    model = security.safe_model_name(os.environ.get("GEMINI_MODEL"))
    prompt = ("ホッケー動作解析の数値です。数字中心で、次の1本で意識する具体的なキューを2つ、"
              "日本語で短く。\n" + json.dumps(
                  {"mine_scores": doc["scores"], "mine_summary": doc["summary"],
                   "pro_scores": pro["scores"], "pro_summary": pro["summary"],
                   "diffs": diffs}, ensure_ascii=False))
    try:
        req = urllib.request.Request(
            f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
            data=json.dumps({"contents": [{"parts": [{"text": prompt}]}]}).encode(),
            headers={"Content-Type": "application/json", "x-goog-api-key": key})
        with urllib.request.urlopen(req, timeout=60) as resp:
            data = json.loads(resp.read())
        return data["candidates"][0]["content"]["parts"][0]["text"].strip()
    except Exception:
        return None


def keyframe_sheet(result: Dict, dst: Path) -> Path:
    """Mine (top) vs pro (bottom, DTW-matched) at up to 3 key moments.
    Mine-only single row when no pro is registered."""
    doc, pro = result["doc"], result.get("pro_doc")
    mine_frames = result["frames_bgr"]
    pro_frames = _read_frames(result["pro_video"]) if pro else []
    amap = result["dtw_map"]
    events = [e for e in doc.get("events", []) if isinstance(e.get("frame"), int)]
    picks = []
    for e in events:
        if all(abs(e["frame"] - p[0]) > 10 for p in picks):
            picks.append((e["frame"], e.get("label", "")))
        if len(picks) == 3:
            break
    if len(picks) < 3:  # fall back to 25/50/75% moments
        n = len(doc["frames"])
        for frac, lab in ((0.25, "序盤"), (0.5, "中盤"), (0.75, "終盤")):
            f = int(n * frac)
            if all(abs(f - p[0]) > 10 for p in picks):
                picks.append((f, lab))
            if len(picks) == 3:
                break
    picks = sorted(picks[:3])
    if pro:
        # 4th column: the moment mine diverges most from the pro.
        try:
            import pipeline as _pl
            wf = _pl.worst_frame(doc, pro, amap)
            if all(abs(wf - p[0]) > 10 for p in picks):
                picks.append((wf, "⚠️ 要改善（最大ズレ）"))
        except Exception:
            pass
    # 260px rows keep 16:9 clips from drowning in letterbox bars.
    cell_w, cell_h, label_h = 420, 260, 54
    rows = 2 if pro else 1  # pro unregistered: mine-only sheet
    W, H = cell_w * len(picks), label_h + cell_h * rows
    canvas = np.full((H, W, 3), 16, dtype=np.uint8)
    mw, mh = doc["meta"]["video_width"], doc["meta"]["video_height"]
    pw = pro["meta"]["video_width"] if pro else mw
    ph = pro["meta"]["video_height"] if pro else mh
    for col, (fi, _lab) in enumerate(picks):
        fi = min(fi, len(mine_frames) - 1, len(doc["frames"]) - 1)
        cell = _fit(mine_frames[fi], cell_w, cell_h)
        s = min(cell_w / mw, cell_h / mh)
        _draw_skeleton(cell, doc["frames"][fi], CYAN,
                       int((cell_w - mw * s) / 2), int((cell_h - mh * s) / 2), s, s)
        canvas[label_h:label_h + cell_h, col * cell_w:(col + 1) * cell_w] = cell
        if not pro:
            continue
        pi = amap[min(fi, len(amap) - 1)]
        pi = min(pi, len(pro["frames"]) - 1)
        pimg = pro_frames[min(pi, len(pro_frames) - 1)] if pro_frames \
            else np.zeros((ph, pw, 3), np.uint8)
        cell2 = _fit(pimg, cell_w, cell_h)
        s2 = min(cell_w / pw, cell_h / ph)
        _draw_skeleton(cell2, pro["frames"][pi], ORANGE,
                       int((cell_w - pw * s2) / 2), int((cell_h - ph * s2) / 2), s2, s2)
        canvas[label_h + cell_h:, col * cell_w:(col + 1) * cell_w] = cell2
    img = Image.fromarray(cv2.cvtColor(canvas, cv2.COLOR_BGR2RGB))
    d = ImageDraw.Draw(img)
    # Event-name badge per column (numbered, with clip time), plus
    # MINE/PRO badges that stay readable over bright ice.
    for col, (fi, lab) in enumerate(picks):
        t = doc["frames"][min(fi, len(doc["frames"]) - 1)]["t"]
        _badge(d, col * cell_w + 10, 8,
               f"{col + 1}. {lab or 'キーフレーム'}  t={t:.1f}s",
               (241, 245, 249), cell_w - 20, size=25)
    _badge(d, 10, label_h + 8, "MINE 自分", (34, 211, 238), 200, size=23)
    if pro:
        _badge(d, 10, label_h + cell_h + 8, "PRO お手本", (251, 146, 60),
               220, size=23)
    # Column / row separators.
    for col in range(1, len(picks)):
        d.line([col * cell_w, 0, col * cell_w, H], fill=(51, 65, 85), width=2)
    if pro:
        d.line([0, label_h + cell_h, W, label_h + cell_h],
               fill=(51, 65, 85), width=2)
    img.save(dst)
    return dst
