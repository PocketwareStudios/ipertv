import { createHash, randomBytes } from 'node:crypto';
import { parseM3U } from '../../src/lib/m3u.ts';
import type { Catalog, Details, Item, Programme, Saved, Source } from '../../src/lib/types.ts';
import { guideUrl, loadCatalog, loadDetails, serverUrl, shortGuide } from '../../src/lib/xtream.ts';
import { readJSON, removeFile, writeJSON } from './files.ts';
import { Guide } from './guide.ts';

const CATALOG_AGE = 12 * 3600_000;
const GUIDE_AGE = 6 * 3600_000;
/** Seconds before each new try. */
const GUIDE_RETRIES = [5, 30, 120, 600];
const PAGE = 60;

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

export interface Entry {
	source: Source;
	item: Item;
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The sources, what they hold, the TV guide and the favorites: shared by everyone in the house. */
export class Library {
	sources: Source[] = [];
	active: Source | undefined;
	loading = false;
	error = '';
	#catalog: Catalog | undefined;
	#guide: Guide | undefined;
	/** When it was last asked for, and when it was last there. */
	#guideAsked = 0;
	guideAt = 0;
	#kept: Entry | undefined;
	#entries = new Map<string, Entry>();
	#favorites: Saved[] = [];
	#progress: Record<string, { position: number; duration: number }> = {};
	#opening = 0;

