import type { PublicItem, Section } from '../src/library.ts';
import type { Programme } from '../../src/lib/types.ts';

export type { PublicItem, Section, Programme };

export interface HouseState {
	sources: { id: string; name: string; kind: string; active: boolean }[];
	loading: boolean;
	error: string;
	counts: Record<Section, number>;
	/** When the TV guide was loaded. */
	guide: number;
	playing?: PublicItem;
	status: 'idle' | 'starting' | 'playing' | 'ended' | 'failed';
	message: string;
	ready: boolean;
	run: number;
	position: number;
	duration: number;
	tracks: { index: number; name: string }[];
	audio?: number;
	watching: number;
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

export const get = async <T>(path: string, query: Record<string, string> = {}) =>
	answer<T>(await fetch(`./api/${path}?${new URLSearchParams(query)}`, { signal: AbortSignal.timeout(20_000) }));

/** What the server is doing: the same for everyone in the house. */
class House {
	state = $state.raw<HouseState | null>(null);
	/** The server doesn't answer. */
	lost = $state(false);
	error = $state('');
	/** Changes when lists have to be asked for again. */
	version = $state(0);
	/** Changes when a channel is chosen on this device. */
	picked = $state(0);
	#asked = 0;

	constructor() {
		void this.#poll();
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
		const list = (s: HouseState | null) => JSON.stringify([s?.counts, s?.sources, s?.loading, s?.guide]);
		this.state = state;
		if (list(before) !== list(state)) this.version++;
	}

	async post(path: string, body: Record<string, unknown> = {}): Promise<boolean> {
		this.error = '';
		try {
			const response = await fetch(`./api/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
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
