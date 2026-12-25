import { keepScreenAwake } from 'svelte-appkit/device';
import { parseM3U } from './m3u.ts';
import { guide, player, readJSON, removeFile, writeJSON, type NowNext, type PlayerState, type Time, type Tracks } from './native.ts';
import { attempts, externalUrl, resumeAt, type Attempt } from './playback.ts';
import type { Catalog, Details, Item, Programme, Saved, Source } from './types.ts';
import { guideUrl, loadCatalog, loadDetails, shortGuide, signIn } from './xtream.ts';

export type Section = 'live' | 'movies' | 'series' | 'favorites' | 'recent' | 'sources';

/** After this long, a source is loaded again when it's opened. */
const CATALOG_AGE = 12 * 3600 * 1000;
const HISTORY_LENGTH = 100;

export const keyOf = (sourceId: string, item: Item) => `${sourceId}/${item.id}`;
export const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

interface Playing {
	source: Source;
	item: Item;
	/** Names this load in the player's events. */
	id: number;
	now?: Attempt;
	/** What's left to try if this one fails. */
	rest: Attempt[];
	/** Where it was asked to start, in seconds. */
	from: number;
	state: PlayerState;
	message?: string;
}

/** Catalogs can hold tens of thousands of items: `$state.raw` keeps them plain objects. */
class App {
	ready = $state(false);
	section = $state<Section>('live');
	sources = $state.raw<Source[]>([]);
	activeId = $state('');
	catalog = $state.raw<Catalog | null>(null);
	loading = $state(false);
	error = $state('');
	guideStatus = $state('');
	/** Changes when a guide has been loaded, for what depends on its content. */
	guideVersion = $state(0);

	favorites = $state.raw<Saved[]>([]);
	history = $state.raw<Saved[]>([]);

	selected = $state.raw<{ source: Source; item: Item } | null>(null);
	details = $state.raw<Details | null>(null);
	detailsError = $state('');
	schedule = $state.raw<Programme[]>([]);
	playing = $state.raw<Playing | null>(null);
	/** The video takes the whole window, next to the sidebar. */
	wide = $state(false);
	/** The window is full screen, with only the video and its controls. */
	fullScreen = $state(false);
	/** For the controls the page draws (the VLC engine). */
	time = $state.raw<Time>({ position: 0, duration: 0 });
	tracks = $state.raw<Tracks | null>(null);
	volume = $state(100);
	externalPlayers = $state.raw<string[]>([]);

	active = $derived(this.sources.find((s) => s.id === this.activeId));
	favoriteKeys = $derived(new Set(this.favorites.map((f) => keyOf(f.sourceId, f.item))));
	#progress = $derived(new Map(this.history.map((h) => [keyOf(h.sourceId, h.item), h])));

	/** Answers for a source or an item that's no longer the one shown are dropped. */
	#opening = 0;
	#selecting = 0;
	#guides = new Set<string>();

