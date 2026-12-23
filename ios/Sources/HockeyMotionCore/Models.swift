import Foundation

public let hockeyPoseKeys: [String] = [
    "nose", "l_eye", "r_eye", "l_ear", "r_ear",
    "l_shoulder", "r_shoulder", "l_elbow", "r_elbow", "l_wrist", "r_wrist",
    "l_hip", "r_hip", "l_knee", "r_knee", "l_ankle", "r_ankle",
    "l_heel", "r_heel", "l_foot", "r_foot",
]

public let hockeyTrackKeys: [String] = ["stick_top", "stick_mid", "blade_heel", "blade_toe", "puck"]

public let hockeyBonePairs: [(String, String)] = [
    ("l_shoulder", "r_shoulder"), ("l_shoulder", "l_elbow"), ("l_elbow", "l_wrist"),
    ("r_shoulder", "r_elbow"), ("r_elbow", "r_wrist"), ("l_shoulder", "l_hip"),
    ("r_shoulder", "r_hip"), ("l_hip", "r_hip"), ("l_hip", "l_knee"),
    ("l_knee", "l_ankle"), ("r_hip", "r_knee"), ("r_knee", "r_ankle"),
    ("l_ankle", "l_foot"), ("r_ankle", "r_foot"),
]

public let hockeyShootingTechniques: Set<String> = ["wrist_shot", "slap_shot", "sweep_pass"]

public let hockeyTechniqueLabels: [String: String] = [
    "forward_stride": "フォワードストライド",
    "crossover": "クロスオーバー",
    "stickhandling": "スティックハンドリング",
    "wrist_shot": "リストショット",
    "slap_shot": "スラップショット",
    "sweep_pass": "スイープパス",
]

public struct ClipMeta: Codable, Equatable {
    public var clip_id: String
    public var title: String?
    public var surface: String
    public var surface_preset: String?
    public var technique: String
    public var camera_angle: String
    public var handedness: String
    public var mirrored: Bool
    public var fps: Double
    public var frame_count: Int
    public var trim_start_frame: Int
    public var trim_end_frame: Int
    public var video_width: Int
    public var video_height: Int
    public var video_file: String?
    public var scale_unit: String
    public var created_at: String
    public var attribution: String?
    public var is_custom_pro: Bool?

    public init(
        clip_id: String,
        title: String? = nil,
        surface: String = "inline",
        surface_preset: String? = "auto",
        technique: String,
        camera_angle: String,
        handedness: String,
        mirrored: Bool = false,
        fps: Double,
        frame_count: Int,
        trim_start_frame: Int = 0,
        trim_end_frame: Int = 0,
        video_width: Int,
        video_height: Int,
        video_file: String? = nil,
        scale_unit: String = "torso_length",
        created_at: String = ISO8601DateFormatter().string(from: Date()),
        attribution: String? = nil,
        is_custom_pro: Bool? = nil
    ) {
        self.clip_id = clip_id
        self.title = title
        self.surface = surface
        self.surface_preset = surface_preset
        self.technique = technique
        self.camera_angle = camera_angle
        self.handedness = handedness
        self.mirrored = mirrored
        self.fps = fps
        self.frame_count = frame_count
        self.trim_start_frame = trim_start_frame
        self.trim_end_frame = trim_end_frame
        self.video_width = video_width
        self.video_height = video_height
        self.video_file = video_file
        self.scale_unit = scale_unit
        self.created_at = created_at
        self.attribution = attribution
        self.is_custom_pro = is_custom_pro
    }
}

public struct RadarAxes: Codable, Equatable {
    public var stance: Int
    public var rom_power: Int
    public var vision: Int
    public var tempo_release: Int
    public var stability: Int

    public init(stance: Int, rom_power: Int, vision: Int, tempo_release: Int, stability: Int) {
        self.stance = stance
        self.rom_power = rom_power
        self.vision = vision
        self.tempo_release = tempo_release
        self.stability = stability
    }
}

public struct FormScores: Codable, Equatable {
    public var overall: Int
    public var axes: RadarAxes

    public init(overall: Int, axes: RadarAxes) {
        self.overall = overall
        self.axes = axes
    }
}

public struct SummaryMetrics: Codable, Equatable {
    public var avg_knee_angle: Double
    public var min_knee_angle: Double
    public var avg_torso_lean_deg: Double
    public var hip_vertical_std: Double
    public var stride_symmetry_pct: Double
    public var avg_shin_angle_deg: Double
    public var look_up_ratio: Double
    public var avg_hand_spacing: Double
    public var puck_zone_width: Double
    public var dribble_hz: Double
    public var weight_transfer_vel: Double
    public var top_hand_extension: Double
    public var release_knee_angle: Double
    public var release_torso_lean_deg: Double
    public var quick_release_ms: Double
    public var release_head_up_ratio: Double

