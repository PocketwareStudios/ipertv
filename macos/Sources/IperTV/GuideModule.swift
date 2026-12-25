import CryptoKit
import CZlib
import Foundation
import SvelteAppKit

struct Programme {
	let start: Double // seconds since 1970
	let stop: Double
	let title: String
	let desc: String

	var json: [String: Any] {
		var out: [String: Any] = ["start": start * 1000, "stop": stop * 1000, "title": title]
		if !desc.isEmpty { out["desc"] = desc }
		return out
	}
}

/// The TV guide. XMLTV files are often over 100 MB, so they're downloaded, unzipped and parsed here,
/// off the main thread, and JS only asks for what it shows:
/// - `load(sourceId, urls, userAgent, force)` → number of channels with programmes
/// - `now(sourceId, [{id, name}])` → [{now, next} | null], in the same order
/// - `schedule(sourceId, {id, name})` → the channel's programmes, from the one that's on
final class GuideModule: NativeModule {
	let name = "guide"
	private var guides: [String: Guide] = [:] // main thread only
	private let queue = DispatchQueue(label: "ipertv.guide", qos: .utility)
	private static let maxAge: TimeInterval = 6 * 3600

	func call(_ method: String, args: [Any], reply: ModuleReply) {
		guard let source = args.first as? String else { return reply.reject("bad-arguments", method) }
		switch method {
		case "load":
			let urls = (args.count > 1 ? args[1] as? [String] : nil) ?? []
			let userAgent = args.count > 2 ? args[2] as? String : nil
			let force = args.count > 3 && args[3] as? Bool == true
			queue.async { [weak self] in
				let guide = Guide()
				var failure: String?
				for url in urls {
					do { try guide.read(Self.file(for: url, userAgent: userAgent, force: force)) } catch { failure = error.localizedDescription }
				}
				guide.finish()
				DispatchQueue.main.async {
					if guide.programmes.isEmpty, let failure { return reply.reject("guide", failure) }
					self?.guides[source] = guide
					reply.resolve(guide.programmes.count)
				}
			}
		case "now":
			let time = Date().timeIntervalSince1970
			let channels = (args.count > 1 ? args[1] as? [[String: Any]] : nil) ?? []
			reply.resolve(channels.map { channel -> Any in
				let upcoming = guides[source]?.upcoming(channel, at: time).prefix(2) ?? []
				guard let first = upcoming.first else { return NSNull() }
				var out: [String: Any] = [:]
				if first.start <= time { out["now"] = first.json }
				if let next = upcoming.first(where: { $0.start > time }) { out["next"] = next.json }
				return out
			})
		case "schedule":
			let channel = (args.count > 1 ? args[1] as? [String: Any] : nil) ?? [:]
			reply.resolve((guides[source]?.upcoming(channel, at: Date().timeIntervalSince1970) ?? []).prefix(60).map(\.json))
		default: reply.reject("unknown-method", method)
		}
	}

	/// Downloads a guide, or uses the copy from the last few hours (or an older one when offline).
	private static func file(for address: String, userAgent: String?, force: Bool) throws -> URL {
		guard let url = URL(string: address), ["http", "https"].contains(url.scheme?.lowercased()) else { throw GuideError("The guide's address is not valid.") }
		let digest = SHA256.hash(data: Data(address.utf8)).prefix(12).map { String(format: "%02x", $0) }.joined()
		let cached = AppFolders.cache.appendingPathComponent("guide-\(digest)")
		let modified = (try? FileManager.default.attributesOfItem(atPath: cached.path))?[.modificationDate] as? Date
		if !force, let modified, -modified.timeIntervalSinceNow < maxAge { return cached }

		var request = URLRequest(url: url, timeoutInterval: 60)
		if let userAgent { request.setValue(userAgent, forHTTPHeaderField: "User-Agent") }
		let done = DispatchSemaphore(value: 0)
		var failure: Error?
		URLSession.shared.downloadTask(with: request) { file, response, error in
			defer { done.signal() }
			let status = (response as? HTTPURLResponse)?.statusCode ?? 0
			guard let file, error == nil, status == 200 else {
				failure = error ?? GuideError("The guide's server answered with error \(status).")
				return
			}
			do {
				try? FileManager.default.removeItem(at: cached)
				try FileManager.default.moveItem(at: file, to: cached)
				try FileManager.default.setAttributes([.modificationDate: Date()], ofItemAtPath: cached.path)
			} catch { failure = error }
		}.resume()
		done.wait()
		if let failure, !FileManager.default.fileExists(atPath: cached.path) { throw failure }
		return cached
	}
}

struct GuideError: LocalizedError {
	let errorDescription: String?
	init(_ message: String) { errorDescription = message }
}

/// Programmes by channel, read from XMLTV: from a few hours ago to a few days ahead.
final class Guide: NSObject, XMLParserDelegate {
	private(set) var programmes: [String: [Programme]] = [:]
	private var idsByName: [String: String] = [:]
	private let from = Date().timeIntervalSince1970 - 6 * 3600
	private let to = Date().timeIntervalSince1970 + 3 * 86400

