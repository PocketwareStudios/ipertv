import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseM3U, splitHeaders } from '../src/lib/m3u.ts';
import { attempts, candidates, externalUrl, resumeAt } from '../src/lib/playback.ts';
import { addressIn, macAddress, portalRoot, scripts, toChannels } from '../src/lib/portal.ts';
import { decodeBase64, serverUrl, toDetails, toItems, utf8 } from '../src/lib/xtream.ts';
import { duration, shorten } from '../src/lib/format.ts';
import { chooseGuides, countriesOf } from '../src/lib/guides.ts';
import type { Item, Source } from '../src/lib/types.ts';

test('m3u: attributes, commas, groups, options and guide', () => {
	const { live, movies, epgUrls } = parseM3U(
		[
			'\uFEFF#EXTM3U x-tvg-url="http://a/g.xml.gz,file:///etc/passwd, http://b/g.xml"',
			'#EXTINF:-1 tvg-id="one.fr" tvg-logo="http://a/1.png" group-title="News, World",One, the channel',
			'#EXTVLCOPT:http-user-agent=Agent/1.0',
			'#EXTVLCOPT:http-referrer=http://ref/',
			'http://a/1.m3u8',
			'#EXTINF:-1,Two',
			'#EXTGRP:Sport',
			'http://a/2.m3u8|User-Agent=My%20Agent&Referer=http://r/',
			'#EXTINF:-1 group-title="Films",A film',
			'http://a/film.mkv',
			'#EXTINF:-1,Again',
			'http://a/1.m3u8',
			'not a url'
		].join('\r\n')
	);
	assert.deepEqual(epgUrls, ['http://a/g.xml.gz', 'http://b/g.xml']);
	assert.equal(live.length, 3);
	assert.deepEqual(
		{ name: live[0].name, group: live[0].group, epgId: live[0].epgId, ua: live[0].userAgent, ref: live[0].referrer },
		{ name: 'One, the channel', group: 'News, World', epgId: 'one.fr', ua: 'Agent/1.0', ref: 'http://ref/' }
	);
	assert.deepEqual([live[1].group, live[1].url, live[1].userAgent], ['Sport', 'http://a/2.m3u8', 'My Agent']);
	assert.equal(live[2].group, 'Ungrouped');
	assert.equal(new Set(live.map((c) => c.id)).size, 3);
	assert.deepEqual([movies[0].name, movies[0].kind], ['A film', 'movie']);
});

test('guides: at most five, for the countries of the channels', () => {
	const at = (...names: string[]) => names.map((n) => `http://gz.example.ca/epg/epg_ripper_${n}.xml.gz`);
	const count = (o: Record<string, number>) => new Map(Object.entries(o));
	const many = at('AL1', 'ALL_SOURCES1', 'RAKUTEN_FR1', 'CA1', 'DE1', 'FR1', 'UK1', 'US1', 'US_LOCALS2');
	assert.deepEqual(chooseGuides(at('DE1', 'ALL1'), count({ ca: 3 })), at('DE1', 'ALL1'));
	assert.deepEqual(chooseGuides(many, count({ ca: 3 })), at('CA1'));
	assert.deepEqual(chooseGuides(many, count({ uk: 1, fr: 9 })), at('FR1', 'UK1', 'RAKUTEN_FR1'));
	assert.deepEqual(chooseGuides(many, count({ us: 5, ca: 4, fr: 3, uk: 2, de: 1, al: 1 })), at('US1', 'CA1', 'FR1', 'UK1', 'DE1'));
	assert.deepEqual(chooseGuides(many, count({})), at('AL1', 'RAKUTEN_FR1', 'CA1', 'DE1', 'FR1'));
	assert.deepEqual(countriesOf(undefined, 'CBCTDT.ca@SD'), ['ca']);
	assert.deepEqual(countriesOf('GB;FR', 'x.us'), ['uk', 'fr']);
	assert.deepEqual(countriesOf('', 'no-country'), []);
});

test('m3u: rejects something else, keeps odd header values', () => {
	assert.throws(() => parseM3U('<html>Not found</html>'), /not an M3U/);
	assert.equal(splitHeaders('http://a|User-Agent=100%').userAgent, '100%');
});

test('m3u: a large playlist parses quickly', () => {
	const lines = ['#EXTM3U'];
	for (let i = 0; i < 50_000; i++) lines.push(`#EXTINF:-1 tvg-id="c${i}" group-title="G${i % 90}",Channel ${i}`, `http://a/${i}`);
	const start = performance.now();
	assert.equal(parseM3U(lines.join('\n')).live.length, 50_000);
	assert.ok(performance.now() - start < 3000);
});

const source: Source = { id: 's', kind: 'xtream', name: 'S', url: 'http://h:80/', username: 'me@x', password: 'p/w' };
const channel: Item = { id: 'live:7', kind: 'live', name: 'C', group: '', streamId: '7' };

test('xtream: addresses', async () => {
	assert.equal(serverUrl(' h.tv:8080/player_api.php?username=a&password=b '), 'http://h.tv:8080');
	assert.deepEqual(candidates(source, channel), ['http://h:80/live/me%40x/p%2Fw/7.m3u8', 'http://h:80/live/me%40x/p%2Fw/7.ts']);
	assert.equal(await externalUrl(source, { ...channel, kind: 'episode', ext: 'mkv' }), 'http://h:80/series/me%40x/p%2Fw/7.mkv');
});

