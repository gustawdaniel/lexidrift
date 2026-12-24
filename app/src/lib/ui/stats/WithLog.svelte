<script lang="ts">
	import type { Snippet } from 'svelte';
	import { stats } from '#lib/stats/state.svelte.js';
	// Wczytanie, błąd i pusty stan w jednym miejscu dla wszystkich ekranów z danymi
	let { children }: { children: Snippet } = $props();
	$effect(() => void stats.load());
</script>

{#if stats.error}
	<div class="notice-bad flex flex-wrap items-center justify-between gap-3">
		<span>Could not load your history: {stats.error}</span>
		<button type="button" class="btn" onclick={() => stats.load(true)}>Try again</button>
	</div>
{:else if !stats.log}
	<div class="h-80 animate-pulse rounded-2xl bg-sunken" aria-label="Loading your history"></div>
{:else if !stats.log.answers.length && !stats.log.cards.length}
	<div class="card space-y-4 p-8">
		<p class="text-muted">Nothing to show yet. Your answers appear here after the first session.</p>
		<a href="/" class="btn-primary">Start learning</a>
	</div>
{:else}
	{#if stats.log.truncated}<p class="mb-4 text-sm text-warn">Showing the latest 100,000 answers.</p>{/if}
	{@render children()}
{/if}