	async start() {
		this.sources = (await readJSON<Source[]>('sources')) ?? [];
		this.#favorites = (await readJSON<Saved[]>('favorites')) ?? [];
		this.#progress = (await readJSON<Record<string, { position: number; duration: number }>>('progress')) ?? {};
		const settings = await readJSON<{ activeId: string }>('settings');
		const first = this.sources.find((s) => s.id === settings?.activeId) ?? this.sources[0];
		if (first) void this.open(first.id);
		setInterval(() => this.#refreshWhenOld(), 600_000).unref();
	}

	idOf(source: Source, item: Item): string {
		return createHash('sha256').update(`${source.id}\n${item.id}`).digest('base64url').slice(0, 16);
	}

	// ── Sources ──────────────────────────────────────────────────────────

	/** Checks a new source by loading it, then saves and opens it. */
	async add(input: Record<string, unknown>) {
		const text = (name: string) => (typeof input[name] === 'string' ? (input[name] as string).trim() : '');
		const kind = input.kind === 'xtream' ? 'xtream' : 'm3u-url';
		let url = text('url');
		if (!url) throw new UserError('Enter the address.');
		url = kind === 'xtream' ? serverUrl(url) : /^https?:\/\//i.test(url) ? url : `http://${url}`;
		if (!URL.canParse(url)) throw new UserError('This address is not valid.');
		if (kind === 'xtream' && (!text('username') || !text('password'))) throw new UserError('Enter the username and the password.');
		if (text('epgUrl') && !/^https?:\/\//i.test(text('epgUrl'))) throw new UserError("The TV guide's address is not valid.");
		const source: Source = {
			id: randomBytes(9).toString('base64url'),
			kind,
			name: text('name') || new URL(url).hostname,
			url,
			...(kind === 'xtream' && { username: text('username'), password: text('password') }),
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
		this.sources = [...this.sources, source];
		await writeJSON('sources', this.sources);
		await this.open(source.id);
	}

	async remove(id: string) {
		this.sources = this.sources.filter((s) => s.id !== id);
		this.#favorites = this.#favorites.filter((f) => f.sourceId !== id);
		await Promise.all([writeJSON('sources', this.sources), writeJSON('favorites', this.#favorites), removeFile(`catalog-${id}`)]);
		if (this.active?.id !== id) return;
		this.#opening++;
		this.active = this.#catalog = this.#guide = undefined;
		this.loading = false;
		this.error = '';
		this.#index();
		if (this.sources[0]) await this.open(this.sources[0].id);
	}

	async #fetch(source: Source): Promise<Catalog> {
		if (source.kind === 'xtream') return loadCatalog(source);
		const response = await fetch(source.url, { headers: source.userAgent ? { 'User-Agent': source.userAgent } : {}, signal: AbortSignal.timeout(120_000) });
		if (!response.ok) throw new Error(`The server answered with error ${response.status}.`);
		return parseM3U(await response.text());
	}

	/** Shows a source: what was saved right away, then a fresh list in the background when that's old. */
	async open(id: string, refresh = false) {
		const source = this.sources.find((s) => s.id === id);
		if (!source) throw new UserError('This source is gone.');
		const turn = ++this.#opening;
		if (this.active?.id !== id) {
			this.active = source;
			this.#catalog = this.#guide = undefined;
			this.#guideAsked = this.guideAt = 0;
			this.#index();
			void writeJSON('settings', { activeId: id });
		}
		this.error = '';
		this.loading = true;
		const saved = this.#catalog ?? (await readJSON<Catalog>(`catalog-${id}`));
		if (turn !== this.#opening) return;
		this.#catalog = saved;
		this.#index();
		void this.#update(source, turn, refresh || !saved || Date.now() - saved.fetchedAt > CATALOG_AGE, refresh);
	}

	async #update(source: Source, turn: number, catalog: boolean, guide: boolean) {
		const current = () => turn === this.#opening;
		if (catalog) {
			try {
				const fresh = await this.#fetch(source);
				if (!current()) return;
				this.#catalog = fresh;
				this.#index();
				void writeJSON(`catalog-${source.id}`, fresh);
			} catch (error) {
				if (!current()) return;
				console.warn(`can't update ${source.name}: ${messageOf(error)}`);
				this.error = `Could not update the list. ${error instanceof TypeError ? "The provider doesn't answer." : messageOf(error)}`;
			}
		}
		this.loading = false;
		if (guide || Date.now() - this.#guideAsked > GUIDE_AGE) {
			// When the computer starts, the network may come after us.
			for (const seconds of GUIDE_RETRIES) {
				if ((await this.#loadGuide(source, current)) || !current()) return;
				await new Promise((resolve) => setTimeout(resolve, seconds * 1000).unref());
				if (!current()) return;
			}
			await this.#loadGuide(source, current);
		}
	}

	/** False when it's worth another try. */
	async #loadGuide(source: Source, current: () => boolean): Promise<boolean> {
		const urls = source.epgUrl ? [source.epgUrl] : source.kind === 'xtream' ? [guideUrl(source)] : (this.#catalog?.epgUrls ?? []);
		this.#guideAsked = Date.now();
		if (!urls.length) return true;
		const guide = new Guide();
		let failed = false;
		for (const url of urls) {
			await guide.load(url, source.userAgent).catch((error) => {
				failed = true;
				console.warn(`TV guide of ${source.name}: ${messageOf(error)}`);
			});
			if (!current()) return true;
		}
		guide.finish();
		if (guide.channels) {
			this.#guide = guide;
			this.guideAt = Date.now();
		}
		console.log(`TV guide of ${source.name}: ${guide.channels} channels`);
		return guide.channels > 0 || !failed;
	}

	#refreshWhenOld() {
		const old = (at: number, age: number) => Date.now() - at > age;
		if (this.active && !this.loading && (old(this.#catalog?.fetchedAt ?? 0, CATALOG_AGE) || old(this.#guideAsked, GUIDE_AGE))) void this.open(this.active.id);
	}

	/** Every item that can be asked for, by its public id. */
	#index() {
		this.#entries.clear();
		if (this.#kept) this.keep(this.#kept);
		for (const { sourceId, item } of this.#favorites) {
			const source = this.sources.find((s) => s.id === sourceId);
			if (source) this.#entries.set(this.idOf(source, item), { source, item });
		}
		const source = this.active;
		if (!source || !this.#catalog) return;
		for (const list of [this.#catalog.live, this.#catalog.movies, this.#catalog.series]) for (const item of list) this.#entries.set(this.idOf(source, item), { source, item });
	}

	/** What's playing can still be asked for when another source is opened. */
	keep(entry: Entry) {
		this.#kept = entry;
		this.#entries.set(this.idOf(entry.source, entry.item), entry);
	}

	// ── Items ────────────────────────────────────────────────────────────

	find(id: unknown): Entry {
		const entry = this.#entries.get(String(id));
		if (!entry) throw new UserError('This item is no longer in the list.');
		return entry;
	}

	get counts() {
		return { live: this.#catalog?.live.length ?? 0, movies: this.#catalog?.movies.length ?? 0, series: this.#catalog?.series.length ?? 0, favorites: this.#favorites.length };
	}

	#section(section: Section): Entry[] | Item[] {
		if (section === 'favorites') return this.#favorites.flatMap((f) => this.sources.filter((s) => s.id === f.sourceId).map((source) => ({ source, item: f.item })));
		return this.#catalog?.[section] ?? [];
	}

	groups(section: Section): string[] {
		return section === 'favorites' ? [] : [...new Set((this.#section(section) as Item[]).map((i) => i.group))];
	}

	list(section: Section, search: string, group: string, offset: number) {
		const words = search.toLowerCase().split(/\s+/).filter(Boolean);
		const matches = (this.#section(section) as (Entry | Item)[])
			.map((e) => ('item' in e ? e : { source: this.active!, item: e }))
			.filter(({ item }) => {
				const name = item.name.toLowerCase();
				return (!group || item.group === group) && words.every((w) => name.includes(w));
			});
		return { total: matches.length, items: matches.slice(offset, offset + PAGE).map((e) => this.show(e)) };
	}

	show({ source, item }: Entry): PublicItem {
		const id = this.idOf(source, item);
		const upcoming = item.kind === 'live' && source.id === this.active?.id ? (this.#guide?.upcoming(item) ?? []) : [];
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
			const schedule = source.id === this.active?.id ? (this.#guide?.upcoming(item).slice(0, 40) ?? []) : [];
			if (schedule.length || source.kind !== 'xtream') return { schedule };
			return { schedule: (await shortGuide(source, item).catch(() => [])).filter((p) => p.stop > Date.now()) };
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
					this.#entries.set(this.idOf(source, episode), { source, item: episode });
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