	async start() {
		player.onState((e) => this.#playerState(e));
		player.onProgress((e) => this.#playerProgress(e));
		player.onTime((e) => {
			if (e.id === this.playing?.id) this.time = e;
		});
		player.onTracks((e) => {
			if (e.id === this.playing?.id) this.tracks = e;
		});
		player.onFullScreen((e) => (this.fullScreen = e.on && this.playing !== null));
		const [sources, favorites, history, externalPlayers, settings] = await Promise.all([
			readJSON<Source[]>('sources'),
			readJSON<Saved[]>('favorites'),
			readJSON<Saved[]>('history'),
			player.externalPlayers(),
			readJSON<{ activeId: string }>('settings')
		]);
		this.sources = sources ?? [];
		this.favorites = favorites ?? [];
		this.history = history ?? [];
		this.externalPlayers = externalPlayers;
		this.ready = true;
		const first = this.sources.find((s) => s.id === settings?.activeId) ?? this.sources[0];
		if (first) await this.open(first);
		else this.section = 'sources';
	}

	// ── Sources ──────────────────────────────────────────────────────────

	/** Checks a new source by loading it, then saves and opens it. Throws when it doesn't work. */
	async add(source: Source, fileText?: string) {
		if (source.kind === 'xtream') await signIn(source);
		const catalog = await this.#fetch(source, fileText);
		if (!catalog.live.length && !catalog.movies.length && !catalog.series.length) throw new Error('This source has no channels.');
		await writeJSON(`catalog-${source.id}`, catalog);
		this.sources = [...this.sources, source];
		await writeJSON('sources', this.sources);
		this.section = 'live';
		await this.open(source);
	}

	async remove(source: Source) {
		if (this.selected?.source.id === source.id) this.close();
		this.sources = this.sources.filter((s) => s.id !== source.id);
		this.favorites = this.favorites.filter((f) => f.sourceId !== source.id);
		this.history = this.history.filter((h) => h.sourceId !== source.id);
		if (this.activeId === source.id) {
			this.#opening++;
			this.activeId = '';
			this.catalog = null;
			this.loading = false;
			this.error = '';
			this.guideStatus = '';
		}
		await Promise.all([
			writeJSON('sources', this.sources),
			writeJSON('favorites', this.favorites),
			writeJSON('history', this.history),
			removeFile(`catalog-${source.id}`)
		]);
		if (!this.activeId && this.sources[0]) await this.open(this.sources[0]);
	}

	async #fetch(source: Source, fileText?: string): Promise<Catalog> {
		if (source.kind === 'xtream') return loadCatalog(source);
		if (source.kind === 'm3u-file') {
			if (fileText === undefined) throw new Error('Add the file again to update it.');
			return parseM3U(fileText);
		}
		const response = await fetch(source.url, { headers: source.userAgent ? { 'User-Agent': source.userAgent } : {} });
		if (!response.ok) throw new Error(`The server answered with error ${response.status}.`);
		return parseM3U(await response.text());
	}

	/** Shows a source: its saved catalog right away, then a fresh one if that's old (or `refresh`). */
	async open(source: Source, refresh = false) {
		const turn = ++this.#opening;
		const current = () => turn === this.#opening;
		if (source.id !== this.activeId) {
			this.activeId = source.id;
			this.catalog = null;
			void writeJSON('settings', { activeId: source.id });
		}
		this.error = '';
		this.guideStatus = '';
		this.loading = true;
		const saved = await readJSON<Catalog>(`catalog-${source.id}`);
		if (!current()) return;
		if (saved) this.catalog = saved;
		const old = !saved || Date.now() - saved.fetchedAt > CATALOG_AGE;
		if (source.kind !== 'm3u-file' && (refresh || old)) {
			try {
				const fresh = await this.#fetch(source);
				if (!current()) return;
				this.catalog = fresh;
				void writeJSON(`catalog-${source.id}`, fresh);
			} catch (error) {
				if (!current()) return;
				this.error = saved ? `Could not update, showing the saved list. ${messageOf(error)}` : messageOf(error);
			}
		}
		this.loading = false;
		if (this.catalog) await this.#loadGuide(source, this.catalog, refresh);
	}

	async #loadGuide(source: Source, catalog: Catalog, refresh: boolean) {
		if (this.#guides.has(source.id) && !refresh) return;
		const urls = source.epgUrl ? [source.epgUrl] : source.kind === 'xtream' ? [guideUrl(source)] : catalog.epgUrls;
		if (!urls.length) return;
		const show = (text: string) => {
			if (this.activeId === source.id) this.guideStatus = text;
		};
		show('Loading the TV guide…');
		try {
			await guide.load(source.id, urls, source.userAgent, refresh);
			this.#guides.add(source.id);
			this.guideVersion++;
			show('');
		} catch (error) {
			show(`No TV guide: ${messageOf(error)}`);
		}
	}

	now(items: Item[]): Promise<(NowNext | null)[]> {
		return guide.now(this.activeId, items);
	}

	// ── The selected item ────────────────────────────────────────────────

	async select(source: Source, item: Item) {
		const turn = ++this.#selecting;
		const current = () => turn === this.#selecting;
		this.selected = { source, item };
		this.details = null;
		this.detailsError = '';
		this.schedule = [];
		if (item.kind === 'live') {
			this.play(source, item);
			await this.loadSchedule();
			return;
		}
		if (this.playing) this.stop();
		if (item.kind === 'episode') this.play(source, item);
		else if (source.kind === 'xtream') {
			try {
				const details = await loadDetails(source, item);
				if (current()) this.details = details;
			} catch (error) {
				if (current()) this.detailsError = messageOf(error);
			}
		}
	}

	async loadSchedule() {
		const selected = this.selected;
		if (selected?.item.kind !== 'live') return;
		const { source, item } = selected;
		try {
			let list = await guide.schedule(source.id, item);
			if (!list.length && source.kind === 'xtream') list = (await shortGuide(source, item)).filter((p) => p.stop > Date.now());
			if (this.selected === selected) this.schedule = list;
		} catch (error) {
			console.warn('guide:', messageOf(error));
		}
	}

	close() {
		this.#selecting++;
		this.stop();
		this.selected = null;
		this.details = null;
		this.wide = false;
	}

	// ── Playback ─────────────────────────────────────────────────────────

	progress(source: Source, item: Item) {
		return this.#progress.get(keyOf(source.id, item));
	}

	play(source: Source, item: Item, fromStart = false) {
		const saved = this.progress(source, item);
		const from = fromStart || item.kind === 'live' ? 0 : resumeAt(saved?.position, saved?.duration);
		this.#left = this.playing;
		this.#attempt({ source, item, from }, attempts(source, item));
	}

	/** The user's way out when Apple's player shows no picture or has no sound: it doesn't report that. */
	useVLC() {
		const playing = this.playing;
		if (!playing) return;
		const from = playing.item.kind === 'live' ? 0 : this.time.position;
		this.#left = playing;
		this.#attempt({ ...playing, from }, attempts(playing.source, playing.item).filter((a) => a.engine === 'vlc'));
	}

	#lastId = 0;
	#attempt({ source, item, from }: Pick<Playing, 'source' | 'item' | 'from'>, [now, ...rest]: Attempt[]) {
		const id = ++this.#lastId;
		this.time = { position: from, duration: 0 };
		this.tracks = null;
		if (!now) {
			this.playing = { source, item, from, id, rest, state: 'failed', message: 'It has no stream.' };
			return;
		}
		this.playing = { source, item, from, id, now, rest, state: 'loading' };
		player
			.load({ id, ...now, position: from, userAgent: item.userAgent ?? source.userAgent, referrer: item.referrer })
			.catch((error) => {
				if (this.playing?.id === id) this.playing = { ...this.playing, state: 'failed', message: messageOf(error) };
			});
	}

