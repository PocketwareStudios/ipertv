// The IPerTV server: one computer holds the connections to the provider, and the house watches in a browser.
import { randomInt } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { hostname, networkInterfaces } from 'node:os';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resumeAt } from '../../src/lib/playback.ts';
import { inspect } from './ffmpeg.ts';
import { readJSON, writeJSON } from './files.ts';
import { House, TV, type Busy, type Device, type Stream } from './house.ts';
import { isPrivate, json, serve, type Answer } from './http.ts';
import { Library, limitOf, UserError, type Section } from './library.ts';

const port = Number(process.env.IPERTV_PORT ?? 8787);
/** With nobody watching, the connection is given back to the membership after this long. */
const IDLE = Number(process.env.IPERTV_IDLE_SECONDS ?? 120) * 1000;

/** Easy to type on a TV: no letters that look like digits. */
function newCode() {
	const letters = 'abcdefghjkmnpqrstuvwxyz23456789';
	return Array.from({ length: 8 }, () => letters[randomInt(letters.length)]).join('');
}

const saved = await readJSON<{ code: string }>('server');
const code = saved?.code ?? newCode();
if (!saved) await writeJSON('server', { code });

const addresses = () =>
	Object.values(networkInterfaces())
		.flatMap((list) => list ?? [])
		.filter((a) => a.family === 'IPv4' && !a.internal && isPrivate(a.address) && !a.address.startsWith('169.254.'))
		.map((a) => a.address);
const link = (host: string) => `http://${host}:${port}/${code}/`;

if (process.argv[2] === 'address') {
	console.log([hostname(), ...addresses()].map(link).join('\n'));
	process.exit();
}

const tools = await inspect();
console.log(`ffmpeg ${tools.version}, converts with ${tools.encoder.name}`);
const library = new Library();
const house = new House(library, tools, IDLE);
setInterval(() => house.tidy(), 10_000);

/** Who asks, the device it's about (a phone may choose for the TV), and the source it looks at. */
function asked(query: URLSearchParams) {
	const id = (name: string) => query.get(name)?.replace(/[^\w-]/g, '').slice(0, 40) || undefined;
	const me = house.device(id('me') ?? 'page', query.get('name')?.slice(0, 20) || undefined);
	me.polled = Date.now();
	const on = id('on') === TV && me.id !== TV ? house.device(TV, 'TV') : me;
	return { me, on, source: id('source') };
}

function state(me: Device, on: Device, sourceId?: string, busy?: Busy) {
	const { stream } = on;
	const streamer = stream?.streamer;
	const entry = stream?.entry ?? on.last;
	const shelf = library.shelf(sourceId);
	// It waits for its picture: that counts as watching.
	if (me === on && stream && house.active(stream) && !streamer!.ready) me.watched = Date.now();
	return {
		sources: library.sources.map((s) => ({ id: s.id, name: s.name, kind: s.kind, active: s === shelf?.source, limit: limitOf(s), allowed: s.allowed })),
		loading: shelf?.loading ?? false,
		error: shelf?.error ?? '',
		counts: library.counts(shelf),
		guide: shelf?.guideAt ?? 0,
		playing: entry && library.show(entry),
		status: streamer?.status ?? 'idle',
		message: streamer?.message || on.message,
		ready: streamer?.ready ?? false,
		last: streamer?.segments.last ?? 0,
		/** Where the picture is. */
		stream: stream?.id,
		/** Changes when a player has to start over. */
		run: stream ? `${stream.id}.${streamer!.run}` : '',
		position: Math.round(streamer?.position ?? 0),
		duration: Math.round(streamer?.input?.duration ?? 0),
		tracks: streamer?.input?.audio ?? [],
		audio: streamer?.audio,
		watching: stream ? house.watching(stream).length : 0,
		/** What else plays in the house. */
		others: house.playing.filter((s) => s !== stream && house.watching(s).length).map((s) => ({ item: library.show(s.entry!), devices: house.watching(s).map((d) => d.name) })),
		/** The TV can be chosen for. */
		tv: house.tv,
		busy
	};
}

/** The stream of a device whose sound or position is to change. */
function streamOf(device: Device): Stream {
	if (!device.stream?.entry) throw new UserError('Nothing is playing.');
	return device.stream;
}

const web = join(dirname(fileURLToPath(import.meta.url)), 'web');
const TYPES: Record<string, string> = {
	'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
	'.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json'
};
/** The page's files, read once: a request can't name any other. */
const files = new Map<string, Answer>(
	(readdirSync(web, { recursive: true, withFileTypes: true }) as import('node:fs').Dirent[])
		.filter((f) => f.isFile())
		.map((f) => {
			const path = join((f as any).parentPath ?? f.path, f.name);
			const name = path.slice(web.length + 1);
			return [name === 'index.html' ? '' : name, { type: TYPES[extname(name)] ?? 'application/octet-stream', body: readFileSync(path), keep: name.startsWith('assets/') }];
		})
);

