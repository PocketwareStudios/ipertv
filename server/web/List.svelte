<script lang="ts">
	import { tick, untrack } from 'svelte';
	import { clock } from '../../src/lib/format.ts';
	import { focusFirst } from './keys.ts';
	import { get, house, type PublicItem, type Section } from './house.svelte.ts';

	let { section, onopen, tv = false }: { section: Section; onopen: (item: PublicItem) => void; tv?: boolean } = $props();

	let search = $state('');
	let group = $state('');
	let groups = $state.raw<string[]>([]);
	let items = $state.raw<PublicItem[]>([]);
	let total = $state(0);
	let busy = $state(true);
	let error = $state('');
	let asked = 0;

	async function ask(offset: number) {
		const turn = ++asked;
		busy = true;
		try {
			const page = await get<{ total: number; items: PublicItem[] }>('items', { section, search, group, offset: String(offset) });
			if (turn !== asked) return;
			items = offset ? [...items, ...page.items] : page.items;
			total = page.total;
			error = '';
			if (tv && document.activeElement === document.body) {
				await tick();
				focusFirst(document);
			}
		} catch (e) {
			if (turn === asked) error = (e as Error).message;
		}
		if (turn === asked) busy = false;
	}

	$effect(() => {
		void [search, group, section, house.version];
		const timer = setTimeout(() => ask(0), untrack(() => items.length) ? 200 : 0);
		return () => clearTimeout(timer);
	});
	$effect(() => {
		void house.version;
		get<string[]>('groups', { section }).then((list) => (groups = list), () => {});
	});
	// What's on now changes with time.
	$effect(() => {
		if (section !== 'live' && section !== 'favorites') return;
		const timer = setInterval(() => {
			if (!document.hidden && items.length <= 60) void ask(0);
		}, 60_000);
		return () => clearInterval(timer);
	});

	/** Loads the next page when the end comes near. */
	function atEnd(node: HTMLElement) {
		const observer = new IntersectionObserver(([entry]) => entry.isIntersecting && !busy && items.length < total && void ask(items.length), { rootMargin: '600px' });
		observer.observe(node);
		return { destroy: () => observer.disconnect() };
	}

	async function favorite(item: PublicItem) {
		if (await house.post('favorite', { id: item.id })) await ask(0);
	}
	const share = (item: PublicItem) => (item.now ? ((Date.now() - item.now.start) / (item.now.stop - item.now.start)) * 100 : 0);
</script>

<div class="filters">
	<input class="grow" type="search" placeholder="Search" aria-label="Search" bind:value={search} />
	{#if groups.length > 1}
		<select aria-label="Group" bind:value={group}>
			<option value="">All groups</option>
			{#each groups as name (name)}<option>{name}</option>{/each}
		</select>
	{/if}
</div>

{#if error}<p class="error">{error}</p>{/if}
<ul class="list">
	{#each items as item (item.id)}
		{@const on = house.state?.playing?.id === item.id}
		<li class:on>
			<button class="row" onclick={() => onopen(item)} aria-current={on}>
				<span class="logo">{#if item.logo}<img src={item.logo} alt="" loading="lazy" onerror={(e) => (e.currentTarget as HTMLElement).remove()} />{/if}</span>
				<span class="grow">
					<strong>{item.name}</strong>
					{#if item.now}
						<span class="dim">{item.now.title}{#if item.next}{` · ${clock(item.next.start)} ${item.next.title}`}{/if}</span>
						<span class="meter"><span style:width="{share(item)}%"></span></span>
					{:else}<span class="dim">{item.group}</span>{/if}
				</span>
			</button>
			<button class="star" aria-label={item.favorite ? `Remove ${item.name} from favorites` : `Add ${item.name} to favorites`} aria-pressed={item.favorite} onclick={() => favorite(item)}
				>{item.favorite ? '★' : '☆'}</button
			>
		</li>
	{/each}
</ul>
{#if !items.length && !error}
	<p class="dim empty">
		{busy || house.state?.loading ? 'Loading…' : search || group ? 'Nothing matches.' : section === 'favorites' ? 'Tap ☆ next to a channel to keep it here.' : 'Nothing here.'}
	</p>
{/if}
<div use:atEnd></div>
