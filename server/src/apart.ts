// Live HLS channels that send their sound apart from their picture. At each "discontinuity" (an ad, the film again)
// both start new clocks, and ffmpeg then follows one and forgets the other. So the lists are read here, and ffmpeg
// gets one part of the channel at a time, as a stream of its own, from an address of this computer.
import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface Piece {
	number: number;
	/** The same for the picture and the sound that go together. */
	part: number;
	/** When it's shown, in seconds: the provider's clock when it gives one. */
	time: number;
	duration: number;
	/** Its lines in a playlist, with whole addresses. */
	lines: string[];
}

interface Track {
	url: string;
	pieces: Piece[];
	/** The last piece that ffmpeg was told about. */
	given?: number;
	/** The first piece of the part. */
	first?: number;
}

/**
 * Where to start on a live channel, in pieces from its end: three for the devices, as Apple's player only looks for
 * new ones every 5 seconds, and the one that ffmpeg is at.
 */
const BEHIND = 4;
/** Pieces waiting after a fault: more than this, and it's better to skip to what is on now. */
const TOO_FAR = 8;
const KEPT = 200;

const absolute = (line: string, base: string) => line.replace(/URI="([^"]*)"/, (_, uri) => `URI="${new URL(uri, base).href}"`);
const attribute = (line: string, name: string) => new RegExp(`[:,]${name}=(?:"([^"]*)"|([^,]*))`).exec(line)?.slice(1).find((v) => v !== undefined);

/** A key without a start value counts on the piece's number, which ffmpeg doesn't get to see. */
const started = (key: string, number: number) => (/METHOD=AES-128/.test(key) && !/[:,]IV=/.test(key) ? `${key},IV=0x${number.toString(16).padStart(32, '0')}` : key);

/** The best picture of a main playlist, and its sounds; nothing when they come together. */
export function readMain(text: string, base: string): { stream: string; video: string; sounds: { line: string; url: string }[] } | undefined {
	const lines = text.split(/\r?\n/);
	const best = lines
		.flatMap((line, i) => (line.startsWith('#EXT-X-STREAM-INF:') ? [{ line, address: lines.slice(i + 1).find((l) => l && !l.startsWith('#')) }] : []))
		.filter((v) => v.address)
		.sort((a, b) => Number(attribute(b.line, 'BANDWIDTH')) - Number(attribute(a.line, 'BANDWIDTH')))[0];
	const group = best && attribute(best.line, 'AUDIO');
	if (!group) return undefined;
	const sounds = lines
		.filter((l) => l.startsWith('#EXT-X-MEDIA:') && attribute(l, 'TYPE') === 'AUDIO' && attribute(l, 'GROUP-ID') === group && attribute(l, 'URI'))
		.map((line) => ({ line, url: new URL(attribute(line, 'URI')!, base).href }))
		.slice(0, 4);
	const video = new URL(best.address!, base).href;
	if (!sounds.length || ![video, ...sounds.map((s) => s.url)].every((u) => /^https?:/.test(u))) return undefined;
	return { stream: `#EXT-X-STREAM-INF:BANDWIDTH=${attribute(best.line, 'BANDWIDTH') ?? 1},AUDIO="a"`, video, sounds };
}

/** The pieces of a playlist that come after the ones already known. */
export function readPieces(text: string, base: string, known: Piece[] = []): Piece[] {
	const value = (name: string) => Number(new RegExp(`^#EXT-X-${name}:(\\d+)`, 'm').exec(text)?.[1] ?? 0);
	let number = value('MEDIA-SEQUENCE');
	let part = value('DISCONTINUITY-SEQUENCE');
	let time: number | undefined;
	let duration = 0;
	let broken = false;
	let lines: string[] = [];
	let key: string[] = [];
	let map: string[] = [];
	const found: Piece[] = [];
	for (const line of text.split(/\r?\n/).map((l) => l.trim())) {
		if (line === '#EXT-X-DISCONTINUITY') {
			part++;
			broken = true;
		} else if (line.startsWith('#EXT-X-PROGRAM-DATE-TIME:')) time = Date.parse(line.slice(25)) / 1000 || undefined;
		else if (line.startsWith('#EXT-X-KEY:')) key = [absolute(line, base)];
		else if (line.startsWith('#EXT-X-MAP:')) map = [absolute(line, base)];
		else if (line.startsWith('#EXTINF:')) {
			duration = parseFloat(line.slice(8)) || 0;
			lines.push(line);
		} else if (line.startsWith('#EXT-X-BYTERANGE:')) lines.push(line);
		else if (line && !line.startsWith('#')) {
			const last = found.at(-1) ?? known.at(-1);
			if (!last || number > last.number) {
				found.push({
					number,
					// Counted from the piece before: not every provider keeps the number of the first one right.
					part: last && number === last.number + 1 ? last.part + (broken ? 1 : 0) : Math.max(part, last?.part ?? 0),
					time: time ?? (last ? last.time + last.duration : 0),
					duration,
					lines: [...key.map((k) => started(k, number)), ...map, ...lines, new URL(line, base).href]
				});
			}
			if (time !== undefined) time += duration;
			number++;
			lines = [];
			broken = false;
		}
	}
	return found;
}

