// The end-to-end self-test (./run.sh --self-test <dir>): uses the app's real controls against
// tools/mock-server.mjs. `__native.test` is svelte-appkit's driver (its js/src/selftest.ts lists the commands).
import { root as rendererRoot } from 'svelte-appkit';
import { callNative } from 'svelte-appkit/modules';
import { app, messageOf } from './lib/app.svelte.ts';
import { sharing } from './lib/native.ts';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const drive = <T = boolean>(command: string, arg: string | number = ''): T => globalThis.__native!.test!(command, arg) as T;
const tree = () => drive<string>('tree');

let log = '';

async function until(what: string, check: () => boolean, ms = 8000) {
	const end = Date.now() + ms;
	while (!check()) {
		if (Date.now() > end) throw new Error(`timed out: ${what}`);
		await sleep(50);
	}
}
const shows = (text: string, ms?: number) => until(`"${text}" on screen`, () => tree().includes(text), ms);

async function click(title: string) {
	await until(`button "${title}"`, () => drive('click', title));
	await sleep(60);
}
async function type(placeholder: string, text: string) {
	await until(`input "${placeholder}"`, () => drive('focus', placeholder));
	drive('type', text);
	await sleep(60);
}
/** Playing, with a frame of the video on screen. */
async function plays(engine: 'system' | 'vlc' = 'system') {
	await until(`playback with ${engine}`, () => app.playing?.state === 'playing' && app.playing.now?.engine === engine, 15000);
	for (let tries = 0; !(await callNative<boolean>('player', 'onScreen')); tries++) {
		if (tries > 60) throw new Error('it plays, but no video shows');
		await sleep(50);
	}
}
function expect(condition: unknown, what: string) {
	if (!condition) throw new Error(what);
}