	stop() {
		if (!this.playing) return;
		void player.stop(); // reports the last position, which is saved through `#left`
		this.#left = this.playing;
		this.playing = null;
		this.setFullScreen(false);
		void keepScreenAwake(false);
	}
	/** What was just stopped or replaced: its last progress event arrives after. */
	#left: Playing | null = null;

	#playerState(event: { id: number; state: PlayerState; message?: string }) {
		const playing = this.playing;
		if (!playing || event.id !== playing.id) return;
		// Only a stream that never started is tried another way.
		if (event.state === 'failed' && playing.state === 'loading' && playing.rest.length) {
			this.#attempt(playing, playing.rest);
			return;
		}
		if (event.state === 'playing' && playing.state === 'loading') this.#remember(playing);
		this.playing = { ...playing, state: event.state, message: event.message };
		void keepScreenAwake(event.state === 'playing');
		if (event.state === 'ended') this.#playNext(playing);
	}

	seek(position: number) {
		this.time = { ...this.time, position };
		void player.seek(position);
	}

	setVolume(volume: number) {
		this.volume = volume;
		void player.setVolume(volume);
	}

	setFullScreen(on: boolean) {
		if (on === this.fullScreen) return;
		this.fullScreen = on;
		void player.setFullScreen(on);
	}

	#playNext({ source, item }: Playing) {
		if (item.kind !== 'episode') return;
		const episodes = this.details?.seasons.flatMap((s) => s.episodes) ?? [];
		const at = episodes.findIndex((e) => e.id === item.id);
		if (at !== -1 && episodes[at + 1]) this.play(source, episodes[at + 1]);
	}

	#playerProgress(event: Time & { id: number }) {
		const from = [this.playing, this.#left].find((p) => p?.id === event.id);
		if (from && from.item.kind !== 'live' && event.duration > 0) this.#remember(from, event.position, event.duration);
	}

	#remember({ source, item }: Playing, position?: number, duration?: number) {
		if (!this.sources.some((s) => s.id === source.id)) return; // removed while it played
		const key = keyOf(source.id, item);
		const old = this.#progress.get(key);
		const entry: Saved = { sourceId: source.id, item, at: Date.now(), position: position ?? old?.position, duration: duration ?? old?.duration };
		this.history = [entry, ...this.history.filter((h) => h !== old)].slice(0, HISTORY_LENGTH);
		void writeJSON('history', this.history);
	}

	async openExternal(name: string, source: Source, item: Item) {
		const url = externalUrl(source, item);
		if (!url) return;
		this.stop(); // many accounts allow one stream at a time
		try {
			await player.openExternal(name, { url, userAgent: item.userAgent ?? source.userAgent, referrer: item.referrer });
		} catch (error) {
			this.detailsError = messageOf(error);
		}
	}

	// ── Favorites and history ────────────────────────────────────────────

	toggleFavorite(source: Source, item: Item) {
		const key = keyOf(source.id, item);
		this.favorites = this.favoriteKeys.has(key)
			? this.favorites.filter((f) => keyOf(f.sourceId, f.item) !== key)
			: [...this.favorites, { sourceId: source.id, item, at: Date.now() }];
		void writeJSON('favorites', this.favorites);
	}

	clearHistory() {
		this.history = [];
		void writeJSON('history', []);
	}
}

export const app = new App();
