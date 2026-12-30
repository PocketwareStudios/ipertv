import { createHash, randomBytes } from 'node:crypto';
import { parseM3U } from '../../src/lib/m3u.ts';
import { loadPortal, macAddress, portalGuide, portalRoot, portalSchedule } from '../../src/lib/portal.ts';
import type { Catalog, Details, Item, Programme, Saved, Source as PlainSource } from '../../src/lib/types.ts';
import { connections, guideUrl, loadCatalog, loadDetails, serverUrl, shortGuide } from '../../src/lib/xtream.ts';
import { readJSON, removeFile, writeJSON } from './files.ts';
import { Guide } from './guide.ts';

const CATALOG_AGE = 12 * 3600_000;
const GUIDE_AGE = 6 * 3600_000;
/** Seconds before each new try. */
const GUIDE_RETRIES = [5, 30, 120, 600];
const PAGE = 60;
const UNUSED = 3 * 3600_000;

export class UserError extends Error {}

export type Section = 'live' | 'movies' | 'series' | 'favorites';

/** An item as the page sees it: its real id and address often hold the password. */
export interface PublicItem {
	id: string;
	kind: Item['kind'];
	name: string;
	group: string;
	logo?: string;
	favorite: boolean;
	now?: Programme;
	next?: Programme;
	/** Seconds watched, of a movie or an episode. */
	position?: number;
	duration?: number;
}

export interface Source extends PlainSource {
	/** Channels at once, as chosen on the page. */
	limit?: number;
	/** Channels at once, as told by the provider. */
	allowed?: number;
}

export interface Entry {
	source: Source;
	item: Item;
}

/** One, unless something says otherwise; never more than the provider allows. */
export const limitOf = ({ limit, allowed }: Source): number => Math.min(limit ?? allowed ?? 1, allowed ?? Infinity);

/** The login a source uses, if it can be asked about: playlist links are often made from one. */
function loginOf(source: Source): Source | undefined {
	if (source.kind === 'xtream') return source;
	const query = URL.canParse(source.url) && /\/get\.php$/i.test(new URL(source.url).pathname) ? new URL(source.url).searchParams : undefined;
	const [username, password] = [query?.get('username'), query?.get('password')];
	return username && password ? { ...source, kind: 'xtream', url: serverUrl(source.url), username, password } : undefined;
}

