# HockeyMotion 使い方（walkthrough）

ホッケー＆インラインスケートの練習動画を、プロのお手本と視覚的・定量的に比較する統合アプリ。
普段は完全ローカル・ゼロ設定で完結し、必要なときだけ1セルColabで高精度追跡ができる。

## すぐ使う（ブックマーク推奨）

- 🌐 Web版（オフラインPWA・4タブ）: https://kentotanaka22209.github.io/HockeyMotion/
- 📱 iOS / iPadOS版（`.ipa`）: https://github.com/kentotanaka22209/HockeyMotion/releases/latest
  - `HockeyMotion-unsigned.ipa` を SideStore / AltStore / Sideloadly / Feather / TrollStore でサイドロード
  - 対応: iOS / iPadOS 18+（Universal、iPhone・iPad両対応）
- ☁ 任意・1セル完結Colab（CoTracker3高精度）: https://colab.research.google.com/github/kentotanaka22209/HockeyMotion/blob/main/colab/ultra_analyze.ipynb
- 📦 リポジトリ: https://github.com/kentotanaka22209/HockeyMotion

## 4タブの使い方

### 🎥 解析
1. 練習動画（10〜20秒、60〜120fps推奨）を1タップで選ぶ。サンプル実演でも試せる。
2. 全6種目（フォワードストライド / クロスオーバー / スティックハンドリング / リスト・スナップショット / スラップ・ワンタイマー / スイープ・ハードパス）を自動判定し、プロ実写＋骨格とDTW同期比較する。
3. 100点満点の総合スコアと5軸レーダー（姿勢・低さ / 可動域・出力 / 視野 / テンポ・リリース / 安定性・対称性）で弱点を確認。
4. 重要シーン（タメ開始・最大バックスイング・リリース・最深スタンス・ヘッドダウン）の自動頭出しピンでワンタップ移動。
5. シュート＆パス5指標（体重移動速度 / トップハンド引き出し幅 / リリース姿勢 / クイックリリース時間 / リリース時ヘッドアップ率）を確認。
6. 自分（実写＋骨格）vs プロ（実写＋骨格）の同期再生を `compare.mp4` として端末内で書き出し可能。

### ⚡ ライブ練習
- カメラを三脚に置いて練習開始。日本語音声コーチ（「ヘッドアップ！」「腰を落として！」）とビープ、画面外周のネオン発光（緑=良好 / 黄=膝が高い / 赤=下向き）で、数メートル先からでも状態が分かる。
- 連続ヘッドアップ秒数（自己ベスト表示）と切り返し／レップ回数を自動カウント。
- 練習停止直後に「一番下を向いた／腰が浮いたワースト3場面」を自動リプレイ。

### ⭐ プロお手本
- 実写プロお手本6種目（MP4＋骨格JSON）を最初から同梱。
- カメラロールや画面録画のプロ動画も、アプリ内で1タップ登録すれば端末内で骨格抽出して実写＋JSONのお手本として保存できる（Colab不要）。好きなプロ動画へいつでも差し替え可能。
- 注意: 同梱クリップのうち Wikimedia 由来の Capitals クリップは屋外ストリートホッケーのイベント映像。`pro_wrist_shot_side` は氷上NHL（Kuznetsov）、`pro_handling_front` は屋内インライン実写。気になる種目は1タップ登録で自分の好きなプロ動画に差し替えて使うのがおすすめ。

### 📈 履歴・成長
- 過去の練習ログと成長トレンド（スコア・膝角・ルックアップ推移）を確認し、「過去の自分」と即比較。
- `.hymotion.json` v2 を AirDrop / Files / ブラウザ入出力で共有可能。任意でGitHub Contents API同期（iPhone / iPad / PC間）も設定できる（デフォルトは完全ローカル、トークンはブラウザの localStorage のみに保存）。

## オプション: 1セルColab（超高精度）
普段は不要。パック＆ブレード追跡を CoTracker3 + MediaPipe Heavy で最高精度にしたいときだけ使う。
1. 上のColabリンクを開く。
2. 1セルを実行し、動画を1本ドロップする（Google Driveマウントもフォルダ管理も不要）。
3. 解析済み `.hymotion.json` をダウンロードして、Web / iOSアプリに読み込む。

## 旧リポジトリとの関係
- `hockey-motion-analyzer`（最初期・半自動Colab＋比較ビューア）、`hockey-motion-pwa`（ルートA・端末内PWA）、`hockey-motion-auto-colab`（ルートB・全自動Colab＋Hubポータル）の3つに分散していた機能を、本モノレポ `HockeyMotion` に統合・簡略化した。
- 旧Pages URLは当面そのまま残るが、新規利用は本モノレポのURLを使う。

## 開発者向け
- Webコア単体テスト: `node --test web/tests/core.test.mjs`
- iOS単体テスト: `cd ios && swift test`（HockeyMotionCore）
- iOSビルド＆リリース: GitHub Actions `build-ios-ipa.yml`（macos-15、XcodeGen、unsigned IPA、Release `v1.0.0` へ自動公開）
- Web公開: GitHub Actions `deploy-web.yml`（GitHub Pages）
- 構成: `shared/`（共通ルール＋プロお手本）、`web/`（PWA）、`ios/`（SwiftUI + Vision）、`colab/`（1セル）、`scripts/`（プロライブラリ構築等）

## FAQ

### Q. iOS版（`.ipa`）はどうやってインストールしますか？
[GitHub Releases](https://github.com/kentotanaka22209/HockeyMotion/releases/latest) から `HockeyMotion-unsigned.ipa` をダウンロードし、SideStore / AltStore / Sideloadly / Feather / TrollStore でサイドロードします（無料Apple Accountの場合は7日ごとの再署名が必要）。手間を省きたい場合はSafariで [Web PWA](https://kentotanaka22209.github.io/HockeyMotion/) を開き、「共有」→「ホーム画面に追加」でも使えます。

### Q. 1セルColabはいつ使えばいいですか？
普段の練習はWeb PWA / iOSアプリで完結します。Colabは、パックやスティックの隠れが多い映像をCoTracker3で高精度追跡したいときだけ使う任意機能です。

### Q. プロのお手本は差し替えられますか？
はい。「⭐ プロお手本」タブでカメラロールや画面録画のプロ動画を1タップ登録すると、端末内で骨格抽出して実写＋JSONのお手本として保存できます。同梱クリップが気になる種目はこれで差し替えてください。

### Q. オフラインでも使えますか？
Web PWA / iOSアプリはオフラインファーストで、初回ロード後はリンク内など電波の届かない場所でも解析・ライブ練習ができます。Colabやアプリ更新には接続が必要です。

### Q. データは端末間で同期されますか？
デフォルトは完全ローカルです。`.hymotion.json` v2 をAirDrop / Filesで共有するか、任意のGitHub Contents API同期を設定するとiPhone / iPad / PC間で履歴を共有できます。
