import Foundation

/// Cuts the MPEG-TS stream VLC writes into a pipe into HLS segments, each starting on a key frame.
/// Lives as long as its thread: until VLC closes the pipe.
final class HLSSegmenter {
	/// For VLC to write to. Closed with `finish()`.
	let input: Int32
	private let output: Int32
	private let store: HLSStore
	/// Called once, on the main thread, when the video is not H.264: browsers and phones can't play it.
	/// `interlaced`: it may be, as with most older formats.
	private var needsConversion: ((_ interlaced: Bool) -> Void)?
	private var finished = false

	private static let packetSize = 188
	private static let minDuration = 2.0
	/// Longer without pictures: they may still come.
	private static let minSoundDuration = 4.0
	/// A stream without key frames is cut anyway, rather than fill the memory.
	private static let maxBytes = 48 << 20

	private var rest: [UInt8] = []
	private var pat: [UInt8] = []
	private var pmt: [UInt8] = []
	private var pmtPid = -1
	private var videoPid = -1
	private var audioPid = -1
	private var segment = Data()
	private var start: Double?
	/// The time of the last frame.
	private var latest: Double?
	/// A segment that only misses the end of a sound packet.
	private var ended: (data: Data, duration: Double)?
	/// The next segment doesn't follow the one before: another channel, or another moment.
	private var breaks = true

	init?(store: HLSStore, needsConversion: @escaping (_ interlaced: Bool) -> Void) {
		var ends: [Int32] = [0, 0]
		guard pipe(&ends) == 0 else { return nil }
		output = ends[0]
		input = ends[1]
		self.store = store
		self.needsConversion = needsConversion
		store.use(self)
		Thread.detachNewThread { self.run() }
	}

	/// VLC has its own copy of the pipe's end: the thread stops when both are closed.
	func finish() {
		guard !finished else { return }
		finished = true
		close(input)
	}

	private func run() {
		var buffer = [UInt8](repeating: 0, count: 64 << 10)
		while true {
			let count = read(output, &buffer, buffer.count)
			if count < 0, errno == EINTR { continue }
			guard count > 0 else { break }
			rest += buffer[0..<count]
			var at = 0
			while rest.count - at >= Self.packetSize {
				guard rest[at] == 0x47 else { at += 1; continue }
				packet(Array(rest[at..<at + Self.packetSize]))
				at += Self.packetSize
			}
			rest.removeFirst(at)
		}
		close(output)
	}

	private func packet(_ p: [UInt8]) {
		let pid = Int(p[1] & 0x1f) << 8 | Int(p[2])
		let starts = p[1] & 0x40 != 0
		var payload = 4
		if p[3] & 0x20 != 0 { payload += 1 + Int(p[4]) }
		let hasPayload = p[3] & 0x10 != 0 && payload < p.count

		if pid == 0 {
			pat = p
			if starts, hasPayload { readPAT(p, payload + 1 + Int(p[payload])) }
			return // each segment starts with a copy of the tables
		}
		if pid == pmtPid {
			pmt = p
			if starts, hasPayload { readPMT(p, payload + 1 + Int(p[payload])) }
			return
		}
		if starts, hasPayload, pid == (videoPid >= 0 ? videoPid : audioPid), let time = Self.time(p, payload) {
			// After a seek or a pause, the time jumps: players have to be told. (Frames may come a little out of order.)
			if let latest, abs(time - latest) > 1 { interrupt(at: latest) }
			latest = max(latest ?? time, time)
			if videoPid < 0 || Self.isKeyFrame(p, payload) { cut(at: time) }
		}
		if pid == audioPid, ended != nil {
			// The end of the sound packet that the cut fell in.
			if !starts { ended!.data.append(contentsOf: p); return }
			publish()
		}
		// What comes before the first key frame can't be shown.
		guard start != nil else { return }
		segment.append(contentsOf: p)
	}

