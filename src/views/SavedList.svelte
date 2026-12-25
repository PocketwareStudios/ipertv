<script lang="ts">
	import { app, keyOf } from '../lib/app.svelte.ts';
	import { color } from '../lib/theme.ts';
	import type { Saved } from '../lib/types.ts';
	import ItemRow from './ItemRow.svelte';
	import Pager from './Pager.svelte';

	let { section }: { section: 'favorites' | 'recent' } = $props();

	const ROWS = 50;
	let page = $state(0);
	const all = $derived(section === 'favorites' ? app.favorites : app.history);
	const pages = $derived(Math.max(1, Math.ceil(all.length / ROWS)));
	const at = $derived(Math.min(page, pages - 1));
	const shown = $derived(all.slice(at * ROWS, (at + 1) * ROWS));

	const KIND = { live: 'Live', movie: 'Movie', series: 'Series', episode: 'Episode' };
	function note({ item, sourceId }: Saved) {
		const source = app.sources.find((s) => s.id === sourceId);
		return [item.kind === 'episode' ? item.group : KIND[item.kind], source?.name].filter(Boolean).join(' · ');
	}
	const fraction = (s: Saved) => (s.position && s.duration ? s.position / s.duration : undefined);
</script>

<box gap={10} padding={14} grow background={color.panel}>
	<box direction="row" gap={10}>
		<text size={20} weight="bold" grow>{section === 'favorites' ? 'Favorites' : 'Recent'}</text>
		{#if section === 'recent' && all.length}<button onclick={() => app.clearHistory()}>Clear</button>{/if}
	</box>
	{#key at}
		<scroll gap={6} grow>
			{#each shown as saved (keyOf(saved.sourceId, saved.item))}
				{@const source = app.sources.find((s) => s.id === saved.sourceId)}
				{#if source}<ItemRow {source} item={saved.item} note={note(saved)} fraction={section === 'recent' ? fraction(saved) : undefined} />{/if}
			{:else}
				<text color="secondary">{section === 'favorites' ? 'Press ☆ next to a channel to keep it here.' : 'What you watch appears here.'}</text>
			{/each}
		</scroll>
	{/key}
	<Pager page={at} {pages} onchange={(p) => (page = p)} />
</box>
