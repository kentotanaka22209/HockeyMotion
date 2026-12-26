"""上位版解析: Google Colab GPU (公式 Colab MCP) で RTMPose 抽出。

Tier "pro" of /analyze. The Actions runner keeps doing everything it
already does (download, normalize, scoring, rendering, Discord post);
only the pose extraction moves to a Colab GPU runtime:

  Actions --(OAuth refresh token -> access token)--> Colab MCP
    list_runtime_specs -> pick a T4-class GPU spec (no CPU fallback)
    create_runtime -> create_session -> execute_code(remote code)
    delete_runtime   (finally: always, CU浪費防止)

The remote code downloads the clip from the Discord CDN URL (the only
thing sent to Colab besides trim/mirror/focus params -- never the
Discord token or any other secret), applies the exact same ffmpeg
normalization as pipeline.normalize_video, extracts raw RTMPose
landmarks (rtmlib balanced = RTMPose-m class) for every frame, and
prints them gzip+base64 on stdout. Actions then runs the existing
accuracy.refine_poses + scoring/rendering on those landmarks, so all
deliverables stay identical in shape to the standard tier.

Why landmarks instead of running the whole job on Colab: generated
mp4/png/json would be several MB of base64 through execute_code's
text-only return (size limits unknown), the Discord token would have
to be handed to Colab to post results, and scoring/rendering code
would need the repo + pro library cloned there. Landmarks for a
<=15s/30fps clip are ~50KB base64 and keep secrets on Actions.

Auth (env, GitHub Secrets): COLAB_OAUTH_CLIENT_ID,
COLAB_OAUTH_CLIENT_SECRET, COLAB_OAUTH_REFRESH_TOKEN.
See bot/colab_auth.py + bot/README.md for the one-time setup.
Unconfigured -> ColabNotConfigured; pipeline falls back to standard.

NOTE: implemented against the documented Colab MCP endpoint/tool
names; not yet verified against a live account (no credentials in
CI). Response parsing is deliberately shape-tolerant (JSON or SSE,
structuredContent or text, ids searched recursively).
"""
from __future__ import annotations

import base64
import gzip
import json
import math
import os
import re
import uuid
from typing import Callable, Dict, List, Optional

import requests

MCP_ENDPOINT = "https://colaboratory.googleapis.com/mcp"
OAUTH_TOKEN_URL = "https://oauth2.googleapis.com/token"
OAUTH_SCOPE = "https://www.googleapis.com/auth/colaboratory"
ENV_KEYS = ("COLAB_OAUTH_CLIENT_ID", "COLAB_OAUTH_CLIENT_SECRET",
            "COLAB_OAUTH_REFRESH_TOKEN")
RESULT_MARKER = "HM_PRO_RESULT:"
MAX_FRAMES = 600          # 15s x 30fps = 450, plus slack
EXECUTE_TIMEOUT = 660     # execute_code cap is 600s; HTTP slack on top


class ColabError(RuntimeError):
    """Colab MCP / remote execution failure (message is user-safe)."""


class ColabNotConfigured(ColabError):
    """OAuth secrets missing; caller falls back to the standard tier."""


def _redact(text) -> str:
    try:
        import security
        return security.redact(text)
    except Exception:
        return str(text)[:300]


def configured(env: Optional[Dict] = None) -> bool:
    env = os.environ if env is None else env
    return all(str(env.get(k) or "").strip() for k in ENV_KEYS)


def fetch_access_token(env: Optional[Dict] = None,
                       post: Callable = requests.post) -> str:
    env = os.environ if env is None else env
    if not configured(env):
        raise ColabNotConfigured(
            "Colab連携が未設定です（COLAB_OAUTH_* Secrets）")
    resp = post(OAUTH_TOKEN_URL, data={
        "client_id": env["COLAB_OAUTH_CLIENT_ID"].strip(),
        "client_secret": env["COLAB_OAUTH_CLIENT_SECRET"].strip(),
        "refresh_token": env["COLAB_OAUTH_REFRESH_TOKEN"].strip(),
        "grant_type": "refresh_token",
    }, timeout=30)
    if not resp.ok:
        raise ColabError(
            f"Colab OAuthトークン取得に失敗しました（HTTP {resp.status_code}）。"
            "refresh tokenの失効/取消の可能性があります")
    token = (resp.json() or {}).get("access_token")
    if not token:
        raise ColabError("Colab OAuth応答にaccess_tokenがありません")
    return token


# ---- MCP client (Streamable HTTP JSON-RPC) ---------------------------

