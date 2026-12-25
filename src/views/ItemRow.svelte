<script lang="ts">
	import { app, keyOf } from '../lib/app.svelte.ts';
	import { shorten } from '../lib/format.ts';
	import { CLICK_RADIUS, color } from '../lib/theme.ts';
	import type { Item, Source } from '../lib/types.ts';

	let { source, item, note = '', fraction }: { source: Source; item: Item; note?: string; fraction?: number } = $props();

	const key = $derived(keyOf(source.id, item));
	const favorite = $derived(app.favoriteKeys.has(key));
	const on = $derived(app.selected !== null && keyOf(app.selected.source.id, app.selected.item) === key);
	const BAR = 160;
</script>

<box direction="row" gap={10} padding={8} radius={CLICK_RADIUS} background={on ? color.selected : color.card}>
	{#if item.logo}
		<img src={item.logo} alt={`Logo of ${item.name}`} width={40} height={40} radius={4} />
	{:else}
		<box width={40} height={40} radius={4} background={color.hover}></box>
	{/if}
	<box gap={3} align="start" grow>
		<button bezel={false} size={14} weight="medium" color={on ? color.accent : 'label'} onclick={() => app.select(source, item)}
			>{shorten(item.name, 38)}</button
		>
		{#if note}<text size={12} color="secondary">{shorten(note, 46)}</text>{/if}
		{#if fraction !== undefined}
			<box direction="row" width={BAR} height={3} radius={1.5} background={color.hover}>
				<box width={Math.max(1, Math.round(BAR * Math.min(1, Math.max(0, fraction))))} height={3} radius={1.5} background={color.accent}></box>
			</box>
		{/if}
	</box>
	{#if item.kind !== 'episode'}
		<button bezel={false} size={17} padding={4} color={favorite ? color.accent : 'secondary'} onclick={() => app.toggleFavorite(source, item)}
			>{favorite ? '★' : '☆'}</button
		>
	{/if}
</box>
