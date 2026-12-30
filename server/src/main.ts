// The IPerTV server: one computer holds the connection to the provider, and the house watches it in a browser.
import { randomInt } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { hostname, networkInterfaces } from 'node:os';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { attempts, resumeAt } from '../../src/lib/playback.ts';
import { inspect } from './ffmpeg.ts';
import { readJSON, writeJSON } from './files.ts';
import { isPrivate, json, serve, type Answer } from './http.ts';
import { Library, UserError, type Entry, type Section } from './library.ts';
import { Streamer } from './streamer.ts';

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
const streamer = new Streamer(tools);

let playing: (Entry & { id: string }) | undefined;
const watchers = new Map<string, number>();
let seen = 0;

function watching() {
	const recent = Date.now() - 20_000;
	for (const [client, at] of watchers) if (at < recent) watchers.delete(client);
	return watchers.size;
}

function play(entry: Entry, position: number, track?: { audio: number; video?: number }) {
	const { source, item } = entry;
	if (item.kind === 'series') throw new UserError('Choose an episode.');
	saveProgress();
	const id = library.idOf(source, item);
	playing = { ...entry, id };
	library.keep(entry);
	seen = Date.now();
	console.log(`plays ${item.name}`);
	void streamer
		.play({
			id,
			urls: attempts(source, item, true).map((a) => a.url),
			userAgent: item.userAgent ?? source.userAgent,
			referrer: item.referrer,
			live: item.kind === 'live',
			position,
			...track
		})
		.catch((error) => {
			console.error('playback failed:', error);
			streamer.stop('The stream did not start.');
		});
}

/** Where a movie was left, a little before what was read ahead. */
function saveProgress() {
	const duration = streamer.input?.duration ?? 0;
	if (!playing || playing.item.kind === 'live' || !duration) return;
	library.saveProgress(playing.id, streamer.status === 'ended' ? duration : Math.max(0, streamer.position - 10), duration);
}

function stop(message = '') {
	saveProgress();
	streamer.stop(message);
	watchers.clear();
}

streamer.onEnded = () => {
	saveProgress();
	console.log('ended');
};

setInterval(() => {
	const active = streamer.status === 'playing' || streamer.status === 'starting';
	if (active && Date.now() - seen > IDLE) {
		console.log('nobody is watching: stopped');
		stop('Stopped, as nobody was watching.');
	} else if (streamer.status === 'playing') saveProgress();
}, 10_000);

const state = () => ({
	sources: library.sources.map((s) => ({ id: s.id, name: s.name, kind: s.kind, active: s.id === library.active?.id })),
	loading: library.loading,
	error: library.error,
	counts: library.counts,
	guide: library.guideAt,
	playing: playing && library.show(playing),
	status: streamer.status,
	message: streamer.message,
	ready: streamer.ready,
	/** Changes when a player has to start over. */
	run: streamer.run,
	position: Math.round(streamer.position),
	duration: Math.round(streamer.input?.duration ?? 0),
	tracks: streamer.input?.audio ?? [],
	audio: streamer.audio,
	watching: watching()
});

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
	async get(path, query, client) {
		const segment = /^(\d+)\.ts$/.exec(path);
		if (segment || path === 'live.m3u8') {
			seen = Date.now();
			watchers.set(client, seen);
			if (segment) {
				const data = streamer.segments.get(Number(segment[1]));
				return data && { type: 'video/mp2t', body: data };
			}
			const playlist = streamer.segments.playlist;
			// A movie that's over says so: players then stop asking.
			return playlist ? { type: 'application/vnd.apple.mpegurl', body: playlist + (streamer.status === 'ended' ? '#EXT-X-ENDLIST\n' : '') } : undefined;
		}
		switch (path) {
			case 'api/state': return json(state());
			case 'api/items': return json(library.list(sectionOf(query), query.get('search') ?? '', query.get('group') ?? '', Math.max(0, Number(query.get('offset')) || 0)));
			case 'api/groups': return json(library.groups(sectionOf(query)));
			case 'api/details': return json(await library.details(query.get('id') ?? ''));
			default: return files.get(path);
		}
	},
	async post(path, body) {
		switch (path) {
			case 'api/play': {
				const entry = library.find(body.id);
				const left = library.progress(String(body.id));
				play(entry, entry.item.kind === 'live' || body.fromStart ? 0 : resumeAt(left?.position, left?.duration));
				return state();
			}
			case 'api/seek': {
				const position = Number(body.position);
				if (!playing || playing.item.kind === 'live' || !(position >= 0)) throw new UserError("This can't be moved.");
				play(playing, position, streamer.audio === undefined ? undefined : { audio: streamer.audio, video: streamer.input?.video?.index });
				return state();
			}
			case 'api/audio': {
				const track = streamer.input?.audio.find((t) => t.index === body.index);
				if (!playing || !track) throw new UserError('This sound track is gone.');
				const position = playing.item.kind === 'live' ? 0 : Math.max(0, streamer.position - 6);
				play(playing, position, { audio: track.index, video: streamer.input?.video?.index });
				return state();
			}
			case 'api/stop':
				stop();
				playing = undefined;
				return state();
			case 'api/favorite':
				await library.toggleFavorite(String(body.id));
				return state();
			case 'api/sources/add':
				await library.add(body);
				return state();
			case 'api/sources/open':
				await library.open(String(body.id), body.refresh === true);
				return state();
			case 'api/sources/remove':
				if (playing?.source.id === body.id) {
					stop();
					playing = undefined;
				}
				await library.remove(String(body.id));
				return state();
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
		saveProgress();
		streamer.close();
		// Leaves the last file the time to be written.
		setTimeout(() => process.exit(0), 200);
	});
}
