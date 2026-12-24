<script lang="ts">
	import type { Snippet } from 'svelte';
	import Section, { type Tab } from '#lib/ui/shell/Section.svelte';
	let { children }: { children: Snippet } = $props();
	const tabs: Tab[] = [
		{ href: '/write', label: 'New text', about: 'Turn words you only understand into words you use.' },
		{ href: '/write/texts', label: 'My texts', about: 'Everything you wrote, with the corrections.' }
	];
</script>

<Section title="Write" {tabs}><div class="max-w-3xl">{@render children()}</div></Section>
