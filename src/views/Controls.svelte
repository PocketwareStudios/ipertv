<script lang="ts">
	// The controls of the VLC engine, which only draws the video (Apple's player brings its own).
	import { app } from '../lib/app.svelte.ts';
	import { duration, shorten } from '../lib/format.ts';
	import { player, type Track } from '../lib/native.ts';
	import type { PlayerState } from '../lib/native.ts';

	let { playing }: { playing: { state: PlayerState } } = $props();

	// While the slider is held, it follows the hand, not the video.
	let held = $state<number | null>(null);
	const position = $derived(held ?? app.time.position);

	const NONE = 'No subtitles';
	/** The pop-up menu works with labels, which must differ. */
	const label = (track: Track, i: number) => `${i + 1}. ${shorten(track.name, 26)}`;
	const audio = $derived(app.tracks?.audio ?? []);
	const subtitles = $derived(app.tracks?.subtitles ?? []);
	const audioLabels = $derived(audio.map(label));
	const subtitleLabels = $derived([NONE, ...subtitles.map(label)]);
</script>

<box gap={6} padding={app.fullScreen ? 10 : 0}>
	{#if app.time.duration > 0}
		<box direction="row" gap={8}>
			<text size={11} color="secondary">{duration(position)}</text>
			<slider
				grow
				min={0}
				max={app.time.duration}
				value={position}
				oninput={(e) => (held = e.currentTarget.value)}
				onchange={(e) => {
					held = null;
					app.seek(e.currentTarget.value);
				}}
			/>
			<text size={11} color="secondary">{duration(app.time.duration)}</text>
		</box>
	{/if}
	<box direction="row" gap={8}>
		<button disabled={playing.state === 'loading' || playing.state === 'ended'} onclick={() => player.togglePause()}
			>{playing.state === 'paused' ? 'Resume' : 'Pause'}</button
		>
		<text size={11} color="secondary">Volume</text>
		<slider width={80} min={0} max={100} value={app.volume} oninput={(e) => app.setVolume(e.currentTarget.value)} />
		<box grow></box>
		<button onclick={() => app.setFullScreen(!app.fullScreen)}>{app.fullScreen ? 'Exit' : 'Full screen'}</button>
	</box>
	{#if audio.length > 1 || subtitles.length}
		<box direction="row" gap={8}>
			{#if audio.length > 1}
				<select
					width={220}
					options={audioLabels}
					value={audioLabels[audio.findIndex((t) => t.id === app.tracks?.audioTrack)]}
					onchange={(e) => player.setAudioTrack(audio[audioLabels.indexOf(e.currentTarget.value)].id)}
				></select>
			{/if}
			{#if subtitles.length}
				<select
					width={220}
					options={subtitleLabels}
					value={subtitleLabels[subtitles.findIndex((t) => t.id === app.tracks?.subtitleTrack) + 1]}
					onchange={(e) => player.setSubtitleTrack(subtitles[subtitleLabels.indexOf(e.currentTarget.value) - 1]?.id ?? -1)}
				></select>
			{/if}
			<box grow></box>
		</box>
	{/if}
</box>
