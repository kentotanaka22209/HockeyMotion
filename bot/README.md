# HockeyMotion Discord Bot

ホッケー動作解析Bot（複数人利用可、結果はプライベートが既定）。動画を投げると骨格オーバーレイ動画・プロ比較動画・
スコアカード・改善キュー・数値JSON（.hymotion.json v2）をスレッドに返す。

## コマンド

| コマンド | 内容 |
|---|---|
| `/analyze video [drill] [pro_mode] [pro_template] [pro_video] [start] [end] [focus] [hand] [tags] [tier]` | フォーム解析（**プライベート/スレッド内のみ**、必須はvideoだけ他は全部任意）。drill省略時はプライベート内セレクト選択→チャンネル既定→自動分類。比較対象は pro_mode で自動/お手本リスト/自分の動画。tier省略で通常版、「上位版 Colab GPU」は精密だが数分〜10分（下記） |
| `/iq youtube_url [start] [end]` | プロの試合動画をGeminiで戦術解説（要GEMINI_API_KEY） |
| `/match video` | 自分の試合切り抜きをGeminiで判断分析（要GEMINI_API_KEY、60秒以内推奨） |
| `/help` | 使い方Embed＋ボタン（プライベート作成/プロ一覧/自己ベスト/クイズ）、自分だけ表示 |
| `/mystats` | 自分の解析数・種目別ベスト・直近推移＋ランキング掲載ON/OFF・記録全削除ボタン（自分だけ表示） |
| `/quiz` | 戦術IQクイズ4択（`bot/quiz.json` 20問、Worker即判定＋解説） |
| `/pb` `/pro` | 自己ベストTOP5 / プロお手本ライブラリ |
| `/find` `/voice` | 過去解析をタグ検索（`/analyze tags`で付与）/ 音声メモ案内 |
| `/compare [drill]` | 同じ種目の直近2本の総合・5軸差分（自分だけ表示） |
| `/goal [target] [drill]` | 目標点までの差・伸びペース・到達本数目安・伸ばす軸（自分だけ表示） |
| `/drill [drill]` | 弱点軸（直近5本平均）に合わせた15分練習メニュー（自分だけ表示） |
| `/streak` | 直近14日の活動カレンダー（解析＋クイズ）と連続日数（自分だけ表示） |
| `/report` | 直近7/28日の本数・平均・ベスト・弱点/強み軸・種目内訳（自分だけ表示） |
| `/today` | 今日やること（解析/クイズ済み判定・重点軸・次の一手、自分だけ表示） |
| `/next` | 次に撮る1本（未実施・間隔が空いた種目と意識する軸、自分だけ表示） |
| `/consistency` | スコア安定度（中央値・四分位範囲・ばらつき最大の軸、自分だけ表示） |
| `/forecast` | 回帰直線によるスコア予測と目標到達目安（自分だけ表示） |
| `/axis` | 5軸プロフィール（強み・弱点軸、自分だけ表示） |
| `/plan` | 履歴から作る7日間の練習プラン（自分だけ表示） |
| `/warmup` | ジャンル別5分ウォームアップ（どこでも可） |
| `/season` | 月ごとの本数・平均・ベスト（自分だけ表示） |
| `/milestone` | 次の本数・スコア・継続マイルストーン（自分だけ表示） |
| `/calendar` | 直近28日の活動ヒートマップ（自分だけ表示） |
| `/export` | 自分の直近30本をCSV形式で表示（自分だけ表示） |
| `/sessions` | 直近7セッション（日別）の本数・平均・ベスト（自分だけ表示） |
| `/peak` | ベスト/最多セッションと最高の1本（自分だけ表示） |
| `/volume` | 直近4週の練習量（自分だけ表示） |
| `/recovery` | 最終記録からの間隔と休み方の目安（自分だけ表示） |
| `/distribution` | スコア分布ヒストグラム・中央値（自分だけ表示） |
| `/weekday` | 曜日ごとの本数・平均点（自分だけ表示） |
| `/balance` | 種目バランス・割合（自分だけ表示） |
| `/momentum` | 直近5本vs前5本の勢い（自分だけ表示） |
| `/hour` | 時間帯別の本数・平均（自分だけ表示） |
| `/focus` | 弱点軸の頻度（自分だけ表示） |
| `/grade` | グレード分布と次のグレードまで（自分だけ表示） |
| `/records` | 5軸それぞれの自己記録（自分だけ表示） |
| `/improve` | 最初5本vs直近5本の改善率（自分だけ表示） |
| `/tags` | タグ別の本数・平均・ベスト（自分だけ表示） |
| `/recent` | 直近10本と同種目の前回比（自分だけ表示） |
| `/climb` | 自己ベスト更新の履歴（自分だけ表示） |
| `/dormant` | しばらく撮っていない種目（自分だけ表示） |
| `/synergy` | 5軸の連動・相関（自分だけ表示） |
| `/gap` | 撮影間隔の統計（自分だけ表示） |
| `/outlier` | 平均から外れたクリップ（自分だけ表示） |
| `/range` | 種目ごとのスコア範囲・四分位（自分だけ表示） |
| `/plateau` | 停滞判定（直近の傾き）（自分だけ表示） |
| `/firstlast` | 初回→直近の伸び（自分だけ表示） |
| `/variety` | 種目の多様性（自分だけ表示） |
| `/percentile` | 自分の位置・百分位（自分だけ表示） |
| `/efficiency` | 伸びの効率（1本/1週間あたり）（自分だけ表示） |
| `/axisgap` | 軸ギャップ（最強−最弱の推移）（自分だけ表示） |
| `/bestday` | ベストデー（日別平均TOP3）（自分だけ表示） |
| `/volatility` | スコアの振れ幅と床（自分だけ表示） |
| `/heatmap` | 撮影ヒートマップ（曜日×時間帯）（自分だけ表示） |
| `/depth` | セッション内の位置別スコア（自分だけ表示） |
| `/weekend` | 平日 vs 週末のスコア（自分だけ表示） |
| `/ceiling` | 天井（上位3本平均）と普段の差（自分だけ表示） |
| `/peakwindow` | ピーク期（5本移動平均の最高期）（自分だけ表示） |
| `/rhythm` | 撮影リズムの規則性（間隔のばらつき）（自分だけ表示） |
| `/weaktrend` | 弱点軸の推移（前半→直近）（自分だけ表示） |
| `/drought` | ベスト更新からの日数・種目別（自分だけ表示） |
| `/sessionbest` | 日別ベストの推移（自分だけ表示） |
| `/techgap` | 種目間ギャップ・最強−最弱（自分だけ表示） |
| `/quality` | 撮影品質・信頼度と検出率（自分だけ表示） |
| `/coverage` | 軸カバー率・70点以上の割合（自分だけ表示） |
| `/metrics` | 生指標の推移・膝角/ヘッドアップ等（自分だけ表示） |
| `/genremix` | ジャンル配分（自分だけ表示） |
| `/promix` | 比較対象の配分・自動/テンプレ/自前（自分だけ表示） |
| `/shooting` | シュート指標の推移（自分だけ表示） |
| `/handmix` | 利き手・L/R反転の内訳（自分だけ表示） |
| `/tagrate` | タグ付け率（自分だけ表示） |
| `/prouse` | 比較したプロの内訳（自分だけ表示） |
| `/detecttrend` | 骨格検出率の推移・前半→直近（自分だけ表示） |
| `/archive` | アーカイブ完全度・リンク/元動画/タグ（自分だけ表示） |
| `/strongtrend` | 強み軸の推移・前半→直近（自分だけ表示） |
| `/techtrend` | 種目別の推移・前半→直近（自分だけ表示） |
| `/conftrend` | 信頼度の内訳の推移（自分だけ表示） |
| `/topclips` | 自分の高得点クリップTOP5（自分だけ表示） |
| `/floortrend` | 床（下位25%）の推移（自分だけ表示） |
| `/lowclips` | 自分の低得点クリップTOP5（自分だけ表示） |
| `/genretrend` | ジャンル別の推移・前半→直近（自分だけ表示） |
| `/recentbest` | 直近7/28日のベストと全期間ベスト（自分だけ表示） |
| `/tagperf` | タグ付きとタグなしの点差（自分だけ表示） |
| `/handperf` | 利き手指定別の点差（自分だけ表示） |
| `/mirrorperf` | L/R反転と通常の点差（自分だけ表示） |
| `/voltrend` | 撮影ペースの推移・直近28日vs前28日（自分だけ表示） |
| `/consisttrend` | スコアのばらつきの推移（自分だけ表示） |
| `/comeback` | ブランク明けのスコア変化（自分だけ表示） |
| `/badge` | 実績バッジ（解析本数・ベスト点・全種目・活動日・クイズ正解、自分だけ表示） |
| `/checklist [genre]` | ジャンル別・撮影前チェックリスト（どこでも可） |
| `/leaderboard [drill]` | 全員の種目別ベストTOP5（ユーザーごとの最高点、結果リンクは出さない、自分だけ表示） |
| `/admin` | 管理者パネル（プロ動画追加/編集/削除・統計、管理者のみ） |

