<script lang="ts">
	import { house, me, type Busy } from './house.svelte.ts';

	let { busy }: { busy: Busy & { id: string } } = $props();

	const where = (devices: string[]) => (devices.length ? `on ${devices.join(', ')}` : 'starting');
	/** The arrow keys go on from here; a stray Enter takes nothing from anyone. */
	const focus = (node: HTMLElement) => node.focus();
</script>

<div class="card busy" role="alertdialog" aria-label="All connections are in use">
	<p>
		<strong>{busy.source} plays {busy.limit === 1 ? 'one channel' : `${busy.limit} channels`} at a time.</strong>
		To watch another one, change what plays now{house.on === me ? '' : ' at home'}:
	</p>
	{#each busy.streams as stream (stream.id)}
		<div class="bar">
			<span class="grow"><strong>{stream.name}</strong> <span class="dim">{where(stream.devices)}</span></span>
			<button onclick={() => house.play(busy.id, { replace: stream.id })}>{stream.devices.length > 1 ? 'Change it for all' : 'Change it'}</button>
		</div>
	{/each}
	<button {@attach focus} onclick={() => (house.busy = null)}>Cancel</button>
</div>
