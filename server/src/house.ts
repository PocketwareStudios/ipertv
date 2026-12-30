import { attempts, userAgentOf } from '../../src/lib/playback.ts';
import type { Tools } from './ffmpeg.ts';
import { accountOf, limitOf, UserError, type Entry, type Library } from './library.ts';
import { Streamer } from './streamer.ts';

/** A phone, a computer, the TV's screen, or an app that plays the plain address. */
export interface Device {
	id: string;
	name: string;
	stream?: Stream;
	/** What it had before its stream was stopped, and why it was. */
	last?: Entry;
	message: string;
	/** When it last asked for the picture, and for the state. */
	watched: number;
	polled: number;
}

/** What one connection plays, for one or more devices. */
export interface Stream {
	/** In the addresses of its files. */
	id: number;
	streamer: Streamer;
	entry?: Entry;
}

/** All of a source's connections are taken. */
export interface Busy {
	source: string;
	limit: number;
	streams: { id: number; name: string; devices: string[]; mine: boolean }[];
}

export const TV = 'tv';
/** A device that hasn't asked for the picture for this long is gone. */
const PRESENT = 20_000;

/**
 * Who watches what. Devices on the same channel share a stream; another channel takes another connection, as long as
 * its source has one left.
 */
export class House {
	#devices = new Map<string, Device>();
	#streams: Stream[] = [];
	#library: Library;
	#tools: Tools;
	/** With nobody watching, a connection is given back after this long. */
	#idle: number;

	constructor(library: Library, tools: Tools, idle: number) {
		this.#library = library;
		this.#tools = tools;
		this.#idle = idle;
	}

	device(id: string, name?: string): Device {
		let device = this.#devices.get(id);
		if (!device) this.#devices.set(id, (device = { id, name: name ?? 'Device', message: '', watched: 0, polled: 0 }));
		if (name) device.name = name;
		return device;
	}

