import { defineConfig } from 'vite';
import { svelteAppKit } from 'svelte-appkit/vite';

// Builds dist/app.js, the one script the native host loads. `dedupe`: svelte-appkit is linked from
// its own checkout, which has its own copy of Svelte; the app must run on a single one.
export default defineConfig({
	plugins: [svelteAppKit()],
	resolve: { dedupe: ['svelte'] }
});
