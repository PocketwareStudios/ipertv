<script lang="ts">
	import { house } from './house.svelte.ts';

	let { onadded }: { onadded: () => void } = $props();
	let kind = $state('m3u-url');
	let busy = $state(false);
	let removing = $state('');
	const KINDS: Record<string, string> = { 'm3u-url': 'Playlist link (M3U)', xtream: 'Xtream Codes', portal: 'Portal (MAC address)' };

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
			<p class="dim">{KINDS[source.kind]}{source.active ? ' · in use' : ''}{source.allowed ? ` · the provider allows ${source.allowed} at once` : ''}</p>
		</div>
		<label class="limit"
			>Channels at once
			<select value={source.limit} onchange={(e) => house.post('sources/limit', { id: source.id, limit: Number(e.currentTarget.value) })}>
				{#each Array.from({ length: Math.min(source.allowed ?? 8, 20) }, (_, i) => i + 1) as n (n)}<option value={n}>{n}</option>{/each}
			</select>
		</label>
		{#if removing === source.id}
			<button onclick={() => (removing = '')}>Keep</button>
			<button class="danger" onclick={() => house.post('sources/remove', { id: source.id })}>Remove with its favorites</button>
		{:else}
			<button onclick={() => house.post('sources/open', { id: source.id, refresh: true })}>{source.active ? 'Refresh' : 'Use'}</button>
			<button onclick={() => (removing = source.id)}>Remove…</button>
		{/if}
	</div>
{/each}
{#if house.state?.sources.length}
	<p class="dim explain">Channels at once: how many different channels your plan plays at the same time. Most play one. With more than your plan has, the provider refuses, or cuts another device off.</p>
{/if}

<form class="card" onsubmit={add}>
	<h2>Add a source</h2>
	<label>Kind <select bind:value={kind}>{#each Object.entries(KINDS) as [value, label] (value)}<option {value}>{label}</option>{/each}</select></label>
	<label>{kind === 'xtream' ? 'Server address' : kind === 'portal' ? 'Portal address' : 'Playlist address'} <input name="url" inputmode="url" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="http://…" required /></label>
	{#if kind === 'xtream'}
		<label>Username <input name="username" autocapitalize="off" autocorrect="off" autocomplete="off" required /></label>
		<label>Password <input name="password" type="password" autocomplete="off" required /></label>
	{/if}
	{#if kind === 'portal'}
		<label>MAC address your provider has for you <input name="mac" autocapitalize="characters" autocorrect="off" autocomplete="off" spellcheck="false" placeholder="00:1A:79:…" required /></label>
	{/if}
	<label>Name (optional) <input name="name" /></label>
	<details>
		<summary>More</summary>
		<label>TV guide address, XMLTV <input name="epgUrl" inputmode="url" autocapitalize="off" placeholder="http://…" /></label>
		<label>User-Agent <input name="userAgent" autocapitalize="off" /></label>
	</details>
	<button class="primary" disabled={busy}>{busy ? 'Adding…' : 'Add source'}</button>
	<p class="dim">Kept on the server only: no device gets the address, the password or the MAC address back. Use sources you have the right to watch.</p>
</form>
