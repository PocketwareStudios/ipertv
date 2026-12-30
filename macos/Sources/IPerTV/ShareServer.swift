import Foundation
import Network

/// A small web server for the home network: GET only, one request per connection.
/// It only answers private addresses, and only paths that start with the secret `code`.
final class ShareServer {
	struct Answer {
		var status = "200 OK"
		var type = "text/plain; charset=utf-8"
		var headers = ""
		var body = Data()
		static let notFound = Answer(status: "404 Not Found", body: Data("Not found".utf8))
	}

	/// Answers a path, without its code: "", "live.m3u8", "12.ts"… Called on the server's queue.
	private let answer: (_ path: String, _ client: String) -> Answer
	private let code: String
	private let queue = DispatchQueue(label: "ipertv.share", qos: .userInitiated)
	private var listener: NWListener?
	private var open = 0

	private static let maxConnections = 64
	private static let maxRequest = 16 << 10

	init(code: String, answer: @escaping (String, String) -> Answer) {
		self.code = code
		self.answer = answer
	}

	/// Listens on the first free port of `ports`. Calls `done` once, on the main thread.
	func start(ports: ArraySlice<UInt16>, done: @escaping (Result<UInt16, Error>) -> Void) {
		guard let port = ports.first else { return }
		let parameters = NWParameters.tcp
		(parameters.defaultProtocolStack.internetProtocol as? NWProtocolIP.Options)?.version = .v4
		let listener: NWListener
		do {
			listener = try NWListener(using: parameters, on: NWEndpoint.Port(rawValue: port)!)
		} catch {
			return DispatchQueue.main.async { done(.failure(error)) }
		}
		self.listener = listener
		var answered = false
		listener.stateUpdateHandler = { [weak self] state in
			guard !answered else { return }
			switch state {
			case .ready:
				answered = true
				DispatchQueue.main.async { done(.success(port)) }
			case .failed(let error), .waiting(let error):
				answered = true
				listener.cancel()
				DispatchQueue.main.async {
					guard let self, ports.count > 1 else { return done(.failure(error)) }
					self.start(ports: ports.dropFirst(), done: done)
				}
			default: break
			}
		}
		listener.newConnectionHandler = { [weak self] in self?.accept($0) }
		listener.start(queue: queue)
	}

	func stop() {
		listener?.cancel()
		listener = nil
	}

	private func accept(_ connection: NWConnection) {
		guard open < Self.maxConnections, let client = Self.privateAddress(connection.endpoint) else { return connection.cancel() }
		open += 1
		connection.stateUpdateHandler = { [weak self] state in
			switch state {
			case .failed: connection.cancel()
			case .cancelled:
				self?.open -= 1
				connection.stateUpdateHandler = nil
			default: break
			}
		}
		connection.start(queue: queue)
		// Neither a slow request nor a device that went away keeps its place.
		queue.asyncAfter(deadline: .now() + 60) { [weak connection] in connection?.cancel() }
		receive(connection, client, Data())
	}

	private func receive(_ connection: NWConnection, _ client: String, _ before: Data) {
		connection.receive(minimumIncompleteLength: 1, maximumLength: Self.maxRequest) { [weak self] data, _, complete, error in
			guard let self, error == nil else { return connection.cancel() }
			let request = before + (data ?? Data())
			if request.range(of: Data("\r\n\r\n".utf8)) != nil {
				send(respond(to: request, client), headOnly: request.starts(with: Data("HEAD ".utf8)), connection)
			} else if complete || request.count > Self.maxRequest {
				connection.cancel()
			} else {
				receive(connection, client, request)
			}
		}
	}

	private func respond(to request: Data, _ client: String) -> Answer {
		let line = String(decoding: request.prefix { $0 != 13 }, as: UTF8.self).split(separator: " ")
		guard line.count == 3, line[0] == "GET" || line[0] == "HEAD" else { return Answer(status: "405 Method Not Allowed") }
		let path = line[1].prefix { $0 != "?" }
		if path == "/\(code)" { return Answer(status: "302 Found", headers: "Location: /\(code)/\r\n") }
		guard path.hasPrefix("/\(code)/") else { return .notFound }
		return answer(String(path.dropFirst(code.count + 2)), client)
	}

	private func send(_ answer: Answer, headOnly: Bool, _ connection: NWConnection) {
		let head = "HTTP/1.1 \(answer.status)\r\nContent-Type: \(answer.type)\r\nContent-Length: \(answer.body.count)\r\n"
			+ "Cache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\n\(answer.headers)Connection: close\r\n\r\n"
		connection.send(content: Data(head.utf8) + (headOnly ? Data() : answer.body), contentContext: .finalMessage, isComplete: true, completion: .contentProcessed { _ in
			connection.cancel()
		})
	}

	/// The address of a device of this Mac's or of a home network, else nil.
	private static func privateAddress(_ endpoint: NWEndpoint) -> String? {
		guard case .hostPort(.ipv4(let address), _) = endpoint else { return nil }
		let b = [UInt8](address.rawValue)
		return isPrivate(b) ? b.map(String.init).joined(separator: ".") : nil
	}

	private static func isPrivate(_ b: [UInt8]) -> Bool {
		b[0] == 127 || b[0] == 10 || (b[0] == 172 && b[1] & 0xf0 == 16) || (b[0] == 192 && b[1] == 168) || (b[0] == 169 && b[1] == 254)
	}

	/// This Mac's address on the home network (Ethernet or Wi-Fi), or nil without a network.
	static var localAddress: String? {
		var list: UnsafeMutablePointer<ifaddrs>?
		guard getifaddrs(&list) == 0 else { return nil }
		defer { freeifaddrs(list) }
		var found: [(name: String, address: String)] = []
		for interface in sequence(first: list, next: { $0?.pointee.ifa_next }).compactMap({ $0?.pointee }) {
			let name = String(cString: interface.ifa_name)
			guard name.hasPrefix("en"), interface.ifa_flags & UInt32(IFF_RUNNING) != 0, let address = interface.ifa_addr,
				  address.pointee.sa_family == UInt8(AF_INET) else { continue }
			let raw = address.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { $0.pointee.sin_addr.s_addr }
			let bytes = withUnsafeBytes(of: raw, Array.init)
			if isPrivate(bytes), bytes[0] != 169 { found.append((name, bytes.map(String.init).joined(separator: "."))) }
		}
		return found.min { $0.name.localizedStandardCompare($1.name) == .orderedAscending }?.address
	}
}
