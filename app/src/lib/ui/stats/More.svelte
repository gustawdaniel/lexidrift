<script lang="ts">
	import type { Snippet } from 'svelte';
	// Wszystkie wykresy są widoczne od razu. Sekcję można ręcznie zwinąć.
	let { count, children }: { count: number; children: Snippet } = $props();
	let open = $state(true);
</script>

<details bind:open>
	<summary class="btn list-none">{open ? 'Hide' : 'Show'} {count} detailed charts</summary>
	{#if open}<div class="mt-4 space-y-4">{@render children()}</div>{/if}
</details>
