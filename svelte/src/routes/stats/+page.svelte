<script lang="ts">
	import { errorMessage, type Stats } from '#lib/state/api.js';
	import { loadStats } from '#lib/state/learn.svelte.js';
	import LangBadge from '#lib/ui/LangBadge.svelte';

	let stats = $state<Stats | null>(null);
	let error = $state<string | null>(null);
	$effect(() => {
		loadStats().then((s) => (stats = s)).catch((e) => (error = errorMessage(e)));
	});
</script>

<svelte:head><title>Stats · lexidrift</title></svelte:head>

<h1 class="mb-4 text-xl font-semibold">Stats</h1>
{#if error}
	<p class="rounded-md border border-bad/40 bg-bad-soft px-3 py-2 text-sm text-bad">{error}</p>
{:else if !stats}
	<div class="h-40 animate-pulse rounded-xl bg-sunken"></div>
{:else}
	<p class="mb-4 text-muted">Today: {stats.reviewsToday} answers, {stats.correctToday} remembered.</p>
	<div class="overflow-hidden rounded-xl border border-line bg-panel">
		<table class="w-full text-left text-sm">
			<thead class="label-caps border-b border-line">
				<tr><th class="p-3">language</th><th class="p-3 text-right">words</th><th class="p-3 text-right">due</th><th class="p-3 text-right">learning</th><th class="p-3 text-right">young</th><th class="p-3 text-right">mature</th><th class="p-3 text-right">new today</th></tr>
			</thead>
			<tbody class="font-mono">
				{#each stats.languages as l (l.lang)}
					<tr class="border-b border-line-soft last:border-0">
						<td class="p-3"><LangBadge lang={l.lang} /></td>
						<td class="p-3 text-right">{l.total}</td>
						<td class="p-3 text-right">{l.due}</td>
						<td class="p-3 text-right">{l.learning}</td>
						<td class="p-3 text-right">{l.young}</td>
						<td class="p-3 text-right">{l.mature}</td>
						<td class="p-3 text-right">{l.newToday}</td>
					</tr>
				{:else}
					<tr><td colspan="7" class="p-6 text-center text-muted">Nothing yet — start a session.</td></tr>
				{/each}
			</tbody>
		</table>
	</div>
	<p class="mt-3 text-xs text-faint">young = remembered for under 3 weeks, mature = 3 weeks or more (FSRS stability).</p>
{/if}
