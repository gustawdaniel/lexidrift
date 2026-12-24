<script lang="ts">
	import { LANG_NAME } from '#lib/langs.js';
	import { dayKey, days, median, pc, sortRows, wilson } from '#lib/stats/log.js';
	import { arrowOf, toggleSort, type Sort } from '#lib/stats/sort.js';
	import { stats } from '#lib/stats/state.svelte.js';
	import { daily, forecast, overview, perLanguage, rate, streakOf } from '#lib/stats/summary.js';
	import { split } from '#lib/stats/vocabulary.js';
	import { vocabulary } from '#lib/stats/vocabulary.svelte.js';
	import { session } from '#lib/state/session.svelte.js';
	import LangBadge from '#lib/ui/LangBadge.svelte';
	import Segmented from '#lib/ui/Segmented.svelte';
	import Metric from '#lib/ui/stats/Metric.svelte';
	import Panel from '#lib/ui/stats/Panel.svelte';
	import WithLog from '#lib/ui/stats/WithLog.svelte';
	import ActivityChart from '#lib/ui/viz/ActivityChart.svelte';
	import StackedBars from '#lib/ui/viz/StackedBars.svelte';

	const DAY = 86_400_000;
	const answers = $derived(stats.answers);
	const cards = $derived(stats.cards);
	const o = $derived(overview(answers, cards));
	$effect(() => void vocabulary.load());
	const known = $derived(vocabulary.data ? split(vocabulary.data.words.filter((w) => stats.activeLangs.includes(w.lang))) : null);
	const count = (x: number | undefined) => (x === undefined ? (vocabulary.error ? '—' : '…') : String(Math.round(x)));
	const streak = $derived(streakOf(stats.log?.answers ?? []));
	const firstTry = $derived(rate(o.first));
	const firstCi = $derived(wilson(o.first.ok, o.first.n));
	const duration = (m: number) => (m < 60 ? `${Math.round(m)} min` : `${Math.floor(m / 60)} h ${Math.round(m % 60)} min`);

	let sort = $state<Sort>({ k: 'first', asc: true });
	const langs = $derived(perLanguage(answers, cards, stats.activeLangs));
	const rows = $derived(sortRows(langs, (r) => r[sort.k as keyof typeof r] as string | number | null, sort.asc));
	const columns = [['cards', 'Words'], ['recalled', 'Remembered now'], ['stability', 'Memory lasts'], ['answers', 'Answers'], ['first', 'First try'], ['due', 'Due today']] as const;

	// aktywność: najwyżej 60 dni, od pierwszego dnia w okresie
	const activity = $derived.by(() => {
		const first = Math.min(...answers.map((a) => a.t), Date.now());
		return daily(answers, cards, Math.max(first, stats.since, Date.now() - 59 * DAY));
	});
	const usual = $derived(median(activity.filter((d) => d.answers).map((d) => d.minutes)));

	let horizon = $state(14);
	const limit = $derived(session.me?.maxReviewsPerDay ?? 60);
	const plan = $derived(forecast(cards, horizon, limit));
	const cleared = $derived(plan.findIndex((d) => d.carry === 0));

	// Różnica między językami tylko wtedy, gdy przedziały ufności się nie nakładają — inaczej to może być przypadek
	const weakest = $derived.by(() => {
		const solid = langs.filter((l) => l.firstN >= 20).sort((a, b) => a.first! - b.first!);
		if (solid.length < 2) return null;
		const [lo, hi] = [solid[0], solid[solid.length - 1]];
		const real = wilson(lo.firstOk, lo.firstN)![1] < wilson(hi.firstOk, hi.firstN)![0];
		return real ? `${LANG_NAME[lo.lang]} is clearly the hardest: ${pc(lo.first)} on the first try, against ${pc(hi.first)} in ${LANG_NAME[hi.lang]}.` : 'No language is clearly harder than the others: the differences are within chance.';
	});
</script>

