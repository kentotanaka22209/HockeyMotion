import AudioToolbox
import Combine
import CoreImage
import ImageIO
import QuartzCore
import AVFAudio
import AVFoundation
import Foundation
import HockeyMotionCore
import UIKit
import Vision

public enum LiveGlowState: String {
    case idle
    case good
    case warn
    case bad
}

public struct WorstMomentSnapshot: Identifiable {
    public let id = UUID()
    public let score: Double
    public let reason: String
    public let kneeDeg: Int
    public let pitch: Double
    public let timeString: String
    public let image: UIImage?
}

public final class LiveCameraService: NSObject, ObservableObject, AVCaptureVideoDataOutputSampleBufferDelegate {
    @Published public var isRunning = false
    @Published public var glowState: LiveGlowState = .idle
    @Published public var statusText = "待機中"
    @Published public var currentKneeDeg: Int?
    @Published public var headDown = false
    @Published public var headUpStreakSec: Double = 0
    @Published public var bestStreakSec: Double = 0
    @Published public var repCount: Int = 0
    @Published public var latestPose: [String: [Double]]?
    @Published public var worstMoments: [WorstMomentSnapshot] = []
    @Published public var cameraPosition: AVCaptureDevice.Position = .front

    public var voiceEnabled = true
    public var headPitchThreshold: Double = 0.18
    public var kneeAlertThreshold: Double = 145.0
    public var cooldownSec: Double = 2.5

    public let session = AVCaptureSession()
    private let sessionQueue = DispatchQueue(label: "hockeymotion.livecamera")
    private let videoOutput = AVCaptureVideoDataOutput()
    private let synthesizer = AVSpeechSynthesizer()
    private let ciContext = CIContext()

    private var lastAlertTime: TimeInterval = 0
    private var lastFrameTime: TimeInterval = 0
    private var lastSnapshotTime: TimeInterval = 0
    private var prevWristX: Double?
    private var lastWristDir = 0

    public override init() {
        super.init()
        configureAudioSession()
    }

    private func configureAudioSession() {
        let audio = AVAudioSession.sharedInstance()
        try? audio.setCategory(.playback, options: [.mixWithOthers, .duckOthers])
        try? audio.setActive(true)
    }

    public func start() {
        sessionQueue.async { [weak self] in
            guard let self else { return }
            self.configureSessionIfNeeded()
            DispatchQueue.main.async {
                self.headUpStreakSec = 0
                self.bestStreakSec = 0
                self.repCount = 0
                self.worstMoments = []
                self.lastFrameTime = CACurrentMediaTime()
                self.isRunning = true
                self.statusText = "カメラ起動中..."
            }
            if !self.session.isRunning {
                self.session.startRunning()
            }
        }
    }

    public func stop() {
        sessionQueue.async { [weak self] in
            guard let self else { return }
            if self.session.isRunning { self.session.stopRunning() }
            DispatchQueue.main.async {
                self.isRunning = false
                self.glowState = .idle
                self.statusText = "停止済み — ワースト3瞬間を確認"
            }
        }
    }

    public func flipCamera() {
        cameraPosition = (cameraPosition == .front) ? .back : .front
        if isRunning {
            stop()
            start()
        }
    }

    private func configureSessionIfNeeded() {
        session.beginConfiguration()
        session.sessionPreset = .hd1280x720
        for input in session.inputs { session.removeInput(input) }
        for output in session.outputs { session.removeOutput(output) }

        guard let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: cameraPosition),
              let input = try? AVCaptureDeviceInput(device: device),
              session.canAddInput(input) else {
            session.commitConfiguration()
            DispatchQueue.main.async { self.statusText = "カメラにアクセスできません" }
            return
        }
        session.addInput(input)

