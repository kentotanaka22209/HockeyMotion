import SwiftUI

public struct AnalyzerSettings: Equatable {
    public var showMineSkeleton = true
    public var showProSkeleton = true
    public var showStickAndPuck = true
    public var headDownPitch: Double = 0.18
    public var liveKneeAlertDeg: Double = 122.0
    public var voiceCooldownSec: Double = 2.5

    public init() {}
}

public struct CustomizerSheetView: View {
    @Binding public var settings: AnalyzerSettings
    @Environment(\.dismiss) private var dismiss

    public init(settings: Binding<AnalyzerSettings>) {
        self._settings = settings
    }

    public var body: some View {
        NavigationStack {
            Form {
                Section("オーバーレイ表示") {
                    Toggle("自分の骨格を表示（シアン）", isOn: $settings.showMineSkeleton)
                    Toggle("プロの骨格を表示（オレンジ）", isOn: $settings.showProSkeleton)
                    Toggle("スティック・パック軌跡を表示", isOn: $settings.showStickAndPuck)
                }
                Section("判定しきい値") {
                    VStack(alignment: .leading) {
                        Text(String(format: "ヘッドダウン判定ピッチ: %.2f", settings.headDownPitch))
                        Slider(value: $settings.headDownPitch, in: 0.08...0.35, step: 0.01)
                    }
                    VStack(alignment: .leading) {
                        Text(String(format: "ライブ膝角アラート: %.0f°", settings.liveKneeAlertDeg))
                        Slider(value: $settings.liveKneeAlertDeg, in: 100...150, step: 1)
                    }
                    VStack(alignment: .leading) {
                        Text(String(format: "音声クールダウン: %.1f秒", settings.voiceCooldownSec))
                        Slider(value: $settings.voiceCooldownSec, in: 1.0...6.0, step: 0.5)
                    }
                }
            }
            .navigationTitle("表示・閾値カスタマイズ")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("完了") { dismiss() }
                }
            }
        }
        .preferredColorScheme(.dark)
    }
}
