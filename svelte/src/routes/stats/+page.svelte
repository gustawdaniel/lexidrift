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
	const accBars = (rows: Acc[]) => rows.map((r) => ({ label: r.label, value: r.accuracy, note: `n=${r.n}` }));
	const countBars = (rows: Count[]) => rows.map((r) => ({ label: r.label, value: r.n }));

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

<div class="mb-4 flex items-center gap-3">
	<h1 class="text-xl font-semibold">Stats</h1>
	{#if data}<span class="font-mono text-[11px] text-faint">generated {new Date(data.generatedAt).toLocaleTimeString()}</span>{/if}
	<span class="ml-auto flex gap-2">
		<button class="btn" onclick={load}>refresh</button>
		<button class="btn" onclick={exportJson} disabled={!data}>export json</button>
	</span>
</div>

{#if error}
	<p class="rounded-md border border-bad/40 bg-bad-soft px-3 py-2 text-sm text-bad">{error}</p>
{:else if !data}
	<div class="h-40 animate-pulse rounded-xl bg-sunken"></div>
{:else}
	{@const o = data.overview}
	<div class="space-y-4">
		<!-- KPI -->
		<div class="grid grid-cols-2 gap-2 font-mono sm:grid-cols-4">
			{#each [
				['words in FSRS', String(o.cards), 'cards with a schedule'],
				['expected known now', num(o.expectedKnown), 'Σ retrievability over all cards: how many you would recall right now'],
				['mature (S≥21d)', String(o.mature), 'stability of 3+ weeks'],
				['due today', String(o.dueNow), 'reviews waiting today'],
				['answers', String(o.answers), `${o.events} logged events in total`],
				['accuracy (all)', pc(o.accuracy), 'all attempts incl. in-session repeats'],
				['first-try accuracy', pc(o.firstTryAccuracy), 'attempts that went to FSRS: real long-term recall'],
				['hint rate', pc(o.hintRate), 'answers with at least one hint'],
				['streak', `${o.streak}d`, 'consecutive days with answers'],
				['active days', String(o.activeDays), ''],
				['study time', `${o.studyMinutes} min`, 'sum of answer times (capped at 2 min each)'],
				['lapses', String(o.lapses), 'times a learned word was forgotten']
			] as [label, value, hint] (label)}
				<div class="rounded-lg border border-line bg-panel p-3" title={hint}>
					<div class="text-[10px] tracking-wider text-faint uppercase">{label}</div>
					<div class="mt-1 text-xl">{value}</div>
				</div>
			{/each}
		</div>

		<Panel title="per language">
			<table class="w-full font-mono text-xs">
				<thead class="text-faint"><tr><th class="py-1 text-left">lang</th><th class="text-right">words</th><th class="text-right">answers</th><th class="text-right">accuracy</th><th class="text-right">ΣR</th><th class="text-right">median S</th><th class="text-right">due</th></tr></thead>
				<tbody>
					{#each data.perLang as l (l.lang)}
						<tr class="border-t border-line-soft"><td class="py-1"><LangBadge lang={l.lang} /></td><td class="text-right">{l.cards}</td><td class="text-right">{l.n}</td><td class="text-right">{pc(l.accuracy)}</td><td class="text-right">{num(l.expectedKnown)}</td><td class="text-right">{days(l.medianStability)}</td><td class="text-right">{l.dueNow}</td></tr>
					{/each}
				</tbody>
			</table>
		</Panel>

		<Panel title="activity · last 60 days" hint="answers vs correct per day; hover for values">
			<Bars items={data.daily.map((d) => ({ label: d.day.slice(5), value: d.answers, value2: d.correct }))} series={['answers', 'correct']} labelEvery={7} />
			<div class="mt-4 grid gap-4 sm:grid-cols-2">
				<div><p class="mb-1 font-mono text-[11px] text-faint">minutes per day</p><Bars items={data.daily.map((d) => ({ label: d.day.slice(8), value: d.minutes }))} height={70} labelEvery={7} /></div>
				<div><p class="mb-1 font-mono text-[11px] text-faint">new words per day</p><Bars items={data.daily.map((d) => ({ label: d.day.slice(8), value: d.newWords }))} height={70} labelEvery={7} color="bg-test" /></div>
			</div>
		</Panel>

		<Panel title="review forecast · next 30 days" hint="cards becoming due per day (day 0 includes overdue)">
			<Bars items={data.forecast.map((d, i) => ({ label: i === 0 ? 'now' : d.day.slice(8), value: d.due }))} format={(v) => String(v)} labelEvery={5} color="bg-warn" />
		</Panel>

		<div class="grid gap-4 sm:grid-cols-2">
			<Panel title="memory stability (S)" hint="days until recall drops to 90%">
				<Bars items={countBars(data.memory.stability)} format={(v) => String(v)} height={90} />
			</Panel>
			<Panel title="difficulty (D, 1–10)" hint="FSRS difficulty per word">
				<Bars items={countBars(data.memory.difficulty)} format={(v) => String(v)} height={90} color="bg-bad" />
			</Panel>
			<Panel title="retrievability now (R)" hint="predicted chance to recall each word right now">
				<Bars items={countBars(data.memory.retrievabilityNow)} format={(v) => String(v)} height={90} color="bg-ok" />
			</Panel>
			<Panel title="card states">
				<Bars items={countBars(data.memory.states)} format={(v) => String(v)} height={90} />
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
			<table class="w-full font-mono text-xs">
				<thead class="text-faint"><tr><th class="py-1 text-left">mode</th><th class="text-right">n</th><th class="text-right">accuracy</th><th class="text-right">avg score</th><th class="text-right">hints</th><th class="text-right">p25</th><th class="text-right">median</th><th class="text-right">p75</th></tr></thead>
				<tbody>
					{#each data.modes as m (m.mode)}
						<tr class="border-t border-line-soft"><td class="py-1">{m.mode}</td><td class="text-right">{m.n}</td><td class="text-right">{pc(m.accuracy)}</td><td class="text-right">{num(m.avgScore, 2)}</td><td class="text-right">{pc(m.hintRate)}</td><td class="text-right">{num(m.latencyP25)}s</td><td class="text-right">{num(m.latencyMedian)}s</td><td class="text-right">{num(m.latencyP75)}s</td></tr>
					{/each}
				</tbody>
			</table>
		</Panel>

		<Panel title="time of day" hint="answers and accuracy by hour (your local time)">
			<Bars items={data.hours.map((h) => ({ label: h.label, value: h.n, note: `accuracy ${pc(h.accuracy)}` }))} format={(v) => String(v)} height={70} labelEvery={3} />
			<div class="mt-2"><Bars items={accBars(data.hours)} max={1} format={(v) => pc(v)} height={50} labelEvery={3} color="bg-ok" /></div>
		</Panel>

		<Panel title="hardest words" hint="most wrong answers; R = predicted recall now, S = stability, D = difficulty">
			<div class="overflow-x-auto">
				<table class="w-full font-mono text-xs">
					<thead class="text-faint"><tr><th class="py-1 text-left">word</th><th class="text-right">rank</th><th class="text-right">n</th><th class="text-right">wrong</th><th class="text-right">acc</th><th class="text-right">hints</th><th class="text-right">lapses</th><th class="text-right">S</th><th class="text-right">D</th><th class="text-right">R</th><th class="text-right">due</th></tr></thead>
					<tbody>
						{#each data.hardest as w (w.lang + w.word)}
							<tr class="border-t border-line-soft">
								<td class="py-1"><LangBadge lang={w.lang} label={false} /> {w.word}</td>
								<td class="text-right">{w.rank ?? '—'}</td><td class="text-right">{w.n}</td><td class="text-right text-bad">{w.wrong}</td>
								<td class="text-right">{pc(w.accuracy)}</td><td class="text-right">{w.hints}</td><td class="text-right">{w.lapses ?? '—'}</td>
								<td class="text-right">{days(w.stability)}</td><td class="text-right">{num(w.difficulty)}</td><td class="text-right">{pc(w.retrievability)}</td>
								<td class="text-right">{w.due ? w.due.slice(5, 10) : '—'}</td>
							</tr>
						{:else}
							<tr><td colspan="11" class="py-3 text-center text-faint">no mistakes yet</td></tr>
						{/each}
					</tbody>
				</table>
			</div>
		</Panel>

		<Panel title="frequency-list coverage" hint="how many of the N most frequent words you have started / made mature (S≥21d)">
			<table class="w-full font-mono text-xs">
				<thead class="text-faint"><tr><th class="py-1 text-left">lang</th>{#each [100, 500, 1000, 2000, 5000] as t (t)}<th class="text-right">top {t}</th>{/each}</tr></thead>
				<tbody>
					{#each data.coverage as c (c.lang)}
						<tr class="border-t border-line-soft">
							<td class="py-1"><LangBadge lang={c.lang} /></td>
							{#each c.tiers as t (t.top)}
								<td class="text-right" title="started {t.seen}, mature {t.mature}">{pc(t.seen / t.top, 1)} <span class="text-faint">/ {pc(t.mature / t.top, 1)}</span></td>
							{/each}
						</tr>
					{/each}
				</tbody>
			</table>
		</Panel>

		{#if data.variants.length}
			<Panel title="experiments" hint="in-session spacing variants (gap multipliers) and their accuracy">
				<table class="w-full font-mono text-xs">
					<thead class="text-faint"><tr><th class="py-1 text-left">variant</th><th class="text-right">n</th><th class="text-right">accuracy</th></tr></thead>
					<tbody>
						{#each data.variants as v (v.variant)}
							<tr class="border-t border-line-soft"><td class="py-1">{v.variant}</td><td class="text-right">{v.n}</td><td class="text-right">{pc(v.accuracy)}</td></tr>
						{/each}
					</tbody>
				</table>
			</Panel>
		{/if}
	</div>
{/if}
