import Foundation

public enum ScoringEngine {
    public static func computeScores(summary: SummaryMetrics, technique: String, rules: BiomechanicsRules? = nil) -> FormScores {
        let isShot = hockeyShootingTechniques.contains(technique)
        let kneeRef = isShot ? summary.release_knee_angle : summary.avg_knee_angle
        let leanRef = isShot ? summary.release_torso_lean_deg : summary.avg_torso_lean_deg

        let stance = MathHelpers.clamp(
            100.0 - 1.35 * max(0.0, kneeRef - 138.0) - 0.8 * max(0.0, 90.0 - kneeRef) - 0.9 * max(0.0, abs(leanRef - 26.0) - 14.0),
            35.0, 100.0
        )
        let romPower: Double
        let vision: Double
        let tempoRelease: Double
        if isShot {
            romPower = MathHelpers.clamp(
                0.55 * min(100.0, 100.0 * summary.weight_transfer_vel / 1.35) +
                0.45 * min(100.0, 100.0 * summary.top_hand_extension / 0.90),
                30.0, 100.0
            )
            vision = MathHelpers.clamp(100.0 * (0.4 * summary.look_up_ratio + 0.6 * summary.release_head_up_ratio), 25.0, 100.0)
            tempoRelease = MathHelpers.clamp(100.0 - 0.22 * max(0.0, summary.quick_release_ms - 230.0), 25.0, 100.0)
        } else if technique == "stickhandling" {
            romPower = MathHelpers.clamp(100.0 * summary.puck_zone_width / 1.65, 30.0, 100.0)
            vision = MathHelpers.clamp(100.0 * summary.look_up_ratio, 25.0, 100.0)
            tempoRelease = MathHelpers.clamp(100.0 * summary.dribble_hz / 2.4, 30.0, 100.0)
        } else {
            romPower = MathHelpers.clamp(0.6 * summary.stride_symmetry_pct + 40.0, 30.0, 100.0)
            vision = MathHelpers.clamp(100.0 * summary.look_up_ratio, 25.0, 100.0)
            tempoRelease = MathHelpers.clamp(60.0 + 1.6 * summary.avg_shin_angle_deg, 30.0, 100.0)
        }
        var stability = MathHelpers.clamp(100.0 - 650.0 * max(0.0, summary.hip_vertical_std - 0.032), 30.0, 100.0)
        if technique == "forward_stride" || technique == "crossover" {
            stability = MathHelpers.clamp(0.65 * stability + 0.35 * summary.stride_symmetry_pct, 30.0, 100.0)
        }

        let axes = RadarAxes(
            stance: Int(round(stance)),
            rom_power: Int(round(romPower)),
            vision: Int(round(vision)),
            tempo_release: Int(round(tempoRelease)),
            stability: Int(round(stability))
        )
        let w = rules?.techniques[technique]?.score_weights ?? ScoreWeights(stance: 0.24, rom_power: 0.22, vision: 0.20, tempo_release: 0.18, stability: 0.16)
        let overall = Int(round(
            Double(axes.stance) * w.stance +
            Double(axes.rom_power) * w.rom_power +
            Double(axes.vision) * w.vision +
            Double(axes.tempo_release) * w.tempo_release +
            Double(axes.stability) * w.stability
        ))
        return FormScores(overall: Int(MathHelpers.clamp(Double(overall), 0, 100)), axes: axes)
    }

    private static func formatTemplate(_ template: String, mine: Double, pro: Double, delta: Double, ratio: Double) -> String {
        var out = template
        let replacements: [String: String] = [
            "{mine:.0f}": String(format: "%.0f", mine),
            "{mine:.1f}": String(format: "%.1f", mine),
            "{mine:.3f}": String(format: "%.3f", mine),
            "{delta:.0f}": String(format: "%.0f", delta),
            "{delta:.1f}": String(format: "%.1f", delta),
            "{abs_delta:.1f}": String(format: "%.1f", abs(delta)),
            "{mine_pct:.0f}": String(format: "%.0f", mine * 100.0),
            "{ratio_pct:.0f}": String(format: "%.0f", ratio * 100.0),
        ]
        for (k, v) in replacements { out = out.replacingOccurrences(of: k, with: v) }
        return out
    }

    private static func worstFrame(frames: [MotionFrame], metric: String) -> Int {
        guard !frames.isEmpty else { return 0 }
        var bestIdx = 0
        var bestVal = -Double.infinity
        for (i, f) in frames.enumerated() {
            let m = f.metrics
            let s: Double
            switch metric {
            case "avg_knee_angle", "release_knee_angle": s = 0.5 * (m.l_knee_angle + m.r_knee_angle)
            case "look_up_ratio", "release_head_up_ratio": s = m.head_pitch_score
            case "avg_torso_lean_deg": s = abs(m.torso_lean_deg - 33.0)
            case "quick_release_ms", "weight_transfer_vel": s = m.wrist_vel
            case "puck_zone_width": s = -abs(m.puck_x)
            default: s = m.hip_vel
            }
            if s > bestVal { bestVal = s; bestIdx = i }
        }
        return bestIdx
    }