test('playlist links to an Xtream server try HLS first; others are left alone', () => {
	const m3u: Source = { ...source, kind: 'm3u-url' };
	const at = (url: string) => candidates(m3u, { ...channel, streamId: undefined, url });
	assert.deepEqual(at('http://h:80/u/p/12.ts'), ['http://h:80/live/u/p/12.m3u8', 'http://h:80/u/p/12.ts']);
	assert.deepEqual(at('http://h/a/b/index.m3u8'), ['http://h/a/b/index.m3u8']);
});

test('engines: Apple\'s player where it can, VLC for the rest and as a fallback', () => {
	const how = (s: Source, i: Item) => attempts(s, i).map((a) => `${a.engine} ${a.url.split('/').pop()}`);
	assert.deepEqual(how(source, channel), ['system 7.m3u8', 'vlc 7.ts']);
	assert.deepEqual(how(source, { ...channel, kind: 'movie', ext: 'mkv' }), ['vlc 7.mkv']);
	assert.deepEqual(how(source, { ...channel, kind: 'movie', ext: 'mp4' }), ['system 7.mp4', 'vlc 7.mp4']);
	const m3u = (url: string) => how({ ...source, kind: 'm3u-url' }, { ...channel, streamId: undefined, url });
	assert.deepEqual(m3u('http://h/a.m3u8?token=1'), ['system a.m3u8?token=1', 'vlc a.m3u8?token=1']);
	assert.deepEqual(m3u('http://h/watch?f=x.mp4'), ['vlc watch?f=x.mp4']);
	assert.deepEqual(m3u('rtsp://h/cam.mp4'), ['vlc cam.mp4']);
	assert.deepEqual(attempts({ ...source, kind: 'm3u-url' }, { ...channel }), []);
	// Shared with other devices: only VLC can.
	assert.deepEqual(attempts(source, channel, true).map((a) => `${a.engine} ${a.url.split('/').pop()}`), ['vlc 7.m3u8', 'vlc 7.ts']);
});

test('xtream: tolerates loose types', () => {
	const items = toItems([{ stream_id: 5, name: 'A', category_id: 2, rating: '0' }, null, { name: 'no id' }], new Map([['2', 'News']]), 'live');
	assert.equal(items.length, 1);
	assert.deepEqual([items[0].group, items[0].rating], ['News', undefined]);
	assert.deepEqual(toItems(null, new Map(), 'movie'), []);
	const show: Item = { id: 'series:1', kind: 'series', name: 'Show', group: '', streamId: '1' };
	const details = toDetails(
		{ info: { plot: 'P', releaseDate: '2019-02-01' }, episodes: { '10': [{ id: 3, season: 10, title: 'Z' }], '2': [{ id: '1', season: 2, episode_num: 1, title: 'X', info: [] }] } },
		show
	);
	assert.deepEqual(details.seasons.map((s) => s.name), ['Season 2', 'Season 10']);
	assert.equal(details.seasons[0].episodes[0].name, '1. X');
	assert.deepEqual(details.facts, ['2019']);
	assert.deepEqual(toDetails({ info: [], episodes: [[{ id: 1 }]] }, show).seasons.length, 1);
	assert.deepEqual(toDetails(null, show), { plot: undefined, facts: [], seasons: [] });
});

test('text decoding', () => {
	const sample = 'Émission 📺 дом';
	assert.equal(utf8(new TextEncoder().encode(sample)), sample);
	assert.equal(utf8(Uint8Array.from([0x61, 0xe9, 0x62])), 'a\uFFFDb');
	assert.equal(decodeBase64(Buffer.from(sample).toString('base64')), sample);
	assert.equal(decodeBase64('Plain, text!'), 'Plain, text!');
});

test('resume and labels', () => {
	assert.deepEqual([resumeAt(10, 100), resumeAt(50, 100), resumeAt(99, 100)], [0, 50, 0]);
	assert.deepEqual([duration(65), duration(3700)], ['1:05', '1:01:40']);
	assert.equal(shorten('abcdef', 4), 'abc…');
});

test('portal: addresses, MAC addresses and channels', () => {
	for (const mac of ['00:1a:79:aa:bb:0c', ' 001A79AABB0C', '00-1A-79-AA-BB-0C']) assert.equal(macAddress(mac), '00:1A:79:AA:BB:0C');
	for (const mac of ['', '00:1A:79', '00:1A:79:AA:BB:0G']) assert.equal(macAddress(mac), undefined);
	for (const url of ['h:80/c/', 'http://h:80/c/index.html', 'http://h:80', 'http://h:80/portal.php?x=1']) assert.equal(portalRoot(url), 'http://h:80');
	assert.equal(portalRoot('http://h/stalker_portal/server/load.php'), 'http://h/stalker_portal');
	assert.equal(scripts('http://h/stalker_portal/c/')[0], 'http://h/stalker_portal/server/load.php');
	assert.equal(scripts('http://h/c/')[0], 'http://h/portal.php');
	assert.deepEqual(scripts('h/x/portal.php'), ['http://h/x/portal.php']);
	assert.equal(addressIn('ffmpeg http://h/1?play_token=a'), 'http://h/1?play_token=a');
	assert.equal(addressIn('file:///etc/passwd'), undefined);
	const raw = [{ id: 5, name: 'Five', cmd: 'ffmpeg http://localhost/ch/5_', tv_genre_id: 2, logo: '5.png' }, { id: 6, name: 'No stream' }, null];
	assert.deepEqual(toChannels(raw, new Map([['2', 'News']]), 'http://h').map((c) => [c.id, c.group, c.logo]), [['live:5', 'News', 'http://h/misc/logos/320/5.png']]);
});
