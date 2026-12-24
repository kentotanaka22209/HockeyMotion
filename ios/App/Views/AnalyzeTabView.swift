import AVFoundation
import AVKit
import Charts
import HockeyMotionCore
import PhotosUI
import SwiftUI

struct CleanVideoLayerView: UIViewRepresentable {
    let player: AVPlayer

    final class PlayerHostView: UIView {
        override static var layerClass: AnyClass { AVPlayerLayer.self }
        var playerLayer: AVPlayerLayer { layer as! AVPlayerLayer }
    }

    func makeUIView(context: Context) -> PlayerHostView {
        let v = PlayerHostView()
        v.backgroundColor = .black
        v.playerLayer.videoGravity = .resizeAspect
        v.playerLayer.player = player
        return v
    }

    func updateUIView(_ uiView: PlayerHostView, context: Context) {
        if uiView.playerLayer.player !== player {
            uiView.playerLayer.player = player
        }
    }
}


private struct CompactSlider: View {
    @Binding var value: Double
    let range: ClosedRange<Double>
    var step: Double? = nil
    var tint: Color = .accentColor
    private let thumbSize: CGFloat = 16
    var body: some View {
        GeometryReader { geo in
            let span = max(0.0001, range.upperBound - range.lowerBound)
            let progress = max(0, min(1, (value - range.lowerBound) / span))
            let usableWidth = max(1, geo.size.width - thumbSize)
            let thumbX = progress * usableWidth
            ZStack(alignment: .leading) {
                Capsule().fill(Color.white.opacity(0.2)).frame(height: 4)
                Capsule().fill(tint).frame(width: thumbX + thumbSize * 0.5, height: 4)
                Circle().fill(Color.white).frame(width: thumbSize, height: thumbSize)
                    .shadow(color: .black.opacity(0.25), radius: 1, y: 1).offset(x: thumbX)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .contentShape(Rectangle())
            .gesture(DragGesture(minimumDistance: 0).onChanged { gesture in
                let clamped = max(0, min(1, (gesture.location.x - thumbSize * 0.5) / usableWidth))
                var next = range.lowerBound + clamped * span
                if let step, step > 0 { next = max(range.lowerBound, min(range.upperBound, (next / step).rounded() * step)) }
                value = next
            })
        }
        .frame(height: 28)
    }
}

private struct ChipFlowLayout: Layout {
    var spacing: CGFloat = 8
    var lineSpacing: CGFloat = 8
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let maxWidth = proposal.width ?? .infinity
        var x: CGFloat = 0; var y: CGFloat = 0; var rowHeight: CGFloat = 0; var usedWidth: CGFloat = 0
        for subview in subviews {
            let size = subview.sizeThatFits(.unspecified)
            if x > 0 && x + size.width > maxWidth { usedWidth = max(usedWidth, x - spacing); x = 0; y += rowHeight + lineSpacing; rowHeight = 0 }
            x += size.width + spacing; rowHeight = max(rowHeight, size.height)
        }
        usedWidth = max(usedWidth, max(0, x - spacing))
        return CGSize(width: proposal.width ?? usedWidth, height: y + rowHeight)
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX; var y = bounds.minY; var rowHeight: CGFloat = 0
        for subview in subviews {
            let size = subview.sizeThatFits(.unspecified)
            if x > bounds.minX && x + size.width > bounds.maxX { x = bounds.minX; y += rowHeight + lineSpacing; rowHeight = 0 }
            subview.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
            x += size.width + spacing; rowHeight = max(rowHeight, size.height)
        }
    }
}

public struct AnalyzeTabView: View {
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @ObservedObject var store: LibraryStore
    @Binding var settings: AnalyzerSettings
    @Binding var externalProSelection: ProLibraryItem?
    @Binding var externalPastCompare: AnalysisResult?

    @State private var analyzer = VisionVideoAnalyzer()
    @State private var pickerItem: PhotosPickerItem?
    @State private var surfacePreset = "auto"
    @State private var viewMode = 0 // 0 = Side-by-Side Real, 1 = Overlay
    @State private var selectedChartMetric = 0
    @State private var isAnalyzing = false
    @State private var progressMsg = ""
    @State private var progressVal = 0.0
    @State private var errorMsg: String?

