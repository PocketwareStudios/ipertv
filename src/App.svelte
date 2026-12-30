<script lang="ts">
	import { app } from './lib/app.svelte.ts';
	import Browse from './views/Browse.svelte';
	import Pane from './views/Pane.svelte';
	import SavedList from './views/SavedList.svelte';
	import Sharing from './views/Sharing.svelte';
	import Sidebar from './views/Sidebar.svelte';
	import Sources from './views/Sources.svelte';
</script>

<box direction="row" align="fill" grow>
	{#if !app.fullScreen}<Sidebar />{/if}
	{#if app.ready && !((app.wide || app.fullScreen) && app.selected)}
		{#if app.section === 'sources'}
			<Sources />
		{:else if app.section === 'sharing'}
			<Sharing />
		{:else if app.section === 'favorites' || app.section === 'recent'}
			{#key app.section}
				<SavedList section={app.section} />
			{/key}
		{:else}
			{#key `${app.activeId} ${app.section}`}
				<Browse section={app.section} />
			{/key}
		{/if}
	{/if}
	{#if app.selected}
		<Pane source={app.selected.source} item={app.selected.item} />
	{/if}
</box>
