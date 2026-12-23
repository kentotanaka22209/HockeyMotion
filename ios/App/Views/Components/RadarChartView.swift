import HockeyMotionCore
import SwiftUI

public struct RadarChartView: View {
    public let mineAxes: RadarAxes?
    public let proAxes: RadarAxes?

    private let labels = ["姿勢・膝", "可動/移動", "視野", "テンポ", "安定性"]

    public init(mineAxes: RadarAxes?, proAxes: RadarAxes?) {
        self.mineAxes = mineAxes
        self.proAxes = proAxes
    }

    private func vals(_ axes: RadarAxes) -> [Double] {
        [
            Double(axes.stance) / 100.0,
            Double(axes.rom_power) / 100.0,
            Double(axes.vision) / 100.0,
            Double(axes.tempo_release) / 100.0,
            Double(axes.stability) / 100.0,
        ]
    }

    public var body: some View {
        Canvas { context, size in
            let cx = size.width * 0.5
            let cy = size.height * 0.54
            let r = min(size.width, size.height) * 0.34
            let n = 5
            func angle(_ i: Int) -> Double { -.pi / 2 + Double(i) * 2.0 * .pi / Double(n) }

            for level in [0.25, 0.5, 0.75, 1.0] {
                var poly = Path()
                for i in 0..<n {
                    let a = angle(i)
                    let pt = CGPoint(x: cx + cos(a) * r * level, y: cy + sin(a) * r * level)
                    if i == 0 { poly.move(to: pt) } else { poly.addLine(to: pt) }
                }
                poly.closeSubpath()
                context.stroke(poly, with: .color(.white.opacity(0.16)), lineWidth: 1)
            }

            for i in 0..<n {
                let a = angle(i)
                var spoke = Path()
                spoke.move(to: CGPoint(x: cx, y: cy))
                spoke.addLine(to: CGPoint(x: cx + cos(a) * r, y: cy + sin(a) * r))
                context.stroke(spoke, with: .color(.white.opacity(0.14)), lineWidth: 1)

                let lx = cx + cos(a) * (r + 22)
                let ly = cy + sin(a) * (r + 18)
                let text = Text(labels[i]).font(.caption2.bold()).foregroundColor(.secondary)
                context.draw(text, at: CGPoint(x: lx, y: ly))
            }

            func drawPoly(_ axes: RadarAxes, stroke: Color, fill: Color) {
                let vs = vals(axes)
                var path = Path()
                for i in 0..<n {
                    let a = angle(i)
                    let v = max(0.08, min(1.0, vs[i]))
                    let pt = CGPoint(x: cx + cos(a) * r * v, y: cy + sin(a) * r * v)
                    if i == 0 { path.move(to: pt) } else { path.addLine(to: pt) }
                }
                path.closeSubpath()
                context.fill(path, with: .color(fill))
                context.stroke(path, with: .color(stroke), lineWidth: 2)
            }

            if let pro = proAxes {
                drawPoly(pro, stroke: Color(red: 0.984, green: 0.573, blue: 0.235), fill: Color(red: 0.984, green: 0.573, blue: 0.235).opacity(0.16))
            }
            if let mine = mineAxes {
                drawPoly(mine, stroke: Color(red: 0.133, green: 0.827, blue: 0.933), fill: Color(red: 0.133, green: 0.827, blue: 0.933).opacity(0.24))
            }
        }
        .frame(height: 196)
    }
}