const steps = (server: string): [string, () => Promise<void>][] => [
	['1-wrong-address', async () => {
		await shows('"Add a source"');
		await type('Playlist address (http://…)', `${server}/nothing.m3u`);
		await click('Add source');
		await shows('error 404');
		expect(app.sources.length === 0, 'a broken source was saved');
	}],
	['2-playlist', async () => {
		await type('Playlist address (http://…)', `${server}/playlist.m3u`);
		await type('Name (optional)', 'Mock playlist');
		await click('Add source');
		await shows('"Channel 1"');
		await shows('Page 1 of 24');
		expect(app.catalog?.live.length === 1200, 'not every channel was read');
		await shows('"On now & more 1"'); // from the zipped XMLTV guide
		expect(app.catalog?.epgUrls.length === 1, 'more guides than needed'); // of the 7 it declares
		await shows('loaded 120×180'); // logos
	}],
	['3-search', async () => {
		await type('Search Live TV', 'channel 77');
		await until('only matches', () => !tree().includes('"Channel 1"') && tree().includes('"Channel 77"'));
		await type('Search Live TV', '');
		await shows('"Channel 1"');
		await click('Next');
		await shows('"Channel 51"');
		await click('Previous');
		await shows('"Channel 1"');
	}],
	['4-live', async () => {
		await click('Channel 1');
		await plays();
		await shows('Now ·');
		await shows('"Show 1 & more 1"');
		expect(app.history[0]?.item.name === 'Channel 1', 'not in the history');
	}],
	['5-row-click', async () => {
		// A real mouse click on the row's text, not on its button.
		expect(await callNative<boolean>('testclicks', 'click', 'On now & more 4'), 'no row to click');
		await until('the row to open', () => app.selected?.item.name === 'Channel 4');
		await plays();
	}],
	['6-larger', async () => {
		await click('Larger');
		await until('the list to go', () => !tree().includes('"Channel 7"'));
		await sleep(300);
		await plays();
		drive('snapshot', '6-larger-on');
		await click('Smaller');
		await shows('"Channel 7"');
		await plays();
	}],
	['7-broken-stream', async () => {
		await click('Broken');
		await shows("Can't play this stream", 25000);
	}],
	['7-raw-ts', async () => {
		await click('Raw TS'); // an address that doesn't say what it is
		await plays('vlc');
		await click('Broken');
		await shows("Can't play this stream", 25000);
	}],
	['8-favorite', async () => {
		await click('☆ Add to favorites');
		await click('Close');
		await click('Favorites');
		await shows('"Broken"');
		expect(app.favorites.length === 1, 'not one favorite');
	}],
	['9-xtream-refused', async () => {
		await click('Sources');
		await until('source kinds', () => pick('Xtream Codes', (o) => o === 'Xtream Codes'));
		await type('Server address (http://…)', `${server}/player_api.php?x=1`);
		await type('Username', 'demo');
		await type('Password', 'wrong');
		await click('Add source');
		await shows('refused this username');
	}],
	['10-xtream', async () => {
		await type('Password', 'demo');
		await type('Name (optional)', 'Mock Xtream');
		await click('Add source');
		await shows('"Xtream One"');
		await click('Xtream One');
		await plays();
		await shows('"On now & more 1"');
		await click('Xtream TS only'); // its HLS address answers 404
		await plays('vlc');
		// Quickly from one stream to the next: only the last one plays.
		await click('Xtream One');
		await click('Xtream TS only');
		await click('Xtream One');
		await plays('system');
		expect(app.selected?.item.name === 'Xtream One', 'another channel plays');
		await click('Close');
	}],
	['11-movie', async () => {
		await click('Movies');
		await click('Movie 1');
		await shows('A film about testing.');
		await shows('2024 · Drama');
		await click('Play');
		await plays();
	}],
	['11-mkv', async () => {
		await click('Movie 2');
		await click('Play');
		await plays('vlc');
		await until('its tracks', () => app.tracks?.audio.length === 2 && app.tracks.subtitles.length === 1);
		await click('Pause');
		await until('the pause', () => app.playing?.state === 'paused');
		await click('Resume');
		await until('playback again', () => app.playing?.state === 'playing');
		await until('the seek bar', () => seekTo(45));
		await until('the new position', () => app.time.position >= 44 && app.time.position < 55);
		await until('a subtitle menu', () => pick('No subtitles', (o) => o.startsWith('1. ')));
		await until('the subtitles', () => (app.tracks?.subtitleTrack ?? -1) >= 0, 4000);
		const second = app.tracks!.audio[1].id;
		pick('2. ', (o) => o.startsWith('2. '));
		await until('the second sound track', () => app.tracks?.audioTrack === second, 4000);
		drive('snapshot', '11-mkv-controls');
	}],
	['11-full-screen', async () => {
		await click('Full screen');
		await until('only the video', () => !tree().includes('"IPerTV"'));
		await sleep(1500); // macOS's animation
		await plays('vlc');
		drive('snapshot', '11-full-screen-on');
		await callNative('player', 'setFullScreen', false); // as with Esc: the page only hears about it
		await until('the window again', () => !app.fullScreen && tree().includes('"IPerTV"'));
		await sleep(700);
		await plays('vlc');
	}],
	['11-switch-engine', async () => {
		await click('Movie 1');
		await click('Play');
		await plays('system');
		await click('No sound or picture?');
		await plays('vlc');
	}],
	['12-resume', async () => {
		// As if 40 of its 90 seconds had been watched.
		await click('Close');
		app.history = app.history.map((h) => (h.item.name === 'Movie 1' ? { ...h, position: 40, duration: 90 } : h));
		await click('Movie 1');
		await click('Resume at 0:40');
		await plays();
		await until('a new position', () => (app.history[0]?.position ?? 0) > 40, 12000);
		expect(app.history[0].position! < 60, `resumed at ${app.history[0].position}`);
		await click('No sound or picture?'); // VLC goes on from the same place
		await plays('vlc');
		expect(app.time.position > 38 && app.time.position < 65, `VLC resumed at ${app.time.position}`);
		await click('Close');
	}],
	['13-series', async () => {
		await click('Series');
		await click('The Show');
		await click('1. Part 1');
		await plays();
		await sleep(1200);
		await click('2. Part 2'); // straight from one to the other: the first one's position is kept
		await plays();
		const first = app.history.find((h) => h.item.name === '1. Part 1');
		expect((first?.position ?? 0) > 0.5, `the first episode was left at ${first?.position}`);
		await click('Close');
		await click('Recent');
		await shows('The Show · Mock Xtream');
	}],
	['14-sharing', async () => {
		const get = async (path: string) => {
			const { page } = await sharing.status();
			// This Mac's own address: the test needs no network.
			return fetch(page!.replace(/\/\/[\d.]+/, '//127.0.0.1') + path);
		};
		const playlist = async () => ((await get('live.m3u8')).ok ? (await get('live.m3u8')).text() : '');
		/** The numbers of the segments since the last change of channel. */
		const latest = async () => (await playlist()).split('#EXT-X-DISCONTINUITY\n').at(-1)!.match(/\d+(?=\.ts)/g)?.map(Number) ?? [];
		const shares = async (title: string, after = -1) => {
			for (const end = Date.now() + 20000; ; await sleep(200)) {
				if (Date.now() > end) throw new Error(`${title} isn't shared:\n${await playlist()}`);
				const numbers = (await latest()).filter((n) => n > after);
				if (numbers.length < 2) continue;
				expect((await (await get('status')).json()).title === title, 'another title');
				const bytes = (await (await get(`${numbers.at(-1)}.ts`)).arrayBuffer()).byteLength;
				expect(bytes > 20000 && bytes % 188 === 0, `a segment of ${bytes} bytes`);
				return numbers.at(-1)!;
			}
		};
		await until('the first source', () => pick('Mock playlist', (o) => o === 'Mock playlist'));
		await shows('Page 1 of 24');
		await sleep(300);
		await click('Channel 1');
		await plays('system');
		await click('Sharing');
		await click('Start sharing');
		await plays('vlc'); // what was playing goes on, shared
		await shows('loaded 310×310'); // the QR code
		let last = await shares('Channel 1');
		await until('a device that watches', () => /"[1-9]\d* devices? (is|are) watching"/.test(tree()));
		expect((await (await get('')).text()).includes('<video'), 'no page');
		expect((await (await get('hls.js')).text()).length > 100000, 'no player for the page');
		const { page } = await sharing.status();
		const wrong = await fetch(page!.replace(/\/\/[\d.]+/, '//127.0.0.1').replace(/\w+\/$/, 'wrongcode/status'));
		expect(wrong.status === 404, 'it answers without the code');
		drive('snapshot', '14-sharing-on');
		await click('Live TV');
		await click('Raw TS');
		await plays('vlc');
		last = await shares('Raw TS', last);
		await click('HEVC'); // converted
		await until('the converted channel', () => app.selected?.item.name === 'HEVC' && app.playing?.state === 'playing', 20000);
		last = await shares('HEVC', last);
		// The controls still work on what's shared.
		await until('the second source', () => pick('Mock playlist', (o) => o === 'Mock Xtream'));
		await shows('"Xtream One"');
		await click('Movies');
		await click('Movie 2');
		await click('From the start');
		await plays('vlc');
		await until('its tracks', () => app.tracks?.audio.length === 2);
		await until('the seek bar', () => seekTo(45));
		await until('the new position', () => app.time.position >= 44 && app.time.position < 58);
		const second = app.tracks!.audio[1].id;
		pick('2. ', (o) => o.startsWith('2. '));
		await until('the second sound track', () => app.tracks?.audioTrack === second, 4000);
		await click('Pause');
		await until('the pause', () => app.playing?.state === 'paused');
		await click('Resume');
		await until('playback again', () => app.playing?.state === 'playing');
		await shares('Movie 2', last);
		await click('Sharing · on');
		await click('Stop sharing');
		await until('no more sharing', () => !app.sharing);
		const off = await fetch(page!.replace(/\/\/[\d.]+/, '//127.0.0.1')).then(() => 'answers', () => 'off');
		expect(off === 'off', 'it still answers');
		await plays('vlc'); // an MKV: still VLC
		await click('Close');
	}],
	['14-saved', async () => {
		await sleep(300);
		const saved = await callNative<string>('storage', 'read', 'sources');
		expect(JSON.parse(saved).length === 2, 'sources were not saved');
		expect(JSON.parse(await callNative<string>('storage', 'read', 'favorites')).length === 1, 'favorites were not saved');
		const outside = await callNative('storage', 'read', '../secret').then(() => 'read', (e) => e.code);
		expect(outside === 'bad-name', 'a file name can leave the folder');
	}],
	['14-portal', async () => {
		await click('Sources');
		await until('source kinds', () => pick('Xtream Codes', (o) => o.startsWith('Portal')) || pick('Playlist link', (o) => o.startsWith('Portal')));
		await type('Portal address (http://…)', `${server}/stalker_portal/c/`);
		await type('MAC address your provider has for you', '00:1A:79:00:00:02');
		await type('Name (optional)', 'Mock portal');
		drive('snapshot', '14-portal-form');
		await click('Add source');
		await shows('Unknown device');
		await type('MAC address your provider has for you', '001a79000001');
		await click('Add source');
		await click('Portal One');
		await plays('vlc');
		await shows('"Portal now 1"');
		await click('Portal 4'); // another address, for one use
		await plays('vlc');
		await click('Portal Gone');
		await shows('gave no stream');
		await click('Close');
		// The next launch starts with the sources it had.
		await app.remove(app.sources.find((s) => s.kind === 'portal')!);
		await app.open(app.sources.find((s) => s.name === 'Mock Xtream')!);
	}]
];