class ColabMCPClient:
    """Minimal MCP client for the Colab endpoint.

    post(url, headers=, json=, timeout=) is injectable for tests;
    responses need .status_code/.ok/.headers/.text.
    """

    def __init__(self, access_token: str, endpoint: str = MCP_ENDPOINT,
                 post: Callable = requests.post):
        self._token = access_token
        self._endpoint = endpoint
        self._post = post
        self._session_id: Optional[str] = None
        self._next_id = 0
        self._initialized = False

    def _headers(self) -> Dict[str, str]:
        h = {"Authorization": f"Bearer {self._token}",
             "Content-Type": "application/json",
             "Accept": "application/json, text/event-stream"}
        if self._session_id:
            h["Mcp-Session-Id"] = self._session_id
        return h

    @staticmethod
    def _parse_body(text: str) -> Optional[Dict]:
        text = (text or "").strip()
        if not text:
            return None
        if text.startswith("{"):
            try:
                return json.loads(text)
            except ValueError:
                return None
        # SSE: take the last data: line that parses as JSON-RPC.
        found = None
        for line in text.splitlines():
            line = line.strip()
            if line.startswith("data:"):
                try:
                    found = json.loads(line[5:].strip())
                except ValueError:
                    continue
        return found

    def _rpc(self, method: str, params: Optional[Dict] = None,
             timeout: float = 60, notify: bool = False) -> Dict:
        payload: Dict = {"jsonrpc": "2.0", "method": method}
        if not notify:
            self._next_id += 1
            payload["id"] = self._next_id
        if params is not None:
            payload["params"] = params
        try:
            resp = self._post(self._endpoint, headers=self._headers(),
                              json=payload, timeout=timeout)
        except Exception as exc:
            raise ColabError(f"Colab MCP通信エラー: {_redact(exc)}") from exc
        sid = (resp.headers or {}).get("Mcp-Session-Id") or \
            (resp.headers or {}).get("mcp-session-id")
        if sid:
            self._session_id = sid
        if notify:
            return {}
        if not resp.ok:
            raise ColabError(
                f"Colab MCP {method} が HTTP {resp.status_code} を"
                f"返しました: {_redact(resp.text)[:300]}")
        body = self._parse_body(resp.text)
        if not isinstance(body, dict):
            raise ColabError(f"Colab MCP {method} の応答を解釈できません")
        if body.get("error"):
            err = body["error"]
            msg = err.get("message") if isinstance(err, dict) else err
            raise ColabError(f"Colab MCP {method} エラー: {_redact(msg)}")
        return body.get("result") or {}

    def initialize(self):
        if self._initialized:
            return
        self._initialized = True
        try:
            self._rpc("initialize", {
                "protocolVersion": "2025-03-26",
                "capabilities": {},
                "clientInfo": {"name": "hockeymotion-discord-bot",
                               "version": "1.0"},
            }, timeout=30)
            self._rpc("notifications/initialized", {}, timeout=30,
                      notify=True)
        except ColabError:
            # Some deployments accept tools/call without the handshake;
            # let the actual tool call surface the real error.
            pass

    def call_tool(self, name: str, arguments: Optional[Dict] = None,
                  timeout: float = 60) -> Dict:
        self.initialize()
        result = self._rpc("tools/call",
                           {"name": name, "arguments": arguments or {}},
                           timeout=timeout)
        if isinstance(result, dict) and result.get("isError"):
            raise ColabError(
                f"Colab {name} エラー: {_redact(tool_text(result))[:300]}")
        return result if isinstance(result, dict) else {}


def tool_text(result: Dict) -> str:
    """All text a tool result carries (content blocks + structured)."""
    parts = []
    for block in (result or {}).get("content") or []:
        if isinstance(block, dict) and block.get("type") == "text":
            parts.append(str(block.get("text") or ""))
    structured = (result or {}).get("structuredContent")
    if structured is not None:
        parts.append(json.dumps(structured, ensure_ascii=False))
    return "\n".join(parts)


def _walk(obj):
    yield obj
    if isinstance(obj, dict):
        for v in obj.values():
            yield from _walk(v)
    elif isinstance(obj, list):
        for v in obj:
            yield from _walk(v)


def _find_id(result: Dict, keys) -> Optional[str]:
    for node in _walk(result):
        if isinstance(node, dict):
            for k in keys:
                v = node.get(k)
                if isinstance(v, (str, int)) and str(v):
                    return str(v)
    # Text-only results sometimes embed JSON; try that too.
    text = tool_text(result)
    for m in re.finditer(r"\{.*\}", text, re.S):
        try:
            return _find_id(json.loads(m.group(0)), keys)
        except (ValueError, ColabError):
            continue
    return None


