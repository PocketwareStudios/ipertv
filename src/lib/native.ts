// The app's own native modules (macos/Sources/IPerTV).
import { callNative, onNativeEvent } from 'svelte-appkit/modules';
import type { Engine } from './playback.ts';
import type { Item, Programme } from './types.ts';

export async function readJSON<T>(name: string): Promise<T | undefined> {
	const text = await callNative<string | undefined>('storage', 'read', name);
	if (!text) return undefined;
	try {
		return JSON.parse(text) as T;
	} catch {
		console.warn(`${name} is damaged: ignored`);
		return undefined;
	}
}

export const writeJSON = (name: string, value: unknown) => callNative<void>('storage', 'write', name, JSON.stringify(value));
export const removeFile = (name: string) => callNative<void>('storage', 'remove', name);

export interface NowNext {
	now?: Programme;
	next?: Programme;
}

const channel = (item: Item) => ({ id: item.epgId ?? '', name: item.name });

export const guide = {
	load: (sourceId: string, urls: string[], userAgent?: string, force = false) =>
		callNative<number>('guide', 'load', sourceId, urls, userAgent ?? null, force),
	now: (sourceId: string, items: Item[]) => callNative<(NowNext | null)[]>('guide', 'now', sourceId, items.map(channel)),
	schedule: (sourceId: string, item: Item) => callNative<Programme[]>('guide', 'schedule', sourceId, channel(item))
};

export interface SharingStatus {
	/** The addresses, unless this Mac has no network. */
	page?: string;
	stream?: string;
	/** The page's address as a QR code (a data: URL). */
	qr?: string;
	/** Devices that got some video in the last seconds. */
	watching: number;
}

/** See SharingModule.swift. */
export const sharing = {
	start: (code: string) => callNative<void>('sharing', 'start', code),
	stop: () => callNative<void>('sharing', 'stop'),
	setTitle: (title: string | null) => callNative<void>('sharing', 'setTitle', title),
	status: () => callNative<SharingStatus>('sharing', 'status'),
	copy: (text: string) => callNative<void>('sharing', 'copy', text)
};

export type PlayerState = 'loading' | 'playing' | 'paused' | 'ended' | 'failed';

export interface Stream {
	url: string;
	userAgent?: string;
	referrer?: string;
}

export interface Track {
	id: number;
	name: string;
}

export interface Tracks {
	audio: Track[];
	subtitles: Track[];
	audioTrack: number;
	/** -1: none. */
	subtitleTrack: number;
}

export interface Time {
	position: number;
	/** 0 for a live stream. */
	duration: number;
}

type On<T> = (fn: (event: T) => void) => () => void;
const on = <T>(event: string): On<T> => (fn) => onNativeEvent('player', event, fn);

/** See PlayerModule.swift. `id` in the events is the one given to `load`. */
export const player = {
	load: (stream: Stream & { id: number; engine: Engine; position: number }) => callNative<void>('player', 'load', stream),
	stop: () => callNative<void>('player', 'stop'),
	togglePause: () => callNative<void>('player', 'togglePause'),
	seek: (seconds: number) => callNative<void>('player', 'seek', seconds),
	setVolume: (volume: number) => callNative<void>('player', 'setVolume', volume),
	setAudioTrack: (id: number) => callNative<void>('player', 'setAudioTrack', id),
	setSubtitleTrack: (id: number) => callNative<void>('player', 'setSubtitleTrack', id),
	setFullScreen: (full: boolean) => callNative<void>('player', 'setFullScreen', full),
	externalPlayers: () => callNative<string[]>('player', 'externalPlayers'),
	openExternal: (name: string, stream: Stream) => callNative<void>('player', 'openExternal', { ...stream, player: name }),
	onState: on<{ id: number; state: PlayerState; message?: string }>('state'),
	onTime: on<Time & { id: number }>('time'),
	onProgress: on<Time & { id: number }>('progress'),
	onTracks: on<Tracks & { id: number }>('tracks'),
	onFullScreen: on<{ on: boolean }>('fullScreen')
};
