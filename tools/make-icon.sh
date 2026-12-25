#!/bin/sh
# Turns docs/icon.svg into macos/AppIcon.icns. Run it after changing the drawing.
set -e
cd "$(dirname "$0")/.."
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
mkdir "$TMP/AppIcon.iconset"
cat >"$TMP/render.swift" <<'SWIFT'
import AppKit
let image = NSImage(contentsOfFile: CommandLine.arguments[1])!
for points in [16, 32, 128, 256, 512] {
	for scale in [1, 2] {
		let size = points * scale
		let rep = NSBitmapImageRep(
			bitmapDataPlanes: nil, pixelsWide: size, pixelsHigh: size, bitsPerSample: 8, samplesPerPixel: 4,
			hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
		NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
		NSGraphicsContext.current!.imageInterpolation = .high
		image.draw(in: NSRect(x: 0, y: 0, width: size, height: size))
		let name = "icon_\(points)x\(points)\(scale == 2 ? "@2x" : "").png"
		try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: CommandLine.arguments[2]).appendingPathComponent(name))
	}
}
SWIFT
swift "$TMP/render.swift" docs/icon.svg "$TMP/AppIcon.iconset"
iconutil -c icns "$TMP/AppIcon.iconset" -o macos/AppIcon.icns
