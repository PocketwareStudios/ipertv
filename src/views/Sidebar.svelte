<script lang="ts">
	import { app, type Section } from '../lib/app.svelte.ts';
	import { shorten } from '../lib/format.ts';
	import { color } from '../lib/theme.ts';

	const sections = $derived.by(() => {
		const list: { id: Section; label: string }[] = [{ id: 'live', label: 'Live TV' }];
		if (app.catalog?.movies.length) list.push({ id: 'movies', label: 'Movies' });
		if (app.catalog?.series.length) list.push({ id: 'series', label: 'Series' });
		return [...list, { id: 'favorites', label: 'Favorites' }, { id: 'recent', label: 'Recent' }, { id: 'sharing', label: app.sharing ? 'Sharing · on' : 'Sharing' }, { id: 'sources', label: 'Sources' }] as typeof list;
	});

	// The pop-up menu works with labels, which must differ: number the sources that share a name.
	const names = $derived(
		app.sources.map((s, i) => {
			const twins = app.sources.slice(0, i).filter((o) => o.name === s.name).length;
			return shorten(s.name, 18) + (twins ? ` (${twins + 1})` : '');
		})
	);

	function openSource(name: string) {
		const source = app.sources[names.indexOf(name)];
		if (!source || source.id === app.activeId) return;
		app.section = 'live';
		void app.open(source);
	}
</script>

<box width={170} padding={12} gap={6} background={color.sidebar}>
	<text size={18} weight="bold">IPerTV</text>
	{#if app.sources.length}
		<select options={names} value={names[app.sources.findIndex((s) => s.id === app.activeId)]} onchange={(e) => openSource(e.currentTarget.value)}></select>
	{/if}
	{#each sections as section (section.id)}
		{@const on = app.section === section.id}
		<button
			bezel={false}
			padding={8}
			radius={7}
			size={14}
			weight={on ? 'semibold' : 'regular'}
			color={on ? color.accent : 'label'}
			background={on ? color.selected : '#00000000'}
			hoverBackground={on ? color.selected : color.hover}
			onclick={() => {
				app.section = section.id;
				app.wide = false;
			}}>{section.label}</button
		>
	{/each}
	<box grow></box>
	{#if app.guideStatus}<text size={11} color="secondary">{shorten(app.guideStatus, 120)}</text>{/if}
</box>
