import AVFoundation
import CoreGraphics
import Foundation
import HockeyMotionCore
import Photos
import UIKit

public enum CompareVideoExporter {
    public static func exportDualMP4(
        mineDoc: AnalysisResult,
        mineVideoURL: URL?,
        proDoc: AnalysisResult?,
        proVideoURL: URL?,
        onProgress: @escaping (Double) -> Void = { _ in }
    ) async throws -> URL {
        let width = 1280
        let height = 720
        let halfW = width / 2
        let topH = 64
        let botH = 54
        let stageH = height - topH - botH

        let outURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("HockeyMotion_compare_\(Int(Date().timeIntervalSince1970)).mp4")
        try? FileManager.default.removeItem(at: outURL)

        let writer = try AVAssetWriter(outputURL: outURL, fileType: .mp4)
        let settings: [String: Any] = [
            AVVideoCodecKey: AVVideoCodecType.h264,
            AVVideoWidthKey: width,
            AVVideoHeightKey: height,
        ]
        let input = AVAssetWriterInput(mediaType: .video, outputSettings: settings)
        input.expectsMediaDataInRealTime = false
        let adaptor = AVAssetWriterInputPixelBufferAdaptor(
            assetWriterInput: input,
            sourcePixelBufferAttributes: [
                kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32ARGB,
                kCVPixelBufferWidthKey as String: width,
                kCVPixelBufferHeightKey as String: height,
            ]
        )
        writer.add(input)
        writer.startWriting()
        writer.startSession(atSourceTime: .zero)

        let mineGen = mineVideoURL.map { url -> AVAssetImageGenerator in
            let g = AVAssetImageGenerator(asset: AVURLAsset(url: url))
            g.appliesPreferredTrackTransform = true
            g.maximumSize = CGSize(width: halfW, height: stageH)
            g.requestedTimeToleranceBefore = .zero
            g.requestedTimeToleranceAfter = .zero
            return g
        }
        let proGen = proVideoURL.map { url -> AVAssetImageGenerator in
            let g = AVAssetImageGenerator(asset: AVURLAsset(url: url))
            g.appliesPreferredTrackTransform = true
            g.maximumSize = CGSize(width: halfW, height: stageH)
            g.requestedTimeToleranceBefore = .zero
            g.requestedTimeToleranceAfter = .zero
            return g
        }

        let frames = mineDoc.frames
        let proFrames = proDoc?.frames ?? []
        let dtw = mineDoc.comparison?.dtw_align_map ?? []
        let indices = Array(frames.indices)
        let fps: Int32 = 30

        let cyan = UIColor(red: 0.133, green: 0.827, blue: 0.933, alpha: 1.0).cgColor
        let orange = UIColor(red: 0.984, green: 0.573, blue: 0.235, alpha: 1.0).cgColor
        let green = UIColor(red: 0.290, green: 0.871, blue: 0.502, alpha: 1.0).cgColor

        for (k, mIdx) in indices.enumerated() {
            while !input.isReadyForMoreMediaData {
                try await Task.sleep(nanoseconds: 10_000_000)
            }
            guard let pool = adaptor.pixelBufferPool else { break }
            var pbOut: CVPixelBuffer?
            CVPixelBufferPoolCreatePixelBuffer(nil, pool, &pbOut)
            guard let pb = pbOut else { continue }

            let mf = frames[mIdx]
            let pIdx = proFrames.isEmpty ? 0 : min(proFrames.count - 1, dtw.indices.contains(mIdx) ? dtw[mIdx] : mIdx)
            let pf = proFrames.isEmpty ? nil : proFrames[pIdx]

            let mCG = mineGen.flatMap { try? $0.copyCGImage(at: CMTime(seconds: mf.video_t, preferredTimescale: 600), actualTime: nil) }
            let pCG = (proGen != nil && pf != nil) ? try? proGen!.copyCGImage(at: CMTime(seconds: pf!.video_t, preferredTimescale: 600), actualTime: nil) : nil

            CVPixelBufferLockBaseAddress(pb, [])
            if let ctx = CGContext(
                data: CVPixelBufferGetBaseAddress(pb),
                width: width,
                height: height,
                bitsPerComponent: 8,
                bytesPerRow: CVPixelBufferGetBytesPerRow(pb),
                space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.noneSkipFirst.rawValue
            ) {
                // Dark background
                ctx.setFillColor(UIColor(red: 0.035, green: 0.051, blue: 0.078, alpha: 1).cgColor)
                ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))

                // Draw real videos (CoreGraphics Y is bottom-up, so stage sits at y = botH)
                func fitRect(img: CGImage, ox: CGFloat) -> CGRect {
                    let iw = CGFloat(img.width); let ih = CGFloat(img.height)
                    let scale = min(CGFloat(halfW - 2) / max(1, iw), CGFloat(stageH) / max(1, ih))
                    let w = iw * scale; let h = ih * scale
                    return CGRect(x: ox + (CGFloat(halfW - 2) - w) / 2, y: CGFloat(botH) + (CGFloat(stageH) - h) / 2, width: w, height: h)
                }
                var mineRect = CGRect(x: 0, y: botH, width: halfW - 2, height: stageH)
                var proRect = CGRect(x: halfW + 2, y: botH, width: halfW - 2, height: stageH)
                if let img = mCG { mineRect = fitRect(img: img, ox: 0); ctx.draw(img, in: mineRect) }
                if let img = pCG { proRect = fitRect(img: img, ox: CGFloat(halfW + 2)); ctx.draw(img, in: proRect) }

                // Draw skeletons in CoreGraphics coords (flip Y relative to stage)
                drawSkeleton(ctx: ctx, frame: mf, metaW: Double(mineDoc.meta.video_width), metaH: Double(mineDoc.meta.video_height), ox: Double(mineRect.minX), oy: Double(mineRect.minY), tw: Double(mineRect.width), th: Double(mineRect.height), color: cyan, puckColor: green)
                if let pFrame = pf, let pMeta = proDoc?.meta {
                    drawSkeleton(ctx: ctx, frame: pFrame, metaW: Double(pMeta.video_width), metaH: Double(pMeta.video_height), ox: Double(proRect.minX), oy: Double(proRect.minY), tw: Double(proRect.width), th: Double(proRect.height), color: orange, puckColor: green)
                }

                // Header & footer bars + text using UIKit
                UIGraphicsPushContext(ctx)
                let flip = CGAffineTransform(a: 1, b: 0, c: 0, d: -1, tx: 0, ty: CGFloat(height))
                ctx.saveGState()
                ctx.concatenate(flip)
                let titleStr = "HockeyMotion  |  \(mineDoc.meta.title ?? mineDoc.meta.technique)  |  総合スコア \(mineDoc.scores.overall) / 100"
                (titleStr as NSString).draw(at: CGPoint(x: 24, y: 20), withAttributes: [
                    .font: UIFont.boldSystemFont(ofSize: 22),
                    .foregroundColor: UIColor.white,
                ])
                ("MINE (自分)" as NSString).draw(at: CGPoint(x: 20, y: 80), withAttributes: [
                    .font: UIFont.boldSystemFont(ofSize: 16),
                    .foregroundColor: UIColor(cgColor: cyan),
                ])
                ("PRO (お手本)" as NSString).draw(at: CGPoint(x: halfW + 20, y: 80), withAttributes: [
                    .font: UIFont.boldSystemFont(ofSize: 16),
                    .foregroundColor: UIColor(cgColor: orange),
                ])
                let tip = mineDoc.comparison?.diffs.first?.message ?? ""
                (tip as NSString).draw(at: CGPoint(x: 24, y: height - 36), withAttributes: [
                    .font: UIFont.systemFont(ofSize: 15, weight: .medium),
                    .foregroundColor: UIColor(white: 0.9, alpha: 1),
                ])
                ctx.restoreGState()
                UIGraphicsPopContext()
            }
            CVPixelBufferUnlockBaseAddress(pb, [])

