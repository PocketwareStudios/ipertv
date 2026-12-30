import { BOX_PLAYER, portalLink } from './portal.ts';
import type { Item, Source } from './types.ts';
import { streamUrls } from './xtream.ts';

/** `system`: Apple's player (picture in picture, AirPlay, little power). `vlc`: VLC's, which plays nearly anything. */
export type Engine = 'system' | 'vlc';

export interface Attempt {
	/** Or what asks for it: a portal's addresses are for one use. */
	url: string | (() => Promise<string>);
	engine: Engine;
}

/** What Apple's player can open. An address that doesn't say what it is goes to VLC. */
const SYSTEM = /^https?:\/\/[^?#]+\.(m3u8|mp4|m4v|mov|mp3|m4a|aac)([?#]|$)/i;

/** How to play an item: what to try, in order, until one works. Only VLC can share what it plays with other devices. */
export function attempts(source: Source, item: Item, shared = false): Attempt[] {
	if (source.kind === 'portal') return item.cmd ? [{ url: () => portalLink(source, item), engine: 'vlc' }] : [];
	const urls = candidates(source, item);
	if (shared) return urls.map((url) => ({ url, engine: 'vlc' }));
	return urls.flatMap((url, i) => {
		const list: Attempt[] = [];
		if (SYSTEM.test(url)) list.push({ url, engine: 'system' });
		// Apple's player failed, or was no use: VLC, on the last address (the original stream).
		if (!list.length || i === urls.length - 1) list.push({ url, engine: 'vlc' });
		return list;
	});
}

/** The addresses of an item: HLS first where the server also has it. */
export function candidates(source: Source, item: Item): string[] {
	if (!item.url) return source.kind === 'xtream' && item.streamId ? streamUrls(source, item) : [];
	// An Xtream live link in a playlist (http://host/[live/]user/pass/123[.ts]) serves MPEG-TS, which
	// Apple's player can't play; the same server gives HLS under /live/….m3u8.
	const xtream = /^(https?:\/\/[^/]+)\/(?:live\/)?([^/?#]+)\/([^/?#]+)\/(\d+)(?:\.ts)?$/i.exec(item.url);
	if (item.kind === 'live' && xtream) {
		const [, host, user, pass, id] = xtream;
		return [`${host}/live/${user}/${pass}/${id}.m3u8`, item.url];
	}
	return [item.url];
}

/** The original stream, for other apps. */
export const externalUrl = async (source: Source, item: Item): Promise<string | undefined> =>
	source.kind === 'portal' ? portalLink(source, item) : candidates(source, item).at(-1);

export const userAgentOf = (source: Source, item: Item): string | undefined =>
	item.userAgent ?? source.userAgent ?? (source.kind === 'portal' ? BOX_PLAYER : undefined);

/** Where to start: not at the very beginning, and not in the end credits. */
export function resumeAt(position = 0, duration = 0): number {
	if (position < 30 || (duration > 0 && position > duration * 0.95)) return 0;
	return position;
}
