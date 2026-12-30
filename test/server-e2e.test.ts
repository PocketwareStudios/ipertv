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
const playlist = async () => (await fetch(`${base}live.m3u8`)).text();
const last = async () => Buffer.from(await (await fetch(base + (await playlist()).match(/\d+\.ts/g)!.at(-1))).arrayBuffer());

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
