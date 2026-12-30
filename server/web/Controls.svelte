<script lang="ts">
	import { duration } from '../../src/lib/format.ts';
	import { house } from './house.svelte.ts';

	let { tv = false }: { tv?: boolean } = $props();

	let held = $state<number | null>(null);
	const s = $derived(house.state);
	const movie = $derived(!!s?.playing && s.playing.kind !== 'live' && s.duration > 0);

	/** With the arrow keys, waits for the last of several steps. */
	let timer: ReturnType<typeof setTimeout>;
	function seek(position: number) {
		clearTimeout(timer);
		timer = setTimeout(async () => {
			await house.post('seek', { position });
			held = null;
		}, tv ? 700 : 0);
	}
</script>

{#if s?.playing}
	<div class="bar">
		<div class="grow">
			<h1>{s.playing.name}</h1>
			<p class="dim">{s.playing.now?.title ?? s.playing.group}</p>
		</div>
		{#if s.status === 'failed' || s.status === 'idle' || s.status === 'ended'}
			<button class="primary" onclick={() => house.play(s.playing!.id)}>{s.status === 'ended' ? 'Play again' : s.status === 'idle' ? 'Resume' : 'Try again'}</button>
		{/if}
		<button onclick={() => house.post('stop')}>Stop</button>
	</div>
	{#if movie || s.tracks.length > 1}
		<div class="bar">
			{#if movie}
				<span class="dim time">{duration(held ?? s.position)}</span>
				<input
					class="grow"
					type="range"
					aria-label="Position"
					min="0"
					max={s.duration}
					step={tv ? 30 : 1}
					value={held ?? s.position}
					oninput={(e) => (held = Number(e.currentTarget.value))}
					onchange={(e) => seek(Number(e.currentTarget.value))}
				/>
				<span class="dim time">{duration(s.duration)}</span>
			{/if}
			{#if s.tracks.length > 1}
				<select aria-label="Sound track" value={s.audio} onchange={(e) => house.post('audio', { index: Number(e.currentTarget.value) })}>
					{#each s.tracks as track, i (track.index)}<option value={track.index}>{`${i + 1}. ${track.name}`}</option>{/each}
				</select>
			{/if}
		</div>
	{/if}
	{#if s.watching > 1}<p class="dim note">{s.watching} devices are watching this together{movie || s.tracks.length > 1 ? `: ${movie ? 'moving or changing the sound' : 'changing the sound'} does it for all` : ''}.</p>{/if}
{/if}
