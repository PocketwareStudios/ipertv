#!/bin/sh
# Builds the Svelte bundle and the native app into build/IPerTV.app, then opens it.
#   ./run.sh                    build and open
#   ./run.sh --build            build only
#   ./run.sh --self-test <dir>  drive the app against tools/mock-server.mjs, write snapshots to <dir>
# Needs a checkout of svelte-appkit next to this one.
set -e
cd "$(dirname "$0")"
if [ ! -d ../svelte-appkit/packages/svelte-appkit ]; then
	echo "svelte-appkit not found: clone https://github.com/PocketwareStudios/svelte-appkit next to this folder" >&2
	exit 1
fi
[ -d node_modules/hls.js ] || pnpm install
tools/fetch-vlckit.sh
# The two builds don't depend on each other.
pnpm build --logLevel warn &
JS=$!
swift build -q --package-path macos -c release
wait $JS

APP=build/IPerTV.app
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources" "$APP/Contents/Frameworks"
cp macos/Info.plist "$APP/Contents/"
cp "$(swift build --package-path macos -c release --show-bin-path)/IPerTV" "$APP/Contents/MacOS/"
cp dist/app.js macos/AppIcon.icns macos/vendor/VLCKit-LICENSE.txt "$APP/Contents/Resources/"
cp macos/Resources/share.html node_modules/hls.js/dist/hls.light.min.js "$APP/Contents/Resources/"
cp node_modules/hls.js/LICENSE "$APP/Contents/Resources/hls.js-LICENSE.txt"
cp -R macos/vendor/VLCKit.xcframework/*/VLCKit.framework "$APP/Contents/Frameworks/"
codesign --force --sign - "$APP" 2>/dev/null

case "$1" in
--build) ;;
--self-test)
	[ -n "$2" ] || { echo "usage: ./run.sh --self-test <dir>" >&2; exit 2; }
	mkdir -p "$2"
	DIR="$(cd "$2" && pwd)"
	PORT="${SELFTEST_PORT:-8791}"
	IPERTV_DATA_DIR="$(mktemp -d)"
	export IPERTV_DATA_DIR
	node tools/mock-server.mjs "$PORT" build/mock-media >"$DIR/server.log" 2>&1 &
	SERVER=$!
	trap 'kill $SERVER 2>/dev/null || true; wait $SERVER 2>/dev/null || true; rm -rf "$IPERTV_DATA_DIR"' EXIT
	# The first time, it makes its videos.
	for _ in $(seq 600); do curl -sf "http://127.0.0.1:$PORT/ready" >/dev/null && break; sleep 0.2; done
	export SELFTEST_SERVER="http://127.0.0.1:$PORT"
	"$APP/Contents/MacOS/IPerTV" --self-test "$DIR"
	# Again, on the data the first run saved.
	"$APP/Contents/MacOS/IPerTV" --self-test "$DIR"
	;;
*) open "$APP" ;;
esac