	/** The TV app is open. */
	get tv(): boolean {
		return Date.now() - (this.#devices.get(TV)?.polled ?? 0) < PRESENT;
	}

	stream(id: number): Stream | undefined {
		return this.#streams.find((s) => s.id === id);
	}

	active(stream: Stream): boolean {
		return stream.streamer.status === 'starting' || stream.streamer.status === 'playing';
	}

	watching(stream: Stream): Device[] {
		const since = Date.now() - PRESENT;
		return [...this.#devices.values()].filter((d) => d.stream === stream && d.watched > since);
	}

	get playing(): Stream[] {
		return this.#streams.filter((s) => this.active(s));
	}

	/** For an app that only has an address: what it had, else the TV's channel, else any. */
	follow(device: Device): Stream | undefined {
		if (!device.stream || !this.active(device.stream)) {
			const tv = this.#devices.get(TV)?.stream;
			const stream = tv && this.active(tv) ? tv : this.playing[0];
			if (stream) this.#tune(device, stream);
		}
		return device.stream;
	}

	#tune(device: Device, stream: Stream | undefined) {
		const before = device.stream;
		device.stream = stream;
		device.last = undefined;
		device.message = '';
		device.watched = Date.now();
		if (before && before !== stream && this.active(before) && !this.watching(before).length) this.#stop(before);
	}

	/** Shows an item on a device. `replace`: the stream that makes room for it, for all who watch it. */
	play(device: Device, entry: Entry, position: number, replace?: number): Busy | undefined {
		const { source, item } = entry;
		if (item.kind === 'series') throw new UserError('Choose an episode.');
		const id = this.#library.idOf(source, item);
		const same = this.playing.find((s) => s.entry && this.#library.idOf(s.entry.source, s.entry.item) === id);
		if (same) {
			if (device.stream !== same) this.#tune(device, same);
			return;
		}

		const account = accountOf(source);
		const taken = this.playing.filter((s) => s.entry && accountOf(s.entry.source) === account);
		const alone = (s: Stream) => this.watching(s).every((d) => d === device);
		let target: Stream | undefined;
		if (replace !== undefined) target = taken.find((s) => s.id === replace);
		if (!target) {
			const own = device.stream && alone(device.stream) ? device.stream : undefined;
			const limit = limitOf(source);
			// Its own connection moves on to the next channel.
			if (own && this.active(own) && (taken.includes(own) || taken.length < limit)) target = own;
			else if (taken.length >= limit) {
				// Nobody looks at it any more, though it wasn't stopped.
				target = taken.find((s) => s.streamer.status === 'playing' && alone(s));
				if (!target) {
					const streams = taken.map((s) => ({ id: s.id, name: s.entry!.item.name, devices: this.watching(s).map((d) => d.name), mine: s === device.stream }));
					return { source: source.name, limit, streams };
				}
			}
		}
		if (!target) {
			target = this.#streams.find((s) => !this.active(s) && alone(s));
			if (!target) {
				target = { id: this.#streams.length + 1, streamer: new Streamer(this.#tools) };
				const { streamer } = target;
				const stream = target;
				streamer.onEnded = () => this.#save(stream);
				this.#streams.push(target);
			}
		}

		// Devices that went away don't come back to a channel they didn't choose.
		const here = this.watching(target);
		for (const d of this.#devices.values()) if (d.stream === target && d !== device && !here.includes(d)) this.#untune(d, 'Another device needed the connection.');
		this.#save(target);
		this.#tune(device, target);
		for (const d of here) d.watched = Date.now();
		this.#open(target, entry, position);
	}

	/** Moves within a movie, or changes the sound track: for all who watch it. */
	again(stream: Stream, position: number, track?: { audio: number; video?: number }) {
		this.#save(stream);
		this.#open(stream, stream.entry!, position, track);
	}

	#open(stream: Stream, entry: Entry, position: number, track?: { audio: number; video?: number }) {
		const { source, item } = entry;
		stream.entry = entry;
		this.#library.keep(entry);
		console.log(`plays ${item.name} (stream ${stream.id})`);
		void stream.streamer
			.play({
				id: this.#library.idOf(source, item),
				urls: attempts(source, item, true).map((a) => a.url),
				userAgent: userAgentOf(source, item),
				referrer: item.referrer,
				live: item.kind === 'live',
				position,
				// A connection that was just given up has to be closed first.
				after: Promise.all(this.#streams.filter((s) => s !== stream && !this.active(s)).map((s) => s.streamer.gone)),
				...track
			})
			.catch((error) => {
				console.error('playback failed:', error);
				stream.streamer.stop('The stream did not start.');
			});
	}

	/** Turns a device off. The others keep their picture. */
	stop(device: Device) {
		this.#tune(device, undefined);
	}

	#untune(device: Device, message: string) {
		device.last = device.stream?.entry;
		device.stream = undefined;
		device.message = message;
	}

	#stop(stream: Stream, message = '') {
		this.#save(stream);
		stream.streamer.stop(message);
		for (const d of this.#devices.values()) if (d.stream === stream) this.#untune(d, message);
	}

	/** What a source plays, when it's removed. */
	stopSource(id: string) {
		for (const s of this.#streams) if (s.entry?.source.id === id) this.#stop(s);
		for (const d of this.#devices.values()) if (d.last?.source.id === id) d.last = undefined;
	}

	/** Where a movie was left, a little before what was read ahead. */
	#save({ entry, streamer }: Stream) {
		const duration = streamer.input?.duration ?? 0;
		if (!entry || entry.item.kind === 'live' || !duration) return;
		const ended = streamer.status === 'ended';
		if (!ended && streamer.status !== 'playing') return;
		this.#library.saveProgress(this.#library.idOf(entry.source, entry.item), ended ? duration : Math.max(0, streamer.position - 10), duration);
	}

	/** Every few seconds: gives back what nobody watches. */
	tidy() {
		const now = Date.now();
		for (const stream of this.playing) {
			const seen = Math.max(0, ...[...this.#devices.values()].filter((d) => d.stream === stream).map((d) => d.watched));
			if (now - seen > this.#idle) {
				console.log(`nobody is watching: stopped (stream ${stream.id})`);
				this.#stop(stream, 'Stopped, as nobody was watching.');
			} else this.#save(stream);
		}
		for (const [id, d] of this.#devices) if (now - Math.max(d.watched, d.polled) > 24 * 3600_000) this.#devices.delete(id);
	}

	close() {
		for (const s of this.#streams) {
			this.#save(s);
			s.streamer.close();
		}
	}
}
