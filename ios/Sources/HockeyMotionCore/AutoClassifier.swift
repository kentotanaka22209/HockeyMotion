import Foundation

public struct AutoClipAttributes: Equatable {
    public var cameraAngle: String
    public var handedness: String
    public var technique: String

    public init(cameraAngle: String, handedness: String, technique: String) {
        self.cameraAngle = cameraAngle
        self.handedness = handedness
        self.technique = technique
    }
}

public enum MathHelpers {
    public static func clamp(_ v: Double, _ lo: Double, _ hi: Double) -> Double {
        max(lo, min(hi, v))
    }

    public static func median(_ arr: [Double]) -> Double {
        guard !arr.isEmpty else { return 0 }
        let s = arr.sorted()
        let m = s.count / 2
        return s.count % 2 == 1 ? s[m] : 0.5 * (s[m - 1] + s[m])
    }

    public static func percentile(_ arr: [Double], _ p: Double) -> Double {
        guard !arr.isEmpty else { return 0 }
        let s = arr.sorted()
        let idx = clamp((p / 100.0) * Double(s.count - 1), 0, Double(s.count - 1))
        let lo = Int(floor(idx))
        let hi = Int(ceil(idx))
        if lo == hi { return s[lo] }
        return s[lo] + (s[hi] - s[lo]) * (idx - Double(lo))
    }

    public static func dist(_ a: [Double], _ b: [Double]) -> Double {
        guard a.count >= 2, b.count >= 2 else { return 0 }
        return hypot(a[0] - b[0], a[1] - b[1])
    }

    public static func angleDeg(_ a: [Double], _ b: [Double], _ c: [Double]) -> Double {
        let bax = a[0] - b[0], bay = a[1] - b[1]
        let bcx = c[0] - b[0], bcy = c[1] - b[1]
        let n1 = hypot(bax, bay), n2 = hypot(bcx, bcy)
        if n1 < 1e-4 || n2 < 1e-4 { return 115 }
        let cosV = clamp((bax * bcx + bay * bcy) / (n1 * n2), -1, 1)
        return acos(cosV) * 180.0 / .pi
    }

    public static func angleFromVerticalDeg(_ vx: Double, _ vy: Double) -> Double {
        let n = hypot(vx, vy)
        if n < 1e-4 { return 0 }
        return acos(clamp(-vy / n, -1, 1)) * 180.0 / .pi
    }

    public static func movingAverage(_ arr: [Double], window: Int) -> [Double] {
        guard !arr.isEmpty else { return [] }
        let half = max(1, window / 2)
        return arr.indices.map { i in
            var sum = 0.0
            var cnt = 0.0
            for j in (i - half)...(i + half) {
                let k = min(max(0, j), arr.count - 1)
                sum += arr[k]
                cnt += 1
            }
            return sum / cnt
        }
    }
}

public enum AutoClassifier {
    public static func detectActiveRange(poseFrames: [[String: [Double]]], fps: Double = 30.0) -> (start: Int, end: Int) {
        let n = poseFrames.count
        guard n >= 12 else { return (0, max(0, n - 1)) }
        var speeds = Array(repeating: 0.0, count: n)
        for i in 1..<n {
            let p0 = poseFrames[i - 1], p1 = poseFrames[i]
            guard let lh0 = p0["l_hip"], let rh0 = p0["r_hip"],
                  let lh1 = p1["l_hip"], let rh1 = p1["r_hip"],
                  let ls1 = p1["l_shoulder"], let rs1 = p1["r_shoulder"] else { continue }
            let h0 = [0.5 * (lh0[0] + rh0[0]), 0.5 * (lh0[1] + rh0[1])]
            let h1 = [0.5 * (lh1[0] + rh1[0]), 0.5 * (lh1[1] + rh1[1])]
            let s1 = [0.5 * (ls1[0] + rs1[0]), 0.5 * (ls1[1] + rs1[1])]
            let tl = max(16.0, MathHelpers.dist(h1, s1))
            let hipV = MathHelpers.dist(h0, h1) / tl * fps
            let lwV = MathHelpers.dist(p0["l_wrist"] ?? h0, p1["l_wrist"] ?? h1) / tl * fps
            let rwV = MathHelpers.dist(p0["r_wrist"] ?? h0, p1["r_wrist"] ?? h1) / tl * fps
            speeds[i] = max(hipV * 1.4, lwV, rwV)
        }
        let thresh = max(0.35, MathHelpers.percentile(speeds, 35) * 0.8)
        guard let first = speeds.firstIndex(where: { $0 >= thresh }),
              let last = speeds.lastIndex(where: { $0 >= thresh }),
              last > first + 5 else { return (0, n - 1) }
        let margin = Int(round(0.4 * fps))
        let start = max(0, first - margin)
        let end = min(n - 1, last + margin)
        return (start, min(end, start + Int(round(20 * fps))))
    }

