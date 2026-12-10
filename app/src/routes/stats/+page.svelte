<script lang="ts">
	import { api, errorMessage } from '#lib/state/api.js';
	import type { Lang } from '#lib/langs.js';
	import LangBadge from '#lib/ui/LangBadge.svelte';
	import Bars from '#lib/ui/stats/Bars.svelte';
	import Panel from '#lib/ui/stats/Panel.svelte';

	// Statystyki "dla naukowca": wszystko z surowych logów odpowiedzi i stanu FSRS.
	type Acc = { label: string; n: number; correct: number; accuracy: number | null };
	type Count = { label: string; n: number };
	interface Detail {
		generatedAt: string;
		overview: {
			cards: number; answers: number; events: number; accuracy: number | null; firstTryAccuracy: number | null;
			activeDays: number; streak: number; studyMinutes: number; expectedKnown: number; dueNow: number;
			lapses: number; mature: number; hintRate: number | null;
		};
		perLang: { lang: Lang; cards: number; n: number; accuracy: number | null; dueNow: number; expectedKnown: number; medianStability: number | null }[];
		daily: { day: string; answers: number; correct: number; newWords: number; minutes: number }[];
		forecast: { day: string; due: number }[];
		memory: { states: Count[]; stability: Count[]; difficulty: Count[]; retrievabilityNow: Count[] };
		calibration: { bins: { label: string; n: number; predicted: number | null; actual: number | null }[]; logLoss: number | null; rmse: number | null; n: number };
		forgetting: Acc[];
		inSession: Acc[];
		byAttempt: Acc[];
		modes: { mode: string; n: number; accuracy: number | null; latencyP25: number | null; latencyMedian: number | null; latencyP75: number | null; avgScore: number | null; hintRate: number | null }[];
		ratings: Count[];
		scoreHist: Count[];
		latencyHist: Count[];
		hours: Acc[];
		variants: { variant: string; n: number; accuracy: number | null }[];
		hardest: { word: string; lang: Lang; n: number; wrong: number; hints: number; accuracy: number; rank: number | null; stability: number | null; difficulty: number | null; lapses: number | null; due: string | null; retrievability: number | null }[];
		coverage: { lang: Lang; total: number; tiers: { top: number; seen: number; mature: number }[] }[];
	}

	let data = $state<Detail | null>(null);
	let error = $state<string | null>(null);
	let activityRange = $state<'auto' | 14 | 30 | 60>('auto');
	let forecastDays = $state<14 | 30>(14);

	function load() {
		error = null;
		api<Detail>(`/v2/stats/detail?tz=${new Date().getTimezoneOffset()}`)
			.then((d) => (data = d))
			.catch((e) => (error = errorMessage(e)));
	}
	$effect(load);

	const pc = (v: number | null | undefined, digits = 0) => (v === null || v === undefined ? '—' : `${(v * 100).toFixed(digits)}%`);
	const num = (v: number | null | undefined, digits = 1) => (v === null || v === undefined ? '—' : v.toFixed(digits));
	const days = (v: number | null | undefined) => (v === null || v === undefined ? '—' : v < 1 ? `${(v * 24).toFixed(1)}h` : `${v.toFixed(1)}d`);
	const duration = (mins: number) => (mins < 60 ? `${mins} min` : `${Math.floor(mins / 60)}h ${mins % 60}m`);
	const accTone = (v: number | null | undefined) => (v === null || v === undefined ? '' : v >= 0.85 ? 'text-ok' : v < 0.72 ? 'text-bad' : 'text-ink');
	const accBars = (rows: Acc[]) => rows.map((r) => ({ label: r.label, value: r.accuracy, note: `n=${r.n}` }));
	const countBars = (rows: Count[]) => rows.map((r) => ({ label: r.label, value: r.n }));

	// Przycinamy puste wiodące dni, żeby po kilku dniach nauki wykres nie składał się z 55 zer po lewej
	const visibleDaily = $derived.by(() => {
		const d = data?.daily ?? [];
		if (activityRange !== 'auto') return d.slice(-activityRange);
		const firstActive = d.findIndex((x) => x.answers > 0 || x.newWords > 0);
		if (firstActive < 0) return d.slice(-14);
		const start = Math.max(0, Math.min(d.length - 7, firstActive - 1));
		return d.slice(start);
	});
	const visibleForecast = $derived((data?.forecast ?? []).slice(0, forecastDays));

	function exportJson() {
		if (!data) return;
		const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
		const a = document.createElement('a');
		a.href = URL.createObjectURL(blob);
		a.download = `lexidrift-stats-${data.generatedAt.slice(0, 10)}.json`;
		a.click();
		URL.revokeObjectURL(a.href);
	}
