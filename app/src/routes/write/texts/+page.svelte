<script lang="ts">
	import { api, errorMessage, type Writing } from '#lib/state/api.js';
	import LangBadge from '#lib/ui/LangBadge.svelte';
	import WritingResult from '#lib/write/WritingResult.svelte';

	let items = $state<Writing[] | null>(null);
	let error = $state<string | null>(null);
	async function load() {
		error = null;
		try {
			items = (await api<{ items: Writing[] }>('/v2/writing')).items;
		} catch (e) {
			error = errorMessage(e);
		}
	}
	$effect(() => void load());
	const mistakes = (n: number) => (n === 0 ? 'no mistakes' : n === 1 ? '1 mistake' : `${n} mistakes`);
</script>

{#if error}
	<div class="notice-bad flex flex-wrap items-center justify-between gap-3"><span>Could not load your texts: {error}</span><button type="button" class="btn" onclick={load}>Try again</button></div>
{:else if !items}
	<div class="card h-64 animate-pulse" aria-label="Loading your texts"></div>
{:else if !items.length}
	<div class="card space-y-4 p-8">
		<p class="text-muted">You have not written anything yet. One sentence is enough to start.</p>
		<a href="/write" class="btn-primary">Write a sentence</a>
	</div>
{:else}
	<ul class="card divide-y divide-line">
		{#each items as w (w.id)}
			<li>
				<details class="group">
					<summary class="flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 px-5 py-4 hover:bg-sunken sm:px-6">
						<LangBadge lang={w.lang} label={false} />
						<span class="min-w-0 flex-1 basis-56 font-medium">{w.topic}</span>
						<span class="text-[13px] text-muted tabular-nums">{new Date(w.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, {w.words} words, {mistakes(w.assessment.errors.length)}</span>
					</summary>
					<div class="px-5 pt-2 pb-6 sm:px-6"><WritingResult writing={w} /></div>
				</details>
			</li>
		{/each}
	</ul>
	{#if items.length === 50}<p class="mt-3 text-[13px] text-muted">Showing the latest 50 texts.</p>{/if}
{/if}
