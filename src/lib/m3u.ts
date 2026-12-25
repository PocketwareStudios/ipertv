import { chooseGuides, countriesOf } from './guides.ts';
import type { Catalog, Item } from './types.ts';

const ATTRIBUTE = /([\w-]+)=(?:"([^"]*)"|'([^']*)')/g;

function attributes(line: string): { attrs: Record<string, string>; end: number } {
	const attrs: Record<string, string> = {};
	let end = 0;
	for (const match of line.matchAll(ATTRIBUTE)) {
		attrs[match[1].toLowerCase()] = (match[2] ?? match[3]).trim();
		end = match.index + match[0].length;
	}
	return { attrs, end };
}

/** Splits Kodi's `url|User-Agent=…&Referer=…`. */
export function splitHeaders(line: string): { url: string; userAgent?: string; referrer?: string } {
	const bar = line.indexOf('|');
	if (bar === -1) return { url: line };
	const headers: Record<string, string> = {};
	for (const pair of line.slice(bar + 1).split('&')) {
		const eq = pair.indexOf('=');
		if (eq === -1) continue;
		const raw = pair.slice(eq + 1);
		let value = raw;
		try {
			value = decodeURIComponent(raw);
		} catch {
			// not percent-encoded: use it as it is
		}
		headers[pair.slice(0, eq).toLowerCase()] = value;
	}
	return { url: line.slice(0, bar), userAgent: headers['user-agent'], referrer: headers.referer ?? headers.referrer };
}

const VIDEO_FILE = /\.(mp4|mkv|avi|mov|m4v)(\?|$)/i;

/** Reads an M3U / M3U8 playlist. Throws when the text isn't one. */
export function parseM3U(text: string): Catalog {
	const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/);
	const live: Item[] = [];
	const movies: Item[] = [];
	const epgUrls = new Set<string>();
	const countries = new Map<string, number>();
	const seen = new Map<string, number>();
	let next: Partial<Item> | null = null;
	let isPlaylist = false;

	for (const raw of lines) {
		const line = raw.trim();
		if (!line) continue;
		if (line.startsWith('#EXTM3U')) {
			isPlaylist = true;
			const { attrs } = attributes(line);
			for (const name of ['x-tvg-url', 'url-tvg', 'tvg-url']) {
				// Remote guides only: a downloaded playlist must not name a file on this computer.
				for (const url of (attrs[name] ?? '').split(/[\s,]+/)) if (/^https?:\/\//i.test(url)) epgUrls.add(url);
			}
		} else if (line.startsWith('#EXTINF')) {
			isPlaylist = true;
			const { attrs, end } = attributes(line);
			for (const c of countriesOf(attrs['tvg-country'], attrs['tvg-id'])) countries.set(c, (countries.get(c) ?? 0) + 1);
			const comma = line.indexOf(',', end);
			const name = comma === -1 ? '' : line.slice(comma + 1).trim();
			next = {
				name: name || attrs['tvg-name'] || '',
				group: attrs['group-title'] ?? '',
				logo: attrs['tvg-logo'] || undefined,
				epgId: attrs['tvg-id'] || undefined,
				userAgent: attrs['user-agent'] || undefined
			};
		} else if (line.startsWith('#EXTGRP:')) {
			if (next && !next.group) next.group = line.slice(8).trim();
		} else if (line.startsWith('#EXTVLCOPT:')) {
			const [, name, value] = /^#EXTVLCOPT:\s*([\w-]+)=(.*)$/.exec(line) ?? [];
			if (next && name === 'http-user-agent') next.userAgent = value.trim();
			if (next && (name === 'http-referrer' || name === 'http-referer')) next.referrer = value.trim();
		} else if (!line.startsWith('#')) {
			const { url, userAgent, referrer } = splitHeaders(line);
			if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) continue;
			// The same stream can be listed twice (in two groups): keep ids unique.
			const count = seen.get(url) ?? 0;
			seen.set(url, count + 1);
			const kind = VIDEO_FILE.test(url) ? 'movie' : 'live';
			(kind === 'movie' ? movies : live).push({
				...next,
				id: count ? `${url}#${count}` : url,
				kind,
				name: next?.name || url,
				group: next?.group || 'Ungrouped',
				url,
				userAgent: userAgent ?? next?.userAgent,
				referrer: referrer ?? next?.referrer
			});
			next = null;
		}
	}
	if (!isPlaylist) throw new Error('This is not an M3U playlist.');
	return { live, movies, series: [], epgUrls: chooseGuides([...epgUrls], countries), fetchedAt: Date.now() };
}
