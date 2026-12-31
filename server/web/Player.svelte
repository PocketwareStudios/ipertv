<script lang="ts">
	import { untrack } from 'svelte';
	import Hls from 'hls.js/light';
	import Controls from './Controls.svelte';
	import { house, me } from './house.svelte.ts';

	let { tv = false }: { tv?: boolean } = $props();

	let video: HTMLVideoElement;
	let hls: Hls | undefined;
	/** The browser wants a tap before it plays sound. */
	let blocked = $state(false);

	const s = $derived(house.state);
	const run = $derived(s?.run);
	const ready = $derived(!!s?.ready);
	const waiting = $derived(s?.status === 'starting' || (s?.status === 'playing' && !s.ready));

	// Safari's own player does AirPlay; other browsers need hls.js.
	const native = /apple/i.test(navigator.vendor) && document.createElement('video').canPlayType('application/vnd.apple.mpegurl') !== '';

	function load() {
		unload();
		let recovered = 0;
		const address = `./s/${s!.stream}/live.m3u8?me=${me}`;
		if (native) video.src = address;
		else {
			hls = new Hls({ liveSyncDurationCount: 2, liveMaxLatencyDurationCount: 8, maxLiveSyncPlaybackRate: 1.05 });
			hls.on(Hls.Events.ERROR, (_, error) => {
				if (error.fatal || error.type === Hls.ErrorTypes.MEDIA_ERROR) console.warn(`player: ${error.details}${error.fatal ? ', fatal' : ''}`, error.error?.message ?? '');
				if (!error.fatal) return;
				// Once in a while: an error that comes right back needs a new start.
				if (error.type === Hls.ErrorTypes.MEDIA_ERROR && Date.now() - recovered > 10_000) {
					recovered = Date.now();
					hls?.recoverMediaError();
				} else {
					hls?.stopLoad();
					failed = true;
				}
			});
			hls.loadSource(address);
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
		const on = ready;
		// The state is another one every few seconds: only these two may start the player over.
		untrack(() => (on ? load() : unload()));
		return unload;
	});

	/**
	 * Starts over when the picture has stood still for a while, though it was not paused. Not before the server has
	 * more to show: that would only play the last seconds again.
	 */
	let failed = false;
	let last = 0;
	let still = 0;
	let shown = 0;
	$effect(() => {
		const timer = setInterval(() => {
			const stuck = ready && s?.status === 'playing' && !blocked && !video.paused && video.currentTime === last;
			last = video.currentTime;
			still = stuck || failed ? still + 1 : 0;
			if (!still) shown = s?.last ?? 0;
			if (still >= 4 && ready && (failed || s!.last >= shown + 2)) {
				still = 0;
				load();
			}
		}, 2000);
		return () => clearInterval(timer);
	});

	const message = $derived(
		house.lost ? "The server doesn't answer." : s?.status === 'failed' ? s.message : waiting ? 'Starting…' : s?.status === 'ended' ? '' : s?.status === 'idle' ? s.message || (tv ? 'Pick a channel.' : 'Nothing is playing.') : ''
	);
</script>

<div class="player">
	<div class="screen">
		<!-- svelte-ignore a11y_media_has_caption -->
		<video bind:this={video} controls={ready && !tv} playsinline onplaying={() => (blocked = false)}></video>
		{#if message}<p class="over" role="status">{message}</p>{/if}
		{#if blocked && ready}<button class="over primary big" onclick={start}>Play</button>{/if}
	</div>
	{#if !tv}<Controls />{/if}
</div>
