<script lang="ts">
	import { untrack } from 'svelte';
	import { stats } from '#lib/stats/state.svelte.js';
	import { learn } from '#lib/state/learn.svelte.js';
	import { dayKey } from '#lib/stats/log.js';
	import ChoiceHistory from '#lib/ui/stats/ChoiceHistory.svelte';
	import CopyReview from '#lib/ui/CopyReview.svelte';
	import { choiceText } from '#lib/stats/choices.js';
	let query = $state('');
	let date = $state('');
	$effect(() => {
		if (!learn.waitingToSync) untrack(() => void stats.load(true));
	});
	const rows = $derived((stats.log?.choices ?? []).filter(c =>
		(!date || date === dayKey(Date.parse(c.answeredAt))) &&
		[c.lang,...c.words,c.prompt,c.translation].join(' ').toLowerCase().includes(query.trim().toLowerCase())));
</script>

<svelte:head><title>Sentence history · Mix-ups · LexiDrift</title></svelte:head>
<div class="space-y-4">
	<a href="/words/mix-ups" class="text-sm text-accent-ink">← Mix-ups</a>
	<div class="flow-root">
		{#if rows.length && !stats.loading}<CopyReview label="Copy filtered sentence history" review={() => choiceText(rows)} />{/if}
		<h2 class="text-xl font-semibold">Sentence history</h2>
	</div>
	<div class="flex flex-wrap gap-2">
		<input class="field min-w-0 flex-1" type="search" aria-label="Search attempts" placeholder="Word, sentence or language" bind:value={query}/>
		<input class="field w-auto" type="date" aria-label="Filter by date" bind:value={date}/>
		<button class="btn" onclick={() => { query = ''; date = ''; }}>Clear</button>
	</div>
	{#if learn.waitingToSync}<p role="status">Waiting for {learn.waitingToSync} answers to sync.</p>
	{:else if stats.error}<p class="notice-bad">{stats.error} <button class="btn" onclick={() => stats.load(true)}>Retry</button></p>
	{:else if stats.loading || !stats.log}<p role="status">Loading…</p>
	{:else if rows.length}<ChoiceHistory choices={rows} />
	{:else}<p class="text-muted">No recorded sentences for this selection. Earlier tests saved only the total score.</p>{/if}
</div>
