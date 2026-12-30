<script lang="ts">
	import { clock, day, duration } from '../../src/lib/format.ts';
	import { resumeAt } from '../../src/lib/playback.ts';
	import { get, house, type Details, type PublicItem } from './house.svelte.ts';

	let { item, onclose }: { item: PublicItem; onclose: () => void } = $props();

	let details = $state.raw<Details | null>(null);
	let error = $state('');
	let chosen = $state('');

	$effect(() => {
		details = null;
		error = '';
		const { id } = item;
		get<Details>('details', { id }).then(
			(d) => id === item.id && (details = d),
			(e) => id === item.id && (error = e.message)
		);
	});
	const season = $derived(details?.seasons?.find((s) => s.name === chosen) ?? details?.seasons?.[0]);
	const resume = $derived(resumeAt(item.position, item.duration));
	const on = (target: PublicItem) => house.state?.playing?.id === target.id && house.state.status !== 'idle';
</script>

<div class="bar">
	<button onclick={onclose}>‹ Back</button>
	<h2 class="grow">{item.name}</h2>
</div>
{#if item.kind === 'movie'}
	<div class="bar">
		<button class="primary" onclick={() => house.post('play', { id: item.id })}>{resume ? `Resume at ${duration(resume)}` : 'Play'}</button>
		{#if resume}<button onclick={() => house.post('play', { id: item.id, fromStart: true })}>From the start</button>{/if}
	</div>
{/if}
{#if error}<p class="error">{error}</p>{/if}
{#if details?.facts?.length}<p class="dim">{details.facts.join(' · ')}</p>{/if}
{#if details?.plot}<p class="plot">{details.plot}</p>{/if}
{#if details?.schedule}
	<ul class="schedule">
		{#each details.schedule as p (p.start)}
			<li class:on={p.start <= Date.now()}>
				<span class="dim">{p.start <= Date.now() ? 'Now' : day(p.start)} · {clock(p.start)} – {clock(p.stop)}</span>
				<strong>{p.title}</strong>
				{#if p.desc}<span class="dim">{p.desc}</span>{/if}
			</li>
		{:else}<li class="dim">No programme information for this channel.</li>{/each}
	</ul>
{/if}
{#if details?.seasons && item.kind === 'series'}
	{#if season}
		{#if details.seasons.length > 1}
			<select aria-label="Season" value={season.name} onchange={(e) => (chosen = e.currentTarget.value)}>
				{#each details.seasons as s (s.name)}<option>{s.name}</option>{/each}
			</select>
		{/if}
		<ul class="list">
			{#each season.episodes as episode (episode.id)}
				{@const at = resumeAt(episode.position, episode.duration)}
				<li class:on={on(episode)}>
					<button class="row" onclick={() => house.post('play', { id: episode.id })}
						><span class="grow"><strong>{episode.name}</strong>{#if at}<span class="dim">Resume at {duration(at)}</span>{/if}</span></button
					>
				</li>
			{/each}
		</ul>
	{:else}<p class="dim">No episodes.</p>{/if}
{/if}
