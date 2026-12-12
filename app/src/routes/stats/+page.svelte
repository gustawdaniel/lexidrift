<script lang="ts">
	import { api, errorMessage } from '#lib/state/api.js';
	import { LANG_FLAG, wordUrl, type Lang } from '#lib/langs.js';
	import { sortRows } from '#lib/stats/log.js';
	import LangBadge from '#lib/ui/LangBadge.svelte';
	import Bars from '#lib/ui/stats/Bars.svelte';
	import Panel from '#lib/ui/stats/Panel.svelte';

	// Kokpit główny (/stats): tylko sygnały wysokowartościowe i wzorce behawioralne.
	// Głębsze analizy: Vocabulary & dynamics (/stats/vocabulary), Response time (/stats/time),
	// Expectation vs reality (/stats/calibration), Words (/stats/words).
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

	// Sortowanie tabel na Overview
	let langSort = $state<{ k: string; asc: boolean }>({ k: 'accuracy', asc: true });
	let modeSort = $state<{ k: string; asc: boolean }>({ k: 'n', asc: false });
	let hardSort = $state<{ k: string; asc: boolean }>({ k: 'wrong', asc: false });

	function toggleSort(cur: { k: string; asc: boolean }, k: string, ascByDefault: string[]) {
		if (cur.k === k) return { k, asc: !cur.asc };
		return { k, asc: ascByDefault.includes(k) };
	}
	const arrowOf = (cur: { k: string; asc: boolean }, k: string) => (cur.k === k ? (cur.asc ? ' ↑' : ' ↓') : '');

	const sortedPerLang = $derived(
		sortRows(data?.perLang ?? [], (r) => r[langSort.k as keyof typeof r] as string | number | null, langSort.asc)
	);
	const sortedModes = $derived(
		sortRows(data?.modes ?? [], (r) => r[modeSort.k as keyof typeof r] as string | number | null, modeSort.asc)
	);
	const sortedHardest = $derived(
		sortRows(data?.hardest ?? [], (r) => r[hardSort.k as keyof typeof r] as string | number | null, hardSort.asc)
	);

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

	// Przycinamy puste wiodące dni, żeby po kilku dniach nauki wykres nie składał się z samych zer po lewej
	const visibleDaily = $derived.by(() => {
		const d = data?.daily ?? [];
		if (activityRange !== 'auto') return d.slice(-activityRange);
		const firstActive = d.findIndex((x) => x.answers > 0 || x.newWords > 0);
		if (firstActive < 0) return d.slice(-14);
		const start = Math.max(0, Math.min(d.length - 7, firstActive - 1));
		return d.slice(start);
	});
	const visibleForecast = $derived((data?.forecast ?? []).slice(0, forecastDays));

	// Automatyczne wykrywanie kluczowych sygnałów behawioralnych z aktualnych danych
	const signals = $derived.by(() => {
		if (!data) return [];
		const out: { tone: 'ok' | 'warn' | 'bad' | 'info'; tag: string; text: string }[] = [];

		// 1) Najlepsza i najsłabsza godzina — tylko gdy różnica jest statystycznie istotna (test dwóch proporcji, |z| ≥ 2),
		// inaczej sygnał skakał między godzinami po kilku nowych odpowiedziach
		const solidHours = data.hours.filter((h) => h.n >= 30 && h.accuracy !== null);
		if (solidHours.length >= 2) {
			const best = [...solidHours].sort((a, b) => b.accuracy! - a.accuracy!)[0];
			const worst = [...solidHours].sort((a, b) => a.accuracy! - b.accuracy!)[0];
			const pool = (best.accuracy! * best.n + worst.accuracy! * worst.n) / (best.n + worst.n);
			const se = Math.sqrt(pool * (1 - pool) * (1 / best.n + 1 / worst.n));
			if (best.accuracy! - worst.accuracy! >= 0.08 && se > 0 && (best.accuracy! - worst.accuracy!) / se >= 2) {
				out.push({
					tone: 'info',
					tag: 'circadian',
					text: `Peak accuracy at ${best.label}:00 (${pc(best.accuracy)}, n=${best.n}) vs dip at ${worst.label}:00 (${pc(worst.accuracy)}, n=${worst.n}).`
				});
			}
		}

		// 2) Język będący głównym wąskim gardłem
		const activeLangs = data.perLang.filter((l) => l.n >= 20 && l.accuracy !== null);
		if (activeLangs.length >= 2) {
			const weakest = [...activeLangs].sort((a, b) => a.accuracy! - b.accuracy!)[0];
			const strongest = [...activeLangs].sort((a, b) => b.accuracy! - a.accuracy!)[0];
			if (strongest.accuracy! - weakest.accuracy! >= 0.06) {
				out.push({
					tone: weakest.accuracy! < 0.78 ? 'warn' : 'info',
					tag: 'bottleneck',
					text: `${LANG_FLAG[weakest.lang]} ${weakest.lang.toUpperCase()} has the highest friction (${pc(weakest.accuracy)} acc, median S ${days(weakest.medianStability)}) vs ${LANG_FLAG[strongest.lang]} ${strongest.lang.toUpperCase()} (${pc(strongest.accuracy)}).`
				});
			}
		}

		// 3) Szczyt fali powtórek w najbliższych 7 dniach
		const next7 = data.forecast.slice(1, 8);
		const peak = [...next7].sort((a, b) => b.due - a.due)[0];
		if (peak && peak.due >= 15) {
			out.push({
				tone: peak.due >= 35 ? 'warn' : 'info',
				tag: 'workload',
				text: `Next 7-day review peak: ${peak.due} cards on ${peak.day.slice(5)} — pace new words before that day if you want steady sessions.`
			});
		}

		// 4) Efekt pętli (różnica między 1. próbą a ogólną trafnością lub spadek przy próbie 4+)
		const att4 = data.byAttempt.find((a) => a.label === '4');
		const att2 = data.byAttempt.find((a) => a.label === '2');
		if (att4 && att2 && att4.n >= 15 && att4.accuracy !== null && att2.accuracy !== null && att4.accuracy < att2.accuracy - 0.05) {
			out.push({
				tone: 'bad',
				tag: 'leech loop',
				text: `Accuracy drops on 4th+ in-session attempts (${pc(att4.accuracy)} vs ${pc(att2.accuracy)} on 2nd) — stubborn cards are causing guessing loops.`
			});
		}

		return out;
	});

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
		<!-- KPI: 8 kluczowych wskaźników + linki do głębszych zakładek -->
		<div class="grid grid-cols-2 gap-2.5 font-mono sm:grid-cols-4">
			<a href="/stats/vocabulary" class="rounded-xl border border-line bg-panel p-3 transition-colors hover:border-accent/50" title="Σ retrievability over all cards: how many you would recall right now">
				<div class="text-[10px] tracking-wider text-faint uppercase">expected known</div>
				<div class="mt-1 text-xl font-medium text-ink">{num(o.expectedKnown)}</div>
				<div class="mt-0.5 text-[11px] text-faint">of {o.cards} words{retention !== null ? ` (${pc(retention)})` : ''}</div>
			</a>
			<div class="rounded-xl border border-line bg-panel p-3" title="Reviews waiting today and mature cards (stability ≥ 21 days)">
				<div class="text-[10px] tracking-wider text-faint uppercase">due today</div>
				<div class="mt-1 text-xl font-medium {o.dueNow === 0 ? 'text-ok' : 'text-warn'}">{o.dueNow}</div>
				<div class="mt-0.5 text-[11px] text-faint">{o.mature} mature (S≥21d)</div>
			</div>
			<a href="/stats/calibration" class="rounded-xl border border-line bg-panel p-3 transition-colors hover:border-accent/50" title="First-try attempts that went to FSRS (real long-term recall) vs all attempts">
				<div class="text-[10px] tracking-wider text-faint uppercase">first-try accuracy</div>
				<div class="mt-1 text-xl font-medium {accTone(o.firstTryAccuracy)}">{pc(o.firstTryAccuracy)}</div>
				<div class="mt-0.5 text-[11px] text-faint">all attempts {pc(o.accuracy)}</div>
			</a>
			<a href="/stats/vocabulary" class="rounded-xl border border-line bg-panel p-3 transition-colors hover:border-accent/50" title="Total answers logged and share answered with at least one hint">
				<div class="text-[10px] tracking-wider text-faint uppercase">answers</div>
				<div class="mt-1 text-xl font-medium text-ink">{o.answers}</div>
				<div class="mt-0.5 text-[11px] text-faint">hints {pc(o.hintRate)} · {o.events} events</div>
			</a>
			<div class="rounded-xl border border-line bg-panel p-3" title="Consecutive days with answers">
				<div class="text-[10px] tracking-wider text-faint uppercase">streak</div>
				<div class="mt-1 text-xl font-medium text-accent-ink">{o.streak}d</div>
				<div class="mt-0.5 text-[11px] text-faint">{o.activeDays} active days total</div>
			</div>
			<a href="/stats/time" class="rounded-xl border border-line bg-panel p-3 transition-colors hover:border-accent/50" title="Sum of active answer times (capped at 2 min each)">
				<div class="text-[10px] tracking-wider text-faint uppercase">study time</div>
				<div class="mt-1 text-xl font-medium text-ink">{duration(o.studyMinutes)}</div>
				<div class="mt-0.5 text-[11px] text-faint">{o.activeDays ? `~${Math.round(o.studyMinutes / o.activeDays)} min / day` : '—'}</div>
			</a>
			<a href="/stats/words" class="rounded-xl border border-line bg-panel p-3 transition-colors hover:border-accent/50" title="Times a learned word was forgotten">
				<div class="text-[10px] tracking-wider text-faint uppercase">lapses</div>
				<div class="mt-1 text-xl font-medium {o.lapses > 0 ? 'text-bad' : 'text-ink'}">{o.lapses}</div>
				<div class="mt-0.5 text-[11px] text-faint">{o.cards ? `${(o.lapses / o.cards).toFixed(2)} / card` : '—'}</div>
			</a>
			<a href="/stats/calibration" class="rounded-xl border border-line bg-panel p-3 transition-colors hover:border-accent/50" title="FSRS calibration: RMSE across predicted recall bins — click for full breakdown">
				<div class="text-[10px] tracking-wider text-faint uppercase">FSRS fit</div>
				<div class="mt-1 text-xl font-medium text-ink">{data.calibration.rmse !== null ? `${(data.calibration.rmse * 100).toFixed(1)}pp` : '—'}</div>
				<div class="mt-0.5 text-[11px] text-faint">RMSE · n={data.calibration.n} →</div>
			</a>
		</div>

		<!-- Automatyczne sygnały behawioralne -->
		{#if signals.length}
			<section class="rounded-xl border border-line bg-panel p-3 sm:p-4">
				<h2 class="label-caps mb-2">behavioral signals (auto-detected)</h2>
				<ul class="space-y-1.5 text-xs leading-relaxed">
					{#each signals as s (s.tag)}
						<li class="flex items-start gap-2">
							<span
								class="mt-0.5 inline-block shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] uppercase {s.tone === 'bad'
									? 'bg-bad-soft text-bad'
									: s.tone === 'warn'
										? 'bg-warn-soft text-warn'
										: s.tone === 'ok'
											? 'bg-ok-soft text-ok'
											: 'bg-accent-soft text-accent-ink'}"
							>
								{s.tag}
							</span>
							<span class="text-ink">{s.text}</span>
						</li>
					{/each}
				</ul>
			</section>
		{/if}

		<Panel
			title="per language"
			hint="ΣR = expected words recalled right now · median S = typical memory stability"
			guide={{
				why: 'Compares vocabulary size, recall efficiency, and workload across all languages side by side.',
				read: 'ΣR / words is your real-time retention bar; median S shows how long a typical card lasts before dropping to 90% recall.',
				action: 'Lower newPerDayByLang for any language with <78% accuracy or low median S until its retention climbs above 90%.'
			}}
		>
			<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
			<div class="table-scroll" tabindex="0" role="region" aria-label="Per language statistics">
				<table class="w-full border-collapse font-mono text-xs whitespace-nowrap">
					<thead class="text-faint">
						<tr>
							<th class="sticky left-0 z-10 bg-panel py-1.5 pr-3 text-left" aria-sort={langSort.k === 'lang' ? (langSort.asc ? 'ascending' : 'descending') : 'none'}>
								<button class="cursor-pointer hover:text-ink" onclick={() => (langSort = toggleSort(langSort, 'lang', ['lang']))}>lang{arrowOf(langSort, 'lang')}</button>
							</th>
							{#each [['cards', 'words'], ['n', 'answers'], ['accuracy', 'accuracy'], ['expectedKnown', 'ΣR (retention)'], ['medianStability', 'median S'], ['dueNow', 'due']] as [k, lbl] (k)}
								<th class="px-2 py-1.5 text-right" aria-sort={langSort.k === k ? (langSort.asc ? 'ascending' : 'descending') : 'none'}>
									<button class="cursor-pointer hover:text-ink" onclick={() => (langSort = toggleSort(langSort, k, ['accuracy', 'medianStability']))}>{lbl}{arrowOf(langSort, k)}</button>
								</th>
							{/each}
						</tr>
					</thead>
					<tbody>
						{#each sortedPerLang as l (l.lang)}
							{@const rPct = l.cards ? l.expectedKnown / l.cards : null}
							<tr class="border-t border-line-soft">
								<td class="sticky left-0 z-10 bg-panel py-2 pr-3"><LangBadge lang={l.lang} /></td>
								<td class="px-2 py-2 text-right">{l.cards}</td>
								<td class="px-2 py-2 text-right text-muted">{l.n}</td>
								<td class="px-2 py-2 text-right font-medium {accTone(l.accuracy)}">{pc(l.accuracy)}</td>
								<td class="px-2 py-2 text-right">
									<div class="inline-flex items-center gap-2">
										<span>{num(l.expectedKnown)} <span class="text-faint">({pc(rPct)})</span></span>
										{#if rPct !== null}
											<span class="hidden h-1.5 w-12 overflow-hidden rounded-full bg-sunken sm:inline-block" aria-hidden="true">
												<span class="block h-full rounded-full" style="width:{Math.min(100, rPct * 100)}%;background:{rPct >= 0.9 ? 'var(--stage-mature)' : rPct >= 0.8 ? 'var(--stage-strong)' : 'var(--stage-young)'}"></span>
											</span>
										{/if}
									</div>
								</td>
								<td class="px-2 py-2 text-right">{days(l.medianStability)}</td>
								<td class="py-2 pl-2 text-right {l.dueNow > 0 ? 'font-medium text-warn' : 'text-ok'}">{l.dueNow}</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		</Panel>

		<Panel
			title="activity · {activityRange === 'auto' ? `last ${visibleDaily.length} days` : `last ${activityRange} days`}"
			hint="answers vs correct per day; tap or hover any bar for exact numbers · see Vocabulary & dynamics for normal vs drill split"
			guide={{
				why: 'Tracks daily consistency, volume spikes, and how tightly total answers track correct answers.',
				read: 'A wide gap between answers and correct bars means heavy relearning/friction that day. Compare against new words added below.',
				action: 'Aim for steady daily minutes rather than boom-and-bust spikes — big new-word bursts create a review wave 2–4 days later.'
			}}
		>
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

		<div class="grid gap-4 lg:grid-cols-2">
			<Panel
				title="review forecast · next {forecastDays} days"
				hint="cards becoming due per day (day 0 includes overdue)"
				guide={{
					why: 'Shows the upcoming FSRS review wave so you can avoid burnout before a busy day hits.',
					read: 'Each bar is the scheduled reviews already locked in; adding new words today will add extra bars 1–3 days from now.',
					action: 'If tomorrow or the day after shows a tall spike (>35 cards), dial down new words for 1–2 days until the wave passes.'
				}}
			>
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

			<Panel
				title="retrievability now (R)"
				hint="predicted probability to recall each word right now · see Vocabulary & dynamics for full S × D phase space"
				guide={{
					why: 'Instant snapshot of memory health across your whole vocabulary right at this moment.',
					read: 'Most cards should cluster in 85–100%. Cards below 70% are slipping toward forgetting and will soon become due.',
					action: 'If many cards sit below 80%, clear overdue reviews before introducing new vocabulary.'
				}}
			>
				<Bars items={countBars(data.memory.retrievabilityNow)} format={(v) => String(v)} height={126} color="bg-ok" />
			</Panel>
		</div>

		<!-- Wzorce behawioralne pamięci (2×2) -->
		<div class="grid gap-4 sm:grid-cols-2">
			<Panel
				title="forgetting curve (observed)"
				hint="first-try accuracy vs elapsed days since the previous review"
				guide={{
					why: 'Your empirical Ebbinghaus curve — shows how fast your actual recall decays over days.',
					read: 'FSRS targets ~90% recall at review time. If recall already drops below 80% at 1–3d, initial encoding is too shallow.',
					action: 'Slow down on new-word cards or practice weak words in context so early stability sticks better.'
				}}
			>
				<Bars items={accBars(data.forgetting)} max={1} format={(v) => pc(v)} height={100} />
			</Panel>
			<Panel
				title="in-session spacing effect"
				hint="accuracy vs number of other cards shown between repeats of the same word"
				guide={{
					why: 'Tests your working memory vs retrieval practice inside a single session.',
					read: 'Very high accuracy at gap 0–2 with a cliff at 5–8 means you rely on echoic memory rather than real retrieval.',
					action: 'Good spacing keeps accuracy around 75–90% at gaps of 5–16 cards (desirable difficulty).'
				}}
			>
				<Bars items={accBars(data.inSession)} max={1} format={(v) => pc(v)} height={100} color="bg-ok" />
			</Panel>
			<Panel
				title="accuracy by attempt in session"
				hint="1 = first time the word was asked in that session"
				guide={{
					why: 'Reveals whether repeating a card in-session actually teaches it or puts you into a guessing loop.',
					read: 'Healthy shape: climbs from attempt 1 → 2 → 3. A dip at attempt 4+ means stubborn leeches or ambiguous prompts.',
					action: 'When a word reaches attempt 4+, stop guessing — read the full phrase carefully or report a broken prompt.'
				}}
			>
				<Bars items={accBars(data.byAttempt)} max={1} format={(v) => pc(v)} height={100} />
			</Panel>
			<Panel
				title="FSRS ratings (first try)"
				hint="derived automatically from correctness × hints × relative speed"
				guide={{
					why: 'Shows what grades FSRS actually receives to schedule your future intervals.',
					read: 'Healthy mix: mostly Good, some Easy, <15% Again. Too many Hard/zero Easy often signals slow typing (e.g. Cyrillic) rather than poor memory.',
					action: 'If Again > 20%, reduce new words/day; if Hard dominates despite high accuracy, check Response time tab.'
				}}
			>
				<Bars items={countBars(data.ratings)} format={(v) => String(v)} height={100} color="bg-warn" />
			</Panel>
		</div>

		<Panel
			title="circadian rhythm · time of day"
			hint="answers (top) and accuracy (bottom) by local hour — find your sharpest study window"
			guide={{
				why: 'Cognitive performance varies strongly across the day; this maps your real recall accuracy to the clock.',
				read: 'Top chart = when you usually study; bottom chart = how sharp you actually are at that hour.',
				action: 'Schedule hard languages and new words during your high-accuracy hours, and keep low-accuracy evening slots for light review or drills.'
			}}
		>
			<Bars items={data.hours.map((h) => ({ label: h.label, value: h.n, note: `accuracy ${pc(h.accuracy)}` }))} format={(v) => String(v)} height={74} labelEvery={3} />
			<div class="mt-3"><Bars items={accBars(data.hours)} max={1} format={(v) => pc(v)} height={56} labelEvery={3} color="bg-ok" /></div>
		</Panel>

		<Panel
			title="question types"
			hint="performance and latency across exercise formats (chunk, recognize, produce, cloze)"
			guide={{
				why: 'Measures desirable difficulty across recall modes — recognition is easiest, production and cloze test deeper mastery.',
				read: 'Compare accuracy, hint rate, and median/p75 latency per mode.',
				action: 'High error rates concentrated in one mode (e.g. chunk) point to grammar/preposition confusion or ambiguous sentences.'
			}}
		>
			<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
			<div class="table-scroll" tabindex="0" role="region" aria-label="Question types statistics">
				<table class="w-full border-collapse font-mono text-xs whitespace-nowrap">
					<thead class="text-faint">
						<tr>
							<th class="sticky left-0 z-10 bg-panel py-1.5 pr-3 text-left" aria-sort={modeSort.k === 'mode' ? (modeSort.asc ? 'ascending' : 'descending') : 'none'}>
								<button class="cursor-pointer hover:text-ink" onclick={() => (modeSort = toggleSort(modeSort, 'mode', ['mode']))}>mode{arrowOf(modeSort, 'mode')}</button>
							</th>
							{#each [['n', 'n'], ['accuracy', 'accuracy'], ['avgScore', 'avg score'], ['hintRate', 'hints'], ['latencyP25', 'p25'], ['latencyMedian', 'median'], ['latencyP75', 'p75']] as [k, lbl] (k)}
								<th class="px-2 py-1.5 text-right" aria-sort={modeSort.k === k ? (modeSort.asc ? 'ascending' : 'descending') : 'none'}>
									<button class="cursor-pointer hover:text-ink" onclick={() => (modeSort = toggleSort(modeSort, k, ['accuracy', 'avgScore']))}>{lbl}{arrowOf(modeSort, k)}</button>
								</th>
							{/each}
						</tr>
					</thead>
					<tbody>
						{#each sortedModes as m (m.mode)}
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

		<Panel
			title="hardest words"
			hint="most wrong answers · R = predicted recall now · S = stability · D = difficulty"
			guide={{
				why: 'Pinpoints the exact leeches absorbing a disproportionate share of your time and lapses.',
				read: 'Look for high wrong count combined with D ≥ 8 and S < 1d — those are active leeches.',
				action: 'Create explicit mnemonics for the top 5 words or drill them via the leeches button; report any prompt that feels ambiguous.'
			}}
		>
			<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
			<div class="table-scroll" tabindex="0" role="region" aria-label="Hardest words">
				<table class="w-full border-collapse font-mono text-xs whitespace-nowrap">
					<thead class="text-faint">
						<tr>
							<th class="sticky left-0 z-10 bg-panel py-1.5 pr-3 text-left" aria-sort={hardSort.k === 'word' ? (hardSort.asc ? 'ascending' : 'descending') : 'none'}>
								<button class="cursor-pointer hover:text-ink" onclick={() => (hardSort = toggleSort(hardSort, 'word', ['word']))}>word{arrowOf(hardSort, 'word')}</button>
							</th>
							{#each [['rank', 'rank'], ['n', 'n'], ['wrong', 'wrong'], ['accuracy', 'acc'], ['hints', 'hints'], ['lapses', 'lapses'], ['stability', 'S'], ['difficulty', 'D'], ['retrievability', 'R'], ['due', 'due']] as [k, lbl] (k)}
								<th class="px-2 py-1.5 text-right" aria-sort={hardSort.k === k ? (hardSort.asc ? 'ascending' : 'descending') : 'none'}>
									<button class="cursor-pointer hover:text-ink" onclick={() => (hardSort = toggleSort(hardSort, k, ['rank', 'accuracy', 'stability', 'retrievability', 'due']))}>{lbl}{arrowOf(hardSort, k)}</button>
								</th>
							{/each}
						</tr>
					</thead>
					<tbody>
						{#each sortedHardest.slice(0, 15) as w (w.lang + w.word)}
							<tr class="group border-t border-line-soft hover:bg-sunken">
								<td class="sticky left-0 z-10 bg-panel py-1.5 pr-3 group-hover:bg-sunken">
									<a
										href={wordUrl(w.lang, w.word)}
										target="_blank"
										rel="noopener noreferrer"
										class="inline-flex items-center gap-1 hover:text-accent hover:underline"
										title="Open definition on lexidrift.com"
									>
										<LangBadge lang={w.lang} label={false} />
										<span>{w.word}</span>
										<span class="text-[10px] text-faint opacity-60 group-hover:opacity-100">↗</span>
									</a>
								</td>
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

		<Panel
			title="frequency-list coverage"
			hint="share of the N most frequent words started / mature (S≥21d)"
			guide={{
				why: 'Maps your vocabulary directly to real-world Zipf coverage — the top 1,000 words cover ~75–85% of everyday speech.',
				read: 'Left number = started, right number = mature (stability ≥ 21 days).',
				action: 'Focus on turning top-100 and top-500 words mature before chasing rare vocabulary.'
			}}
		>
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

		{#if data.variants.length > 1}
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
