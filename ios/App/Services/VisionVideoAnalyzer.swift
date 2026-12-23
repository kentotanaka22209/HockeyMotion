import AVFoundation
import CoreGraphics
import Foundation
import HockeyMotionCore
import UIKit
import Vision

public enum VisionAnalyzerError: LocalizedError {
    case unreadableVideo
    case noPoseDetected
    case noCache

    public var errorDescription: String? {
        switch self {
        case .unreadableVideo: return "動画の読み込みに失敗しました。MP4/MOV形式をお試しください。"
        case .noPoseDetected: return "人物の骨格を検出できませんでした。全身が映る明るい動画をお選びください。"
        case .noCache: return "再ロック用のフレームキャッシュがありません。動画を選び直してください。"
        }
    }
}

public final class VisionVideoAnalyzer {
    private var cachedFrames: [CGImage] = []
    private var cachedPoses: [[String: [Double]]] = []
    private var cachedSticks: [[String: [Double]]] = []
    private var cachedWidth: Double = 480
    private var cachedHeight: Double = 270
    private var cachedFps: Double = 30

    public init() {}

    public func analyze(
        videoURL: URL,
        title: String,
        surfacePreset: String = "auto",
        proTemplate: AnalysisResult? = nil,
        techniqueOverride: String = "auto",
        rules: BiomechanicsRules? = nil,
        headDownPitch: Double = 0.18,
        onProgress: @escaping (String, Double) -> Void = { _, _ in }
    ) async throws -> AnalysisResult {
        let asset = AVURLAsset(url: videoURL)
        let durCM = try await asset.load(.duration)
        let duration = min(20.0, max(0.5, CMTimeGetSeconds(durCM)))
        let fps: Double = duration > 12.0 ? 20.0 : 30.0
        let totalFrames = max(10, Int(floor(duration * fps)))

        let gen = AVAssetImageGenerator(asset: asset)
        gen.appliesPreferredTrackTransform = true
        gen.requestedTimeToleranceBefore = CMTime(seconds: 0.05, preferredTimescale: 600)
        gen.requestedTimeToleranceAfter = CMTime(seconds: 0.05, preferredTimescale: 600)
        gen.maximumSize = CGSize(width: 640, height: 640)

        var frames: [CGImage] = []
        var rawPoses: [[String: [Double]]?] = []
        let request = VNDetectHumanBodyPoseRequest()
        var w = 480.0
        var h = 270.0

        for i in 0..<totalFrames {
            let sec = min(duration - 0.02, Double(i) / fps)
            let cm = CMTime(seconds: sec, preferredTimescale: 600)
            guard let cg = try? gen.copyCGImage(at: cm, actualTime: nil) else { continue }
            w = Double(cg.width)
            h = Double(cg.height)
            frames.append(cg)

            let handler = VNImageRequestHandler(cgImage: cg, orientation: .up, options: [:])
            do {
                try handler.perform([request])
                if let obs = request.results?.first {
                    rawPoses.append(Self.convertVisionPose(obs, width: w, height: h))
                } else {
                    rawPoses.append(nil)
                }
            } catch {
                rawPoses.append(nil)
            }

            if i % 4 == 0 || i == totalFrames - 1 {
                onProgress("Vision骨格解析中 (\(i + 1)/\(totalFrames))...", 0.1 + 0.65 * Double(i + 1) / Double(totalFrames))
            }
        }

        guard !frames.isEmpty else { throw VisionAnalyzerError.unreadableVideo }
        let filledPoses = try Self.fillMissingPoses(rawPoses)

        onProgress("スティック・パック追跡中...", 0.82)
        let sticks = filledPoses.map { MetricsEngine.estimateStickPoints(posePx: $0, width: w, height: h) }
        let pucks = Self.trackPucks(frames: frames, poses: filledPoses, sticks: sticks, width: w, height: h, surfacePreset: surfacePreset, seed: nil)

        cachedFrames = frames
        cachedPoses = filledPoses
        cachedSticks = sticks
        cachedWidth = w
        cachedHeight = h
        cachedFps = fps

        onProgress("6種目判定・5軸スコア算出中...", 0.92)
        let attrs = AutoClassifier.detectAttributes(poseFrames: filledPoses, fps: fps)
        let range = AutoClassifier.detectActiveRange(poseFrames: filledPoses, fps: fps)
        let tech = techniqueOverride == "auto" ? attrs.technique : techniqueOverride
        let proHand = proTemplate?.meta.handedness ?? "right"
        let mirrorX = attrs.handedness != proHand

        let slicePoses = Array(filledPoses[range.start...range.end])
        let sliceSticks = Array(sticks[range.start...range.end])
        let slicePucks = Array(pucks[range.start...range.end])

        let computed = MetricsEngine.compute(
            poseFrames: slicePoses,
            stickFrames: sliceSticks,
            puckTracks: slicePucks,
            fps: fps,
            mirrorX: mirrorX,
            technique: tech,
            headDownPitch: headDownPitch,
            trimStart: range.start
        )
        let scores = ScoringEngine.computeScores(summary: computed.summary, technique: tech, rules: rules)
        let cmp = ScoringEngine.compare(mineFrames: computed.frames, mineSummary: computed.summary, proTemplate: proTemplate, technique: tech, rules: rules)

        let meta = ClipMeta(
            clip_id: "ios_\(Int(Date().timeIntervalSince1970))",
            title: title,
            surface: surfacePreset == "ice_black" ? "ice" : "inline",
            surface_preset: surfacePreset,
            technique: tech,
            camera_angle: attrs.cameraAngle,
            handedness: attrs.handedness,
            mirrored: mirrorX,
            fps: fps,
            frame_count: computed.frames.count,
            trim_start_frame: range.start,
            trim_end_frame: range.end,
            video_width: Int(w),
            video_height: Int(h),
            video_file: nil,
            scale_unit: "torso_length"
        )
        onProgress("完了", 1.0)
        return AnalysisResult(format_version: "hymotion-v2", meta: meta, scores: scores, summary: computed.summary, events: computed.events, frames: computed.frames, comparison: cmp)
    }

