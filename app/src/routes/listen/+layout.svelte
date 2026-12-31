<script lang="ts">
	import type { Snippet } from 'svelte';
	import Section, { type Tab } from '#lib/ui/shell/Section.svelte';
	let { children }: { children: Snippet } = $props();
	const tabs: Tab[] = [
		{ href: '/listen', label: 'Daily mixes', about: 'Audio drills made each day from the words that cost you the most.' },
		{ href: '/listen/episodes', label: 'Episodes', about: 'A fresh story at your level: listen while the words light up, then answer questions about it.' },
		{ href: '/listen/songs', label: 'Songs', about: 'Lyrics with translations, and new words from the music you like.' }
	];
</script>

<Section title="Listen" {tabs}>{@render children()}</Section>