    public static func compare(
        mineFrames: [MotionFrame],
        mineSummary: SummaryMetrics,
        proTemplate: AnalysisResult?,
        technique: String,
        rules: BiomechanicsRules?
    ) -> ComparisonResult {
        let isShot = hockeyShootingTechniques.contains(technique)
        func feature(_ f: MotionFrame) -> [Double] {
            if technique == "stickhandling" { return [f.metrics.puck_x * 1.4, f.metrics.hand_spacing] }
            if isShot { return [f.metrics.wrist_vel * 0.45, f.metrics.l_knee_angle / 40.0] }
            return [f.metrics.l_knee_angle / 40.0, f.metrics.r_knee_angle / 40.0, f.metrics.torso_lean_deg / 30.0]
        }

        let dtwMap: [Int]
        if let pf = proTemplate?.frames, !pf.isEmpty {
            dtwMap = DTWAligner.align(mineSeq: mineFrames.map(feature), proSeq: pf.map(feature))
        } else {
            dtwMap = Array(mineFrames.indices)
        }

        var diffs: [CoachingDiff] = []
        if let checks = rules?.techniques[technique]?.checks {
            for ck in checks {
                guard let mineVal = mineSummary.value(for: ck.metric) else { continue }
                let proVal = proTemplate?.summary.value(for: ck.metric)
                let delta = mineVal - (proVal ?? mineVal)
                let ratio = (proVal ?? 0) > 0.01 ? mineVal / proVal! : 1.0
                var sev = "good"
                var msg = ""

                switch ck.mode {
                case "delta_from_pro":
                    if let pv = proVal {
                        if let bd = ck.bad_delta, delta >= bd, let tpl = ck.msg_high {
                            sev = "bad"; msg = formatTemplate(tpl, mine: mineVal, pro: pv, delta: delta, ratio: ratio)
                        } else if let wd = ck.warn_delta, delta >= wd, let tpl = ck.msg_high {
                            sev = "warn"; msg = formatTemplate(tpl, mine: mineVal, pro: pv, delta: delta, ratio: ratio)
                        } else if let bd = ck.bad_delta, -delta >= bd, let tpl = ck.msg_low {
                            sev = "bad"; msg = formatTemplate(tpl, mine: mineVal, pro: pv, delta: delta, ratio: ratio)
                        } else if let wd = ck.warn_delta, -delta >= wd, let tpl = ck.msg_low {
                            sev = "warn"; msg = formatTemplate(tpl, mine: mineVal, pro: pv, delta: delta, ratio: ratio)
                        }
                    }
                case "min_threshold":
                    if let bv = ck.bad_value, mineVal < bv {
                        sev = "bad"; msg = formatTemplate(ck.msg_low ?? "", mine: mineVal, pro: proVal ?? 0, delta: delta, ratio: ratio)
                    } else if let wv = ck.warn_value, mineVal < wv {
                        sev = "warn"; msg = formatTemplate(ck.msg_low ?? "", mine: mineVal, pro: proVal ?? 0, delta: delta, ratio: ratio)
                    }
                case "max_threshold":
                    if let bv = ck.bad_value, mineVal > bv {
                        sev = "bad"; msg = formatTemplate(ck.msg_high ?? "", mine: mineVal, pro: proVal ?? 0, delta: delta, ratio: ratio)
                    } else if let wv = ck.warn_value, mineVal > wv {
                        sev = "warn"; msg = formatTemplate(ck.msg_high ?? "", mine: mineVal, pro: proVal ?? 0, delta: delta, ratio: ratio)
                    }
                case "ratio_to_pro":
                    if let pv = proVal, pv > 0.01 {
                        if let br = ck.bad_ratio, ratio < br {
                            sev = "bad"; msg = formatTemplate(ck.msg_low ?? "", mine: mineVal, pro: pv, delta: delta, ratio: ratio)
                        } else if let wr = ck.warn_ratio, ratio < wr {
                            sev = "warn"; msg = formatTemplate(ck.msg_low ?? "", mine: mineVal, pro: pv, delta: delta, ratio: ratio)
                        }
                    }
                default:
                    break
                }

                if sev != "good" && !msg.isEmpty {
                    let lbl = rules?.metric_labels[ck.metric]?.label ?? ck.metric
                    diffs.append(CoachingDiff(
                        metric: ck.metric, label: lbl, mine: mineVal, pro: proVal, delta: delta,
                        severity: sev, worst_frame: worstFrame(frames: mineFrames, metric: ck.metric), message: msg
                    ))
                }
            }
        }

        if diffs.isEmpty {
            diffs.append(CoachingDiff(
                metric: "overall", label: "フォーム総合", mine: mineSummary.avg_knee_angle,
                pro: proTemplate?.summary.avg_knee_angle, delta: 0, severity: "good", worst_frame: 0,
                message: "プロお手本に近い非常に良いフォームです！同じテンポで反復しましょう。"
            ))
        }

        let order = ["bad": 0, "warn": 1, "good": 2]
        diffs.sort { (order[$0.severity] ?? 3) < (order[$1.severity] ?? 3) }
        return ComparisonResult(pro_template_id: proTemplate?.meta.clip_id ?? "unknown", dtw_align_map: dtwMap, diffs: diffs)
    }
}
