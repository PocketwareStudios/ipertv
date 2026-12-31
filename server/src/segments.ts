export interface Segment {
	number: number;
	duration: number;
	/** It doesn't follow the one before. */
	afterBreak: boolean;
	data: Buffer;
}

/** Whether ffmpeg's MPEG-TS holds any of the sound, which comes second, after the picture. */
export function hasSound(data: Buffer): boolean {
	for (let at = 0; at + 188 <= data.length; at += 188) if ((data.readUInt16BE(at + 1) & 0x1fff) === 0x101) return true;
	return false;
}

/** The last seconds of the stream, in memory, as HLS. Numbers go on from one channel to the next. */
export class Segments {
	#list: Segment[] = [];
	#next = 0;
	#discontinuities = 0;
	/** The next channel's first segment replaces the ones of the channel before. */
	#replace = false;

	static readonly LISTED = 6;
	/** A few more than listed, for devices that lag behind. */
	static readonly KEPT = 10;

	/** What comes next is another channel. The old one stays listed until then, so TV apps don't give up. */
	replace() {
		this.#replace = true;
	}

	add(data: Buffer, duration: number, afterBreak: boolean) {
		if (this.#replace) this.#drop(this.#list.length);
		this.#replace = false;
		this.#list.push({ number: this.#next, duration, afterBreak: afterBreak && this.#next > 0, data });
		this.#next++;
		this.#drop(this.#list.length - Segments.KEPT);
	}

	#drop(count: number) {
		if (count <= 0) return;
		this.#discontinuities += this.#list.splice(0, count).filter((s) => s.afterBreak).length;
	}

	clear() {
		this.#drop(this.#list.length);
		this.#replace = false;
	}

	get(number: number): Buffer | undefined {
		return this.#list.find((s) => s.number === number)?.data;
	}

	/** The number of the latest one. */
	get last(): number {
		return this.#next - 1;
	}

	/** Seconds that can be played of the current channel. */
	get buffered(): number {
		return this.#replace ? 0 : this.#list.reduce((sum, s) => sum + s.duration, 0);
	}

	/** How many to start with, as the next may come a little late. */
	wanted = 2;

	/** Enough to start with: as many segments as wanted, or five seconds for each when they're longer. */
	get enough(): boolean {
		return this.buffered >= Math.min(5 * this.wanted, Math.max(3.5, this.wanted * Math.max(0, ...this.#list.map((s) => s.duration))) - 0.1);
	}

	get playlist(): string | undefined {
		const list = this.#list.slice(-Segments.LISTED);
		if (!list.length) return undefined;
		const gone = this.#list.slice(0, -list.length).filter((s) => s.afterBreak).length;
		return [
			'#EXTM3U',
			'#EXT-X-VERSION:3',
			`#EXT-X-TARGETDURATION:${Math.max(4, ...this.#list.map((s) => Math.ceil(s.duration)))}`,
			`#EXT-X-MEDIA-SEQUENCE:${list[0].number}`,
			`#EXT-X-DISCONTINUITY-SEQUENCE:${this.#discontinuities + gone}`,
			...list.flatMap((s) => [...(s.afterBreak ? ['#EXT-X-DISCONTINUITY'] : []), `#EXTINF:${s.duration.toFixed(3)},`, `${s.number}.ts`]),
			''
		].join('\n');
	}
}
