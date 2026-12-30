<script lang="ts">
	import Hls from 'hls.js/light';
	import { duration } from '../../src/lib/format.ts';
	import { house } from './house.svelte.ts';

	let { tv = false }: { tv?: boolean } = $props();

	let video: HTMLVideoElement;
	let hls: Hls | undefined;
	/** The browser wants a tap before it plays sound. */
	let blocked = $state(false);
	let held = $state<number | null>(null);

	const s = $derived(house.state);
	const run = $derived(s?.run);
	const ready = $derived(!!s?.ready);
	const movie = $derived(!!s?.playing && s.playing.kind !== 'live' && s.duration > 0);
	const waiting = $derived(s?.status === 'starting' || (s?.status === 'playing' && !s.ready));

	// Safari's own player does AirPlay; other browsers need hls.js.
	const native = /apple/i.test(navigator.vendor) && document.createElement('video').canPlayType('application/vnd.apple.mpegurl') !== '';

	function load() {
		unload();
		if (native) video.src = './live.m3u8';
		else {
			hls = new Hls({ liveSyncDurationCount: 2, liveMaxLatencyDurationCount: 8, maxLiveSyncPlaybackRate: 1.05 });
			hls.on(Hls.Events.ERROR, (_, error) => {
				if (!error.fatal) return;
				if (error.type === Hls.ErrorTypes.MEDIA_ERROR) hls?.recoverMediaError();
				else failed = true;
			});
			hls.loadSource('./live.m3u8');
			hls.attachMedia(video);
		}
		start();
	}
	function unload() {
		hls?.destroy();
		hls = undefined;
		failed = false;
		if (video.src) {
			video.removeAttribute('src');
			video.load();
		}
	}
	function start() {
		video.play().then(
			() => (blocked = false),
			(error) => (blocked = error.name === 'NotAllowedError')
		);
	}

	// A new channel starts right away, instead of after what was still to be shown of the one before.
	$effect(() => {
		void run;
		if (ready) load();
		else unload();
		return unload;
	});

	/** Starts over when the picture has stood still for a while, though it was not paused. */
	let failed = false;
	let last = 0;
	let still = 0;
	$effect(() => {
		const timer = setInterval(() => {
			const stuck = ready && s?.status === 'playing' && !blocked && !video.paused && video.currentTime === last;
			last = video.currentTime;
			still = stuck || failed ? still + 1 : 0;
			if (still >= 4 && ready) {
				still = 0;
				load();
			}
		}, 2000);
		return () => clearInterval(timer);
	});

	const message = $derived(
		house.lost ? "The server doesn't answer." : s?.status === 'failed' ? s.message : waiting ? 'Starting…' : s?.status === 'ended' ? '' : s?.status === 'idle' ? s.message || 'Nothing is playing.' : ''
	);
</script>

<div class="player" class:tv>
	<div class="screen">
		<!-- svelte-ignore a11y_media_has_caption -->
		<video bind:this={video} controls={ready && !tv} playsinline onplaying={() => (blocked = false)}></video>
		{#if message}<p class="over" role="status">{message}</p>{/if}
		{#if blocked && ready}<button class="over primary big" onclick={start}>Play</button>{/if}
	</div>
	{#if !tv && s?.playing}
		<div class="bar">
			<div class="grow">
				<h1>{s.playing.name}</h1>
				<p class="dim">{s.playing.now?.title ?? s.playing.group}</p>
			</div>
			{#if s.status === 'failed' || s.status === 'idle' || s.status === 'ended'}
				<button class="primary" onclick={() => house.post('play', { id: s.playing!.id })}>{s.status === 'ended' ? 'Play again' : s.status === 'idle' ? 'Resume' : 'Try again'}</button>
			{/if}
			<button onclick={() => house.post('stop')}>Stop</button>
		</div>
		{#if movie || s.tracks.length > 1}
			<div class="bar">
				{#if movie}
					<span class="dim time">{duration(held ?? s.position)}</span>
					<input
						class="grow"
						type="range"
						aria-label="Position"
						min="0"
						max={s.duration}
						value={held ?? s.position}
						oninput={(e) => (held = Number(e.currentTarget.value))}
						onchange={async (e) => {
							await house.post('seek', { position: Number(e.currentTarget.value) });
							held = null;
						}}
					/>
					<span class="dim time">{duration(s.duration)}</span>
				{/if}
				{#if s.tracks.length > 1}
					<select aria-label="Sound track" value={s.audio} onchange={(e) => house.post('audio', { index: Number(e.currentTarget.value) })}>
						{#each s.tracks as track, i (track.index)}<option value={track.index}>{`${i + 1}. ${track.name}`}</option>{/each}
					</select>
				{/if}
			</div>
		{/if}
		{#if s.watching > 1}<p class="dim note">{s.watching} devices are watching: what you change here changes for all of them.</p>{/if}
	{/if}
</div>
