import Foundation
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers

guard CommandLine.arguments.count >= 2 else {
    fputs("Usage: swift generate-icon.swift <output-png-1024>\n", stderr)
    exit(1)
}

let outPath = CommandLine.arguments[1]
let size = 1024
let colorSpace = CGColorSpaceCreateDeviceRGB()
guard let ctx = CGContext(
    data: nil,
    width: size,
    height: size,
    bitsPerComponent: 8,
    bytesPerRow: size * 4,
    space: colorSpace,
    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
) else {
    exit(1)
}

ctx.setAllowsAntialiasing(true)
ctx.setShouldAntialias(true)

// macOS icon safe inset (~100px margin around 824x824 rounded rect)
let inset: CGFloat = 100
let rect = CGRect(x: inset, y: inset, width: CGFloat(size) - inset * 2, height: CGFloat(size) - inset * 2)
let cornerRadius: CGFloat = 186

let bgPath = CGPath(roundedRect: rect, cornerWidth: cornerRadius, cornerHeight: cornerRadius, transform: nil)

// Subtle drop shadow
ctx.saveGState()
ctx.setShadow(offset: CGSize(width: 0, height: -18), blur: 36, color: CGColor(red: 0.10, green: 0.09, blue: 0.08, alpha: 0.24))
ctx.addPath(bgPath)
ctx.setFillColor(CGColor(red: 0.96, green: 0.94, blue: 0.90, alpha: 1.0))
ctx.fillPath()
ctx.restoreGState()

// Warm oat-paper vertical gradient inside squircle
ctx.saveGState()
ctx.addPath(bgPath)
ctx.clip()

let gradColors = [
    CGColor(red: 0.985, green: 0.976, blue: 0.958, alpha: 1.0), // #FBF9F4 top
    CGColor(red: 0.933, green: 0.914, blue: 0.875, alpha: 1.0)  // #EEE9DF bottom
] as CFArray
if let gradient = CGGradient(colorsSpace: colorSpace, colors: gradColors, locations: [0.0, 1.0]) {
    ctx.drawLinearGradient(
        gradient,
        start: CGPoint(x: CGFloat(size) / 2, y: rect.maxY),
        end: CGPoint(x: CGFloat(size) / 2, y: rect.minY),
        options: []
    )
}

// Hairline inner border highlight
ctx.addPath(bgPath)
ctx.setStrokeColor(CGColor(red: 0.10, green: 0.098, blue: 0.094, alpha: 0.10))
ctx.setLineWidth(6)
ctx.strokePath()
ctx.restoreGState()

// Minimal 4-bar audio wave emblem (ink + terracotta accent bar)
let cx = CGFloat(size) / 2
let cy = CGFloat(size) / 2
let barWidth: CGFloat = 78
let gap: CGFloat = 54
let bars: [(height: CGFloat, isAccent: Bool)] = [
    (210, false),
    (400, true),
    (310, false),
    (170, false)
]

let totalW = CGFloat(bars.count) * barWidth + CGFloat(bars.count - 1) * gap
let startX = cx - totalW / 2

for (idx, bar) in bars.enumerated() {
    let x = startX + CGFloat(idx) * (barWidth + gap)
    let y = cy - bar.height / 2
    let barRect = CGRect(x: x, y: y, width: barWidth, height: bar.height)
    let barPath = CGPath(roundedRect: barRect, cornerWidth: barWidth / 2, cornerHeight: barWidth / 2, transform: nil)
    ctx.addPath(barPath)
    if bar.isAccent {
        // Warm terracotta accent (#B85D32)
        ctx.setFillColor(CGColor(red: 0.722, green: 0.365, blue: 0.196, alpha: 1.0))
    } else {
        // Crisp charcoal ink (#1A1918)
        ctx.setFillColor(CGColor(red: 0.102, green: 0.098, blue: 0.094, alpha: 1.0))
    }
    ctx.fillPath()
}

guard let cgImg = ctx.makeImage() else { exit(1) }
let url = URL(fileURLWithPath: outPath)
guard let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil) else {
    exit(1)
}
CGImageDestinationAddImage(dest, cgImg, nil)
guard CGImageDestinationFinalize(dest) else {
    exit(1)
}
print("Generated \(outPath)")
