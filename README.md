<img src="docs/icon.svg" alt="" width="128" height="128">

# IPerTV

A native macOS IPTV player: Svelte 5 components drawn as AppKit views by
[svelte-appkit](https://github.com/PocketwareStudios/svelte-appkit), with no web view and no Electron.
It is an independent rewrite modelled on the features of [IPTVnator](https://github.com/4gray/iptvnator); it shares no
code with it and isn't affiliated with it.

IPerTV is a player: it comes with no channels.

## Run it

Needs macOS 14+, Xcode, Node 22, pnpm, and a checkout of `svelte-appkit` next to this folder. The first build downloads
VLC's engine from VideoLAN (88 MB).

```sh
./run.sh                          # build build/IPerTV.app and open it
./run.sh --self-test /tmp/check   # drive the app against a mock provider (needs ffmpeg), save snapshots
pnpm check && pnpm test           # types, unit tests, the server and its page (in Chrome or Chromium, when there is one)
node tools/mock-server.mjs        # a provider to try by hand: see the top of the file
```

## What works

- Sources: M3U link, M3U file, Xtream Codes, Stalker / Ministra portal (MAC address, live TV only); several at once, with a saved copy for a fast start or when offline.
- Live TV: groups, search, logos, what's on now, the channel's schedule (XMLTV, plain or gzip; Xtream's short guide).
  When a playlist declares more than five guides, those of its channels' countries are used.
- Movies and series (Xtream): posters, details, seasons, resume, next episode.
- Plays HLS, MP4, MPEG-TS, MKV and most other formats, with a choice of audio and subtitle tracks.
- Favorites and history across sources, full screen, light and dark.
- Opens a stream in VLC, IINA or mpv when they're installed.
- Sharing: the other devices of the house watch what the Mac plays, through its one connection to the provider.

## Not yet

- Picture in picture and AirPlay with VLC's engine (Apple's player has them).
- Movies and series of portals, portals that also ask for a username, catch-up, the multi-channel guide grid, search across sources, downloads, TMDB,
  parental lock, translations, backup, remote control.
- iOS and Android: the Svelte code is shared, but the modules in `macos/` need a version for each.

## Two players

Apple's player (AVPlayer) opens HLS and MP4, for its picture in picture, AirPlay and low power use. Everything else goes
to VLC's engine, which also takes over when Apple's player can't open a stream. "No sound or picture?" switches by hand,
for the streams Apple's player opens without being able to play them fully. `src/lib/playback.ts` decides.

VLC's engine is [VLCKit](https://code.videolan.org/videolan/VLCKit), under the LGPL 2.1. `tools/fetch-vlckit.sh` pins its
version and checksum. If you give the app to others, the licence asks you to include its text (run.sh puts it in the app),
say that the app uses VLCKit and where its source is, and let people replace the framework
(`IPerTV.app/Contents/Frameworks/VLCKit.framework`) with their own build.

## Sharing

Off until you start it, in the Sharing screen. Phones, tablets and computers open a page (there's a QR code); a TV opens the
`.m3u8` address in VLC or a similar app. Everyone sees the channel chosen on the Mac, a few seconds later.

- VLC's engine then plays everything, and writes a copy of the stream that the app cuts into HLS segments, kept in memory.
  H.264 video is passed on untouched; the rest (HEVC, MPEG-2…) is converted by the Mac's video hardware, to 1080p at most.
  The sound becomes stereo AAC. Subtitles aren't shared.
- The address holds a random code and only private network addresses are answered, but it is plain HTTP: anyone on your
  network who has the address can watch. It never shows the provider's address or password.
- The Mac must stay awake with the app open. Check that your provider's terms allow it.

The page plays the stream with [hls.js](https://github.com/video-dev/hls.js) (Apache 2.0).

### Without the Mac

[`server/`](server/README.md) is the same idea for a Linux computer: it holds the connection, and the house chooses
channels and watches in a browser.

## How it's made

| Path | What |
| --- | --- |
| `docs/icon.svg` | The icon; `tools/make-icon.sh` turns it into `macos/AppIcon.icns` |
| `src/lib/` | Playlists, Xtream and portals (no UI, unit tested), and `app.svelte.ts`, the app's state |
| `src/views/` | The screens |
| `server/` | The Linux server: `src/` (Node and ffmpeg) and `web/`, its page; it shares `src/lib/` with the app |
| `src/selftest.ts` | The end-to-end test |
| `macos/Sources/IPerTV/PlayerModule.swift` | The player, placed over the `<img alt="Video player">` in `Pane.svelte`; `SystemEngine.swift` is Apple's, `VLCEngine.swift` VLC's |
| `macos/Sources/IPerTV/SharingModule.swift` | Sharing; `HLSSegmenter.swift` cuts the stream, `HLSStore.swift` keeps it, `ShareServer.swift` serves it, with the page in `macos/Resources/share.html` |
| `macos/Sources/IPerTV/GuideModule.swift` | Downloads and reads XMLTV off the main thread |
| `macos/Sources/IPerTV/StorageModule.swift` | JSON files in `~/Library/Application Support/com.pocketwarestudios.ipertv` |
| `macos/Sources/IPerTV/RowClicks.swift` | Makes whole rows clickable (svelte-appkit only gives clicks to buttons) |

Passwords are stored in those JSON files, readable only by your user account, not in the Keychain.

## License

MIT, see [LICENSE](LICENSE). VLCKit, which the build downloads, is under the LGPL 2.1 (see [Two players](#two-players)), and hls.js under the Apache License 2.0.
