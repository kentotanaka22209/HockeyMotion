# HockeyMotion

ホッケー＆インラインスケート統合動作解析モノレポ。  
**普段の練習は完全ローカル・ゼロ設定（Web PWA / iOS・iPadOS 18+ ネイティブアプリ）で数秒完結**し、必要なときだけ1セルColab（CoTracker3）で超高精度追跡ができます。

- 🌐 **統一Webアプリ / オフラインPWA**: https://kentotanaka22209.github.io/HockeyMotion/
- 📱 **iOS / iPadOS ネイティブ版 (`.ipa`)**: https://github.com/kentotanaka22209/HockeyMotion/releases/latest
- ☁ **任意・1セル完結 Colab (CoTracker3)**: [Open in Colab](https://colab.research.google.com/github/kentotanaka22209/HockeyMotion/blob/main/colab/ultra_analyze.ipynb)
- 📖 **使い方**: [walkthrough.md](walkthrough.md)

## 機能一覧
- **全6種目自動判定**: `forward_stride` / `crossover` / `stickhandling` / `wrist_shot` / `slap_shot` / `sweep_pass`
- **100点総合フォームスコア & 5軸レーダーチャート**（姿勢・可動/移動・視野・テンポ/リリース・安定性）
- **重要シーン自動頭出しピン**（タメ開始・最大バックスイング・リリース・最深スタンス・ヘッドダウン）
- **⚡ ライブ練習モード**: 日本語音声アラート（`ヘッドアップ` / `腰を落として`）＋全画面ネオン枠＋連続ヘッドアップ＆切り返しカウンター＋ワースト3瞬間自動リプレイ
- **⭐ 実写プロお手本6本同梱 & 1タップ登録**: 端末内の動画をそのまま骨格抽出してプロお手本ライブラリに追加
- **🎬 比較MP4端末内書き出し**: 自分（実写＋シアン骨格）vs プロ（実写＋オレンジ骨格）をDTW同期で書き出し
- **📈 成長トレンド & クロスデバイス同期**: `.hymotion.json` v2（AirDrop / Files / ブラウザ入出力）＋任意GitHub Contents API同期

## ディレクトリ構成
- `shared/`: 全プラットフォーム共通 `biomechanics_rules.json` と軽量実写プロお手本（6本 MP4 + JSON）
- `web/`: 4タブ構成オフラインPWA（MediaPipe Pose Landmarker + LKオプティカルフロー/NCC/HSV/Kalman）
- `ios/`: `HockeyMotionCore` Swift Package + `XcodeGen` Universal iOS/iPadOS 18+ `SwiftUI` + Apple `Vision`/`AVFoundation`
- `colab/`: 任意・1セル完結 CoTracker3 ノートブック
- `scripts/`: 実写プロライブラリ構築・アイコン生成・Webステージング
