#!/bin/sh
# Builds the server and installs it (or its new version) on a Linux computer, as a service of your user there:
#   server/deploy.sh [user@]host [--tv]
# --tv also opens it on that computer's own screen, now and at each start. Needed once: later runs update it.
# Needs ssh access, and on that computer Node 18+, ffmpeg and systemd. It doesn't use sudo.
set -e
usage() {
	echo "usage: server/deploy.sh [user@]host [--tv]" >&2
	exit 2
}
case "$1" in '' | -*) usage ;; esac
case "$2" in '' | --tv) ;; *) usage ;; esac
cd "$(dirname "$0")/.."

ssh "$1" 'set -e
	missing=
	command -v ffmpeg >/dev/null || missing="$missing ffmpeg"
	command -v node >/dev/null || missing="$missing nodejs"
	[ -z "$missing" ] || { echo "Install first:$missing" >&2; exit 1; }
	node -e "if (parseInt(process.versions.node) < 18) { console.error(\"Node 18 or newer is needed, this is \" + process.version); process.exit(1) }"'

pnpm build:server --logLevel warn
COPYFILE_DISABLE=1 tar --no-xattrs -cz -C dist-server server.mjs web -C ../server ipertv.service ipertv-tv.service | ssh "$1" 'set -e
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

# The TV's screen: when asked for, or set up before.
ssh "$1" "tv=$2;"'set -e
	unit="$HOME/.config/systemd/user/ipertv-tv.service"
	[ -n "$tv" ] || [ -f "$unit" ] || exit 0
	command -v google-chrome >/dev/null || command -v chromium >/dev/null || command -v chromium-browser >/dev/null ||
		{ echo "The TV screen needs Chrome or Chromium: install it first." >&2; exit 1; }
	command -v curl >/dev/null || { echo "The TV screen needs curl: install it first." >&2; exit 1; }
	cp "$HOME/.local/share/ipertv-server/ipertv-tv.service" "$unit"
	systemctl --user daemon-reload
	if [ -z "$tv" ]; then
		# What is open there is the old version.
		systemctl --user try-restart ipertv-tv
		exit 0
	fi
	systemctl --user enable ipertv-tv 2>/dev/null
	if systemctl --user -q is-active graphical-session.target; then
		systemctl --user restart ipertv-tv
		echo "It is open on the screen of that computer, and will be at each start."
	else
		echo "It will open on the screen of that computer when $(id -un) logs in there."
	fi'
