#!/bin/sh
# Builds the server and installs it (or its new version) on a Linux computer, as a service of your user there:
#   server/deploy.sh [user@]host
# Needs ssh access, and on that computer Node 18+, ffmpeg and systemd. It doesn't use sudo.
set -e
[ -n "$1" ] || { echo "usage: server/deploy.sh [user@]host" >&2; exit 2; }
cd "$(dirname "$0")/.."

ssh "$1" 'set -e
	missing=
	command -v ffmpeg >/dev/null || missing="$missing ffmpeg"
	command -v node >/dev/null || missing="$missing nodejs"
	[ -z "$missing" ] || { echo "Install first:$missing" >&2; exit 1; }
	node -e "if (parseInt(process.versions.node) < 18) { console.error(\"Node 18 or newer is needed, this is \" + process.version); process.exit(1) }"'

pnpm build:server --logLevel warn
COPYFILE_DISABLE=1 tar --no-xattrs -cz -C dist-server server.mjs web -C ../server ipertv.service | ssh "$1" 'set -e
	app="$HOME/.local/share/ipertv-server"
	rm -rf "$app.new" && mkdir -p "$app.new" "$HOME/.config/systemd/user"
	tar -xz -C "$app.new"
	mv "$app.new/ipertv.service" "$HOME/.config/systemd/user/"
	rm -rf "$app" && mv "$app.new" "$app"
	systemctl --user daemon-reload
	systemctl --user enable ipertv 2>/dev/null
	systemctl --user restart ipertv
	sleep 3
	systemctl --user --no-pager --lines 5 status ipertv
	# Without this, the service only runs while you are logged in.
	[ "$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null)" = yes ] || loginctl enable-linger 2>/dev/null ||
		echo "To start it with the computer, run there: sudo loginctl enable-linger $(id -un)"
	echo "Open one of these on a device of the house:"
	set -a; [ ! -f "$HOME/.config/ipertv.env" ] || . "$HOME/.config/ipertv.env"
	node "$app/server.mjs" address'
