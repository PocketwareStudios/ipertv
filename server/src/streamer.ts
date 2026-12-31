import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Apart } from './apart.ts';
import { BITRATE, FFMPEG, readInput, reason, type Input, type Tools } from './ffmpeg.ts';
import { hasSound, Segments } from './segments.ts';

export interface Request {
	/** Tells streams apart, to remember which ones have to be converted. */
	id: string;
	/** The addresses to try, in order, or what asks for one each time it's opened. */
	urls: (string | (() => Promise<string>))[];
	userAgent?: string;
	referrer?: string;
	live: boolean;
	/** Seconds to start from. */
	position: number;
	/** ffmpeg's numbers of the sound track, when it was chosen, and of the picture that goes with it. */
	audio?: number;
	video?: number;
	/** What has to be over before the connection is opened. */
	after?: Promise<unknown>;
}

export type Status = 'idle' | 'starting' | 'playing' | 'ended' | 'failed';

const START_TIMEOUT = 25_000;
const STALL_TIMEOUT = 20_000;
/** How far ahead of the clock a stream may be read, in seconds. */
const LEAD = 10;
/** The same for a channel that is read in parts: what it has at the start is taken at once. */
const PART_LEAD = 20;
const RETRIES = 5;
/** How long to wait for a sound that comes after the picture, in seconds of the stream. */
const SILENCE = 12;

/** The streams that browsers can't play as they are. */
const converted = new Set<string>();

/**
 * Plays one stream at a time into `segments`: a membership allows few connections, often a single one, so the
 * next is only opened once ffmpeg, which holds the connection, is gone.
 */
export class Streamer {
	readonly segments = new Segments();
	status: Status = 'idle';
	message = '';
	input: Input | undefined;
	/** Changes when another stream starts. */
	run = 0;
	/** Called when a movie or an episode reaches its end. */
	onEnded: () => void = () => {};

	#tools: Tools;
	#dir = mkdtempSync(join(process.env.IPERTV_TMP_DIR ?? tmpdir(), 'ipertv-'));
	#child: ChildProcess | undefined;
	#gone: Promise<void> = Promise.resolve();
	#request: Request | undefined;
	#turn = 0;
	#files = 0;
	/** Seconds of the stream that were read since it was opened. */
	#read = 0;

	constructor(tools: Tools) {
		this.#tools = tools;
	}

