<script lang="ts">
	import { tick, type Snippet } from 'svelte';
	import Controls from './Controls.svelte';
	import { house } from './house.svelte.ts';
	import { focusFirst, move } from './keys.ts';
	import Player from './Player.svelte';

	let { browse, back }: { browse: Snippet; back: () => boolean } = $props();

	let menu: HTMLElement;
	let asked = $state(false);
	let pointer = $state(false);
	let last: HTMLElement | null = null;

	const active = $derived(house.state?.status === 'starting' || house.state?.status === 'playing');
	const playing = $derived(house.state?.playing?.id);
	/** Always there when there's no picture to look at. */
	const open = $derived(asked || !active || !!house.busy);

	// The list opens on the channel that plays, and stays where it was as long as that's the same.
	$effect(() => {
		void playing;
		last = null;
	});
	// A new channel, chosen here or on a phone, gets the whole screen.
	$effect(() => {
		void [playing, active, house.picked];
		asked = false;
	});
	$effect(() => {
		if (!open) return;
		void tick().then(() => (last?.isConnected ? last.focus() : focusFirst(menu)));
	});

	function close() {
		asked = false;
		house.busy = null;
	}
	let menuTimer: ReturnType<typeof setTimeout>;
	let pointerTimer: ReturnType<typeof setTimeout>;
	function used() {
		clearTimeout(menuTimer);
		menuTimer = setTimeout(close, 30_000);
	}
	function moved() {
		used();
		pointer = true;
		clearTimeout(pointerTimer);
		pointerTimer = setTimeout(() => (pointer = false), 3000);
	}

	function onkeydown(event: KeyboardEvent) {
		if (event.altKey || event.ctrlKey || event.metaKey) return;
		used();
		const { key, target } = event;
		const arrow = key.startsWith('Arrow');
		const leave = key === 'Escape' || key === 'BrowserBack' || key === 'GoBack';
		if (!open) {
			if (!arrow && !leave && key !== 'Enter' && key !== ' ') return;
			event.preventDefault();
			asked = true;
		} else if (leave) {
			event.preventDefault();
			if (house.busy) house.busy = null;
			else if (back()) void tick().then(() => focusFirst(menu));
			else close();
		} else if (arrow) {
			// Left and right belong to what is typed, and to the position of a movie.
			if (target instanceof HTMLInputElement && (key === 'ArrowLeft' || key === 'ArrowRight')) return;
			event.preventDefault();
			move(menu, key);
		}
	}
</script>

<svelte:window {onkeydown} onmousemove={moved} />

<div class="tv" class:still={!pointer}>
	<section class="menu" bind:this={menu} inert={!open} aria-label="Channels" onfocusin={(e) => open && (last = e.target as HTMLElement)}>
		<div>
			<Controls tv />
			{@render browse()}
		</div>
	</section>
	{#if pointer && !open}<button class="hint" onclick={() => (asked = true)}>Channels</button>{/if}
	<Player tv />
</div>
