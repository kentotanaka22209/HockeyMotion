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

## セットアップ（サーバーレス構成・推し）

常駐サーバーなし・完全無料・クレジットカード不要の構成。
Discordスラッシュコマンド → Cloudflare Worker（Interactions Endpoint）→
GitHub Actions（`analyze.yml`）で解析 → Bot REST APIでスレッドに結果投稿。
解析開始までActionsの起動で1〜2分余計にかかる。

```
Discord /analyze
  -> worker/index.js（署名検証、deferred応答、workflow_dispatch）
  -> .github/workflows/analyze.yml（ffmpeg+MediaPipe、bot/run_job.py）
  -> スレッド作成＋4点セット投稿＋元のメッセージを「完了」に編集
```

### 必要なsecret一覧

| 置き場所 | 名前 | 取得先 |
|---|---|---|
| Cloudflare Worker secret | `GH_TOKEN` | GitHub Settings > Developer settings > Fine-grained tokens。このリポジトリ限定・Actions: Read and write |
| Cloudflare Worker var | `DISCORD_PUBLIC_KEY` | Discord Developer Portal > アプリ > General Information > Public Key（公開値） |
| GitHub Actions secret | `DISCORD_TOKEN` | Discord Developer Portal > アプリ > Bot > Reset Token |
| GitHub Actions secret | `GEMINI_API_KEY`（任意） | Google AI Studio。/iq /match と改善キュー生成用 |

### 手順

1. **GitHub secrets登録**: リポジトリ Settings > Secrets and variables >
   Actions > New repository secret で `DISCORD_TOKEN`（と任意で
   `GEMINI_API_KEY`）を登録
2. **Cloudflare Workerデプロイ**: 無料アカウント作成（クレカ不要）後、
   ```bash
   cd worker
   # wrangler.toml の DISCORD_PUBLIC_KEY を自分のアプリの値に書き換える
   npx wrangler login
   npx wrangler secret put GH_TOKEN
   npx wrangler deploy
   ```
   デプロイ後に表示されるURL（`https://hockeymotion-discord.<subdomain>.workers.dev`）を控える
3. **Interactions Endpoint URL設定**: Discord Developer Portal > アプリ >
   General Information > Interactions Endpoint URL に
   `https://hockeymotion-discord.<subdomain>.workers.dev/interactions`
   を入れて保存（DiscordがPINGで検証する。Workerが動いていないと保存できない）
4. **スラッシュコマンド登録**:
   ```bash
   cd bot
   DISCORD_TOKEN=... DISCORD_APPLICATION_ID=... DISCORD_GUILD_ID=... \
     python register_commands.py --apply
   ```
   `DISCORD_GUILD_ID` を付けるとそのサーバーへ即時反映、省略でグローバル登録
   （反映まで最大1時間）。引数なし実行はコマンド定義JSONの出力のみ
5. Discordで `/analyze` に動画を投げて動作確認。
   「考え中…」の後にスレッドへ結果が投稿されれば成功

注意:
- interaction tokenはworkflow_dispatchのinputとして渡るため、公開リポジトリでは
  Actions実行画面から見える可能性がある（有効期限15分、その間はBot名義で
  元メッセージ編集・フォローアップ投稿が可能な値）。気になる場合は
  リポジトリをprivateにするか、暗号化して渡す改修を検討
- 履歴DB（自己ベスト比）はActions cacheで引き継ぐベストエフォート。
  キャッシュが消えると自己ベスト比較だけリセットされる
- 同時実行はconcurrencyで直列化（後から来た分はキュー待ち）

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

- `main.py` — discord.py Bot本体（常駐版。スラッシュコマンド、直列キュー、スレッド返却）
- `run_job.py` — サーバーレス版ジョブ実行（Actions上で1コマンド処理、REST投稿）
- `register_commands.py` — スラッシュコマンド定義JSON出力／登録
- `../worker/index.js` — Cloudflare Worker（Interactions Endpoint）
- `../.github/workflows/analyze.yml` — 解析ジョブのworkflow_dispatch定義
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

## 追加機能（2026-12-25）
- `/pb [drill]`: 自己ベストTOP5（Workerが `bot/history.json` を即答）
- `/pro [drill]`: プロお手本ライブラリ（Worker即答）
- 自己ベスト更新時は #growth-log へ緑Embed通知。履歴は解析ごとに
  `bot/history.json` へ追記され、Actionsがコミットバックする
  （analyze.yml は `contents: write`）。
- 週間サマリー: `weekly.yml`（日曜12:00 UTC）が成長グラフPNG＋
  サマリーを #growth-log へ投稿。
- 解析結果には弱点1点＋ドリル2つ（`bot/drills.py`）と
  キーフレーム比較PNG（自分/プロ横並べ）が付く。
- Embed色: 通常 #38BDF8 / 自己ベスト #34D399 / 課題 #F59E0B / エラー #EF4444。
