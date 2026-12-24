<script lang="ts">
	import type { Snippet } from 'svelte';
	import { page } from '$app/state';
	import { learn } from '#lib/state/learn.svelte.js';
	import Section, { type Tab } from '#lib/ui/shell/Section.svelte';
	import Filters from '#lib/ui/stats/Filters.svelte';
	let { children }: { children: Snippet } = $props();
	const tabs = $derived<Tab[]>([
		{ href: '/words', label: 'All words', about: 'Every word you have started, with its history and memory.' },
		{ href: '/words/mix-ups', label: 'Mix-ups', about: 'Pairs you confuse, and a plan to keep them apart for good.', badge: learn.duePairs.length },
		{ href: '/words/map', label: 'Frequency map', about: 'How much of the everyday language you already cover.' },
		{ href: '/words/queue', label: 'Queue', about: 'Words from your books and songs that enter your sessions first.' }
	]);
	const data = $derived(page.url.pathname === '/words' || page.url.pathname === '/words/map');
	$effect(() => void learn.loadMixedUp());
</script>

<Section title="Words" {tabs}>
	{#snippet actions()}{#if data}<Filters period={page.url.pathname === '/words'} />{/if}{/snippet}
	{@render children()}
</Section>
