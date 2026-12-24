<script lang="ts">
	import { LANG_FLAG } from '#lib/langs.js';
	import { dayKey, groupBy, median, num, pc, sortRows, type Answer, type AnswerSource, type CardRow } from '#lib/stats/log.js';
	import { arrowOf, toggleSort, type Sort } from '#lib/stats/sort.js';
	import { stats, vizColor } from '#lib/stats/state.svelte.js';
	import Segmented from '#lib/ui/Segmented.svelte';
	import Panel from '#lib/ui/stats/Panel.svelte';
	import StackedBars, { type StackItem, type StackSegment } from '#lib/ui/viz/StackedBars.svelte';

	// Na co idzie czas: rodzaj pracy per dzień i koszt utrzymania każdego języka
	let effortMetric = $state<'answers' | 'minutes'>('minutes');
	let effortNormalized = $state(false);
	const CAP_MS = 120_000;
	const activeLangSet = $derived(new Set(stats.activeLangs));
	const answers = $derived(stats.answers);
	const cards = $derived<CardRow[]>((stats.log?.cards ?? []).filter((c) => activeLangSet.has(c.lang)));
	const langs = $derived(stats.activeLangs.filter((l) => answers.some((a) => a.lang === l) || cards.some((c) => c.lang === l)));
	const byLangAns = $derived(groupBy(answers, (a) => a.lang));
	const byLangCard = $derived(groupBy(cards, (c) => c.lang));

	// Osobne kanały kolorystyczne (nie kolidują z kolorami języków --viz-*)
	const effortSegments: StackSegment[] = [
		{ key: 'new', label: 'New words', color: 'var(--effort-new)' },
		{ key: 'review', label: 'Scheduled review', color: 'var(--effort-review)' },
		{ key: 'relearn', label: 'In-session relearn', color: 'var(--effort-relearn)' },
		{ key: 'drill', label: 'Drill / leeches', color: 'var(--effort-drill)' }
	];

	const minsOf = (rows: Answer[]) => rows.reduce((s, a) => s + Math.min(a.ms ?? 0, CAP_MS), 0) / 60_000;
	const weightOf = (a: Answer) => (effortMetric === 'answers' ? 1 : Math.min(a.ms ?? 0, CAP_MS) / 60_000);
	const fmtEffort = (v: number) => (effortMetric === 'answers' ? String(Math.round(v)) : `${v < 10 ? v.toFixed(1) : Math.round(v)}m`);

	// ---- 1. Dzienny podział wysiłku (normalna nauka vs dogrywki) ----
	const dailyEffort = $derived.by<StackItem[]>(() => {
		const byDay = groupBy(answers, (a) => dayKey(a.t));
		const daysList = [...byDay.keys()].sort();
		return daysList.map((d) => {
			const rows = byDay.get(d) ?? [];
			const values: Record<AnswerSource, number> = { new: 0, review: 0, relearn: 0, drill: 0 };
			for (const a of rows) values[a.source] += weightOf(a);
			return { label: d.slice(5), values };
		});
	});

	const langEffortBars = $derived<StackItem[]>(
		langs.map((l) => {
			const rows = byLangAns.get(l) ?? [];
			const values: Record<AnswerSource, number> = { new: 0, review: 0, relearn: 0, drill: 0 };
			for (const a of rows) values[a.source] += weightOf(a);
			return { label: l.toUpperCase(), values };
		})
	);

	// ---- Tabela efektywności per język (sortowalna) ----
	let effSort = $state<Sort>({ k: 'burden', asc: false });

	const langTable = $derived.by(() => {
		const rows = langs.map((l) => {
			const la = byLangAns.get(l) ?? [];
			const lc = byLangCard.get(l) ?? [];
			const bySrc = {
				new: la.filter((a) => a.source === 'new'),
				review: la.filter((a) => a.source === 'review'),
				relearn: la.filter((a) => a.source === 'relearn'),
				drill: la.filter((a) => a.source === 'drill')
			};
			const total = la.length || 1;
			const newCardsInPeriod = lc.filter((c) => c.created >= stats.since).length;
			const reviewCommitted = bySrc.review;
			const lapseRate = reviewCommitted.length ? reviewCommitted.filter((a) => !a.ok).length / reviewCommitted.length : null;
			const ratios = reviewCommitted.filter((a) => a.ok && a.S && a.Sa).map((a) => a.Sa! / a.S!);
			const burden = lc.reduce((s, c) => s + 1 / Math.max(1, c.S), 0);
			const mass = lc.reduce((s, c) => s + c.S, 0);
			const expectedKnown = lc.reduce((s, c) => s + (c.R ?? 0), 0);
			return {
				lang: l,
				cards: lc.length,
				answers: la.length,
				newPct: bySrc.new.length / total,
				reviewPct: bySrc.review.length / total,
				relearnPct: bySrc.relearn.length / total,
				drillPct: bySrc.drill.length / total,
				ansPerNew: newCardsInPeriod ? bySrc.new.length / newCardsInPeriod : null,
				minPerKnown: expectedKnown > 0 ? minsOf(la) / expectedKnown : null,
				burden,
				mass,
				lapseRate,
				growthMed: median(ratios)
			};
		});
		return sortRows(rows, (r) => r[effSort.k as keyof typeof r] as string | number | null, effSort.asc);
	});
