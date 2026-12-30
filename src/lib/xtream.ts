// Client for the Xtream Codes API (player_api.php). Panels disagree on types (numbers as strings,
// `[]` for an empty object, null lists), so every field is read defensively.
import type { Catalog, Details, Item, Programme, Source } from './types.ts';

type Raw = Record<string, any>;

const list = (value: unknown): Raw[] => (Array.isArray(value) ? value.filter((v) => v && typeof v === 'object') : []);
const object = (value: unknown): Raw => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
const text = (value: unknown): string => (value == null ? '' : String(value).trim());

/** The server's address, from whatever was pasted (often a full player_api.php or get.php link). */
export function serverUrl(input: string): string {
	let url = input.trim();
	if (!/^https?:\/\//i.test(url)) url = `http://${url}`;
	return url.replace(/[?#].*$/, '').replace(/\/(player_api|get|xmltv)\.php$/i, '').replace(/\/+$/, '');
}

const credentials = (s: Source) => `username=${encodeURIComponent(s.username ?? '')}&password=${encodeURIComponent(s.password ?? '')}`;
const path = (s: Source) => `${encodeURIComponent(s.username ?? '')}/${encodeURIComponent(s.password ?? '')}`;

export const guideUrl = (s: Source) => `${serverUrl(s.url)}/xmltv.php?${credentials(s)}`;

/** Apple's player takes HLS but not a raw MPEG-TS stream, so live channels ask for `.m3u8` first. */
export function streamUrls(source: Source, item: Item): string[] {
	const base = serverUrl(source.url);
	if (item.kind === 'live') {
		const stream = `${base}/live/${path(source)}/${item.streamId}`;
		return [`${stream}.m3u8`, `${stream}.ts`];
	}
	return [`${base}/${item.kind === 'movie' ? 'movie' : 'series'}/${path(source)}/${item.streamId}.${item.ext || 'mp4'}`];
}

async function call(source: Source, action?: string, params = ''): Promise<unknown> {
	const url = `${serverUrl(source.url)}/player_api.php?${credentials(source)}${action ? `&action=${action}` : ''}${params}`;
	const response = await fetch(url, { headers: source.userAgent ? { 'User-Agent': source.userAgent } : {} });
	if (response.status === 401 || response.status === 403) throw new Error('The server refused this username and password.');
	if (!response.ok) throw new Error(`The server answered with error ${response.status}.`);
	try {
		return await response.json();
	} catch {
		throw new Error('The server did not answer like an Xtream Codes server.');
	}
}

export async function signIn(source: Source): Promise<void> {
	const user = object(object(await call(source)).user_info);
	if (Number(user.auth) !== 1) throw new Error('The server refused this username and password.');
	const status = text(user.status);
	if (status && status !== 'Active' && status !== 'Trial') throw new Error(`This account is not active (${status}).`);
}

/** How many streams the account may play at once, when the server says so. */
export async function connections(source: Source): Promise<number | undefined> {
	const allowed = Number(object(object(await call(source)).user_info).max_connections);
	return allowed > 0 ? allowed : undefined;
}

function categories(raw: unknown): Map<string, string> {
	return new Map(list(raw).map((c) => [text(c.category_id), text(c.category_name)]));
}

export function toItems(raw: unknown, names: Map<string, string>, kind: 'live' | 'movie' | 'series'): Item[] {
	const items: Item[] = [];
	for (const r of list(raw)) {
		const streamId = text(kind === 'series' ? r.series_id : r.stream_id);
		if (!streamId) continue;
		items.push({
			id: `${kind}:${streamId}`,
			kind,
			streamId,
			name: text(r.name) || `#${streamId}`,
			group: names.get(text(r.category_id)) || 'Ungrouped',
			logo: text(kind === 'series' ? r.cover : r.stream_icon) || undefined,
			ext: text(r.container_extension) || undefined,
			epgId: text(r.epg_channel_id) || undefined,
			rating: Number(r.rating) > 0 ? text(r.rating) : undefined
		});
	}
	return items;
}

export async function loadCatalog(source: Source): Promise<Catalog> {
	await signIn(source);
	const section = async (kind: 'live' | 'movie' | 'series', groups: string, streams: string) => {
		const [names, items] = await Promise.all([call(source, groups), call(source, streams)]);
		return toItems(items, categories(names), kind);
	};
	// One after the other: many panels limit how many requests an account makes at once.
	const live = await section('live', 'get_live_categories', 'get_live_streams');
	// An account without movies or series may answer with an error: its channels still work.
	const movies = await section('movie', 'get_vod_categories', 'get_vod_streams').catch(() => []);
	const series = await section('series', 'get_series_categories', 'get_series').catch(() => []);
	return { live, movies, series, epgUrls: [], fetchedAt: Date.now() };
}

export function toDetails(raw: unknown, item: Item): Details {
	const root = object(raw);
	const info = object(root.info);
	const year = /\d{4}/.exec(text(info.releasedate ?? info.releaseDate))?.[0];
	const facts = [year, text(info.genre), text(info.duration), item.rating && `★ ${item.rating}`].filter((f): f is string => !!f);
	const seasons = new Map<string, Item[]>();
	// `episodes` is {"1": […]}, or on some panels a list of lists.
	for (const episode of Object.values(root.episodes ?? {}).flatMap(list)) {
		const id = text(episode.id);
		if (!id) continue;
		const season = text(episode.season) || '1';
		const number = text(episode.episode_num);
		if (!seasons.has(season)) seasons.set(season, []);
		seasons.get(season)!.push({
			id: `episode:${id}`,
			kind: 'episode',
			streamId: id,
			name: `${number ? `${number}. ` : ''}${text(episode.title) || 'Episode'}`,
			group: item.name,
			logo: text(object(episode.info).movie_image) || item.logo,
			ext: text(episode.container_extension) || undefined
		});
	}
	return {
		plot: text(info.plot) || text(info.description) || undefined,
		facts,
		seasons: [...seasons].sort(([a], [b]) => Number(a) - Number(b)).map(([n, episodes]) => ({ name: `Season ${n}`, episodes }))
	};
}

export async function loadDetails(source: Source, item: Item): Promise<Details> {
	const id = encodeURIComponent(item.streamId ?? '');
	return toDetails(
		item.kind === 'series'
			? await call(source, 'get_series_info', `&series_id=${id}`)
			: await call(source, 'get_vod_info', `&vod_id=${id}`),
		item
	);
}

/** Decodes UTF-8 (the native host's JavaScript engine has no TextDecoder). */
export function utf8(bytes: Uint8Array): string {
	const CHUNK = 0x3000;
	let out = '';
	let units: number[] = [];
	for (let i = 0; i < bytes.length; ) {
		const a = bytes[i++];
		const extra = a < 0x80 ? 0 : a >= 0xc2 && a < 0xe0 ? 1 : a >= 0xe0 && a < 0xf0 ? 2 : a >= 0xf0 && a < 0xf5 ? 3 : -1;
		let code = extra === 0 ? a : extra > 0 ? a & (0x3f >> extra) : 0xfffd;
		for (let n = 0; n < extra; n++) {
			if ((bytes[i] & 0xc0) !== 0x80) {
				code = 0xfffd;
				break;
			}
			code = (code << 6) | (bytes[i++] & 0x3f);
		}
		if (code > 0x10ffff) code = 0xfffd;
		if (code > 0xffff) units.push(0xd800 + ((code - 0x10000) >> 10), 0xdc00 + ((code - 0x10000) & 0x3ff));
		else units.push(code);
		if (units.length > CHUNK) {
			out += String.fromCharCode(...units);
			units = [];
		}
	}
	return out + String.fromCharCode(...units);
}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function decodeBase64(value: string): string {
	const clean = value.replace(/[=\s]/g, '');
	const bytes: number[] = [];
	let bits = 0;
	let count = 0;
	for (const char of clean) {
		const digit = ALPHABET.indexOf(char);
		if (digit === -1) return value; // some panels send plain text
		bits = ((bits << 6) | digit) & 0xffffff;
		count += 6;
		if (count >= 8) {
			count -= 8;
			bytes.push((bits >> count) & 0xff);
		}
	}
	return utf8(Uint8Array.from(bytes));
}

/** The next programmes of one channel: for panels without an XMLTV guide. */
export async function shortGuide(source: Source, item: Item): Promise<Programme[]> {
	const raw = object(await call(source, 'get_short_epg', `&stream_id=${encodeURIComponent(item.streamId ?? '')}&limit=12`));
	return list(raw.epg_listings)
		.map((p) => ({
			start: Number(p.start_timestamp) * 1000,
			stop: Number(p.stop_timestamp) * 1000,
			title: decodeBase64(text(p.title)),
			desc: decodeBase64(text(p.description)) || undefined
		}))
		.filter((p) => p.start > 0 && p.stop > p.start);
}
