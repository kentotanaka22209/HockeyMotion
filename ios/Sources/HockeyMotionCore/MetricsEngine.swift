import Foundation

public enum MetricsEngine {
    public static func estimateStickPoints(posePx: [String: [Double]], width: Double, height: Double) -> [String: [Double]] {
        let lw = posePx["l_wrist"] ?? [width * 0.48, height * 0.52, 0.5]
        let rw = posePx["r_wrist"] ?? [width * 0.52, height * 0.56, 0.5]
        let lh = posePx["l_hip"] ?? [width * 0.48, height * 0.55, 0.5]
        let rh = posePx["r_hip"] ?? [width * 0.52, height * 0.55, 0.5]
        let ls = posePx["l_shoulder"] ?? [width * 0.46, height * 0.38, 0.5]
        let rs = posePx["r_shoulder"] ?? [width * 0.54, height * 0.38, 0.5]
        let la = posePx["l_ankle"] ?? [width * 0.46, height * 0.80, 0.5]
        let ra = posePx["r_ankle"] ?? [width * 0.54, height * 0.80, 0.5]

        let hipC = [0.5 * (lh[0] + rh[0]), 0.5 * (lh[1] + rh[1])]
        let shC = [0.5 * (ls[0] + rs[0]), 0.5 * (ls[1] + rs[1])]
        let torso = max(16.0, MathHelpers.dist(hipC, shC))

        let topW = lw[1] < rw[1] ? lw : rw
        let botW = lw[1] < rw[1] ? rw : lw
        var ux = botW[0] - topW[0]
        var uy = botW[1] - topW[1]
        let un = hypot(ux, uy)
        if un < 6.0 {
            ux = 0.35; uy = 0.94
        } else {
            ux /= un; uy /= un
            if uy < 0.25 {
                ux = ux * 0.5 + (ux >= 0 ? 0.32 : -0.32)
                uy = 0.92
                let n2 = hypot(ux, uy)
                ux /= n2; uy /= n2
            }
        }
        let yGround = max(la[1], ra[1]) + 0.08 * torso
        let rayLen = MathHelpers.clamp((yGround - botW[1]) / max(0.35, uy), torso * 0.6, torso * 2.2)
        let stickTop = [topW[0] - 0.12 * torso * ux, topW[1] - 0.12 * torso * uy]
        let bladeHeel = [botW[0] + rayLen * ux, botW[1] + rayLen * uy]
        let stickMid = [0.5 * (botW[0] + bladeHeel[0]), 0.5 * (botW[1] + bladeHeel[1])]
        let bx = ux >= 0 ? 1.0 : -1.0
        let bladeToe = [bladeHeel[0] + 0.30 * torso * bx, bladeHeel[1] + 0.025 * torso]

        func clampPt(_ p: [Double], _ c: Double) -> [Double] {
            [MathHelpers.clamp(p[0], 0, width), MathHelpers.clamp(p[1], 0, height), c]
        }
        return [
            "stick_top": clampPt(stickTop, 0.85),
            "stick_mid": clampPt(stickMid, 0.82),
            "blade_heel": clampPt(bladeHeel, 0.80),
            "blade_toe": clampPt(bladeToe, 0.80),
        ]
    }

