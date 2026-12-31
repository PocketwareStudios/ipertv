// The server's page in a real browser: a channel keeps playing, from one start.
// Needs Chrome or Chromium (CHROME=/path/to/it when it's somewhere else); skipped without.
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

const root = join(import.meta.dirname, '..');
const mockPort = 8797;
const port = 8798;
const WATCH = 12_000; // the page asks for the state every 2.5 seconds

const chrome = process.env.CHROME ?? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium'].find(existsSync)
	?? ['google-chrome', 'chromium', 'chromium-browser'].find((name) => !spawnSync(name, ['--version']).error);

const data = mkdtempSync(join(tmpdir(), 'ipertv-page-'));
const children: ChildProcess[] = [];
after(async () => {
	await Promise.all(children.map((child) => child.exitCode === null && !child.signalCode && new Promise((resolve) => { child.on('exit', resolve); child.kill(); })));
	rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until<T>(what: string, check: () => T | Promise<T>, ms = 30_000): Promise<NonNullable<T>> {
	for (const end = Date.now() + ms; ; await sleep(150)) {
		const value = await Promise.resolve().then(check).catch(() => undefined);
		if (value) return value;
		if (Date.now() > end) throw new Error(`timed out: ${what}`);
	}
}

/** Opens a page, and gives what runs an expression in it. */
async function open(url: string, first: string) {
	const profile = join(data, 'profile');
	children.push(spawn(chrome!, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--mute-audio', '--no-first-run', '--autoplay-policy=no-user-gesture-required', 'about:blank'], { stdio: 'ignore' }));
	const debug = await until('the browser', () => readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]);
	const target = await until('its page', async () => ((await (await fetch(`http://127.0.0.1:${debug}/json`)).json()) as any[]).find((t) => t.type === 'page'));
	const socket = new WebSocket(target.webSocketDebuggerUrl);
	await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
	const answers = new Map<number, (message: any) => void>();
	socket.onmessage = ({ data }) => { const message = JSON.parse(String(data)); answers.get(message.id)?.(message); };
	let id = 0;
	const send = (method: string, params: object) => new Promise<any>((resolve) => {
		answers.set(++id, resolve);
		socket.send(JSON.stringify({ id, method, params }));
	});
	await send('Page.enable', {});
	await send('Page.addScriptToEvaluateOnNewDocument', { source: first });
	await send('Page.navigate', { url });
	return async (expression: string) => (await send('Runtime.evaluate', { expression, returnByValue: true, userGesture: true })).result?.result?.value;
}

/** Runs in the page before its own code: counts the player's starts and its jumps back. */
const recorder = `
	window.seen = { starts: 0, back: [], states: 0, time: 0 };
	document.addEventListener('loadstart', () => seen.starts++, true);
	document.addEventListener('timeupdate', ({ target }) => {
		if (target.currentTime < seen.time - 0.1) seen.back.push(seen.time.toFixed(1) + ' to ' + target.currentTime.toFixed(1));
		seen.time = target.currentTime;
	}, true);
	const ask = window.fetch;
	window.fetch = (...args) => { if (String(args[0]?.url ?? args[0]).includes('api/state')) seen.states++; return ask(...args); };
`;

test('a channel plays from one start, without going back', { skip: !chrome && 'no Chrome or Chromium' }, async () => {
	const env = { ...process.env, IPERTV_DATA_DIR: data, IPERTV_TMP_DIR: data, IPERTV_PORT: String(port) };
	children.push(spawn('node', [join(root, 'tools/mock-server.mjs'), String(mockPort), join(root, 'build/mock-media')], { stdio: 'ignore' }));
	await until('the mock provider', async () => (await fetch(`http://127.0.0.1:${mockPort}/ready`)).ok, 120_000);
	const server = spawn('node', [join(root, 'dist-server/server.mjs')], { env });
	children.push(server);
	let log = '';
	server.stdout.on('data', (d) => (log += d));
	server.stderr.on('data', (d) => (log += d));
	await until('the server', () => log.includes('IPerTV is on'));
	const address = spawnSync('node', [join(root, 'dist-server/server.mjs'), 'address'], { env, encoding: 'utf8' }).stdout;
	const base = address.split('\n')[0].replace(/\/\/[^:]+/, '//127.0.0.1');
	const added = await fetch(`${base}api/sources/add`, {
		method: 'POST', headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ kind: 'm3u-url', url: `http://127.0.0.1:${mockPort}/playlist.m3u`, name: 'Mock' })
	});
	assert.ok(added.ok);

	const page = await open(base, recorder);
	// The second one has ads, with a break every 12 seconds.
	for (const name of ['Raw TS', 'Breaks']) {
		const button = `[...document.querySelectorAll('button')].find((b) => b.textContent.includes('${name}'))`;
		await until('the list', () => page(`!!${button}`));
		await page(`${button}.click()`);
		await until('the channel', async () => { const s = (await (await fetch(`${base}api/state`)).json()) as any; return s.others.some((o: any) => o.item.name === name); });
		await until('the picture', () => page(`!document.querySelector('.over') && document.querySelector('video').currentTime > 0.5`));
		await sleep(1000);

		await page('seen.back = []');
		const from = await page('({ ...seen })');
		await sleep(WATCH);
		const to = await page('({ ...seen })');
		assert.ok(to.states - from.states >= 3, `only ${to.states - from.states} states: too few to tell`);
		if (name === 'Raw TS') assert.equal(to.starts, 1, `the player started ${to.starts} times`);
		assert.equal(to.starts, from.starts, `${name}: the player started again`);
		assert.deepEqual(to.back, [], `${name} went back`);
		assert.ok(to.time - from.time > WATCH / 1000 / 2, `${name}: ${(to.time - from.time).toFixed(1)} s played in ${WATCH / 1000} s`);
	}
});