解析結果のボタン: 📩DMに送る / 🌐全体に共有 / 🔁L/R反転で再解析 / 📊成長グラフ
（グラフは `graph.yml` + `bot/graph_job.py` が本人の推移PNGをスレッドへ投稿）。
「🎬 比較対象を変更」セレクト（自動/同種目テンプレート/自前プロ案内）と
「📤 自前プロと比較」ボタンで、同じ動画を別の比較対象で再解析できる。

解析は最大15秒・720p・30fpsに正規化してMediaPipe Poseで骨格抽出、
`shared/rules/biomechanics_rules.json` と `shared/pro_library/` のプロテンプレートで
DTW同期・採点する（アプリと同じ計算）。履歴は `bot/data/history.json` に数値のみ保存し、自己ベスト比を表示。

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
| GitHub Actions secret | `COLAB_OAUTH_CLIENT_ID` / `COLAB_OAUTH_CLIENT_SECRET` / `COLAB_OAUTH_REFRESH_TOKEN`（任意） | 上位版（tier=pro）用。下記セットアップで取得 |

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
- 履歴は `bot/data/history.json` をActionsがコミットバックするので
  キャッシュ消失で消えることはない（下記データ永続化参照）
- 同時実行はconcurrencyで直列化（後から来た分はキュー待ち）