	private func cut(at time: Double) {
		if let start {
			guard time - start >= (videoPid < 0 ? Self.minSoundDuration : Self.minDuration) || segment.count > Self.maxBytes else { return }
			publish()
			ended = (segment, max(time - start, 0.1))
			if audioPid < 0 || videoPid < 0 { publish() }
		}
		start = time
		segment = Data(pat + pmt)
	}

	/// Ends the segment where the stream breaks off; the next one starts afresh, on a key frame.
	private func interrupt(at time: Double) {
		publish()
		if let start, time - start > 0.1 {
			ended = (segment, time - start)
			publish()
		}
		start = nil
		latest = nil
		breaks = true
	}

	private func publish() {
		guard let (data, duration) = ended else { return }
		ended = nil
		store.add(data, duration: duration, afterBreak: breaks, from: self)
		breaks = false
	}

	// MARK: - MPEG-TS

	private func readPAT(_ p: [UInt8], _ at: Int) {
		var i = at + 8
		let end = min(p.count, at + 3 + Self.length(p, at) - 4)
		while i + 4 <= end {
			if p[i] != 0 || p[i + 1] != 0 { // 0: not a programme
				pmtPid = Int(p[i + 2] & 0x1f) << 8 | Int(p[i + 3])
				return
			}
			i += 4
		}
	}

	private func readPMT(_ p: [UInt8], _ at: Int) {
		guard at + 12 <= p.count else { return }
		var i = at + 12 + (Int(p[at + 10] & 0x0f) << 8 | Int(p[at + 11]))
		let end = min(p.count, at + 3 + Self.length(p, at) - 4)
		var video = -1, audio = -1
		while i + 5 <= end {
			let pid = Int(p[i + 1] & 0x1f) << 8 | Int(p[i + 2])
			switch p[i] {
			case 0x1b: video = pid
			case 0x01, 0x02, 0x10, 0x24, 0x33, 0x42, 0xea: // MPEG-1, 2 and 4, HEVC, VVC, AVS, VC-1
				video = pid
				if let ask = needsConversion {
					needsConversion = nil
					let interlaced = ![0x10, 0x24, 0x33].contains(p[i])
					DispatchQueue.main.async { ask(interlaced) }
				}
			case 0x03, 0x04, 0x0f, 0x11: audio = pid
			default: break
			}
			i += 5 + (Int(p[i + 3] & 0x0f) << 8 | Int(p[i + 4]))
		}
		if videoPid < 0, video >= 0 {
			// While VLC converts the first pictures, it only announces the sound: not a radio station after all.
			start = nil
			latest = nil
			ended = nil
			breaks = true
		}
		videoPid = video
		audioPid = audio
	}

	private static func length(_ p: [UInt8], _ at: Int) -> Int {
		at + 2 < p.count ? Int(p[at + 1] & 0x0f) << 8 | Int(p[at + 2]) : 0
	}

	/// The time a frame is shown at, in seconds, from the header of its PES packet.
	private static func time(_ p: [UInt8], _ at: Int) -> Double? {
		guard at + 14 <= p.count, p[at] == 0, p[at + 1] == 0, p[at + 2] == 1, p[at + 7] & 0x80 != 0 else { return nil }
		let high = Int(p[at + 9] >> 1 & 7) << 30
		let middle = Int(p[at + 10]) << 22 | Int(p[at + 11] >> 1) << 15
		let low = Int(p[at + 12]) << 7 | Int(p[at + 13] >> 1)
		return Double(high | middle | low) / 90000
	}

	/// VLC puts the stream's parameters (SPS) ahead of each key frame, so they're in its first packet.
	private static func isKeyFrame(_ p: [UInt8], _ at: Int) -> Bool {
		var i = at + 9 + Int(p[at + 8])
		while i + 3 < p.count {
			if p[i] == 0, p[i + 1] == 0, p[i + 2] == 1 {
				let type = p[i + 3] & 0x1f
				if type == 7 || type == 5 { return true }
				if type == 1 { return false }
				i += 3
			}
			i += 1
		}
		return false
	}
}