export class Apart {
	#headers: Record<string, string>;
	#address: string;
	#main!: NonNullable<ReturnType<typeof readMain>>;
	#tracks: Track[] = [];
	#server: Server | undefined;
	#code = randomBytes(8).toString('hex');
	#timer: NodeJS.Timeout | undefined;
	#closed = false;
	#wait = 2000;
	/** The part that is playing, and the time it's played from. */
	#part = 0;
	#from = -Infinity;
	/** When the picture went on to another part. */
	#over = 0;
	#answered = Date.now();
	#empty = 0;

	private constructor(address: string, headers: Record<string, string>) {
		this.#address = address;
		this.#headers = headers;
	}

	/** Nothing when ffmpeg can read the address by itself. */
	static async open(address: string, userAgent = 'Lavf/62.3.100', referrer?: string): Promise<Apart | undefined> {
		if (!/^https?:[^?#]*\.m3u8(?:[?#]|$)/i.test(address)) return undefined;
		const apart = new Apart(address, { 'User-Agent': userAgent, ...(referrer && { Referer: referrer }) });
		// A list may fail just once.
		const start = () => apart.#start();
		if (!(await start().catch(() => new Promise((resolve) => setTimeout(resolve, 500)).then(start)).catch(() => false))) return undefined;
		await apart.#listen();
		return apart;
	}

	async #get(url: string): Promise<{ text: string; url: string }> {
		const response = await fetch(url, { headers: this.#headers, signal: AbortSignal.timeout(8000) });
		if (!response.ok) {
			await response.body?.cancel();
			throw new Error(`${response.status}`);
		}
		// A playlist, and not the channel itself, which never ends.
		let text = '';
		const decoder = new TextDecoder();
		for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
			text += decoder.decode(chunk, { stream: true });
			if (!'#EXTM3U'.startsWith(text.trimStart().slice(0, 7)) || text.length > 2_000_000) throw new Error('not a playlist');
		}
		return { text, url: response.url };
	}

	/** Reads the main playlist and goes to where the channel is now, or on from where it was. */
	async #start(): Promise<boolean> {
		clearTimeout(this.#timer);
		const { text, url } = await this.#get(this.#address);
		const main = readMain(text, url);
		if (!main) return false;
		this.#main = main;
		const lists = await Promise.all([main.video, ...main.sounds.map((s) => s.url)].map((u) => this.#get(u)));
		if (this.#closed || lists.some((l) => l.text.includes('#EXT-X-ENDLIST'))) return false;
		this.#tracks = lists.map((l) => ({ url: l.url, pieces: readPieces(l.text, l.url) }));
		const [{ pieces }, ...sounds] = this.#tracks;
		if (!pieces.length) return false;
		this.#wait = Math.min(3000, Math.max(500, Math.max(...pieces.map((p) => p.duration)) * 200));
		// Without the provider's clock, the sound is taken to end with the picture.
		if (!/^#EXT-X-PROGRAM-DATE-TIME:/m.test(lists[0].text) || !lists.every((l) => /^#EXT-X-PROGRAM-DATE-TIME:/m.test(l.text))) {
			const end = pieces.at(-1)!.time + pieces.at(-1)!.duration;
			for (const s of sounds) {
				const off = end - (s.pieces.at(-1)?.time ?? 0) - (s.pieces.at(-1)?.duration ?? 0);
				for (const p of s.pieces) p.time += off;
			}
		}
		const on = pieces.findIndex((p) => p.time > this.#from - 0.5);
		this.#goTo(this.#from > -Infinity && on > 0 ? pieces[on] : pieces[Math.max(0, pieces.length - BEHIND)]);
		this.#answered = Date.now();
		this.#poll();
		return true;
	}

	#goTo(piece: Piece) {
		this.#part = piece.part;
		this.#from = piece.time;
		this.#over = 0;
	}

	#poll() {
		this.#timer = setTimeout(async () => {
			const tracks = this.#tracks;
			await Promise.all(tracks.map(async (track) => {
				const list = await this.#get(track.url).catch(() => undefined);
				if (!list) return;
				const more = readPieces(list.text, list.url, track.pieces);
				if (more.length) this.#answered = Date.now();
				track.pieces = [...track.pieces, ...more].slice(-KEPT);
			}));
			if (!this.#closed && tracks === this.#tracks) this.#poll();
		}, this.#wait);
	}

	#pieces(track: Track): Piece[] {
		return track.pieces.filter((p) => p.part === this.#part && p.time + p.duration > this.#from + 0.5);
	}

	/** Whether nothing more of the part is to come. */
	#ended(track: Track): boolean {
		if (track.pieces.some((p) => p.part > this.#part)) return true;
		if (!this.#tracks[0].pieces.some((p) => p.part > this.#part)) return false;
		// The picture went on: the sound should have too.
		this.#over ||= Date.now();
		return Date.now() - this.#over > 8000;
	}

	/** The address of the part to play now, as soon as it has begun. */
	async next(wanted: () => boolean): Promise<string> {
		if (Date.now() - this.#answered > 15_000 && !(await this.#start().catch(() => false))) throw new Error('The channel stopped sending.');
		for (const start = Date.now(); wanted() && !this.#closed; await new Promise((resolve) => setTimeout(resolve, 100))) {
			const [video, ...sounds] = this.#tracks;
			const waited = Date.now() - start;
			if (this.#pieces(video).length && (sounds.every((s) => this.#pieces(s).length) || waited > 6000)) break;
			if (waited > 15_000) throw new Error('The channel stopped sending.');
			// A part without anything left of it.
			const later = video.pieces.find((p) => p.part > this.#part);
			if (!this.#pieces(video).length && later) this.#goTo(later);
		}
		return `http://127.0.0.1:${(this.#server!.address() as AddressInfo).port}/${this.#code}/main.m3u8`;
	}

	/** After `seconds` of the part were played: whether it was all of it. What comes next follows, without a repeat. */
	played(seconds: number): boolean {
		const { pieces } = this.#tracks[0];
		const mine = this.#pieces(this.#tracks[0]);
		const length = mine.reduce((sum, p) => sum + p.duration, 0);
		const later = pieces.find((p) => p.part > this.#part);
		this.#empty = seconds > 0 ? 0 : this.#empty + 1;
		// A part that doesn't play at all is left out.
		const whole = !!later && (seconds > 0 ? seconds > length - 2 : this.#empty > 1);
		if (whole) this.#goTo(later);
		else {
			let left = seconds;
			let last = mine[0];
			for (const p of mine) {
				if (left < p.duration - 0.5) break;
				left -= p.duration;
				last = p;
				this.#from = p.time + p.duration;
			}
			const waiting = last ? pieces.filter((p) => p.time > last.time) : [];
			if (waiting.length > TOO_FAR) this.#goTo(waiting.at(-BEHIND)!);
		}
		return whole;
	}

	#list(track: Track): string {
		const pieces = this.#pieces(track);
		return [
			'#EXTM3U',
			'#EXT-X-VERSION:6',
			`#EXT-X-TARGETDURATION:${Math.ceil(Math.max(1, ...pieces.map((p) => p.duration)))}`,
			// From 0 for both: when the sound's numbers are one behind the picture's, ffmpeg leaves out a piece of it.
			`#EXT-X-MEDIA-SEQUENCE:${(pieces[0]?.number ?? 0) - (track.first ?? 0)}`,
			...pieces.flatMap((p) => p.lines),
			...(this.#ended(track) ? ['#EXT-X-ENDLIST'] : []),
			''
		].join('\n');
	}

	#listen(): Promise<void> {
		this.#server = createServer(async (request, response) => {
			const name = request.url?.startsWith(`/${this.#code}/`) ? request.url.slice(this.#code.length + 2) : '';
			const track = this.#tracks[Number(/^(\d+)\.m3u8$/.exec(name)?.[1] ?? -1)];
			let body: string | undefined;
			if (name === 'main.m3u8') {
				const sounds = this.#main.sounds.flatMap((s, i) =>
					this.#pieces(this.#tracks[i + 1]).length ? [s.line.replace(/URI="[^"]*"/, `URI="${i + 1}.m3u8"`).replace(/GROUP-ID="[^"]*"/, 'GROUP-ID="a"')] : []
				);
				body = ['#EXTM3U', ...sounds, sounds.length ? this.#main.stream : this.#main.stream.replace(',AUDIO="a"', ''), '0.m3u8', ''].join('\n');
				for (const t of this.#tracks) {
					t.first = this.#pieces(t)[0]?.number;
					t.given = -1;
				}
			} else if (track) {
				// ffmpeg that finds nothing new comes back much later: the answer waits for it instead.
				const fresh = () => this.#ended(track) || (this.#pieces(track).at(-1)?.number ?? -1) > (track.given ?? -1);
				for (const end = Date.now() + 5000; !fresh() && Date.now() < end && !this.#closed && !response.destroyed; ) await new Promise((resolve) => setTimeout(resolve, 50));
				track.given = this.#pieces(track).at(-1)?.number;
				body = this.#list(track);
			}
			if (body === undefined) response.writeHead(404).end();
			else response.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' }).end(body);
		});
		return new Promise((resolve, reject) => this.#server!.once('error', reject).listen(0, '127.0.0.1', () => resolve()));
	}

	close() {
		this.#closed = true;
		clearTimeout(this.#timer);
		this.#server?.close();
		this.#server?.closeAllConnections();
	}
}
