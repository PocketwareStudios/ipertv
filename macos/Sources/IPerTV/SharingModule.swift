import AppKit
import CoreImage.CIFilterBuiltins
import SvelteAppKit

/// Shares what this Mac plays with the devices of the house. The provider only sees the Mac's one connection: VLC gives
/// a copy of the stream to HLSSegmenter, and ShareServer hands it out as a page for browsers and as an HLS stream.
/// - `start(code)`, `stop()`; `code` is the secret part of the address
/// - `setTitle(text | null)`: what's playing, for the page
/// - `status()` → {page, stream, qr (a data: URL), watching}; no addresses without a network
/// - `copy(text)`: to the clipboard
final class SharingModule: NativeModule {
	let name = "sharing"
	private let store = HLSStore()
	private var server: ShareServer?
	private var code = ""
	private var port: UInt16 = 0
	private var qr: (page: String, image: String)?

	/// Also used on the server's queue.
	private let lock = NSLock()
	private var title: String?
	private var clients: [String: Date] = [:]

	private static let ports: [UInt16] = [8787, 8788, 8789, 8790]

	/// The streams whose video has to be converted, once that's known, and whether to deinterlace them.
	private var converted: [URL: Bool] = [:]

	var isOn: Bool { port != 0 }
	/// How to make H.264 of a stream's video, for VLC's `transcode`: "" when it is already.
	func conversion(for url: URL) -> String {
		guard let interlaced = converted[url] else { return "" }
		return "vcodec=h264,venc=videotoolbox,vb=6000,maxwidth=1920,maxheight=1080," + (interlaced ? "deinterlace," : "")
	}

	/// Where VLC writes its copy of a stream, or nil when nothing is shared. `needsConversion`: load it again.
	func segmenter(for url: URL, needsConversion: @escaping () -> Void) -> HLSSegmenter? {
		guard isOn else { return nil }
		return HLSSegmenter(store: store) { [weak self] interlaced in
			guard let self, converted[url] == nil else { return }
			converted[url] = interlaced
			needsConversion()
		}
	}

	func call(_ method: String, args: [Any], reply: ModuleReply) {
		switch method {
		case "start":
			guard let code = args.first as? String, code.range(of: "^[a-z0-9]{6,}$", options: .regularExpression) != nil else {
				return reply.reject("bad-code", "invalid code")
			}
			stop()
			let server = ShareServer(code: code) { [weak self] in self?.answer($0, $1) ?? .notFound }
			self.server = server
			self.code = code
			server.start(ports: Self.ports[...]) { [weak self] result in
				guard let self, self.server === server else { return reply.reject("stopped", "Sharing was turned off.") }
				switch result {
				case .success(let port):
					self.port = port
					reply.resolve()
				case .failure(let error):
					self.stop()
					reply.reject("listen", error.localizedDescription)
				}
			}
		case "stop":
			stop()
			reply.resolve()
		case "setTitle":
			lock.withLock { title = args.first as? String }
			reply.resolve()
		case "status": reply.resolve(status())
		case "copy":
			NSPasteboard.general.clearContents()
			NSPasteboard.general.setString(args.first as? String ?? "", forType: .string)
			reply.resolve()
		default: reply.reject("unknown-method", method)
		}
	}

	private func stop() {
		server?.stop()
		server = nil
		port = 0
		store.use(nil)
		store.clear()
		lock.withLock { clients = [:] }
	}

	private func status() -> [String: Any] {
		let recent = Date().addingTimeInterval(-20)
		let watching = lock.withLock {
			clients = clients.filter { $0.value > recent }
			return clients.count
		}
		guard isOn, let address = ShareServer.localAddress else { return ["watching": watching] }
		let page = "http://\(address):\(port)/\(code)/"
		if qr?.page != page { qr = (page, Self.qrCode(page)) }
		return ["page": page, "stream": page + "live.m3u8", "qr": qr!.image, "watching": watching]
	}

	private static func qrCode(_ text: String) -> String {
		let filter = CIFilter.qrCodeGenerator()
		filter.message = Data(text.utf8)
		guard let image = filter.outputImage else { return "" }
		let rep = NSBitmapImageRep(ciImage: image.transformed(by: CGAffineTransform(scaleX: 10, y: 10)))
		return "data:image/png;base64," + (rep.representation(using: .png, properties: [:])?.base64EncodedString() ?? "")
	}

	// MARK: - On the server's queue

	private static func resource(_ name: String) -> Data {
		Bundle.main.url(forResource: name, withExtension: nil).flatMap { try? Data(contentsOf: $0) } ?? Data()
	}

	private func answer(_ path: String, _ client: String) -> ShareServer.Answer {
		switch path {
		case "": return .init(type: "text/html; charset=utf-8", body: Self.resource("share.html"))
		case "hls.js": return .init(type: "text/javascript; charset=utf-8", body: Self.resource("hls.light.min.js"))
		case "status":
			let title = lock.withLock { self.title }
			let json: [String: Any] = ["title": title ?? NSNull(), "ready": store.playlist != nil]
			return .init(type: "application/json", body: (try? JSONSerialization.data(withJSONObject: json)) ?? Data())
		case "live.m3u8":
			guard let playlist = store.playlist else { return .notFound }
			return .init(type: "application/vnd.apple.mpegurl", body: Data(playlist.utf8))
		default:
			guard path.hasSuffix(".ts"), let number = Int(path.dropLast(3)), let data = store.segment(number) else { return .notFound }
			lock.withLock { clients[client] = Date() }
			return .init(type: "video/mp2t", body: data)
		}
	}
}
