// The built server (pnpm build:server) against the mock provider, with the real ffmpeg.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

const root = join(import.meta.dirname, '..');
const data = mkdtempSync(join(tmpdir(), 'ipertv-test-'));
const mockPort = 8795;
const port = 8796;
const provider = `http://127.0.0.1:${mockPort}`;
let mock: ChildProcess;
let server: ChildProcess;
let base = '';
let mockLog = '';
let serverLog = '';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until<T>(what: string, check: () => Promise<T | undefined | false>, ms = 20_000): Promise<T> {
	for (const end = Date.now() + ms; ; await sleep(150)) {
		const value = await check().catch(() => undefined);
		if (value) return value;
		if (Date.now() > end) throw new Error(`timed out: ${what}\n${serverLog.slice(-2000)}`);
	}
}
const get = async (path: string) => (await fetch(base + path)).json() as Promise<any>;
async function post(path: string, body: unknown = {}) {
	const response = await fetch(`${base}api/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
	return { status: response.status, ...((await response.json()) as any) };
}
const find = async (section: string, name: string) => (await get(`api/items?section=${section}&search=${encodeURIComponent(name)}`)).items.find((i: any) => i.name === name);
const ready = (name: string) => until(`${name} to play`, async () => {
	const s = await get('api/state');
	if (s.status === 'failed') throw new Error(s.message);
	return s.ready && s.playing?.name === name && s;
});
const folder = async () => `${base}s/${(await get('api/state')).stream}/`;
const playlist = async () => (await fetch(`${await folder()}live.m3u8?me=page`)).text();
const last = async () => Buffer.from(await (await fetch((await folder()) + (await playlist()).match(/\d+\.ts/g)!.at(-1))).arrayBuffer());

/** What ffprobe makes of the latest segment. */
async function probe() {
	const child = spawn('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,height:packet=flags', '-of', 'json', '-']);
	let out = '';
	child.stdout.on('data', (d) => (out += d));
	child.stdin.on('error', () => {});
	child.stdin.end(await last());
	await new Promise((resolve) => child.on('close', resolve));
	const { streams, packets } = JSON.parse(out);
	return { codecs: streams.map((s: any) => s.codec_name).sort().join(), height: streams.find((s: any) => s.height)?.height, packets: packets.length };
}

function start() {
	server = spawn('node', [join(root, 'dist-server/server.mjs')], { env: { ...process.env, IPERTV_DATA_DIR: data, IPERTV_TMP_DIR: data, IPERTV_PORT: String(port), IPERTV_IDLE_SECONDS: '15' } });
	server.stdout!.on('data', (d) => (serverLog += d));
	server.stderr!.on('data', (d) => (serverLog += d));
}

before(async () => {
	mock = spawn('node', [join(root, 'tools/mock-server.mjs'), String(mockPort), join(root, 'build/mock-media')]);
	mock.stdout!.on('data', (d) => (mockLog += d));
	await until('the mock provider', async () => (await fetch(`${provider}/ready`)).ok, 120_000);
	start();
	await until('the server', async () => serverLog.includes('IPerTV is on'));
	const address = spawn('node', [join(root, 'dist-server/server.mjs'), 'address'], { env: { ...process.env, IPERTV_DATA_DIR: data, IPERTV_PORT: String(port) } });
	let out = '';
	address.stdout.on('data', (d) => (out += d));
	await new Promise((resolve) => address.on('close', resolve));
	base = out.split('\n')[0].replace(/\/\/[^:]+/, '//127.0.0.1');
	assert.match(base, /\/[a-z0-9]{8}\/$/);
});
after(async () => {
	server.kill();
	await new Promise((resolve) => server.on('exit', resolve));
	mock.kill();
	rmSync(data, { recursive: true, force: true });
});

test('answers only with the code', async () => {
	assert.equal((await fetch(`http://127.0.0.1:${port}/`)).status, 404);
	assert.equal((await fetch(`http://127.0.0.1:${port}/wrong/api/state`)).status, 404);
	assert.match(await (await fetch(base)).text(), /<title>IPerTV/);
	assert.equal((await fetch(`${base}..%2fserver.mjs`)).status, 404);
	assert.equal((await fetch(`${base}api/stop`, { method: 'POST', body: '{}' })).status, 405);
});

