<script lang="ts">
	import { LANG_FLAG, statsWordUrl } from '#lib/langs.js';
	import { binOf, dayKey, days, groupBy, makeBins, median, num, pc, quantiles, signed, sortRows, type CardRow } from '#lib/stats/log.js';
	import { stats, vizColor } from '#lib/stats/state.svelte.js';
	import { estimateDecay, recallHistory } from '#lib/stats/science.js';
	import { arrowOf, toggleSort, type Sort } from '#lib/stats/sort.js';
	import Segmented from '#lib/ui/Segmented.svelte';
	import Metric from '#lib/ui/stats/Metric.svelte';
	import More from '#lib/ui/stats/More.svelte';
	import Bars from '#lib/ui/stats/Bars.svelte';
	import WithLog from '#lib/ui/stats/WithLog.svelte';
	import { bucket, rate } from '#lib/stats/summary.js';
	import Panel from '#lib/ui/stats/Panel.svelte';
	import LineChart, { type Series } from '#lib/ui/viz/LineChart.svelte';
	import StackedBars, { type StackItem, type StackSegment } from '#lib/ui/viz/StackedBars.svelte';
	import ScatterPlot, { type ScatterPoint } from '#lib/ui/viz/ScatterPlot.svelte';
	import QuantileStrip, { type StripRow } from '#lib/ui/viz/QuantileStrip.svelte';
	import Columns from '#lib/ui/viz/Columns.svelte';

	// Ile naprawdę pamiętasz i jak długo to trwa
	let cohSort = $state<Sort>({ k: 'day', asc: false });
	let growthMetric = $state<'recall' | 'recall30' | 'mass' | 'delta' | 'accuracy'>('recall');

	const CAP_MS = 120_000;
	const activeLangSet = $derived(new Set(stats.activeLangs));
	const answers = $derived(stats.answers);
	const cards = $derived<CardRow[]>((stats.log?.cards ?? []).filter((c) => activeLangSet.has(c.lang)));
	const langs = $derived(stats.activeLangs.filter((l) => answers.some((a) => a.lang === l) || cards.some((c) => c.lang === l)));
	const byLangAns = $derived(groupBy(answers, (a) => a.lang));
	const byLangCard = $derived(groupBy(cards, (c) => c.lang));

	const stageSegments: StackSegment[] = [
		{ key: 'fragile', label: 'Fragile (<1d)', color: 'var(--stage-fragile)' },
		{ key: 'young', label: 'Young (1–3d)', color: 'var(--stage-young)' },
		{ key: 'growing', label: 'Growing (3–7d)', color: 'var(--stage-growing)' },
		{ key: 'strong', label: 'Strong (7–21d)', color: 'var(--stage-strong)' },
		{ key: 'mature', label: 'Mature (21d+)', color: 'var(--stage-mature)' }
	];

	function stageOf(s: number): 'fragile' | 'young' | 'growing' | 'strong' | 'mature' {
		if (s < 1) return 'fragile';
		if (s < 3) return 'young';
		if (s < 7) return 'growing';
		if (s < 21) return 'strong';
		return 'mature';
	}

	// ---- liczby ----
	const now30 = $derived(cards.reduce((s, c) => s + (c.R ?? 0), 0));
	const mass = $derived(cards.reduce((s, c) => s + c.S, 0));
	const burden = $derived(cards.reduce((s, c) => s + 1 / Math.max(1, c.S), 0));
	const growth = $derived(median(answers.filter((a) => a.committed && a.ok && a.S && a.Sa).map((a) => a.Sa! / a.S!)));
	const recallNow = $derived([0, 0.5, 0.7, 0.8, 0.9, 0.95].map((lo, i, edges) => {
		const hi = edges[i + 1] ?? 1.01;
		return { label: `${Math.round(lo * 100)}–${Math.min(100, Math.round(hi * 100))}%`, value: cards.filter((c) => c.R !== null && c.R >= lo && c.R < hi).length };
	}));
	const slipping = $derived(cards.filter((c) => c.R !== null && c.R < 0.8).length);
	const forgetting = $derived(bucket(answers.filter((a) => a.committed), [0, 1, 2, 4, 8, 16, 32, 64, 1e6], ['<1d', '1d', '2–3d', '4–7d', '8–15d', '16–31d', '32–63d', '64d+'], (a) => a.elapsed));

	// ---- 2. Dynamika wzrostu słownictwa, masy pamięci ΣS i dziennego ΔS ----
	const growthSeries = $derived.by<Series[]>(() => {
		const allDaysSet = new Set<string>();
		for (const c of cards) if (c.created >= stats.since) allDaysSet.add(dayKey(c.created));
		for (const a of answers) allDaysSet.add(dayKey(a.t));
		const allDays = [...allDaysSet].sort();
		if (!allDays.length) return [];

		if (growthMetric === 'recall' || growthMetric === 'recall30') {
			// ΣR: ile słów oczekiwanie pamiętasz (teraz albo za 30 dni bez powtórek) — odtworzone z S po każdej powtórce
			const all = (stats.log?.answers ?? []).filter((a) => activeLangSet.has(a.lang));
			const decay = estimateDecay(all.filter((a) => a.committed && a.R !== null && a.S && a.elapsed).map((a) => ({ R: a.R!, t: a.elapsed!, S: a.S! })));
			const now = Date.now();
			const times = allDays.map((d) => Math.min(now, new Date(`${d}T23:59:59`).getTime()));
			const hist = recallHistory(all, times, decay, growthMetric === 'recall30' ? 30 : 0);
			return langs.map((l) => ({
				key: l,
				label: l.toUpperCase(),
				color: vizColor(l),
				points: times.map((t, i) => ({ x: t, y: Math.round((hist.get(l)?.[i] ?? 0) * 10) / 10 }))
			}));
		}

		if (growthMetric === 'mass') {
			// Odtwarzamy trajektorię ΣS per język z historii committed reviews (stabilityAfter)
			const fullAnswers = (stats.log?.answers ?? []).filter((a) => activeLangSet.has(a.lang) && a.committed && a.Sa !== null);
			return langs.map((l) => {
				const rows = fullAnswers.filter((a) => a.lang === l);
				const byDay = groupBy(rows, (a) => dayKey(a.t));
				const cardS = new Map<number, number>();
				// inicjalizacja przed oknem okresu
				for (const a of rows) {
					if (a.t < stats.since) cardS.set(a.wi, a.Sa!);
				}
				return {
					key: l,
					label: l.toUpperCase(),
					color: vizColor(l),
					points: allDays.map((d) => {
						for (const a of byDay.get(d) ?? []) cardS.set(a.wi, a.Sa!);
						let sum = 0;
						for (const v of cardS.values()) sum += v;
						return { x: new Date(`${d}T12:00:00`).getTime(), y: Math.round(sum * 10) / 10, note: `${cardS.size} words · avg ${cardS.size ? (sum / cardS.size).toFixed(1) : 0}d` };
					})
				};
			});
		}

		if (growthMetric === 'accuracy') {
			return langs.map((l) => {
				const byDay = groupBy(byLangAns.get(l) ?? [], (a) => dayKey(a.t));
				return {
					key: l,
					label: l.toUpperCase(),
					color: vizColor(l),
					points: allDays
						.map((d) => {
							const dayRows = byDay.get(d) ?? [];
							if (dayRows.length < 3) return null;
							const ok = dayRows.filter((a) => a.ok).length;
							return { x: new Date(`${d}T12:00:00`).getTime(), y: ok / dayRows.length, note: `${ok}/${dayRows.length}` };
						})
						.filter((p) => p !== null)
				};
			});
		}

		// daily net ΔS
		return langs.map((l) => {
			const rows = (byLangAns.get(l) ?? []).filter((a) => a.committed && a.Sa !== null);
			const byDay = groupBy(rows, (a) => dayKey(a.t));
			return {
				key: l,
				label: l.toUpperCase(),
				color: vizColor(l),
				points: allDays.map((d) => {
					const dayRows = byDay.get(d) ?? [];
					const delta = dayRows.reduce((s, a) => s + (a.Sa! - (a.S ?? 0)), 0);
					return { x: new Date(`${d}T12:00:00`).getTime(), y: Math.round(delta * 10) / 10, note: `${dayRows.length} FSRS updates` };
				})
			};
		});
	});

	// ---- 3. Lejek opanowania (Mastery Funnel) per język ----
	const funnelItems = $derived<StackItem[]>(
		langs.map((l) => {
			const lc = byLangCard.get(l) ?? [];
			const values = { fragile: 0, young: 0, growing: 0, strong: 0, mature: 0 };
			for (const c of lc) values[stageOf(c.S)]++;
			const medS = median(lc.map((c) => c.S));
			return { label: l.toUpperCase(), values, note: `median S ${days(medS)}` };
		})
	);

	// ---- 4. Przestrzeń fazowa FSRS: Stabilność S vs Trudność D ----
	const scatterPoints = $derived<ScatterPoint[]>(
		cards.map((c) => ({
			id: `${c.lang}:${c.wi}`,
			x: Math.max(0.05, c.S),
			y: c.D,
			r: Math.min(8, 3.2 + Math.sqrt(Math.max(0, c.reps)) * 1.1),
			color: vizColor(c.lang),
			ring: c.lapses >= 2 ? 'var(--bad)' : undefined,
			label: `${LANG_FLAG[c.lang]} ${c.word}`,
			detail: `S=${days(c.S)} · D=${c.D.toFixed(1)} · R=${pc(c.R)} · reps=${c.reps} · lapses=${c.lapses}`,
			href: statsWordUrl(c.lang, c.word)
		}))
	);
	const phaseCounts = $derived({
		danger: cards.filter((c) => c.S < 3 && c.D >= 7).length,
		fresh: cards.filter((c) => c.S < 3 && c.D < 7).length,
		tamed: cards.filter((c) => c.S >= 3 && c.D >= 7).length,
		core: cards.filter((c) => c.S >= 3 && c.D < 7).length
	});

	// ---- 5. Dystrybucje trudności (D) i stabilności (S) ----
	const diffStrips = $derived<StripRow[]>(
		langs
			.map((l): StripRow | null => {
				const ds = (byLangCard.get(l) ?? []).map((c) => c.D);
				if (ds.length < 2) return null;
				const q = quantiles(ds, [0.1, 0.25, 0.5, 0.75, 0.9]) as [number, number, number, number, number];
				return { key: l, label: l.toUpperCase(), color: vizColor(l), q, n: ds.length };
			})
			.filter((x): x is StripRow => x !== null)
	);

	const diffEcdf = $derived<Series[]>(
		langs.map((l) => {
			const s = (byLangCard.get(l) ?? []).map((c) => c.D).sort((a, b) => a - b);
			return {
				key: l,
				label: l.toUpperCase(),
				color: vizColor(l),
				points: s.map((v, i) => ({ x: v, y: (i + 1) / s.length, note: `n=${s.length}` }))
			};
		})
	);

	const stabEcdf = $derived<Series[]>(
		langs.map((l) => {
			const s = (byLangCard.get(l) ?? []).map((c) => Math.max(0.05, c.S)).sort((a, b) => a - b);
			return {
				key: l,
				label: l.toUpperCase(),
				color: vizColor(l),
				points: s.map((v, i) => ({ x: v, y: (i + 1) / s.length, note: `n=${s.length}` }))
			};
		})
	);

	// Mnożnik przyrostu stabilności S_after / S_before na poprawnych powtórkach
	const MULT_EDGES = [0, 1, 1.5, 2, 3, 5, 10, 1e9];
	const multBins = makeBins(MULT_EDGES, (_, __, i) => ['<1×', '1–1.5×', '1.5–2×', '2–3×', '3–5×', '5–10×', '10×+'][i]);
	const multHist = $derived.by(() => {
		const ratios = answers
			.filter((a) => a.committed && a.ok && a.S !== null && a.S > 0 && a.Sa !== null && a.Sa > 0)
			.map((a) => a.Sa! / a.S!);
		const counts = multBins.map(() => 0);
		for (const r of ratios) {
			const i = binOf(multBins, r);
			if (i >= 0) counts[i]++;
		}
		return multBins.map((b, i) => ({
			label: b.label,
			value: ratios.length ? counts[i] / ratios.length : 0,
			note: `${counts[i]} reviews`
		}));
	});

	// ---- 6. Kohorty akwizycji (wg dnia wprowadzenia karty, sortowalne) ----
	const cohorts = $derived.by(() => {
		const byDay = groupBy(cards, (c) => dayKey(c.created));
		const rows = [...byDay.entries()].map(([day, list]) => {
			const rs = list.map((c) => c.R).filter((v): v is number => v !== null);
			const avgR = rs.length ? rs.reduce((s, v) => s + v, 0) / rs.length : null;
			const medS = median(list.map((c) => c.S));
			const medD = median(list.map((c) => c.D));
			const withLapses = list.filter((c) => c.lapses > 0).length;
			const strong = list.filter((c) => c.S >= 7).length;
			const fragile = list.filter((c) => c.S < 1).length;
			return { day, n: list.length, avgR, medS, medD, withLapses, strong, fragile };
		});
		return sortRows(rows, (r) => r[cohSort.k as keyof typeof r] as string | number | null, cohSort.asc);
	});

	const dateFmt = (t: number) => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
	const sFmt = (v: number) => (v < 1 ? `${Math.round(v * 24)}h` : `${v < 10 ? v.toFixed(1) : Math.round(v)}d`);
