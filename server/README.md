# IPerTV server

Runs on a Linux computer next to the TV, or anywhere in the house. It holds the one connection to your provider; phones,
tablets, computers and the TV open its page in a browser to choose a channel and watch. Everyone sees the same channel.

## Install

The Linux computer needs Node 18 or newer, ffmpeg and systemd (on Debian or Ubuntu: `sudo apt install nodejs ffmpeg`).
With Intel graphics, `intel-media-va-driver-non-free` lets it convert video with the graphics chip; your user there must be in the `render` group.
From this Mac, with ssh access to it:

```sh
server/deploy.sh user@host    # also to update it later
```

It installs into `~/.local/share/ipertv-server`, as a service of your user, and prints the address to open. To see it
again: `node ~/.local/share/ipertv-server/server.mjs address`. The log: `journalctl --user -u ipertv`.

- **TV plugged into the server:** open the address with `#tv` at the end, in a full-screen browser. Arrow keys and
  Enter choose a channel, which then fills the screen; Enter shows the list again, Escape goes back.
  `server/deploy.sh user@host --tv` opens it there by itself, now and each time that user's desktop starts (needs Chrome
  or Chromium, and automatic login to work without a keyboard). To stop that, on that computer:
  `systemctl --user disable --now ipertv-tv`.
- **TV with an app such as VLC:** the address with `live.m3u8` at the end.
- **iPhone:** in Safari, Share → Add to Home Screen makes it look like an app. AirPlay works from the player.

## How it works

ffmpeg opens the stream and cuts it into HLS segments, which the server keeps in memory. H.264 video is passed on
untouched. Anything else (HEVC, MPEG-2…) is converted, at most to 1080p, with the graphics chip when ffmpeg can use it
(VAAPI, NVENC, V4L2), else with the processor. The sound becomes stereo AAC. Subtitles aren't shown.

The next channel is only opened once the connection to the one before is closed. When nobody has watched for two
minutes, the stream is stopped, so the membership can be used elsewhere.

Settings go in `~/.config/ipertv.env`: `IPERTV_PORT` (8787), `IPERTV_IDLE_SECONDS` (120), `IPERTV_FFMPEG`.

## Who can use it

It only answers private network addresses, and only with the random code in its address. Anyone at home who has the
address can watch, change the channel, and add or remove sources. The page is plain HTTP: don't open its port to the
internet. Passwords are kept in `~/.local/share/ipertv`, readable by your user only, and are never sent back to a
device; other users of the same Linux computer can see the stream's address in the list of processes while it plays.
