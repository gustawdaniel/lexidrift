<script lang="ts">
	import type { Snippet } from 'svelte';
	import Section, { type Tab } from '#lib/ui/shell/Section.svelte';
	import Filters from '#lib/ui/stats/Filters.svelte';
	let { children }: { children: Snippet } = $props();
	const tabs: Tab[] = [
		{ href: '/stats', label: 'Overview', about: 'How is it going, and what is coming next?' },
		{ href: '/stats/memory', label: 'Memory', about: 'How many words do you remember, and for how long?' },
		{ href: '/stats/mistakes', label: 'Mistakes', about: 'Why do you get things wrong, and what helps?' },
		{ href: '/stats/time', label: 'Time', about: 'Where does your time go, and are you getting faster?' },
		{ href: '/stats/scheduler', label: 'Scheduler', about: 'Does the model choose the right moment to ask you?' }
	];
</script>

<Section title="Progress" {tabs}>
	{#snippet actions()}<Filters />{/snippet}
	{@render children()}
</Section>