### 上位版（Colab GPU）のセットアップ（任意）

`/analyze` の `tier` で解析の版を選べる。デフォルトは**通常版**
（Actions上でMediaPipe、数十秒〜数分）。**上位版**（tier=pro）は
公式Colab MCP経由でColab GPUランタイムを起動し、RTMPose
（rtmlib balanced）で全フレーム骨格抽出してランドマークだけを
Actionsへ返す（採点・描画・投稿は通常版と同じ経路）。精密な代わりに
ランタイム起動＋pip込みで数分〜10分ほどかかり、骨格の取り方が違うため
**スコアは通常版と直接比較できない場合がある**（結果Embedにも注記）。
履歴には tier が保存され、旧記録は通常版扱い。Colabへ渡すのは
動画のCDN URLと切り取り範囲等の解析パラメータだけで、Discordトークン等の
秘密は渡さない。ランタイムは解析後に必ず削除する（CU浪費防止）。

未設定のまま tier=pro を指定しても落ちず、通常版で解析して
「上位版は未設定のため通常版で実行」と結果に明記する。GPU割当が
取れない等の失敗時も同様に通常版へフォールバックする。

有効化手順（1回だけ、自分のPCで）:

1. [Google Cloud Console](https://console.cloud.google.com/) で
   プロジェクトを作成し、**Colab API** を有効化する
   （APIとサービス > ライブラリ > "Colab" で検索）
2. OAuth同意画面を設定（外部、テストユーザーに自分のGoogleアカウントを
   追加）し、認証情報 > OAuthクライアントIDを作成。
   アプリケーションの種類は**デスクトップアプリ**。
   クライアントIDとクライアントシークレットを控える
3. 自分のPCで次を実行し、ブラウザの同意画面で許可する
   （スコープは `https://www.googleapis.com/auth/colaboratory`）:
   ```bash
   cd HockeyMotion/bot
   python colab_auth.py   # クライアントID/シークレットを入力
   ```
4. 表示された `COLAB_OAUTH_CLIENT_ID` / `COLAB_OAUTH_CLIENT_SECRET` /
   `COLAB_OAUTH_REFRESH_TOKEN` の3つを、GitHubリポジトリの
   Settings > Secrets and variables > Actions に登録する
   （refresh tokenはパスワード相当。チャットやリポジトリに貼らない）
5. Discordで `/analyze` の tier に「上位版 Colab GPU」を選んで動作確認。
   結果Embedの「解析版」が上位版になっていれば成功

注意: 無料アカウントのColab GPUは割当上限があり、使いすぎると
一時的にGPUが取れなくなる（その間は通常版フォールバック）。
refresh tokenは長期間未使用・パスワード変更等で失効することがあり、
その場合は手順3〜4をやり直す。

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
- `/pb [drill]`: 自己ベストTOP5（Workerが `bot/data/history.json` を即答）
- `/pro [genre] [drill]`: プロお手本ライブラリ（Worker即答、ジャンル/種目で絞り込み）
- 自己ベスト更新時は #growth-log へ緑Embed通知。履歴は解析ごとに
  `bot/data/history.json` へ追記され、Actionsがコミットバックする
  （analyze.yml は `contents: write`）。
- 毎日クイズ: `daily-quiz.yml`（毎日12:00 UTC=21:00 JST）が🧠-match-iqへその日のIQクイズをボタン付き投稿
- Poseキャッシュ: Actions cache（`hm-pose-*`）で跨ジョブ再利用、最大40件/200MBで自動整理
- 週間サマリー: `weekly.yml`（日曜12:00 UTC）が成長グラフPNG＋
  サマリーを #growth-log へ投稿。
- 解析結果には弱点1点＋ドリル2つ（`bot/drills.py`）と
  キーフレーム比較PNG（自分/プロ横並べ）が付く。
- Embed色: 通常 #38BDF8 / 自己ベスト #34D399 / 課題 #F59E0B / エラー #EF4444。

## ボタンUI・プライベート・共有・管理者（2026-12-25 大改修）

- **解析パネル**: `bot/post_panels.py --kind <home|form_inbox|match_iq|growth_log|admin> <channel_id>` でチャンネル別パネルを投稿。受付（home/form_inbox）はプライベート作成ボタンのみでジャンルセレクトは置かない（セレクトはプライベート内案内にある）。
  「🔒 プライベート解析チャンネルを作る」で本人だけ見えるチャンネルを作成
  （`PRIVATE_CATEGORY_ID` 配下、@everyone拒否・本人とBotのみ許可、
  topicに `owner:<user_id>`）。中には案内と「🗑️ このチャンネルを削除」ボタン
  （`private-` で始まるチャンネルの所有者か管理者だけ削除可）。
- **結果ボタン**: 解析結果に「📩 DMに送る」と「🌐 全体に共有」
  （`SHARE_CHANNEL_ID` へ）。どちらもリンクではなく、GitHub Actions
  （`.github/workflows/share.yml` + `bot/share_job.py`）がEmbedと添付ファイルを
  実体コピーして再投稿するので、プライベートチャンネルを削除しても残る。
  合計25MB超の添付は動画を圧縮し、それでも超える分は除外して注記する。
- **ジャンル指定**: `/analyze` の drill はジャンル選択
  （スケート/ハンドリング/スケート+ハンドリング/シュート/パス/自動）。
  ジャンルで分類候補を絞り、軸の重み付けを切り替えて精度を上げる
  （`bot/pipeline.py` の `GENRES`）。スコアカード・Embedにジャンル表示。
- **精度向上（`bot/accuracy.py`）**: 信頼度0.5未満のランドマークは欠損として
  補間、0.5〜0.75は補間値とブレンド。その後ゼロ位相フィルタ
  （scipy filtfilt、体幹8Hz/四肢10Hz/手首12Hz。scipy無し環境では
  前後EMAで代替）で平滑化するので、リリース時刻がずれない。
  パックはブレードROI内の暗色blob検出＋Kalman追跡で、検出率25%以上
  の時だけ幾何推定を上書きし、オーバーレイに軌跡を描く
  （失敗時は従来推定のまま、解析は落とさない）。
- **信頼度表示**: 検出率と尺から信頼度（高/中/低）を算出し撮影条件に表示。
  低信頼度の記録は個人履歴には残るがリーダーボードには載らない。
  キーフレーム画像にはプロとの最大ズレ時点「⚠️ 要改善」列が付く。
  DTWは位置に加え膝・肘・股関節の関節角でも位置合わせする。
- **シュート専用モード**: drill=シュート（wrist/slap統合）または
  ショット判定時に、リリース時間・体重移動率・リリース時シャフト角・
  フォロースルー・ピーク手首速度（誤差帯付き参考値、単眼2Dのため
  実速度ではない）を計算し、Embed・スコアカード・履歴に表示する。
- **管理者パネル**: `/admin`（`ADMIN_USER_ID` のみ、ephemeral）から
  プロ動画一覧（id明記）/ 追加（modal: タイトル・動画URL・ジャンル・説明）/
  編集（modal: id必須、他は空欄=現状維持）/ 削除（modal: id）/ 統計 /
  ヘルスチェック（環境変数・履歴・プロライブラリ読取・当日dispatch数）。
  追加・編集・削除はWorkerが `.github/workflows/admin.yml` をdispatchし、
  Actions（`bot/admin_job.py`、GITHUB_TOKENの `contents: write`）が
  `shared/pro_library/manifest.json` を更新してコミットバックする。
  （旧方式はWorkerのGH_TOKENでContents APIを叩いていたが、PATに
  Contents権限が無く403で失敗していた。）完了/失敗はephemeralに表示され、
  `/pro`（manifestをGitHub rawから読む）に反映される。
  追加した動画は外部URL記録のみで、実ファイル取り込み・骨格JSON生成は
  Actions側の将来課題（取り込むまではプロ比較の対象にはならない）。

### 追加で必要なWorker設定

| 置き場所 | 名前 | 内容 |
|---|---|---|
| Worker secret | `DISCORD_TOKEN` | Botトークン（ボタン・DM・共有・チャンネル作成に必須） |
| Worker var | `PRIVATE_CATEGORY_ID` | プライベートチャンネルを作るカテゴリID |
| Worker var | `SHARE_CHANNEL_ID` | 「全体に共有」の投稿先チャンネルID |
| Worker var | `ADMIN_USER_ID` | 管理者のDiscordユーザーID |
| Worker var | `VERIFIED_ROLE_ID` | 認証ボタンで付与する認証済みロールID（Botにロールの管理権限が必要） |
| GitHub PAT | `GH_TOKEN` | Actions: Read and write のみでよい（manifest更新はActions側GITHUB_TOKEN） |

Botには「チャンネルの管理」「メッセージの送信」等の権限が必要。
パネル投稿: `DISCORD_TOKEN=... python bot/post_panels.py <channel_id>...`

## データ永続化（アップデートで消さないために）

データファイルはコードと分離してある。**コード更新のWebアップロードでは
以下を上書き・削除しないこと**（アップロード対象から常に除外）:

- `bot/data/history.json` — 解析履歴（Actionsがコミットバック）
- `bot/data/failed_jobs.json` — 失敗ジョブの再試行用source記録（直近50件）
- `bot/data/user_settings.json` — ユーザー設定（ランキング掲載ON/OFF。`/mystats` ボタン→`user-data.yml` が更新）
- `shared/pro_library/manifest.json` — プロ動画（管理者パネル/Actionsが更新。
  Web/iOSと共有するため場所は変えない）
- `bot/backups/` — 週次スナップショット（`weekly.yml` が history/manifest を
  `bot/backups/<日付>/` へ保存、直近8世代保持）

仕組み:
- データを書き込むワークフロー（analyze / admin / weekly）は同じ
  concurrency group `discord-data-write` で直列化され、コミットバックは
  `bot/commit_back.sh`（push競合時はrebase再試行、historyはentry idで
  unionマージ）を通るので、競合で履歴が消えることはない。
- 復元は `bot/backups/<日付>/` のファイルを元の場所へコピーしてコミット。
- 新しいデータファイルを作る場合は `bot/data/` 配下に置き、この除外リストに足す。

## 改善バッチ2（2026-12-25）

- **検出率ゲート**: 骨格検出率40%未満は採点せず、撮影のコツ付きEmbedを返す
  （履歴にも保存しない）。
- **結果Embed**: スコア帯で色分け（85+緑/70+青/50+アンバー/未満赤、PBは緑）、
  inline 3列（今回/自己ベスト比/最優先改善）。
- **🔁 L/R反転で再解析**: 結果ボタン（所有者/管理者のみ）。履歴entryに
  元動画URL等を保存し、水平反転（利き手入替）で再解析する。Discord CDN
  URLの期限が切れた旧結果では再アップロードが必要。
- **全体共有の確認**: 共有ボタン→ephemeral確認（共有する/やめる）→実体コピー。
- **token失効フォールバック**: 完了編集が401/404ならBot tokenでチャンネルへ
  直接投稿（`bot/interaction_notify.py`、run_job/share/admin共通）。
- **ジャンル選択セレクト**: プライベートチャンネル案内のみにString Select（共有チャンネルのパネルには置かない）。
  選択はWorkerメモリに15分保持され、次の `/analyze` で drill 省略時に
  自動適用される（1回で消費、drill明示が優先、次にチャンネル既定
  `CHANNEL_GENRE_MAP`、最後に自動分類）。選んだら動画添付だけ。
  旧パネルのセレクトを共有チャンネルで押した場合は、プライベート作成ボタン付きで誘導する。
- **CIスモークテスト**: `.github/workflows/test.yml`（push/PR時）。
  `node --test bot/tests/worker.test.mjs`（署名・ボタン・所有者検証のモック）と
  `python -m unittest discover -s bot/tests`（ゲート・Embed・フォールバック等、
  MediaPipe実解析なし）。

## 改善バッチ5（2026-12-25）

- **プライベートチャンネル自動整理**: `weekly.yml` が
  `bot/cleanup_private.py` を実行。7日以上未使用の `private-*`
  チャンネルはまず警告（チャンネル内投稿＋所有者へDM、topicに
  `cleanup-warned:<日付>` を刻印）、次週も未使用ならDM後に削除する
  2段階方式。警告後に使えば刻印は自動で外れる。いきなり消えることはない。
  手動確認は `DISCORD_TOKEN=... python bot/cleanup_private.py --dry-run`。
- **`/leaderboard [drill]`**: 全ユーザーの種目別ベストTOP5
  （ユーザーごとの最高点のみ、🥇🥈🥉表示）。ephemeral表示で、
  プライベート解析の結果リンクは出さないので共有範囲はスコアと日付だけ。
- **🎬 次のドリル動画リンク**: 解析結果の弱点ドリル欄に、
  最弱軸に合わせたYouTube検索リンクを自動付与（`bot/drills.py` の
  `VIDEO_QUERIES`、種目×軸で検索語を切替）。
- **Botプロフィール設定**: `DISCORD_TOKEN=... python bot/set_profile.py`
  でBotのbio（190字）とアプリ説明（400字）をREST APIで更新。
  `--dry-run` で送信前確認。ステータス（プレゼンス）文はGateway接続が
  必要なためRESTでは設定できず、サーバーレス構成ではbioに集約している。

## 権限・無料枠まとめ（最終）

- **Bot権限**: チャンネルの管理（プライベート作成/削除・自動整理）、
  メッセージ送信・埋め込み・添付、スレッド作成、メッセージ履歴の閲覧。
  管理者権限は不要。MESSAGE CONTENT INTENTは常駐版（main.py）用で、
  サーバーレス版はInteractionsのみで動く。
- **無料枠**: Cloudflare Workers無料枠（10万req/日）＋公開リポジトリの
  GitHub Actions（無料）＋Discord Bot（無料）で完全無料・クレカ不要。
  課金しうるのは `GEMINI_API_KEY` を入れて `/iq`・`/match` を使う場合のみ
  （Geminiにも無料枠あり）。1日の解析上限100件・1人1分1本の
  クールダウンで無料枠を守っている。
- **データ保護**: 上記「データ永続化」の通り、履歴・プロ動画・
  バックアップはコード更新のアップロード対象から常に除外する。

## 残課題（2026-12-25 最終監査時点）
- Gemini APIキー未設定のため /iq・/match は設定案内のみ（キー登録で有効化）。
- 実動画・複数ユーザーでの通し確認は未実施（dry-run・モックテストは全通過）。
- interaction token が公開リポジトリの Actions 実行画面から見える可能性（有効期限15分）。気になる場合は private 化か暗号化を検討。
- プロ動画追加は外部URL記録のみ。実ファイル取り込み＋骨格JSON生成は将来課題。
- 旧 bot/history.json は bot/data/history.json への移行確認後に削除可。
- Worker の DISCORD_TOKEN 未設定時はボタン系が設定案内を返す（設定済み前提）。

## 改善バッチ8（2026-12-25）

- **スコアカードPNG改善**: 3パネル化（総合ゲージ/5軸レーダー/指標表）、
  タイトルは幅に合わせて自動縮小、軸ラベルは名前＋点数の2段積みで
  頂点・他ラベルと重ならない配置、凡例と最弱軸表示を追加。
- **キーフレーム画像**: 列ごとに番号＋イベント名＋時刻のバッジ、
  MINE/PROバッジ（氷上でも読める暗色ピル）、列・行の区切り線、
  レターボックスの黒帯を削減。
- **`/pro` ジャンル絞り込み**: `genre` オプション追加
  （スケート/ハンドリング/スケート+ハンドリング/シュート/パス）。
  組み込み動画は種目の候補集合で、カスタム動画は明示genreで判定。
  `drill` との併用はAND。**コマンド再登録が必要**。
- **🔁 再試行ボタン**: 解析失敗・検出率ゲート・Actionsインフラ失敗の
  エラーEmbedに付く。失敗時のsource（動画URL・ジャンル・focus・利き手等）を
  `bot/data/failed_jobs.json`（直近50件）に記録してコミットバックし、
  Workerが所有者/管理者検証＋日次クォータの上で同じ入力を再dispatchする。
  記録の反映前（ジョブ終了直後）に押すと「少し待ってから」と案内する。
  Discord CDN URL期限切れ後は再アップロードが必要。

## 改善バッチ9（2026-12-25、最終）

- **ランキング掲載ON/OFF＋記録全削除**: `/mystats` にボタン追加。
  掲載OFFのユーザーは `/leaderboard` と週次サマリーの
  リーダーボードから除外される（既定はON）。設定・削除は
  Worker→`user-data.yml`（`bot/user_data_job.py`）経由で
  `bot/data/user_settings.json` 等を更新してコミットバックする
  （削除時は `HM_SKIP_MERGE=1` でunionマージによる復活を防止）。
  全削除は確認ボタン付きで、解析・クイズ・失敗記録と設定を消す。
  投稿済みDiscordメッセージと週次バックアップ（最大8世代）は残る。
- **緊急メンテナンスモード**: Worker変数 `MAINTENANCE_MESSAGE` に
  案内文を設定すると、新規解析（`/analyze`・`/iq`・`/match` と
  L/R反転・再試行ボタン）をephemeral案内で止める。管理者は除外
  （復旧確認用）、即答コマンド（help/mystats/quiz等）は通常通り。
  KV不要。設定・解除は `worker/wrangler.toml` のコメント参照、
  現在の状態は `/admin` パネルに表示される。
- **プロ未登録ジャンルの単体解析**: プロ動画が未登録
  （manifestから削除・実ファイル無し・外部URLのみ）の種目は、
  プロ比較動画を省略してスコア・骨格・キーフレーム（自分のみ）・
  改善キューだけ返すフォールバックで解析が止まらない。
- **初回ユーザー3ステップ案内**: `/help`、プライベートチャンネル
  作成時、記録なしの `/mystats`、初回解析結果に表示。

## UX改善（2026-12-25深夜）

- **チャンネルの意味づけ**: コマンドごとに使えるチャンネルを固定し、
  対象外ではephemeralで正しいチャンネルへリンク付き誘導する。
  `/analyze`=🎯-form-inbox/📌-はじめに/🔒プライベート、
  `/iq`・`/match`=🧠-match-iq/🔒プライベート、
  `/pb`・`/leaderboard`・`/mystats`=📈-growth-log/📌-はじめに/🔒プライベート、
  `/admin`=🛠️-admin-panel（管理者はロックアウト防止のため誘導対象外）。
  `/help`・`/pro`・`/quiz` はどこでも可。プライベートチャンネルは
  カテゴリID/`private-`名で判定し、スレッドは親チャンネルの役割を継ぐ
  （判定失敗時は通す）。チャンネルIDは `worker/wrangler.toml` の
  `*_CHANNEL_ID` 変数で上書き可（既定値はWorker内蔵）。
- **比較対象（プロ動画）の選択**: `/analyze` の `pro_mode` で
  自動（種目デフォルト）/テンプレート（`pro_template` でmanifestから選択）/
  自前プロ（`pro_video` 添付を同じパイプラインで解析して比較）を選べる。
  テンプレート不明・外部URLのみ・自前プロ検出不良時は自動選択へ
  フォールバックし、結果に注記する。結果画面のセレクト/ボタンからも
  同じ動画で比較対象だけ変えて再解析できる（自前プロは添付が要るため
  `/analyze` への案内）。**コマンド再登録とパネル再投稿が必要**。

## UX改善2（2026-12-25深夜）

- **受付チャンネルのスパム防止**: 🎯-form-inbox / 📌-はじめに は受付専用。
  `/analyze` はプライベートチャンネル/スレッド内のみ実行でき、共有チャンネルで
  実行するとephemeralで「🔒 プライベート解析チャンネルを作る」ボタン付き案内を返す
  （管理者はロックアウト防止のため従来通り対象外）。ジャンルセレクトは
  プライベート内案内へ移し、受付パネルはボタン中心にした。
- **初見向け文言**: `/analyze` の説明・オプション説明を【必須】/【任意】明記に平易化し、
  `/help` を3ステップ（①専用チャンネルを作る ②動画添付だけ ③数分待つ）＋
  任意項目の説明に書き直した。**コマンド再登録が必要**。
- **チャンネル別パネル**: `bot/post_panels.py --kind home|form_inbox|match_iq|growth_log|admin`
  で各チャンネル専用の案内パネルを投稿できる。**パネル再投稿が必要**
  （旧パネルは削除してから新パネルを投稿する）。

## 入室認証（ロール付与）

- **認証パネル**: `bot/post_panels.py --kind verify <channel_id>` で
  認証チャンネルに「✅ 認証する」ボタン付きパネルを投稿する。
  押すとWorkerがDiscord RESTで認証済みロール（Worker変数
  `VERIFIED_ROLE_ID`）を付与し、ephemeralで完了を返す。
  すでに付与済みの場合はAPIを呼ばず「認証済み」と返す。
- **前提**: Botに「ロールの管理」権限が必要で、Botのロールが
  認証ロールより上にないと付与が403で失敗する（その旨を
  ephemeralで案内する）。`VERIFIED_ROLE_ID` 未設定時も設定不足を
  案内するだけで落ちない。
- **チャンネル権限**: 認証前は認証チャンネルだけ見え、認証後に
  全チャンネルが見える形は、サーバー側のチャンネル権限上書き
  （@everyoneは閲覧拒否、認証ロールは許可）で作る。荒らし防止の
  送信可否もチャンネルごとに同様に設定する。