	private var channelId: String?
	private var current: (channel: String, start: Double, stop: Double)?
	private var title = ""
	private var desc = ""
	private var text = ""

	func read(_ file: URL) throws {
		let parser = XMLParser(data: try Self.unzipped(file))
		parser.delegate = self
		// A guide cut short still has its first programmes: only fail when nothing was read.
		if !parser.parse(), programmes.isEmpty { throw GuideError("The guide is not a valid XMLTV file.") }
	}

	func finish() {
		for key in programmes.keys { programmes[key]!.sort { $0.start < $1.start } }
	}

	/// The channel's programmes that aren't over: by guide id, else by name.
	func upcoming(_ channel: [String: Any], at time: Double) -> [Programme] {
		let id = (channel["id"] as? String)?.lowercased() ?? ""
		let name = Self.normalized(channel["name"] as? String ?? "")
		let list = programmes[id] ?? idsByName[name].flatMap { programmes[$0] } ?? []
		return Array(list.drop { $0.stop <= time })
	}

	/// gzread also reads files that aren't compressed.
	private static func unzipped(_ file: URL) throws -> Data {
		guard let gz = gzopen(file.path, "rb") else { throw GuideError("The guide can't be opened.") }
		defer { gzclose(gz) }
		let limit = 1 << 30
		var data = Data()
		var buffer = [UInt8](repeating: 0, count: 1 << 18)
		while true {
			let count = gzread(gz, &buffer, UInt32(buffer.count))
			if count <= 0 { break }
			data.append(buffer, count: Int(count))
			if data.count > limit { throw GuideError("The guide is too big.") }
		}
		return data
	}

	/// "FR: One  HD" and "one hd" are the same channel.
	static func normalized(_ name: String) -> String {
		name.lowercased()
			.replacingOccurrences(of: "^[a-z]{2,3}\\s*[:|]\\s*", with: "", options: .regularExpression)
			.unicodeScalars.filter { CharacterSet.alphanumerics.contains($0) || $0 == "+" }
			.reduce(into: "") { $0.unicodeScalars.append($1) }
	}

	/// XMLTV time: `20261225143000 +0100` (seconds and offset optional; UTC without one).
	static func date(_ value: String?) -> Double? {
		guard let value else { return nil }
		let parts = value.split(separator: " ")
		guard let digits = parts.first?.utf8.prefix(while: { $0 >= 48 && $0 <= 57 }), digits.count >= 12 else { return nil }
		let d = digits.map { Int($0) - 48 }
		func number(_ at: Int, _ count: Int) -> Int { d[at..<(at + count)].reduce(0) { $0 * 10 + $1 } }
		var time = tm()
		time.tm_year = Int32(number(0, 4) - 1900)
		time.tm_mon = Int32(number(4, 2) - 1)
		time.tm_mday = Int32(number(6, 2))
		time.tm_hour = Int32(number(8, 2))
		time.tm_min = Int32(number(10, 2))
		time.tm_sec = d.count >= 14 ? Int32(number(12, 2)) : 0
		var seconds = Double(timegm(&time))
		// The offset may also touch the digits: 20261225143000+0100.
		let offset = parts.count > 1 ? String(parts[1]) : String(value.dropFirst(digits.count))
		if let sign = offset.first, sign == "+" || sign == "-", let hhmm = Int(offset.dropFirst().replacingOccurrences(of: ":", with: "")) {
			let shift = Double(hhmm / 100 * 3600 + hhmm % 100 * 60)
			seconds += sign == "+" ? -shift : shift
		}
		return seconds
	}

	// MARK: - XMLParserDelegate

	func parser(_ parser: XMLParser, didStartElement element: String, namespaceURI: String?, qualifiedName: String?, attributes: [String: String]) {
		text = ""
		switch element {
		case "channel": channelId = attributes["id"]?.lowercased()
		case "programme":
			title = ""
			desc = ""
			current = nil
			guard let channel = attributes["channel"]?.lowercased(), let start = Self.date(attributes["start"]) else { return }
			let stop = Self.date(attributes["stop"]) ?? start + 3600
			if stop > from, start < to, stop > start { current = (channel, start, stop) }
		default: break
		}
	}

	func parser(_ parser: XMLParser, foundCharacters string: String) { text += string }

	func parser(_ parser: XMLParser, foundCDATA block: Data) { text += String(decoding: block, as: UTF8.self) }

	func parser(_ parser: XMLParser, didEndElement element: String, namespaceURI: String?, qualifiedName: String?) {
		switch element {
		case "display-name":
			if let channelId { idsByName[Self.normalized(text)] = channelId }
		case "channel": channelId = nil
		case "title": if title.isEmpty { title = text.trimmingCharacters(in: .whitespacesAndNewlines) }
		case "desc": if desc.isEmpty { desc = text.trimmingCharacters(in: .whitespacesAndNewlines) }
		case "programme":
			if let current { programmes[current.channel, default: []].append(Programme(start: current.start, stop: current.stop, title: title, desc: desc)) }
			current = nil
		default: break
		}
	}
}