    public init(
        avg_knee_angle: Double,
        min_knee_angle: Double,
        avg_torso_lean_deg: Double,
        hip_vertical_std: Double,
        stride_symmetry_pct: Double,
        avg_shin_angle_deg: Double,
        look_up_ratio: Double,
        avg_hand_spacing: Double,
        puck_zone_width: Double,
        dribble_hz: Double,
        weight_transfer_vel: Double,
        top_hand_extension: Double,
        release_knee_angle: Double,
        release_torso_lean_deg: Double,
        quick_release_ms: Double,
        release_head_up_ratio: Double
    ) {
        self.avg_knee_angle = avg_knee_angle
        self.min_knee_angle = min_knee_angle
        self.avg_torso_lean_deg = avg_torso_lean_deg
        self.hip_vertical_std = hip_vertical_std
        self.stride_symmetry_pct = stride_symmetry_pct
        self.avg_shin_angle_deg = avg_shin_angle_deg
        self.look_up_ratio = look_up_ratio
        self.avg_hand_spacing = avg_hand_spacing
        self.puck_zone_width = puck_zone_width
        self.dribble_hz = dribble_hz
        self.weight_transfer_vel = weight_transfer_vel
        self.top_hand_extension = top_hand_extension
        self.release_knee_angle = release_knee_angle
        self.release_torso_lean_deg = release_torso_lean_deg
        self.quick_release_ms = quick_release_ms
        self.release_head_up_ratio = release_head_up_ratio
    }

    public func value(for key: String) -> Double? {
        switch key {
        case "avg_knee_angle": return avg_knee_angle
        case "min_knee_angle": return min_knee_angle
        case "avg_torso_lean_deg": return avg_torso_lean_deg
        case "hip_vertical_std": return hip_vertical_std
        case "stride_symmetry_pct": return stride_symmetry_pct
        case "avg_shin_angle_deg": return avg_shin_angle_deg
        case "look_up_ratio": return look_up_ratio
        case "avg_hand_spacing": return avg_hand_spacing
        case "puck_zone_width": return puck_zone_width
        case "dribble_hz": return dribble_hz
        case "weight_transfer_vel": return weight_transfer_vel
        case "top_hand_extension": return top_hand_extension
        case "release_knee_angle": return release_knee_angle
        case "release_torso_lean_deg": return release_torso_lean_deg
        case "quick_release_ms": return quick_release_ms
        case "release_head_up_ratio": return release_head_up_ratio
        default: return nil
        }
    }
}

public struct KeyframeEvent: Codable, Equatable, Identifiable {
    public var id: String { "\(type)_\(frame)" }
    public var type: String
    public var label: String
    public var frame: Int
    public var t: Double
    public var severity: String

    public init(type: String, label: String, frame: Int, t: Double, severity: String) {
        self.type = type
        self.label = label
        self.frame = frame
        self.t = t
        self.severity = severity
    }
}

public struct FrameMetrics: Codable, Equatable {
    public var l_knee_angle: Double
    public var r_knee_angle: Double
    public var torso_lean_deg: Double
    public var shin_angle_deg: Double
    public var head_pitch_score: Double
    public var head_down: Bool
    public var hand_spacing: Double
    public var top_hand_reach: Double
    public var hip_vel: Double
    public var wrist_vel: Double
    public var puck_x: Double

    public init(
        l_knee_angle: Double,
        r_knee_angle: Double,
        torso_lean_deg: Double,
        shin_angle_deg: Double,
        head_pitch_score: Double,
        head_down: Bool,
        hand_spacing: Double,
        top_hand_reach: Double,
        hip_vel: Double,
        wrist_vel: Double,
        puck_x: Double
    ) {
        self.l_knee_angle = l_knee_angle
        self.r_knee_angle = r_knee_angle
        self.torso_lean_deg = torso_lean_deg
        self.shin_angle_deg = shin_angle_deg
        self.head_pitch_score = head_pitch_score
        self.head_down = head_down
        self.hand_spacing = hand_spacing
        self.top_hand_reach = top_hand_reach
        self.hip_vel = hip_vel
        self.wrist_vel = wrist_vel
        self.puck_x = puck_x
    }
}

