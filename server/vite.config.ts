import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';

// Two builds, both into dist-server/: the web page, and with `--ssr src/main.ts` the server as a single file,
// so the Linux box needs Node and ffmpeg but no packages.
export default defineConfig(({ isSsrBuild }) => ({
	root: import.meta.dirname,
	base: './',
	plugins: [svelte({ configFile: false })],
	build: isSsrBuild
		? { outDir: '../dist-server', emptyOutDir: false, target: 'node18', rollupOptions: { output: { entryFileNames: 'server.mjs' } } }
		: { outDir: '../../dist-server/web', emptyOutDir: true, target: 'es2022', chunkSizeWarningLimit: 900 },
	...(!isSsrBuild && { root: `${import.meta.dirname}/web` })
}));
