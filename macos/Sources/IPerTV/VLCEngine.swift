import AppKit
import VLCKit

/// VLC's player: MPEG-TS, MKV and nearly everything else. It only draws the video: the page has its controls.
final class VLCEngine: NSObject, Engine, VLCMediaPlayerDelegate {
	/// Stays the same view: each stream gets a video view of its own inside, as VLC draws into it until it's closed.
	private let container = NSView()
	private var player: VLCMediaPlayer?
	private var started = false
	private var lastTracks: NSDictionary?
	private var segmenter: HLSSegmenter?
	private let sharing: SharingModule
	/// Called when what's playing must be loaded again to be shared: its video has to be converted.
	var reload: (() -> Void)?
	/// Closing a stream waits for the network, so it's done here, in order, off the main thread.
	private let closing = DispatchQueue(label: "ipertv.vlc.closing", qos: .userInitiated)
	weak var delegate: EngineDelegate?

	init(sharing: SharingModule) { self.sharing = sharing }

	var view: NSView { container }
	/// VLC doesn't count the pictures of a stream it shares: then, whether it has made its view for them.
	var hasPicture: Bool {
		(player?.media?.statistics.displayedPictures ?? 0) > 0 || (segmenter != nil && started && container.subviews.last?.subviews.isEmpty == false)
	}
	/// 0–100, kept from one stream to the next.
	var volume = 100 { didSet { player?.audio?.volume = Int32(min(100, max(0, volume))) } }

	func load(_ stream: Stream) {
		let video = VLCVideoView(frame: container.bounds)
		video.autoresizingMask = [.width, .height]
		container.addSubview(video)
		let player = VLCMediaPlayer(videoView: video)
		let media = VLCMedia(url: stream.url)
		media.addOption(":network-caching=1500")
		if let agent = stream.userAgent { media.addOption(":http-user-agent=\(agent)") }
		if let referrer = stream.referrer { media.addOption(":http-referrer=\(referrer)") }
		if stream.position > 0 { media.addOption(":start-time=\(stream.position)") }
		segmenter = sharing.segmenter(for: stream.url) { [weak self, weak player] in
			guard let self, let player, player === self.player else { return }
			reload?()
		}
		if let segmenter { share(media, segmenter, video: sharing.conversion(for: stream.url)) }
		started = false
		lastTracks = nil
		player.delegate = self
		player.media = media
		self.player = player
		player.play()
	}

	/// Plays as usual, and writes a copy that phones and browsers can play: H.264 as it is, or made with the Mac's video
	/// hardware; stereo AAC sound, as theirs varies too much. Without subtitles, which would need the picture redrawn.
	private func share(_ media: VLCMedia, _ segmenter: HLSSegmenter, video: String) {
		media.addOption(":sout=#duplicate{dst=display,dst=\"transcode{\(video)acodec=mp4a,ab=160,channels=2,samplerate=48000}"
			+ ":std{access=fd,mux=ts,dst=\(segmenter.input)}\",select=\"no-spu\"}")
		media.addOption(":no-sout-all") // the chosen sound track, not all of them at once
	}

	func stop(done: @escaping () -> Void) {
		if let old = player {
			player = nil
			old.delegate = nil
			let segmenter = segmenter
			self.segmenter = nil
			let video = container.subviews
			closing.async {
				old.stop()
				segmenter?.finish()
				// Released on the main thread, after its last frame.
				DispatchQueue.main.async {
					video.forEach { $0.removeFromSuperview() }
					withExtendedLifetime(old) {}
				}
			}
		}
		whenStopped(done)
	}

	func whenStopped(_ done: @escaping () -> Void) {
		closing.async { DispatchQueue.main.async(execute: done) }
	}

	var time: (position: Double, duration: Double)? {
		guard started, let player else { return nil }
		return (Double(player.time.intValue) / 1000, Double(max(0, player.media?.length.intValue ?? 0)) / 1000)
	}

	// MARK: - Controls

	func togglePause() {
		guard let player else { return }
		if player.isPlaying { player.pause() } else { player.play() }
	}

	func seek(to seconds: Double) {
		guard let player, player.isSeekable else { return }
		player.time = VLCTime(int: Int32(seconds * 1000))
	}

	var audioTrack: Int32 {
		get { player?.currentAudioTrackIndex ?? -1 }
		set { player?.currentAudioTrackIndex = newValue }
	}

	var subtitleTrack: Int32 {
		get { player?.currentVideoSubTitleIndex ?? -1 }
		set { player?.currentVideoSubTitleIndex = newValue }
	}

	/// The audio and subtitle tracks, when they aren't what this returned last.
	func changedTracks() -> [String: Any]? {
		guard started, let player else { return nil }
		func list(_ ids: [Any], _ names: [Any]) -> [[String: Any]] {
			zip(ids, names).compactMap { id, name in
				guard let id = id as? NSNumber, id.intValue >= 0 else { return nil } // -1: "Disable"
				return ["id": id.intValue, "name": "\(name)"]
			}
		}
		let tracks: [String: Any] = [
			"audio": list(player.audioTrackIndexes, player.audioTrackNames),
			"subtitles": list(player.videoSubTitlesIndexes, player.videoSubTitlesNames),
			"audioTrack": Int(audioTrack), "subtitleTrack": Int(subtitleTrack)
		]
		guard lastTracks != tracks as NSDictionary else { return nil }
		lastTracks = tracks as NSDictionary
		return tracks
	}

	// MARK: - VLCMediaPlayerDelegate

	func mediaPlayerTimeChanged(_ notification: Notification) {
		onMain(notification) { [self] in
			guard !started else { return }
			started = true
			volume = min(100, max(0, volume)) // only taken once there's sound to set it on
			delegate?.engine(self, changedTo: "playing")
		}
	}

	func mediaPlayerStateChanged(_ notification: Notification) {
		onMain(notification) { [self] in
			switch player?.state {
			case .error: delegate?.engine(self, failed: "The stream can't be opened.")
			case .ended, .stopped:
				// VLC also says "ended" when the server refused the stream.
				if started { delegate?.engine(self, changedTo: "ended") } else { delegate?.engine(self, failed: "The server sent no video.") }
			case .paused: delegate?.engine(self, changedTo: "paused")
			case .playing: if started { delegate?.engine(self, changedTo: "playing") }
			default: break
			}
		}
	}

	/// Runs `body` on the main thread, unless the event is from a stream that was left.
	private func onMain(_ notification: Notification, _ body: @escaping () -> Void) {
		let sender = notification.object as AnyObject?
		DispatchQueue.main.async { [weak self] in
			guard let self, let player, sender === player else { return }
			body()
		}
	}
}