public struct MotionFrame: Codable, Equatable {
    public var idx: Int
    public var t: Double
    public var video_t: Double
    public var pose_px: [String: [Double]]
    public var pose_norm: [String: [Double]]
    public var tracks_px: [String: [Double]]
    public var tracks_norm: [String: [Double]]
    public var metrics: FrameMetrics

    public init(
        idx: Int,
        t: Double,
        video_t: Double,
        pose_px: [String: [Double]],
        pose_norm: [String: [Double]],
        tracks_px: [String: [Double]],
        tracks_norm: [String: [Double]],
        metrics: FrameMetrics
    ) {
        self.idx = idx
        self.t = t
        self.video_t = video_t
        self.pose_px = pose_px
        self.pose_norm = pose_norm
        self.tracks_px = tracks_px
        self.tracks_norm = tracks_norm
        self.metrics = metrics
    }
}

public struct CoachingDiff: Codable, Equatable, Identifiable {
    public var id: String { "\(metric)_\(worst_frame)" }
    public var metric: String
    public var label: String
    public var mine: Double
    public var pro: Double?
    public var delta: Double
    public var severity: String
    public var worst_frame: Int
    public var message: String

    public init(metric: String, label: String, mine: Double, pro: Double?, delta: Double, severity: String, worst_frame: Int, message: String) {
        self.metric = metric
        self.label = label
        self.mine = mine
        self.pro = pro
        self.delta = delta
        self.severity = severity
        self.worst_frame = worst_frame
        self.message = message
    }
}

public struct ComparisonResult: Codable, Equatable {
    public var pro_template_id: String
    public var dtw_align_map: [Int]
    public var diffs: [CoachingDiff]

    public init(pro_template_id: String, dtw_align_map: [Int], diffs: [CoachingDiff]) {
        self.pro_template_id = pro_template_id
        self.dtw_align_map = dtw_align_map
        self.diffs = diffs
    }
}

public struct AnalysisResult: Codable, Equatable, Identifiable {
    public var id: String { meta.clip_id }
    public var format_version: String
    public var meta: ClipMeta
    public var scores: FormScores
    public var summary: SummaryMetrics
    public var events: [KeyframeEvent]
    public var frames: [MotionFrame]
    public var comparison: ComparisonResult?

    public init(
        format_version: String = "hymotion-v2",
        meta: ClipMeta,
        scores: FormScores,
        summary: SummaryMetrics,
        events: [KeyframeEvent],
        frames: [MotionFrame],
        comparison: ComparisonResult? = nil
    ) {
        self.format_version = format_version
        self.meta = meta
        self.scores = scores
        self.summary = summary
        self.events = events
        self.frames = frames
        self.comparison = comparison
    }
}

public struct ProTemplateEntry: Codable, Equatable, Identifiable {
    public var id: String
    public var title: String
    public var subtitle: String?
    public var technique: String
    public var camera_angle: String
    public var surface: String
    public var surface_preset: String?
    public var handedness: String
    public var video_file: String
    public var json_file: String
    public var fps: Double
    public var frame_count: Int
    public var overall_score: Int
    public var attribution: String?
}

public struct ProManifest: Codable, Equatable {
    public var schema_version: String
    public var generated_at: String?
    public var templates: [ProTemplateEntry]
}

public struct RuleMetricLabel: Codable, Equatable {
    public var label: String
    public var unit: String?
    public var is_ratio: Bool?
    public var lower_better: Bool?
}

public struct RuleCheck: Codable, Equatable {
    public var metric: String
    public var mode: String
    public var warn_delta: Double?
    public var bad_delta: Double?
    public var warn_value: Double?
    public var bad_value: Double?
    public var warn_ratio: Double?
    public var bad_ratio: Double?
    public var msg_high: String?
    public var msg_low: String?
}

public struct ScoreWeights: Codable, Equatable {
    public var stance: Double
    public var rom_power: Double
    public var vision: Double
    public var tempo_release: Double
    public var stability: Double
}

public struct TechniqueRule: Codable, Equatable {
    public var label: String
    public var short_label: String?
    public var category: String
    public var required_angle: String
    public var default_pro_id: String
    public var score_weights: ScoreWeights
    public var checks: [RuleCheck]
}

public struct DefaultThresholds: Codable, Equatable {
    public var head_down_pitch: Double
    public var alert_knee_angle_deg: Double
    public var alert_cooldown_sec: Double
}

public struct BiomechanicsRules: Codable, Equatable {
    public var schema_version: String
    public var default_thresholds: DefaultThresholds
    public var axis_labels: [String: String]
    public var metric_labels: [String: RuleMetricLabel]
    public var techniques: [String: TechniqueRule]
}