</script>

<WithLog>
	<div class="space-y-4">
		<div class="metrics">
			<Metric label="Remembered now" value={String(Math.round(now30))} sub="of {cards.length} words started" help="Sum of predicted recall over all words (ΣR)" />
			<Metric label="Average memory" value={days(cards.length ? mass / cards.length : null)} sub="{Math.round(mass)} word-days in total" help="Stability S: days until recall drops to 90%" />
			<Metric label="Growth per good review" value={growth ? `${growth.toFixed(1)}×` : '—'} sub="median, correct reviews" help="Median S after / S before" />
			<Metric label="Upkeep" value={num(burden, 0)} sub="reviews a day, long run" help="Σ 1 / max(1, S)" />
		</div>
		<Panel
		title="How many words do you really remember?"
		sub="Rebuilt from every review, so the line goes down when you forget."
		method="expected words recalled now (ΣR) and after 30 days without review (ΣR+30d), both reconstructed from the stability after every review · total memory mass ΣS (word-days) · daily net ΔS · daily accuracy"
		guide={{
			why: 'Tracks memory, not input: how many words you would actually recall (ΣR), how many would survive a month without any review (ΣR+30d), and total durable memory (ΣS).',
			read: 'ΣR goes down between sessions as you forget and up when you review — the honest version of a word count. ΣR+30d rewards depth (each word ≤ 1, unlike ΣS whose few mature words dominate). ΣS should bend upward as intervals compound; daily net ΔS < 0 means lapses outweighed gains.',
			action: 'Use daily accuracy to verify that a struggling language is trending upward over consecutive days.'
		}}
	>
		{#snippet controls()}
			<Segmented label="Measure" options={[['recall', 'Now'], ['recall30', 'After 30 days'], ['mass', 'Total memory'], ['delta', 'Daily change'], ['accuracy', 'Accuracy']]} bind:value={growthMetric} />
		{/snippet}
		<LineChart
			series={growthSeries}
			kind="linepoints"
			xScale="time"
			xFormat={dateFmt}
			yDomain={growthMetric === 'accuracy' ? [0.4, 1] : undefined}
			yFormat={(v) => (growthMetric === 'recall' || growthMetric === 'recall30' ? String(Math.round(v)) : growthMetric === 'accuracy' ? pc(v) : growthMetric === 'delta' ? `${signed(v, 0)}d` : `${Math.round(v)}d`)}
			yLabel={growthMetric === 'recall' ? 'expected words recalled (Σ R)' : growthMetric === 'recall30' ? 'expected recalled after 30 days without review' : growthMetric === 'mass' ? 'Σ stability (word-days)' : growthMetric === 'accuracy' ? 'daily accuracy' : 'net ΔS per day (days)'}
			ref={growthMetric === 'delta' ? { type: 'y', value: 0 } : growthMetric === 'accuracy' ? { type: 'y', value: 0.9, label: '90% target' } : undefined}
			band={false}
			height={250}
		/>
	</Panel>
		<div class="grid gap-4 lg:grid-cols-2">
			<Panel
			title="How deep is each language?"
			sub="Share of words by how long the memory lasts."
			method="share of each language's cards by stability stage — goal is shifting mass from warm (fragile) to cool (strong/mature)"
			guide={{
				why: 'Gives an instant health check of your vocabulary pipeline from fragile short-term traces to permanent memory.',
				read: 'Warm left segments (coral/amber) = cards you still risk forgetting soon; cool right segments (blue/emerald) = durable vocabulary.',
				action: 'Avoid adding many new words in a language whose Fragile (<1d) bar exceeds 30%.'
			}}
		>
			<StackedBars items={funnelItems} segments={stageSegments} orientation="horizontal" normalized={true} format={(v) => String(Math.round(v))} />
		</Panel>
			<Panel
				title="How sure is your memory right now?"
				finding={slipping ? `${slipping} ${slipping === 1 ? 'word is' : 'words are'} below 80%.` : 'Every word is above 80%.'}
				sub="Words by predicted chance of recall at this moment."
				guide={{
					why: 'Shows the health of the whole vocabulary at this moment.',
					read: 'Most words should be in the 80–100% range. Words below 70% are slipping away.',
					action: 'If many words sit below 80%, finish reviews before adding new vocabulary.'
				}}
			>
				<Bars items={recallNow} format={(v) => String(v)} height={140} />
			</Panel>
		</div>
		<Panel
			title="Which words are hard and fragile?"
			sub="One dot per word. Lasting memories are on the right, difficult words at the top."
			method="each dot is one word; top-left = fragile high-difficulty leeches, bottom-right = solid core"
			guide={{
				why: 'Visualizes the two core FSRS state variables simultaneously — exposes hidden leeches that averages hide.',
				read: 'X-axis = log stability (right is stronger), Y-axis = difficulty 1–10 (up is harder). Red rings mark words with ≥2 lapses.',
				action: 'Tap dots in the red top-left LEECHES/DANGER quadrant — fixing just 5–10 words there slashes your daily friction.'
			}}
		>
			<div class="mb-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-faint">
				<span class="text-bad">leeches/danger: {phaseCounts.danger}</span>
				<span>fresh: {phaseCounts.fresh}</span>
				<span>tamed hard: {phaseCounts.tamed}</span>
				<span class="text-ok">solid core: {phaseCounts.core}</span>
			</div>
			<ScatterPlot
				points={scatterPoints}
				xScale="log"
				xDomain={[0.05, 60]}
				yDomain={[1, 10]}
				xRef={3}
				yRef={7}
				quadrants={{ tl: 'LEECHES / DANGER', tr: 'TAMED HARD', bl: 'FRESH', br: 'SOLID CORE' }}
				height={265}
			/>
		</Panel>
		<Panel
			title="How quickly do you forget?"
			sub="First-try accuracy by days since the previous review."
			guide={{
				why: 'Your own forgetting curve, straight from the answers.',
				read: 'The scheduler aims at about 90% at review time. A drop below 80% after 1–3 days means the first learning is too shallow.',
				action: 'Take fewer new words, or practise weak ones in context, until the first bars rise.'
			}}
		>
			<Bars items={forgetting.map((b) => ({ label: b.label, value: rate(b), note: `n=${b.n}` }))} max={1} format={(v) => pc(v)} height={140} />
		</Panel>
		<More count={5}>
			<Panel
		title="What share of words lasts longer than a given time?"
		sub="A curve further to the right means longer-lasting memory."
		method="share of cards with stability ≤ S — curve further right = deeper, longer-lasting memory"
		guide={{
			why: 'Compares full memory depth across languages — the single cleanest view of which language is consolidating fastest.',
			read: 'At any stability S (e.g. 7d), 100% minus the curve height is the share of words stronger than S.',
			action: 'Watch each language curve migrate rightward over time; a stagnant curve on the left signals chronic lapses.'
		}}
	>
		<LineChart series={stabEcdf} kind="step" xScale="log" xDomain={[0.05, 60]} yDomain={[0, 1]} xTicks={[0.1, 0.5, 1, 3, 7, 21, 60]} xFormat={sFmt} yFormat={(v) => pc(v)} xLabel="stability S (log days)" band={false} height={220} />
	</Panel>
			<div class="grid gap-4 lg:grid-cols-2">
			<Panel
			title="How much does one good review strengthen a word?"
			sub="How many times longer the memory lasts after a correct answer."
			method="how much stability multiplies on each correct FSRS review (values >2× = strong spacing efficiency)"
			guide={{
				why: 'Measures how fast your memory intervals actually expand when you answer correctly.',
				read: 'Higher multipliers mean you are reviewing near the optimal forgetting threshold without over-studying.',
				action: 'If most reviews land in 1–1.5×, cards are either high-D or answered too slowly (getting Hard instead of Good/Easy).'
			}}
		>
			<Columns items={multHist} color="var(--stage-mature)" height={125} format={(v) => pc(v, 1)} />
		</Panel>
			<Panel
			title="Is a whole language hard, or only some words?"
			sub="Difficulty from 1 (easy) to 10 (hard): median, middle half and extremes."
			method="FSRS difficulty 1 (trivial) to 10 (hardest) — compare median and spread (IQR / p10–p90)"
			guide={{
				why: 'Shows whether a language feels hard uniformly or because of a specific tail of tricky words.',
				read: 'Vertical tick = median D; thick bar = middle 50% (IQR); thin whiskers = p10–p90.',
				action: 'A wide IQR means a split between easy words and stubborn clusters — target the high-D tail specifically.'
			}}
		>
			<QuantileStrip
				rows={diffStrips}
				scale="linear"
				domain={[1, 10]}
				ticks={[1, 2, 4, 6, 8, 10]}
				format={(v) => v.toFixed(1)}
				caption="thin line p10–p90 · bar p25–p75 · tick = median · linear scale 1–10"
			/>
		</Panel>
			</div>
			<Panel
			title="What share of words is below each difficulty?"
			sub="A curve further to the left means easier vocabulary."
			method="share of cards with difficulty ≤ D — curve further left = easier vocabulary"
			guide={{
				why: 'Non-parametric full distribution comparison across languages without histogram binning artifacts.',
				read: 'Read horizontally at 50% for the median, or vertically at D=7 to see what fraction of cards sits below the leech threshold.',
				action: 'Track curves shifting left over weeks as difficult words settle.'
			}}
		>
			<LineChart series={diffEcdf} kind="step" xScale="linear" xDomain={[1, 10]} yDomain={[0, 1]} xTicks={[1, 2, 4, 6, 8, 10]} xFormat={(v) => String(v)} yFormat={(v) => pc(v)} xLabel="difficulty D (1–10)" band={false} height={220} />
		</Panel>
			<Panel
		title="Do days with many new words pay off?"
		sub="Words grouped by the day you started them, and how they hold up now."
		method="how well words introduced on each day have survived until now"
		guide={{
			why: 'Cohort survival analysis — checks whether big new-word days retain worse than calmer days.',
			read: 'Each row is the batch of words started on that date, tracked to their current avg R, median S, median D, and lapse count.',
			action: 'Compare 40-word burst days against 12–20-word days to find your personal sustainable daily intake.'
		}}
	>
		<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
		<div class="table-scroll" tabindex="0" role="region" aria-label="Acquisition cohorts">
			<table class="data-table">
				<thead>
					<tr>
						<th class="sticky left-0 z-10 bg-panel text-left" aria-sort={cohSort.k === 'day' ? (cohSort.asc ? 'ascending' : 'descending') : 'none'}>
							<button onclick={() => (cohSort = toggleSort(cohSort, 'day', []))}>cohort day{arrowOf(cohSort, 'day')}</button>
						</th>
						{#each [['n', 'words'], ['avgR', 'avg R now'], ['medS', 'median S'], ['medD', 'median D'], ['withLapses', 'lapsed'], ['fragile', 'fragile (<1d)'], ['strong', 'strong (7d+)']] as [k, lbl] (k)}
							<th aria-sort={cohSort.k === k ? (cohSort.asc ? 'ascending' : 'descending') : 'none'}>
								<button onclick={() => (cohSort = toggleSort(cohSort, k, ['avgR', 'medS']))}>{lbl}{arrowOf(cohSort, k)}</button>
							</th>
						{/each}
					</tr>
				</thead>
				<tbody>
					{#each cohorts as c (c.day)}
						<tr>
							<td class="sticky left-0 z-10 bg-panel text-left font-medium">{c.day}</td>
							<td>{c.n}</td>
							<td class="{c.avgR !== null && c.avgR >= 0.9 ? 'text-ok' : ''}">{pc(c.avgR, 1)}</td>
							<td>{days(c.medS)}</td>
							<td>{num(c.medD)}</td>
							<td class="{c.withLapses > 0 ? 'text-warn' : 'text-faint'}">{c.withLapses} ({pc(c.withLapses / c.n)})</td>
							<td class="{c.fragile > 0 ? 'text-bad' : 'text-faint'}">{c.fragile}</td>
							<td class="{c.strong > 0 ? 'text-ok' : 'text-faint'}">{c.strong}</td>
						</tr>
					{:else}
						<tr><td colspan="8" class="py-3 text-center text-faint">no cohorts yet</td></tr>
					{/each}
				</tbody>
			</table>
		</div>
	</Panel>
		</More>
	</div>
</WithLog>