const SECTIONS: Section[] = ['live', 'movies', 'series', 'favorites'];
const sectionOf = (query: URLSearchParams) => SECTIONS.find((s) => s === query.get('section')) ?? 'live';

await serve(port, code, {
	async get(path, query, client, agent) {
		const file = /^s\/(\d+)\/(?:(\d+)\.ts|live\.m3u8)$/.exec(path);
		if (file?.[2]) {
			const data = house.stream(Number(file[1]))?.streamer.segments.get(Number(file[2]));
			return data && { type: 'video/mp2t', body: data };
		}
		if (file || path === 'live.m3u8') {
			let stream: Stream | undefined;
			if (file) {
				stream = house.stream(Number(file[1]));
				const device = house.device(query.get('me')?.replace(/[^\w-]/g, '').slice(0, 40) || 'page');
				if (stream && device.stream === stream) device.watched = Date.now();
			} else {
				const app = house.device(`app-${client}`, /VLC/i.test(agent) ? 'VLC' : 'App');
				stream = house.follow(app);
				app.watched = Date.now();
			}
			let playlist = stream?.streamer.segments.playlist;
			if (!playlist) return undefined;
			if (!file) playlist = playlist.replace(/^\d+\.ts$/gm, `s/${stream!.id}/$&`);
			// A movie that's over says so: players then stop asking.
			return { type: 'application/vnd.apple.mpegurl', body: playlist + (stream!.streamer.status === 'ended' ? '#EXT-X-ENDLIST\n' : '') };
		}
		if (!path.startsWith('api/')) return files.get(path);
		const { me, on, source } = asked(query);
		await library.shelf(source)?.saved;
		switch (path) {
			case 'api/state': return json(state(me, on, source));
			case 'api/items': return json(library.list(sectionOf(query), query.get('search') ?? '', query.get('group') ?? '', Math.max(0, Number(query.get('offset')) || 0), library.shelf(source)));
			case 'api/groups': return json(library.groups(sectionOf(query), library.shelf(source)));
			case 'api/details': return json(await library.details(query.get('id') ?? ''));
			default: return undefined;
		}
	},
	async post(path, body, query) {
		const { me, on, source } = asked(query);
		if (on !== me && !house.tv) throw new UserError('The TV is off.');
		switch (path) {
			case 'api/play': {
				const entry = library.find(body.id);
				const left = library.progress(String(body.id));
				const position = entry.item.kind === 'live' || body.fromStart ? 0 : resumeAt(left?.position, left?.duration);
				return state(me, on, source, house.play(on, entry, position, typeof body.replace === 'number' ? body.replace : undefined));
			}
			case 'api/seek': {
				const stream = streamOf(on);
				const { streamer } = stream;
				const position = Number(body.position);
				if (stream.entry!.item.kind === 'live' || !(position >= 0)) throw new UserError("This can't be moved.");
				house.again(stream, position, streamer.audio === undefined ? undefined : { audio: streamer.audio, video: streamer.input?.video?.index });
				return state(me, on, source);
			}
			case 'api/audio': {
				const stream = streamOf(on);
				const { streamer } = stream;
				const track = streamer.input?.audio.find((t) => t.index === body.index);
				if (!track) throw new UserError('This sound track is gone.');
				const position = stream.entry!.item.kind === 'live' ? 0 : Math.max(0, streamer.position - 6);
				house.again(stream, position, { audio: track.index, video: streamer.input?.video?.index });
				return state(me, on, source);
			}
			case 'api/stop':
				house.stop(on);
				return state(me, on, source);
			case 'api/favorite':
				await library.toggleFavorite(String(body.id));
				return state(me, on, source);
			case 'api/sources/add':
				return state(me, on, await library.add(body));
			case 'api/sources/open':
				await library.open(String(body.id), body.refresh === true);
				return state(me, on, String(body.id));
			case 'api/sources/limit':
				await library.setLimit(String(body.id), Number(body.limit));
				return state(me, on, source);
			case 'api/sources/remove':
				house.stopSource(String(body.id));
				await library.remove(String(body.id));
				return state(me, on, source);
			default: throw new UserError('Unknown request.');
		}
	}
}).catch((error) => {
	console.error(error.code === 'EADDRINUSE' ? `Port ${port} is in use: choose another with IPERTV_PORT.` : error);
	process.exit(1);
});
await library.start();
console.log(`IPerTV is on ${[hostname(), ...addresses()].map((h) => link(h).replace(code, '…')).join('  ')} ("address" shows the whole address)`);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
	process.on(signal, () => {
		house.close();
		// Leaves the last file the time to be written.
		setTimeout(() => process.exit(0), 200);
	});
}
