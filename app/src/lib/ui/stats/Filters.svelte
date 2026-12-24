<script lang="ts">
	import { LANG_NAME } from '#lib/langs.js';
	import { exportLog } from '#lib/stats/export.js';
	import { PERIODS, stats, vizColor } from '#lib/stats/state.svelte.js';
	import Segmented from '#lib/ui/Segmented.svelte';

	// Jeden filtr dla wszystkich ekranów z danymi: zmiana tutaj zmienia każdą liczbę i każdy wykres.
	let { period = true }: { period?: boolean } = $props();
	const periods = PERIODS.map((p) => [p.value, p.label] as const);
</script>

<div class="flex flex-wrap items-center gap-2">
	{#if stats.langs.length > 1}
		<div role="group" aria-label="Languages" class="flex flex-wrap gap-1">
			{#each stats.langs as l (l)}
				{@const on = !stats.hidden.includes(l)}
				<button
					type="button"
					class="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-[13px] transition-colors hover:bg-sunken {on ? 'text-ink' : 'text-faint line-through'}"
					onclick={() => stats.toggle(l)}
					aria-pressed={on}
					title="{on ? 'Hide' : 'Show'} {LANG_NAME[l]}"
				>
					<span class="h-2 w-2 rounded-full" style="background:{on ? vizColor(l) : 'var(--line)'}"></span>{l.toUpperCase()}
				</button>
			{/each}
		</div>
	{/if}
	{#if period}<Segmented options={periods} bind:value={stats.period} label="Period" />{/if}
	<button type="button" class="btn-quiet" onclick={() => stats.load(true)} disabled={stats.loading}>{stats.loading ? 'Loading…' : 'Refresh'}</button>
	<details class="relative">
		<summary class="btn-quiet list-none">Export</summary>
		<div class="absolute right-0 z-20 mt-1 w-56 rounded-2xl border border-line bg-panel p-1 shadow-card">
			<button type="button" class="btn-quiet w-full justify-start" onclick={() => stats.log && exportLog(stats.log, 'csv')} disabled={!stats.log}>Every answer as CSV</button>
			<button type="button" class="btn-quiet w-full justify-start" onclick={() => stats.log && exportLog(stats.log, 'json')} disabled={!stats.log}>Full log as JSON</button>
		</div>
	</details>
</div>
