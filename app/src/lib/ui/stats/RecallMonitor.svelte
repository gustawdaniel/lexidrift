<script lang="ts">
	import type { Lang } from '#lib/langs.js';
	import { pc } from '#lib/stats/log.js';
	import type { Monitor } from '#lib/stats/vocabulary.js';
	import Bars from './Bars.svelte';
	import Panel from './Panel.svelte';

	let { monitor, langs }: { monitor: Monitor; langs: readonly Lang[] } = $props();
	const groups = $derived(['active', 'passive'].map(skill => {
		const rows = monitor.groups.filter(g => g.skill === skill && langs.includes(g.lang));
		const sum = (field: 'n' | 'expected' | 'actual' | 'ms') => rows.reduce((v, g) => v + g[field], 0);
		const n = sum('n');
		return {
			label: skill === 'active' ? 'Active' : 'Passive', n,
			value: n ? sum('expected') / n : null, value2: n ? sum('actual') / n : null,
			seconds: n ? Math.round(sum('ms') / n / 1000) : null
		};
	}));
	const m = $derived(monitor.matrix);
	const report = $derived(monitor.report);
	const loss = (x: number | null) => x === null ? '—' : x.toFixed(3);
</script>

<Panel title="How accurate are my recall predictions?" sub="Scheduled answers since Dual FSRS started, after at least six hours away from the word. Success means correct without hints.">
	{#if groups.some(g => g.n)}
		<Bars items={groups} series={['Predicted', 'Actual']} format={pc} max={1} height={150} />
		<div class="grid gap-3 sm:grid-cols-2">
			{#each groups as g}
				<div class="rounded-xl bg-sunken p-3 text-sm">
					<strong>{g.label}</strong> · {g.n} attempts
					{#if g.n}<p>{pc(g.value)} predicted · {pc(g.value2)} actual · {g.seconds}s per answer</p>{/if}
				</div>
			{/each}
		</div>
	{:else}
		<p class="text-sm text-muted">Waiting for the first scheduled review with a saved forecast.</p>
	{/if}
</Panel>
<Panel title="How does practice transfer?" sub="Current model across all languages. The tested skill gets a full update. Each row shows how much of that update reaches the other skill.">
	<table class="data-table">
		<thead><tr><th>Direction</th><th>Hard, Good or Easy</th><th>Again</th></tr></thead>
		<tbody>
			<tr><td>Passive → Active</td><td>{pc(m.recognize)}</td><td>{pc(m.missRecognition)}</td></tr>
			<tr><td>Active → Passive</td><td>{pc(m.produce)}</td><td>{pc(m.missProduction)}</td></tr>
		</tbody>
	</table>
</Panel>
{#if report}
	<Panel title="Which model predicts recall best?" sub="All languages · {report.current.n[0]} training attempts, {report.current.n[1]} active and {report.current.n[2]} passive test attempts. Lower log-loss is better." method="We replay the same history for every model. The candidate fits transfer and initial stability on the earlier 80% of attempts. The later attempts test it. A missing prediction counts as 50%. Repeated evaluations use overlapping data.">
		<table class="data-table">
			<thead><tr><th>Model</th><th>Active</th><th>Passive</th></tr></thead>
			<tbody>
				{#each [report.shared, report.independent, report.current, report.candidate] as result, i}
					<tr><td>{['Shared FSRS', 'Independent', 'Current', 'Candidate'][i]}</td><td>{loss(result.active)}</td><td>{loss(result.passive)}</td></tr>
				{/each}
			</tbody>
		</table>
		<p class="mt-2 text-sm text-muted">The candidate runs in the background. Your schedule still uses the current model.{#if monitor.updatedAt} Last fit {new Date(monitor.updatedAt).toLocaleDateString()}.{/if}</p>
	</Panel>
{/if}
