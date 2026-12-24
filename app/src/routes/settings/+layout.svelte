<script lang="ts">
	import type { Snippet } from 'svelte';
	import Section, { type Tab } from '#lib/ui/shell/Section.svelte';
	let { children }: { children: Snippet } = $props();
	const tabs: Tab[] = [
		{ href: '/settings', label: 'Study plan', about: 'What you learn and how much each day. Saved to your account.' },
		{ href: '/settings/device', label: 'This device', about: 'Look, sound, keyboard and reminders. Changes apply at once.' },
		{ href: '/settings/ai', label: 'AI and connections', about: 'Let ChatGPT, Claude or another assistant work with your mistakes.' }
	];
</script>

<Section title="Settings" {tabs}><div class="max-w-3xl">{@render children()}</div></Section>