</script>

<Panel
		title="Where does your study time go?"
		sub="New words, scheduled reviews, repeats after a mistake and extra drills, day by day."
		method="daily split between new word onboarding, scheduled FSRS reviews, in-session relearning after errors, and practice drills / leeches"
		guide={{
			why: 'Shows where your study time actually goes — building new vocabulary vs maintaining scheduled memory vs fighting leeches.',
			read: 'Switch to 100% share to spot days where relearning (amber) or drills (teal) ate most of your budget.',
			action: 'If relearning + drill exceeds 50% for several days, pause new words so scheduled reviews can stabilize.'
		}}
	>
		{#snippet controls()}
			<div class="flex flex-wrap gap-2">
				<Segmented label="Measure" options={[['minutes', 'Minutes'], ['answers', 'Answers']]} bind:value={effortMetric} />
				<Segmented label="Scale" options={[[false, 'Total'], [true, 'Share']]} bind:value={effortNormalized} />
			</div>
		{/snippet}
		<StackedBars items={dailyEffort} segments={effortSegments} normalized={effortNormalized} format={fmtEffort} height={145} />

		<div class="mt-5 border-t border-line-soft pt-4">
			<p class="mb-2 text-xs text-faint">By language</p>
			<StackedBars items={langEffortBars} segments={effortSegments} orientation="horizontal" normalized={effortNormalized} format={fmtEffort} />
		</div>
	</Panel>

<Panel
		title="What does each language cost you?"
		sub="Share of answers by kind, upkeep in reviews per day, and how fast memory grows."
		method="burden = Σ 1/max(1, S) (expected reviews/day) · lapse % = wrong first-try FSRS reviews · growth × = median S_after / S_before on correct reviews"
		guide={{
			why: 'Quantifies the true maintenance cost and learning velocity of each language on one comparable scale.',
			read: 'Burden/d is the theoretical daily review load your current cards generate in steady state. Higher growth × means intervals expand faster.',
			action: 'Languages with high burden/d and high lapse % benefit most from targeted mnemonics or changing explainVia language.'
		}}
	>
		<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
		<div class="table-scroll" tabindex="0" role="region" aria-label="Efficiency by language">
			<table class="data-table">
				<thead>
					<tr>
						<th class="sticky left-0 z-10 bg-panel text-left" aria-sort={effSort.k === 'lang' ? (effSort.asc ? 'ascending' : 'descending') : 'none'}>
							<button onclick={() => (effSort = toggleSort(effSort, 'lang', ['lang']))}>lang{arrowOf(effSort, 'lang')}</button>
						</th>
						{#each [['newPct', 'new %'], ['reviewPct', 'review %'], ['relearnPct', 'relearn %'], ['drillPct', 'drill %'], ['ansPerNew', 'ans/new'], ['minPerKnown', 'min/known'], ['burden', 'burden/d'], ['mass', 'ΣS'], ['lapseRate', 'lapse %'], ['growthMed', 'growth ×']] as [k, lbl] (k)}
							<th aria-sort={effSort.k === k ? (effSort.asc ? 'ascending' : 'descending') : 'none'}>
								<button onclick={() => (effSort = toggleSort(effSort, k, ['ansPerNew', 'minPerKnown']))}>{lbl}{arrowOf(effSort, k)}</button>
							</th>
						{/each}
					</tr>
				</thead>
				<tbody>
					{#each langTable as r (r.lang)}
						<tr>
							<td class="sticky left-0 z-10 bg-panel text-left">
								<span class="mr-1 inline-block h-2 w-2 rounded-full" style="background:{vizColor(r.lang)}"></span>{r.lang.toUpperCase()}
							</td>
							<td>{pc(r.newPct)}</td>
							<td>{pc(r.reviewPct)}</td>
							<td class="text-muted">{pc(r.relearnPct)}</td>
							<td class="text-muted">{pc(r.drillPct)}</td>
							<td>{num(r.ansPerNew)}</td>
							<td>{num(r.minPerKnown)}m</td>
							<td class="text-warn">{num(r.burden, 1)}</td>
							<td class="text-ink">{num(r.mass, 0)}d</td>
							<td class="{r.lapseRate !== null && r.lapseRate > 0.2 ? 'text-bad' : ''}">{pc(r.lapseRate)}</td>
							<td class="text-ok">{r.growthMed ? `${r.growthMed.toFixed(2)}×` : '—'}</td>
						</tr>
					{:else}
						<tr><td colspan="11" class="py-3 text-center text-faint">no data in this filter</td></tr>
					{/each}
				</tbody>
			</table>
		</div>
	</Panel>
