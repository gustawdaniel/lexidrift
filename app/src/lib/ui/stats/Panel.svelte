<script lang="ts">
	import type { Snippet } from 'svelte';
	let { title, hint, children }: { title: string; hint?: string; children: Snippet } = $props();
</script>

<section class="rounded-xl border border-line bg-panel p-4">
	<h2 class="label-caps mb-1">{title}</h2>
	{#if hint}<p class="mb-3 text-xs text-faint">{hint}</p>{/if}
	{@render children()}
</section>