test('sources: checked, saved for this user only, and never given back', async () => {
	assert.match((await post('sources/add', { kind: 'm3u-url', url: `${provider}/nothing.m3u` })).error, /404/);
	assert.match((await post('sources/add', { kind: 'xtream', url: provider, username: 'demo', password: 'wrong' })).error, /refused/);
	const added = await post('sources/add', { kind: 'xtream', url: provider, username: 'demo', password: 'demo', name: 'Mock Xtream' });
	assert.equal(added.sources.length, 1);
	assert.equal(added.counts.movies, 60);
	await post('sources/add', { kind: 'm3u-url', url: `${provider}/playlist.m3u`, name: 'Mock playlist' });
	const everything = JSON.stringify([await get('api/state'), await get('api/items?section=live')]);
	assert.ok(!everything.includes('live.m3u8') && !everything.includes('demo'), 'an address is shown');
	for (const file of readdirSync(data).filter((f) => f.endsWith('.json'))) assert.equal(statSync(join(data, file)).mode & 0o077, 0, file);
});

test('lists: pages, groups, search, guide and favorites', async () => {
	const page = await get('api/items?section=live');
	assert.deepEqual([page.total, page.items.length], [1200, 60]);
	assert.deepEqual(await get('api/groups?section=live'), ['News', 'Sport', 'Films']);
	assert.equal((await get('api/items?section=live&offset=1180')).items.length, 20);
	const channel = await until('the guide', async () => { const c = await find('live', 'Channel 1'); return c.now && c; });
	assert.equal(channel.now.title, 'On now & more 1');
	assert.ok((await get(`api/details?id=${channel.id}`)).schedule.length > 5);
	await post('favorite', { id: channel.id });
	assert.deepEqual((await get('api/items?section=favorites')).items.map((i: any) => i.name), ['Channel 1']);
});