# ---- GPU runtime spec selection --------------------------------------

_GPU_SCORE = (("t4", 100), ("l4", 80), ("a100", 70), ("v100", 60),
              ("p100", 50), ("gpu", 40))


def _spec_candidates(result: Dict) -> List:
    cands: List = []
    structured = (result or {}).get("structuredContent")
    for node in _walk(structured):
        if isinstance(node, list):
            cands.extend(x for x in node
                         if isinstance(x, (dict, str)))
    if not cands:
        text = tool_text(result)
        for m in re.finditer(r"\[.*\]|\{.*\}", text, re.S):
            try:
                parsed = json.loads(m.group(0))
            except ValueError:
                continue
            for node in _walk(parsed):
                if isinstance(node, list):
                    cands.extend(x for x in node
                                 if isinstance(x, (dict, str)))
            if cands:
                break
    return cands


def _spec_label(spec) -> str:
    if isinstance(spec, str):
        return spec
    return json.dumps(spec, ensure_ascii=False)


def _spec_value(spec):
    """runtimeSpec object for create_runtime (verified live
    2026-12-26): the Key itself, {variant, accelerator, shape}.
    list_runtime_specs entries wrap it as {"key": {...},
    "eligible": bool}; the wrapper must not be sent back."""
    if isinstance(spec, dict) and isinstance(spec.get("key"), dict):
        return dict(spec["key"])
    return spec


def select_gpu_spec(result: Dict):
    """Pick a T4-class GPU spec; never silently fall back to CPU."""
    best, best_score = None, 0
    for spec in _spec_candidates(result):
        if isinstance(spec, dict) and spec.get("eligible") is False:
            continue
        label = _spec_label(spec).lower()
        # Prefer the standard shape (cheaper CU) over highmem.
        shape_bonus = 5 if "shape_standard" in label else 0
        score = max((s for token, s in _GPU_SCORE if token in label),
                    default=0)
        if score:
            score += shape_bonus
        if score > best_score:
            best, best_score = spec, score
    if best is None:
        raise ColabError(
            "Colabで使えるGPUランタイムが見つかりませんでした"
            "（無料枠のGPU割当上限の可能性があります）")
    return _spec_value(best), _spec_label(best)[:120]


# ---- Remote extraction code ------------------------------------------
# Self-contained: no repo clone, no secrets. Params are embedded as a
# JSON literal (video CDN URL + trim/mirror/focus only).