    public func relockPuck(
        frameIdx: Int,
        normalizedPoint: CGPoint,
        existing: AnalysisResult,
        proTemplate: AnalysisResult?,
        rules: BiomechanicsRules?,
        headDownPitch: Double = 0.18
    ) throws -> AnalysisResult {
        guard !cachedFrames.isEmpty else { throw VisionAnalyzerError.noCache }
        let gIdx = max(0, min(cachedFrames.count - 1, existing.meta.trim_start_frame + frameIdx))
        let sx = Double(normalizedPoint.x) * cachedWidth
        let sy = Double(normalizedPoint.y) * cachedHeight
        let pucks = Self.trackPucks(
            frames: cachedFrames, poses: cachedPoses, sticks: cachedSticks,
            width: cachedWidth, height: cachedHeight,
            surfacePreset: existing.meta.surface_preset ?? "auto",
            seed: (frameIdx: gIdx, x: sx, y: sy)
        )
        let s = max(0, min(cachedPoses.count - 1, existing.meta.trim_start_frame))
        let e = max(s, min(cachedPoses.count - 1, existing.meta.trim_end_frame))
        let computed = MetricsEngine.compute(
            poseFrames: Array(cachedPoses[s...e]),
            stickFrames: Array(cachedSticks[s...e]),
            puckTracks: Array(pucks[s...e]),
            fps: cachedFps,
            mirrorX: existing.meta.mirrored,
            technique: existing.meta.technique,
            headDownPitch: headDownPitch,
            trimStart: s
        )
        let scores = ScoringEngine.computeScores(summary: computed.summary, technique: existing.meta.technique, rules: rules)
        let cmp = ScoringEngine.compare(mineFrames: computed.frames, mineSummary: computed.summary, proTemplate: proTemplate, technique: existing.meta.technique, rules: rules)
        var updated = existing
        updated.scores = scores
        updated.summary = computed.summary
        updated.events = computed.events
        updated.frames = computed.frames
        updated.comparison = cmp
        return updated
    }

    public static func convertVisionPose(_ obs: VNHumanBodyPoseObservation, width: Double, height: Double) -> [String: [Double]] {
        let map: [(String, VNHumanBodyPoseObservation.JointName)] = [
            ("nose", .nose), ("l_eye", .leftEye), ("r_eye", .rightEye),
            ("l_ear", .leftEar), ("r_ear", .rightEar),
            ("l_shoulder", .leftShoulder), ("r_shoulder", .rightShoulder),
            ("l_elbow", .leftElbow), ("r_elbow", .rightElbow),
            ("l_wrist", .leftWrist), ("r_wrist", .rightWrist),
            ("l_hip", .leftHip), ("r_hip", .rightHip),
            ("l_knee", .leftKnee), ("r_knee", .rightKnee),
            ("l_ankle", .leftAnkle), ("r_ankle", .rightAnkle),
        ]
        var dict: [String: [Double]] = [:]
        for (key, jn) in map {
            if let pt = try? obs.recognizedPoint(jn), pt.confidence >= 0.15 {
                // Vision origin is bottom-left; flip Y to top-left screen coordinates
                dict[key] = [Double(pt.location.x) * width, (1.0 - Double(pt.location.y)) * height, Double(pt.confidence)]
            }
        }
        // Ensure core anchors exist
        let hipFallback = [width * 0.5, height * 0.55, 0.2]
        let lh = dict["l_hip"] ?? dict["r_hip"] ?? hipFallback
        let rh = dict["r_hip"] ?? dict["l_hip"] ?? hipFallback
        dict["l_hip"] = lh; dict["r_hip"] = rh
        let shFallback = [0.5 * (lh[0] + rh[0]), max(0, lh[1] - height * 0.22), 0.2]
        dict["l_shoulder"] = dict["l_shoulder"] ?? dict["r_shoulder"] ?? shFallback
        dict["r_shoulder"] = dict["r_shoulder"] ?? dict["l_shoulder"] ?? shFallback
        for k in ["l_elbow", "r_elbow", "l_wrist", "r_wrist", "l_knee", "r_knee", "l_ankle", "r_ankle", "nose", "l_eye", "r_eye", "l_ear", "r_ear"] {
            if dict[k] == nil {
                if k.contains("knee") || k.contains("ankle") { dict[k] = [lh[0], min(height, lh[1] + height * 0.22), 0.15] }
                else if k == "nose" || k.contains("eye") || k.contains("ear") { dict[k] = [shFallback[0], max(0, shFallback[1] - height * 0.08), 0.15] }
                else { dict[k] = shFallback }
            }
        }
        // Synthesize heel & foot along knee -> ankle extension vector
        for side in ["l", "r"] {
            let knee = dict["\(side)_knee"]!
            let ankle = dict["\(side)_ankle"]!
            let dx = ankle[0] - knee[0], dy = ankle[1] - knee[1]
            dict["\(side)_heel"] = [MathHelpers.clamp(ankle[0] + 0.08 * dx, 0, width), MathHelpers.clamp(ankle[1] + 0.08 * dy, 0, height), ankle[2]]
            dict["\(side)_foot"] = [MathHelpers.clamp(ankle[0] + 0.16 * dx + (side == "r" ? 8 : -8), 0, width), MathHelpers.clamp(ankle[1] + 0.16 * dy, 0, height), ankle[2]]
        }
        return dict
    }

