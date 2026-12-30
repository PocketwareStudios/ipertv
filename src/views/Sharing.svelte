<script lang="ts">
	import { app } from '../lib/app.svelte.ts';
	import { sharing, type SharingStatus } from '../lib/native.ts';
	import { color } from '../lib/theme.ts';

	let status = $state.raw<SharingStatus>({ watching: 0 });
	let busy = $state(false);
	let copied = $state('');

	// The Mac's address and the devices that watch can change at any time.
	$effect(() => {
		if (!app.sharing) return;
		const update = async () => (status = await sharing.status());
		void update();
		const timer = setInterval(update, 3000);
		return () => clearInterval(timer);
	});

	async function toggle() {
		busy = true;
		await app.setSharing(!app.sharing);
		busy = false;
	}

	function copy(text: string) {
		void sharing.copy(text);
		copied = text;
	}
</script>

{#snippet address(title: string, text: string, help: string)}
	<box gap={4}>
		<text weight="semibold">{title}</text>
		<box direction="row" gap={8}>
			<text size={14} color={color.accent}>{text}</text>
			<button onclick={() => copy(text)}>{copied === text ? 'Copied' : 'Copy'}</button>
			<box grow></box>
		</box>
		<text size={12} color="secondary">{help}</text>
	</box>
{/snippet}

<box gap={14} padding={20} grow background={color.panel}>
	<text size={20} weight="bold">Sharing</text>
	<scroll gap={16} grow>
		<box gap={10} padding={16} radius={12} background={color.card}>
			<text size={15} weight="semibold">Watch on the other devices of the house</text>
			<text size={13} color="secondary"
				>They show what this Mac plays, through one connection to your provider. Everyone sees the same channel: choose it here.</text
			>
			<box direction="row" gap={10}>
				<button disabled={busy} onclick={toggle}>{app.sharing ? 'Stop sharing' : 'Start sharing'}</button>
				<text size={12} color={color.error} grow>{app.sharingError}</text>
			</box>
		</box>

		{#if app.sharing}
			<box gap={14} padding={16} radius={12} background={color.card}>
				{#if status.page && status.stream && status.qr}
					<box direction="row" gap={16}>
						<box padding={8} radius={8} background="#ffffff"><img src={status.qr} alt="QR code of the page" width={130} height={130} /></box>
						<box gap={6} grow>
							<text weight="semibold">{status.watching === 1 ? '1 device is watching' : `${status.watching} devices are watching`}</text>
							<text size={12} color="secondary">{app.playing ? `Playing ${app.playing.item.name}` : 'Nothing is playing: choose a channel.'}</text>
							<text size={12} color="secondary">Scan the code with a phone or a tablet on the same Wi-Fi.</text>
						</box>
					</box>
					{@render address('Phone, tablet, computer', status.page, 'Open it in a web browser.')}
					{@render address('TV', status.stream, 'Open it in VLC or any app that plays a network stream.')}
				{:else}
					<text size={13} color="secondary">This Mac isn't connected to a home network.</text>
				{/if}
			</box>
			<text size={12} color="secondary"
				>Keep this Mac awake and IPerTV open. Pausing or changing the channel here does it for everyone. Anyone on your network who has the address can watch.</text
			>
		{/if}
	</scroll>
</box>
