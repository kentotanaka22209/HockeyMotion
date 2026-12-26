"""Serverless job runner: one Discord command per process (GitHub Actions).

Flow: Cloudflare Worker receives the slash command, defers, and dispatches
.github/workflows/analyze.yml with the command payload as workflow inputs.
This script downloads the video, runs pipeline/render (or Gemini for
/iq /match), creates a thread, posts the deliverables, and edits the
original deferred message to a completion note.

Inputs come from JOB_* environment variables (set by the workflow from
workflow_dispatch inputs) or CLI flags for local testing:

  python run_job.py --command analyze --video-file sample.mp4 --dry-run
  python run_job.py --command iq --youtube-url https://... --dry-run

Secrets (env only, never CLI): DISCORD_TOKEN, GEMINI_API_KEY (optional).
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import tempfile
from pathlib import Path
from typing import Dict, List, Optional

import requests

sys.path.insert(0, str(Path(__file__).resolve().parent))

API = "https://discord.com/api/v10"
CHUNK = 1900
GROWTH_CHANNEL_ID = os.environ.get("GROWTH_CHANNEL_ID", "1585889371859722421")
COLOR_BLUE, COLOR_GREEN, COLOR_AMBER, COLOR_RED = 0x38BDF8, 0x34D399, 0xF59E0B, 0xEF4444


def _auth_header() -> Dict[str, str]:
    token = os.environ.get("DISCORD_TOKEN", "").strip()
    if not token:
        raise RuntimeError("DISCORD_TOKEN env is required")
    if not token.lower().startswith("bot "):
        token = f"Bot {token}"
    return {"Authorization": token}


def _request(method: str, url: str, **kw) -> requests.Response:
    headers = {**_auth_header(), **kw.pop("headers", {})}
    for attempt in range(3):
        resp = requests.request(method, url, headers=headers, timeout=120, **kw)
        if resp.status_code == 429 and attempt < 2:
            import time
            time.sleep(float(resp.json().get("retry_after", 2)) + 0.5)
            continue
        return resp
    return resp


def create_thread(channel_id: str, name: str) -> str:
    """Create a public thread in the channel; fall back to the channel
    itself (e.g. command was run inside a thread already)."""
    resp = _request("POST", f"{API}/channels/{channel_id}/threads",
                    json={"name": name[:100], "type": 11,
                          "auto_archive_duration": 1440})
    if resp.ok:
        return resp.json()["id"]
    print(f"thread create failed ({resp.status_code}), posting to channel",
          file=sys.stderr)
    return channel_id


def post_message(channel_id: str, content: str,
                 files: Optional[List[Path]] = None,
                 embeds: Optional[List[Dict]] = None,
                 components: Optional[List[Dict]] = None) -> Dict:
    if files:
        payload = {"content": content[:2000], "allowed_mentions": {"parse": []}}
        if embeds:
            payload["embeds"] = embeds
        if components:
            payload["components"] = components
        multipart = {f"files[{i}]": (p.name, p.read_bytes())
                     for i, p in enumerate(files)}
        resp = _request("POST", f"{API}/channels/{channel_id}/messages",
                        data={"payload_json": json.dumps(payload)},
                        files=multipart)
    else:
        body = {"content": content[:2000], "allowed_mentions": {"parse": []}}
        if embeds:
            body["embeds"] = embeds
        if components:
            body["components"] = components
        resp = _request("POST", f"{API}/channels/{channel_id}/messages", json=body)
    if not resp.ok:
        raise RuntimeError(f"Discord post failed {resp.status_code}: {resp.text[:300]}")
    return resp.json()


def post_long(channel_id: str, text: str):
    for i in range(0, max(len(text), 1), CHUNK):
        post_message(channel_id, text[i:i + CHUNK])


def edit_original(application_id: str, interaction_token: str, content: str,
                  channel_id: str = ""):
    """Edit deferred response; on expired token (401/404) post to the
    channel with the Bot token instead (interaction_notify)."""
    from interaction_notify import edit_original as _edit
    _edit(application_id, interaction_token, content, channel_id)


def score_band_color(overall: int, is_pb: bool = False) -> int:
    if is_pb or overall >= 85:
        return COLOR_GREEN
    if overall >= 70:
        return COLOR_BLUE
    if overall >= 50:
        return COLOR_AMBER
    return COLOR_RED


GENRE_LABELS = {"auto": "自動", "skate": "スケート",
                "handling": "ハンドリング",
                "skate_handling": "スケート+ハンドリング",
                "shooting": "シュート", "passing": "パス"}


TIER_LABELS = {"standard": "通常版", "pro": "上位版（Colab GPU・RTMPose）"}
PRO_TIER_NOTE = ("🚀 上位版（Colab GPU・RTMPose）で解析しました。"
                 "骨格の取り方が通常版（MediaPipe）と違うため、"
                 "スコアは通常版と直接比較できない場合があります。")


def tier_label(result: Dict) -> str:
    return TIER_LABELS.get(result.get("tier") or "standard", "通常版")


def capture_memo(result: Dict) -> str:
    """撮影条件メモ: tier / detection rate / clip length / genre / hand."""
    parts = [tier_label(result),
             f"検出率 {result['detection_rate']:.0%}"
             f"（{result['detected']}/{result['frame_count']}フレーム）"]
    rel = result.get("reliability") or {}
    if rel.get("label"):
        parts.append(rel["label"])
    if result.get("duration_sec"):
        parts.append(f"尺 約{result['duration_sec']:.1f}秒")
    genre = result.get("genre") or "auto"
    parts.append(f"ジャンル {GENRE_LABELS.get(genre, genre)}")
    if result.get("hand"):
        parts.append("左利き" if result["hand"] == "left" else "右利き")
    if result.get("mirror"):
        parts.append("L/R反転")
    if result.get("pro_label"):
        parts.append(f"比較対象 {result['pro_label']}")
    elif result.get("pro_available") is False:
        parts.append("比較対象なし（単体解析）")
    hint=classify_hint(result)
    if hint: parts.append(hint)
    return "・".join(parts)


TECHNIQUE_LABELS={"forward_stride":"フォワードストライド","crossover":"クロスオーバー",
 "stickhandling":"スティックハンドリング","wrist_shot":"リストショット",
 "slap_shot":"スラップショット","sweep_pass":"スイープパス"}

def classify_hint(result: Dict) -> str:
    """When auto-classification is ambiguous, tell the user the
    runner-up and how to pin the genre instead of silently scoring
    against a possibly wrong pro."""
    conf=result.get("classify_confidence")
    runner=result.get("classify_runner_up")
    if conf is None or conf>=0.65 or not runner: return ""
    label=TECHNIQUE_LABELS.get(runner,runner)
    return (f"⚠️ 種目判定が曖昧（確信度{conf:.0%}、次点:{label}）。"
            "違う場合はジャンルを指定して再解析")


def result_embed(overall: int, is_pb: bool, prev_best, cues: str,
                 top_fix: str, capture: str = "",
                 shooting: str = "", tier: str = "") -> Dict:
    if prev_best is None:
        best_text = "初記録"
    else:
        delta = overall - prev_best
        best_text = f"{prev_best}点（{delta:+d}）"
    return {
        "title": f"{'🏆 自己ベスト更新！' if is_pb else '🏒 解析完了'} "
                 f"{overall}/100",
        "description": cues[:4000],
        "color": score_band_color(overall, is_pb),
        "fields": [
            {"name": "今回", "value": f"**{overall}点**", "inline": True},
            {"name": "自己ベスト比", "value": best_text, "inline": True},
            {"name": "最優先改善", "value": top_fix[:200], "inline": True},
        ] + ([{"name": "解析版", "value": tier[:100],
               "inline": True}] if tier else [])
        + ([{"name": "🥅 シュート指標", "value": shooting[:500],
               "inline": False}] if shooting else [])
        + ([{"name": "📷 撮影条件", "value": capture[:200],
             "inline": False}] if capture else []),
    }


FIRST_TIME_GUIDE = (
    "🌱 **はじめての解析ですね。3ステップで使い方**\n"
    "1. 結果の骨格動画とスコアカードで、今のフォームを確認\n"
    "2. 「今週直す1点」のドリルを意識して、もう1本撮って `/analyze`\n"
    "3. `/mystats` で推移、`/pro` でお手本、`/quiz` で戦術IQを確認"
    "（ランキング掲載のON/OFFと記録削除も `/mystats` から）")


def is_first_user(entries, user_id: str) -> bool:
    """True when this user has no prior analysis record."""
    return bool(user_id) and not any(
        e.get("user_id") == user_id for e in entries)


def source_from_args(args) -> Dict:
    """Original clip inputs, for the 🔁 retry button (failed_jobs)."""
    return {"video_url": args.video_url or "",
            "filename": safe_name(args.filename or "video.mp4"),
            "youtube_url": args.youtube_url or "",
            "drill": args.drill or "", "start": args.start or "",
            "end": args.end or "", "focus": args.focus or "",
            "hand": getattr(args, "hand", "") or "",
            "pro_mode": getattr(args, "pro_mode", "") or "auto",
            "pro_template": getattr(args, "pro_template", "") or "",
            "pro_video_url": getattr(args, "pro_video_url", "") or "",
            "pro_filename": safe_name(
                getattr(args, "pro_filename", "") or "pro.mp4"),
            "tier": "pro" if getattr(args, "tier", "") == "pro"
                    else "standard",
            "mirror": bool(getattr(args, "mirror", False))}


def retry_components(entry_id: str, user_id: str = "") -> List[Dict]:
    ref = entry_id + (f":{user_id}" if user_id else "")
    return [{"type": 1, "components": [
        {"type": 2, "style": 1, "label": "🔁 再試行",
         "custom_id": f"result:retry:{ref}"}]}]


def failed_jobs_path(args, out: Path) -> Path:
    import failed_jobs
    env_path = os.environ.get("FAILED_JOBS_PATH")
    if env_path:
        return Path(env_path)
    return out / "failed_jobs.json" if args.dry_run else failed_jobs.DEFAULT_PATH


def low_detection_result(exc, filename: str, source: Optional[Dict] = None,
                         user_id: str = "") -> Dict:
    """Gate result: no score, shooting tips instead (not saved to history)."""
    embed = {
        "title": "📷 骨格を十分に検出できませんでした",
        "description": (
            f"検出率 {exc.rate:.0%}（{exc.detected}/{exc.total}フレーム）で、"
            "採点できる水準（40%以上）に届きませんでした。"
            "全身が映っていない、遠すぎる、暗い、他の選手と重なっている、"
            "などの可能性があります。\n\n"
            "**撮影のコツ**\n"
            "- 頭からスケートまで全身が入る距離で撮る\n"
            "- 選手が画面の1/3〜1/2くらいの大きさになる位置\n"
            "- 明るい場所で、逆光を避ける\n"
            "- 対象の選手が他の人と重ならない時間帯を切り取る\n"
            "- `/analyze` の focus（左/中央/右）で対象を指定する"
            + ("\n\n同じ動画でもう一度試す場合は下の再試行ボタン"
               "（focusを変える場合は `/analyze` で再指定）" if source else "")),
        "color": COLOR_AMBER,
    }
    import failed_jobs
    failed = (failed_jobs.make_entry("analyze", source, user_id or None)
              if failed_jobs.has_source(source) else None)
    return {"text": "", "embeds": [embed],
            "components": retry_components(failed["id"], user_id) if failed else None,
            "files": [], "_failed": failed,
            "thread_name": f"解析 {filename}",
            "summary": {"gated": True, "detected": exc.detected,
                        "frames": exc.total,
                        "detection_rate": round(exc.rate, 3)}}



def download(url: str, dst: Path) -> Path:
    import security
    return security.download_capped(url, dst)  # CDN-only + size cap


def safe_name(filename: str) -> str:
    name = Path(filename or "video.mp4").name
    name = re.sub(r"[^\w.\-]", "_", name).lstrip(".") or "video"
    if "." not in name:
        name += ".mp4"
    stem, dot, ext = name.rpartition(".")
    return stem[:60] + dot + ext[:10]


def _float_or_none(v) -> Optional[float]:
    if v in (None, ""):
        return None
    return float(v)


TECH_LABELS = {"forward_stride": "フォワードストライド",
               "crossover": "クロスオーバー",
               "stickhandling": "スティックハンドリング",
               "wrist_shot": "リストショット",
               "slap_shot": "スラップショット",
               "sweep_pass": "スイープパス"}


def pro_templates_for(technique: str) -> List[Dict]:
    """Manifest templates of the same technique (for the result
    比較対象を変更 select). Includes admin-added custom templates;
    external-URL-only ones fall back to auto in the pipeline."""
    try:
        import pipeline
        return [t for t in pipeline.load_manifest()
                if t.get("technique") == technique]
    except Exception:
        return []


def result_components(entry_id: str, technique: str, overall: int,
                      user_id: str = "",
                      templates: Optional[List[Dict]] = None) -> List[Dict]:
    ref = f"{entry_id}:{technique}:{overall}"
    if user_id:
        ref += f":{user_id}"  # owner check in Worker
    rows = [{"type": 1, "components": [
        {"type": 2, "style": 1, "label": "📩 DMに送る",
         "custom_id": f"result:dm:{ref}"},
        {"type": 2, "style": 2, "label": "🌐 全体に共有",
         "custom_id": f"result:share:{ref}"},
        {"type": 2, "style": 2, "label": "🔁 L/R反転で再解析",
         "custom_id": f"result:mirror:{ref}"},
        {"type": 2, "style": 2, "label": "📊 成長グラフ",
         "custom_id": f"result:graph:{ref}"},
    ]}]
    # 比較対象を変更: re-analyze the same clip against another pro
    # (auto / same-technique template / custom guidance).
    if templates is None:
        templates = pro_templates_for(technique)
    options = [{"label": "🤖 自動で選ぶ（種目デフォルト）", "value": "auto"}]
    for t in templates[:23]:
        label = f"🎬 {t.get('title') or t['id']}"
        if t.get("video_url"):
            label += "（外部URL）"
        options.append({"label": label[:100],
                        "value": f"template:{t['id']}"[:100]})
    options.append({"label": "📤 自前プロ動画と比較する…", "value": "custom"})
    pro_ref = entry_id + (f":{user_id}" if user_id else "")
    rows.append({"type": 1, "components": [{
        "type": 3, "custom_id": f"result:pro:{pro_ref}",
        "placeholder": "🎬 比較対象を変更（同じ動画で再比較）",
        "options": options}]})
    rows.append({"type": 1, "components": [
        {"type": 2, "style": 2, "label": "📤 自前プロと比較",
         "custom_id": f"result:pro-custom:{pro_ref}"}]})
    return rows


def job_analyze(args, work: Path, out: Path) -> Dict:
    import pipeline
    import render

    if args.video_file:
        src = Path(args.video_file)
    elif args.video_url:
        src = download(args.video_url, work / safe_name(args.filename))
    else:
        raise ValueError("video_url / video_file がありません")
    import security
    security.check_duration(src)  # >60s rejected with guidance
    pro_src = None
    if getattr(args, "pro_video_file", ""):
        pro_src = Path(args.pro_video_file)
    elif getattr(args, "pro_video_url", ""):
        pro_src = download(args.pro_video_url,
                           work / safe_name(args.pro_filename or "pro.mp4"))
    if pro_src is not None:
        security.check_duration(pro_src)
    mirror = bool(getattr(args, "mirror", False))
    try:
        result = pipeline.analyze_video(
            src, work / "pipeline",
            args.drill or None,
            _float_or_none(args.start) or 0.0, _float_or_none(args.end),
            args.focus or "center", safe_name(args.filename or src.name),
            mirror=mirror, hand=getattr(args, "hand", "") or None,
            pro_mode=getattr(args, "pro_mode", "") or "auto",
            pro_template=getattr(args, "pro_template", "") or None,
            pro_video_path=pro_src,
            tier=getattr(args, "tier", "") or "standard",
            colab_video_url=args.video_url or None)
    except pipeline.LowDetectionError as exc:
        return low_detection_result(
            exc, safe_name(args.filename or src.name),
            source=source_from_args(args),
            user_id=getattr(args, "user_id", "") or "")
    # History: bot/data/history.json, committed back by the workflow.
    import drills
    import history as hist
    hist_path = Path(os.environ.get("HISTORY_PATH") or
                     (out / "history.json" if args.dry_run else hist.DEFAULT_PATH))
    entries = hist.load(hist_path if not args.dry_run or os.environ.get("HISTORY_PATH")
                        else hist.DEFAULT_PATH)
    prev_best = hist.best(entries, result["technique"],
                          getattr(args, "user_id", "") or None)
    best = {"overall": prev_best["overall"]} if prev_best else None
    overlay = render.overlay_video(result, out / "overlay.mp4")
    compare = render.compare_video(result, out / "compare.mp4")
    card = render.score_card(result, out / "score.png", best)
    keyframes = render.keyframe_sheet(result, out / "keyframes.png")
    cues = render.coaching_cues(result, best) + "\n\n" + drills.drill_text(result["doc"])
    if result.get("tier") == "pro":
        cues += f"\n\n{PRO_TIER_NOTE}"
    if result.get("tier_fallback"):
        cues += f"\n\n⚠️ {result['tier_fallback']}。"
    if result.get("pro_fallback"):
        cues += f"\n\n⚠️ {result['pro_fallback']}。"
    elif result.get("pro_label"):
        cues += f"\n\n🎬 比較対象: {result['pro_label']}"
    if is_first_user(entries, getattr(args, "user_id", "") or ""):
        cues += "\n\n" + FIRST_TIME_GUIDE
    doc_json = out / "analysis.hymotion.json"
    doc_json.write_text(json.dumps(result["doc"], ensure_ascii=False),
                        encoding="utf-8")
    overall = result["doc"]["scores"]["overall"]
    is_pb = prev_best is not None and overall > prev_best["overall"]
    axis = drills.weakest_axis(result["doc"])
    top_fix = (f"{drills.AXIS_LABELS[axis]}"
               f"（{result['doc']['scores']['axes'][axis]}点）")
    import accuracy
    shoot_text = accuracy.shooting_text(result.get("shooting"))
    embed = result_embed(overall, is_pb,
                         prev_best["overall"] if prev_best else None,
                         cues, top_fix, capture=capture_memo(result),
                         shooting=shoot_text.replace(
                             "🥅 **シュート指標** ", ""),
                         tier=tier_label(result))
    source = None
    if args.video_url:
        source = {"video_url": args.video_url,
                  "filename": safe_name(args.filename or src.name),
                  "drill": args.drill or result.get("genre") or "",
                  "focus": args.focus or "center",
                  "start": args.start or "", "end": args.end or "",
                  "mirror": mirror, "hand": getattr(args, "hand", "") or "",
                  "pro_mode": result.get("pro_mode") or "auto",
                  "pro_template": result.get("pro_template") or "",
                  "pro_video_url": getattr(args, "pro_video_url", "") or "",
                  "pro_filename": safe_name(
                      getattr(args, "pro_filename", "") or "pro.mp4"),
                  "tier": result.get("tier_requested") or "standard"}
    entry = hist.make_entry(result["doc"],
                            user_id=getattr(args, "user_id", "") or None,
                            source=source, tags=getattr(args, "tags", ""))
    ref = f"{entry['id']}:{result['technique']}:{overall}"
    if getattr(args, "user_id", ""):
        ref += f":{args.user_id}"  # owner check in Worker
    components = result_components(
        entry["id"], result["technique"], overall,
        getattr(args, "user_id", "") or "")
    return {"text": "", "embeds": [embed], "components": components,
            "files": [f for f in (keyframes, card, overlay, compare, doc_json)
                      if f is not None],
            "thread_name": f"解析 {safe_name(args.filename or src.name)}",
            "summary": {"technique": result["technique"], "overall": overall,
                        "is_pb": is_pb,
                        "prev_best": prev_best["overall"] if prev_best else None,
                        "genre": result.get("genre"),
                        "detected": result["detected"],
                        "frames": result["frame_count"],
                        "detection_rate": round(result["detection_rate"], 3),
                        "mirror": mirror, "hand": result.get("hand"),
                        "pro_available": result.get("pro_available", True),
                        "pro_mode": result.get("pro_mode"),
                        "pro_template": result.get("pro_template"),
                        "pro_label": result.get("pro_label"),
                        "pro_fallback": result.get("pro_fallback"),
                        "tier": result.get("tier"),
                        "tier_requested": result.get("tier_requested"),
                        "tier_fallback": result.get("tier_fallback"),
                        "shooting": result.get("shooting"),
                        "puck_detection_rate": (
                            result["puck_track"]["rate"]
                            if result.get("puck_track") else None),
                        "duration_sec": result.get("duration_sec")},
            "_entry": entry, "_entries": entries,
            "_hist_path": hist_path, "_doc": result["doc"]}


def job_iq(args, work: Path, out: Path) -> Dict:
    import gemini
    if not args.youtube_url:
        raise ValueError("youtube_url がありません")
    import security
    security.require_youtube_url(args.youtube_url)
    text = gemini.iq_youtube(args.youtube_url, _float_or_none(args.start),
                             _float_or_none(args.end))
    if text is None:
        text = "GEMINI_API_KEY が未設定です。GitHubのSecretsに登録してください（bot/README.md）。"
    return {"text": text, "files": [], "thread_name": "IQ解説",
            "summary": {"chars": len(text)}}


def job_match(args, work: Path, out: Path) -> Dict:
    import gemini
    if args.video_file:
        src = Path(args.video_file)
    elif args.video_url:
        src = download(args.video_url, work / safe_name(args.filename))
    else:
        raise ValueError("video_url / video_file がありません")
    import security
    security.check_duration(src)
    text = gemini.match_video(src)
    if text is None:
        text = "GEMINI_API_KEY が未設定です。GitHubのSecretsに登録してください（bot/README.md）。"
    return {"text": text, "files": [],
            "thread_name": f"試合分析 {safe_name(args.filename or src.name)}",
            "summary": {"chars": len(text)}}


JOBS = {"analyze": job_analyze, "iq": job_iq, "match": job_match}


def parse_args(argv=None):
    p = argparse.ArgumentParser(description=__doc__)
    env = os.environ.get
    p.add_argument("--command", default=env("JOB_COMMAND", "analyze"),
                   choices=sorted(JOBS))
    p.add_argument("--video-url", default=env("JOB_VIDEO_URL", ""))
    p.add_argument("--video-file", default=env("JOB_VIDEO_FILE", ""))
    p.add_argument("--filename", default=env("JOB_FILENAME", ""))
    p.add_argument("--youtube-url", default=env("JOB_YOUTUBE_URL", ""))
    p.add_argument("--drill", default=env("JOB_DRILL", ""))
    p.add_argument("--start", default=env("JOB_START", ""))
    p.add_argument("--end", default=env("JOB_END", ""))
    p.add_argument("--focus", default=env("JOB_FOCUS", ""))
    p.add_argument("--tags", default=env("JOB_TAGS", ""))
    p.add_argument("--hand", default=env("JOB_HAND", ""),
                   choices=["", "left", "right"],
                   help="利き手 left/right（省略で右利き）")
    p.add_argument("--pro-mode", default=env("JOB_PRO_MODE", ""),
                   choices=["", "auto", "template", "custom"],
                   help="比較対象 auto/template/custom")
    p.add_argument("--pro-template", default=env("JOB_PRO_TEMPLATE", ""),
                   help="pro_mode=template のテンプレートid")
    p.add_argument("--pro-video-url", default=env("JOB_PRO_VIDEO_URL", ""))
    p.add_argument("--pro-video-file", default=env("JOB_PRO_VIDEO_FILE", ""))
    p.add_argument("--pro-filename", default=env("JOB_PRO_FILENAME", ""))
    p.add_argument("--tier", default=env("JOB_TIER", ""),
                   choices=["", "standard", "pro"],
                   help="解析版 standard=通常版（既定）/ pro=上位版Colab GPU")
    p.add_argument("--mirror", action="store_true",
                   default=env("JOB_MIRROR", "").lower() in ("1", "true", "yes"),
                   help="左右反転して再解析（利き手入替）")
    p.add_argument("--channel-id", default=env("JOB_CHANNEL_ID", ""))
    p.add_argument("--guild-id", default=env("JOB_GUILD_ID", ""))
    p.add_argument("--user-id", default=env("JOB_USER_ID", ""))
    p.add_argument("--application-id", default=env("JOB_APPLICATION_ID", ""))
    p.add_argument("--interaction-token", default=env("JOB_INTERACTION_TOKEN", ""))
    p.add_argument("--out-dir", default=env("JOB_OUT_DIR", ""))
    p.add_argument("--dry-run", action="store_true",
                   help="Discordへ投稿せず生成物だけ作る")
    return p.parse_args(argv)


def main(argv=None) -> int:
    args = parse_args(argv)
    out = Path(args.out_dir) if args.out_dir else Path(tempfile.mkdtemp(prefix="hm-out-"))
    out.mkdir(parents=True, exist_ok=True)
    if not args.dry_run:
        edit_original(args.application_id, args.interaction_token,
                      "📥 受付しました。ジョブを開始します…", args.channel_id)
        edit_original(args.application_id, args.interaction_token,
                      ("🚀 上位版（Colab GPU）で解析中です"
                       "（ランタイム起動込みで数分〜10分ほど）…"
                       if getattr(args, "tier", "") == "pro"
                       else "🔍 解析中です（数十秒〜数分）…")
                      if args.command == "analyze"
                      else "🔍 処理中です…", args.channel_id)
    try:
        with tempfile.TemporaryDirectory(prefix="hm-job-") as td:
            result = JOBS[args.command](args, Path(td), out)
    except Exception as exc:
        import security as _sec
        print(f"job failed: {_sec.redact(exc)}", file=sys.stderr)
        if not args.dry_run:
            components = None
            try:
                import failed_jobs
                source = source_from_args(args)
                if failed_jobs.has_source(source):
                    failed = failed_jobs.record(
                        args.command, source,
                        getattr(args, "user_id", "") or None,
                        failed_jobs_path(args, out))
                    components = retry_components(
                        failed["id"], getattr(args, "user_id", "") or "")
            except Exception as rec_exc:
                print(f"failed-job record failed: {_sec.redact(rec_exc)}",
                      file=sys.stderr)
            if args.channel_id:
                try:
                    post_message(args.channel_id, "", embeds=[{
                        "title": "❌ 解析に失敗しました",
                        "description": _sec.humanize_error(exc)
                        + ("\n\n下のボタンで同じ動画を再試行できます。"
                           if components else ""),
                        "color": COLOR_RED}], components=components)
                except Exception as post_exc:
                    print(f"error post failed: {_sec.redact(post_exc)}", file=sys.stderr)
            edit_original(args.application_id, args.interaction_token,
                          f"❌ {_sec.humanize_error(exc)}", args.channel_id)
            Path(os.environ.get("HM_NOTIFIED_FILE", "/tmp/hm_notified")).write_text("1")
        return 1
    summary = {"command": args.command, "out_dir": str(out),
               "files": [str(f) for f in result["files"]],
               **result["summary"]}
    if result.get("_failed") is not None:
        import failed_jobs
        fpath = failed_jobs_path(args, out)
        failed_jobs.save(failed_jobs.load(fpath) + [result["_failed"]], fpath)
    if args.dry_run:
        if result.get("_entry") is not None:
            import history as hist
            hist.save(result["_entries"] + [result["_entry"]], result["_hist_path"])
        print(json.dumps(summary, ensure_ascii=False))
        print(result["text"])
        return 0
    if not args.channel_id:
        print("channel_id がないため投稿できません", file=sys.stderr)
        return 1
    edit_original(args.application_id, args.interaction_token,
                  "📤 解析完了。結果を投稿中です…", args.channel_id)
    thread_id = create_thread(args.channel_id, result["thread_name"])
    if result["files"] or result.get("embeds"):
        sent = post_message(thread_id, result["text"], result["files"] or None,
                            embeds=result.get("embeds"),
                            components=result.get("components"))
    else:
        post_long(thread_id, result["text"])
        sent = {}
    entry = result.get("_entry")
    if entry is not None:
        import history as hist
        if args.guild_id and sent.get("id"):
            entry["message_url"] = (f"https://discord.com/channels/"
                                    f"{args.guild_id}/{thread_id}/{sent['id']}")
        hist.save(result["_entries"] + [entry], result["_hist_path"])
        if result["summary"].get("is_pb"):
            tech = result["summary"]["technique"]
            post_message(GROWTH_CHANNEL_ID, "", embeds=[{
                "title": f"🏆 自己ベスト更新: {tech} {entry['overall']}点",
                "description": (f"前回ベスト {result['summary']['prev_best']}点 → "
                                f"{entry['overall']}点"
                                + (f"\n{entry['message_url']}" if entry["message_url"] else "")),
                "color": COLOR_GREEN}])
    link = (f"https://discord.com/channels/{args.guild_id}/{thread_id}"
            if args.guild_id else f"<#{thread_id}>")
    edit_original(args.application_id, args.interaction_token,
                  f"✅ 完了しました: {link}", args.channel_id)
    print(json.dumps(summary, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
