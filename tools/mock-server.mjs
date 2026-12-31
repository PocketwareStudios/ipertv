// A stand-in IPTV provider for the self-test and for trying the app by hand (needs ffmpeg):
//   node tools/mock-server.mjs [port] [media folder]     (--media instead of a port only makes the videos)
// Playlist: http://127.0.0.1:8791/playlist.m3u    Xtream Codes: http://127.0.0.1:8791, demo / demo
// Portal: http://127.0.0.1:8791/stalker_portal/c/, 00:1A:79:00:00:01
import { execFileSync } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { gzipSync } from 'node:zlib';

const port = Number(process.argv[2] ?? 8791);
const media = process.argv[3] ?? join(tmpdir(), 'ipertv-mock');
const base = `http://127.0.0.1:${port}`;

mkdirSync(media, { recursive: true });
const ffmpeg = (...args) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args], { cwd: media, stdio: 'inherit' });
// The files are kept from one run to the next: each is made when it's missing.
const missing = (name) => !existsSync(join(media, name));
if (missing('movie.mp4'))
	ffmpeg('-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=25:d=90', '-f', 'lavfi', '-i', 'sine=f=440:d=90',
		'-c:v', 'libx264', '-preset', 'ultrafast', '-g', '50', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', 'movie.mp4');
if (missing('live.m3u8')) ffmpeg('-i', 'movie.mp4', '-c', 'copy', '-f', 'hls', '-hls_time', '4', '-hls_list_size', '0', '-hls_segment_filename', 'seg%03d.ts', 'live.m3u8');
if (missing('raw.ts')) ffmpeg('-i', 'movie.mp4', '-c', 'copy', '-f', 'mpegts', 'raw.ts');
if (missing('movie.mkv')) {
	writeFileSync(join(media, 'subtitles.srt'), '1\n00:00:00,000 --> 00:01:30,000\nA subtitle\n');
	ffmpeg('-i', 'movie.mp4', '-i', 'subtitles.srt', '-map', '0:v', '-map', '0:a', '-map', '0:a', '-map', '1', '-c', 'copy', '-c:s', 'srt',
		'-metadata:s:a:0', 'language=eng', '-metadata:s:a:1', 'language=fra', '-disposition:s:0', '0', 'movie.mkv');
}
if (missing('late.ts')) // as channels that send the sound apart: it comes a few seconds after the picture
	ffmpeg('-i', 'movie.mp4', '-itsoffset', '5', '-i', 'movie.mp4', '-map', '0:v', '-map', '1:a', '-c', 'copy', '-f', 'mpegts', 'late.ts');
if (missing('sound.m3u8')) ffmpeg('-i', 'movie.mp4', '-map', '0:a', '-c', 'copy', '-f', 'hls', '-hls_time', '4', '-hls_list_size', '0', '-hls_segment_filename', 'sound%03d.ts', 'sound.m3u8');
if (missing('hevc.ts')) // bigger than HD, in a format browsers don't play
	ffmpeg('-f', 'lavfi', '-i', 'testsrc2=s=2560x1440:r=25:d=60', '-f', 'lavfi', '-i', 'sine=f=660:d=60',
		'-c:v', 'libx265', '-preset', 'ultrafast', '-x265-params', 'log-level=error:keyint=50', '-pix_fmt', 'yuv420p', '-c:a', 'ac3', '-f', 'mpegts', 'hevc.ts');
if (missing('poster.png')) ffmpeg('-f', 'lavfi', '-i', 'color=c=0x3366cc:s=120x180', '-frames:v', '1', 'poster.png');

if (process.argv[2] === '--media') process.exit();

const CHANNELS = 1200;
const GROUPS = ['News', 'Sport', 'Films'];
const channels = Array.from({ length: CHANNELS }, (_, i) => ({ n: i + 1, name: i === 1 ? 'Broken' : i === 2 ? 'Raw TS' : i === 5 ? 'HEVC' : i === 8 ? 'Late sound' : i === 10 ? 'Apart' : i === 12 ? 'Breaks' : `Channel ${i + 1}`, group: GROUPS[i % 3] }));

function guide() {
	const stamp = (ms) => new Date(ms).toISOString().replace(/[-:T]/g, '').slice(0, 14) + ' +0000';
	const hour = Math.floor(Date.now() / 3600e3) * 3600e3;
	let xml = '<?xml version="1.0" encoding="UTF-8"?><tv>';
	for (const c of channels.slice(0, 60)) xml += `<channel id="Ch${c.n}.tv"><display-name>${c.name}</display-name></channel>`;
	for (const c of channels.slice(0, 60)) {
		for (let h = -2; h < 20; h++) {
			xml += `<programme start="${stamp(hour + h * 3600e3)}" stop="${stamp(hour + (h + 1) * 3600e3)}" channel="Ch${c.n}.tv">` +
				`<title>${h === 0 ? 'On now' : `Show ${h}`} &amp; more ${c.n}</title><desc>About this show.</desc></programme>`;
		}
	}
	return gzipSync(xml + '</tv>');
}

const playlist = () =>
	// As big public playlists do: more guides than anyone needs. The channels' ids end in ".tv".
	[`#EXTM3U x-tvg-url="${['ALL_SOURCES1', 'CA1', 'DE1', 'FR1', 'TV1', 'UK1', 'US1'].map((n) => `${base}/guides/epg_${n}.xml.gz`).join(', ')}"`]
		.concat(channels.flatMap((c) => [
			`#EXTINF:-1 tvg-id="ch${c.n}.tv" tvg-logo="${base}/media/poster.png" group-title="${c.group}",${c.name}`,
			c.name === 'Broken' ? `${base}/nowhere.m3u8` : c.name === 'Raw TS' ? `${base}/raw` : c.name === 'HEVC' ? `${base}/hevc` : c.name === 'Late sound' ? `${base}/late` : c.name === 'Apart' ? `${base}/apart.m3u8` : c.name === 'Breaks' ? `${base}/breaks.m3u8` : `${base}/media/live.m3u8?c=${c.n}`
		])).join('\n');

function xtream(query) {
	if (query.get('username') !== 'demo' || query.get('password') !== 'demo') return { user_info: { auth: 0 } };
	switch (query.get('action')) {
		case null: return { user_info: { auth: 1, status: 'Active', max_connections: '2', active_cons: '0' }, server_info: {} };
		case 'get_live_categories': return [{ category_id: '1', category_name: 'Xtream News' }];
		case 'get_live_streams': return [{ stream_id: 1, name: 'Xtream One', category_id: '1', stream_icon: null, epg_channel_id: 'ch1.tv' }, { stream_id: 2, name: 'Xtream TS only', category_id: '1' }, { stream_id: 3, name: 'Xtream TS two', category_id: '1' }, { stream_id: 4, name: 'Xtream TS three', category_id: '1' }];
		case 'get_vod_categories': return [{ category_id: '5', category_name: 'Drama' }];
		case 'get_vod_streams':
			return Array.from({ length: 60 }, (_, i) => ({ stream_id: 100 + i, name: `Movie ${i + 1}`, category_id: 5, rating: '7.5', container_extension: i === 1 ? 'mkv' : 'mp4', stream_icon: `${base}/media/poster.png` }));
		case 'get_vod_info': return { info: { plot: 'A film about testing.', genre: 'Drama', releasedate: '2024-05-01', duration: '00:01:30' } };
		case 'get_series_categories': return [{ category_id: '9', category_name: 'Shows' }];
		case 'get_series': return [{ series_id: 7, name: 'The Show', category_id: '9', cover: `${base}/media/poster.png`, rating: 8 }];
		case 'get_series_info':
			return { info: { plot: 'A show about testing.' }, episodes: { 1: [1, 2].map((n) => ({ id: `${200 + n}`, episode_num: n, title: `Part ${n}`, season: 1, container_extension: 'mp4', info: [] })) } };
		default: return [];
	}
}

// ── A Stalker portal: a new handshake ends the session before, and an address works once ──
const box = { token: '', known: false, links: new Map(), made: 0 };
const portalChannels = ['Portal One', 'Portal HEVC', 'Portal Gone', ...Array.from({ length: 30 }, (_, i) => `Portal ${i + 4}`)]
	.map((name, i) => ({ id: `${i + 1}`, name, cmd: `ffmpeg http://localhost/ch/${i + 1}_`, tv_genre_id: i % 2 ? '2' : 1, logo: i ? '' : 'one.png', xmltv_id: '' }));
function portal(request, response, query) {
	const send = (js) => response.end(JSON.stringify({ js }));
	const mac = /mac=([^;]+)/.exec(request.headers.cookie ?? '')?.[1];
	if (!/MAG200/.test(request.headers['user-agent'])) return response.writeHead(403).end();
	const action = query.get('action');
	if (action === 'handshake') {
		Object.assign(box, { token: `T${++box.made}`, known: false });
		return send({ token: box.token });
	}
	if (request.headers.authorization !== `Bearer ${box.token}`) return response.end('Authorization failed.');
	if (action === 'get_profile') {
		box.known = decodeURIComponent(mac) === '00:1A:79:00:00:01';
		return send(box.known ? { id: 1, status: 0 } : { id: null, status: 1, msg: 'Unknown device' });
	}
	if (!box.known) return send([]);
	const programmes = (n) => [-1, 0, 1].map((h) => {
		const start = Math.floor(Date.now() / 3600e3 + h) * 3600;
		return { name: `${h ? 'Later' : 'Portal now'} ${n}`, descr: '', start_timestamp: `${start}`, stop_timestamp: start + 3600 };
	});
	switch (action) {
		case 'get_genres': return send([{ id: '*', title: 'All' }, { id: '1', title: 'Portal News' }, { id: '2', title: 'Portal Sport' }]);
		case 'get_all_channels': return send(false); // some portals don't have it
		case 'get_ordered_list': {
			const from = (Number(query.get('p')) - 1) * 14;
			return send({ total_items: `${portalChannels.length}`, max_page_items: 14, data: portalChannels.slice(from, from + 14) });
		}
		case 'get_epg_info': return send({ data: { 1: programmes(1) } });
		case 'get_short_epg': return send(programmes(query.get('ch_id')));
		case 'create_link': {
			const id = /\/ch\/(\d+)_$/.exec(query.get('cmd'))?.[1];
			if (id === '3') return send({ cmd: '', error: 'nothing_to_play' });
			const key = `${++box.made}`;
			box.links.set(key, id === '2' ? 'hevc.ts' : 'raw.ts');
			return send({ cmd: `ffmpeg ${base}/portal-stream?play_token=${key}` });
		}
		default: return send([]);
	}
}

function sendFile(request, response, name) {
	const file = join(media, basename(name));
	if (!existsSync(file)) return response.writeHead(404).end();
	const size = statSync(file).size;
	const type = { m3u8: 'application/vnd.apple.mpegurl', ts: 'video/mp2t', mp4: 'video/mp4', mkv: 'video/x-matroska', png: 'image/png' }[file.split('.').pop()];
	const range = /bytes=(\d+)-(\d*)/.exec(request.headers.range ?? '');
	const start = range ? Number(range[1]) : 0;
	if (start >= size) return response.writeHead(416, { 'Content-Range': `bytes */${size}` }).end();
	const end = range?.[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
	response.writeHead(range ? 206 : 200, {
		'Content-Type': type, 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes',
		...(range && { 'Content-Range': `bytes ${start}-${end}/${size}` })
	});
	if (request.method === 'HEAD') return response.end();
	createReadStream(file, { start, end }).on('error', () => response.destroy()).pipe(response);
}

/** A live MPEG-TS stream: no length, no seeking. Counts the open ones: the playlist allows one, the Xtream account two. */
let failures = 1;
const open = { playlist: 0, xtream: 0, portal: 0 };
function sendLive(response, file, account = 'playlist') {
	if (++open[account] > (account === 'xtream' ? 2 : 1)) console.log(`TOO MANY STREAMS: ${open[account]} of ${account}`);
	response.on('close', () => open[account]--);
	response.writeHead(200, { 'Content-Type': 'video/mp2t' });
	createReadStream(join(media, file)).on('error', () => response.destroy()).pipe(response);
}

/**
 * A channel with its sound apart and an ad every 12 seconds, at which both start new clocks: 4 s pieces, one more each
 * 4 s. The sound's numbers are one behind.
 */
const opened = Date.now();
function breaks(name) {
	const latest = 6 + Math.floor((Date.now() - opened) / 4000);
	const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:4', `#EXT-X-MEDIA-SEQUENCE:${latest - (name === 'sound' ? 5 : 4)}`, `#EXT-X-DISCONTINUITY-SEQUENCE:${Math.floor((latest - 4) / 3)}`];
	for (let n = latest - 4; n <= latest; n++) {
		if (n % 3 === 0 && n > latest - 4) lines.push('#EXT-X-DISCONTINUITY');
		// The film goes on, from 0 to 80 s; the ad is always the same.
		const piece = Math.floor(n / 3) % 2 ? n % 3 : 3 + (n % 15);
		lines.push(`#EXT-X-PROGRAM-DATE-TIME:${new Date(opened + (n - 6) * 4000).toISOString()}`, '#EXTINF:4,', `/media/${name}${String(piece).padStart(3, '0')}.ts?n=${n}`);
	}
	return lines.join('\n') + '\n';
}

createServer((request, response) => {
	const { pathname, searchParams } = new URL(request.url, base);
	console.log(request.method, pathname + (searchParams.has('n') ? `?n=${searchParams.get('n')}` : ''), searchParams.get('action') ?? '');
	if (pathname === '/ready') return response.end('ok');
	if (pathname === '/playlist.m3u') return response.end(playlist());
	if (pathname === '/guides/epg_TV1.xml.gz' || pathname === '/xmltv.php') return response.end(guide());
	if (pathname === '/player_api.php') return response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(xtream(searchParams)));
	if (pathname === '/stalker_portal/server/load.php') return portal(request, response, searchParams);
	if (pathname === '/portal-stream') {
		const file = box.links.get(searchParams.get('play_token'));
		box.links.delete(searchParams.get('play_token'));
		return file && /MAG200/.test(request.headers['user-agent']) ? sendLive(response, file, 'portal') : response.writeHead(403).end();
	}
	if (pathname === '/raw') return sendLive(response, 'raw.ts');
	if (/^\/live\/demo\/demo\/\d+\.ts$/.test(pathname)) return sendLive(response, 'raw.ts', 'xtream');
	if (pathname === '/apart.m3u8')
		return response.end('#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="One",DEFAULT=YES,URI="/media/sound.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=900000,AUDIO="a"\n/picture.m3u8\n');
	if (pathname === '/breaks.m3u8')
		return response.end('#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="One",DEFAULT=YES,URI="/breaks-sound.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=900000,AUDIO="a"\n/breaks-seg.m3u8\n');
	if (/^\/breaks-(seg|sound)\.m3u8$/.test(pathname)) return response.end(breaks(pathname.slice(8, -5)));
	if (pathname === '/picture.m3u8') return failures-- > 0 ? response.writeHead(503).end() : response.writeHead(302, { Location: '/media/live.m3u8' }).end();
	if (pathname === '/late') return sendLive(response, 'late.ts');
	if (pathname === '/hevc') return sendLive(response, 'hevc.ts');
	if (/^\/live\/demo\/demo\/[234]\.m3u8$/.test(pathname)) return response.writeHead(404).end();
	if (/^\/live\/demo\/demo\/\d+\.m3u8$/.test(pathname)) return response.writeHead(302, { Location: '/media/live.m3u8' }).end();
	if (pathname === '/movie/demo/demo/101.mkv') return sendFile(request, response, 'movie.mkv');
	if (/^\/(movie|series)\/demo\/demo\/\d+\.mp4$/.test(pathname)) return sendFile(request, response, 'movie.mp4');
	if (pathname.startsWith('/media/')) return sendFile(request, response, pathname);
	response.writeHead(404).end();
}).listen(port, '127.0.0.1', () => console.log(`mock provider on ${base}`));
