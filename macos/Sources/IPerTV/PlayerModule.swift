import AppKit
import SvelteAppKit

struct Stream {
	let url: URL
	let userAgent: String?
	let referrer: String?
	/// Seconds to start from.
	let position: Double
}

/// What plays a stream: Apple's player (SystemEngine) or VLC's (VLCEngine).
protocol Engine: AnyObject {
	var view: NSView { get }
	var delegate: EngineDelegate? { get set }
	func load(_ stream: Stream)
	/// Calls `done` once the connection is closed: many accounts allow only one at a time.
	func stop(done: @escaping () -> Void)
	/// Where it is now, in seconds (`duration` 0: a live stream), or nil before it started.
	var time: (position: Double, duration: Double)? { get }
	/// Has it drawn a frame?
	var hasPicture: Bool { get }
}

protocol EngineDelegate: AnyObject {
	func engine(_ engine: Engine, changedTo state: String)
	func engine(_ engine: Engine, failed message: String)
}

/// The video player. svelte-appkit has no video element, so the page marks a place for it with
/// `<img alt="Video player">` and this module puts the engine's view on top of that image view.
/// - `load({id, engine: "system"|"vlc", url, userAgent, referrer, position})`, `stop()`
/// - for the VLC engine, whose controls the page draws: `togglePause()`, `seek(seconds)`, `setVolume(0–100)`,
///   `setAudioTrack(id)`, `setSubtitleTrack(id)`
/// - `setFullScreen(on)`, `onScreen()` → is a frame showing? (for the self-test: snapshots show video as black)
/// - `externalPlayers()` → names, `openExternal({player, url, userAgent, referrer})`
/// Events: `state` {id, state: loading|playing|paused|ended|failed, message?}; `time` {id, position, duration}, each
/// second; `progress`, the same every 5 seconds and when leaving a stream, to be saved; `tracks` {id, audio, subtitles,
/// audioTrack, subtitleTrack}; `fullScreen` {on}. `id` is the load's, so JS can tell streams apart.
final class PlayerModule: NativeModule, EngineDelegate {
	let name = "player"
	private weak var host: ModuleHost?
	private lazy var system = SystemEngine()
	private let vlc: VLCEngine
	private var stream: Stream?
	private var engine: Engine?
	private var id = 0
	private var watchdog: Timer?
	private var clock: Timer?
	private var ticks = 0
	private var lastState = ""
	private var fullScreenObservers: [Any] = []

	/// Servers that accept the connection and never send a playable stream give no error by themselves.
	private static let startTimeout: TimeInterval = 20
	private static let surfaceLabel = "Video player"

	init(sharing: SharingModule) {
		vlc = VLCEngine(sharing: sharing)
		vlc.reload = { [weak self] in self?.reload() }
	}

	/// The same stream again, from where it is.
	private func reload() {
		guard let old = stream, let engine else { return }
		let position = engine.time.map { $0.duration > 0 ? $0.position : 0 } ?? old.position
		let stream = Stream(url: old.url, userAgent: old.userAgent, referrer: old.referrer, position: position)
		leave { [weak self] in self?.start(engine, stream) }
	}

