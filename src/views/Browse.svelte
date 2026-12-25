<script lang="ts">
	import { app, keyOf } from '../lib/app.svelte.ts';
	import { clock, shorten } from '../lib/format.ts';
	import type { NowNext } from '../lib/native.ts';
	import { CLICK_RADIUS, color } from '../lib/theme.ts';
	import type { Item } from '../lib/types.ts';
	import ItemRow from './ItemRow.svelte';
	import Pager from './Pager.svelte';

	let { section }: { section: 'live' | 'movies' | 'series' } = $props();

	const ALL = 'All groups';
	const ROWS = 50;
	const POSTERS = 48;
	const title = $derived({ live: 'Live TV', movies: 'Movies', series: 'Series' }[section]);

	let group = $state(ALL);
	let query = $state('');
	let page = $state(0);

	const items = $derived(app.catalog?.[section] ?? []);
	const groups = $derived([ALL, ...new Set(items.map((i) => i.group))]);
	const found = $derived.by(() => {
		const words = query.toLowerCase().split(/\s+/).filter(Boolean);
		return items.filter((i) => {
			if (group !== ALL && i.group !== group) return false;
			if (!words.length) return true;
			const name = i.name.toLowerCase();
			return words.every((w) => name.includes(w));
		});
	});
	const pageSize = $derived(section === 'live' ? ROWS : POSTERS);
	const pages = $derived(Math.max(1, Math.ceil(found.length / pageSize)));
	const shown = $derived(found.slice(Math.min(page, pages - 1) * pageSize, (Math.min(page, pages - 1) + 1) * pageSize));

	const columns = $derived(app.selected ? 3 : 7);
	const posterRows = $derived.by(() => {
		const rows: Item[][] = [];
		for (let i = 0; i < shown.length; i += columns) rows.push(shown.slice(i, i + columns));
		return rows;
	});

	// What's on, for the channels of this page: again each minute, and when a guide arrives.
	let now = $state.raw<{ items: Item[]; list: (NowNext | null)[] }>({ items: [], list: [] });
	let time = $state(Date.now());
	$effect(() => {
		const timer = setInterval(() => (time = Date.now()), 60_000);
		return () => clearInterval(timer);
	});
	$effect(() => {
		void time;
		void app.guideVersion;
		const asked = shown;
		if (section !== 'live' || !asked.length) return;
		let dropped = false;
		app.now(asked).then(
			(list) => {
				if (!dropped) now = { items: asked, list };
			},
			() => {}
		);
		return () => (dropped = true);
	});
	const programme = (index: number) => (now.items === shown ? now.list[index] : null);

	function note(index: number): string {
		const on = programme(index);
		if (on?.now) return on.now.title;
		if (on?.next) return `${clock(on.next.start)} ${on.next.title}`;
		return group === ALL ? shown[index].group : '';
	}
	function fraction(index: number): number | undefined {
		const on = programme(index)?.now;
		return on && (time - on.start) / (on.stop - on.start);
	}
</script>

<box gap={10} padding={14} grow background={color.panel}>
	<box direction="row" gap={10}>
		<text size={20} weight="bold">{title}</text>
		<text size={12} color="secondary" grow>{app.catalog ? `${found.length}` : ''}</text>
		{#if app.active && app.active.kind !== 'm3u-file'}
			<button disabled={app.loading} onclick={() => app.active && app.open(app.active, true)}>{app.loading ? 'Loading…' : 'Refresh'}</button>
		{/if}
	</box>
	<box direction="row" gap={8}>
		<input
			placeholder={`Search ${title}`}
			value={query}
			grow
			oninput={(e) => {
				query = e.currentTarget.value;
				page = 0;
			}}
		/>
		<select
			options={groups}
			value={group}
			width={190}
			onchange={(e) => {
				group = e.currentTarget.value;
				page = 0;
			}}
		></select>
	</box>
	{#if app.error}<text size={12} color={color.error}>{app.error}</text>{/if}

	{#key `${group} ${query} ${page}`}
		<scroll gap={6} grow>
			{#if app.loading && !app.catalog}
				<text color="secondary">Loading…</text>
			{:else if !app.active}
				<text color="secondary">Add a source to start.</text>
			{:else if !found.length}
				<text color="secondary">Nothing found.</text>
			{:else if section === 'live'}
				{#each shown as item, index (item.id)}
					<ItemRow source={app.active} {item} note={note(index)} fraction={fraction(index)} />
				{/each}
			{:else}
				{#each posterRows as row (row[0].id)}
					<box direction="row" gap={10} align="start">
						{#each row as item (item.id)}
							{@const on = app.selected?.item.id === item.id && app.selected.source.id === app.active.id}
							<box width={130} gap={6} padding={8} radius={CLICK_RADIUS} align="start" background={on ? color.selected : color.card}>
								{#if item.logo}
									<img src={item.logo} alt={`Poster of ${item.name}`} width={114} height={165} radius={5} fit="cover" />
								{:else}
									<box width={114} height={165} radius={5} background={color.hover}></box>
								{/if}
								<button bezel={false} size={12} weight="medium" onclick={() => app.active && app.select(app.active, item)}
									>{shorten(item.name, 16)}</button
								>
								<text size={11} color="secondary"
									>{`${app.favoriteKeys.has(keyOf(app.active.id, item)) ? '♥ ' : ''}${item.rating ? `★ ${item.rating}` : ' '}`}</text
								>
							</box>
						{/each}
						<box grow></box>
					</box>
				{/each}
			{/if}
		</scroll>
	{/key}
	<Pager page={Math.min(page, pages - 1)} {pages} onchange={(p) => (page = p)} />
</box>
