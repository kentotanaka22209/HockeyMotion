# HockeyMotion Discord Bot

自分専用のホッケー動作解析Bot。動画を投げると骨格オーバーレイ動画・プロ比較動画・
スコアカード・改善キュー・数値JSON（.hymotion.json v2）をスレッドに返す。

## コマンド

| コマンド | 内容 |
|---|---|
| `/analyze video [drill] [start] [end] [focus]` | フォーム解析。drill省略で自動分類、focusは自分が映る位置（左/中央/右） |
| `/iq youtube_url [start] [end]` | プロの試合動画をGeminiで戦術解説（要GEMINI_API_KEY） |
| `/match video` | 自分の試合切り抜きをGeminiで判断分析（要GEMINI_API_KEY、60秒以内推奨） |

解析は最大15秒・720p・30fpsに正規化してMediaPipe Poseで骨格抽出、
`shared/rules/biomechanics_rules.json` と `shared/pro_library/` のプロテンプレートで
DTW同期・採点する（アプリと同じ計算）。履歴はSQLiteに数値のみ保存し、自己ベスト比を表示。

## セットアップ（OCI Always Free想定）

前提: DockerとDocker Composeが入ったARMインスタンス（Ampere A1）。
Discord Developer Portalでアプリを作成し、Botをサーバーに招待済みであること
（MESSAGE CONTENT INTENTをON）。

```bash
git clone https://github.com/kentotanaka22209/HockeyMotion.git
cd HockeyMotion/bot
cp .env.example .env
# .env を編集: DISCORD_TOKEN（Botトークン）、DISCORD_GUILD_ID（サーバーID、任意だが推奨）、
#              GEMINI_API_KEY（/iq /match 用、任意）
docker compose up -d --build
docker compose logs -f
```

- トークンとAPIキーは `.env` のみに書く。コード・Gitに含めない（`.gitignore` 済み）
- `DISCORD_GUILD_ID` を入れるとスラッシュコマンドがそのサーバーへ即時同期される。
  空だとグローバル同期（反映まで最大1時間）
- 履歴DBはDockerボリューム `bot-data` に保存される

## ローカル実行（開発）

```bash
cd HockeyMotion/bot
python3 -m venv ../venv && ../venv/bin/pip install -r requirements.txt
DISCORD_TOKEN=... DISCORD_GUILD_ID=... ../venv/bin/python main.py
```

MediaPipeのPoseLandmarkerモデルは初回に自動ダウンロードされる
（`POSE_MODEL_PATH` で明示指定も可。Dockerイメージには同梱済み）。
Linuxで `libEGL.so.1` が無い環境では `libegl1 libgles2` のインストールが必要。

## 構成

- `main.py` — discord.py Bot本体（スラッシュコマンド、直列キュー、スレッド返却）
- `pipeline.py` — 正規化・骨格抽出・種目分類・DTW・採点
  （`scripts/build_pro_library.py` の抽出・採点実装を流用）
- `render.py` — 骨格オーバーレイMP4 / プロ比較MP4 / スコアカードPNG / 改善キュー
- `store.py` — SQLite履歴・自己ベスト
- `gemini.py` — Gemini API連携（キー無しでもBot自体は動く）

## 制限

- 長尺・複数選手が交錯する試合映像の全自動追跡は対象外。
  15秒切り抜き＋focus指定で使う。密集映像の精密解析はColab側
- 出力動画は12MB目標（超過時は540p再エンコード）でDiscord添付上限に収める
- 解析は直列処理。5〜10秒クリップで数十秒程度が目安