    public static func extractEvents(frames: [MotionFrame], technique: String, fps: Double = 30.0) -> [KeyframeEvent] {
        let n = frames.count
        guard n > 0 else { return [] }
        let isShot = hockeyShootingTechniques.contains(technique)
        var events: [KeyframeEvent] = []

        if isShot {
            let wv = MathHelpers.movingAverage(frames.map { $0.metrics.wrist_vel }, window: 5)
            let lo = max(1, Int(Double(n) * 0.10))
            let hi = max(lo + 1, Int(Double(n) * 0.92))
            var relIdx = lo
            var relMax = -1.0
            for i in lo..<min(n, hi) {
                if wv[i] > relMax { relMax = wv[i]; relIdx = i }
            }
            let backLo = max(0, relIdx - Int(round(0.75 * fps)))
            var backIdx = backLo
            var minPx = Double.infinity
            for i in backLo...relIdx {
                if frames[i].metrics.puck_x < minPx { minPx = frames[i].metrics.puck_x; backIdx = i }
            }
            let loadLo = max(0, backIdx - Int(round(0.6 * fps)))
            var loadIdx = max(0, backIdx - 3)
            for i in loadLo...backIdx {
                if wv[i] >= 0.20 * max(0.1, relMax) { loadIdx = i; break }
            }
            events.append(KeyframeEvent(type: "load_start", label: "タメ開始", frame: loadIdx, t: Double(loadIdx) / fps, severity: "info"))
            events.append(KeyframeEvent(type: "max_backswing", label: "最大バックスイング", frame: backIdx, t: Double(backIdx) / fps, severity: "info"))
            events.append(KeyframeEvent(type: "release", label: "リリース", frame: relIdx, t: Double(relIdx) / fps, severity: "good"))
        }

        let avgKnees = frames.map { 0.5 * ($0.metrics.l_knee_angle + $0.metrics.r_knee_angle) }
        var deepIdx = 0, shallowIdx = 0, hdIdx = 0
        for i in 1..<n {
            if avgKnees[i] < avgKnees[deepIdx] { deepIdx = i }
            if avgKnees[i] > avgKnees[shallowIdx] { shallowIdx = i }
            if frames[i].metrics.head_pitch_score > frames[hdIdx].metrics.head_pitch_score { hdIdx = i }
        }
        events.append(KeyframeEvent(type: "deepest_knee", label: "最深スタンス", frame: deepIdx, t: Double(deepIdx) / fps, severity: "good"))
        if avgKnees[shallowIdx] > 125.0 {
            events.append(KeyframeEvent(type: "shallowest_knee", label: "腰が高い", frame: shallowIdx, t: Double(shallowIdx) / fps, severity: "warn"))
        }
        if frames[hdIdx].metrics.head_down {
            events.append(KeyframeEvent(type: "head_down_peak", label: "ヘッドダウン", frame: hdIdx, t: Double(hdIdx) / fps, severity: "warn"))
        }
        if !isShot {
            var wrIdx = 0, wrVal = -1.0
            for i in 0..<n {
                let val: Double
                if technique == "stickhandling" {
                    val = abs(frames[i].metrics.puck_x)
                } else {
                    let la = frames[i].pose_norm["l_ankle"]?[0] ?? 0
                    let ra = frames[i].pose_norm["r_ankle"]?[0] ?? 0
                    val = abs(la - ra)
                }
                if val > wrVal { wrVal = val; wrIdx = i }
            }
            events.append(KeyframeEvent(type: "wide_reach", label: "最大リーチ", frame: wrIdx, t: Double(wrIdx) / fps, severity: "good"))
        }

        return Array(events.sorted { $0.frame < $1.frame }.prefix(6))
    }