/** Sources with the same login share its connections. */
export function accountOf(source: Source): string {
	if (source.kind === 'portal') return `${portalRoot(source.url)} ${source.mac}`.toLowerCase();
	const login = loginOf(source);
	return login ? `${serverUrl(login.url)} ${login.username}`.toLowerCase() : source.id;
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** What a source holds. */
class Shelf {
	source: Source;
	catalog: Catalog | undefined;
	guide: Guide | undefined;
	/** When the guide was last asked for, and when it was last there. */
	guideAsked = 0;
	guideAt = 0;
	loading = false;
	error = '';
	/** Changes when it's loaded again, or removed. */
	turn = 0;
	entries = new Map<string, Entry>();
	used = Date.now();
	/** Once what was saved of it is there. */
	saved: Promise<void> = Promise.resolve();

	constructor(source: Source) {
		this.source = source;
	}
}

/** The sources, what they hold, their TV guides and the favorites: shared by everyone in the house. */
export class Library {
	sources: Source[] = [];
	#shelves = new Map<string, Shelf>();
	/** The one that was opened last, for devices that didn't choose. */
	#latest = '';
	/** What played can still be asked for when its list has changed. */
	#kept = new Map<string, Entry>();
	#favorites: Saved[] = [];
	#progress: Record<string, { position: number; duration: number }> = {};

	async start() {
		this.sources = (await readJSON<Source[]>('sources')) ?? [];
		this.#favorites = (await readJSON<Saved[]>('favorites')) ?? [];
		this.#progress = (await readJSON<Record<string, { position: number; duration: number }>>('progress')) ?? {};
		this.#latest = (await readJSON<{ activeId: string }>('settings'))?.activeId ?? '';
		this.shelf();
		setInterval(() => this.#refreshWhenOld(), 600_000).unref();
	}

	/** A source's list, which is loaded when it's first asked for. */
	shelf(id?: string): Shelf | undefined {
		const source = this.sources.find((s) => s.id === id) ?? this.sources.find((s) => s.id === this.#latest) ?? this.sources[0];
		if (!source) return undefined;
		let shelf = this.#shelves.get(source.id);
		if (!shelf) {
			const fresh = (shelf = new Shelf(source));
			this.#shelves.set(source.id, fresh);
			fresh.loading = true;
			fresh.saved = readJSON<Catalog>(`catalog-${source.id}`).then((catalog) => {
				fresh.catalog = catalog;
				this.#index(fresh);
			});
			void fresh.saved.then(() => this.#load(fresh));
		}
		shelf.used = Date.now();
		return shelf;
	}

	idOf(source: Source, item: Item): string {
		return createHash('sha256').update(`${source.id}\n${item.id}`).digest('base64url').slice(0, 16);
	}

	// ── Sources ──────────────────────────────────────────────────────────

	/** Checks a new source by loading it, then saves and opens it. */
	async add(input: Record<string, unknown>): Promise<string> {
		const text = (name: string) => (typeof input[name] === 'string' ? (input[name] as string).trim() : '');
		const kind = input.kind === 'xtream' || input.kind === 'portal' ? input.kind : 'm3u-url';
		const mac = macAddress(text('mac'));
		let url = text('url');
		if (!url) throw new UserError('Enter the address.');
		url = kind === 'xtream' ? serverUrl(url) : /^https?:\/\//i.test(url) ? url : `http://${url}`;
		if (!URL.canParse(url)) throw new UserError('This address is not valid.');
		if (kind === 'xtream' && (!text('username') || !text('password'))) throw new UserError('Enter the username and the password.');
		if (kind === 'portal' && !mac) throw new UserError('Enter the MAC address, like 00:1A:79:12:34:56.');
		if (text('epgUrl') && !/^https?:\/\//i.test(text('epgUrl'))) throw new UserError("The TV guide's address is not valid.");
		const source: Source = {
			id: randomBytes(9).toString('base64url'),
			kind,
			name: text('name') || new URL(url).hostname,
			url,
			...(kind === 'xtream' && { username: text('username'), password: text('password') }),
			...(kind === 'portal' && { mac }),
			userAgent: text('userAgent') || undefined,
			epgUrl: text('epgUrl') || undefined
		};
		let catalog: Catalog;
		try {
			catalog = await this.#fetch(source);
		} catch (error) {
			throw new UserError(error instanceof TypeError ? "This address doesn't answer." : messageOf(error));
		}
		if (!catalog.live.length && !catalog.movies.length && !catalog.series.length) throw new UserError('This source has no channels.');
		await writeJSON(`catalog-${source.id}`, catalog);
		await this.#askAllowed(source);
		this.sources = [...this.sources, source];
		await writeJSON('sources', this.sources);
		await this.open(source.id);
		return source.id;
	}

	/** Asks the provider how many channels may play at once. */
	async #askAllowed(source: Source) {
		const login = loginOf(source);
		if (!login) return;
		const allowed = await connections(login).catch(() => source.allowed);
		if (allowed === source.allowed) return;
		source.allowed = allowed;
		if (this.sources.includes(source)) await writeJSON('sources', this.sources);
	}

	async setLimit(id: string, limit: number) {
		const source = this.sources.find((s) => s.id === id);
		if (!source) throw new UserError('This source is gone.');
		if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw new UserError('Choose a number from 1 to 20.');
		source.limit = limit;
		await writeJSON('sources', this.sources);
	}

	async remove(id: string) {
		this.sources = this.sources.filter((s) => s.id !== id);
		this.#favorites = this.#favorites.filter((f) => f.sourceId !== id);
		await Promise.all([writeJSON('sources', this.sources), writeJSON('favorites', this.#favorites), removeFile(`catalog-${id}`)]);
		const shelf = this.#shelves.get(id);
		if (shelf) shelf.turn++;
		this.#shelves.delete(id);
		for (const [key, entry] of this.#kept) if (entry.source.id === id) this.#kept.delete(key);
	}

	async #fetch(source: Source): Promise<Catalog> {
		if (source.kind === 'xtream') return loadCatalog(source);
		if (source.kind === 'portal') return loadPortal(source);
		const response = await fetch(source.url, { headers: source.userAgent ? { 'User-Agent': source.userAgent } : {}, signal: AbortSignal.timeout(120_000) });
		if (!response.ok) throw new Error(`The server answered with error ${response.status}.`);
		return parseM3U(await response.text());
	}

	/** Makes a source the one that devices start with, and loads it again if asked to. */
	async open(id: string, refresh = false) {
		if (!this.sources.some((s) => s.id === id)) throw new UserError('This source is gone.');
		if (this.#latest !== id) void writeJSON('settings', { activeId: id });
		this.#latest = id;
		const known = this.#shelves.has(id);
		const shelf = this.shelf(id)!;
		await shelf.saved;
		if (known && refresh) void this.#load(shelf, true);
	}

	/** A fresh list when what was saved is old, and the guide. */
	async #load(shelf: Shelf, refresh = false) {
		if (this.#shelves.get(shelf.source.id) !== shelf) return; // removed meanwhile
		const { source } = shelf;
		const turn = ++shelf.turn;
		const current = () => turn === shelf.turn;
		shelf.error = '';
		shelf.loading = true;
		if (refresh || !shelf.catalog || Date.now() - shelf.catalog.fetchedAt > CATALOG_AGE) {
			try {
				const fresh = await this.#fetch(source);
				if (!current()) return;
				shelf.catalog = fresh;
				this.#index(shelf);
				void writeJSON(`catalog-${source.id}`, fresh);
				await this.#askAllowed(source);
			} catch (error) {
				if (!current()) return;
				console.warn(`can't update ${source.name}: ${messageOf(error)}`);
				shelf.error = `Could not update the list. ${error instanceof TypeError ? "The provider doesn't answer." : messageOf(error)}`;
			}
		}
		if (!current()) return;
		shelf.loading = false;
		if (!refresh && Date.now() - shelf.guideAsked <= GUIDE_AGE) return;
		// When the computer starts, the network may come after us.
		for (const seconds of [...GUIDE_RETRIES, 0]) {
			if ((await this.#loadGuide(shelf, current)) || !seconds || !current()) return;
			await new Promise((resolve) => setTimeout(resolve, seconds * 1000).unref());
			if (!current()) return;
		}
	}

	/** False when it's worth another try. */
	async #loadGuide(shelf: Shelf, current: () => boolean): Promise<boolean> {
		const { source } = shelf;
		const urls = source.epgUrl ? [source.epgUrl] : source.kind === 'xtream' ? [guideUrl(source)] : (shelf.catalog?.epgUrls ?? []);
		shelf.guideAsked = Date.now();
		const portal = source.kind === 'portal' && !urls.length;
		if (!urls.length && !portal) return true;
		const guide = new Guide();
		let failed = false;
		if (portal) {
			try {
				const programmes = await portalGuide(source);
				for (const item of shelf.catalog?.live ?? []) guide.add(item, programmes.get(item.streamId!) ?? []);
			} catch (error) {
				failed = true;
				console.warn(`TV guide of ${source.name}: ${messageOf(error)}`);
			}
			if (!current()) return true;
		}
		for (const url of urls) {
			await guide.load(url, source.userAgent).catch((error) => {
				failed = true;
				console.warn(`TV guide of ${source.name}: ${messageOf(error)}`);
			});
			if (!current()) return true;
		}
		guide.finish();
		if (guide.channels) {
			shelf.guide = guide;
			shelf.guideAt = Date.now();
		}
		console.log(`TV guide of ${source.name}: ${guide.channels} channels`);
		return guide.channels > 0 || !failed;
	}

	#refreshWhenOld() {
		const now = Date.now();
		for (const [id, shelf] of this.#shelves) {
			if (shelf.loading) continue;
			// A big list takes much memory: only the ones that are looked at stay.
			if (now - shelf.used > UNUSED && id !== this.#latest) {
				shelf.turn++;
				this.#shelves.delete(id);
			} else if (now - (shelf.catalog?.fetchedAt ?? 0) > CATALOG_AGE || now - shelf.guideAsked > GUIDE_AGE) void this.#load(shelf);
		}
	}

	/** Every item that can be asked for, by its public id. */
	#index(shelf: Shelf) {
		const { source, catalog } = shelf;
		shelf.entries = new Map();
		if (!catalog) return;
		for (const list of [catalog.live, catalog.movies, catalog.series]) for (const item of list) shelf.entries.set(this.idOf(source, item), { source, item });
	}

	keep(entry: Entry) {
		const id = this.idOf(entry.source, entry.item);
		this.#kept.delete(id);
		this.#kept.set(id, entry);
		if (this.#kept.size > 100) this.#kept.delete(this.#kept.keys().next().value!);
	}

	// ── Items ────────────────────────────────────────────────────────────

	find(id: unknown): Entry {
		const key = String(id);
		let entry = this.#kept.get(key);
		for (const shelf of this.#shelves.values()) entry ??= shelf.entries.get(key);
		entry ??= this.#section('favorites').find((e) => this.idOf(e.source, e.item) === key);
		if (!entry) throw new UserError('This item is no longer in the list.');
		return entry;
	}

	counts(shelf?: Shelf) {
		const { live, movies, series } = shelf?.catalog ?? {};
		return { live: live?.length ?? 0, movies: movies?.length ?? 0, series: series?.length ?? 0, favorites: this.#favorites.length };
	}

	#section(section: Section, shelf?: Shelf): Entry[] {
		if (section === 'favorites') return this.#favorites.flatMap((f) => this.sources.filter((s) => s.id === f.sourceId).map((source) => ({ source, item: f.item })));
		return (shelf?.catalog?.[section] ?? []).map((item) => ({ source: shelf!.source, item }));
	}

	groups(section: Section, shelf?: Shelf): string[] {
		return section === 'favorites' ? [] : [...new Set((shelf?.catalog?.[section] ?? []).map((i) => i.group))];
	}

	list(section: Section, search: string, group: string, offset: number, shelf?: Shelf) {
		const words = search.toLowerCase().split(/\s+/).filter(Boolean);
		const matches = this.#section(section, shelf).filter(({ item }) => {
			const name = item.name.toLowerCase();
			return (!group || item.group === group) && words.every((w) => name.includes(w));
		});
		return { total: matches.length, items: matches.slice(offset, offset + PAGE).map((e) => this.show(e)) };
	}

	show({ source, item }: Entry): PublicItem {
		const id = this.idOf(source, item);
		const upcoming = item.kind === 'live' ? (this.#shelves.get(source.id)?.guide?.upcoming(item) ?? []) : [];
		const now = Date.now();
		return {
			id,
			kind: item.kind,
			name: item.name,
			group: item.group,
			logo: item.logo && /^https?:/i.test(item.logo) ? item.logo : undefined,
			favorite: this.#favorites.some((f) => f.sourceId === source.id && f.item.id === item.id),
			now: upcoming.find((p) => p.start <= now),
			next: upcoming.find((p) => p.start > now),
			...this.#progress[id]
		};
	}

	/** A channel's programmes, or what's known of a movie or a series. */
	async details(id: string): Promise<{ schedule?: Programme[]; plot?: string; facts?: string[]; seasons?: { name: string; episodes: PublicItem[] }[] }> {
		const { source, item } = this.find(id);
		if (item.kind === 'live') {
			const schedule = this.#shelves.get(source.id)?.guide?.upcoming(item).slice(0, 40) ?? [];
			const ask = source.kind === 'xtream' ? shortGuide : source.kind === 'portal' ? portalSchedule : undefined;
			if (schedule.length || !ask) return { schedule };
			return { schedule: (await ask(source, item).catch(() => [])).filter((p) => p.stop > Date.now()) };
		}
		if (source.kind !== 'xtream' || item.kind === 'episode') return {};
		let details: Details;
		try {
			details = await loadDetails(source, item);
		} catch {
			throw new UserError("The provider doesn't give its details.");
		}
		return {
			plot: details.plot,
			facts: details.facts,
			seasons: details.seasons.map((s) => ({
				name: s.name,
				episodes: s.episodes.map((episode) => {
					this.#shelves.get(source.id)?.entries.set(this.idOf(source, episode), { source, item: episode });
					return this.show({ source, item: episode });
				})
			}))
		};
	}

	async toggleFavorite(id: string) {
		const { source, item } = this.find(id);
		const others = this.#favorites.filter((f) => f.sourceId !== source.id || f.item.id !== item.id);
		this.#favorites = others.length < this.#favorites.length ? others : [...others, { sourceId: source.id, item, at: Date.now() }];
		await writeJSON('favorites', this.#favorites);
	}

	progress(id: string) {
		return this.#progress[id];
	}

	saveProgress(id: string, position: number, duration: number) {
		delete this.#progress[id]; // the latest last
		this.#progress[id] = { position: Math.round(position), duration: Math.round(duration) };
		this.#progress = Object.fromEntries(Object.entries(this.#progress).slice(-200));
		void writeJSON('progress', this.#progress);
	}
}
