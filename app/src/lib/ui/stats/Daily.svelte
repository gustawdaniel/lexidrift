<script lang="ts">
	import { untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { dayTick, statsWordUrl } from '../../langs';
	import { stats } from '../../stats/state.svelte';
	import { dayKey, pc, pp, sortRows } from '../../stats/log';
	import { shiftDay } from '../../stats/summary';
	import { daily, dayText, number, delta, type View } from '../../stats/day';
	import { meanFactor } from '../../stats/movement';
	import DayMap from '../viz/DayMap.svelte';
	import LineChart, { type Series } from '../viz/LineChart.svelte';
	import ScatterPlot from '../viz/ScatterPlot.svelte';
	import ChangeRanking from './ChangeRanking.svelte';
	import Panel from './Panel.svelte';
	import { session } from '../../state/session.svelte';
	import { outbox } from '../../state/outbox.svelte';
	import Segmented from '../Segmented.svelte';
	import CopyReview from '../CopyReview.svelte';
	import Metric from './Metric.svelte';
	import ChoiceHistory from './ChoiceHistory.svelte';

	let { compact = false }: { compact?: boolean } = $props();
	const today = dayKey(Date.now());
	// Dzień i pamięć są w adresie: każdy widok można odświeżyć, zapisać i wysłać. Na stronie nauki to zawsze dzisiaj.
	const query = $derived(compact ? new URLSearchParams() : page.url.searchParams);
	const date = $derived.by(() => {
		const d = query.get('date') ?? '';
		return /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d)) && d <= today ? d : today;
	});
	const view = $derived<View>((['active', 'passive'] as const).find((v) => v === query.get('memory')) ?? 'schedule');
	const urlOf = (d: string, v: View = view) => `/stats/day?date=${d}${v === 'schedule' ? '' : `&memory=${v}`}`;
	const open = (d: string, v: View = view) => void goto(urlOf(d, v), { reset: false });
	let sort = $state<'ds' | 'dd' | 'errors'>('ds');
	let asc = $state(true);
	const pending = $derived(outbox.count(session.me?.id ?? null));
	$effect(() => {
		if (!pending) untrack(() => void stats.load(true));
	});
	const languages = $derived(compact ? stats.langs : stats.activeLangs);
	const report = $derived(stats.log && date ? daily(stats.log, date, languages, view) : null);
	const sorted = $derived(sortRows(report?.words ?? [], w => sort === 'errors' ? w.errors.length : w[sort], asc));
	const span = $derived({
		ds: sorted.reduce((m,w) => Math.max(m, Math.abs(w.ds ?? 0)), 0),
		dd: sorted.reduce((m,w) => Math.max(m, Math.abs(w.dd ?? 0)), 0)
	});
	const columns = [['ds','Stability · days'],['dd','Difficulty · points'],['errors','Mistakes']] as const;
	const views = [['schedule','As asked'],['active','Use it'],['passive','Understand it']] as const;
	function move(n: number) {
		open(dayKey(shiftDay(new Date(date + 'T12:00:00').getTime(), n)));
	}
	const comparable = $derived((report?.words ?? []).filter((w) => w.ds !== null && w.s && w.sa));
	const typical = $derived(meanFactor(comparable.map((w) => w.sa! / w.s!)));
	const movers = $derived((report?.words ?? []).filter((w) => w.path.length));
	const fold = (f: number) => (f >= 1 ? `×${f.toFixed(2)}` : `÷${(1 / f).toFixed(2)}`);
	const finding = $derived.by(() => {
		if (!typical) return comparable.length ? null : 'No word has both a before and an after value on this day.';
		const { mean, lo, hi } = typical;
		const range = `95% interval ${fold(lo)} to ${fold(hi)}`;
		if (lo <= 1 && hi >= 1) return `No clear overall change: a typical word moved ${fold(mean)} (${range}).`;
		return `By the model’s estimate, a typical word now lasts ${(mean >= 1 ? mean : 1 / mean).toFixed(2)} times ${mean >= 1 ? 'longer' : 'shorter'} (${range}).`;
	});
	// dystrybuanta: jaka część słów trzyma się co najwyżej tyle dni
	const spread = $derived.by((): Series[] =>
		([['before', 's', 'var(--muted)'], ['after', 'sa', 'var(--viz-pos)']] as const).map(([key, field, color]) => {
			const xs = comparable.map((w) => w[field]!).sort((a, b) => a - b);
			return { key, label: key, color, dashed: key === 'before', points: xs.map((x, i) => ({ x, y: (i + 1) / xs.length })) };
		})
	);
	const spreadDomain = $derived.by((): [number, number] => {
		const v = comparable.flatMap((w) => [w.s!, w.sa!]);
		return v.length ? [Math.min(...v) * 0.8, Math.max(...v) * 1.25] : [0.1, 10];
	});
	// co przewidywał model przed odpowiedzią i co z niej wyszło
	const tested = $derived(comparable.filter((w) => w.recall !== null && w.firstOk !== null));
	const expected = $derived(tested.reduce((s, w) => s + w.recall!, 0));
	const surprise = $derived(
		tested.map((w) => ({
			id: String(w.wi), x: w.recall!, y: Math.log2(w.sa! / w.s!), color: w.firstOk ? 'var(--stage-mature)' : 'var(--stage-fragile)', label: w.word, href: statsWordUrl(w.lang, w.word),
			detail: `${pc(w.recall)} expected, ${w.firstOk ? 'correct' : 'wrong'}, ${dayTick(w.s!)} → ${dayTick(w.sa!)}`
		}))
	);
	const reach = $derived(Math.max(2, ...surprise.map((p) => Math.ceil(Math.abs(p.y)))));
	function tone(change: number, reverse: boolean) {
		return change === 0 ? 'bg-faint' : (change > 0) !== reverse ? 'bg-ok' : 'bg-bad';
	}