    public static func compute(
        poseFrames: [[String: [Double]]],
        stickFrames: [[String: [Double]]],
        puckTracks: [[Double]],
        fps: Double,
        mirrorX: Bool,
        technique: String,
        headDownPitch: Double = 0.18,
        trimStart: Int = 0
    ) -> (frames: [MotionFrame], summary: SummaryMetrics, events: [KeyframeEvent]) {
        let n = poseFrames.count
        var outFrames: [MotionFrame] = []
        outFrames.reserveCapacity(n)

        var lKnees: [Double] = [], rKnees: [Double] = []
        var leans: [Double] = [], shins: [Double] = []
        var headDowns: [Bool] = []
        var handSpacings: [Double] = []
        var hipYsPx: [Double] = [], torsos: [Double] = []
        var hipVels: [Double] = [], wristVels: [Double] = []
        var topReaches: [Double] = [], puckXs: [Double] = []
        var lExts: [Double] = [], rExts: [Double] = []

        let rawTorsos: [Double] = poseFrames.map { pose in
            let lh = pose["l_hip"] ?? [0, 0, 0.5], rh = pose["r_hip"] ?? [0, 0, 0.5]
            let ls = pose["l_shoulder"] ?? [0, -50, 0.5], rs = pose["r_shoulder"] ?? [0, -50, 0.5]
            let hipC = [0.5 * (lh[0] + rh[0]), 0.5 * (lh[1] + rh[1])]
            let shC = [0.5 * (ls[0] + rs[0]), 0.5 * (ls[1] + rs[1])]
            return max(12.0, MathHelpers.dist(hipC, shC))
        }
        let medTl = max(16.0, MathHelpers.median(rawTorsos))

        var prevHipPx: [Double]?
        var prevBotW: [Double]?
        let sx = mirrorX ? -1.0 : 1.0

        func swapKey(_ k: String) -> String {
            guard mirrorX else { return k }
            if k.hasPrefix("l_") { return "r_" + k.dropFirst(2) }
            if k.hasPrefix("r_") { return "l_" + k.dropFirst(2) }
            return k
        }

        for i in 0..<n {
            let pose = poseFrames[i]
            let lh = pose["l_hip"] ?? [0, 0, 0.5], rh = pose["r_hip"] ?? [0, 0, 0.5]
            let hipC = [0.5 * (lh[0] + rh[0]), 0.5 * (lh[1] + rh[1])]
            let tl = MathHelpers.clamp(rawTorsos[i], 0.72 * medTl, 1.35 * medTl)
            torsos.append(tl)

            var trPx = stickFrames.indices.contains(i) ? stickFrames[i] : estimateStickPoints(posePx: pose, width: 1920, height: 1080)
            trPx["puck"] = puckTracks.indices.contains(i) ? puckTracks[i] : [trPx["blade_toe"]?[0] ?? hipC[0], trPx["blade_toe"]?[1] ?? hipC[1], 0.5]

            var poseNorm: [String: [Double]] = [:]
            for k in hockeyPoseKeys {
                let pt = pose[k] ?? [hipC[0], hipC[1], 0.0]
                poseNorm[swapKey(k)] = [((pt[0] - hipC[0]) / tl) * sx, (pt[1] - hipC[1]) / tl]
            }
            var tracksNorm: [String: [Double]] = [:]
            for k in hockeyTrackKeys {
                if let pt = trPx[k], pt.count >= 2 {
                    tracksNorm[k] = [((pt[0] - hipC[0]) / tl) * sx, (pt[1] - hipC[1]) / tl]
                }
            }

            let lk = MathHelpers.angleDeg(poseNorm["l_hip"] ?? [0, 0], poseNorm["l_knee"] ?? [0, 0.5], poseNorm["l_ankle"] ?? [0, 1])
            let rk = MathHelpers.angleDeg(poseNorm["r_hip"] ?? [0, 0], poseNorm["r_knee"] ?? [0, 0.5], poseNorm["r_ankle"] ?? [0, 1])
            let shMid = [
                0.5 * ((poseNorm["l_shoulder"]?[0] ?? 0) + (poseNorm["r_shoulder"]?[0] ?? 0)),
                0.5 * ((poseNorm["l_shoulder"]?[1] ?? -1) + (poseNorm["r_shoulder"]?[1] ?? -1)),
            ]
            let lean = MathHelpers.angleFromVerticalDeg(shMid[0], shMid[1])
            let lShin = MathHelpers.angleFromVerticalDeg((poseNorm["l_knee"]?[0] ?? 0) - (poseNorm["l_ankle"]?[0] ?? 0), (poseNorm["l_knee"]?[1] ?? 0) - (poseNorm["l_ankle"]?[1] ?? 0))
            let rShin = MathHelpers.angleFromVerticalDeg((poseNorm["r_knee"]?[0] ?? 0) - (poseNorm["r_ankle"]?[0] ?? 0), (poseNorm["r_knee"]?[1] ?? 0) - (poseNorm["r_ankle"]?[1] ?? 0))
            let shin = 0.5 * (lShin + rShin)
            let earMidY = 0.5 * ((poseNorm["l_ear"]?[1] ?? -1.25) + (poseNorm["r_ear"]?[1] ?? -1.25))
            let headPitch = (poseNorm["nose"]?[1] ?? -1.25) - earMidY
            let headDown = headPitch > headDownPitch

            let lw = poseNorm["l_wrist"] ?? [0, 0], rw = poseNorm["r_wrist"] ?? [0, 0]
            let handSpacing = MathHelpers.dist(lw, rw)
            let topW = lw[1] < rw[1] ? lw : rw
            let botW = lw[1] < rw[1] ? rw : lw
            let topReach = min(1.85, MathHelpers.dist(topW, shMid))
            let hVel = prevHipPx != nil ? min(6.0, MathHelpers.dist(hipC, prevHipPx!) / medTl * fps) : 0
            let wVel = prevBotW != nil ? min(18.0, MathHelpers.dist(botW, prevBotW!) * fps) : 0
            prevHipPx = hipC
            prevBotW = botW
            let px = tracksNorm["puck"]?[0] ?? 0

            lKnees.append(lk); rKnees.append(rk); leans.append(lean); shins.append(shin)
            headDowns.append(headDown); handSpacings.append(handSpacing)
            hipYsPx.append(hipC[1]); hipVels.append(hVel); wristVels.append(wVel)
            topReaches.append(topReach); puckXs.append(px)
            lExts.append(abs(poseNorm["l_ankle"]?[0] ?? 0))
            rExts.append(abs(poseNorm["r_ankle"]?[0] ?? 0))

            let fm = FrameMetrics(
                l_knee_angle: lk, r_knee_angle: rk, torso_lean_deg: lean, shin_angle_deg: shin,
                head_pitch_score: headPitch, head_down: headDown, hand_spacing: handSpacing,
                top_hand_reach: topReach, hip_vel: hVel, wrist_vel: wVel, puck_x: px
            )
            outFrames.append(MotionFrame(
                idx: i, t: Double(i) / fps, video_t: Double(trimStart + i) / fps,
                pose_px: pose, pose_norm: poseNorm, tracks_px: trPx, tracks_norm: tracksNorm, metrics: fm
            ))
        }

        let hipArr = hipYsPx.map { $0 / medTl }
        let trend = MathHelpers.movingAverage(hipArr, window: max(5, Int(round(fps))))
        let detrend = zip(hipArr, trend).map { $0 - $1 }
        let meanD = detrend.reduce(0, +) / Double(max(1, n))
        let hipStd = sqrt(detrend.map { ($0 - meanD) * ($0 - meanD) }.reduce(0, +) / Double(max(1, n)))

        let avgKnees = zip(lKnees, rKnees).map { 0.5 * ($0 + $1) }
        let avgKnee = avgKnees.reduce(0, +) / Double(max(1, n))
        let minKnee = avgKnees.min() ?? avgKnee
        let avgLean = leans.reduce(0, +) / Double(max(1, n))
        let avgShin = shins.reduce(0, +) / Double(max(1, n))
        let maxL = max(0.05, lExts.max() ?? 0.05), maxR = max(0.05, rExts.max() ?? 0.05)
        let symPct = 100.0 * min(maxL, maxR) / max(maxL, maxR)
        let lookUp = 1.0 - Double(headDowns.filter { $0 }.count) / Double(max(1, n))
        let avgHs = handSpacings.reduce(0, +) / Double(max(1, n))
        let puckWidth = MathHelpers.percentile(puckXs, 95) - MathHelpers.percentile(puckXs, 5)

        let smPx = MathHelpers.movingAverage(puckXs, window: 3)
        var reversals = 0, lastDir = 0
        for i in 1..<n {
            let d = smPx[i] - smPx[i - 1]
            if abs(d) < 0.03 { continue }
            let dir = d > 0 ? 1 : -1
            if lastDir != 0 && dir != lastDir { reversals += 1 }
            lastDir = dir
        }
        let dribbleHz = Double(reversals) / max(0.5, Double(n) / fps)

        let events = extractEvents(frames: outFrames, technique: technique, fps: fps)
        let relIdx = events.first(where: { $0.type == "release" })?.frame ?? {
            let smWv = MathHelpers.movingAverage(wristVels, window: 5)
            return smWv.enumerated().max(by: { $0.element < $1.element })?.offset ?? 0
        }()
        let loadIdx = events.first(where: { $0.type == "load_start" })?.frame ?? max(0, relIdx - Int(round(0.28 * fps)))
        let wtVel = loadIdx <= relIdx && !hipVels.isEmpty ? MathHelpers.percentile(Array(hipVels[loadIdx...min(n - 1, relIdx)]), 95) : 0
        let rHi = min(n - 1, relIdx + Int(round(0.15 * fps)))
        let thExt = loadIdx <= rHi && !topReaches.isEmpty ? MathHelpers.percentile(Array(topReaches[loadIdx...rHi]), 95) : 0
        let relKnee = n > relIdx ? min(lKnees[relIdx], rKnees[relIdx]) : avgKnee
        let relLean = n > relIdx ? leans[relIdx] : avgLean
        let qrMs = 1000.0 * Double(max(1, relIdx - loadIdx)) / fps
        let wLo = max(0, relIdx - Int(round(0.25 * fps)))
        let wHi = min(n - 1, relIdx + Int(round(0.25 * fps)))
        let relHeadUp: Double
        if wLo <= wHi && !headDowns.isEmpty {
            let slice = headDowns[wLo...wHi]
            relHeadUp = 1.0 - Double(slice.filter { $0 }.count) / Double(max(1, slice.count))
        } else {
            relHeadUp = lookUp
        }

        let summary = SummaryMetrics(
            avg_knee_angle: avgKnee, min_knee_angle: minKnee, avg_torso_lean_deg: avgLean,
            hip_vertical_std: hipStd, stride_symmetry_pct: symPct, avg_shin_angle_deg: avgShin,
            look_up_ratio: lookUp, avg_hand_spacing: avgHs, puck_zone_width: puckWidth,
            dribble_hz: dribbleHz, weight_transfer_vel: wtVel, top_hand_extension: thExt,
            release_knee_angle: relKnee, release_torso_lean_deg: relLean,
            quick_release_ms: qrMs, release_head_up_ratio: relHeadUp
        )
        return (outFrames, summary, events)
    }
}
