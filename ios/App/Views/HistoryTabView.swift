import Charts
import HockeyMotionCore
import SwiftUI
import UniformTypeIdentifiers

public struct HistoryTabView: View {
    @ObservedObject var store: LibraryStore
    public var onComparePast: (AnalysisResult) -> Void

    @State private var showExporter = false
    @State private var showImporter = false
    @State private var exportDoc: HyMotionJSONDocument?
    @State private var syncStatus = ""

    private let cyan = Color(red: 0.133, green: 0.827, blue: 0.933)
    private let green = Color(red: 0.290, green: 0.871, blue: 0.502)

    public var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 14) {
                    VStack(alignment: .leading, spacing: 8) {
                        HStack {
                            Text("成長トレンド").font(.subheadline.bold())
                            Spacer()
                            Button("JSON読込") { showImporter = true }.buttonStyle(.bordered).font(.caption.bold())
                        }
                        if store.history.isEmpty {
                            Text("解析を保存すると、総合スコアとルックアップ率の推移がグラフ表示されます。")
                                .font(.caption).foregroundColor(.secondary).padding(.vertical, 24)
                        } else {
                            let ordered = Array(store.history.reversed())
                            Chart {
                                ForEach(Array(ordered.enumerated()), id: \.offset) { idx, doc in
                                    LineMark(x: .value("Session", idx + 1), y: .value("Score", Double(doc.scores.overall)), series: .value("M", "総合スコア"))
                                        .foregroundStyle(cyan)
                                    LineMark(x: .value("Session", idx + 1), y: .value("LookUp", doc.summary.look_up_ratio * 100.0), series: .value("M", "ルックアップ%"))
                                        .foregroundStyle(green)
                                }
                            }
                            .chartYScale(domain: 0...100)
                            .frame(height: 170)
                        }
                    }
                    .padding(12)
                    .background(Color(white: 0.08))
                    .cornerRadius(14)

                    VStack(alignment: .leading, spacing: 8) {
                        Text("過去の練習ログ (\(store.history.count)件)").font(.subheadline.bold())
                        ForEach(store.history) { doc in
                            VStack(alignment: .leading, spacing: 6) {
                                HStack {
                                    Text(doc.meta.title ?? doc.meta.technique).font(.subheadline.bold())
                                    Spacer()
                                    Text("\(doc.scores.overall) pt").font(.caption.bold().monospacedDigit()).foregroundColor(cyan)
                                }
                                Text("\(hockeyTechniqueLabels[doc.meta.technique] ?? doc.meta.technique) ・ 膝 \(Int(doc.summary.avg_knee_angle))° ・ 視野 \(Int(doc.summary.look_up_ratio * 100))%")
                                    .font(.caption2).foregroundColor(.secondary)
                                HStack {
                                    Button("過去の自分と比較") { onComparePast(doc) }
                                        .buttonStyle(.borderedProminent).tint(cyan).foregroundColor(.black).font(.caption.bold())
                                    Button("JSON出力") {
                                        exportDoc = HyMotionJSONDocument(doc: doc)
                                        showExporter = true
                                    }
                                    .buttonStyle(.bordered).font(.caption.bold())
                                    Button("削除", role: .destructive) { store.deleteSession(id: doc.id) }
                                        .buttonStyle(.bordered).font(.caption.bold())
                                }
                            }
                            .padding(10)
                            .background(Color(white: 0.05))
                            .cornerRadius(10)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(12)
                    .background(Color(white: 0.08))
                    .cornerRadius(14)

                    DisclosureGroup("オプション: GitHubクラウド同期") {
                        VStack(spacing: 8) {
                            TextField("owner/repo", text: $store.syncRepo).textFieldStyle(.roundedBorder)
                            TextField("path (例: user_sync/history.json)", text: $store.syncPath).textFieldStyle(.roundedBorder)
                            SecureField("GitHub Token (任意)", text: $store.syncToken).textFieldStyle(.roundedBorder)
                            HStack {
                                Button("Push") {
                                    store.persistSyncSettings()
                                    Task {
                                        do { let n = try await store.pushToGitHub(); syncStatus = "送信完了: \(n)件" }
                                        catch { syncStatus = error.localizedDescription }
                                    }
                                }.buttonStyle(.borderedProminent).tint(cyan).foregroundColor(.black)
                                Button("Pull") {
                                    store.persistSyncSettings()
                                    Task {
                                        do { let n = try await store.pullFromGitHub(); syncStatus = "取得完了: \(n)件" }
                                        catch { syncStatus = error.localizedDescription }
                                    }
                                }.buttonStyle(.bordered)
                            }
                            if !syncStatus.isEmpty { Text(syncStatus).font(.caption2).foregroundColor(.secondary) }
                        }
                        .padding(.top, 8)
                    }
                    .padding(12)
                    .background(Color(white: 0.08))
                    .cornerRadius(14)
                }
                .padding()
            }
            .background(Color(red: 0.035, green: 0.051, blue: 0.078))
            .navigationTitle("履歴・成長")
            .navigationBarTitleDisplayMode(.inline)
            .fileExporter(isPresented: $showExporter, document: exportDoc, contentType: .json, defaultFilename: "clip.hymotion.json") { _ in }
            .fileImporter(isPresented: $showImporter, allowedContentTypes: [.json]) { result in
                if case .success(let url) = result {
                    let ok = url.startAccessingSecurityScopedResource()
                    defer { if ok { url.stopAccessingSecurityScopedResource() } }
                    if let data = try? Data(contentsOf: url),
                       let doc = try? JSONDecoder().decode(AnalysisResult.self, from: data) {
                        store.saveSession(doc)
                    }
                }
            }
        }
    }
}
