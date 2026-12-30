<script lang="ts">
	import { pickFile } from 'svelte-appkit/files';
	import { app, messageOf } from '../lib/app.svelte.ts';
	import { shorten } from '../lib/format.ts';
	import { color } from '../lib/theme.ts';
	import { macAddress } from '../lib/portal.ts';
	import type { Source, SourceKind } from '../lib/types.ts';
	import { serverUrl, utf8 } from '../lib/xtream.ts';

	const KINDS: Record<string, SourceKind> = { 'Playlist link (M3U)': 'm3u-url', 'Playlist file (M3U)': 'm3u-file', 'Xtream Codes': 'xtream', 'Portal (MAC address)': 'portal' };
	const LABELS = Object.keys(KINDS);

	let label = $state(LABELS[0]);
	let name = $state('');
	let url = $state('');
	let username = $state('');
	let password = $state('');
	let mac = $state('');
	let userAgent = $state('');
	let epgUrl = $state('');
	let busy = $state(false);
	let error = $state('');
	let removing = $state('');
	const kind = $derived(KINDS[label]);

	const hostOf = (address: string) => /^https?:\/\/([^/:?#]+)/i.exec(address)?.[1] ?? 'My playlist';

	async function add() {
		error = '';
		busy = true;
		try {
			let fileText: string | undefined;
			let address = url.trim();
			let fallback = '';
			if (kind === 'm3u-file') {
				const file = await pickFile();
				if (!file) return;
				fileText = utf8(file.bytes);
				fallback = file.name.replace(/\.\w+$/, '');
				address = '';
			} else {
				if (!address) throw new Error('Enter the address.');
				address = kind === 'xtream' ? serverUrl(address) : /^https?:\/\//i.test(address) ? address : `http://${address}`;
				fallback = hostOf(address);
				if (kind === 'xtream' && (!username.trim() || !password)) throw new Error('Enter the username and the password.');
				if (kind === 'portal' && !macAddress(mac)) throw new Error('Enter the MAC address, like 00:1A:79:12:34:56.');
			}
			const source: Source = {
				id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
				kind,
				name: name.trim() || fallback,
				url: address,
				...(kind === 'xtream' && { username: username.trim(), password }),
				...(kind === 'portal' && { mac: macAddress(mac) }),
				userAgent: userAgent.trim() || undefined,
				epgUrl: epgUrl.trim() || undefined
			};
			await app.add(source, fileText);
		} catch (e) {
			error = messageOf(e);
		} finally {
			busy = false;
		}
	}

	const KIND_NAME = { 'm3u-url': 'Playlist link', 'm3u-file': 'Playlist file', xtream: 'Xtream Codes', portal: 'Portal' };
</script>

<box gap={14} padding={20} grow background={color.panel}>
	<text size={20} weight="bold">Sources</text>
	<scroll gap={16} grow>
		<box gap={8} padding={16} radius={12} background={color.card}>
			<text size={15} weight="semibold">Add a source</text>
			<select options={LABELS} value={label} onchange={(e) => (label = e.currentTarget.value)}></select>
			{#if kind !== 'm3u-file'}
				<input placeholder={`${kind === 'xtream' ? 'Server' : kind === 'portal' ? 'Portal' : 'Playlist'} address (http://…)`} value={url} oninput={(e) => (url = e.currentTarget.value)} />
			{/if}
			{#if kind === 'xtream'}
				<input placeholder="Username" value={username} oninput={(e) => (username = e.currentTarget.value)} />
				<input placeholder="Password" type="password" value={password} oninput={(e) => (password = e.currentTarget.value)} />
			{/if}
			{#if kind === 'portal'}
				<input placeholder="MAC address your provider has for you" value={mac} oninput={(e) => (mac = e.currentTarget.value)} />
			{/if}
			<input placeholder="Name (optional)" value={name} oninput={(e) => (name = e.currentTarget.value)} />
			<input placeholder="TV guide address, XMLTV (optional)" value={epgUrl} oninput={(e) => (epgUrl = e.currentTarget.value)} />
			<input placeholder="User-Agent (optional)" value={userAgent} oninput={(e) => (userAgent = e.currentTarget.value)} />
			<box direction="row" gap={10}>
				<button disabled={busy} onclick={add}>{busy ? 'Adding…' : kind === 'm3u-file' ? 'Choose a file…' : 'Add source'}</button>
				<text size={12} color={color.error} grow>{error}</text>
			</box>
		</box>

		{#each app.sources as source (source.id)}
			<box direction="row" gap={10} padding={12} radius={12} background={color.card}>
				<box gap={2} grow>
					<text weight="semibold">{source.name}</text>
					<!-- Not the playlist's address: it often holds the password. -->
					<text size={12} color="secondary">{shorten(`${KIND_NAME[source.kind]}${source.url ? ` · ${hostOf(source.url)}` : ''}`, 60)}</text>
				</box>
				{#if removing === source.id}
					<button onclick={() => (removing = '')}>Keep</button>
					<button onclick={() => app.remove(source)}>Remove with its favorites</button>
				{:else}
					<button onclick={() => (removing = source.id)}>Remove…</button>
				{/if}
			</box>
		{/each}
		<text size={12} color="secondary">IPerTV is a player: it comes with no channels. Use sources you have the right to watch.</text>
	</scroll>
</box>
