import AVFoundation
import SwiftUI

struct CameraPreviewRepresentable: UIViewRepresentable {
    let session: AVCaptureSession

    final class PreviewView: UIView {
        override static var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }
        var previewLayer: AVCaptureVideoPreviewLayer { layer as! AVCaptureVideoPreviewLayer }
    }

    func makeUIView(context: Context) -> PreviewView {
        let v = PreviewView()
        v.previewLayer.videoGravity = .resizeAspectFill
        v.previewLayer.session = session
        return v
    }

    func updateUIView(_ uiView: PreviewView, context: Context) {
        if uiView.previewLayer.session !== session {
            uiView.previewLayer.session = session
        }
    }
}

public struct LiveCoachTabView: View {
    public let settings: AnalyzerSettings
    @StateObject private var coach = LiveCameraService()

    private let green = Color(red: 0.290, green: 0.871, blue: 0.502)
    private let cyan = Color(red: 0.133, green: 0.827, blue: 0.933)

    private var borderColor: Color {
        switch coach.glowState {
        case .good: return green
        case .warn: return .yellow
        case .bad: return .red
        case .idle: return .white.opacity(0.2)
        }
    }

    public var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 14) {
                    HStack(spacing: 8) {
                        Button {
                            coach.headPitchThreshold = settings.headDownPitch
                            coach.kneeAlertThreshold = settings.liveKneeAlertDeg
                            coach.cooldownSec = settings.voiceCooldownSec
                            if coach.isRunning { coach.stop() } else { coach.start() }
                        } label: {
                            Label(coach.isRunning ? "ストップ" : "ライブ開始", systemImage: coach.isRunning ? "stop.fill" : "camera.fill")
                                .font(.subheadline.bold())
                                .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.borderedProminent)
                        .tint(coach.isRunning ? .red : cyan)
                        .foregroundColor(.black)

                        Button { coach.flipCamera() } label: {
                            Image(systemName: "arrow.triangle.2.circlepath.camera")
                        }
                        .buttonStyle(.bordered)

                        Toggle("音声", isOn: $coach.voiceEnabled)
                            .labelsHidden()
                    }

                    ZStack {
                        CameraPreviewRepresentable(session: coach.session)
                        LiveNormalizedSkeletonView(pose: coach.latestPose, color: borderColor)
                        VStack {
                            Text(coach.statusText)
                                .font(.subheadline.bold())
                                .padding(.horizontal, 14)
                                .padding(.vertical, 6)
                                .background(.black.opacity(0.75))
                                .clipShape(Capsule())
                                .padding(.top, 12)
                            Spacer()
                            HStack(spacing: 6) {
                                hudBox("膝角", coach.currentKneeDeg.map { "\($0)°" } ?? "--°")
                                hudBox("視野", coach.headDown ? "DOWN" : "UP", color: coach.headDown ? .red : green)
                                hudBox("連続", String(format: "%.1fs", coach.headUpStreakSec))
                                hudBox("ベスト", String(format: "%.1fs", coach.bestStreakSec))
                                hudBox("回数", "\(coach.repCount)")
                            }
                            .padding(8)
                        }
                    }
                    .frame(height: 360)
                    .clipShape(RoundedRectangle(cornerRadius: 16))
                    .overlay(RoundedRectangle(cornerRadius: 16).stroke(borderColor, lineWidth: 10))
                    .shadow(color: borderColor.opacity(coach.glowState == .idle ? 0 : 0.6), radius: 18)

                    VStack(alignment: .leading, spacing: 8) {
                        Text("ワースト3瞬間リプレイ").font(.subheadline.bold())
                        if coach.worstMoments.isEmpty {
                            Text("ヘッドダウンや腰高が検出されると自動でスナップショットが記録されます。")
                                .font(.caption).foregroundColor(.secondary)
                        } else {
                            ForEach(Array(coach.worstMoments.enumerated()), id: \.element.id) { idx, snap in
                                HStack(spacing: 10) {
                                    if let img = snap.image {
                                        Image(uiImage: img)
                                            .resizable()
                                            .scaledToFill()
                                            .frame(width: 96, height: 60)
                                            .clipped()
                                            .cornerRadius(8)
                                    }
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text("#\(idx + 1) \(snap.reason)").font(.caption.bold()).foregroundColor(.red)
                                        Text("膝 \(snap.kneeDeg)° ・ \(snap.timeString)").font(.caption2).foregroundColor(.secondary)
                                    }
                                    Spacer()
                                }
                                .padding(8)
                                .background(Color(white: 0.08))
                                .cornerRadius(10)
                            }
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(12)
                    .background(Color(white: 0.08))
                    .cornerRadius(14)
                }
                .padding()
            }
            .background(Color(red: 0.035, green: 0.051, blue: 0.078))
            .navigationTitle("ライブ練習")
            .navigationBarTitleDisplayMode(.inline)
            .onDisappear { coach.stop() }
        }
    }

    private func hudBox(_ label: String, _ val: String, color: Color = .white) -> some View {
        VStack(spacing: 2) {
            Text(label).font(.system(size: 10)).foregroundColor(.secondary)
            Text(val).font(.system(size: 13, weight: .bold).monospacedDigit()).foregroundColor(color)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 6)
        .background(.black.opacity(0.75))
        .cornerRadius(8)
    }
}