/** A second launch, on what the first one saved. */
const relaunchSteps: [string, () => Promise<void>][] = [
	['15-relaunch', async () => {
		await shows('"Xtream One"');
		await click('Favorites');
		await click('Broken');
		await click('Close');
		await click('Recent');
		await click('Movie 1');
		await shows('"Resume at 0:4');
		await click('Close');
	}],
	['16-remove', async () => {
		await click('Sources');
		await click('Remove…');
		await click('Remove with its favorites');
		await until('one source', () => app.sources.length === 1);
		expect(app.sources[0].name === 'Mock Xtream' && app.favorites.length === 0, 'the wrong things were removed');
		expect(app.history.every((h) => h.sourceId === app.sources[0].id), 'its history is still there');
	}]
];

/** Drags the seek bar: the slider whose end isn't 100, as the volume's is (the driver only finds the first one). */
function seekTo(value: number): boolean {
	const find = (node: any): any => (node.name === 'slider' && node.attrs.get('max') !== 100 ? node : node.children.map(find).find(Boolean));
	const slider = find(rendererRoot);
	if (!slider) return false;
	globalThis.__dispatch(slider.id, 'input', { value });
	globalThis.__dispatch(slider.id, 'change', { value });
	return true;
}

/** The driver only finds the first pop-up menu: this picks in the one with an option that starts with `having`. */
function pick(having: string, wanted: (option: string) => boolean): boolean {
	const find = (node: any): any =>
		node.name === 'select' && (node.attrs.get('options') as string[]).some((o) => o.startsWith(having)) ? node : node.children.map(find).find(Boolean);
	const select = find(rendererRoot);
	const value = (select?.attrs.get('options') as string[] | undefined)?.find(wanted);
	if (value) globalThis.__dispatch(select.id, 'change', { value });
	return !!value;
}

globalThis.__runSelfTest = async (options) => {
	let passed = true;
	await until('the app to start', () => app.ready);
	for (const [name, run] of app.sources.length ? relaunchSteps : steps(options?.server ?? '')) {
		const start = Date.now();
		try {
			await run();
			log += `ok   ${name} (${Date.now() - start} ms)\n`;
		} catch (error) {
			log += `FAIL ${name}: ${messageOf(error)}\n${tree()}\n`;
			passed = false;
		}
		await sleep(250);
		drive('snapshot', name);
		if (!passed) break; // each step builds on the one before
	}
	drive('finish', `${log}${passed ? 'PASS' : 'FAIL'}\n`);
};

declare global {
	var __runSelfTest: (options?: { server?: string }) => void;
}
