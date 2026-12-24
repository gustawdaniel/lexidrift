<script lang="ts">
	import type { Snippet } from 'svelte';
	// Szczegółowe wykresy: widoczne na życzenie i liczone dopiero po otwarciu
	let { count, children }: { count: number; children: Snippet } = $props();
	let open = $state(false);
</script>

<details bind:open>
	<summary class="btn list-none">{open ? 'Hide' : 'Show'} {count} more detailed charts</summary>
	{#if open}<div class="mt-4 space-y-4">{@render children()}</div>{/if}
</details>