        videoOutput.videoSettings = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA]
        videoOutput.alwaysDiscardsLateVideoFrames = true
        videoOutput.setSampleBufferDelegate(self, queue: sessionQueue)
        if session.canAddOutput(videoOutput) { session.addOutput(videoOutput) }
        session.commitConfiguration()
    }

    private func speak(_ text: String) {
        guard voiceEnabled else { return }
        let now = CACurrentMediaTime()
        guard now - lastAlertTime >= cooldownSec else { return }
        lastAlertTime = now
        AudioServicesPlaySystemSound(1057)
        let utt = AVSpeechUtterance(string: text)
        utt.voice = AVSpeechSynthesisVoice(language: "ja-JP")
        utt.rate = 0.54
        synthesizer.speak(utt)
    }

    public func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        guard let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        let req = VNDetectHumanBodyPoseRequest()
        let orient: CGImagePropertyOrientation = (cameraPosition == .front) ? .leftMirrored : .right
        let handler = VNImageRequestHandler(cvPixelBuffer: pixelBuffer, orientation: orient, options: [:])
        try? handler.perform([req])

        guard let obs = req.results?.first else {
            DispatchQueue.main.async {
                self.latestPose = nil
                self.glowState = .idle
                self.statusText = "全身を画面に入れてください"
            }
            return
        }

        let w = 100.0
        let h = 100.0
        let pose = VisionVideoAnalyzer.convertVisionPose(obs, width: w, height: h)
        let lk = MathHelpers.angleDeg(pose["l_hip"]!, pose["l_knee"]!, pose["l_ankle"]!)
        let rk = MathHelpers.angleDeg(pose["r_hip"]!, pose["r_knee"]!, pose["r_ankle"]!)
        let avgKnee = 0.5 * (lk + rk)
        let hipC = [0.5 * (pose["l_hip"]![0] + pose["r_hip"]![0]), 0.5 * (pose["l_hip"]![1] + pose["r_hip"]![1])]
        let shC = [0.5 * (pose["l_shoulder"]![0] + pose["r_shoulder"]![0]), 0.5 * (pose["l_shoulder"]![1] + pose["r_shoulder"]![1])]
        let tl = max(6.0, MathHelpers.dist(hipC, shC))
        let earMidY = 0.5 * (pose["l_ear"]![1] + pose["r_ear"]![1])
        let pitch = (pose["nose"]![1] - earMidY) / tl

        let now = CACurrentMediaTime()
        let dt = min(0.25, max(0.001, now - lastFrameTime))
        lastFrameTime = now

        let isHeadDown = pitch > headPitchThreshold
        let isShallow = avgKnee > kneeAlertThreshold
        var nextGlow: LiveGlowState = .good
        var label = "GOOD STANCE / HEAD UP"
        var worstScore = 0.0
        var reason = ""

        if isHeadDown {
            nextGlow = .bad
            label = "ヘッドアップ！顔を起こす"
            worstScore = 100.0 + (pitch - headPitchThreshold) * 200.0
            reason = "ヘッドダウン検出"
            speak("ヘッドアップ")
        } else if isShallow {
            nextGlow = .warn
            label = "腰を落として！"
            worstScore = 40.0 + (avgKnee - kneeAlertThreshold) * 2.5
            reason = "膝が浅い (\(Int(round(avgKnee)))°)"
            speak("腰を落として")
        }

        // Dribble / rep counter
        let wx = 0.5 * (pose["l_wrist"]![0] + pose["r_wrist"]![0]) - hipC[0]
        var addRep = 0
        if let px = prevWristX {
            let dx = wx - px
            if abs(dx) > tl * 0.04 {
                let dir = dx > 0 ? 1 : -1
                if lastWristDir != 0 && dir != lastWristDir { addRep = 1 }
                lastWristDir = dir
            }
        }
        prevWristX = wx

        // Capture worst snapshot if bad/warn
        var newSnap: WorstMomentSnapshot?
        if worstScore > 25 && now - lastSnapshotTime > 0.75 {
            lastSnapshotTime = now
            let ci = CIImage(cvPixelBuffer: pixelBuffer).oriented(orient)
            let cg = ciContext.createCGImage(ci, from: ci.extent)
            let img = cg.map { UIImage(cgImage: $0) }
            let tf = DateFormatter()
            tf.dateFormat = "HH:mm:ss"
            newSnap = WorstMomentSnapshot(score: worstScore, reason: reason, kneeDeg: Int(round(avgKnee)), pitch: pitch, timeString: tf.string(from: Date()), image: img)
        }

        DispatchQueue.main.async {
            self.latestPose = pose
            self.currentKneeDeg = Int(round(avgKnee))
            self.headDown = isHeadDown
            self.glowState = nextGlow
            self.statusText = label
            if isHeadDown { self.headUpStreakSec = 0 } else { self.headUpStreakSec += dt }
            if self.headUpStreakSec > self.bestStreakSec { self.bestStreakSec = self.headUpStreakSec }
            self.repCount += addRep
            if let snap = newSnap {
                self.worstMoments.append(snap)
                self.worstMoments.sort { $0.score > $1.score }
                if self.worstMoments.count > 3 { self.worstMoments.removeLast() }
            }
        }
    }
}
