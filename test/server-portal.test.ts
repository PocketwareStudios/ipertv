// Portal logins: the built server (pnpm build:server) against the mock portal, with the real ffmpeg.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

const root = join(import.meta.dirname, '..');
const data = mkdtempSync(join(tmpdir(), 'ipertv-portal-'));
const provider = 'http://127.0.0.1:8793';
const base = 'http://127.0.0.1:8794/testcode/';
let mock: ChildProcess;
let server: ChildProcess;
let mockLog = '';
let serverLog = '';

async function until<T>(what: string, check: () => Promise<T | undefined | false>, ms = 20_000): Promise<T> {
	let problem = '';
	for (const end = Date.now() + ms; ; await new Promise((resolve) => setTimeout(resolve, 150))) {
		const value = await check().catch((error) => void (problem = error.message));
		if (value) return value;
		if (Date.now() > end) throw new Error(`timed out: ${what} (${problem})\n${serverLog.slice(-2000)}`);
	}
}
const get = async (path: string) => (await fetch(base + path)).json() as Promise<any>;
const post = async (path: string, body: unknown = {}) =>
	(await fetch(`${base}api/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json() as Promise<any>;
const ready = (name: string) => until(`${name} to play`, async () => {
	const s = await get('api/state');
	if (s.status === 'failed') throw new Error(s.message);
	return s.ready && s.playing?.name === name && s;
});

before(async () => {
	writeFileSync(join(data, 'server.json'), JSON.stringify({ code: 'testcode' }));
	mock = spawn('node', [join(root, 'tools/mock-server.mjs'), '8793', join(root, 'build/mock-media')]);
	mock.stdout!.on('data', (d) => (mockLog += d));
	server = spawn('node', [join(root, 'dist-server/server.mjs')], { env: { ...process.env, IPERTV_DATA_DIR: data, IPERTV_TMP_DIR: data, IPERTV_PORT: '8794' } });
	for (const out of [server.stdout!, server.stderr!]) out.on('data', (d) => (serverLog += d));
	await until('the mock provider', async () => (await fetch(`${provider}/ready`)).ok);
	await until('the server', async () => serverLog.includes('IPerTV is on'));
});
after(async () => {
	server.kill();
	await new Promise((resolve) => server.on('exit', resolve));
	mock.kill();
	rmSync(data, { recursive: true, force: true });
});

test('a portal: known by its MAC address, a new address each time a channel opens', async () => {
	const url = `${provider}/stalker_portal/c/`;
	assert.match((await post('sources/add', { kind: 'portal', url, mac: '00:1A' })).error, /MAC address/);
	assert.match((await post('sources/add', { kind: 'portal', url, mac: '00:1A:79:00:00:02' })).error, /Unknown device/);
	assert.match((await post('sources/add', { kind: 'portal', url: `${provider}/c/nothing`, mac: '001a79000001' })).error, /404/);
	const added = await post('sources/add', { kind: 'portal', url, mac: '001a79000001', name: 'Mock portal' });
	assert.equal(added.counts.live, 33);
	const source = added.sources.find((s: any) => s.name === 'Mock portal');
	assert.equal(source.limit, 1);
	const channel = async (name: string) => (await get(`api/items?section=live&source=${source.id}&search=${encodeURIComponent(name)}`)).items.find((i: any) => i.name === name);
	const one = await until('the portal guide', async () => { const c = await channel('Portal One'); return c.now && c; });
	assert.deepEqual([one.group, one.now.title], ['Portal News', 'Portal now 1']);
	const hevc = await channel('Portal HEVC');
	assert.equal((await get(`api/details?id=${hevc.id}`)).schedule[0].title, 'Portal now 2');

	await post('play', { id: one.id });
	await ready('Portal One');
	await post('play', { id: hevc.id }); // opened twice: the second time to convert it
	await ready('Portal HEVC');
	// Another box with this address ended the session.
	await fetch(`${provider}/stalker_portal/server/load.php?type=stb&action=handshake`, { headers: { 'User-Agent': 'MAG200' } });
	await post('play', { id: one.id });
	await ready('Portal One');
	await post('play', { id: (await channel('Portal Gone')).id });
	await until('the failure', async () => { const s = await get('api/state'); return s.status === 'failed' && /gave no stream/.test(s.message); });
	await post('stop');
	const shown = JSON.stringify([await get('api/state'), await get(`api/items?section=live&source=${source.id}`)]);
	assert.ok(!/001A79|00:1A|localhost|play_token/i.test(shown + serverLog), 'the MAC address or a stream is shown');
	assert.ok(!mockLog.includes('TOO MANY'), mockLog.match(/TOO MANY.*/)?.[0]);
});