</script>

<svelte:head><title>Stats · lexidrift</title></svelte:head>

<div class="mb-4 flex flex-wrap items-center gap-2 sm:gap-3">
	<h1 class="text-xl font-semibold">Stats</h1>
	{#if data}<span class="font-mono text-[11px] text-faint">updated {new Date(data.generatedAt).toLocaleTimeString()}</span>{/if}
	<span class="ml-auto flex flex-wrap gap-2">
		<button class="btn h-8 px-2.5 text-xs sm:text-[13px]" onclick={load}>refresh</button>
		<button class="btn h-8 px-2.5 text-xs sm:text-[13px]" onclick={exportJson} disabled={!data}>export json</button>
	</span>
</div>

{#if error}
	<p class="rounded-md border border-bad/40 bg-bad-soft px-3 py-2 text-sm text-bad">{error}</p>
{:else if !data}
	<div class="h-40 animate-pulse rounded-xl bg-sunken"></div>
{:else}
	{@const o = data.overview}
	{@const retention = o.cards ? o.expectedKnown / o.cards : null}
	<div class="space-y-4">
		<!-- KPI: pogrupowane z czytelnym kontekstem pod każdą liczbą -->
		<div class="grid grid-cols-2 gap-2.5 font-mono sm:grid-cols-4">
			<div class="rounded-xl border border-line bg-panel p-3" title="Σ retrievability over all cards: how many you would recall right now">
				<div class="text-[10px] tracking-wider text-faint uppercase">expected known</div>
				<div class="mt-1 text-xl font-medium text-ink">{num(o.expectedKnown)}</div>
				<div class="mt-0.5 text-[11px] text-faint">of {o.cards} words{retention !== null ? ` (${pc(retention)})` : ''}</div>
			</div>
			<div class="rounded-xl border border-line bg-panel p-3" title="Reviews waiting today and mature cards (stability ≥ 21 days)">
				<div class="text-[10px] tracking-wider text-faint uppercase">due today</div>
				<div class="mt-1 text-xl font-medium {o.dueNow === 0 ? 'text-ok' : 'text-warn'}">{o.dueNow}</div>
				<div class="mt-0.5 text-[11px] text-faint">{o.mature} mature (S≥21d)</div>
			</div>
			<div class="rounded-xl border border-line bg-panel p-3" title="First-try attempts that went to FSRS (real long-term recall) vs all attempts">
				<div class="text-[10px] tracking-wider text-faint uppercase">first-try accuracy</div>
				<div class="mt-1 text-xl font-medium {accTone(o.firstTryAccuracy)}">{pc(o.firstTryAccuracy)}</div>
				<div class="mt-0.5 text-[11px] text-faint">all attempts {pc(o.accuracy)}</div>
			</div>
			<div class="rounded-xl border border-line bg-panel p-3" title="Total answers logged and share answered with at least one hint">
				<div class="text-[10px] tracking-wider text-faint uppercase">answers</div>
				<div class="mt-1 text-xl font-medium text-ink">{o.answers}</div>
				<div class="mt-0.5 text-[11px] text-faint">hints {pc(o.hintRate)} · {o.events} events</div>
			</div>
			<div class="rounded-xl border border-line bg-panel p-3" title="Consecutive days with answers">
				<div class="text-[10px] tracking-wider text-faint uppercase">streak</div>
				<div class="mt-1 text-xl font-medium text-accent-ink">{o.streak}d</div>
				<div class="mt-0.5 text-[11px] text-faint">{o.activeDays} active days total</div>
			</div>
			<div class="rounded-xl border border-line bg-panel p-3" title="Sum of active answer times (capped at 2 min each)">
				<div class="text-[10px] tracking-wider text-faint uppercase">study time</div>
				<div class="mt-1 text-xl font-medium text-ink">{duration(o.studyMinutes)}</div>
				<div class="mt-0.5 text-[11px] text-faint">{o.activeDays ? `~${Math.round(o.studyMinutes / o.activeDays)} min / day` : '—'}</div>
			</div>
			<div class="rounded-xl border border-line bg-panel p-3" title="Times a learned word was forgotten">
				<div class="text-[10px] tracking-wider text-faint uppercase">lapses</div>
				<div class="mt-1 text-xl font-medium {o.lapses > 0 ? 'text-bad' : 'text-ink'}">{o.lapses}</div>
				<div class="mt-0.5 text-[11px] text-faint">{o.cards ? `${(o.lapses / o.cards).toFixed(2)} / card` : '—'}</div>
			</div>
			<div class="rounded-xl border border-line bg-panel p-3" title="FSRS calibration: RMSE across predicted recall bins">
				<div class="text-[10px] tracking-wider text-faint uppercase">FSRS fit</div>
				<div class="mt-1 text-xl font-medium text-ink">{data.calibration.rmse !== null ? `${(data.calibration.rmse * 100).toFixed(1)}pp` : '—'}</div>
				<div class="mt-0.5 text-[11px] text-faint">RMSE · n={data.calibration.n}</div>
			</div>
		</div>

		<Panel title="per language" hint="ΣR = expected words recalled right now · median S = typical memory stability">
			<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
			<div class="table-scroll" tabindex="0" role="region" aria-label="Per language statistics">
				<table class="w-full border-collapse font-mono text-xs whitespace-nowrap">
					<thead class="text-faint">
						<tr>
							<th class="sticky left-0 z-10 bg-panel py-1.5 pr-3 text-left">lang</th>
							<th class="px-2 py-1.5 text-right">words</th>
							<th class="px-2 py-1.5 text-right">answers</th>
							<th class="px-2 py-1.5 text-right">accuracy</th>
							<th class="px-2 py-1.5 text-right">ΣR (retention)</th>
							<th class="px-2 py-1.5 text-right">median S</th>
							<th class="py-1.5 pl-2 text-right">due</th>
						</tr>
					</thead>
					<tbody>
						{#each data.perLang as l (l.lang)}
							{@const rPct = l.cards ? l.expectedKnown / l.cards : null}
							<tr class="border-t border-line-soft">
								<td class="sticky left-0 z-10 bg-panel py-2 pr-3"><LangBadge lang={l.lang} /></td>
								<td class="px-2 py-2 text-right">{l.cards}</td>
								<td class="px-2 py-2 text-right text-muted">{l.n}</td>
								<td class="px-2 py-2 text-right font-medium {accTone(l.accuracy)}">{pc(l.accuracy)}</td>
								<td class="px-2 py-2 text-right">
									<span>{num(l.expectedKnown)}</span>
									{#if rPct !== null}<span class="ml-1 text-faint">({pc(rPct)})</span>{/if}
								</td>
								<td class="px-2 py-2 text-right">{days(l.medianStability)}</td>
								<td class="py-2 pl-2 text-right {l.dueNow > 0 ? 'font-medium text-warn' : 'text-ok'}">{l.dueNow}</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		</Panel>

		<Panel title="activity · {activityRange === 'auto' ? `last ${visibleDaily.length} days` : `last ${activityRange} days`}" hint="answers vs correct per day; tap or hover any bar for exact numbers">
			<div class="mb-3 flex flex-wrap gap-1.5 font-mono text-[11px]">
				{#each [['auto', 'active'], [14, '14d'], [30, '30d'], [60, '60d']] as [v, lbl] (v)}
					<button
						type="button"
						class="rounded-full border px-2.5 py-0.5 {activityRange === v ? 'border-accent bg-accent-soft text-accent-ink' : 'border-line text-muted hover:text-ink'}"
						onclick={() => (activityRange = v as typeof activityRange)}>{lbl}</button
					>
				{/each}
			</div>
			<Bars items={visibleDaily.map((d) => ({ label: d.day.slice(5), value: d.answers, value2: d.correct, note: d.answers ? `${pc(d.correct / d.answers)} ok · ${d.minutes} min` : undefined }))} series={['answers', 'correct']} labelEvery={visibleDaily.length > 20 ? 5 : 1} />
			<div class="mt-4 grid gap-4 sm:grid-cols-2">
				<div class="min-w-0">
					<p class="mb-1 font-mono text-[11px] text-faint">minutes per day</p>
					<Bars items={visibleDaily.map((d) => ({ label: d.day.slice(5), value: d.minutes }))} height={76} format={(v) => `${Math.round(v)}m`} labelEvery={visibleDaily.length > 16 ? 5 : 1} />
				</div>
				<div class="min-w-0">
					<p class="mb-1 font-mono text-[11px] text-faint">new words per day</p>
					<Bars items={visibleDaily.map((d) => ({ label: d.day.slice(5), value: d.newWords }))} height={76} format={(v) => String(v)} labelEvery={visibleDaily.length > 16 ? 5 : 1} color="bg-test" />
				</div>
			</div>
		</Panel>

		<Panel title="review forecast · next {forecastDays} days" hint="cards becoming due per day (day 0 includes overdue)">
			<div class="mb-3 flex gap-1.5 font-mono text-[11px]">
				{#each [14, 30] as d (d)}
					<button
						type="button"
						class="rounded-full border px-2.5 py-0.5 {forecastDays === d ? 'border-accent bg-accent-soft text-accent-ink' : 'border-line text-muted hover:text-ink'}"
						onclick={() => (forecastDays = d as 14 | 30)}>{d}d</button
					>
				{/each}
			</div>
			<Bars items={visibleForecast.map((d, i) => ({ label: i === 0 ? 'now' : d.day.slice(5), value: d.due }))} format={(v) => String(v)} labelEvery={forecastDays > 14 ? 5 : 2} color="bg-warn" showValues={forecastDays <= 14} />
		</Panel>

		<div class="grid gap-4 sm:grid-cols-2">
			<Panel title="memory stability (S)" hint="days until recall drops to 90%">
				<Bars items={countBars(data.memory.stability)} format={(v) => String(v)} height={96} />
			</Panel>
			<Panel title="difficulty (D, 1–10)" hint="FSRS difficulty per word">
				<Bars items={countBars(data.memory.difficulty)} format={(v) => String(v)} height={96} color="bg-bad" />
			</Panel>
			<Panel title="retrievability now (R)" hint="predicted chance to recall each word right now">
				<Bars items={countBars(data.memory.retrievabilityNow)} format={(v) => String(v)} height={96} color="bg-ok" />
			</Panel>
			<Panel title="card states">
				<Bars items={countBars(data.memory.states)} format={(v) => String(v)} height={96} />
			</Panel>
		</div>

		<Panel title="FSRS calibration" hint="predicted recall (R before the question) vs what actually happened on the first try. Good model = bars equal.">
			<Bars items={data.calibration.bins.map((b) => ({ label: b.label, value: b.predicted, value2: b.actual, note: `n=${b.n}` }))} series={['predicted', 'actual']} max={1} format={(v) => pc(v)} />
			<p class="mt-2 font-mono text-[11px] text-faint">n={data.calibration.n} · log-loss {num(data.calibration.logLoss, 3)} · RMSE(bins) {num(data.calibration.rmse, 3)}{data.calibration.n < 50 ? ' · too few reviews yet — needs days of data' : ''}</p>
		</Panel>

		<div class="grid gap-4 sm:grid-cols-2">
			<Panel title="forgetting curve (observed)" hint="first-try accuracy vs time since the previous review">
				<Bars items={accBars(data.forgetting)} max={1} format={(v) => pc(v)} height={100} />
			</Panel>
			<Panel title="in-session recall vs gap" hint="accuracy vs number of other cards since the word was last shown">
				<Bars items={accBars(data.inSession)} max={1} format={(v) => pc(v)} height={100} color="bg-ok" />
			</Panel>
			<Panel title="accuracy by attempt in session" hint="1 = first time the word was asked in that session">
				<Bars items={accBars(data.byAttempt)} max={1} format={(v) => pc(v)} height={100} />
			</Panel>
			<Panel title="FSRS ratings (first try)" hint="derived from correctness × hints × speed">
				<Bars items={countBars(data.ratings)} format={(v) => String(v)} height={100} color="bg-warn" />
			</Panel>
			<Panel title="answer score distribution" hint="0 = wrong, 1 = right, fast, no hints">
				<Bars items={countBars(data.scoreHist)} format={(v) => String(v)} height={100} />
			</Panel>
			<Panel title="response time (correct answers)" hint="seconds from question to first check">
				<Bars items={countBars(data.latencyHist)} format={(v) => String(v)} height={100} color="bg-test" />
			</Panel>
		</div>

		<Panel title="question types">
			<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
			<div class="table-scroll" tabindex="0" role="region" aria-label="Question types statistics">
				<table class="w-full border-collapse font-mono text-xs whitespace-nowrap">
					<thead class="text-faint">
						<tr>
							<th class="sticky left-0 z-10 bg-panel py-1.5 pr-3 text-left">mode</th>
							<th class="px-2 py-1.5 text-right">n</th>
							<th class="px-2 py-1.5 text-right">accuracy</th>
							<th class="px-2 py-1.5 text-right">avg score</th>
							<th class="px-2 py-1.5 text-right">hints</th>
							<th class="px-2 py-1.5 text-right">p25</th>
							<th class="px-2 py-1.5 text-right">median</th>
							<th class="py-1.5 pl-2 text-right">p75</th>
						</tr>
					</thead>
					<tbody>
						{#each data.modes as m (m.mode)}
							<tr class="border-t border-line-soft">
								<td class="sticky left-0 z-10 bg-panel py-1.5 pr-3 font-medium">{m.mode}</td>
								<td class="px-2 py-1.5 text-right">{m.n}</td>
								<td class="px-2 py-1.5 text-right {accTone(m.accuracy)}">{pc(m.accuracy)}</td>
								<td class="px-2 py-1.5 text-right">{num(m.avgScore, 2)}</td>
								<td class="px-2 py-1.5 text-right">{pc(m.hintRate)}</td>
								<td class="px-2 py-1.5 text-right text-muted">{num(m.latencyP25)}s</td>
								<td class="px-2 py-1.5 text-right text-ink">{num(m.latencyMedian)}s</td>
								<td class="py-1.5 pl-2 text-right text-muted">{num(m.latencyP75)}s</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		</Panel>

		<Panel title="time of day" hint="answers (top) and accuracy (bottom) by hour in your local time">
			<Bars items={data.hours.map((h) => ({ label: h.label, value: h.n, note: `accuracy ${pc(h.accuracy)}` }))} format={(v) => String(v)} height={74} labelEvery={3} />
			<div class="mt-3"><Bars items={accBars(data.hours)} max={1} format={(v) => pc(v)} height={56} labelEvery={3} color="bg-ok" /></div>
		</Panel>

		<Panel title="hardest words" hint="most wrong answers · R = predicted recall now · S = stability · D = difficulty">
			<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
			<div class="table-scroll" tabindex="0" role="region" aria-label="Hardest words">
				<table class="w-full border-collapse font-mono text-xs whitespace-nowrap">
					<thead class="text-faint">
						<tr>
							<th class="sticky left-0 z-10 bg-panel py-1.5 pr-3 text-left">word</th>
							<th class="px-2 py-1.5 text-right">rank</th>
							<th class="px-2 py-1.5 text-right">n</th>
							<th class="px-2 py-1.5 text-right">wrong</th>
							<th class="px-2 py-1.5 text-right">acc</th>
							<th class="px-2 py-1.5 text-right">hints</th>
							<th class="px-2 py-1.5 text-right">lapses</th>
							<th class="px-2 py-1.5 text-right">S</th>
							<th class="px-2 py-1.5 text-right">D</th>
							<th class="px-2 py-1.5 text-right">R</th>
							<th class="py-1.5 pl-2 text-right">due</th>
						</tr>
					</thead>
					<tbody>
						{#each data.hardest as w (w.lang + w.word)}
							<tr class="border-t border-line-soft">
								<td class="sticky left-0 z-10 bg-panel py-1.5 pr-3"><LangBadge lang={w.lang} label={false} /> {w.word}</td>
								<td class="px-2 py-1.5 text-right text-faint">{w.rank ?? '—'}</td>
								<td class="px-2 py-1.5 text-right">{w.n}</td>
								<td class="px-2 py-1.5 text-right font-medium text-bad">{w.wrong}</td>
								<td class="px-2 py-1.5 text-right {accTone(w.accuracy)}">{pc(w.accuracy)}</td>
								<td class="px-2 py-1.5 text-right text-muted">{w.hints || '—'}</td>
								<td class="px-2 py-1.5 text-right">{w.lapses ?? '—'}</td>
								<td class="px-2 py-1.5 text-right">{days(w.stability)}</td>
								<td class="px-2 py-1.5 text-right">{num(w.difficulty)}</td>
								<td class="px-2 py-1.5 text-right">{pc(w.retrievability)}</td>
								<td class="py-1.5 pl-2 text-right text-muted">{w.due ? w.due.slice(5, 10) : '—'}</td>
							</tr>
						{:else}
							<tr><td colspan="11" class="py-3 text-center text-faint">no mistakes yet</td></tr>
						{/each}
					</tbody>
				</table>
			</div>
		</Panel>

		<Panel title="frequency-list coverage" hint="share of the N most frequent words started / mature (S≥21d)">
			<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
			<div class="table-scroll" tabindex="0" role="region" aria-label="Frequency list coverage">
				<table class="w-full border-collapse font-mono text-xs whitespace-nowrap">
					<thead class="text-faint">
						<tr>
							<th class="sticky left-0 z-10 bg-panel py-1.5 pr-3 text-left">lang</th>
							{#each [100, 500, 1000, 2000, 5000] as t (t)}<th class="px-2 py-1.5 text-right">top {t}</th>{/each}
						</tr>
					</thead>
					<tbody>
						{#each data.coverage as c (c.lang)}
							<tr class="border-t border-line-soft">
								<td class="sticky left-0 z-10 bg-panel py-1.5 pr-3"><LangBadge lang={c.lang} /></td>
								{#each c.tiers as t (t.top)}
									<td class="px-2 py-1.5 text-right" title="started {t.seen}, mature {t.mature}">{pc(t.seen / t.top, 1)} <span class="text-faint">/ {pc(t.mature / t.top, 1)}</span></td>
								{/each}
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		</Panel>

		{#if data.variants.length}
			<Panel title="experiments" hint="in-session spacing variants (gap multipliers) and their accuracy">
				<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
				<div class="table-scroll" tabindex="0" role="region" aria-label="Spacing experiments">
					<table class="w-full border-collapse font-mono text-xs whitespace-nowrap">
						<thead class="text-faint"><tr><th class="py-1.5 pr-3 text-left">variant</th><th class="px-2 py-1.5 text-right">n</th><th class="py-1.5 pl-2 text-right">accuracy</th></tr></thead>
						<tbody>
							{#each data.variants as v (v.variant)}
								<tr class="border-t border-line-soft"><td class="py-1.5 pr-3">{v.variant}</td><td class="px-2 py-1.5 text-right">{v.n}</td><td class="py-1.5 pl-2 text-right">{pc(v.accuracy)}</td></tr>
							{/each}
						</tbody>
					</table>
				</div>
			</Panel>
		{/if}
	</div>
{/if}