_REMOTE_CODE = r'''
import base64, gzip, json, math, subprocess, sys, urllib.request

PARAMS = json.loads(__PARAMS_JSON__)
POSE_KEYS = ["nose","l_eye","r_eye","l_ear","r_ear","l_shoulder","r_shoulder",
             "l_elbow","r_elbow","l_wrist","r_wrist","l_hip","r_hip",
             "l_knee","r_knee","l_ankle","r_ankle","l_heel","r_heel",
             "l_foot","r_foot"]
COCO = {"nose":0,"l_eye":1,"r_eye":2,"l_ear":3,"r_ear":4,"l_shoulder":5,
        "r_shoulder":6,"l_elbow":7,"r_elbow":8,"l_wrist":9,"r_wrist":10,
        "l_hip":11,"r_hip":12,"l_knee":13,"r_knee":14,"l_ankle":15,
        "r_ankle":16}
FOCUS_X = {"left": 0.25, "center": 0.5, "right": 0.75}

# rtmlib pulls CPU onnxruntime; install the GPU build after it so the
# CUDA provider wins. Failure here is non-fatal: extraction then runs
# on CPU (slower, reported back in "device").
for pkgs in (["rtmlib"], ["onnxruntime-gpu"]):
    try:
        subprocess.run([sys.executable, "-m", "pip", "install", "-q"] + pkgs,
                       check=False, timeout=420,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except Exception:
        pass

# Download the clip (Discord CDN URL only; size-capped).
req = urllib.request.Request(PARAMS["video_url"],
                             headers={"User-Agent": "HockeyMotion-ColabPro"})
size = 0
with urllib.request.urlopen(req, timeout=120) as resp, \
        open("/tmp/hm_src.mp4", "wb") as f:
    while True:
        chunk = resp.read(1 << 20)
        if not chunk:
            break
        size += len(chunk)
        if size > 100 * 1024 * 1024:
            raise RuntimeError("video too large (>100MB)")
        f.write(chunk)

# Identical normalization to pipeline.normalize_video on Actions:
# trim, optional mirror, fit 1280x720, 30fps, no audio.
start = max(0.0, float(PARAMS.get("start") or 0.0))
end = PARAMS.get("end")
dur = 15.0
if end is not None and float(end) > start:
    dur = min(15.0, float(end) - start)
vf = ("hflip," if PARAMS.get("mirror") else "") + \
    "scale=1280:720:force_original_aspect_ratio=decrease:" \
    "force_divisible_by=2,setsar=1,fps=30"
subprocess.run(["ffmpeg", "-y", "-ss", "%.2f" % start, "-i", "/tmp/hm_src.mp4",
                "-t", "%.2f" % dur, "-vf", vf,
                "-metadata:s:v", "rotate=0", "-c:v", "libx264",
                "-preset", "fast", "-crf", "23", "-pix_fmt", "yuv420p",
                "-movflags", "+faststart", "-an", "/tmp/hm_norm.mp4"],
               check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

import cv2
import numpy as np
device = "cpu"
try:
    import onnxruntime as ort
    if "CUDAExecutionProvider" in ort.get_available_providers():
        device = "cuda"
except Exception:
    pass
from rtmlib import Body
try:
    body = Body(mode="balanced", backend="onnxruntime", device=device)
except Exception:
    device = "cpu"
    body = Body(mode="balanced", backend="onnxruntime", device="cpu")

cap = cv2.VideoCapture("/tmp/hm_norm.mp4")
w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
fps = float(cap.get(cv2.CAP_PROP_FPS)) or 30.0
focus_x = FOCUS_X.get(PARAMS.get("focus") or "center", 0.5) * w
poses, prev_center, detected = [], None, 0
while True:
    ok, bgr = cap.read()
    if not ok:
        break
    # GPU runtime: detect every frame (no bbox reuse cadence).
    kpts, scores = body(bgr)
    best, best_score, best_center = None, -1e9, None
    if kpts is not None and len(kpts):
        for kp, sc in zip(kpts, scores):
            cx = 0.5 * (kp[11][0] + kp[12][0])
            cy = 0.5 * (kp[11][1] + kp[12][1])
            torso_h = float(np.linalg.norm(
                np.mean([kp[5], kp[6]], axis=0) -
                np.mean([kp[11], kp[12]], axis=0)))
            if torso_h < h * 0.06:
                continue
            vis = float(np.mean([sc[i] for i in (5, 6, 11, 12, 13, 14)]))
            if prev_center is None:
                score = torso_h / h * 2.0 + vis - abs(cx - focus_x) / max(w, 1) * 2.0
            else:
                jump = math.hypot(cx - prev_center[0],
                                  cy - prev_center[1]) / max(w, h)
                score = vis + torso_h / h * 1.4 - jump * 2.2
            if score > best_score:
                best_score, best_center = score, (cx, cy)
                best = {k: [float(np.clip(kp[i][0], 0, w)),
                            float(np.clip(kp[i][1], 0, h)),
                            float(np.clip(sc[i], 0, 1))]
                        for k, i in COCO.items()}
                for side in ("l", "r"):
                    ax, ay, ac = best[side + "_ankle"]
                    best[side + "_heel"] = [ax, min(h, ay + torso_h * 0.08), ac]
                    best[side + "_foot"] = [ax, min(h, ay + torso_h * 0.12), ac]
    # Warp guard: torso teleports >25% frame width = different person.
    if best is not None and prev_center is not None and \
            abs(best_center[0] - prev_center[0]) > 0.25 * w:
        best = None
    if best is not None:
        prev_center = best_center
        detected += 1
        poses.append([[round(best[k][0], 1), round(best[k][1], 1),
                       round(best[k][2], 3)] for k in POSE_KEYS])
    else:
        poses.append(None)
cap.release()

payload = {"poses": poses, "pose_keys": POSE_KEYS, "w": w, "h": h,
           "fps": fps, "detected": detected, "device": device,
           "mode": "balanced", "backend": "rtmpose-colab"}
blob = base64.b64encode(gzip.compress(
    json.dumps(payload).encode("utf-8"))).decode("ascii")
print("HM_PRO_RESULT:" + blob)
'''


def build_remote_code(video_url: str, start: float = 0.0,
                      end: Optional[float] = None, mirror: bool = False,
                      focus: str = "center") -> str:
    params = {"video_url": video_url, "start": start or 0.0, "end": end,
              "mirror": bool(mirror),
              "focus": focus if focus in ("left", "center", "right")
              else "center"}
    return _REMOTE_CODE.replace(
        "__PARAMS_JSON__", repr(json.dumps(params)))


