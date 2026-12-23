import Foundation

public enum DTWAligner {
    /// Sakoe-Chiba banded DTW mapping mine frame index -> pro frame index.
    public static func align(mineSeq: [[Double]], proSeq: [[Double]], bandRatio: Double = 0.25) -> [Int] {
        let n = mineSeq.count
        let m = proSeq.count
        guard n > 0, m > 0 else { return [] }
        let band = max(6, Int(round(Double(max(n, m)) * bandRatio)))
        let inf = 1e12
        let cols = m + 1
        var dp = Array(repeating: inf, count: (n + 1) * cols)
        dp[0] = 0

        for i in 1...n {
            let center = Int(round(Double(i * m) / Double(n)))
            let jStart = max(1, center - band)
            let jEnd = min(m, center + band)
            for j in jStart...jEnd {
                let a = mineSeq[i - 1], b = proSeq[j - 1]
                var cost = 0.0
                for k in 0..<min(a.count, b.count) { cost += abs(a[k] - b[k]) }
                let prev = min(dp[(i - 1) * cols + j], dp[i * cols + (j - 1)], dp[(i - 1) * cols + (j - 1)])
                dp[i * cols + j] = cost + prev
            }
        }

        var map = Array(repeating: 0, count: n)
        var i = n, j = m
        while i > 0 && j > 0 {
            map[i - 1] = j - 1
            let dDiag = dp[(i - 1) * cols + (j - 1)]
            let dUp = dp[(i - 1) * cols + j]
            let dLeft = dp[i * cols + (j - 1)]
            if dDiag <= dUp && dDiag <= dLeft {
                i -= 1; j -= 1
            } else if dUp <= dLeft {
                i -= 1
            } else {
                j -= 1
            }
        }
        return map
    }
}
