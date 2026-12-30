import Foundation

/// What's shared with the house, in memory: the last seconds of the stream as HLS, whichever channel they came from.
final class HLSStore {
	struct Segment {
		let number: Int
		let duration: Double
		/// It doesn't follow the one before: another channel, or another moment.
		let discontinuity: Bool
		let data: Data
	}

	private let lock = NSLock()
	private var segments: [Segment] = []
	private var nextNumber = 0
	/// The segments that follow a break, until they leave the list; then they're counted.
	private var changes: [Int] = []
	private var discontinuities = 0
	private weak var source: HLSSegmenter?

	/// In the playlist, and a few more for devices that lag behind.
	private static let listed = 6, kept = 10

	/// Only the latest source adds segments: the one before may still be emptying its pipe.
	func use(_ source: HLSSegmenter?) {
		lock.withLock { self.source = source }
	}

	func add(_ data: Data, duration: Double, afterBreak: Bool, from source: HLSSegmenter) {
		lock.withLock {
			guard source === self.source else { return }
			segments.append(Segment(number: nextNumber, duration: duration, discontinuity: afterBreak && nextNumber > 0, data: data))
			if afterBreak && nextNumber > 0 { changes.append(nextNumber) }
			nextNumber += 1
			while segments.count > Self.kept { segments.removeFirst() }
		}
	}

	func clear() {
		lock.withLock { segments = [] }
	}

	func segment(_ number: Int) -> Data? {
		lock.withLock { segments.first { $0.number == number }?.data }
	}

	/// nil before the first segment.
	var playlist: String? {
		lock.withLock {
			let list = segments.suffix(Self.listed)
			guard let first = list.first else { return nil }
			// Counts the breaks that left the list, so players can line up what they have.
			while let change = changes.first, change < first.number {
				changes.removeFirst()
				discontinuities += 1
			}
			let target = max(4, Int(segments.map(\.duration).max()!.rounded(.up)))
			var text = "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:\(target)\n#EXT-X-MEDIA-SEQUENCE:\(first.number)\n"
			text += "#EXT-X-DISCONTINUITY-SEQUENCE:\(discontinuities)\n"
			for segment in list {
				if segment.discontinuity { text += "#EXT-X-DISCONTINUITY\n" }
				text += String(format: "#EXTINF:%.3f,\n%d.ts\n", segment.duration, segment.number)
			}
			return text
		}
	}
}
