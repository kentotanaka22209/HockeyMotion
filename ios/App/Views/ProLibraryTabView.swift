import AVKit
import HockeyMotionCore
import PhotosUI
import SwiftUI

public struct ProLibraryTabView: View {
    @ObservedObject var store: LibraryStore
    public var onSelectForCompare: (ProLibraryItem) -> Void

    @State private var pickerItem: PhotosPickerItem?
    @State private var customTitle = ""
    @State private var importStatus = ""
    @State private var isImporting = false
    @State private var analyzer = VisionVideoAnalyzer()

    private let cyan = Color(red: 0.133, green: 0.827, blue: 0.933)
    private let orange = Color(red: 0.984, green: 0.573, blue: 0.235)

    public var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("＋ 自分のプロお手本を1タップ登録").font(.headline)
                        Text("端末内の動画をそのまま骨格抽出して、実写＋JSONのお手本ライブラリに追加します。")
                            .font(.caption).foregroundColor(.secondary)
                        TextField("タイトル（任意）", text: $customTitle)
                            .textFieldStyle(.roundedBorder)
                        PhotosPicker(selection: $pickerItem, matching: .videos) {
                            Label(isImporting ? importStatus : "動画を選んで登録", systemImage: "star.circle.fill")
                                .font(.subheadline.bold())
                                .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.borderedProminent)
                        .tint(cyan)
                        .foregroundColor(.black)
                        .disabled(isImporting)
                    }
                    .padding(14)
                    .background(Color(white: 0.08))
                    .cornerRadius(14)

                    ForEach(store.proItems) { item in
                        VStack(alignment: .leading, spacing: 8) {
                            HStack {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(item.doc.meta.title ?? item.doc.meta.clip_id).font(.subheadline.bold())
                                    Text(item.subtitle).font(.caption2).foregroundColor(.secondary)
                                }
                                Spacer()
                                Text("\(item.doc.scores.overall) pt")
                                    .font(.caption.bold().monospacedDigit())
                                    .padding(.horizontal, 8).padding(.vertical, 4)
                                    .background(orange.opacity(0.2))
                                    .foregroundColor(orange)
                                    .clipShape(Capsule())
                            }
                            HStack(spacing: 6) {
                                badge(hockeyTechniqueLabels[item.doc.meta.technique] ?? item.doc.meta.technique, cyan)
                                badge(item.doc.meta.camera_angle == "front" ? "正面" : "横", .green)
                                badge(item.doc.meta.handedness == "left" ? "左打ち" : "右打ち", .yellow)
                                if item.isCustom { badge("カスタム", .white) }
                            }
                            HStack {
                                Button("解析で比較に使う") { onSelectForCompare(item) }
                                    .buttonStyle(.borderedProminent)
                                    .tint(cyan)
                                    .foregroundColor(.black)
                                    .font(.caption.bold())
                                if item.isCustom {
                                    Button("削除", role: .destructive) { store.deleteCustomPro(id: item.id) }
                                        .buttonStyle(.bordered)
                                        .font(.caption.bold())
                                }
                            }
                        }
                        .padding(12)
                        .background(Color(white: 0.08))
                        .cornerRadius(14)
                    }
                }
                .padding()
            }
            .background(Color(red: 0.035, green: 0.051, blue: 0.078))
            .navigationTitle("プロお手本")
            .navigationBarTitleDisplayMode(.inline)
            .onChange(of: pickerItem) { _, newItem in
                guard let newItem else { return }
                Task { await registerVideo(newItem) }
            }
        }
    }

    private func badge(_ text: String, _ color: Color) -> some View {
        Text(text)
            .font(.caption2.bold())
            .padding(.horizontal, 8).padding(.vertical, 3)
            .background(color.opacity(0.16))
            .foregroundColor(color)
            .clipShape(Capsule())
    }

    private func registerVideo(_ item: PhotosPickerItem) async {
        isImporting = true
        importStatus = "読み込み中..."
        do {
            guard let movie = try await item.loadTransferable(type: MovieFileTransferable.self) else { return }
            let doc = try await analyzer.analyze(
                videoURL: movie.url,
                title: customTitle.isEmpty ? "カスタムプロお手本" : customTitle,
                rules: store.rules
            ) { msg, _ in
                Task { @MainActor in self.importStatus = msg }
            }
            try store.registerCustomPro(doc: doc, videoSourceURL: movie.url)
            customTitle = ""
            importStatus = "登録完了"
        } catch {
            importStatus = "失敗: \(error.localizedDescription)"
        }
        isImporting = false
    }
}
