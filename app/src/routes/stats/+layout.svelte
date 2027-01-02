<script lang="ts">
	import type { Snippet } from 'svelte';
	import { page } from '$app/state';
	import Section, { type Tab } from '#lib/ui/shell/Section.svelte';
	import Filters from '#lib/ui/stats/Filters.svelte';
	let { children }: { children: Snippet } = $props();
	const tabs: Tab[] = [
		{ href: '/stats', label: 'Overview', about: 'How is it going, and what is coming next?' },
		{ href: '/stats/day', label: 'Daily review', about: 'Which words changed today, and how does the day compare?' },
		{ href: '/stats/active', label: 'Active words', about: 'Which words can you use yourself, and which do you only understand?' },
		{ href: '/stats/memory', label: 'Memory', about: 'How many words do you remember, and for how long?' },
		{ href: '/stats/mistakes', label: 'Mistakes', about: 'Why do you get things wrong, and what helps?' },
		{ href: '/stats/time', label: 'Time', about: 'Where does your time go, and are you getting faster?' },
		{ href: '/stats/scheduler', label: 'Scheduler', about: 'Does the model choose the right moment to ask you?' }
	];
</script>

<Section title="Progress" {tabs}>
	{#snippet actions()}<Filters period={page.url.pathname !== '/stats/active' && page.url.pathname !== '/stats/day'} />{/snippet}
	{@render children()}
</Section>