    private static func fillMissingPoses(_ raw: [[String: [Double]]?]) throws -> [[String: [Double]]] {
        let valid = raw.enumerated().compactMap { $0.element != nil ? $0.offset : nil }
        guard !valid.isEmpty else { throw VisionAnalyzerError.noPoseDetected }
        var out: [[String: [Double]]] = []
        for i in 0..<raw.count {
            if let p = raw[i] { out.append(p); continue }
            let prev = valid.last(where: { $0 < i })
            let next = valid.first(where: { $0 > i })
            if let pIdx = prev, let nIdx = next {
                let a = Double(i - pIdx) / Double(nIdx - pIdx)
                let p0 = raw[pIdx]!, p1 = raw[nIdx]!
                var interp: [String: [Double]] = [:]
                for k in hockeyPoseKeys {
                    let v0 = p0[k] ?? [0, 0, 0.2], v1 = p1[k] ?? [0, 0, 0.2]
                    interp[k] = [v0[0] * (1 - a) + v1[0] * a, v0[1] * (1 - a) + v1[1] * a, max(0.2, v0[2] * (1 - a) + v1[2] * a)]
                }
                out.append(interp)
            } else if let pIdx = prev {
                out.append(raw[pIdx]!)
            } else {
                out.append(raw[next!]!)
            }
        }
        return out
    }

    private static func trackPucks(
        frames: [CGImage],
        poses: [[String: [Double]]],
        sticks: [[String: [Double]]],
        width: Double,
        height: Double,
        surfacePreset: String,
        seed: (frameIdx: Int, x: Double, y: Double)?
    ) -> [[Double]] {
        let n = frames.count
        var out = Array(repeating: [width * 0.5, height * 0.8, 0.5], count: n)
        var kf = Kalman2D(x: seed?.x ?? width * 0.5, y: seed?.y ?? height * 0.8, gain: 0.55)

        if let s = seed {
            kf.update(s.x, s.y, gainOverride: 1.0)
            out[s.frameIdx] = [s.x, s.y, 0.96]
            // Track forward then backward using blade + Kalman velocity smoothing
            for i in (s.frameIdx + 1)..<n {
                kf.predict()
                let bt = sticks[i]["blade_toe"] ?? [kf.x, kf.y, 0.6]
                let ux = 0.72 * kf.x + 0.28 * bt[0]
                let uy = 0.72 * kf.y + 0.28 * bt[1]
                let p = kf.update(ux, uy)
                out[i] = [MathHelpers.clamp(p.0, 0, width), MathHelpers.clamp(p.1, 0, height), 0.82]
            }
            var bkf = Kalman2D(x: s.x, y: s.y, gain: 0.55)
            bkf.update(s.x, s.y, gainOverride: 1.0)
            for i in stride(from: s.frameIdx - 1, through: 0, by: -1) {
                bkf.predict()
                let bt = sticks[i]["blade_toe"] ?? [bkf.x, bkf.y, 0.6]
                let p = bkf.update(0.72 * bkf.x + 0.28 * bt[0], 0.72 * bkf.y + 0.28 * bt[1])
                out[i] = [MathHelpers.clamp(p.0, 0, width), MathHelpers.clamp(p.1, 0, height), 0.82]
            }
            return out
        }

        // Default fast blade-anchored Kalman puck tracking
        for i in 0..<n {
            let bt = sticks[i]["blade_toe"] ?? [poses[i]["r_ankle"]?[0] ?? width * 0.5, poses[i]["r_ankle"]?[1] ?? height * 0.8, 0.6]
            kf.predict()
            let p = kf.update(bt[0], bt[1])
            out[i] = [MathHelpers.clamp(p.0, 0, width), MathHelpers.clamp(p.1, 0, height), 0.72]
        }
        return out
    }
}
