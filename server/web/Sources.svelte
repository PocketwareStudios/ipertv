<script lang="ts">
	import { house } from './house.svelte.ts';

	let { onadded }: { onadded: () => void } = $props();
	let kind = $state('m3u-url');
	let busy = $state(false);
	let removing = $state('');

	async function add(event: SubmitEvent) {
		event.preventDefault();
		const form = event.currentTarget as HTMLFormElement;
		busy = true;
		const added = await house.post('sources/add', { ...Object.fromEntries(new FormData(form)), kind });
		busy = false;
		if (added) {
			form.reset();
			onadded();
		}
	}
</script>

{#each house.state?.sources ?? [] as source (source.id)}
	<div class="card bar">
		<div class="grow">
			<strong>{source.name}</strong>
			<p class="dim">{source.kind === 'xtream' ? 'Xtream Codes' : 'Playlist link'}{source.active ? ' · in use' : ''}</p>
		</div>
		{#if removing === source.id}
			<button onclick={() => (removing = '')}>Keep</button>
			<button class="danger" onclick={() => house.post('sources/remove', { id: source.id })}>Remove with its favorites</button>
		{:else}
			<button onclick={() => house.post('sources/open', { id: source.id, refresh: true })}>{source.active ? 'Refresh' : 'Use'}</button>
			<button onclick={() => (removing = source.id)}>Remove…</button>
		{/if}
	</div>
{/each}

<form class="card" onsubmit={add}>
	<h2>Add a source</h2>
	<label>Kind <select bind:value={kind}><option value="m3u-url">Playlist link (M3U)</option><option value="xtream">Xtream Codes</option></select></label>
	<label>{kind === 'xtream' ? 'Server address' : 'Playlist address'} <input name="url" inputmode="url" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="http://…" required /></label>
	{#if kind === 'xtream'}
		<label>Username <input name="username" autocapitalize="off" autocorrect="off" autocomplete="off" required /></label>
		<label>Password <input name="password" type="password" autocomplete="off" required /></label>
	{/if}
	<label>Name (optional) <input name="name" /></label>
	<details>
		<summary>More</summary>
		<label>TV guide address, XMLTV <input name="epgUrl" inputmode="url" autocapitalize="off" placeholder="http://…" /></label>
		<label>User-Agent <input name="userAgent" autocapitalize="off" /></label>
	</details>
	<button class="primary" disabled={busy}>{busy ? 'Adding…' : 'Add source'}</button>
	<p class="dim">Kept on the server only: no device gets the address or the password back. Use sources you have the right to watch.</p>
</form>
