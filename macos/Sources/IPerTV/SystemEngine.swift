import AVKit

/// Apple's player: HLS and MP4, with the system's controls, picture in picture and AirPlay.
final class SystemEngine: Engine {
	private let player = AVPlayer()
	private let playerView = AVPlayerView()
	private var startAt: Double = 0
	private var statusObserver: NSKeyValueObservation?
	private var itemObservers: [NSObjectProtocol] = []
	private var controlObserver: NSKeyValueObservation?
	weak var delegate: EngineDelegate?

	var view: NSView { playerView }
	var hasPicture: Bool { playerView.isReadyForDisplay }

	init() {
		playerView.player = player
		playerView.controlsStyle = .inline
		playerView.showsFullScreenToggleButton = true
		playerView.allowsPictureInPicturePlayback = true
		controlObserver = player.observe(\.timeControlStatus) { [weak self] _, _ in
			DispatchQueue.main.async { self?.controlChanged() }
		}
	}

	func load(_ stream: Stream) {
		startAt = stream.position
		var options: [String: Any] = [:]
		if let agent = stream.userAgent { options[AVURLAssetHTTPUserAgentKey] = agent }
		// Not in the headers, but the only way to send a Referer (used by most players on Apple systems).
		if let referrer = stream.referrer { options["AVURLAssetHTTPHeaderFieldsKey"] = ["Referer": referrer] }
		let item = AVPlayerItem(asset: AVURLAsset(url: stream.url, options: options))
		statusObserver = item.observe(\.status) { [weak self] item, _ in
			DispatchQueue.main.async { self?.statusChanged(item) }
		}
		itemObservers = [
			NotificationCenter.default.addObserver(forName: AVPlayerItem.didPlayToEndTimeNotification, object: item, queue: .main) { [weak self] _ in
				guard let self else { return }
				delegate?.engine(self, changedTo: "ended")
			},
			NotificationCenter.default.addObserver(forName: AVPlayerItem.failedToPlayToEndTimeNotification, object: item, queue: .main) { [weak self] _ in
				guard let self else { return }
				delegate?.engine(self, failed: "The stream stopped.")
			}
		]
		player.replaceCurrentItem(with: item)
		player.play()
	}

	func stop(done: @escaping () -> Void) {
		statusObserver = nil
		itemObservers.forEach(NotificationCenter.default.removeObserver)
		itemObservers = []
		player.pause()
		player.replaceCurrentItem(with: nil)
		done()
	}

	var time: (position: Double, duration: Double)? {
		guard let item = player.currentItem, item.status == .readyToPlay, startAt == 0 else { return nil }
		let position = player.currentTime().seconds
		let duration = item.duration.seconds // not a number for a live stream
		return position.isFinite ? (position, duration.isFinite ? duration : 0) : nil
	}

	private func statusChanged(_ item: AVPlayerItem) {
		guard item === player.currentItem else { return }
		switch item.status {
		case .readyToPlay:
			if startAt > 0 {
				player.seek(to: CMTime(seconds: startAt, preferredTimescale: 600))
				startAt = 0
			}
		case .failed: delegate?.engine(self, failed: item.error?.localizedDescription ?? "This stream can't be played.")
		default: break
		}
	}

	private func controlChanged() {
		guard player.currentItem != nil else { return }
		switch player.timeControlStatus {
		case .playing: delegate?.engine(self, changedTo: "playing")
		case .paused: delegate?.engine(self, changedTo: "paused")
		default: break
		}
	}
}
