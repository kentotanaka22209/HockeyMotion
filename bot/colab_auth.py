"""One-time local setup for the 上位版 (Colab GPU) tier.

Run this ONCE on your own PC; it performs the Google OAuth consent
flow for the Colab scope and prints the three values to register as
GitHub Actions Secrets. Nothing is written to disk.

Before running (see bot/README.md「上位版（Colab GPU）のセットアップ」):
  1. Create a GCP project and enable the Colab API.
  2. Create an OAuth client of type "Desktop app"; note its
     client ID / client secret.
  3. python bot/colab_auth.py   (paste the client ID/secret, approve
     in the browser that opens)
  4. Register the printed COLAB_OAUTH_* values as GitHub Secrets.

The refresh token is a credential for your Google account's Colab
usage: treat it like a password, never commit or share it.
"""
from __future__ import annotations

import argparse
import getpass
import http.server
import os
import secrets
import sys
import threading
import urllib.parse
import webbrowser
from typing import Callable, Dict, Optional

import requests

AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"
SCOPE = "https://www.googleapis.com/auth/colaboratory"


def build_auth_url(client_id: str, redirect_uri: str, state: str) -> str:
    return AUTH_URL + "?" + urllib.parse.urlencode({
        "client_id": client_id,
        "redirect_uri": redirect_uri,
        "response_type": "code",
        "scope": SCOPE,
        # offline + consent: always return a refresh token, even on
        # re-runs where Google would otherwise omit it.
        "access_type": "offline",
        "prompt": "consent",
        "state": state,
    })


def exchange_code(client_id: str, client_secret: str, code: str,
                  redirect_uri: str,
                  post: Callable = requests.post) -> Dict:
    resp = post(TOKEN_URL, data={
        "client_id": client_id,
        "client_secret": client_secret,
        "code": code,
        "redirect_uri": redirect_uri,
        "grant_type": "authorization_code",
    }, timeout=30)
    if not resp.ok:
        raise RuntimeError(
            f"トークン交換に失敗しました（HTTP {resp.status_code}）。"
            "クライアントID/シークレットと、OAuthクライアント種別"
            "（デスクトップアプリ）を確認してください")
    data = resp.json() or {}
    if not data.get("refresh_token"):
        raise RuntimeError(
            "refresh_tokenが返りませんでした。Googleアカウントの"
            "「サードパーティ製アプリ」からこのアプリのアクセスを"
            "一度取り消してから再実行してください")
    return data


class _CallbackHandler(http.server.BaseHTTPRequestHandler):
    result: Dict = {}

    def do_GET(self):  # noqa: N802 (stdlib naming)
        query = urllib.parse.parse_qs(
            urllib.parse.urlparse(self.path).query)
        _CallbackHandler.result = {k: v[0] for k, v in query.items()}
        body = ("認証が完了しました。このタブを閉じて、"
                "ターミナルに戻ってください。").encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):  # keep the terminal clean
        pass


def run_flow(client_id: str, client_secret: str,
             open_browser: Callable = webbrowser.open,
             post: Callable = requests.post,
             timeout: float = 300) -> Dict:
    state = secrets.token_urlsafe(24)
    server = http.server.HTTPServer(("127.0.0.1", 0), _CallbackHandler)
    redirect_uri = f"http://127.0.0.1:{server.server_address[1]}/"
    _CallbackHandler.result = {}
    url = build_auth_url(client_id, redirect_uri, state)
    print("ブラウザでGoogleの同意画面を開きます。開かない場合は"
          "次のURLを自分で開いてください:\n" + url)
    open_browser(url)
    thread = threading.Thread(target=server.handle_request, daemon=True)
    thread.start()
    thread.join(timeout)
    server.server_close()
    result = _CallbackHandler.result
    if not result:
        raise RuntimeError("認証コードを受け取れませんでした（タイムアウト）")
    if result.get("state") != state:
        raise RuntimeError("stateが一致しません（CSRF対策）。再実行してください")
    if result.get("error"):
        raise RuntimeError(f"同意が拒否されました: {result['error']}")
    code = result.get("code")
    if not code:
        raise RuntimeError("認証コードがありません。再実行してください")
    return exchange_code(client_id, client_secret, code, redirect_uri,
                         post=post)


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--client-id",
                   default=os.environ.get("COLAB_OAUTH_CLIENT_ID", ""),
                   help="OAuthクライアントID（デスクトップアプリ）")
    p.add_argument("--client-secret",
                   default=os.environ.get("COLAB_OAUTH_CLIENT_SECRET", ""),
                   help="OAuthクライアントシークレット")
    args = p.parse_args(argv)
    client_id = args.client_id.strip() or input(
        "OAuthクライアントID: ").strip()
    client_secret = args.client_secret.strip() or getpass.getpass(
        "OAuthクライアントシークレット（表示されません）: ").strip()
    if not client_id or not client_secret:
        print("クライアントIDとシークレットが必要です", file=sys.stderr)
        return 1
    try:
        tokens = run_flow(client_id, client_secret)
    except RuntimeError as exc:
        print(str(exc), file=sys.stderr)
        return 1
    print("\n✅ 取得しました。次の3つを GitHub リポジトリの "
          "Settings > Secrets and variables > Actions に登録してください"
          "（ファイルには保存していません）:\n")
    print(f"COLAB_OAUTH_CLIENT_ID={client_id}")
    print(f"COLAB_OAUTH_CLIENT_SECRET={client_secret}")
    print(f"COLAB_OAUTH_REFRESH_TOKEN={tokens['refresh_token']}")
    print("\n⚠️ refresh tokenはパスワード相当です。チャットや"
          "リポジトリに貼らないでください。登録後はこの画面を"
          "閉じてください。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