test('live: one connection, whatever the channel', async () => {
	await post('play', { id: (await find('live', 'Raw TS')).id });
	await ready('Raw TS');
	assert.deepEqual(await probe().then(({ codecs, height }) => [codecs, height]), ['aac,h264', 360]);
	assert.equal((await get('api/state')).watching, 1);
	await post('play', { id: (await find('live', 'HEVC')).id }); // converted
	await ready('HEVC');
	assert.deepEqual(await probe().then(({ codecs, height }) => [codecs, height]), ['aac,h264', 1080]);
	assert.match(await playlist(), /#EXT-X-DISCONTINUITY\n/);
	// Quickly from one to the next: only the last one plays.
	const names = ['Raw TS', 'HEVC', 'Channel 1', 'HEVC', 'Raw TS'];
	const ids = await Promise.all(names.map(async (n) => (await find('live', n)).id));
	for (const id of ids) await post('play', { id });
	await ready('Raw TS');
	assert.equal((await probe()).height, 360);
	assert.ok(!mockLog.includes('TOO MANY'), 'more than one connection');
});

test('a sound that comes after the picture: the first segment has both', async () => {
	await post('play', { id: (await find('live', 'Late sound')).id });
	await ready('Late sound');
	const { hasSound } = await import('../server/src/segments.ts');
	const first = (await playlist()).match(/\d+\.ts/)![0];
	assert.ok(hasSound(Buffer.from(await (await fetch((await folder()) + first)).arrayBuffer())), 'no sound in the first segment');
	assert.match(await playlist(), /#EXT-X-DISCONTINUITY\n/);
	await post('play', { id: (await find('live', 'Apart')).id }); // the list of its picture fails the first time
	await ready('Apart');
	assert.equal((await probe()).height, 360);
	assert.match(mockLog, /picture\.m3u8[^]*picture\.m3u8/);
	await post('play', { id: (await find('live', 'Raw TS')).id });
	await ready('Raw TS');
});

test('it keeps to the clock, and to a few files', async () => {
	const number = async () => Number((await playlist()).match(/\d+(?=\.ts)/g)!.at(-1));
	await sleep(6000);
	const from = await number();
	await sleep(8000);
	const segments = (await number()) - from;
	assert.ok(segments >= 2 && segments <= 6, `${segments} segments of 2 s in 8 s`);
	const folder = readdirSync(data).find((f) => f.startsWith('ipertv-'))!;
	assert.ok(readdirSync(join(data, folder)).length < 8);
});

test('a broken channel says so', async () => {
	await post('play', { id: (await find('live', 'Broken')).id });
	const s = await until('the failure', async () => { const s = await get('api/state'); return s.status === 'failed' && s; });
	assert.match(s.message, /no longer has/);
});

test('movies: sound tracks, moving, resuming, the end', async () => {
	const { sources } = await get('api/state');
	await post('sources/open', { id: sources.find((s: any) => s.name === 'Mock Xtream').id });
	const before = (await get('api/state')).playing;
	assert.equal(before.name, 'Broken');
	assert.ok((await get(`api/details?id=${before.id}`)).schedule, 'what was playing is gone with its source');
	const movie = await until('the movies', () => find('movies', 'Movie 2'));
	assert.equal((await get(`api/details?id=${movie.id}`)).plot, 'A film about testing.');
	await post('play', { id: movie.id });
	let s = await ready('Movie 2');
	assert.deepEqual([Math.round(s.duration), s.tracks.length], [90, 2]);
	await post('audio', { index: s.tracks[1].index });
	s = await ready('Movie 2');
	assert.equal(s.audio, s.tracks[1].index);
	await post('seek', { position: 50 });
	s = await ready('Movie 2');
	assert.ok(s.position >= 50 && s.position < 70, `at ${s.position}`);
	assert.equal(s.audio, s.tracks[1].index);
	await post('stop');
	const left = await find('movies', 'Movie 2');
	assert.ok(left.position >= 40 && left.position < 60, `left at ${left.position}`);
	await post('play', { id: movie.id });
	s = await ready('Movie 2');
	assert.ok(s.position >= 40, `resumed at ${s.position}`);
	await post('seek', { position: 86 });
	await until('the end', async () => (await get('api/state')).status === 'ended');
	assert.match(await playlist(), /#EXT-X-ENDLIST/);
	const series = await find('series', 'The Show');
	const { seasons } = await get(`api/details?id=${series.id}`);
	await post('play', { id: seasons[0].episodes[1].id });
	await ready('2. Part 2');
});

/** A device of the house: asks for the state and the picture like the page does. */
function device(me: string, on = me) {
	const who = `me=${me}&name=${me}&on=${on}`;
	const state = () => get(`api/state?${who}`);
	const self = {
		state,
		post: (path: string, body = {}) => post(`${path}?${who}`, body),
		watch: async () => { const s = await state(); return s.stream ? (await fetch(`${base}s/${s.stream}/live.m3u8?me=${me}`)).status : 0; },
		ready: (name: string) => until(`${name} on ${on}`, async () => { const s = await state(); return s.ready && s.playing?.name === name && s; })
	};
	return self;
}

test('each device its own channel, up to what the provider allows', async () => {
	const { sources } = await post('stop');
	const xtream = sources.find((s: any) => s.name === 'Mock Xtream');
	const playlistSource = sources.find((s: any) => s.name === 'Mock playlist');
	assert.deepEqual([xtream.limit, xtream.allowed, playlistSource.limit], [2, 2, 1]);
	const id = async (source: any, name: string) => (await get(`api/items?section=live&source=${source.id}&search=${encodeURIComponent(name)}`)).items.find((i: any) => i.name === name).id;
	const [one, two, three] = await Promise.all(['Xtream TS only', 'Xtream TS two', 'Xtream TS three'].map((n) => id(xtream, n)));
	const [ann, bob, cat, tv] = ['ann', 'bob', 'cat', 'tv'].map((n) => device(n));

	await ann.post('play', { id: one });
	await bob.post('play', { id: two });
	const [a, b] = await Promise.all([ann.ready('Xtream TS only'), bob.ready('Xtream TS two')]);
	assert.notEqual(a.stream, b.stream);
	assert.deepEqual([await ann.watch(), await bob.watch()], [200, 200]);

	// The third channel is one too many; the same channel isn't.
	const refused = await cat.post('play', { id: three });
	assert.deepEqual([refused.busy.limit, refused.busy.streams.length, refused.status], [2, 2, 'idle']);
	assert.deepEqual(refused.others.map((o: any) => [o.item.name, ...o.devices]).sort(), [['Xtream TS only', 'ann'], ['Xtream TS two', 'bob']]);
	const joined = await cat.post('play', { id: one });
	assert.deepEqual([joined.stream, joined.watching, joined.busy], [a.stream, 2, undefined]);
	assert.ok((await ann.post('play', { id: three })).busy, 'cat would lose its channel');

	// Another source has its own limit.
	await cat.post('play', { id: await id(playlistSource, 'Raw TS') });
	await cat.ready('Raw TS');
	assert.equal((await ann.state()).playing.name, 'Xtream TS only');

	// Making room changes it for who watched, and leaves the others alone.
	await cat.watch();
	await cat.post('play', { id: three, replace: b.stream });
	await cat.ready('Xtream TS three');
	assert.equal((await bob.state()).playing.name, 'Xtream TS three');
	assert.equal((await ann.state()).playing.name, 'Xtream TS only');

	// Who stops leaves the others their picture; the last one gives the connection back.
	await bob.watch();
	assert.equal((await cat.post('stop')).status, 'idle');
	assert.equal((await bob.state()).status, 'playing');
	assert.equal((await bob.post('stop')).status, 'idle');

	// A phone chooses for the TV, when it's on.
	assert.match((await device('bob', 'tv').post('play', { id: two })).error, /TV is off/);
	assert.equal((await tv.state()).status, 'idle');
	await device('bob', 'tv').post('play', { id: two });
	await tv.ready('Xtream TS two');
	assert.equal((await bob.state()).status, 'idle');
	const app = await (await fetch(`${base}live.m3u8`)).text();
	assert.ok(app.includes(`s/${(await tv.state()).stream}/`), 'an app gets the channel of the TV');
	for (const d of [ann, tv]) await d.post('stop');
	assert.ok(!mockLog.includes('TOO MANY'), mockLog.match(/TOO MANY.*/)?.[0]);
});

test('the limit can be lowered, not raised above what the provider allows', async () => {
	const { sources } = await get('api/state');
	const { id } = sources.find((s: any) => s.name === 'Mock Xtream');
	const limit = async (n: number) => (await post('sources/limit', { id, limit: n })).sources?.find((s: any) => s.id === id).limit;
	assert.deepEqual([await limit(1), await limit(5), await limit(2)], [1, 2, 2]);
	assert.match((await post('sources/limit', { id, limit: 0 })).error, /1 to 20/);
});

test('gives the connection back when nobody watches, and remembers after a restart', async () => {
	await until('the stop', async () => (await get('api/state')).status === 'idle', 40_000);
	server.kill();
	await new Promise((resolve) => server.on('exit', resolve));
	assert.deepEqual(readdirSync(data).filter((f) => f.startsWith('ipertv-')), [], 'files left behind');
	serverLog = '';
	start();
	await until('the server', async () => serverLog.includes('IPerTV is on'));
	await until('the list', async () => (await get('api/state')).counts.movies === 60);
	assert.equal((await get('api/items?section=favorites')).items.length, 1);
	assert.ok(!serverLog.includes('demo'), 'the log shows the password');
});
