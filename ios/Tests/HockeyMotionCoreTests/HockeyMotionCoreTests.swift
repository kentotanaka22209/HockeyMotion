import XCTest
@testable import HockeyMotionCore

final class HockeyMotionCoreTests: XCTestCase {
    private func makePose(
        cx: Double = 120, cy: Double = 110, torso: Double = 50, shHalf: Double = 22,
        lWrist: [Double]? = nil, rWrist: [Double]? = nil,
        lAnkle: [Double]? = nil, rAnkle: [Double]? = nil,
        noseDrop: Double = 0.08
    ) -> [String: [Double]] {
        [
            "nose": [cx, cy - torso * (1.28 - noseDrop), 0.99],
            "l_eye": [cx - 4, cy - torso * 1.32, 0.99],
            "r_eye": [cx + 4, cy - torso * 1.32, 0.99],
            "l_ear": [cx - 8, cy - torso * 1.24, 0.99],
            "r_ear": [cx + 8, cy - torso * 1.24, 0.99],
            "l_shoulder": [cx - shHalf, cy - torso, 0.99],
            "r_shoulder": [cx + shHalf, cy - torso, 0.99],
            "l_elbow": [cx - shHalf - 10, cy - torso * 0.5, 0.99],
            "r_elbow": [cx + shHalf + 10, cy - torso * 0.5, 0.99],
            "l_wrist": lWrist ?? [cx - 12, cy - torso * 0.25, 0.99],
            "r_wrist": rWrist ?? [cx + 12, cy - torso * 0.08, 0.99],
            "l_hip": [cx - 10, cy, 0.99],
            "r_hip": [cx + 10, cy, 0.99],
            "l_knee": [cx - 16, cy + torso * 0.62, 0.99],
            "r_knee": [cx + 16, cy + torso * 0.62, 0.99],
            "l_ankle": lAnkle ?? [cx - 12, cy + torso * 1.22, 0.99],
            "r_ankle": rAnkle ?? [cx + 12, cy + torso * 1.22, 0.99],
            "l_heel": [cx - 12, cy + torso * 1.28, 0.99],
            "r_heel": [cx + 12, cy + torso * 1.28, 0.99],
            "l_foot": [cx - 8, cy + torso * 1.32, 0.99],
            "r_foot": [cx + 16, cy + torso * 1.32, 0.99],
        ]
    }

    func testKalman2DVelocityConvergence() {
        var kf = Kalman2D(x: 0, y: 0, gain: 0.6)
        var pred = (0.0, 0.0)
        for i in 0..<20 {
            kf.predict()
            pred = kf.update(Double(i * 5), 10.0)
        }
        XCTAssertLessThan(abs(pred.0 - 95.0), 3.0)
        XCTAssertGreaterThan(kf.vx, 3.0)
    }

    func testSharedJSONRoundTrip() throws {
        let packageRoot = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent() // HockeyMotionCoreTests
            .deletingLastPathComponent() // Tests
            .deletingLastPathComponent() // ios
            .deletingLastPathComponent() // repo root
        let rulesURL = packageRoot.appendingPathComponent("shared/rules/biomechanics_rules.json")
        let proURL = packageRoot.appendingPathComponent("shared/pro_library/pro_wrist_shot_side.json")
        let manifestURL = packageRoot.appendingPathComponent("shared/pro_library/manifest.json")

        let decoder = JSONDecoder()
        let rules = try decoder.decode(BiomechanicsRules.self, from: Data(contentsOf: rulesURL))
        XCTAssertEqual(rules.techniques.count, 6)

        let manifest = try decoder.decode(ProManifest.self, from: Data(contentsOf: manifestURL))
        XCTAssertEqual(manifest.templates.count, 6)

        let pro = try decoder.decode(AnalysisResult.self, from: Data(contentsOf: proURL))
        XCTAssertEqual(pro.format_version, "hymotion-v2")
        XCTAssertGreaterThan(pro.frames.count, 50)
        XCTAssertGreaterThanOrEqual(pro.scores.overall, 0)
        XCTAssertLessThanOrEqual(pro.scores.overall, 100)
    }

