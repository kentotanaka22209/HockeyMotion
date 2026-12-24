import HockeyMotionCore
import SwiftUI

public enum VideoCoordinateMapper {
    public static func aspectFitRect(contentWidth: Double, contentHeight: Double, in containerSize: CGSize) -> CGRect {
        let cw = max(1, contentWidth); let ch = max(1, contentHeight)
        let sw = max(1, Double(containerSize.width)); let sh = max(1, Double(containerSize.height))
        let scale = min(sw / cw, sh / ch)
        let renderW = cw * scale; let renderH = ch * scale
        return CGRect(x: (sw - renderW) * 0.5, y: (sh - renderH) * 0.5, width: renderW, height: renderH)
    }
    public static func normalizedPoint(from location: CGPoint, contentWidth: Double, contentHeight: Double, in containerSize: CGSize) -> CGPoint {
        let rect = aspectFitRect(contentWidth: contentWidth, contentHeight: contentHeight, in: containerSize)
        let nx = (location.x - rect.minX) / max(1, rect.width)
        let ny = (location.y - rect.minY) / max(1, rect.height)
        return CGPoint(x: max(0, min(1, nx)), y: max(0, min(1, ny)))
    }
}

public struct SkeletonOverlayView: View {
    public let frame: MotionFrame?
    public let metaWidth: Double
    public let metaHeight: Double
    public let color: Color
    public let showSkeleton: Bool
    public let showStick: Bool
    public let trailFrames: [MotionFrame]

    public init(
        frame: MotionFrame?,
        metaWidth: Double,
        metaHeight: Double,
        color: Color,
        showSkeleton: Bool = true,
        showStick: Bool = true,
        trailFrames: [MotionFrame] = []
    ) {
        self.frame = frame
        self.metaWidth = max(1, metaWidth)
        self.metaHeight = max(1, metaHeight)
        self.color = color
        self.showSkeleton = showSkeleton
        self.showStick = showStick
        self.trailFrames = trailFrames
    }

    public var body: some View {
        Canvas { context, size in
            guard let f = frame else { return }
            let fitRect = VideoCoordinateMapper.aspectFitRect(contentWidth: metaWidth, contentHeight: metaHeight, in: size)
            let sx = fitRect.width / metaWidth
            let sy = fitRect.height / metaHeight
            func map(_ pt: [Double]) -> CGPoint {
                CGPoint(x: fitRect.minX + pt[0] * sx, y: fitRect.minY + pt[1] * sy)
            }

            if showStick && trailFrames.count > 1 {
                var trail = Path()
                var started = false
                for tf in trailFrames {
                    guard let pk = tf.tracks_px["puck"], pk.count >= 2 else { continue }
                    let p = map(pk)
                    if !started { trail.move(to: p); started = true } else { trail.addLine(to: p) }
                }
                context.stroke(trail, with: .color(Color(red: 0.29, green: 0.87, blue: 0.50).opacity(0.72)), lineWidth: 2.5)
            }

            if showSkeleton {
                for (a, b) in hockeyBonePairs {
                    guard let pa = f.pose_px[a], let pb = f.pose_px[b] else { continue }
                    var seg = Path()
                    seg.move(to: map(pa))
                    seg.addLine(to: map(pb))
                    context.stroke(seg, with: .color(color), style: StrokeStyle(lineWidth: 2.8, lineCap: .round))
                }
                for key in ["nose", "l_shoulder", "r_shoulder", "l_wrist", "r_wrist", "l_hip", "r_hip", "l_knee", "r_knee", "l_ankle", "r_ankle"] {
                    if let pt = f.pose_px[key] {
                        let p = map(pt)
                        context.fill(Path(ellipseIn: CGRect(x: p.x - 3.5, y: p.y - 3.5, width: 7, height: 7)), with: .color(color))
                    }
                }
            }

            if showStick {
                if let st = f.tracks_px["stick_top"], let bh = f.tracks_px["blade_heel"], let bt = f.tracks_px["blade_toe"] {
                    var stick = Path()
                    stick.move(to: map(st))
                    stick.addLine(to: map(bh))
                    stick.addLine(to: map(bt))
                    context.stroke(stick, with: .color(.white.opacity(0.92)), style: StrokeStyle(lineWidth: 2.4, lineCap: .round, lineJoin: .round))
                }
                if let pk = f.tracks_px["puck"] {
                    let p = map(pk)
                    let rect = CGRect(x: p.x - 5.5, y: p.y - 5.5, width: 11, height: 11)
                    context.fill(Path(ellipseIn: rect), with: .color(Color(red: 0.29, green: 0.87, blue: 0.50)))
                    context.stroke(Path(ellipseIn: rect), with: .color(.black), lineWidth: 1.2)
                }
            }
        }
        .allowsHitTesting(false)
    }
}

public struct LiveNormalizedSkeletonView: View {
    public let pose: [String: [Double]]?
    public let color: Color

    public init(pose: [String: [Double]]?, color: Color) {
        self.pose = pose
        self.color = color
    }

    public var body: some View {
        Canvas { context, size in
            guard let p = pose else { return }
            func map(_ pt: [Double]) -> CGPoint {
                CGPoint(x: pt[0] / 100.0 * size.width, y: pt[1] / 100.0 * size.height)
            }
            for (a, b) in hockeyBonePairs {
                guard let pa = p[a], let pb = p[b] else { continue }
                var path = Path()
                path.move(to: map(pa))
                path.addLine(to: map(pb))
                context.stroke(path, with: .color(color), style: StrokeStyle(lineWidth: 4, lineCap: .round))
            }
        }
        .allowsHitTesting(false)
    }
}
