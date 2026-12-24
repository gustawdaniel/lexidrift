<script lang="ts">
	import { groupBy, num, pc, secs, sortRows, wilson } from '#lib/stats/log.js';
	import { arrowOf, toggleSort, type Sort } from '#lib/stats/sort.js';
	import { stats } from '#lib/stats/state.svelte.js';
	import { bucket, byMode, rate, share } from '#lib/stats/summary.js';
	import Bars from '#lib/ui/stats/Bars.svelte';
	import More from '#lib/ui/stats/More.svelte';
	import Panel from '#lib/ui/stats/Panel.svelte';
	import WithLog from '#lib/ui/stats/WithLog.svelte';
	import Drivers from '#lib/ui/stats/sections/Drivers.svelte';
	import ErrorAnatomy from '#lib/ui/stats/sections/ErrorAnatomy.svelte';
	import Fatigue from '#lib/ui/stats/sections/Fatigue.svelte';

	const NAME: Record<string, string> = { chunk: 'Phrase', cloze: 'Sentence', produce: 'Translate', recognize: 'Meaning', write: 'Own text', learn: 'New word' };
	const answers = $derived(stats.answers);
	let sort = $state<Sort>({ k: 'n', asc: false });
	const modes = $derived(sortRows(byMode(answers), (r) => r[sort.k as keyof typeof r] as string | number | null, sort.asc));

	const spacing = $derived(bucket(answers, [0, 2, 3, 5, 9, 17, 1e6], ['0–1', '2', '3–4', '5–8', '9–16', '17+'], (a) => a.gap));
	const attempts = $derived(bucket(answers, [1, 2, 3, 4, 5, 6, 1e6], ['1st', '2nd', '3rd', '4th', '5th', '6th+'], (a) => a.attempt));
	const hours = $derived.by(() => {
		const by = groupBy(answers, (a) => new Date(a.t).getHours());
		return Array.from({ length: 24 }, (_, h) => share(String(h), by.get(h) ?? []));
	});
	// najlepsza i najsłabsza godzina tylko przy istotnej różnicy (test dwóch proporcji, z poprawką Bonferroniego na liczbę porównań)
	const hourFinding = $derived.by(() => {
		const solid = hours.filter((h) => h.n >= 30).sort((a, b) => rate(b)! - rate(a)!);
		if (solid.length < 2) return null;
		const [best, worst] = [solid[0], solid[solid.length - 1]];
		const p = (best.ok + worst.ok) / (best.n + worst.n);
		const z = (rate(best)! - rate(worst)!) / Math.sqrt(p * (1 - p) * (1 / best.n + 1 / worst.n));
		return z >= 3.2 ? `You do best around ${best.label}:00 (${pc(rate(best))}) and worst around ${worst.label}:00 (${pc(rate(worst))}).` : 'No hour is clearly better than another.';
	});
	const bars = (rows: { label: string; n: number; ok: number }[]) => rows.map((r) => ({ label: r.label, value: rate(r), note: `n=${r.n}` }));
</script>

<WithLog>
	<div class="space-y-4">
		<a href="/words/mix-ups" class="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-accent-soft p-4 transition hover:brightness-98 sm:px-6">
			<span><strong class="font-semibold">Fix them:</strong> train the pairs you mix up, one short test at a time.</span>
			<span class="btn-primary">Open mix-ups</span>
		</a>

		<ErrorAnatomy />
		<Drivers />

		<Panel
			title="Which exercise is hardest?"
			sub="Accuracy with a 95% interval, use of hints and answer time."
			guide={{
				why: 'Recognising a word is easier than producing it. The gap shows how deep the knowledge is.',
				read: 'Intervals that do not overlap are a real difference. p25–p75 is the middle half of the times.',
				action: 'Many mistakes in “Phrase” point to prepositions and endings rather than to vocabulary.'
			}}
		>
			<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
			<div class="table-scroll" tabindex="0" role="region" aria-label="Exercises">
				<table class="data-table">
					<thead>
						<tr>
							{#each [['mode', 'Exercise'], ['n', 'Answers'], ['accuracy', 'Correct'], ['hints', 'With a hint'], ['p50', 'Median time'], ['p75', 'p25–p75']] as [k, label] (k)}
								<th aria-sort={sort.k === k ? (sort.asc ? 'ascending' : 'descending') : 'none'}><button onclick={() => (sort = toggleSort(sort, k, ['mode', 'accuracy']))}>{label}{arrowOf(sort, k)}</button></th>
							{/each}
						</tr>
					</thead>
					<tbody>
						{#each modes as m (m.mode)}
							{@const ci = wilson(m.ok, m.n)}
							<tr>
								<td>{NAME[m.mode] ?? m.mode}</td>
								<td>{m.n}</td>
								<td>{pc(m.accuracy)} <span class="text-faint">{ci ? `${num(ci[0] * 100, 0)}–${pc(ci[1])}` : ''}</span></td>
								<td>{pc(m.hints)}</td>
								<td>{secs(m.p50)}</td>
								<td class="text-muted">{secs(m.p25)}–{secs(m.p75)}</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		</Panel>

		<More count={4}>
			<Fatigue />
			<Panel title="Does the time of day matter?" finding={hourFinding} sub="Accuracy by hour, in your local time. Tap a bar for the number of answers." method="Best and worst hour are compared with a two-proportion test at |z| ≥ 3.2, which allows for picking the extremes of many hours. Hours with fewer than 30 answers are left out of the comparison.">
				<Bars items={bars(hours)} max={1} format={(v) => pc(v)} height={120} labelEvery={3} />
			</Panel>
			<div class="grid gap-4 lg:grid-cols-2">
				<Panel title="How far apart should repeats be?" sub="Accuracy by the number of other cards since you last saw the word." guide={{ why: 'Separates a word still ringing in your ears from one you really recall.', read: 'High at 0–2 and a drop at 5–8 means short-term memory did the work.', action: '75–90% at gaps of 5–16 is a good, slightly difficult range.' }}>
					<Bars items={bars(spacing)} max={1} format={(v) => pc(v)} height={130} />
				</Panel>
				<Panel title="Does repeating within a session help?" sub="Accuracy on each showing of a word in one session." method="Later attempts contain only the words you missed before, so they are harder by selection. “What really affects your recall?” above removes that bias.">
					<Bars items={bars(attempts)} max={1} format={(v) => pc(v)} height={130} />
				</Panel>
			</div>
		</More>
	</div>
</WithLog>
