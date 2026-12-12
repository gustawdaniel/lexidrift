<script lang="ts">
	import { LANG_FLAG, statsWordUrl, wordUrl, type Lang } from '#lib/langs.js';
	import { binOf, dayKey, days, groupBy, makeBins, median, num, pc, quantiles, signed, sortRows, type Answer, type AnswerSource, type CardRow } from '#lib/stats/log.js';
	import { stats, vizColor } from '#lib/stats/state.svelte.js';
	import { estimateDecay, recallHistory } from '#lib/stats/science.js';
	import Panel from '#lib/ui/stats/Panel.svelte';
	import LineChart, { type Series } from '#lib/ui/viz/LineChart.svelte';
	import StackedBars, { type StackItem, type StackSegment } from '#lib/ui/viz/StackedBars.svelte';
	import ScatterPlot, { type ScatterPoint } from '#lib/ui/viz/ScatterPlot.svelte';
	import QuantileStrip, { type StripRow } from '#lib/ui/viz/QuantileStrip.svelte';
	import Columns from '#lib/ui/viz/Columns.svelte';

	// Analiza budowania słownictwa i dynamiki FSRS:
	// 1) Normalna nauka (new / review / relearn) vs dogrywki (drill)
	// 2) Wzrost słownictwa, masy pamięci ΣS oraz dziennego bilansu ΔS
	// 3) Lejek opanowania (Mastery Funnel) i przestrzeń fazowa S × D
	// 4) Dystrybucje trudności (D) i stabilności (S) między językami + mnożniki S_after/S_before
	// 5) Kohorty akwizycji (według dnia wprowadzenia słowa)

	let effortMetric = $state<'answers' | 'minutes'>('answers');
	let effortNormalized = $state(false);
	let growthMetric = $state<'recall' | 'recall30' | 'mass' | 'delta' | 'accuracy'>('recall');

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

	const stageSegments: StackSegment[] = [
		{ key: 'fragile', label: 'Fragile (<1d)', color: 'var(--stage-fragile)' },
		{ key: 'young', label: 'Young (1–3d)', color: 'var(--stage-young)' },
		{ key: 'growing', label: 'Growing (3–7d)', color: 'var(--stage-growing)' },
		{ key: 'strong', label: 'Strong (7–21d)', color: 'var(--stage-strong)' },
		{ key: 'mature', label: 'Mature (21d+)', color: 'var(--stage-mature)' }
	];

	const minsOf = (rows: Answer[]) => rows.reduce((s, a) => s + Math.min(a.ms ?? 0, CAP_MS), 0) / 60_000;
	const weightOf = (a: Answer) => (effortMetric === 'answers' ? 1 : Math.min(a.ms ?? 0, CAP_MS) / 60_000);
	const fmtEffort = (v: number) => (effortMetric === 'answers' ? String(Math.round(v)) : `${v < 10 ? v.toFixed(1) : Math.round(v)}m`);

	function stageOf(s: number): 'fragile' | 'young' | 'growing' | 'strong' | 'mature' {
		if (s < 1) return 'fragile';
		if (s < 3) return 'young';
		if (s < 7) return 'growing';
		if (s < 21) return 'strong';
		return 'mature';
	}

	// ---- KPI podsumowujące ----
	const summary = $derived.by(() => {
		const totalAns = answers.length;
		const drillAns = answers.filter((a) => a.source === 'drill').length;
		const normalAns = totalAns - drillAns;
		const totalMin = minsOf(answers);
		const drillMin = minsOf(answers.filter((a) => a.source === 'drill'));
		const memoryMass = cards.reduce((s, c) => s + c.S, 0);
		// FSRS steady-state review burden: Σ 1 / max(1, S) ≈ oczekiwana dzienna liczba powtórek
		const burden = cards.reduce((s, c) => s + 1 / Math.max(1, c.S), 0);
		const ratios = answers
			.filter((a) => a.committed && a.ok && a.S !== null && a.S > 0 && a.Sa !== null && a.Sa > 0)
			.map((a) => a.Sa! / a.S!);
		const netDeltaS = answers
			.filter((a) => a.committed && a.Sa !== null)
			.reduce((s, a) => s + (a.Sa! - (a.S ?? 0)), 0);
		return {
			totalAns,
			normalShare: totalAns ? normalAns / totalAns : null,
			drillShare: totalAns ? drillAns / totalAns : null,
			drillAns,
			totalMin,
			drillMin,
			memoryMass,
			avgS: cards.length ? memoryMass / cards.length : null,
			burden,
			medianGrowth: median(ratios),
			growthN: ratios.length,
			netDeltaS
		};
	});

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
			return { label: `${LANG_FLAG[l]} ${l}`, values };
		})
	);

	// ---- Tabela efektywności per język (sortowalna) ----
	let effSort = $state<{ k: string; asc: boolean }>({ k: 'burden', asc: false });
	let cohSort = $state<{ k: string; asc: boolean }>({ k: 'day', asc: false });
	function toggleSort(cur: { k: string; asc: boolean }, k: string, ascByDefault: string[]) {
		if (cur.k === k) return { k, asc: !cur.asc };
		return { k, asc: ascByDefault.includes(k) };
	}
	const arrowOf = (cur: { k: string; asc: boolean }, k: string) => (cur.k === k ? (cur.asc ? ' ↑' : ' ↓') : '');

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
				label: `${LANG_FLAG[l]} ${l}`,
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
					label: `${LANG_FLAG[l]} ${l}`,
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
					label: `${LANG_FLAG[l]} ${l}`,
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
				label: `${LANG_FLAG[l]} ${l}`,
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
			return { label: `${LANG_FLAG[l]} ${l}`, values, note: `median S ${days(medS)}` };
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
				return { key: l, label: `${LANG_FLAG[l]} ${l}`, color: vizColor(l), q, n: ds.length };
			})
			.filter((x): x is StripRow => x !== null)
	);

	const diffEcdf = $derived<Series[]>(
		langs.map((l) => {
			const s = (byLangCard.get(l) ?? []).map((c) => c.D).sort((a, b) => a - b);
			return {
				key: l,
				label: `${LANG_FLAG[l]} ${l}`,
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
				label: `${LANG_FLAG[l]} ${l}`,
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

	// ---- Krzywa zmęczenia w ciągłym bloku nauki (przerwa > 20 min zaczyna nowy blok) ----
	const FATIGUE_EDGES = [1, 16, 31, 51, 81, 121, 1e9];
	const fatigueBins = makeBins(FATIGUE_EDGES, (_, __, i) => ['1–15', '16–30', '31–50', '51–80', '81–120', '120+'][i]);
	const fatigueSeries = $derived.by(() => {
		const BLOCK_GAP_MS = 20 * 60_000;
		const posRows: { pos: number; ok: boolean; ms: number | null; lang: Lang }[] = [];
		let prevT = -Infinity;
		let pos = 0;
		for (const a of answers) {
			if (a.t - prevT > BLOCK_GAP_MS) pos = 0;
			pos++;
			prevT = a.t;
			posRows.push({ pos, ok: a.ok, ms: a.ms, lang: a.lang });
		}
		const accBins = fatigueBins.map((b) => {
			const r = posRows.filter((x) => x.pos >= b.lo && x.pos < b.hi);
			const ok = r.filter((x) => x.ok).length;
			const med = median(r.filter((x) => x.ok && x.ms !== null && x.ms <= CAP_MS).map((x) => x.ms!));
			return {
				label: b.label,
				value: r.length >= 5 ? ok / r.length : 0,
				n: r.length,
				note: r.length ? `${ok}/${r.length} ok${med ? ` · med ${(med / 1000).toFixed(1)}s` : ''}` : 'no data'
			};
		});
		return accBins;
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

<svelte:head><title>Vocabulary & dynamics · stats · lexidrift</title></svelte:head>

<div class="space-y-4">
	<!-- Data scientist KPI -->
	<div class="grid grid-cols-2 gap-2.5 font-mono sm:grid-cols-4">
		<div class="rounded-xl border border-line bg-panel p-3" title="Share of normal scheduled learning (new + review + relearn) vs drills / leeches">
			<div class="text-[10px] tracking-wider text-faint uppercase">normal vs drill</div>
			<div class="mt-1 text-xl font-medium text-ink">{pc(summary.normalShare)} <span class="text-sm text-faint">/ {pc(summary.drillShare)}</span></div>
			<div class="mt-0.5 text-[11px] text-faint">{summary.drillAns} drill ans · {Math.round(summary.drillMin)}m</div>
		</div>
		<div class="rounded-xl border border-line bg-panel p-3" title="Sum of FSRS stability across all active cards (word-days of durable memory)">
			<div class="text-[10px] tracking-wider text-faint uppercase">memory mass (ΣS)</div>
			<div class="mt-1 text-xl font-medium text-accent-ink">{num(summary.memoryMass, 0)}<span class="text-sm"> d</span></div>
			<div class="mt-0.5 text-[11px] text-faint">avg {days(summary.avgS)} / word</div>
		</div>
		<div class="rounded-xl border border-line bg-panel p-3" title="Theoretical steady-state daily review load: Σ 1/max(1, S)">
			<div class="text-[10px] tracking-wider text-faint uppercase">review burden</div>
			<div class="mt-1 text-xl font-medium text-warn">{num(summary.burden, 1)}<span class="text-sm"> /d</span></div>
			<div class="mt-0.5 text-[11px] text-faint">Σ 1/max(1,S) cards/day</div>
		</div>
		<div class="rounded-xl border border-line bg-panel p-3" title="Median stability growth factor S_after / S_before on correct FSRS reviews">
			<div class="text-[10px] tracking-wider text-faint uppercase">S growth factor</div>
			<div class="mt-1 text-xl font-medium text-ok">{summary.medianGrowth ? `${summary.medianGrowth.toFixed(2)}×` : '—'}</div>
			<div class="mt-0.5 text-[11px] text-faint">net ΔS {signed(summary.netDeltaS, 0)}d · n={summary.growthN}</div>
		</div>
	</div>

	<!-- 1. Normalna nauka vs powtórki vs doćwiczanie vs dogrywki -->
	<Panel
		title="effort composition · normal learning vs drills"
		hint="daily split between new word onboarding, scheduled FSRS reviews, in-session relearning after errors, and practice drills / leeches"
		guide={{
			why: 'Shows where your study time actually goes — building new vocabulary vs maintaining scheduled memory vs fighting leeches.',
			read: 'Switch to 100% share to spot days where relearning (amber) or drills (teal) ate most of your budget.',
			action: 'If relearning + drill exceeds 50% for several days, pause new words so scheduled reviews can stabilize.'
		}}
	>
		<div class="mb-3 flex flex-wrap items-center gap-2 font-mono text-[11px]">
			<div class="flex gap-1">
				{#each [['answers', 'answers'], ['minutes', 'minutes']] as [v, lbl] (v)}
					<button
						type="button"
						class="rounded-full border px-2.5 py-0.5 {effortMetric === v ? 'border-accent bg-accent-soft text-accent-ink' : 'border-line text-muted hover:text-ink'}"
						onclick={() => (effortMetric = v as typeof effortMetric)}>{lbl}</button
					>
				{/each}
			</div>
			<div class="flex gap-1">
				{#each [[false, 'absolute'], [true, '100% share']] as [v, lbl] (String(v))}
					<button
						type="button"
						class="rounded-full border px-2.5 py-0.5 {effortNormalized === v ? 'border-accent bg-accent-soft text-accent-ink' : 'border-line text-muted hover:text-ink'}"
						onclick={() => (effortNormalized = v as boolean)}>{lbl}</button
					>
				{/each}
			</div>
		</div>
		<StackedBars items={dailyEffort} segments={effortSegments} normalized={effortNormalized} format={fmtEffort} height={145} />

		<div class="mt-5 border-t border-line-soft pt-4">
			<p class="mb-2 font-mono text-[11px] text-faint">effort mix by language ({effortMetric})</p>
			<StackedBars items={langEffortBars} segments={effortSegments} orientation="horizontal" normalized={effortNormalized} format={fmtEffort} />
		</div>
	</Panel>

	<!-- Tabela efektywności i obciążenia per język -->
	<Panel
		title="learning efficiency & burden by language"
		hint="burden = Σ 1/max(1, S) (expected reviews/day) · lapse % = wrong first-try FSRS reviews · growth × = median S_after / S_before on correct reviews"
		guide={{
			why: 'Quantifies the true maintenance cost and learning velocity of each language on one comparable scale.',
			read: 'Burden/d is the theoretical daily review load your current cards generate in steady state. Higher growth × means intervals expand faster.',
			action: 'Languages with high burden/d and high lapse % benefit most from targeted mnemonics or changing explainVia language.'
		}}
	>
		<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
		<div class="table-scroll" tabindex="0" role="region" aria-label="Efficiency by language">
			<table class="w-full border-collapse font-mono text-xs whitespace-nowrap">
				<thead class="text-faint">
					<tr>
						<th class="sticky left-0 z-10 bg-panel py-1.5 pr-3 text-left" aria-sort={effSort.k === 'lang' ? (effSort.asc ? 'ascending' : 'descending') : 'none'}>
							<button class="cursor-pointer hover:text-ink" onclick={() => (effSort = toggleSort(effSort, 'lang', ['lang']))}>lang{arrowOf(effSort, 'lang')}</button>
						</th>
						{#each [['newPct', 'new %'], ['reviewPct', 'review %'], ['relearnPct', 'relearn %'], ['drillPct', 'drill %'], ['ansPerNew', 'ans/new'], ['minPerKnown', 'min/known'], ['burden', 'burden/d'], ['mass', 'ΣS'], ['lapseRate', 'lapse %'], ['growthMed', 'growth ×']] as [k, lbl] (k)}
							<th class="px-2 py-1.5 text-right" aria-sort={effSort.k === k ? (effSort.asc ? 'ascending' : 'descending') : 'none'}>
								<button class="cursor-pointer hover:text-ink" onclick={() => (effSort = toggleSort(effSort, k, ['ansPerNew', 'minPerKnown']))}>{lbl}{arrowOf(effSort, k)}</button>
							</th>
						{/each}
					</tr>
				</thead>
				<tbody>
					{#each langTable as r (r.lang)}
						<tr class="border-t border-line-soft">
							<td class="sticky left-0 z-10 bg-panel py-1.5 pr-3">
								<span class="mr-1 inline-block h-2 w-2 rounded-full" style="background:{vizColor(r.lang)}"></span>{LANG_FLAG[r.lang]} {r.lang}
							</td>
							<td class="px-2 py-1.5 text-right">{pc(r.newPct)}</td>
							<td class="px-2 py-1.5 text-right">{pc(r.reviewPct)}</td>
							<td class="px-2 py-1.5 text-right text-muted">{pc(r.relearnPct)}</td>
							<td class="px-2 py-1.5 text-right text-muted">{pc(r.drillPct)}</td>
							<td class="px-2 py-1.5 text-right">{num(r.ansPerNew)}</td>
							<td class="px-2 py-1.5 text-right">{num(r.minPerKnown)}m</td>
							<td class="px-2 py-1.5 text-right text-warn">{num(r.burden, 1)}</td>
							<td class="px-2 py-1.5 text-right text-ink">{num(r.mass, 0)}d</td>
							<td class="px-2 py-1.5 text-right {r.lapseRate !== null && r.lapseRate > 0.2 ? 'text-bad' : ''}">{pc(r.lapseRate)}</td>
							<td class="py-1.5 pl-2 text-right text-ok">{r.growthMed ? `${r.growthMed.toFixed(2)}×` : '—'}</td>
						</tr>
					{:else}
						<tr><td colspan="11" class="py-3 text-center text-faint">no data in this filter</td></tr>
					{/each}
				</tbody>
			</table>
		</div>
	</Panel>

	<!-- 2. Dynamika wzrostu słownictwa i masy pamięci -->
	<Panel
		title="vocabulary growth & memory dynamics"
		hint="expected words recalled now (ΣR) and after 30 days without review (ΣR+30d), both reconstructed from the stability after every review · total memory mass ΣS (word-days) · daily net ΔS · daily accuracy"
		guide={{
			why: 'Tracks memory, not input: how many words you would actually recall (ΣR), how many would survive a month without any review (ΣR+30d), and total durable memory (ΣS).',
			read: 'ΣR goes down between sessions as you forget and up when you review — the honest version of a word count. ΣR+30d rewards depth (each word ≤ 1, unlike ΣS whose few mature words dominate). ΣS should bend upward as intervals compound; daily net ΔS < 0 means lapses outweighed gains.',
			action: 'Use daily accuracy to verify that a struggling language is trending upward over consecutive days.'
		}}
	>
		<div class="mb-3 flex flex-wrap gap-1.5 font-mono text-[11px]">
			{#each [['recall', 'recalled now (ΣR)'], ['recall30', 'survives 30 days (ΣR+30d)'], ['mass', 'memory mass (ΣS)'], ['delta', 'daily net ΔS'], ['accuracy', 'daily accuracy']] as [v, lbl] (v)}
				<button
					type="button"
					class="rounded-full border px-2.5 py-0.5 {growthMetric === v ? 'border-accent bg-accent-soft text-accent-ink' : 'border-line text-muted hover:text-ink'}"
					onclick={() => (growthMetric = v as typeof growthMetric)}>{lbl}</button
				>
			{/each}
		</div>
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

	<!-- 3. Mastery Funnel + 4. Przestrzeń fazowa FSRS S × D -->
	<div class="grid gap-4 lg:grid-cols-2">
		<Panel
			title="mastery funnel by language"
			hint="share of each language's cards by stability stage — goal is shifting mass from warm (fragile) to cool (strong/mature)"
			guide={{
				why: 'Gives an instant health check of your vocabulary pipeline from fragile short-term traces to permanent memory.',
				read: 'Warm left segments (coral/amber) = cards you still risk forgetting soon; cool right segments (blue/emerald) = durable vocabulary.',
				action: 'Avoid adding many new words in a language whose Fragile (<1d) bar exceeds 30%.'
			}}
		>
			<StackedBars items={funnelItems} segments={stageSegments} orientation="horizontal" normalized={true} format={(v) => String(Math.round(v))} />
		</Panel>

		<Panel
			title="FSRS phase space · stability (S) vs difficulty (D)"
			hint="each dot is one word; top-left = fragile high-difficulty leeches, bottom-right = solid core"
			guide={{
				why: 'Visualizes the two core FSRS state variables simultaneously — exposes hidden leeches that averages hide.',
				read: 'X-axis = log stability (right is stronger), Y-axis = difficulty 1–10 (up is harder). Red rings mark words with ≥2 lapses.',
				action: 'Tap dots in the red top-left LEECHES/DANGER quadrant — fixing just 5–10 words there slashes your daily friction.'
			}}
		>
			<div class="mb-2 flex flex-wrap gap-x-3 gap-y-1 font-mono text-[10px] text-faint">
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
	</div>

	<!-- 5. Dystrybucje trudności (D), stabilności (S), mnożnika przyrostu i zmęczenia -->
	<div class="grid gap-4 lg:grid-cols-2">
		<Panel
			title="difficulty (D) quantiles by language"
			hint="FSRS difficulty 1 (trivial) to 10 (hardest) — compare median and spread (IQR / p10–p90)"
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

		<Panel
			title="session fatigue curve (accuracy vs card # in block)"
			hint="continuous study blocks split by >20 min breaks — reveals when your focus starts dropping"
			guide={{
				why: 'Measures cognitive fatigue across long uninterrupted sessions so you know your optimal session length.',
				read: 'Each bar is accuracy for cards 1–15, 16–30, 31–50, etc. within one continuous sitting. Tap a bar for median latency too.',
				action: 'Take a 10–20 minute break right before the bucket where your accuracy consistently dips.'
			}}
		>
			<Columns items={fatigueSeries} color="var(--effort-review)" height={125} max={1} format={(v) => pc(v)} />
		</Panel>

		<Panel
			title="stability growth multiplier (S_after / S_before)"
			hint="how much stability multiplies on each correct FSRS review (values >2× = strong spacing efficiency)"
			guide={{
				why: 'Measures how fast your memory intervals actually expand when you answer correctly.',
				read: 'Higher multipliers mean you are reviewing near the optimal forgetting threshold without over-studying.',
				action: 'If most reviews land in 1–1.5×, cards are either high-D or answered too slowly (getting Hard instead of Good/Easy).'
			}}
		>
			<Columns items={multHist} color="var(--stage-mature)" height={125} format={(v) => pc(v, 1)} />
		</Panel>

		<Panel
			title="difficulty ECDF (cumulative distribution)"
			hint="share of cards with difficulty ≤ D — curve further left = easier vocabulary"
			guide={{
				why: 'Non-parametric full distribution comparison across languages without histogram binning artifacts.',
				read: 'Read horizontally at 50% for the median, or vertically at D=7 to see what fraction of cards sits below the leech threshold.',
				action: 'Track curves shifting left over weeks as difficult words settle.'
			}}
		>
			<LineChart series={diffEcdf} kind="step" xScale="linear" xDomain={[1, 10]} yDomain={[0, 1]} xTicks={[1, 2, 4, 6, 8, 10]} xFormat={(v) => String(v)} yFormat={(v) => pc(v)} xLabel="difficulty D (1–10)" band={false} height={220} />
		</Panel>
	</div>

	<Panel
		title="stability ECDF (memory depth)"
		hint="share of cards with stability ≤ S — curve further right = deeper, longer-lasting memory"
		guide={{
			why: 'Compares full memory depth across languages — the single cleanest view of which language is consolidating fastest.',
			read: 'At any stability S (e.g. 7d), 100% minus the curve height is the share of words stronger than S.',
			action: 'Watch each language curve migrate rightward over time; a stagnant curve on the left signals chronic lapses.'
		}}
	>
		<LineChart series={stabEcdf} kind="step" xScale="log" xDomain={[0.05, 60]} yDomain={[0, 1]} xTicks={[0.1, 0.5, 1, 3, 7, 21, 60]} xFormat={sFmt} yFormat={(v) => pc(v)} xLabel="stability S (log days)" band={false} height={220} />
	</Panel>

	<!-- 6. Analiza kohortowa wg dnia wprowadzenia -->
	<Panel
		title="acquisition cohorts (by start day)"
		hint="how well words introduced on each day have survived until now"
		guide={{
			why: 'Cohort survival analysis — checks whether big new-word days retain worse than calmer days.',
			read: 'Each row is the batch of words started on that date, tracked to their current avg R, median S, median D, and lapse count.',
			action: 'Compare 40-word burst days against 12–20-word days to find your personal sustainable daily intake.'
		}}
	>
		<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
		<div class="table-scroll" tabindex="0" role="region" aria-label="Acquisition cohorts">
			<table class="w-full border-collapse font-mono text-xs whitespace-nowrap">
				<thead class="text-faint">
					<tr>
						<th class="sticky left-0 z-10 bg-panel py-1.5 pr-3 text-left" aria-sort={cohSort.k === 'day' ? (cohSort.asc ? 'ascending' : 'descending') : 'none'}>
							<button class="cursor-pointer hover:text-ink" onclick={() => (cohSort = toggleSort(cohSort, 'day', []))}>cohort day{arrowOf(cohSort, 'day')}</button>
						</th>
						{#each [['n', 'words'], ['avgR', 'avg R now'], ['medS', 'median S'], ['medD', 'median D'], ['withLapses', 'lapsed'], ['fragile', 'fragile (<1d)'], ['strong', 'strong (7d+)']] as [k, lbl] (k)}
							<th class="px-2 py-1.5 text-right" aria-sort={cohSort.k === k ? (cohSort.asc ? 'ascending' : 'descending') : 'none'}>
								<button class="cursor-pointer hover:text-ink" onclick={() => (cohSort = toggleSort(cohSort, k, ['avgR', 'medS']))}>{lbl}{arrowOf(cohSort, k)}</button>
							</th>
						{/each}
					</tr>
				</thead>
				<tbody>
					{#each cohorts as c (c.day)}
						<tr class="border-t border-line-soft">
							<td class="sticky left-0 z-10 bg-panel py-1.5 pr-3 font-medium">{c.day}</td>
							<td class="px-2 py-1.5 text-right">{c.n}</td>
							<td class="px-2 py-1.5 text-right {c.avgR !== null && c.avgR >= 0.9 ? 'text-ok' : ''}">{pc(c.avgR, 1)}</td>
							<td class="px-2 py-1.5 text-right">{days(c.medS)}</td>
							<td class="px-2 py-1.5 text-right">{num(c.medD)}</td>
							<td class="px-2 py-1.5 text-right {c.withLapses > 0 ? 'text-warn' : 'text-faint'}">{c.withLapses} ({pc(c.withLapses / c.n)})</td>
							<td class="px-2 py-1.5 text-right {c.fragile > 0 ? 'text-bad' : 'text-faint'}">{c.fragile}</td>
							<td class="py-1.5 pl-2 text-right {c.strong > 0 ? 'text-ok' : 'text-faint'}">{c.strong}</td>
						</tr>
					{:else}
						<tr><td colspan="8" class="py-3 text-center text-faint">no cohorts yet</td></tr>
					{/each}
				</tbody>
			</table>
		</div>
	</Panel>
</div>
