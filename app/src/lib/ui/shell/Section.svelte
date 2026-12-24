<script lang="ts">
	import type { Snippet } from 'svelte';
	import { page } from '$app/state';

	// Rama każdego działu: tytuł działu, podstrony, jedno zdanie o tym, na co odpowiada bieżąca podstrona.
	export interface Tab {
		href: string;
		label: string;
		about: string;
		badge?: number | null;
	}
	let { title, tabs, children, actions }: { title: string; tabs: Tab[]; children: Snippet; actions?: Snippet } = $props();
	const current = $derived(tabs.find((t) => t.href === page.url.pathname));
</script>

<svelte:head>{#if current}<title>{current.label} · {title} · lexidrift</title>{/if}</svelte:head>

<header class="mb-6 space-y-4">
	<h1 class="text-2xl font-semibold tracking-tight">{title}</h1>
	<nav aria-label="{title} pages" class="no-scrollbar -mx-3 flex gap-1 overflow-x-auto border-b border-line px-3 whitespace-nowrap sm:mx-0 sm:px-0">
		{#each tabs as t (t.href)}
			{@const active = t === current}
			<a
				href={t.href}
				aria-current={active ? 'page' : undefined}
				class="-mb-px inline-flex h-10 shrink-0 items-center gap-1.5 border-b-2 px-3 text-sm transition-colors {active ? 'border-accent font-medium text-ink' : 'border-transparent text-muted hover:text-ink'}"
			>
				{t.label}
				{#if t.badge}<span class="rounded-full bg-accent-soft px-1.5 text-xs leading-5 font-medium text-accent-ink tabular-nums">{t.badge}</span>{/if}
			</a>
		{/each}
	</nav>
	{#if current}
		<div class="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
			<p class="max-w-prose text-muted">{current.about}</p>
			{#if actions}{@render actions()}{/if}
		</div>
	{/if}
</header>

{@render children()}
