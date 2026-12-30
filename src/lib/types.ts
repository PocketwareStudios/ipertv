export type SourceKind = 'm3u-url' | 'm3u-file' | 'xtream' | 'portal';

export interface Source {
	id: string;
	kind: SourceKind;
	name: string;
	/** Playlist URL, or the address of the Xtream server or the portal. Empty for a file. */
	url: string;
	username?: string;
	password?: string;
	/** What a portal knows the subscriber by. */
	mac?: string;
	userAgent?: string;
	/** An XMLTV guide to use instead of the one the source declares. */
	epgUrl?: string;
}

export type ItemKind = 'live' | 'movie' | 'series' | 'episode';

/** Anything in a catalog. Xtream items have a `streamId` and get their URL (which holds the password) when played. */
export interface Item {
	id: string;
	kind: ItemKind;
	name: string;
	group: string;
	logo?: string;
	url?: string;
	streamId?: string;
	/** What a portal wants to hear to give a channel's address. */
	cmd?: string;
	/** File extension of an Xtream movie or episode. */
	ext?: string;
	/** Channel id in the XMLTV guide. */
	epgId?: string;
	userAgent?: string;
	referrer?: string;
	rating?: string;
}

export interface Catalog {
	live: Item[];
	movies: Item[];
	series: Item[];
	/** The guides to load: not always all those the playlist declares (guides.ts). */
	epgUrls: string[];
	fetchedAt: number;
}

export interface Programme {
	/** Milliseconds since 1970. */
	start: number;
	stop: number;
	title: string;
	desc?: string;
}

/** A favorite or a history entry: a copy of the item, so it shows without loading its source. */
export interface Saved {
	sourceId: string;
	item: Item;
	at: number;
	/** Seconds; movies and episodes only. */
	position?: number;
	duration?: number;
}

export interface Details {
	plot?: string;
	facts: string[];
	seasons: { name: string; episodes: Item[] }[];
}