	/** Where a movie is: a little ahead of what the devices show. */
	get position(): number {
		return (this.#request?.position ?? 0) + this.#read;
	}
	/** Its connection is closed. */
	get gone(): Promise<void> {
		return this.#gone;
	}
	get audio(): number | undefined {
		return this.#request?.audio ?? this.input?.audio[0]?.index;
	}
	get ready(): boolean {
		return this.status === 'ended' || (this.status === 'playing' && this.segments.enough);
	}

	async play(request: Request) {
		const turn = ++this.#turn;
		this.run++;
		this.#request = request;
		this.#read = 0;
		this.status = 'starting';
		this.message = '';
		this.input = undefined;
		this.segments.replace();
		let why = 'It has no stream.';
		let started = false;
		for (const url of request.urls) {
			// A live stream that breaks off is opened again; it's given up when that keeps failing.
			const apart = await this.#apart(url, turn);
			if (turn !== this.#turn) return apart?.close();
			this.segments.wanted = apart ? 3 : 2;
			for (let failures = 0; failures <= RETRIES; ) {
				const result = await this.#open(apart ? () => apart.next(() => turn === this.#turn) : url, turn, !!apart);
				if (turn !== this.#turn) return apart?.close();
				if (result.seconds > 0) started = true;
				if (started && !request.live) {
					// Half a movie isn't the end of it.
					const cut = this.position < this.#length() - 30;
					this.status = cut ? 'failed' : 'ended';
					if (cut) this.message = 'The provider cut the stream.';
					else this.onEnded();
					return;
				}
				why = result.why;
				// The end of an ad, or of what came before it: the next part follows right away.
				if (apart?.played(result.seconds)) {
					failures = 0;
					continue;
				}
				if (!started) break;
				failures = result.seconds > 10 ? 0 : failures + 1;
				await new Promise((resolve) => setTimeout(resolve, 1000 * failures));
				if (turn !== this.#turn) return apart?.close();
			}
			apart?.close();
			if (started) break;
		}
		this.status = 'failed';
		this.message = started ? 'The stream stopped.' : why;
	}

	/** Reads the lists of a channel that sends its sound apart: ffmpeg loses its way in them at each ad. */
	async #apart(url: Request['urls'][number], turn: number): Promise<Apart | undefined> {
		const { live, after, userAgent, referrer } = this.#request!;
		if (!live || typeof url !== 'string') return undefined;
		this.#kill();
		await this.#gone;
		await after;
		return turn === this.#turn ? Apart.open(url, userAgent, referrer) : undefined;
	}

	/** The whole length, in seconds; 0 when it isn't known. */
	#length(): number {
		return this.input?.duration ?? 0;
	}

	stop(message = '') {
		this.#turn++;
		this.#kill();
		this.status = 'idle';
		this.message = message;
		this.segments.clear();
	}

	/** Leaves nothing behind. */
	close() {
		this.stop();
		rmSync(this.#dir, { recursive: true, force: true });
	}

	#kill() {
		this.#child?.kill('SIGKILL'); // also when it's paused; the system closes its connection
	}

	/** Runs ffmpeg on an address until it ends. */
	async #open(from: Request['urls'][number], turn: number, part = false, halves = 0): Promise<{ seconds: number; why: string }> {
		this.#kill();
		await this.#gone;
		await this.#request!.after;
		if (turn !== this.#turn) return { seconds: 0, why: '' };
		let url: string;
		try {
			url = typeof from === 'string' ? from : await from();
		} catch (error) {
			return { seconds: 0, why: error instanceof TypeError ? "The provider doesn't answer." : (error as Error).message };
		}
		if (turn !== this.#turn) return { seconds: 0, why: '' };
		const request = this.#request!;
		const convert = converted.has(request.id);
		const prefix = `${++this.#files}-`;
		const child = spawn(FFMPEG, this.#arguments(url, request, convert, prefix, part), { cwd: this.#dir, stdio: ['ignore', 'pipe', 'pipe'] });
		this.#child = child;

		let log = '';
		let input: Input | undefined;
		let again = false;
		let paused = false;
		let first = true;
		let seconds = 0;
		let began = 0;
		let silent = 0;
		let latest = Date.now();
		const mine = () => turn === this.#turn && !again;

		child.stderr!.setEncoding('utf8').on('data', (text: string) => {
			log = (log + text).slice(-60_000);
			if (input) return;
			input = readInput(log);
			if (!input || !mine()) return;
			if (input.video && !input.video.playable && !convert) {
				converted.add(request.id);
				again = true;
				child.kill('SIGKILL');
				return;
			}
			// When the list of the picture, or of the sound, fails just once, ffmpeg goes on without it.
			if (request.live && halves < 2 && !(input.video && input.audio.length) && /parse_playlist error|Empty segment/.test(log)) {
				halves++;
				again = true;
				child.kill('SIGKILL');
				return;
			}
			// After a seek, ffmpeg still gives the whole length.
			this.input = request.live ? { ...input, duration: 0 } : input;
		});

		// ffmpeg writes a line for each finished segment: its file, start and end.
		let line = '';
		let reading: Promise<void> = Promise.resolve();
		child.stdout!.setEncoding('utf8').on('data', (text: string) => {
			const lines = (line + text).split('\n');
			line = lines.pop()!;
			for (const entry of lines) {
				const [name, start, end] = entry.split(',');
				reading = reading.then(async () => {
					const file = join(this.#dir, name);
					const data = await readFile(file).catch(() => undefined);
					await rm(file, { force: true });
					const duration = Number(end) - Number(start);
					if (!data?.length || !(duration > 0) || !mine()) return;
					latest = Date.now();
					// Browsers choose how to play from the first segment: without sound, they'd fail when it comes.
					if (!this.#read && request.live && input?.video && input.audio.length && silent < SILENCE && !hasSound(data)) {
						silent += duration;
						return;
					}
					began ||= latest;
					this.segments.add(data, duration, first);
					first = false;
					seconds += duration;
					this.#read += duration;
					this.status = 'playing';
				});
			}
		});

		const most = part ? PART_LEAD : LEAD;
		const timer = setInterval(() => {
			const now = Date.now();
			if (!paused && now - latest > (seconds ? STALL_TIMEOUT : START_TIMEOUT)) {
				log += '\ntimed out';
				child.kill('SIGKILL');
				return;
			}
			if (!began) return;
			// Some servers send a stream faster than it plays. Never counts as behind: after a hiccup, it may catch up.
			const lead = seconds - (now - began) / 1000;
			if (lead < 0) began = now - seconds * 1000;
			if (lead > most !== paused && (lead > most || lead < most - 2)) {
				paused = lead > most;
				child.kill(paused ? 'SIGSTOP' : 'SIGCONT');
				latest = now;
			}
		}, 250);

		this.#gone = new Promise((resolve) => {
			child.on('error', () => resolve());
			child.on('close', () => resolve());
		});
		await this.#gone;
		clearInterval(timer);
		await reading;
		await this.#clean(prefix);
		if (again && turn === this.#turn) return this.#open(from, turn, part, halves);
		return { seconds, why: reason(log) };
	}

	async #clean(prefix: string) {
		const names = await readdir(this.#dir).catch(() => []);
		await Promise.all(names.filter((n) => n.startsWith(prefix)).map((n) => rm(join(this.#dir, n), { force: true })));
	}

	#arguments(url: string, request: Request, convert: boolean, prefix: string, part: boolean): string[] {
		const { encoder, readrate, burst } = this.#tools;
		const http = /^https?:/i.test(url);
		const args = ['-hide_banner', '-nostdin', '-nostats'];
		if (convert) args.push(...encoder.input);
		// Not for a part: its list only has the latest pieces, and some versions of ffmpeg are slow from the start.
		if (readrate && !part) args.push('-readrate', '1.5', ...(burst ? ['-readrate_initial_burst', '8'] : []));
		else if (!request.live) args.push('-re');
		if (http) {
			args.push('-rw_timeout', '15000000');
			if (request.userAgent) args.push('-user_agent', request.userAgent);
			if (request.referrer) args.push('-referer', request.referrer);
		}
		if (request.position > 0) args.push('-ss', String(request.position));
		if (part) args.push('-live_start_index', '0');
		// A playlist may name anything: network streams only, never a file of this computer.
		args.push('-protocol_whitelist', 'http,https,tcp,tls,crypto,data,rtmp,rtmps,rtp,rtsp,udp,srt', '-i', url);
		if (request.audio !== undefined) {
			args.push('-map', request.video === undefined ? '0:v:0?' : `0:${request.video}`, '-map', `0:${request.audio}`);
		}
		args.push('-sn', '-dn');
		if (convert) {
			args.push('-vf', `yadif=deint=interlaced,scale=-2:'min(1080,ih)',${encoder.upload}`);
			args.push('-c:v', encoder.name, ...encoder.output, ...BITRATE, '-force_key_frames', 'expr:gte(t,n_forced*2)');
		} else args.push('-c:v', 'copy');
		// Always the same sound: what channels send varies, and browsers don't play all of it.
		args.push('-c:a', 'aac', '-ac', '2', '-ar', '48000', '-b:a', '160k', '-af', 'aresample=async=1');
		args.push('-f', 'segment', '-segment_time', '2', '-segment_format', 'mpegts', '-segment_list', 'pipe:1', '-segment_list_type', 'csv', `${prefix}%d.ts`);
		return args;
	}
}
