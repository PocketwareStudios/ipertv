import AppKit
import SvelteAppKit

/// Opens a stream in another app.
struct ExternalPlayer {
	let name: String
	let bundleId: String

	static let all = [
		ExternalPlayer(name: "VLC", bundleId: "org.videolan.vlc"),
		ExternalPlayer(name: "IINA", bundleId: "com.colliderli.iina"),
		ExternalPlayer(name: "mpv", bundleId: "io.mpv")
	]

	var app: URL? { NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleId) }
	static var installed: [ExternalPlayer] { all.filter { $0.app != nil } }

	/// Addresses come from playlists: only streams, never a file or another app's link.
	static func streamURL(_ value: Any?) -> URL? {
		guard let text = value as? String, let url = URL(string: text),
			  ["http", "https", "rtsp", "rtmp", "rtp", "udp", "mms", "srt"].contains(url.scheme?.lowercased()) else { return nil }
		return url
	}

	static func open(_ options: [String: Any], _ reply: ModuleReply) {
		guard let player = all.first(where: { $0.name == options["player"] as? String }), let app = player.app else {
			return reply.reject("not-installed", "This player is not installed.")
		}
		guard let url = streamURL(options["url"]) else {
			return reply.reject("bad-url", "This address can't be opened in another player.")
		}
		let configuration = NSWorkspace.OpenConfiguration()
		let done: (NSRunningApplication?, Error?) -> Void = { _, error in
			DispatchQueue.main.async {
				if let error { reply.reject("open", error.localizedDescription) } else { reply.resolve() }
			}
		}
		let agent = options["userAgent"] as? String
		let referrer = options["referrer"] as? String
		if player.name == "VLC", agent != nil || referrer != nil {
			// Headers only go on the command line, which a VLC that's already open doesn't read.
			configuration.createsNewApplicationInstance = true
			configuration.arguments = [agent.map { "--http-user-agent=\($0)" }, referrer.map { "--http-referrer=\($0)" }].compactMap { $0 } + [url.absoluteString]
			NSWorkspace.shared.openApplication(at: app, configuration: configuration, completionHandler: done)
		} else {
			NSWorkspace.shared.open([url], withApplicationAt: app, configuration: configuration, completionHandler: done)
		}
	}
}