def parse_remote_result(text: str) -> Dict:
    """Extract + validate the landmark payload from execute_code text."""
    m = re.search(re.escape(RESULT_MARKER) + r"([A-Za-z0-9+/=]+)", text or "")
    if not m:
        tail = _redact((text or "")[-400:])
        raise ColabError(
            "Colab側の解析結果を受け取れませんでした"
            f"（出力末尾: {tail}）")
    try:
        payload = json.loads(gzip.decompress(
            base64.b64decode(m.group(1))).decode("utf-8"))
    except Exception as exc:
        raise ColabError("Colab側の解析結果を復号できませんでした") from exc
    poses = payload.get("poses")
    keys = payload.get("pose_keys") or []
    if not isinstance(poses, list) or not poses or len(poses) > MAX_FRAMES \
            or not keys:
        raise ColabError("Colab側の解析結果の形式が不正です")
    out: List[Optional[Dict]] = []
    detected = 0
    for frame in poses:
        if frame is None:
            out.append(None)
            continue
        if not isinstance(frame, list) or len(frame) != len(keys):
            raise ColabError("Colab側のランドマーク形式が不正です")
        pose = {}
        for k, v in zip(keys, frame):
            if not (isinstance(v, list) and len(v) == 3 and
                    all(isinstance(x, (int, float)) and math.isfinite(x)
                        for x in v)):
                raise ColabError("Colab側のランドマーク値が不正です")
            pose[str(k)] = [float(v[0]), float(v[1]), float(v[2])]
        out.append(pose)
        detected += 1
    return {"poses": out, "w": int(payload.get("w") or 0),
            "h": int(payload.get("h") or 0),
            "fps": float(payload.get("fps") or 30.0),
            "detected": detected,
            "device": str(payload.get("device") or ""),
            "mode": str(payload.get("mode") or ""),
            "backend": str(payload.get("backend") or "rtmpose-colab")}


# ---- Orchestration ----------------------------------------------------

def extract_poses_colab(video_url: str, start: float = 0.0,
                        end: Optional[float] = None, mirror: bool = False,
                        focus: str = "center",
                        env: Optional[Dict] = None,
                        client: Optional[ColabMCPClient] = None) -> Dict:
    """Run RTMPose extraction on a Colab GPU runtime.

    Returns {poses (raw, unrefined), w, h, fps, detected, device,
    mode, backend, runtime_spec}. The runtime is always deleted
    (finally), even when execution fails, to stop CU consumption.
    Raises ColabNotConfigured / ColabError.
    """
    if client is None:
        client = ColabMCPClient(fetch_access_token(env))
    specs = client.call_tool("list_runtime_specs", {}, timeout=60)
    spec_value, spec_label = select_gpu_spec(specs)
    # Remember pre-existing runtimes so a create response without an
    # id can still be matched (and deleted) via list_runtimes.
    before = set()
    try:
        listed = client.call_tool("list_runtimes", {}, timeout=60)
        for node in _walk(listed):
            if isinstance(node, dict):
                rid = node.get("name") or node.get("runtimeId")
                if rid:
                    before.add(str(rid))
    except ColabError:
        pass
    runtime_id = None
    try:
        created = client.call_tool(
            "create_runtime",
            {"runtime": {"runtimeSpec": spec_value},
             "requestId": str(uuid.uuid4())},
            timeout=300)
        runtime_id = _find_id(created, ("name", "runtimeId", "id"))
        if runtime_id is None:
            listed = client.call_tool("list_runtimes", {}, timeout=60)
            for node in _walk(listed):
                if isinstance(node, dict):
                    rid = node.get("name") or node.get("runtimeId")
                    if rid and str(rid) not in before:
                        runtime_id = str(rid)
                        break
        if runtime_id is None:
            raise ColabError(
                "Colabランタイムを作成しましたがIDを取得できませんでした")
        session_id = None
        try:
            session = client.call_tool(
                "create_session", {"parent": runtime_id}, timeout=120)
            session_id = _find_id(session, ("name", "sessionId"))
        except ColabError:
            session_id = None  # execute may accept runtimeId directly
        args: Dict = {"code": build_remote_code(
            video_url, start, end, mirror, focus)}
        if session_id:
            args["session"] = session_id
        else:
            args["runtime"] = runtime_id
        executed = client.call_tool("execute_code", args,
                                    timeout=EXECUTE_TIMEOUT)
        result = parse_remote_result(tool_text(executed))
        result["runtime_spec"] = spec_label
        return result
    finally:
        if runtime_id is not None:
            try:
                client.call_tool("delete_runtime",
                                 {"name": runtime_id,
                                  "allowMissing": True}, timeout=60)
            except Exception:
                # Never mask the real result/error; a leaked runtime
                # idles out on Colab's side, but log for the admin.
                print(f"warning: delete_runtime failed for {runtime_id}")
