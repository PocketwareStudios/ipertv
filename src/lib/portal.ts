// Client for Stalker / Ministra portals, which know a subscriber by the MAC address of a box. Like Xtream panels, portals
// disagree on types, so every field is read defensively. Live channels only: portals give movies a dozen at a time.
import type { Catalog, Item, Programme, Source } from './types.ts';

type Raw = Record<string, any>;

const list = (value: unknown): Raw[] => (Array.isArray(value) ? value.filter((v) => v && typeof v === 'object') : []);
const object = (value: unknown): Raw => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
const text = (value: unknown): string => (value == null ? '' : String(value).trim());

/** What the boxes say they are: portals refuse others. */
export const BOX = 'Mozilla/5.0 (QtEmbedded; U; Linux; C) AppleWebKit/533.3 (KHTML, like Gecko) MAG200 stbapp ver: 4 rev: 2116 Mobile Safari/533.3';
/** The same for the streams. VLC sends no name at all when there's a "ver: 4" in it. */
export const BOX_PLAYER = BOX.replace(' ver: 4 rev: 2116', '');
/** For portals that only list channels page by page. */
const MAX_PAGES = 1000;

/** "001a79aabbcc" and "00-1a-79-aa-bb-cc" are written 00:1A:79:AA:BB:CC. Undefined when it isn't a MAC address. */
export function macAddress(input: string): string | undefined {
	const digits = input.trim().replace(/[\s:.-]/g, '');
	return /^[\da-f]{12}$/i.test(digits) ? digits.toUpperCase().match(/../g)!.join(':') : undefined;
}

