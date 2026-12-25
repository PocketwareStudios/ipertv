<script lang="ts">
	// Native lists aren't recycled, so long ones are shown a page at a time.
	let { page, pages, onchange }: { page: number; pages: number; onchange: (page: number) => void } = $props();
</script>

{#if pages > 1}
	<box direction="row" gap={8}>
		<button disabled={page === 0} onclick={() => onchange(page - 1)}>Previous</button>
		<text size={12} color="secondary">{`Page ${page + 1} of ${pages}`}</text>
		<button disabled={page >= pages - 1} onclick={() => onchange(page + 1)}>Next</button>
	</box>
{/if}
