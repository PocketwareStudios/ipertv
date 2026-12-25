<script lang="ts">
	import { app, keyOf } from '../lib/app.svelte.ts';
	import { clock, day, duration, shorten } from '../lib/format.ts';
	import { resumeAt } from '../lib/playback.ts';
	import { CLICK_RADIUS, color } from '../lib/theme.ts';
	import type { Item, Source } from '../lib/types.ts';
	import Controls from './Controls.svelte';

	let { source, item }: { source: Source; item: Item } = $props();

	const WIDTH = 520;
	const playing = $derived(app.playing);
	const wide = $derived(app.wide || app.fullScreen);
	const favorite = $derived(app.favoriteKeys.has(keyOf(source.id, item)));

	let time = $state(Date.now());
	$effect(() => {
		const timer = setInterval(() => (time = Date.now()), 30_000);
		return () => clearInterval(timer);
	});
	// The guide may arrive after the channel was opened.
	$effect(() => {
		if (app.guideVersion) void app.loadSchedule();
	});
	const schedule = $derived(app.schedule.filter((p) => p.stop > time));

	const seasons = $derived(app.details?.seasons ?? []);
	let chosen = $state('');
	const season = $derived(seasons.find((s) => s.name === chosen) ?? seasons[0]);

	function resumeLabel(target: Item): string {
		const saved = app.progress(source, target);
		const at = resumeAt(saved?.position, saved?.duration);
		return at ? `Resume at ${duration(at)}` : '';
	}
	const resume = $derived(resumeLabel(item));
	/** What the buttons that open another app act on. */
	const target = $derived(playing?.item ?? (item.kind === 'series' ? undefined : item));
</script>

<box gap={10} padding={app.fullScreen ? 0 : 14} width={wide ? undefined : WIDTH} grow={wide} background={app.fullScreen ? color.video : color.sidebar}>
	{#if !app.fullScreen}<box direction="row" gap={8}>
		<text size={17} weight="bold" grow>{shorten(item.name, 60)}</text>
		{#if playing}<button onclick={() => (app.wide = !app.wide)}>{app.wide ? 'Smaller' : 'Larger'}</button>{/if}
		<button onclick={() => app.close()}>Close</button>
	</box>{/if}

	{#if playing}
		<!-- PlayerModule.swift finds this image by its alt text and puts the video on it. -->
		<box background={color.video} radius={app.fullScreen ? 0 : 8} grow={wide} height={wide ? undefined : 277}>
			<img alt="Video player" grow />
		</box>
		{#if playing.now?.engine === 'vlc' && playing.state !== 'failed'}<Controls {playing} />{/if}
		{#if app.fullScreen}
			<!-- Only the video and its controls. -->
		{:else if playing.state === 'failed'}
			<text size={13} color={color.error}>{`Can't play this stream. ${playing.message ?? ''}`}</text>
			<text size={12} color="secondary">The channel may be off the air, or your account in use on another device.</text>
		{:else}
			<text size={12} color="secondary"
				>{(playing.item.id === item.id ? '' : `${shorten(playing.item.name, 50)} · `) +
					{ loading: 'Loading…', playing: 'Playing', paused: 'Paused', ended: 'Ended' }[playing.state]}</text
			>
		{/if}
	{/if}

	{#if !app.fullScreen}<box direction="row" gap={8}>
		{#if item.kind === 'movie' && !playing}
			<button onclick={() => app.play(source, item)}>{resume || 'Play'}</button>
			{#if resume}<button onclick={() => app.play(source, item, true)}>From the start</button>{/if}
		{:else if playing?.state === 'failed' || playing?.state === 'ended'}
			<button onclick={() => app.play(source, playing.item)}>{playing.state === 'failed' ? 'Try again' : 'Play again'}</button>
		{:else if playing?.now?.engine === 'system' && playing.state !== 'loading'}
			<button onclick={() => app.useVLC()}>No sound or picture?</button>
		{/if}
		{#if item.kind !== 'episode'}
			<button onclick={() => app.toggleFavorite(source, item)}>{favorite ? '★ Favorite' : '☆ Add to favorites'}</button>
		{/if}
		{#if target}
			{#each app.externalPlayers as name (name)}
				<button onclick={() => app.openExternal(name, source, target)}>{`Open in ${name}`}</button>
			{/each}
		{/if}
		<box grow></box>
	</box>{/if}
	{#if app.detailsError}<text size={12} color={color.error}>{app.detailsError}</text>{/if}

	{#if !wide}
		{#key item.id}
			<scroll gap={8} grow>
				{#if item.kind === 'live'}
					{#each schedule as programme (programme.start)}
						{@const on = programme.start <= time}
						<box gap={4} padding={10} radius={8} background={on ? color.selected : color.card}>
							<text size={12} color="secondary"
								>{`${on ? 'Now' : day(programme.start, time)} · ${clock(programme.start)} – ${clock(programme.stop)}`}</text
							>
							<text weight="semibold">{programme.title}</text>
							{#if programme.desc}<text size={12} color="secondary">{shorten(programme.desc, 220)}</text>{/if}
						</box>
					{:else}
						<text size={12} color="secondary">No programme information for this channel.</text>
					{/each}
				{:else}
					{#if app.details?.facts.length}<text size={12} color="secondary">{app.details.facts.join(' · ')}</text>{/if}
					{#if app.details?.plot}<text size={13}>{app.details.plot}</text>{/if}
					{#if item.kind === 'series'}
						{#if season}
							<select options={seasons.map((s) => s.name)} value={season.name} onchange={(e) => (chosen = e.currentTarget.value)}></select>
							{#each season.episodes as episode (episode.id)}
								{@const on = playing?.item.id === episode.id}
								<box direction="row" gap={8} padding={9} radius={CLICK_RADIUS} background={on ? color.selected : color.card}>
									<button bezel={false} size={13} color={on ? color.accent : 'label'} onclick={() => app.play(source, episode)}
										>{shorten(episode.name, 44)}</button
									>
									<box grow></box>
									<text size={11} color="secondary">{resumeLabel(episode)}</text>
								</box>
							{/each}
						{:else if !app.detailsError}
							<text size={12} color="secondary">{app.details ? 'No episodes.' : 'Loading…'}</text>
						{/if}
					{/if}
				{/if}
			</scroll>
		{/key}
	{/if}
</box>