/** The portal's address without the page a box opens ("/c/"), nor the script that answers. */
export function portalRoot(input: string): string {
	let url = input.trim();
	if (!/^https?:\/\//i.test(url)) url = `http://${url}`;
	return url.replace(/[?#].*$/, '').replace(/\/+$/, '').replace(/\/(?:server\/load|portal)\.php$/i, '').replace(/\/c(?:\/index\.html)?$/i, '').replace(/\/+$/, '');
}

/** Where the script that answers may be. */
export function scripts(input: string): string[] {
	const given = /^[^?#]+\/(?:load|portal)\.php(?=$|[?#])/i.exec(input.trim())?.[0];
	if (given) return [/^https?:/i.test(given) ? given : `http://${given}`];
	const root = portalRoot(input);
	const paths = /\/stalker_portal$/i.test(root) ? ['server/load.php', 'portal.php'] : ['portal.php', 'server/load.php', 'stalker_portal/server/load.php', 'c/portal.php'];
	return paths.map((p) => `${root}/${p}`);
}

interface Session {
	script: string;
	token: string;
	/** Why the portal may show no channels. */
	trouble: string;
}

/** A portal keeps one session for a MAC address: everything goes through the same one. */
const sessions = new Map<string, Promise<Session>>();
const keyOf = (source: Source) => `${source.url} ${source.mac} ${source.userAgent ?? ''}`;

/** Undefined when the portal doesn't accept the token (any more). */
async function request(source: Source, script: string, token: string, query: string): Promise<{ js: unknown } | undefined> {
	const headers: Record<string, string> = {
		'User-Agent': source.userAgent ?? BOX,
		'X-User-Agent': 'Model: MAG250; Link: Ethernet',
		Cookie: `mac=${encodeURIComponent(source.mac ?? '')}; stb_lang=en; timezone=${encodeURIComponent('America/Toronto')}`
	};
	if (token) headers.Authorization = `Bearer ${token}`;
	const response = await fetch(`${script}?${query}&JsHttpRequest=1-xml`, { headers });
	if (response.status === 401 || response.status === 403) return undefined;
	if (!response.ok) throw new Error(`The portal answered with error ${response.status}.`);
	const body = (await response.text()).trim();
	if (!body || /^\W*(authorization failed|access denied)/i.test(body)) return undefined;
	let answer: Raw;
	try {
		answer = object(JSON.parse(body));
	} catch {
		throw new Error('This address does not answer like a portal.');
	}
	return { js: answer.js };
}

async function connect(source: Source): Promise<Session> {
	let problem: unknown;
	for (const script of scripts(source.url)) {
		let token = '';
		try {
			token = text(object((await request(source, script, '', 'type=stb&action=handshake&token='))?.js).token);
		} catch (error) {
			if (error instanceof TypeError) throw error; // nobody there: the other paths won't help
			problem ??= error;
		}
		if (!token) continue;
		// The token only counts once the box has asked for its profile.
		const profile = object((await request(source, script, token, 'type=stb&action=get_profile&hd=1&num_banks=2&stb_type=MAG250&auth_second_step=0&not_valid_token=0'))?.js);
		const said = text(profile.block_msg) || text(profile.msg);
		const trouble =
			Number(profile.status) === 2
				? 'This portal also asks for a username and a password, which IPerTV does not support.'
				: `The portal shows no channels for this MAC address${said ? `: ${said.replace(/<[^>]*>/g, ' ').slice(0, 200)}` : '. Check it with your provider.'}`;
		return { script, token, trouble };
	}
	throw problem ?? new Error('The portal refused this MAC address.');
}

function session(source: Source): Promise<Session> {
	const key = keyOf(source);
	let current = sessions.get(key);
	if (!current) {
		const fresh = (current = connect(source));
		sessions.set(key, fresh);
		fresh.catch(() => sessions.get(key) === fresh && sessions.delete(key));
	}
	return current;
}

async function ask(source: Source, query: string): Promise<unknown> {
	for (let tries = 0; tries < 2; tries++) {
		const current = session(source);
		const { script, token } = await current;
		const answer = await request(source, script, token, query);
		if (answer) return answer.js;
		// The session is over, or another box with this address took it.
		if (sessions.get(keyOf(source)) === current) sessions.delete(keyOf(source));
	}
	throw new Error('The portal refused this MAC address.');
}

export function toChannels(raw: unknown, genres: Map<string, string>, root: string): Item[] {
	const items = new Map<string, Item>();
	for (const r of list(raw)) {
		const id = text(r.id);
		const cmd = text(r.cmd) || text(list(r.cmds)[0]?.url);
		if (!id || !cmd) continue;
		const logo = text(r.logo);
		items.set(id, {
			id: `live:${id}`,
			kind: 'live',
			streamId: id,
			cmd,
			name: text(r.name) || `#${id}`,
			group: genres.get(text(r.tv_genre_id)) || 'Ungrouped',
			logo: /^https?:/i.test(logo) ? logo : /^[\w.-]+$/.test(logo) ? `${root}/misc/logos/320/${logo}` : undefined,
			epgId: text(r.xmltv_id) || undefined
		});
	}
	return [...items.values()];
}

export async function loadPortal(source: Source): Promise<Catalog> {
	const genres = new Map(list(await ask(source, 'type=itv&action=get_genres')).map((g) => [text(g.id), text(g.title)]));
	let channels = list(object(await ask(source, 'type=itv&action=get_all_channels').catch(() => undefined)).data);
	if (!channels.length) {
		for (let page = 1; page <= MAX_PAGES; page++) {
			const answer = object(await ask(source, `type=itv&action=get_ordered_list&genre=*&sortby=number&p=${page}`));
			const more = list(answer.data);
			channels = channels.concat(more);
			if (!more.length || channels.length >= Number(answer.total_items)) break;
		}
	}
	const live = toChannels(channels, genres, portalRoot(source.url));
	if (!live.length) throw new Error((await session(source)).trouble);
	return { live, movies: [], series: [], epgUrls: [], fetchedAt: Date.now() };
}

/** The address in "ffmpeg http://…". */
export const addressIn = (cmd: string): string | undefined => /\b(?:https?|rtmps?|rtsp|rtp|udp):\/\/\S+/i.exec(cmd)?.[0];

/** A channel's address. It's made for one use, within minutes: asked for each time it's opened. */
export async function portalLink(source: Source, item: Item): Promise<string> {
	const cmd = item.cmd ?? '';
	const answer = object(await ask(source, `type=itv&action=create_link&cmd=${encodeURIComponent(cmd)}&series=&forced_storage=0&disable_ad=0&download=0`));
	const url = addressIn(text(answer.cmd)) ?? addressIn(cmd);
	// "http://localhost/ch/5_" only names the channel.
	if (!url || (url === addressIn(cmd) && /^\w+:\/\/(?:localhost|127\.0\.0\.1)(?=[:/]|$)/i.test(url))) throw new Error('The portal gave no stream for this channel.');
	return url;
}

const toProgrammes = (raw: unknown): Programme[] =>
	list(raw)
		.map((p) => ({ start: Number(p.start_timestamp) * 1000, stop: Number(p.stop_timestamp) * 1000, title: text(p.name), desc: text(p.descr) || undefined }))
		.filter((p) => p.start > 0 && p.stop > p.start);

/** The next programmes of all channels, by the channels' `streamId`. */
export async function portalGuide(source: Source): Promise<Map<string, Programme[]>> {
	const data = object(object(await ask(source, 'type=itv&action=get_epg_info&period=24')).data);
	return new Map(Object.entries(data).map(([id, programmes]) => [id, toProgrammes(programmes)]));
}

/** The next programmes of one channel. */
export async function portalSchedule(source: Source, item: Item): Promise<Programme[]> {
	return toProgrammes(await ask(source, `type=itv&action=get_short_epg&ch_id=${encodeURIComponent(item.streamId ?? '')}&size=12`));
}
