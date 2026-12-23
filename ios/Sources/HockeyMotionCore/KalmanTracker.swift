import Foundation

public struct Kalman1D {
    public var x: Double
    public var v: Double
    public var gain: Double
    public var initialized: Bool

    public init(x: Double = 0, gain: Double = 0.5) {
        self.x = x
        self.v = 0
        self.gain = gain
        self.initialized = false
    }

    public mutating func predict() -> Double {
        guard initialized else { return x }
        x += v
        v *= 0.92
        return x
    }

    public mutating func update(_ meas: Double, gainOverride: Double? = nil) -> Double {
        guard initialized else {
            x = meas
            v = 0
            initialized = true
            return x
        }
        let g = gainOverride ?? gain
        let d = meas - x
        x += g * d
        v += 0.35 * d
        return x
    }
}

/// 2D Kalman tracker using innovation velocity update so constant-velocity motion converges accurately.
public struct Kalman2D {
    public var x: Double
    public var y: Double
    public var vx: Double
    public var vy: Double
    public var gain: Double
    public var initialized: Bool

    public init(x: Double = 0, y: Double = 0, gain: Double = 0.52) {
        self.x = x
        self.y = y
        self.vx = 0
        self.vy = 0
        self.gain = gain
        self.initialized = false
    }

    @discardableResult
    public mutating func predict() -> (Double, Double) {
        guard initialized else { return (x, y) }
        x += vx
        y += vy
        vx *= 0.92
        vy *= 0.92
        return (x, y)
    }

    @discardableResult
    public mutating func update(_ measX: Double, _ measY: Double, gainOverride: Double? = nil) -> (Double, Double) {
        guard initialized else {
            x = measX
            y = measY
            vx = 0
            vy = 0
            initialized = true
            return (x, y)
        }
        let g = gainOverride ?? gain
        let dx = measX - x
        let dy = measY - y
        x += g * dx
        y += g * dy
        vx += 0.35 * dx
        vy += 0.35 * dy
        return (x, y)
    }
}