	func attach(to host: ModuleHost) {
		self.host = host
		for (name, on) in [(NSWindow.didEnterFullScreenNotification, true), (NSWindow.didExitFullScreenNotification, false)] {
			fullScreenObservers.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] note in
				guard let self, let window = note.object as? NSWindow, window === self.host?.window else { return }
				self.host?.emit("fullScreen", ["on": on])
			})
		}
	}

	func call(_ method: String, args: [Any], reply: ModuleReply) {
		let options = args.first as? [String: Any] ?? [:]
		let number = (args.first as? NSNumber)?.doubleValue ?? 0
		switch method {
		case "load":
			// Addresses come from playlists: only streams, never a file on this Mac.
			guard let url = ExternalPlayer.streamURL(options["url"]) else {
				return reply.reject("bad-url", "The stream's address is not valid.")
			}
			let stream = Stream(
				url: url, userAgent: options["userAgent"] as? String, referrer: options["referrer"] as? String,
				position: (options["position"] as? NSNumber)?.doubleValue ?? 0)
			let next: Engine = options["engine"] as? String == "vlc" ? vlc : system
			let newId = (options["id"] as? NSNumber)?.intValue ?? 0
			leave { [weak self] in self?.start(next, stream) }
			id = newId
			reply.resolve()
		case "stop":
			leave {}
			reply.resolve()
		case "togglePause": vlc.togglePause(); reply.resolve()
		case "seek": vlc.seek(to: number); reply.resolve()
		case "setVolume": vlc.volume = Int(number); reply.resolve()
		case "setAudioTrack": vlc.audioTrack = Int32(number); reply.resolve()
		case "setSubtitleTrack": vlc.subtitleTrack = Int32(number); reply.resolve()
		case "setFullScreen":
			if let window = host?.window as? NSWindow, window.styleMask.contains(.fullScreen) != (args.first as? Bool == true) {
				window.toggleFullScreen(nil)
			}
			reply.resolve()
		case "onScreen":
			let visible = engine?.view.visibleRect.size ?? .zero
			reply.resolve(engine?.hasPicture == true && engine?.view.window != nil && visible.width > 100 && visible.height > 100)
		case "externalPlayers": reply.resolve(ExternalPlayer.installed.map(\.name))
		case "openExternal": ExternalPlayer.open(options, reply)
		default: reply.reject("unknown-method", method)
		}
	}

	private func start(_ next: Engine, _ stream: Stream) {
		engine = next
		self.stream = stream
		next.delegate = self
		report("loading")
		watchdog = Timer.scheduledTimer(withTimeInterval: Self.startTimeout, repeats: false) { [weak self] _ in
			guard let self, let engine = self.engine else { return }
			self.engine(engine, failed: "The stream did not start.")
		}
		ticks = 0
		let clock = Timer(timeInterval: 1, repeats: true) { [weak self] _ in self?.tick() }
		RunLoop.main.add(clock, forMode: .common)
		self.clock = clock
		place(next.view, triesLeft: 20)
		next.load(stream)
	}

	/// Each departure has a number: when streams are changed quickly, only the last one starts.
	private var departures = 0

	/// Stops what's playing, then runs `then`, unless another stream (or a stop) was asked for meanwhile.
	private func leave(then: @escaping () -> Void) {
		departures += 1
		let departure = departures
		reportProgress()
		watchdog?.invalidate()
		clock?.invalidate()
		lastState = ""
		let old = engine
		engine = nil
		old?.delegate = nil
		let go = { [weak self] in
			guard let self, departure == self.departures else { return }
			then()
		}
		if let old {
			old.view.removeFromSuperview()
			old.stop(done: go)
		} else {
			vlc.whenStopped(go) // still closing the one before
		}
	}

	/// Puts the video over its placeholder. The page may still be creating it: try again shortly.
	private func place(_ view: NSView, triesLeft: Int) {
		guard engine?.view === view else { return }
		guard let window = host?.window as? NSWindow, let content = window.contentView, let surface = Self.surface(in: content) else {
			if triesLeft > 0 { DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { [weak self] in self?.place(view, triesLeft: triesLeft - 1) } }
			return
		}
		guard view.superview !== surface else { return }
		view.removeFromSuperview()
		view.translatesAutoresizingMaskIntoConstraints = false
		surface.addSubview(view)
		NSLayoutConstraint.activate([
			view.topAnchor.constraint(equalTo: surface.topAnchor),
			view.bottomAnchor.constraint(equalTo: surface.bottomAnchor),
			view.leadingAnchor.constraint(equalTo: surface.leadingAnchor),
			view.trailingAnchor.constraint(equalTo: surface.trailingAnchor)
		])
	}

	private static func surface(in view: NSView) -> NSView? {
		if view.accessibilityLabel() == surfaceLabel { return view }
		return view.subviews.lazy.compactMap(surface).first
	}

	// MARK: - Events

	func engine(_ engine: Engine, changedTo state: String) {
		guard engine === self.engine else { return }
		if state == "playing" { watchdog?.invalidate() }
		if state == "paused", lastState != "playing" { return }
		if state == "ended" { reportProgress() }
		report(state)
		if state == "playing" { reportTracks() }
	}

	func engine(_ engine: Engine, failed message: String) {
		guard engine === self.engine else { return }
		let failed = id
		leave {}
		host?.emit("state", ["id": failed, "state": "failed", "message": message])
	}

	private func report(_ state: String) {
		guard state != lastState else { return }
		lastState = state
		host?.emit("state", ["id": id, "state": state])
	}

	private func tick() {
		guard let time = engine?.time else { return }
		host?.emit("time", ["id": id, "position": time.position, "duration": time.duration])
		reportTracks() // a live stream can add some later
		ticks += 1
		if ticks % 5 == 0 { reportProgress() }
	}

	private func reportProgress() {
		guard let time = engine?.time else { return }
		host?.emit("progress", ["id": id, "position": time.position, "duration": time.duration])
	}

	private func reportTracks() {
		guard engine === vlc, let tracks = vlc.changedTracks() else { return }
		host?.emit("tracks", tracks.merging(["id": id]) { a, _ in a })
	}
}