            let pt = CMTime(value: Int64(k), timescale: fps)
            adaptor.append(pb, withPresentationTime: pt)
            onProgress(Double(k + 1) / Double(max(1, indices.count)))
        }

        input.markAsFinished()
        await writer.finishWriting()
        return outURL
    }

    private static func drawSkeleton(ctx: CGContext, frame: MotionFrame, metaW: Double, metaH: Double, ox: Double, oy: Double, tw: Double, th: Double, color: CGColor, puckColor: CGColor) {
        let sx = tw / max(1, metaW)
        let sy = th / max(1, metaH)
        func pt(_ p: [Double]) -> CGPoint {
            CGPoint(x: ox + p[0] * sx, y: oy + (th - p[1] * sy))
        }
        ctx.saveGState()
        ctx.setStrokeColor(color)
        ctx.setLineWidth(3.0)
        ctx.setLineCap(.round)
        for (a, b) in hockeyBonePairs {
            if let pa = frame.pose_px[a], let pb = frame.pose_px[b] {
                ctx.move(to: pt(pa))
                ctx.addLine(to: pt(pb))
                ctx.strokePath()
            }
        }
        if let st = frame.tracks_px["stick_top"], let bh = frame.tracks_px["blade_heel"], let bt = frame.tracks_px["blade_toe"] {
            ctx.setStrokeColor(UIColor.white.cgColor)
            ctx.setLineWidth(2.6)
            ctx.move(to: pt(st))
            ctx.addLine(to: pt(bh))
            ctx.addLine(to: pt(bt))
            ctx.strokePath()
        }
        if let pk = frame.tracks_px["puck"] {
            let p = pt(pk)
            ctx.setFillColor(puckColor)
            ctx.fillEllipse(in: CGRect(x: p.x - 6, y: p.y - 6, width: 12, height: 12))
        }
        ctx.restoreGState()
    }

    public static func saveToPhotos(_ url: URL) async throws {
        try await PHPhotoLibrary.shared().performChanges {
            PHAssetChangeRequest.creationRequestForAssetFromVideo(atFileURL: url)
        }
    }
}
