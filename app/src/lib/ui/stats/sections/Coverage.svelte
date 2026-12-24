<script lang="ts">
	import { coverage } from '#lib/stats/summary.js';
	import { pc } from '#lib/stats/log.js';
	import { stats } from '#lib/stats/state.svelte.js';
	import LangBadge from '#lib/ui/LangBadge.svelte';
	import Panel from '#lib/ui/stats/Panel.svelte';

	const TIERS = [100, 500, 1000, 2000, 5000];
	const rows = $derived(stats.activeLangs.map((lang) => ({ lang, tiers: coverage(stats.cards.filter((c) => c.lang === lang), TIERS) })));
</script>

<Panel
	title="How much of the common vocabulary do you have?"
	sub="Share of the most frequent words you started, and the share that already lasts three weeks or more."
	guide={{
		why: 'The most frequent 1000 words make up most of everyday speech.',
		read: 'First number: started. Second, lighter number: memory lasting at least 21 days.',
		action: 'Make the first 100 and 500 last before going after rare words.'
	}}
>
	<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
	<div class="table-scroll" tabindex="0" role="region" aria-label="Coverage of frequent words">
		<table class="data-table">
			<thead><tr><th>Language</th>{#each TIERS as t (t)}<th>First {t}</th>{/each}</tr></thead>
			<tbody>
				{#each rows as r (r.lang)}
					<tr>
						<td><LangBadge lang={r.lang} /></td>
						{#each r.tiers as t (t.top)}<td title="{t.started} started, {t.mature} lasting">{pc(t.started / t.top)} <span class="text-faint">{pc(t.mature / t.top)}</span></td>{/each}
					</tr>
				{/each}
			</tbody>
		</table>
	</div>
</Panel>