    func testAutoClassifierSixTechniques() {
        let handling = (0..<90).map { i -> [String: [Double]] in
            let osc = sin(Double(i) / 30.0 * 2.0 * .pi * 2.2) * 26.0
            return makePose(shHalf: 24, lWrist: [108 + osc * 0.6, 94, 0.99], rWrist: [120 + osc, 108, 0.99])
        }
        XCTAssertEqual(AutoClassifier.detectAttributes(poseFrames: handling, fps: 30).technique, "stickhandling")

        let stride = (0..<90).map { i -> [String: [Double]] in
            let cx = 40.0 + Double(i) * 2.0
            return makePose(cx: cx, shHalf: 8, lAnkle: [cx + sin(Double(i) * 0.25) * 28.0, 170, 0.99])
        }
        XCTAssertEqual(AutoClassifier.detectAttributes(poseFrames: stride, fps: 30).technique, "forward_stride")

        let slap = (0..<90).map { i -> [String: [Double]] in
            var rx = 128.0, ry = 108.0, lx = 108.0, ly = 96.0
            if (36...42).contains(i) { rx = 90; ry = 66; lx = 100; ly = 72 }
            if i == 44 { rx = 115; ry = 102 }
            if i == 45 { rx = 148; ry = 112 }
            if (46...50).contains(i) { rx = 165; ry = 104 }
            return makePose(shHalf: 24, lWrist: [lx, ly, 0.99], rWrist: [rx, ry, 0.99])
        }
        XCTAssertEqual(AutoClassifier.detectAttributes(poseFrames: slap, fps: 30).technique, "slap_shot")

        let wrist = (0..<90).map { i -> [String: [Double]] in
            var rx = 124.0, ry = 110.0, lx = 108.0, ly = 96.0
            if (35...42).contains(i) { rx = 95; ry = 106; lx = 90; ly = 90 }
            if i == 44 { rx = 120; ry = 108; lx = 102; ly = 85 }
            if i == 45 { rx = 148; ry = 106; lx = 132; ly = 76 }
            if (46...52).contains(i) { rx = 158; ry = 104; lx = 146; ly = 72 }
            return makePose(shHalf: 14, lWrist: [lx, ly, 0.99], rWrist: [rx, ry, 0.99])
        }
        XCTAssertEqual(AutoClassifier.detectAttributes(poseFrames: wrist, fps: 30).technique, "wrist_shot")
    }

    func testMetricsScoresAndDTW() {
        let poses = (0..<90).map { i -> [String: [Double]] in
            let shift = (38...48).contains(i) ? Double(i - 38) * 1.8 : 0.0
            let rwX = i < 38 ? 110.0 : (i < 46 ? 110.0 + Double(i - 38) * 9.0 : 178.0)
            let lwX = i < 38 ? 98.0 : (i < 46 ? 98.0 + Double(i - 38) * 6.0 : 148.0)
            return makePose(cx: 100 + shift, shHalf: 14, lWrist: [lwX + shift, 88, 0.99], rWrist: [rwX + shift, 106, 0.99], noseDrop: i == 65 ? 0.42 : 0.05)
        }
        let sticks = poses.map { MetricsEngine.estimateStickPoints(posePx: $0, width: 480, height: 320) }
        let pucks = poses.map { [($0["r_wrist"]?[0] ?? 120) + 30.0, ($0["r_ankle"]?[1] ?? 170) + 4.0, 0.9] }
        let out = MetricsEngine.compute(poseFrames: poses, stickFrames: sticks, puckTracks: pucks, fps: 30, mirrorX: false, technique: "wrist_shot")
        XCTAssertEqual(out.frames.count, 90)
        XCTAssertGreaterThan(out.summary.quick_release_ms, 0)
        XCTAssertTrue(out.events.contains(where: { $0.type == "release" }))
        XCTAssertTrue(out.events.contains(where: { $0.type == "head_down_peak" }))
        let scores = ScoringEngine.computeScores(summary: out.summary, technique: "wrist_shot")
        XCTAssertTrue((0...100).contains(scores.overall))
        XCTAssertEqual(DTWAligner.align(mineSeq: [[1], [2], [3], [4]], proSeq: [[1], [2], [2], [3], [4]]).count, 4)
    }
}
