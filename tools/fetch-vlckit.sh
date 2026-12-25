#!/bin/sh
# Gets VLC's engine (VLCKit, LGPL 2.1) from VideoLAN into macos/vendor/, once. run.sh calls it.
# It keeps only this Mac's architecture and drops the debug symbols: 404 MB become about 40.
set -e
cd "$(dirname "$0")/../macos"
VERSION=3.7.3-319ed2c0-79128878
# VideoLAN publishes no checksum for this file: this is the copy the app was first built and tested with.
SHA256=019afdae4e2e2d0f3ac325fac8f7ba0af25dca70b9d157df7d60db88e0be8e5d
[ "$(cat vendor/VERSION 2>/dev/null)" = "$VERSION" ] && exit 0

echo "Getting VLCKit $VERSION (88 MB)…"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
curl -fL --progress-bar -o "$TMP/vlckit.tar.xz" "${VLCKIT_URL:-https://download.videolan.org/cocoapods/prod/VLCKit-$VERSION.tar.xz}"
echo "$SHA256  $TMP/vlckit.tar.xz" | shasum -a 256 -c - >/dev/null || { echo "VLCKit: wrong checksum, not used" >&2; exit 1; }
tar xJf "$TMP/vlckit.tar.xz" -C "$TMP"
PACKAGE="$TMP/VLCKit - binary package"
FRAMEWORK="$PACKAGE/VLCKit.xcframework/macos-arm64_x86_64/VLCKit.framework"
lipo "$FRAMEWORK/Versions/A/VLCKit" -thin "$(uname -m)" -output "$TMP/thin"
mv "$TMP/thin" "$FRAMEWORK/Versions/A/VLCKit"
codesign --force --sign - "$FRAMEWORK" 2>/dev/null
mkdir -p vendor
rm -rf vendor/VLCKit.xcframework
xcodebuild -create-xcframework -framework "$FRAMEWORK" -output vendor/VLCKit.xcframework >/dev/null
cp "$PACKAGE/COPYING.txt" vendor/VLCKit-LICENSE.txt
echo "$VERSION" >vendor/VERSION
