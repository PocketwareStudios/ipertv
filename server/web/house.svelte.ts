import type { PublicItem, Section } from '../src/library.ts';
import type { Programme } from '../../src/lib/types.ts';

export type { PublicItem, Section, Programme };

export interface HouseState {
	/** `limit`: channels at once; `allowed`: what the provider says of it. */
	sources: { id: string; name: string; kind: string; active: boolean; limit: number; allowed?: number }[];
	loading: boolean;
	error: string;
	counts: Record<Section, number>;
	/** When the TV guide was loaded. */
	guide: number;
	playing?: PublicItem;
	status: 'idle' | 'starting' | 'playing' | 'ended' | 'failed';
	message: string;
	ready: boolean;
	/** The number of the latest segment. */
	last: number;
	stream?: number;
	run: string;
	position: number;
	duration: number;
	tracks: { index: number; name: string }[];
	audio?: number;
	watching: number;
	/** What else plays in the house. */
	others: { item: PublicItem; devices: string[] }[];
	tv: boolean;
	busy?: Busy;
}

/** All connections of a source are taken. */
export interface Busy {
	source: string;
	limit: number;
	streams: { id: number; name: string; devices: string[]; mine: boolean }[];
}

export interface Details {
	schedule?: Programme[];
	plot?: string;
	facts?: string[];
	seasons?: { name: string; episodes: PublicItem[] }[];
}

async function answer<T>(response: Response): Promise<T> {
	const value = await response.json().catch(() => ({}));
	if (!response.ok) throw new Error(value.error ?? 'The server had a problem.');
	return value as T;
}

/** `#tv`: the whole screen, used with arrow keys, for the TV the server is plugged into. */
export const tv = location.hash === '#tv';

/** Private windows may refuse to keep anything. */
const kept = {
	get: (key: string) => { try { return localStorage.getItem(key) ?? ''; } catch { return ''; } },
	set: (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* asked again next time */ } }
};

export const me = tv ? 'tv' : kept.get('me') || Array.from(crypto.getRandomValues(new Uint8Array(9)), (n) => (n % 36).toString(36)).join('');
if (!tv) kept.set('me', me);

function deviceName() {
	if (tv) return 'TV';
	const agent = navigator.userAgent;
	// Android says it's Linux, too.
	const name = ['iPhone', 'iPad', 'Android', 'Macintosh', 'Windows', 'Linux'].find((n) => agent.includes(n));
	// An iPad says it's a Mac.
	if (name === 'Macintosh') return navigator.maxTouchPoints > 1 ? 'iPad' : 'Mac';
	return name === 'Android' && !/Mobile/.test(agent) ? 'Tablet' : name === 'Android' ? 'Phone' : (name ?? 'Browser');
}
const NAME = deviceName();
const who = () => ({ me, name: NAME, on: house.on, source: house.source });

export const get = async <T>(path: string, query: Record<string, string> = {}) =>
	answer<T>(await fetch(`./api/${path}?${new URLSearchParams({ ...who(), ...query })}`, { signal: AbortSignal.timeout(20_000) }));

/** What the server is doing, for the device that is chosen for. */
class House {
	state = $state.raw<HouseState | null>(null);
	/** The server doesn't answer. */
	lost = $state(false);
	error = $state('');
	/** Changes when lists have to be asked for again. */
	version = $state(0);
	/** Changes when a channel is chosen on this device. */
	picked = $state(0);
	/** The device to choose for: this one, or the TV. */
	on = $state(me);
	/** The source this device looks at. */
	source = kept.get('source');
	busy = $state.raw<Busy & { id: string } | null>(null);
	#asked = 0;

	constructor() {
		// Once `house` is there.
		queueMicrotask(() => void this.#poll());
		document.addEventListener('visibilitychange', () => {
			if (!document.hidden) void this.refresh();
		});
	}

	async #poll() {
		await this.refresh();
		// Often while something starts, so it shows as soon as it's there.
		setTimeout(() => this.#poll(), this.state?.status === 'starting' || (this.state?.status === 'playing' && !this.state.ready) ? 400 : 2500);
	}

	async refresh() {
		const turn = ++this.#asked;
		try {
			const state = await get<HouseState>('state');
			if (turn === this.#asked) this.#take(state);
			this.lost = false;
		} catch {
			this.lost = true;
		}
	}

	#take(state: HouseState) {
		const before = this.state;
		// The TV was turned off.
		if (this.on !== me && !state.tv) this.on = me;
		this.source = state.sources.find((s) => s.active)?.id ?? '';
		kept.set('source', this.source);
		const list = (s: HouseState | null) => JSON.stringify([s?.counts, s?.sources, s?.loading, s?.guide]);
		this.state = state;
		if (list(before) !== list(state)) this.version++;
	}

	/** Another device to choose for. */
	async turnTo(id: string) {
		this.on = id;
		this.busy = null;
		await this.refresh();
	}

	/** `replace`: the stream that makes room, for all who watch it. */
	async play(id: string, more: { fromStart?: boolean; replace?: number } = {}) {
		this.busy = null;
		if (!(await this.post('play', { id, ...more }))) return;
		if (this.state?.busy) this.busy = { ...this.state.busy, id };
		else this.picked++;
	}

	async post(path: string, body: Record<string, unknown> = {}): Promise<boolean> {
		this.error = '';
		try {
			const response = await fetch(`./api/${path}?${new URLSearchParams(who())}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
			const state = await answer<HouseState>(response);
			this.#asked++;
			this.#take(state);
			return true;
		} catch (error) {
			this.error = error instanceof TypeError ? "The server doesn't answer." : (error as Error).message;
			return false;
		}
	}
}

export const house = new House();