    public static func detectAttributes(poseFrames: [[String: [Double]]], fps: Double = 30.0) -> AutoClipAttributes {
        let n = poseFrames.count
        guard n > 0 else {
            return AutoClipAttributes(cameraAngle: "front", handedness: "right", technique: "stickhandling")
        }
        var shRatios: [Double] = []
        var handDiffs: [Double] = []
        var wristSpeeds: [Double] = []
        var botRelXs: [Double] = []
        var botRelYs: [Double] = []
        var topHoriz: [Double] = []
        var ankleSpreads: [Double] = []
        var crossoverCount = 0
        var hipTravel = 0.0
        var prevHip: [Double]?
        var prevBotW: [Double]?

        for p in poseFrames {
            guard let lh = p["l_hip"], let rh = p["r_hip"],
                  let ls = p["l_shoulder"], let rs = p["r_shoulder"],
                  let lw = p["l_wrist"], let rw = p["r_wrist"],
                  let la = p["l_ankle"], let ra = p["r_ankle"] else { continue }
            let hipC = [0.5 * (lh[0] + rh[0]), 0.5 * (lh[1] + rh[1])]
            let shC = [0.5 * (ls[0] + rs[0]), 0.5 * (ls[1] + rs[1])]
            let tl = max(12.0, MathHelpers.dist(hipC, shC))

            shRatios.append(abs(ls[0] - rs[0]) / tl)
            handDiffs.append((lw[1] - rw[1]) / tl)

            let topW = lw[1] < rw[1] ? lw : rw
            let botW = lw[1] < rw[1] ? rw : lw
            botRelXs.append((botW[0] - hipC[0]) / tl)
            botRelYs.append((botW[1] - hipC[1]) / tl)
            topHoriz.append(abs(topW[0] - shC[0]) / tl)

            let ankleDiff = (la[0] - ra[0]) / tl
            let hipDiff = (lh[0] - rh[0]) / tl
            ankleSpreads.append(abs(ankleDiff))
            if abs(hipDiff) > 0.08 && ankleDiff * hipDiff < -0.02 { crossoverCount += 1 }

            if let ph = prevHip, let pw = prevBotW {
                hipTravel += MathHelpers.dist(hipC, ph) / tl
                wristSpeeds.append(MathHelpers.dist(botW, pw) / tl * fps)
            }
            prevHip = hipC
            prevBotW = botW
        }

        let cameraAngle = MathHelpers.median(shRatios) >= 0.42 ? "front" : "side"
        let handedness = MathHelpers.median(handDiffs) > 0 ? "left" : "right"

        let medWX = MathHelpers.median(botRelXs)
        var crossings = 0
        var lastSign = 0
        for x in botRelXs {
            let v = x - medWX
            if abs(v) < 0.05 { continue }
            let s = v > 0 ? 1 : -1
            if lastSign != 0 && s != lastSign { crossings += 1 }
            lastSign = s
        }
        let dur = max(0.5, Double(n) / fps)
        let wristOscHz = Double(crossings) / (2.0 * dur)
        let peakWristSpeed = MathHelpers.percentile(wristSpeeds, 97)
        let medianWristSpeed = MathHelpers.median(wristSpeeds)
        let impulseRatio = peakWristSpeed / (medianWristSpeed + 0.25)
        let maxBackswingHeight = botRelYs.min() ?? 0
        let maxTopHoriz = topHoriz.max() ?? 0
        let crossoverRatio = Double(crossoverCount) / Double(max(1, n))
        let ankleSpreadMax = MathHelpers.percentile(ankleSpreads, 95)

        let technique: String
        if peakWristSpeed >= 4.2 && impulseRatio >= 2.6 && wristOscHz < 1.9 {
            if maxBackswingHeight < -0.25 && peakWristSpeed >= 6.0 {
                technique = "slap_shot"
            } else if peakWristSpeed >= 4.6 && maxTopHoriz >= 0.32 {
                technique = "wrist_shot"
            } else {
                technique = "sweep_pass"
            }
        } else if wristOscHz >= 1.35 && hipTravel < 2.2 {
            technique = "stickhandling"
        } else if cameraAngle == "front" && crossoverRatio >= 0.12 {
            technique = "crossover"
        } else if hipTravel >= 1.3 || ankleSpreadMax >= 0.75 {
            technique = "forward_stride"
        } else {
            technique = wristOscHz >= 0.9 ? "stickhandling" : "forward_stride"
        }

        return AutoClipAttributes(cameraAngle: cameraAngle, handedness: handedness, technique: technique)
    }
}