    @State private var mineDoc: AnalysisResult?
    @State private var mineVideoURL: URL?
    @State private var proDoc: AnalysisResult?
    @State private var proVideoURL: URL?
    @State private var minePlayer = AVPlayer()
    @State private var proPlayer = AVPlayer()

    @State private var curFrame = 0
    @State private var offsetFrames = 0
    @State private var isPlaying = false
    @State private var relockMode = false
    @State private var showCustomizer = false
    @State private var exportedURL: URL?
    @State private var isExporting = false
    @State private var exportMsg = ""
    @State private var playTimer: Timer?

    private let cyan = Color(red: 0.133, green: 0.827, blue: 0.933)
    private let orange = Color(red: 0.984, green: 0.573, blue: 0.235)
    private let green = Color(red: 0.290, green: 0.871, blue: 0.502)
    private var stageHeight: CGFloat {
        if horizontalSizeClass == .regular { return 380 }
        return verticalSizeClass == .compact ? 200 : 240
    }

    public var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 14) {
                    // Action Strip
                    HStack(spacing: 8) {
                        PhotosPicker(selection: $pickerItem, matching: .videos) {
                            Label("動画を選ぶ", systemImage: "video.badge.plus")
                                .font(.subheadline.bold())
                                .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.borderedProminent)
                        .tint(cyan)
                        .foregroundColor(.black)

                        Button {
                            loadDemoSample()
                        } label: {
                            Label("サンプル実演", systemImage: "play.circle")
                                .font(.subheadline.bold())
                        }
                        .buttonStyle(.bordered)
                    }

                    // Surface chips
                    Picker("パック種別", selection: $surfacePreset) {
                        Text("自動").tag("auto")
                        Text("緑ビスケット").tag("inline_green")
                        Text("橙ボール").tag("inline_orange")
                        Text("黒パック").tag("ice_black")
                    }
                    .pickerStyle(.segmented)

                    if isAnalyzing {
                        VStack(alignment: .leading, spacing: 6) {
                            Text(progressMsg).font(.caption).foregroundColor(cyan)
                            ProgressView(value: progressVal).tint(cyan)
                        }
                        .padding(12)
                        .background(Color(white: 0.11))
                        .cornerRadius(12)
                    }

                    if let errorMsg {
                        Text(errorMsg).font(.caption).foregroundColor(.red).padding(8)
                    }

                    // Stage
                    if let doc = mineDoc, !doc.frames.isEmpty {
                        stageSection(doc: doc)
                        eventPinsSection(doc: doc)
                        scoreAndRadarSection(doc: doc)
                        diffsSection(doc: doc)
                        waveformSection(doc: doc)
                    } else {
                        VStack(spacing: 10) {
                            Image(systemName: "figure.hockey")
                                .font(.system(size: 42))
                                .foregroundColor(cyan)
                            Text("動画を1タップ選択、または「サンプル実演」")
                                .font(.headline)
                            Text("6種目（ストライド・クロスオーバー・ハンドリング・リスト/スラップショット・スイープパス）を端末内Visionで自動解析します。")
                                .font(.caption)
                                .foregroundColor(.secondary)
                                .multilineTextAlignment(.center)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(32)
                        .background(Color(white: 0.08))
                        .cornerRadius(14)
                    }
                }
                .padding()
                .padding(.bottom, 16)
            }
            .background(Color(red: 0.035, green: 0.051, blue: 0.078))
            .navigationTitle("HockeyMotion")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { showCustomizer = true } label: { Image(systemName: "slider.horizontal.3") }
                }
            }
            .sheet(isPresented: $showCustomizer) {
                CustomizerSheetView(settings: $settings)
            }
            .onChange(of: pickerItem) { _, newItem in
                guard let newItem else { return }
                Task { await handlePickedVideo(newItem) }
            }
            .onChange(of: externalProSelection) { _, item in
                guard let item else { return }
                applyProReference(item.doc, videoURL: item.videoURL)
                externalProSelection = nil
            }
            .onChange(of: externalPastCompare) { _, past in
                guard let past else { return }
                if mineDoc == nil {
                    mineDoc = past
                    proDoc = store.proItems.first?.doc
                    proVideoURL = store.proItems.first?.videoURL
                } else {
                    applyProReference(past, videoURL: nil)
                }
                externalPastCompare = nil
            }
            .onDisappear { stopPlayback() }
        }
    }

    @ViewBuilder
    private func stageSection(doc: AnalysisResult) -> some View {
        let mf = doc.frames[min(curFrame, doc.frames.count - 1)]
        let pIdx = proIndexFor(mineIdx: curFrame, doc: doc)
        let pf = (proDoc?.frames.isEmpty == false) ? proDoc?.frames[pIdx] : nil
        let mTrail = Array(doc.frames[max(0, curFrame - 10)...min(curFrame, doc.frames.count - 1)])

        VStack(spacing: 10) {
            HStack {
                Picker("表示", selection: $viewMode) {
                    Text("Side-by-Side").tag(0)
                    Text("Overlay").tag(1)
                }
                .pickerStyle(.segmented)

                Button { relockMode.toggle() } label: {
                    Image(systemName: "scope")
                        .foregroundColor(relockMode ? .black : cyan)
                }
                .buttonStyle(.bordered)
                .tint(relockMode ? cyan : .gray)
            }

            if relockMode {
                Text("左側の自分の動画上のパックを1回タップして再ロック")
                    .font(.caption2.bold())
                    .foregroundColor(cyan)
            }

            Group {
                if viewMode == 0 {
                    HStack(spacing: 3) {
                        GeometryReader { geo in
                            ZStack(alignment: .topLeading) {
                                CleanVideoLayerView(player: minePlayer)
                                SkeletonOverlayView(
                                    frame: mf,
                                    metaWidth: Double(doc.meta.video_width),
                                    metaHeight: Double(doc.meta.video_height),
                                    color: cyan,
                                    showSkeleton: settings.showMineSkeleton,
                                    showStick: settings.showStickAndPuck,
                                    trailFrames: mTrail
                                )
                                Text("MINE").font(.caption2.bold()).padding(4).background(.black.opacity(0.65)).foregroundColor(cyan).cornerRadius(4).padding(6)
                            }
                            .contentShape(Rectangle())
                            .gesture(SpatialTapGesture().onEnded { val in
                                guard relockMode else { return }
                                relockMode = false
                                handleRelockTap(location: val.location, containerSize: geo.size)
                            })
                        }

                        ZStack(alignment: .topLeading) {
                            CleanVideoLayerView(player: proPlayer)
                            if let pf, let pm = proDoc?.meta {
                                SkeletonOverlayView(
                                    frame: pf,
                                    metaWidth: Double(pm.video_width),
                                    metaHeight: Double(pm.video_height),
                                    color: orange,
                                    showSkeleton: settings.showProSkeleton,
                                    showStick: settings.showStickAndPuck
                                )
                            }
                            Text("PRO").font(.caption2.bold()).padding(4).background(.black.opacity(0.65)).foregroundColor(orange).cornerRadius(4).padding(6)
                        }
                    }
                } else {
                    ZStack(alignment: .topLeading) {
                        CleanVideoLayerView(player: minePlayer)
                        if let pf, let pm = proDoc?.meta {
                            SkeletonOverlayView(
                                frame: pf,
                                metaWidth: Double(pm.video_width),
                                metaHeight: Double(pm.video_height),
                                color: orange.opacity(0.8),
                                showSkeleton: settings.showProSkeleton,
                                showStick: false
                            )
                        }
                        SkeletonOverlayView(
                            frame: mf,
                            metaWidth: Double(doc.meta.video_width),
                            metaHeight: Double(doc.meta.video_height),
                            color: cyan,
                            showSkeleton: settings.showMineSkeleton,
                            showStick: settings.showStickAndPuck,
                            trailFrames: mTrail
                        )
                    }
                }
            }
            .frame(height: stageHeight)
            .clipShape(RoundedRectangle(cornerRadius: 12))

            // Controls
            HStack(spacing: 10) {
                Button { togglePlayback() } label: {
                    Image(systemName: isPlaying ? "pause.fill" : "play.fill")
                }
                .buttonStyle(.bordered)

                Button("-1F") { jumpTo(curFrame - 1) }.font(.caption.bold())
                CompactSlider(value: Binding(
                    get: { Double(curFrame) },
                    set: { jumpTo(Int($0)) }
                ), range: 0...Double(max(1, doc.frames.count - 1)), tint: cyan)
                Button("+1F") { jumpTo(curFrame + 1) }.font(.caption.bold())
                Text("\(curFrame + 1)/\(doc.frames.count)").font(.caption2.monospacedDigit()).foregroundColor(.secondary)
            }

            HStack {
                Text("DTW微調整: \(offsetFrames >= 0 ? "+" : "")\(offsetFrames)F").font(.caption2).foregroundColor(.secondary)
                CompactSlider(value: Binding(get: { Double(offsetFrames) }, set: { offsetFrames = Int($0); syncPlayers() }), range: -30...30, step: 1, tint: orange)
            }

            // Export compare.mp4
            HStack {
                Button {
                    Task { await exportCompareMP4(doc: doc) }
                } label: {
                    Label(isExporting ? exportMsg : "比較MP4を書き出し", systemImage: "square.and.arrow.up.on.square")
                        .font(.caption.bold())
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.bordered)
                .tint(green)
                .disabled(isExporting)

                if let exportedURL {
                    ShareLink(item: exportedURL) {
                        Label("共有", systemImage: "square.and.arrow.up").font(.caption.bold())
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(cyan)
                    .foregroundColor(.black)
                }
            }
        }
        .padding(12)
        .background(Color(white: 0.08))
        .cornerRadius(14)
    }

    @ViewBuilder
    private func eventPinsSection(doc: AnalysisResult) -> some View {
        ChipFlowLayout(spacing: 8, lineSpacing: 8) {
                ForEach(doc.events) { ev in
                    Button { jumpTo(ev.frame) } label: {
                        Text("\(ev.label) (\(String(format: "%.1fs", ev.t)))")
                            .font(.caption2.bold())
                            .padding(.horizontal, 10)
                            .padding(.vertical, 6)
                            .background(ev.severity == "warn" ? Color.yellow.opacity(0.2) : (ev.severity == "good" ? green.opacity(0.2) : cyan.opacity(0.2)))
                            .foregroundColor(ev.severity == "warn" ? .yellow : (ev.severity == "good" ? green : cyan))
                            .clipShape(Capsule())
                    }
                }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder
    private func scoreAndRadarSection(doc: AnalysisResult) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("総合フォームスコア & 5軸評価").font(.subheadline.bold())
                Spacer()
                Text(hockeyTechniqueLabels[doc.meta.technique] ?? doc.meta.technique)
                    .font(.caption2.bold())
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(cyan.opacity(0.18))
                    .foregroundColor(cyan)
                    .clipShape(Capsule())
            }
            HStack {
                ZStack {
                    Circle().stroke(Color.white.opacity(0.12), lineWidth: 10)
                    Circle()
                        .trim(from: 0, to: CGFloat(doc.scores.overall) / 100.0)
                        .stroke(cyan, style: StrokeStyle(lineWidth: 10, lineCap: .round))
                        .rotationEffect(.degrees(-90))
                    VStack(spacing: 0) {
                        Text("\(doc.scores.overall)").font(.title.bold().monospacedDigit())
                        Text("/100").font(.caption2).foregroundColor(.secondary)
                    }
                }
                .frame(width: 96, height: 96)
                RadarChartView(mineAxes: doc.scores.axes, proAxes: proDoc?.scores.axes)
            }
        }
        .padding(12)
        .background(Color(white: 0.08))
        .cornerRadius(14)
    }

    @ViewBuilder
    private func diffsSection(doc: AnalysisResult) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("改善フィードバック").font(.subheadline.bold())
            ForEach(doc.comparison?.diffs ?? []) { d in
                Button { jumpTo(d.worst_frame) } label: {
                    VStack(alignment: .leading, spacing: 4) {
                        HStack {
                            Text(d.label).font(.caption.bold()).foregroundColor(.white)
                            Spacer()
                            Text(d.severity == "bad" ? "要改善" : (d.severity == "warn" ? "注意" : "良好"))
                                .font(.caption2.bold())
                                .foregroundColor(d.severity == "bad" ? .red : (d.severity == "warn" ? .yellow : green))
                        }
                        Text(d.message).font(.caption).foregroundColor(.secondary).multilineTextAlignment(.leading)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(10)
                    .background(Color(white: 0.05))
                    .overlay(Rectangle().fill(d.severity == "bad" ? Color.red : (d.severity == "warn" ? Color.yellow : green)).frame(width: 4), alignment: .leading)
                    .cornerRadius(8)
                }
            }
        }
        .padding(12)
        .background(Color(white: 0.08))
        .cornerRadius(14)
    }

    @ViewBuilder
    private func waveformSection(doc: AnalysisResult) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("時系列波形").font(.subheadline.bold())
                Spacer()
                Picker("指標", selection: $selectedChartMetric) {
                    Text("膝角").tag(0)
                    Text("前傾").tag(1)
                    Text("顔ピッチ").tag(2)
                    Text("手首速度").tag(3)
                }
                .pickerStyle(.menu)
            }
            Chart {
                ForEach(doc.frames, id: \.idx) { f in
                    LineMark(x: .value("F", f.idx), y: .value("Val", chartVal(f)), series: .value("S", "Mine"))
                        .foregroundStyle(cyan)
                }
                if let pf = proDoc?.frames {
                    ForEach(0..<doc.frames.count, id: \.self) { i in
                        let pi = proIndexFor(mineIdx: i, doc: doc)
                        if pf.indices.contains(pi) {
                            LineMark(x: .value("F", i), y: .value("Val", chartVal(pf[pi])), series: .value("S", "Pro"))
                                .foregroundStyle(orange)
                                .lineStyle(StrokeStyle(dash: [5, 3]))
                        }
                    }
                }
                RuleMark(x: .value("Now", curFrame)).foregroundStyle(green)
            }
            .frame(height: 160)
        }
        .padding(12)
        .background(Color(white: 0.08))
        .cornerRadius(14)
    }

    private func chartVal(_ f: MotionFrame) -> Double {
        switch selectedChartMetric {
        case 0: return 0.5 * (f.metrics.l_knee_angle + f.metrics.r_knee_angle)
        case 1: return f.metrics.torso_lean_deg
        case 2: return f.metrics.head_pitch_score
        default: return f.metrics.wrist_vel
        }
    }

    private func proIndexFor(mineIdx: Int, doc: AnalysisResult) -> Int {
        guard let pf = proDoc?.frames, !pf.isEmpty else { return 0 }
        let dtw = doc.comparison?.dtw_align_map ?? []
        let base = dtw.indices.contains(mineIdx) ? dtw[mineIdx] : mineIdx
        return max(0, min(pf.count - 1, base + offsetFrames))
    }

    private func loadDemoSample() {
        guard let mine = store.proItems.first(where: { $0.doc.meta.technique == "wrist_shot" }) ?? store.proItems.first,
              let pro = store.proItems.first(where: { $0.doc.meta.clip_id != mine.doc.meta.clip_id }) ?? store.proItems.first else { return }
        var doc = mine.doc
        doc.meta.clip_id = "ios_demo_\(Int(Date().timeIntervalSince1970))"
        doc.meta.title = "サンプル実演（リストショット）"
        doc.comparison = ScoringEngine.compare(mineFrames: doc.frames, mineSummary: doc.summary, proTemplate: pro.doc, technique: doc.meta.technique, rules: store.rules)
        mineDoc = doc
        mineVideoURL = mine.videoURL
        proDoc = pro.doc
        proVideoURL = pro.videoURL
        if let u = mine.videoURL { minePlayer.replaceCurrentItem(with: AVPlayerItem(url: u)) }
        if let u = pro.videoURL { proPlayer.replaceCurrentItem(with: AVPlayerItem(url: u)) }
        curFrame = 0
        syncPlayers()
        store.saveSession(doc)
    }

    private func handlePickedVideo(_ item: PhotosPickerItem) async {
        isAnalyzing = true
        errorMsg = nil
        do {
            guard let movie = try await item.loadTransferable(type: MovieFileTransferable.self) else {
                throw VisionAnalyzerError.unreadableVideo
            }
            let defaultPro = store.proItems.first?.doc
            let result = try await analyzer.analyze(
                videoURL: movie.url,
                title: "練習クリップ",
                surfacePreset: surfacePreset,
                proTemplate: defaultPro,
                rules: store.rules,
                headDownPitch: settings.headDownPitch
            ) { msg, val in
                Task { @MainActor in self.progressMsg = msg; self.progressVal = val }
            }
            let matchedPro = store.proItems.first(where: { $0.doc.meta.technique == result.meta.technique }) ?? store.proItems.first
            var finalDoc = result
            if let mp = matchedPro {
                finalDoc.comparison = ScoringEngine.compare(mineFrames: finalDoc.frames, mineSummary: finalDoc.summary, proTemplate: mp.doc, technique: finalDoc.meta.technique, rules: store.rules)
                proDoc = mp.doc
                proVideoURL = mp.videoURL
                if let u = mp.videoURL { proPlayer.replaceCurrentItem(with: AVPlayerItem(url: u)) }
            }
            mineDoc = finalDoc
            mineVideoURL = movie.url
            minePlayer.replaceCurrentItem(with: AVPlayerItem(url: movie.url))
            curFrame = 0
            syncPlayers()
            store.saveSession(finalDoc)
        } catch {
            errorMsg = error.localizedDescription
        }
        isAnalyzing = false
    }

    private func applyProReference(_ target: AnalysisResult, videoURL: URL?) {
        proDoc = target
        proVideoURL = videoURL
        if let u = videoURL { proPlayer.replaceCurrentItem(with: AVPlayerItem(url: u)) }
        if var doc = mineDoc {
            doc.comparison = ScoringEngine.compare(mineFrames: doc.frames, mineSummary: doc.summary, proTemplate: target, technique: doc.meta.technique, rules: store.rules)
            mineDoc = doc
            syncPlayers()
        }
    }

    private func handleRelockTap(location: CGPoint, containerSize: CGSize) {
        guard let doc = mineDoc else { return }
        let pt = VideoCoordinateMapper.normalizedPoint(from: location, contentWidth: Double(doc.meta.video_width), contentHeight: Double(doc.meta.video_height), in: containerSize)
        if let updated = try? analyzer.relockPuck(frameIdx: curFrame, normalizedPoint: pt, existing: doc, proTemplate: proDoc, rules: store.rules, headDownPitch: settings.headDownPitch) {
            mineDoc = updated
        }
    }

    private func jumpTo(_ idx: Int) {
        guard let doc = mineDoc else { return }
        curFrame = max(0, min(doc.frames.count - 1, idx))
        syncPlayers()
    }

    private func syncPlayers() {
        guard let doc = mineDoc, !doc.frames.isEmpty else { return }
        let mf = doc.frames[min(curFrame, doc.frames.count - 1)]
        minePlayer.seek(to: CMTime(seconds: mf.video_t, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero)
        if let pf = proDoc?.frames, !pf.isEmpty {
            let pi = proIndexFor(mineIdx: curFrame, doc: doc)
            proPlayer.seek(to: CMTime(seconds: pf[pi].video_t, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero)
        }
    }

    private func togglePlayback() {
        if isPlaying {
            stopPlayback()
        } else {
            isPlaying = true
            playTimer = Timer.scheduledTimer(withTimeInterval: 1.0 / 24.0, repeats: true) { _ in
                guard let doc = mineDoc, !doc.frames.isEmpty else { return }
                curFrame = (curFrame + 1) % doc.frames.count
                syncPlayers()
            }
        }
    }

    private func stopPlayback() {
        isPlaying = false
        playTimer?.invalidate()
        playTimer = nil
    }

    private func exportCompareMP4(doc: AnalysisResult) async {
        isExporting = true
        exportMsg = "書き出し中..."
        do {
            let url = try await CompareVideoExporter.exportDualMP4(
                mineDoc: doc, mineVideoURL: mineVideoURL, proDoc: proDoc, proVideoURL: proVideoURL
            ) { p in
                Task { @MainActor in self.exportMsg = "書き出し \(Int(p * 100))%" }
            }
            exportedURL = url
            try? await CompareVideoExporter.saveToPhotos(url)
            exportMsg = "保存済み！"
        } catch {
            errorMsg = "MP4書き出し失敗: \(error.localizedDescription)"
        }
        isExporting = false
    }
}
