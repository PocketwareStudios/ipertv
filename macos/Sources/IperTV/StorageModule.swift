import Foundation
import SvelteAppKit

/// Files in Application Support, for data too big for localStorage (UserDefaults): `read(name)`,
/// `write(name, text)`, `remove(name)`. Only this user can read them: sources hold passwords.
final class StorageModule: NativeModule {
	let name = "storage"
	private let queue = DispatchQueue(label: "ipertv.storage")
	private let folder = AppFolders.data

	func call(_ method: String, args: [Any], reply: ModuleReply) {
		guard let name = args.first as? String, name.range(of: "^[A-Za-z0-9_-]+$", options: .regularExpression) != nil else {
			return reply.reject("bad-name", "invalid file name")
		}
		let file = folder.appendingPathComponent("\(name).json")
		let text = args.count > 1 ? args[1] as? String : nil
		// One serial queue: a read after a write sees what was written.
		queue.async {
			do {
				switch method {
				case "read":
					reply.resolve(FileManager.default.fileExists(atPath: file.path) ? try String(contentsOf: file, encoding: .utf8) : nil)
				case "write":
					try Data((text ?? "").utf8).write(to: file, options: .atomic)
					try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
					reply.resolve()
				case "remove":
					if FileManager.default.fileExists(atPath: file.path) { try FileManager.default.removeItem(at: file) }
					reply.resolve()
				default: reply.reject("unknown-method", method)
				}
			} catch {
				reply.reject("io", error.localizedDescription)
			}
		}
	}
}

/// Where the app keeps its files. IPERTV_DATA_DIR replaces both, so the self-test never sees real data.
enum AppFolders {
	static let data = make(.applicationSupportDirectory, "data")
	static let cache = make(.cachesDirectory, "cache")

	private static func make(_ directory: FileManager.SearchPathDirectory, _ testName: String) -> URL {
		let url = ProcessInfo.processInfo.environment["IPERTV_DATA_DIR"].map { URL(fileURLWithPath: $0).appendingPathComponent(testName) }
			?? FileManager.default.urls(for: directory, in: .userDomainMask)[0].appendingPathComponent("com.pocketwarestudios.ipertv")
		try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
		return url
	}
}
