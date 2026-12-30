import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { readInput, reason } from '../server/src/ffmpeg.ts';
import { Guide, unescapeXML, xmltvDate } from '../server/src/guide.ts';
import { isPrivate } from '../server/src/http.ts';
import { Segments } from '../server/src/segments.ts';

test('guide: dates', () => {
	assert.equal(xmltvDate('20261225143000 +0100'), Date.UTC(2026, 11, 25, 13, 30));
	assert.equal(xmltvDate('20261225143000-0530'), Date.UTC(2026, 11, 25, 20, 0));
	assert.equal(xmltvDate('202612251430'), Date.UTC(2026, 11, 25, 14, 30));
	assert.ok(Number.isNaN(xmltvDate('soon')));
	assert.equal(unescapeXML(' A &amp; B &#233;&#xE9; <![CDATA[<b> &amp;]]> &odd; '), 'A & B éé <b> &amp; &odd;');
});

test('guide: zipped or not, in any pieces, by id or by name', async () => {
	const stamp = (h: number) => new Date(Date.now() + h * 3600_000).toISOString().replace(/[-:T]/g, '').slice(0, 14) + ' +0000';
	const programme = (channel: string, from: number, to: number, title: string) => `<programme start="${stamp(from)}" stop='${stamp(to)}' channel="${channel}">\n<title lang="fr">${title}</title><desc/></programme>`;
	const xml = `<?xml version="1.0" encoding="UTF-8"?><tv><channel id="One.ca"><display-name>Télé Un HD</display-name></channel>${programme('One.ca', 1, 2, 'Après')}${programme('one.ca', -1, 1, 'Now &amp; here')}${programme('one.ca', -30, -29, 'Old')}${programme('one.ca', 100, 101, 'Far')}</tv>`;
	for (const bytes of [Buffer.from(xml), gzipSync(xml)]) {
		const guide = new Guide();
		await guide.read(Readable.from(Array.from({ length: Math.ceil(bytes.length / 7) }, (_, i) => bytes.subarray(i * 7, i * 7 + 7))));
		guide.finish();
		assert.deepEqual(guide.upcoming({ epgId: 'ONE.CA', name: '' }).map((p) => p.title), ['Now & here', 'Après']);
		assert.equal(guide.upcoming({ name: 'CA: télé un  hd' }).length, 2);
		assert.equal(guide.upcoming({ name: 'other' }).length, 0);
	}
});

test('segments: the list goes on from one channel to the next', () => {
	const s = new Segments();
	assert.equal(s.playlist, undefined);
	const add = (n: number, first = false) => s.add(Buffer.from([n]), 2, first);
	add(0, true);
	add(1);
	s.replace();
	assert.equal(s.buffered, 0);
	assert.ok(s.playlist!.includes('\n1.ts')); // until the next channel is there
	add(2, true);
	assert.deepEqual(s.playlist!.match(/\d+\.ts/g), ['2.ts']);
	assert.ok(s.playlist!.includes('#EXT-X-DISCONTINUITY\n'));
	for (let n = 3; n < 20; n++) add(n);
	assert.deepEqual(s.playlist!.match(/\d+(?=\.ts)/g), ['14', '15', '16', '17', '18', '19']);
	assert.ok(s.playlist!.includes('#EXT-X-DISCONTINUITY-SEQUENCE:1\n'));
	assert.equal(s.get(3), undefined);
	assert.deepEqual(s.get(10), Buffer.from([10]));
});

test('ffmpeg: what it says of a stream', () => {
	const log = `Input #0, matroska,webm, from 'x':
  Duration: 01:30:05.50, start: 0.000000, bitrate: 1 kb/s
  Stream #0:0[0x100]: Video: h264 (High), yuv420p(tv, bt709), 640x360, 25 fps
  Stream #0:1(und): Video: hevc (Main 10), yuv420p10le(tv), 3840x2160 [SAR 1:1 DAR 16:9], 50 fps
  Stream #0:2(eng): Audio: ac3, 48000 Hz, 5.1(side), fltp, 384 kb/s (default)
  Stream #0:3[0x103](fra): Audio: aac (LC), 48000 Hz, stereo, fltp
`;
	assert.equal(readInput(log), undefined); // not all said yet
	assert.deepEqual(readInput(`${log}Stream mapping:\n`), {
		duration: 5405.5,
		video: { index: 1, codec: 'hevc', playable: false },
		audio: [{ index: 2, name: 'English · 5.1' }, { index: 3, name: 'French · stereo' }]
	});
	// The same channel in two qualities.
	const variants = [360, 720].map((h, i) => `  Program ${i}
    Metadata:
  Stream #0:${i * 4}: Video: h264 (High), yuv420p, ${h * 2}x${h}
  Stream #0:${i * 4 + 1}(fre): Audio: aac (LC), 48000 Hz, stereo, fltp
  Stream #0:${i * 4 + 2}(fra): Audio: aac (LC), 48000 Hz, stereo, fltp
  Stream #0:${i * 4 + 3}(fra): Audio: aac (LC), 48000 Hz, stereo, fltp (visual impaired)
`);
	assert.deepEqual(readInput(`${variants.join('')}Output #0`)?.audio, [{ index: 5, name: 'French · stereo' }, { index: 7, name: 'French · described · stereo' }]);
	assert.equal(readInput('  Stream #0:0: Video: h264 (High 10), yuv420p10le, 1920x1080\nOutput #0')?.video?.playable, false);
	assert.ok(!reason('Error opening input file http://h/user/secret/1.ts.\nServer returned 403 Forbidden').includes('secret'));
});

test('only the home network', () => {
	for (const ip of ['127.0.0.1', '::ffff:192.168.1.9', '10.0.0.4', '172.31.0.1', '::1', 'fe80::1', 'fd00::2']) assert.ok(isPrivate(ip), ip);
	for (const ip of ['8.8.8.8', '172.32.0.1', '::ffff:1.2.3.4', '2001:db8::1', '', '192.169.0.1']) assert.ok(!isPrivate(ip), ip);
});
