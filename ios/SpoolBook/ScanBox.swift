import CoreGraphics
import Foundation

/// Pure geometry helpers for the camera scan box so only barcodes and text
/// inside the drawn frame count, and so unit tests can verify every rotation
/// and aspect ratio without a camera.
enum ScanBox {
    struct NormalizedRect: Equatable {
        let left: CGFloat
        let top: CGFloat
        let right: CGFloat
        let bottom: CGFloat

        var width: CGFloat { right - left }
        var height: CGFloat { bottom - top }
        var centerX: CGFloat { (left + right) / 2 }
        var centerY: CGFloat { (top + bottom) / 2 }
    }

    /// Normalized box fractions matching `.scan-aim` on the web:
    /// - Codes / QR: wide horizontal window.
    /// - Label: taller window for multi-line printed text + barcode.
    static func fraction(for mode: ScanMode) -> NormalizedRect {
        switch mode {
        case .codes, .qr:
            return NormalizedRect(left: 0.08, top: 0.22, right: 0.92, bottom: 0.78)
        case .label:
            return NormalizedRect(left: 0.06, top: 0.08, right: 0.94, bottom: 0.92)
        }
    }

    /// Computes the scan box in view coordinates, keeping clear of reserved regions
    /// such as the bottom control bar, safe area, or an active fold division.
    static func viewRect(
        viewSize: CGSize,
        mode: ScanMode,
        topReserve: CGFloat = 0,
        bottomReserve: CGFloat = 0,
        leadingInset: CGFloat = 0,
        trailingInset: CGFloat = 0
    ) -> CGRect {
        let usableW = max(1, viewSize.width - leadingInset - trailingInset)
        let usableH = max(1, viewSize.height - topReserve - bottomReserve)
        let f = fraction(for: mode)
        return CGRect(
            x: leadingInset + usableW * f.left,
            y: topReserve + usableH * f.top,
            width: usableW * f.width,
            height: usableH * f.height
        )
    }

    /// If an active fold division intersects the view, picks the larger unobstructed
    /// side (left/right or top/bottom) so the scan box and buttons stay off the hinge.
    static func usableRectAvoidingDivisions(in bounds: CGRect, divisions: [CGRect]) -> CGRect {
        var usable = bounds
        for div in divisions where div.intersects(usable) {
            if div.height >= div.width {
                // Vertical fold splitting left and right.
                let leftW = max(0, div.minX - usable.minX)
                let rightW = max(0, usable.maxX - div.maxX)
                if rightW >= leftW {
                    usable = CGRect(x: div.maxX, y: usable.minY, width: rightW, height: usable.height)
                } else {
                    usable = CGRect(x: usable.minX, y: usable.minY, width: leftW, height: usable.height)
                }
            } else {
                // Horizontal fold splitting top and bottom.
                let topH = max(0, div.minY - usable.minY)
                let bottomH = max(0, usable.maxY - div.maxY)
                if topH >= bottomH {
                    usable = CGRect(x: usable.minX, y: usable.minY, width: usable.width, height: topH)
                } else {
                    usable = CGRect(x: usable.minX, y: div.maxY, width: usable.width, height: bottomH)
                }
            }
        }
        return usable
    }

    /// Upright dimensions of a raw camera frame after applying `rotationDegrees`.
    static func uprightSize(frameWidth: CGFloat, frameHeight: CGFloat, rotationDegrees: Int) -> CGSize {
        let rot = ((rotationDegrees % 360) + 360) % 360
        if rot == 90 || rot == 270 {
            return CGSize(width: frameHeight, height: frameWidth)
        }
        return CGSize(width: frameWidth, height: frameHeight)
    }

    /// Maps a box drawn in view coordinates into the upright (rotated) image
    /// coordinate space, assuming aspect-fill center cropping.
    static func imageBoxRect(
        frameWidth: CGFloat,
        frameHeight: CGFloat,
        rotationDegrees: Int,
        viewWidth: CGFloat,
        viewHeight: CGFloat,
        boxInView: CGRect
    ) -> CGRect {
        let img = uprightSize(frameWidth: frameWidth, frameHeight: frameHeight, rotationDegrees: rotationDegrees)
        guard img.width > 0, img.height > 0, viewWidth > 0, viewHeight > 0 else {
            return CGRect(x: 0, y: 0, width: max(0, img.width), height: max(0, img.height))
        }
        let scale = max(viewWidth / img.width, viewHeight / img.height)
        let offsetX = (viewWidth - img.width * scale) / 2
        let offsetY = (viewHeight - img.height * scale) / 2

        let left = min(max(0, (boxInView.minX - offsetX) / scale), img.width)
        let top = min(max(0, (boxInView.minY - offsetY) / scale), img.height)
        let right = min(max(0, (boxInView.maxX - offsetX) / scale), img.width)
        let bottom = min(max(0, (boxInView.maxY - offsetY) / scale), img.height)
        return CGRect(x: left, y: top, width: max(0, right - left), height: max(0, bottom - top))
    }

    static func isCenterInside(_ candidate: CGRect, in box: CGRect) -> Bool {
        box.contains(CGPoint(x: candidate.midX, y: candidate.midY))
    }

    static func distanceSqToCenter(of candidate: CGRect, in box: CGRect) -> CGFloat {
        let dx = candidate.midX - box.midX
        let dy = candidate.midY - box.midY
        return dx * dx + dy * dy
    }

    /// Keeps only items whose center lies inside `box`, sorted closest to the center first.
    static func selectInsideSorted<T>(_ items: [T], in box: CGRect, bounds: (T) -> CGRect?) -> [T] {
        items.compactMap { item -> (T, CGFloat)? in
            guard let rect = bounds(item), isCenterInside(rect, in: box) else { return nil }
            return (item, distanceSqToCenter(of: rect, in: box))
        }
        .sorted { $0.1 < $1.1 }
        .map(\.0)
    }
}