<WithLog>
	<div class="space-y-4">
		{#if vocabulary.error}<p class="notice-bad">Could not measure your active vocabulary: {vocabulary.error}</p>{/if}
		<div class="metrics">
			<Metric label="You understand" value={count(known?.understand)} sub="of {o.cards} words started" help="Sum of the chances that you know the meaning now" href="/stats/active" />
			<Metric label="You can use" value={count(known?.use)} sub={known ? `${Math.round(known.untested)} not tested in use` : undefined} help="Sum of the chances that you can produce the word from memory now" href="/stats/active" />
			<Metric label="First try correct" value={pc(firstTry)} sub={firstCi ? `95% CI ${pc(firstCi[0])}–${pc(firstCi[1])}` : undefined} help="Scheduled answers only: the first attempt of the day" href="/stats/mistakes" />
			<Metric label="Study time" value={duration(o.minutes)} sub="{o.activeDays ? Math.round(o.minutes / o.activeDays) : 0} min per active day, {streak} {streak === 1 ? 'day' : 'days'} in a row" help="Active answering time, at most 2 minutes per answer" href="/stats/time" />
		</div>

		<Panel
			title="How regular is your study?"
			finding={usual !== null ? `On a typical day you answer for ${Math.round(usual)} minutes.` : null}
			sub="Each column is a day: correct answers below, mistakes on top. Minutes and new words are in the strips underneath."
			guide={{
				why: 'Steady days build memory better than a few long ones.',
				read: 'Column height is all answers. The top part is mistakes. The dashed line is the 7-day mean, shaded columns are weekends, a brighter “min” cell is a longer day, and a bigger circle means more new words.',
				action: 'Aim for even columns. A burst of new words brings a wave of reviews 2–4 days later.'
			}}
		>
			<ActivityChart days={activity} />
		</Panel>

		<Panel
			title="How many reviews are coming?"
			finding={plan[0].carry === 0 ? `Today fits within your limit of ${limit}.` : cleared > 0 ? `With ${limit} reviews a day the backlog clears by ${plan[cleared].day.slice(5)}.` : `With ${limit} reviews a day the backlog does not clear within ${horizon} days.`}
			sub="Words already scheduled, spread by your daily limit."
			guide={{
				why: 'Shows the load ahead, so a busy day does not surprise you.',
				read: 'The solid part is what you will review that day. The lighter part waits for the next day.',
				action: 'If the waiting part grows, take fewer new words or raise the limit in Settings.'
			}}
			method="Counts only the current due date of every word. Words you review now will come back later and add to these days, so treat it as the minimum."
		>
			{#snippet controls()}<Segmented label="Horizon" options={[[14, '14 days'], [30, '30 days']]} bind:value={horizon} />{/snippet}
			<StackedBars
				items={plan.map((d, i) => ({ label: i === 0 ? 'today' : d.day.slice(5), values: { planned: d.planned, waiting: d.carry }, note: `${d.due} newly due` }))}
				segments={[{ key: 'planned', label: 'Reviewed that day', color: 'var(--effort-review)' }, { key: 'waiting', label: 'Waiting', color: 'var(--viz-mid)' }]}
				format={(v) => String(Math.round(v))}
				height={150}
			/>
		</Panel>

		<Panel title="How do your languages compare?" finding={weakest} method="Remembered now = sum of predicted recall (ΣR). Memory lasts = median stability S, days until recall drops to 90%. First try = scheduled answers only. Two languages count as different when their 95% Wilson intervals do not overlap.">
			<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
			<div class="table-scroll" tabindex="0" role="region" aria-label="Languages">
				<table class="data-table">
					<thead>
						<tr>
							<th class="sticky left-0 z-10 bg-panel"><button onclick={() => (sort = toggleSort(sort, 'lang', ['lang']))}>Language{arrowOf(sort, 'lang')}</button></th>
							{#each columns as [k, label] (k)}
								<th aria-sort={sort.k === k ? (sort.asc ? 'ascending' : 'descending') : 'none'}><button onclick={() => (sort = toggleSort(sort, k, ['first', 'stability']))}>{label}{arrowOf(sort, k)}</button></th>
							{/each}
						</tr>
					</thead>
					<tbody>
						{#each rows as l (l.lang)}
							<tr>
								<td class="sticky left-0 z-10 bg-panel"><LangBadge lang={l.lang} /></td>
								<td>{l.cards}</td>
								<td>{Math.round(l.recalled)} <span class="text-faint">({pc(l.cards ? l.recalled / l.cards : null)})</span></td>
								<td>{days(l.stability)}</td>
								<td>{l.answers}</td>
								<td>{pc(l.first)}</td>
								<td>{l.due}</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		</Panel>
		<p class="text-xs text-faint">Data from {dayKey(Date.parse(stats.log!.generatedAt))}, {new Date(stats.log!.generatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}. The filters above apply to every number in Progress.</p>
	</div>
</WithLog>