</script>

{#snippet movement(before: number | null, after: number | null, change: number | null, key: 'ds' | 'dd', inferred = false)}
	<div class="min-w-40 space-y-1">
		<div class="flex justify-between gap-3">
			<span class="text-muted">{number(before)} → {number(after)}{inferred ? '*' : ''}</span>
			<b>{delta(change)}</b>
		</div>
		{#if change !== null}
			<div class="relative h-2 rounded bg-sunken">
				<div class="absolute inset-y-0 left-1/2 w-px bg-faint"></div>
				{#if change !== 0}
					<div class="absolute inset-y-0 rounded {tone(change,key === 'dd')}" style:left={change > 0 ? '50%' : undefined}
						style:right={change < 0 ? '50%' : undefined} style:width={Math.abs(change) / span[key] * 50 + '%'}></div>
				{/if}
			</div>
		{/if}
	</div>
{/snippet}

<div class="space-y-4">
	<div class="flow-root">
		{#if (report?.count || report?.choices.length) && !stats.loading && !pending}
			<CopyReview label="Copy daily review for ChatGPT" review={() => report ? dayText(report) : ''} />
		{/if}
		{#if compact}
			<h2 class="text-lg font-semibold">Today across all languages</h2>
		{:else}
			<div class="flex flex-wrap items-center gap-2">
				<button class="btn" aria-label="Previous day" onclick={() => move(-1)}>←</button>
				<input class="field w-auto" aria-label="Review date" type="date" max={today} value={date} onchange={(e) => e.currentTarget.value && open(e.currentTarget.value)} />
				<button class="btn" aria-label="Next day" disabled={date >= today} onclick={() => move(1)}>→</button>
				<button class="btn-quiet" onclick={() => open(today)}>Today</button>
			</div>
		{/if}
	</div>
	{#if pending}
		<p class="text-sm text-muted">{pending} answers waiting to sync. The summary will refresh after sync.</p>
	{:else if stats.error}
		<p class="notice-bad">{stats.error} <button class="btn" onclick={() => stats.load(true)}>Retry</button></p>
	{:else if stats.loading || !stats.log}
		<p role="status" class="text-sm text-muted">Loading daily review…</p>
	{:else if report?.choices.length && !report.count}
		<ChoiceHistory choices={report.choices} {compact} />
	{:else if !languages.length || !report?.count}
		<p class="text-muted">{report?.partial ? 'This date is outside the complete history.' : 'No answers for this date and language selection.'}</p>
	{:else}
		{@const r = report}
		{#if r.partial}<p class="notice-bad">Partial day. Only the most recent 100,000 answers are available.</p>{/if}
		<div class="metrics">
			<Metric label="Correct" value={pc(r.accuracy,1)} sub={r.correct + ' of ' + r.count + ' answers'} />
			<Metric label="Vs. daily average" value={r.average === null || r.accuracy === null ? '—' : pp(r.accuracy-r.average,1)} sub={r.prior ? pc(r.average,1) + ' over ' + r.prior + ' earlier study days' : 'No earlier study days'} />
			<Metric label="Words" value={String(r.words.length)} sub={r.updates + ' updates · ' + r.practice + ' practice only'} />
			<Metric label="Answering time" value={r.minutes.toFixed(1) + ' min'} sub={r.avgCount === null ? undefined : r.avgCount.toFixed(1) + ' answers per day on average'} />
		</div>
		{#if !compact && !r.trend.length}
			<p class="text-sm text-muted">Daily comparisons appear after your first study day.</p>
		{/if}
		{#if !compact && r.trend.length}
			<section class="card space-y-3 p-4">
				<h2 class="font-semibold">Accuracy · recent study days</h2>
				<div class="flex gap-1">
					{#each [...r.trend, {date, accuracy:r.accuracy!, count:r.count}] as t}
						<button class="min-w-0 flex-1 space-y-1 text-xs tabular-nums hover:text-accent" onclick={() => open(t.date)} title={t.date + ' · ' + t.count + ' answers'}>
							<span>{pc(t.accuracy)}</span>
							<span class="relative block h-24 rounded bg-sunken">
								<span class="absolute inset-x-0 bottom-0 rounded {t.date === date ? 'bg-accent' : 'bg-test'}" style:height={pc(t.accuracy,2)}></span>
								{#if r.average !== null}<span class="absolute inset-x-0 border-t border-dashed border-ink" style:bottom={pc(r.average,2)}></span>{/if}
							</span>
							<span>{t.date.slice(5)}</span>
						</button>
					{/each}
				</div>
				<p class="text-xs text-muted">Dashed line · mean accuracy across all earlier study days. Each day counts equally. Select a bar to open that day.</p>
			</section>
		{/if}
		<div class="flex flex-wrap items-center justify-between gap-2">
			<h2 class="font-semibold">Net change per word</h2>
			{#if !compact && (r.hasSkills || view !== 'schedule')}<Segmented options={views} value={view} onchange={(v) => open(date, v)} label="Memory view" />{/if}
		</div>
		<p class="text-sm text-muted">
			{#if view === 'schedule'}
				{r.newWords} new and {r.practice} practice-only words have nothing to compare.
				{r.mixed ? 'Some values come from the scheduled card, which can switch between using and understanding.' : 'Each word is compared in the memory the question tested: using it or understanding it.'}
			{:else}
				Includes transfer from the other skill. Only words with both measurements count. {r.words.filter(w => w.status === 'No snapshot').length} words lack historical snapshots.
			{/if}
			{#if r.replayed}Values for this day are recalculated from your answer history with the current model.{/if}
		</p>
		{#if compact}
			{#if finding}<p class="text-[15px]">{finding}</p>{/if}
			{#if movers.length}<section class="card p-4"><DayMap words={movers} height={300} /></section>{/if}
			<a class="btn" href={urlOf(today, 'schedule')}>Open the full day</a>
		{:else}
			<Panel title="How did your words move?" {finding} sub="Each arrow goes from the state before the day to the state after it. Right means you remember it longer, down means it got easier."
				guide={{ why: 'Shows all changes at once: which words settled, which slipped, and when it happened.', read: 'Horizontal: days until the chance of recall drops to 90% (stability, log scale). Vertical: FSRS difficulty. Play moves the words in the order you reviewed them. Pauses in studying are skipped.', action: 'Words that keep moving left at the top are the ones to practise in a different way, for example with more example sentences.' }}
				method="Typical change is the geometric mean of stability after divided by stability before, over words with both values. The interval is a bootstrap over words."
			>
				{#if movers.length}<DayMap words={movers} />{:else}<p class="text-sm text-muted">No scheduled reviews on this day.</p>{/if}
			</Panel>
			{#if comparable.length}
				<Panel title="How much did each word change?" sub="From the open dot to the full dot. Same length means the same multiple: from 1 to 2 days is as big a step as from 10 to 20.">
					<ChangeRanking words={r.words} />
				</Panel>
				<div class="grid gap-4 lg:grid-cols-2">
					<Panel title="Did the whole group shift?" sub="Share of words that last at most this long. A curve further to the right is better." method="Empirical distribution of stability for the same words before and after the day.">
						<LineChart series={spread} kind="step" xScale="log" xDomain={spreadDomain} yDomain={[0, 1]} xFormat={dayTick} yFormat={(v) => pc(v)} xLabel="how long you remember it (log)" yLabel="share of words" endNames={false} height={260} />
					</Panel>
					{#if tested.length}
						<Panel title="What did the model expect?" finding={`It expected ${expected.toFixed(0)} of ${tested.length} correct on the first try, you got ${tested.filter((w) => w.firstOk).length}.`} sub="Left: words you were likely to forget. Up: memory that grew."
							guide={{ why: 'A correct answer on a nearly forgotten word teaches the most. A miss on a word that looked safe is the most useful warning.', read: 'Horizontal: predicted chance of recall before the first answer. Vertical: how many times longer or shorter the memory lasts afterwards. Green is a correct first answer, red a wrong one.', action: 'Check the red dots on the right: the model thought you knew them.' }}>
							<ScatterPlot points={surprise} xScale="linear" xDomain={[0, 1]} yDomain={[-reach, reach]} xTicks={[0, 0.2, 0.4, 0.6, 0.8, 1]} yTicks={Array.from({ length: reach * 2 + 1 }, (_, i) => i - reach).filter((v) => reach < 5 || v % 2 === 0)} yRef={0} xFormat={(v) => pc(v)} yFormat={(v) => (v === 0 ? '×1' : v > 0 ? `×${2 ** v}` : `÷${2 ** -v}`)} xLabel="expected chance of recall" yLabel="memory lasts × longer, ÷ shorter" height={260} label="Expected recall against the change in memory" legend="Green correct, red wrong. Hover or tap a word." />
						</Panel>
					{/if}
				</div>
			{/if}
		{/if}
		{#if compact && r.correct < r.count}
			<p class="text-sm">Mistakes · {r.breakdown.filter(b => b.count).map(b => b.label + ' ' + b.count).join(' · ')}</p>
		{/if}
		{#if !compact}
			<section class="card space-y-3 p-4">
				<h2 class="font-semibold">Mistakes · {r.count-r.correct} of {r.count} answers</h2>
				<p class="text-xs text-muted">Share of all attempts, including practice. The last column is your average on previous study days.</p>
				{#each r.breakdown as b}
					<div class="grid grid-cols-[7.5rem_1fr_auto_auto] items-center gap-2 text-sm tabular-nums">
						<span>{b.label} · {b.count}</span>
						<div class="h-2 rounded bg-sunken"><div class="h-full rounded bg-bad" style:width={pc(b.count/r.count,2)}></div></div>
						<span>{pc(b.count/r.count,1)}</span><span class="w-14 text-right text-muted">{pc(b.avg,1)}</span>
					</div>
				{/each}
			</section>
			<section class="card space-y-2 p-4">
				<h2 class="font-semibold">Word changes · {sorted.length}</h2>
				<p class="text-xs text-muted">First to last scheduled change. Bars extend from zero, scaled separately for each column. Select a heading to sort or a word for its history.</p>
				<div class="table-scroll">
					<table class="data-table w-full tabular-nums">
						<thead><tr><th>Word</th>
							{#each columns as [field, title]}
								<th><button onclick={() => { asc = sort === field ? !asc : field === 'ds'; sort = field; }}>{title}{sort === field ? asc ? ' ↑' : ' ↓' : ''}</button></th>
							{/each}
						</tr></thead>
						<tbody>
							{#each sorted as w}
								<tr>
									<td><a class="font-semibold text-accent-ink hover:underline" href={statsWordUrl(w.lang,w.word)}>{w.word}</a> <span class="text-xs text-muted">{w.lang} · {w.status}</span></td>
									<td>{@render movement(w.s,w.sa,w.ds,'ds')}</td>
									<td>{@render movement(w.d,w.da,w.dd,'dd',w.inferred)}</td>
									<td>{w.errors.length}/{w.attempts} {w.errors.join(' · ')}</td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
			</section>
		{/if}
		{#if r.choices.length}<ChoiceHistory choices={r.choices} {compact} />{/if}
	{/if}
</div>
