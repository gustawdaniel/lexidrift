<script lang="ts">
	import { untrack } from 'svelte';
	import { statsWordUrl } from '../../langs';
	import { stats } from '../../stats/state.svelte';
	import { dayKey, pc, pp, sortRows } from '../../stats/log';
	import { shiftDay } from '../../stats/summary';
	import { daily, dayText, number, delta, type View } from '../../stats/day';
	import { session } from '../../state/session.svelte';
	import { outbox } from '../../state/outbox.svelte';
	import Segmented from '../Segmented.svelte';
	import CopyReview from '../CopyReview.svelte';
	import Metric from './Metric.svelte';

	let { compact = false }: { compact?: boolean } = $props();
	const today = dayKey(Date.now());
	let date = $state(today);
	let view = $state<View>('schedule');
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
	const views = [['schedule','Schedule'],['active','Active'],['passive','Passive']] as const;
	function move(n: number) {
		date = dayKey(shiftDay(new Date((date || today) + 'T12:00:00').getTime(), n));
	}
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
		{#if report?.count && !stats.loading && !pending}
			<CopyReview label="Copy daily review for ChatGPT" review={() => report ? dayText(report) : ''} />
		{/if}
		{#if compact}
			<h2 class="text-lg font-semibold">Today across all languages</h2>
		{:else}
			<div class="flex flex-wrap items-center gap-2">
				<button class="btn" aria-label="Previous day" onclick={() => move(-1)}>←</button>
				<input class="field w-auto" aria-label="Review date" type="date" max={today} bind:value={date} />
				<button class="btn" aria-label="Next day" disabled={!date || date >= today} onclick={() => move(1)}>→</button>
				<button class="btn-quiet" onclick={() => date = today}>Today</button>
			</div>
		{/if}
	</div>
	{#if pending}
		<p class="text-sm text-muted">{pending} answers waiting to sync. The summary will refresh after sync.</p>
	{:else if stats.error}
		<p class="notice-bad">{stats.error} <button class="btn" onclick={() => stats.load(true)}>Retry</button></p>
	{:else if stats.loading || !stats.log}
		<p role="status" class="text-sm text-muted">Loading daily review…</p>
	{:else if !languages.length || !report?.count}
		<p class="text-muted">{!date ? 'Choose a date.' : report?.partial ? 'This date is outside the complete history.' : 'No answers for this date and language selection.'}</p>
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
						<button class="min-w-0 flex-1 space-y-1 text-xs tabular-nums hover:text-accent" onclick={() => date = t.date} title={t.date + ' · ' + t.count + ' answers'}>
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
			{#if !compact && (r.hasSkills || view !== 'schedule')}<Segmented options={views} bind:value={view} label="Memory view" />{/if}
		</div>
		<p class="text-sm text-muted">
			{#if view === 'schedule'}
				{r.newWords} new · {r.practice} practice only. These are excluded from changes. The scheduled card can switch between active and passive memory.
			{:else}
				Includes transfer from the other skill. Only words with both measurements count. {r.words.filter(w => w.status === 'No snapshot').length} words lack historical snapshots.
			{/if}
		</p>
		<div class="grid gap-3 {compact ? '' : 'lg:grid-cols-2'}">
			{#each ['stability','difficulty'] as const as key}
				{@const buckets = r[key]}
				{@const field = key === 'stability' ? 'ds' : 'dd'}
				{@const changes = r.words.filter(w => w[field] !== null).sort((a,b) => a[field]! - b[field]!)}
				{@const total = buckets.reduce((n,b) => n+b.count,0)}
				<section class="card space-y-3 p-4">
					<h3 class="font-semibold">{key === 'stability' ? 'Stability · days' : 'Difficulty · points'} <span class="text-xs font-normal text-muted">· {total} comparable words</span></h3>
					{#if total}
						<div class="flex h-5 overflow-hidden rounded-md">
							{#each buckets as b}<div class={tone(b.sign,key === 'difficulty')} style:width={pc(b.share,3)}></div>{/each}
						</div>
						<div class="grid grid-cols-3 gap-1">
							{#each buckets as b}
								<div class="text-sm tabular-nums">
									<div class="flex items-center gap-1 text-muted"><span class="h-2 w-2 rounded-full {tone(b.sign,key === 'difficulty')}"></span>{['Down','Flat','Up'][b.sign+1]}</div>
									<p class="font-semibold">{b.count} · {pc(b.share,1)}</p>
									<p class="text-xs text-muted">{b.count ? 'Median ' + delta(b.median) : '—'}</p>
								</div>
							{/each}
						</div>
						{#if !compact}
							<div class="relative flex h-28 items-stretch">
								<div class="pointer-events-none absolute inset-x-0 top-1/2 border-t border-line"></div>
								{#each changes as w}
									{@const v = w[field]!}
									{@const description = w.lang + ' · ' + w.word + ' · ' + delta(v) + (field === 'ds' ? ' days' : ' points')}
									<a class="relative flex-1 hover:bg-sunken focus:bg-sunken" href={statsWordUrl(w.lang,w.word)} title={description} aria-label={description}>
										<span class="absolute inset-x-0 mx-auto block max-w-5 rounded-sm {tone(v,field === 'dd')}"
											style:top={v <= 0 ? '50%' : undefined} style:bottom={v > 0 ? '50%' : undefined}
											style:height={v === 0 ? '2px' : 'max(2px, ' + Math.abs(v) / span[field] * 49 + '%)'}></span>
									</a>
								{/each}
							</div>
							<p class="text-xs text-muted">One bar per word · {delta(changes[0][field])} to {delta(changes[changes.length-1][field])}. Above zero = increase.</p>
						{/if}
					{:else}<p class="text-sm text-muted">No comparable measurements.</p>{/if}
				</section>
			{/each}
		</div>
		<p class="text-xs text-muted">Higher stability means longer retention. Lower difficulty means easier recall.
			{#if r.inferred} * Difficulty inferred for {r.inferred} words from the next measurement or current card with matching stability.{/if}</p>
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
	{/if}
</div>
