<script lang="ts">
	import { house, type PublicItem, type Section } from './house.svelte.ts';
	import Item from './Item.svelte';
	import List from './List.svelte';
	import Player from './Player.svelte';
	import Sources from './Sources.svelte';
	import Tv from './Tv.svelte';

	/** `#tv`: the whole screen, used with arrow keys, for the TV the server is plugged into. */
	const tv = location.hash === '#tv';
	let tab = $state<Section | 'sources'>('live');
	let opened = $state.raw<PublicItem | null>(null);

	const s = $derived(house.state);
	const tabs = $derived.by(() => {
		const list: { id: Section | 'sources'; label: string }[] = [{ id: 'live', label: 'Live TV' }];
		if (s?.counts.movies) list.push({ id: 'movies', label: 'Movies' });
		if (s?.counts.series) list.push({ id: 'series', label: 'Series' });
		return [...list, { id: 'favorites' as const, label: 'Favorites' }, { id: 'sources' as const, label: 'Sources' }];
	});
	$effect(() => {
		if (s && !s.sources.length) tab = 'sources';
	});
	$effect(() => {
		document.title = s?.playing && s.status !== 'idle' ? `${s.playing.name} · IPerTV` : 'IPerTV';
	});

	function open(item: PublicItem) {
		opened = item.kind === 'live' ? null : item;
		if (item.kind !== 'live') return;
		house.picked++;
		// On the TV, choosing what plays already goes back to its picture.
		if (tv && s?.playing?.id === item.id && (s.status === 'playing' || s.status === 'starting')) return;
		void house.post('play', { id: item.id });
	}
	/** Leaves a movie or series; false when there's nothing to leave. */
	function back() {
		if (!opened) return false;
		opened = null;
		return true;
	}
</script>

{#snippet browse()}
	<nav>
		{#each tabs as t (t.id)}
			<button aria-current={tab === t.id ? 'page' : undefined} onclick={() => { tab = t.id; opened = null; house.error = ''; }}>{t.label}</button>
		{/each}
	</nav>
	{#if house.error || s?.error}<p class="error" role="alert">{house.error || s?.error}</p>{/if}
	{#if tab === 'sources'}
		<Sources onadded={() => (tab = 'live')} />
	{:else if opened}
		<Item item={opened} onclose={() => (opened = null)} />
	{:else if s}
		{#key tab}<List section={tab} {tv} onopen={open} />{/key}
	{/if}
{/snippet}

{#if tv}
	<Tv {browse} {back} />
{:else}
	<main class:idle={!s?.playing}>
		<section class="stage">
			{#if s?.playing || house.lost}<Player />{/if}
			{#if s?.playing?.kind === 'live'}
				<details class="guide"><summary>Programme</summary>{#key `${s.playing.id} ${house.version}`}<Item item={s.playing} onclose={() => {}} />{/key}</details>
			{/if}
		</section>
		<section class="browse">
			{@render browse()}
		</section>
	</main>
{/if}
