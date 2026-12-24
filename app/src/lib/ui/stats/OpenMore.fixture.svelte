<script lang="ts">
	import type { Snippet } from 'svelte';
	// Tylko do testów: szczegółowe wykresy od razu otwarte; liczba w etykiecie musi się zgadzać z zawartością
	let { count, children }: { count: number; children: Snippet } = $props();
</script>

<div data-count={count}>{@render children()}</div>
