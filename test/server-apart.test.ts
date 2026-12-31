// Channels that send their sound apart, with ads: the lists are read right, and nothing is lost or played twice.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { readMain, readPieces } from '../server/src/apart.ts';
import { inspect } from '../server/src/ffmpeg.ts';
import { hasSound } from '../server/src/segments.ts';
import { Streamer } from '../server/src/streamer.ts';

const root = join(import.meta.dirname, '..');
const port = 8799;
const provider = `http://127.0.0.1:${port}`;
const mock = spawn('node', [join(root, 'tools/mock-server.mjs'), String(port), join(root, 'build/mock-media')], { stdio: ['ignore', 'pipe', 'inherit'] });
let log = '';
mock.stdout.on('data', (d) => (log += d));
after(() => mock.kill());
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('the main list: the best picture, and its own sounds', () => {
	const main = readMain(
		`#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="low",NAME="x",URI="low.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="hi",NAME="a, b",URI="en/hi.m3u8?a=1"
#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="hi",URI="text.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=100,AUDIO="low"
1.m3u8
#EXT-X-STREAM-INF:AVERAGE-BANDWIDTH=50,BANDWIDTH=900,CODECS="avc1,mp4a",AUDIO="hi"
v(1)/2.m3u8`, 'https://a.b/c/main.m3u8');
	assert.equal(main?.video, 'https://a.b/c/v(1)/2.m3u8');
	assert.deepEqual(main?.sounds.map((s) => s.url), ['https://a.b/c/en/hi.m3u8?a=1']);
	const together = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\n1.m3u8';
	assert.equal(readMain(together, 'https://a.b/'), undefined);
	assert.equal(readMain('#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",URI="file:///etc/passwd"\n#EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO="a"\n1.m3u8', 'https://a.b/'), undefined);
});

test('the pieces: parts, clock and keys, going on from the ones before', () => {
	const list = (from: number, discontinuities: number, ...lines: string[]) => [`#EXTM3U`, `#EXT-X-MEDIA-SEQUENCE:${from}`, `#EXT-X-DISCONTINUITY-SEQUENCE:${discontinuities}`, ...lines].join('\n');
	const first = readPieces(list(9, 4, '#EXT-X-PROGRAM-DATE-TIME:1970-01-01T00:01:40Z', '#EXT-X-KEY:METHOD=AES-128,URI="k"', '#EXTINF:5,', '9.ts', '#EXTINF:3,', '10.ts', '#EXT-X-DISCONTINUITY', '#EXT-X-KEY:METHOD=NONE', '#EXTINF:5,', '11.ts'), 'http://a/b/');
	assert.deepEqual(first.map((p) => [p.number, p.part, p.time]), [[9, 4, 100], [10, 4, 105], [11, 5, 108]]);
	assert.deepEqual(first[1].lines, [`#EXT-X-KEY:METHOD=AES-128,URI="http://a/b/k",IV=0x${'a'.padStart(32, '0')}`, '#EXTINF:3,', 'http://a/b/10.ts']);
	// A provider that never counts its parts, and gives no clock.
	const more = readPieces(list(11, 0, '#EXTINF:5,', '11.ts', '#EXT-X-DISCONTINUITY', '#EXTINF:5,', '12.ts'), 'http://a/b/', first);
	assert.deepEqual(more.map((p) => [p.number, p.part, p.time]), [[12, 6, 113]]);
});

test('ads: every piece once, picture and sound, without a wait', async () => {
	for (let i = 0; i < 300 && !(await fetch(`${provider}/ready`).catch(() => undefined))?.ok; i++) await sleep(200);
	const streamer = new Streamer(await inspect());
	const segments: { duration: number; sound: boolean; afterBreak: boolean }[] = [];
	const add = streamer.segments.add.bind(streamer.segments);
	let began = 0;
	let total = 0;
	let least = Infinity;
	streamer.segments.add = (data, duration, afterBreak) => {
		began ||= Date.now();
		if (total) least = Math.min(least, total - (Date.now() - began) / 1000);
		total += duration;
		segments.push({ duration, sound: hasSound(data), afterBreak });
		add(data, duration, afterBreak);
	};
	try {
		void streamer.play({ id: 'breaks', urls: [`${provider}/breaks.m3u8`], live: true, position: 0 });
		await sleep(34_000); // two or three breaks
		assert.equal(streamer.status, 'playing', streamer.message);
	} finally {
		streamer.close();
	}
	for (const name of ['seg', 'sound']) {
		const asked = [...log.matchAll(new RegExp(`/media/${name}\\d+\\.ts\\?n=(\\d+)`, 'g'))].map((m) => Number(m[1]));
		assert.ok(asked.length >= 8, `${asked.length} pieces of ${name}`);
		assert.deepEqual(asked, asked.map((_, i) => asked[0] + i), `the pieces of ${name}`);
	}
	assert.ok(segments.filter((s) => s.afterBreak).length >= 2, 'no break');
	assert.ok(segments.every((s) => s.sound), 'without sound');
	assert.ok(least > 0, `${-least} s late`);
	const seconds = (Date.now() - began) / 1000;
	assert.ok(total > seconds - 1, `${total} s in ${seconds} s`);
});
