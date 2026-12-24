<script lang="ts">
	import { api, errorMessage } from '#lib/state/api.js';
	import { pc, wilson } from '#lib/stats/log.js';
	import Panel from '#lib/ui/stats/Panel.svelte';

	// Warianty odstępów w sesji nie są w logu odpowiedzi, liczy je API. Widoczne tylko, gdy są co najmniej dwa.
	type Variant = { variant: string; n: number; accuracy: number | null };
	let variants = $state<Variant[]>([]);
	let error = $state<string | null>(null);
	$effect(() => {
		api<{ variants: Variant[] }>('/v2/stats/detail').then(
			(d) => (variants = d.variants),
			(e) => (error = errorMessage(e))
		);
	});
</script>

{#if error}
	<p class="notice-bad">Could not load the spacing experiments: {error}</p>
{:else if variants.length > 1}
	<Panel title="Which repeat spacing works best?" sub="Accuracy for each tested spacing within a session, with a 95% interval." method="Covers your whole history in all languages. The filters above do not apply here.">
		<table class="data-table">
			<thead><tr><th>Spacing</th><th>Answers</th><th>Correct</th></tr></thead>
			<tbody>
				{#each variants as v (v.variant)}
					{@const ci = v.accuracy === null ? null : wilson(Math.round(v.accuracy * v.n), v.n)}
					<tr><td>{v.variant}</td><td>{v.n}</td><td>{pc(v.accuracy)} <span class="text-faint">{ci ? `${pc(ci[0])}–${pc(ci[1])}` : ''}</span></td></tr>
				{/each}
			</tbody>
		</table>
	</Panel>
{/if}
