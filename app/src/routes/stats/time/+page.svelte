<script lang="ts">
	import { type Lang } from '#lib/langs.js';
	import { binOf, dayKey, groupBy, makeBins, median, pc, quantiles, secs, sortRows, wilson, type Answer } from '#lib/stats/log.js';
	import { stats, vizColor } from '#lib/stats/state.svelte.js';
	import Segmented from '#lib/ui/Segmented.svelte';
	import More from '#lib/ui/stats/More.svelte';
	import WithLog from '#lib/ui/stats/WithLog.svelte';
	import Effort from '#lib/ui/stats/sections/Effort.svelte';
	import TimeSinks from '#lib/ui/stats/sections/TimeSinks.svelte';
	import Panel from '#lib/ui/stats/Panel.svelte';
	import LineChart, { type Series } from '#lib/ui/viz/LineChart.svelte';
	import Columns from '#lib/ui/viz/Columns.svelte';
	import QuantileStrip, { type StripRow } from '#lib/ui/viz/QuantileStrip.svelte';
	import { logistic } from '#lib/stats/science.js';

	// Czas odpowiedzi: rozkład, kwantyle, trend, kompromis szybkość–trafność, zależność od przewidzianego R.
	let outcome = $state<'correct' | 'all' | 'wrong'>('correct');
	let mode = $state<string>('all');

	const CAP = 120_000; // dłuższe = odejście od komputera
	const base = $derived(stats.answers.filter((a) => a.ms !== null && a.ms > 0 && a.ms <= CAP && (mode === 'all' || a.mode === mode)));
	const timed = $derived(base.filter((a) => (outcome === 'all' ? true : outcome === 'correct' ? a.ok : !a.ok)));
	const langs = $derived(stats.activeLangs.filter((l) => timed.some((a) => a.lang === l)));
	const byLang = $derived(groupBy(timed, (a) => a.lang));
	const modes = $derived([...new Set(stats.answers.map((a) => a.mode))]);
	const ms = (rows: Answer[]) => rows.map((a) => a.ms!);

	// ---- płynność przywołania: czy szybka poprawna odpowiedź przewiduje, że następna powtórka też wyjdzie? ----
	// Para = poprawna powtórka zapisana do FSRS → następna zapisana powtórka tego samego słowa.
	// Model: logit P(następna OK) = β0 + β1·logit(R następnej, wg FSRS) + β2·log2(czas / Twoja mediana) — β2 oczyszczone z R.
	const fluency = $derived.by(() => {
		const all = (stats.log?.answers ?? []).filter((a) => stats.activeLangs.includes(a.lang) && a.committed && a.ok !== undefined);
		const byWord = groupBy(all, (a) => a.wi);
		const pairs: { rel: number; R: number; ok: boolean }[] = [];
		for (const rows of byWord.values()) {
			rows.sort((a, b) => a.t - b.t);
			for (let i = 0; i + 1 < rows.length; i++) {
				const cur = rows[i];
				const next = rows[i + 1];
				if (!cur.ok || cur.ms === null || cur.ms <= 0 || cur.ms > CAP || !cur.med || next.R === null) continue;
				pairs.push({ rel: cur.ms / cur.med, R: next.R, ok: next.ok });
			}
		}
		if (pairs.length < 40) return { n: pairs.length, fit: null, bins: [] };
		const lgt = (r: number) => { const x = Math.min(0.98, Math.max(0.02, r)); return Math.log(x / (1 - x)); };
		const fit = logistic(pairs.map((p) => [1, lgt(p.R), Math.log2(p.rel)]), pairs.map((p) => (p.ok ? 1 : 0)), ['(intercept)', 'FSRS logit R', 'latency ×2']);
		const edges = [0, 0.5, 0.75, 1, 1.5, 2.5, Infinity];
		const bins = edges.slice(0, -1).map((lo, i) => {
			const rows = pairs.filter((p) => p.rel >= lo && p.rel < edges[i + 1]);
			const ok = rows.filter((p) => p.ok).length;
			const ci = rows.length ? wilson(ok, rows.length) : null;
			const label = edges[i + 1] === Infinity ? `>${lo}×` : `${lo}–${edges[i + 1]}×`;
			return { label, n: rows.length, acc: rows.length ? ok / rows.length : null, lo: ci?.[0] ?? null, hi: ci?.[1] ?? null, predicted: rows.length ? rows.reduce((s, p) => s + p.R, 0) / rows.length : null };
		});
		return { n: pairs.length, fit, bins };
	});

	// ---- tabela per język (sortowalna) ----
	let tblSort = $state<string>('p50');
	let tblAsc = $state(false);
	function sortTbl(k: string) {
		if (tblSort === k) tblAsc = !tblAsc;
		else {
			tblSort = k;
			tblAsc = k === 'lang' || k === 'trend';
		}
	}
	const tblArrow = (k: string) => (tblSort === k ? (tblAsc ? ' ↑' : ' ↓') : '');

	const table = $derived.by(() => {
		const rows = langs.map((l) => {
			const rows = byLang.get(l) ?? [];
			const [p10, p25, p50, p75, p90] = quantiles(ms(rows), [0.1, 0.25, 0.5, 0.75, 0.9]);
			const rel = rows.filter((a) => a.med).map((a) => a.ms! / a.med!);
			const geo = rows.length ? Math.exp(rows.reduce((s, a) => s + Math.log(a.ms!), 0) / rows.length) : null;
			const recent = rows.filter((a) => a.t >= Date.now() - 7 * 86_400_000);
			const before = rows.filter((a) => a.t < Date.now() - 7 * 86_400_000 && a.t >= Date.now() - 28 * 86_400_000);
			return {
				lang: l, n: rows.length, p10, p25, p50, p75, p90, geo,
				under3: rows.length ? rows.filter((a) => a.ms! < 3000).length / rows.length : null,
				relMedian: median(rel),
				trend: recent.length >= 10 && before.length >= 10 ? median(ms(recent))! / median(ms(before))! - 1 : null
			};
		});
		return sortRows(rows, (r) => r[tblSort as keyof typeof r] as string | number | null, tblAsc);
	});

	// ---- histogramy (koszyki logarytmiczne) ----
	const EDGES = [0, 1000, 1400, 2000, 2800, 4000, 5600, 8000, 11_000, 16_000, 23_000, 32_000, 45_000, CAP + 1];
	const bins = makeBins(EDGES, (lo, hi, i) => (i === 0 ? '<1' : i === EDGES.length - 2 ? '45+' : `${+(lo / 1000).toFixed(1)}`));
	const hists = $derived(
		langs.map((l) => {
			const counts = bins.map(() => ({ n: 0 }));
			for (const a of byLang.get(l) ?? []) {
				const i = binOf(bins, a.ms!);
				if (i >= 0) counts[i].n++;
			}
			const total = counts.reduce((s, c) => s + c.n, 0) || 1;
			return {
				lang: l,
				items: bins.map((b, i) => ({
					label: b.label,
					value: counts[i].n / total,
					note: `${counts[i].n} answers · ${b.label === '<1' ? 'under 1 s' : `${(b.lo / 1000).toFixed(1)}–${(b.hi / 1000).toFixed(1)} s`}`
				}))
			};
		})
	);

	// ---- dystrybuanta empiryczna ----
	const ecdf = $derived<Series[]>(
		langs.map((l) => {
			const s = ms(byLang.get(l) ?? []).sort((a, b) => a - b);
			const step = Math.max(1, Math.floor(s.length / 200));
			const points = [];
			for (let i = 0; i < s.length; i++) if (i % step === 0 || i === s.length - 1) points.push({ x: s[i] / 1000, y: (i + 1) / s.length, note: `n=${s.length}` });
			return { key: l, label: l.toUpperCase(), color: vizColor(l), points };
		})
	);

	// ---- kwantyle per język × tryb ----
	const strips = $derived<StripRow[]>(
		langs.flatMap((l) =>
			[...groupBy(byLang.get(l) ?? [], (a) => a.mode).entries()]
				.filter(([, rows]) => rows.length >= 3)
				.sort((a, b) => b[1].length - a[1].length)
				.map(([m, rows]) => {
					const q = quantiles(ms(rows), [0.1, 0.25, 0.5, 0.75, 0.9]) as [number, number, number, number, number];
					return { key: `${l}-${m}`, label: l.toUpperCase(), sub: m, color: vizColor(l), q, n: rows.length };
				})
		)
	);

	// ---- trend dzienny: mediana (+ IQR) ----
	const trend = $derived<Series[]>(
		langs.map((l) => {
			const days = [...groupBy(byLang.get(l) ?? [], (a) => dayKey(a.t)).entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
			return {
				key: l,
				label: l.toUpperCase(),
				color: vizColor(l),
				points: days.map(([d, rows]) => {
					const [p25, p50, p75] = quantiles(ms(rows), [0.25, 0.5, 0.75]);
					return { x: new Date(`${d}T12:00:00`).getTime(), y: p50! / 1000, lo: p25! / 1000, hi: p75! / 1000, note: `n=${rows.length}` };
				})
			};
		})
	);

	// ---- szybkość vs trafność (wszystkie odpowiedzi) ----
	const SA_EDGES = [0, 2000, 3000, 4500, 6500, 9500, 14_000, 20_000, CAP + 1];
	const saBins = makeBins(SA_EDGES, (lo, hi) => `${lo / 1000}–${hi > CAP ? '∞' : hi / 1000}s`);
	const mid = (i: number) => (i === SA_EDGES.length - 2 ? 30 : Math.sqrt(Math.max(1000, SA_EDGES[i]) * SA_EDGES[i + 1]) / 1000);
	const speedAcc = $derived<Series[]>(
		langs.map((l) => {
			const rows = base.filter((a) => a.lang === l);
			const g = groupBy(rows, (a) => binOf(saBins, a.ms!));
			return {
				key: l,
				label: l.toUpperCase(),
				color: vizColor(l),
				points: saBins
					.map((b, i) => {
						const r = g.get(i) ?? [];
						if (r.length < 3) return null;
						const ok = r.filter((a) => a.ok).length;
						const ci = wilson(ok, r.length)!;
						return { x: mid(i), y: ok / r.length, lo: ci[0], hi: ci[1], note: `${b.label} · n=${r.length}` };
					})
					.filter((p) => p !== null)
			};
		})
	);

	// ---- czas vs przewidziane R (powtórki, poprawne) ----
	const R_EDGES = [0, 0.5, 0.7, 0.8, 0.9, 0.95, 1.0001];
	const rBins = makeBins(R_EDGES, (lo, hi) => `${Math.round(lo * 100)}–${Math.min(100, Math.round(hi * 100))}%`);
	const latByR = $derived<Series[]>(
		langs.map((l) => {
			const rows = (byLang.get(l) ?? []).filter((a) => a.R !== null && a.committed);
			const g = groupBy(rows, (a) => binOf(rBins, a.R!));
			return {
				key: l,
				label: l.toUpperCase(),
				color: vizColor(l),
				points: rBins
					.map((b, i) => {
						const r = g.get(i) ?? [];
						if (r.length < 3) return null;
						const [p25, p50, p75] = quantiles(ms(r), [0.25, 0.5, 0.75]);
						return { x: r.reduce((s, a) => s + a.R!, 0) / r.length, y: p50! / 1000, lo: p25! / 1000, hi: p75! / 1000, note: `R ${b.label} · n=${r.length}` };
					})
					.filter((p) => p !== null)
			};
		})
	);

	// ---- czas vs która próba w sesji ----
	const byAttempt = $derived<Series[]>(
		langs.map((l) => {
			const g = groupBy((byLang.get(l) ?? []).filter((a) => a.attempt), (a) => Math.min(6, a.attempt!));
			return {
				key: l,
				label: l.toUpperCase(),
				color: vizColor(l),
				points: [...g.entries()]
					.filter(([, r]) => r.length >= 3)
					.sort((a, b) => a[0] - b[0])
					.map(([k, r]) => ({ x: k, y: median(ms(r))! / 1000, note: `attempt ${k === 6 ? '6+' : k} · n=${r.length}` }))
			};
		})
	);

	// ---- pora dnia ----
	const byHour = $derived<Series[]>(
		langs.map((l) => {
			const g = groupBy(byLang.get(l) ?? [], (a) => new Date(a.t).getHours());
			return {
				key: l,
				label: l.toUpperCase(),
				color: vizColor(l),
				points: [...g.entries()]
					.filter(([, r]) => r.length >= 3)
					.sort((a, b) => a[0] - b[0])
					.map(([h, r]) => ({ x: h, y: median(ms(r))! / 1000, note: `${h}:00–${h}:59 · n=${r.length}` }))
			};
		})
	);

	// ---- szybkość względem Twojej mediany ----
	const REL_EDGES = [0, 0.5, 0.71, 1, 1.41, 2, 2.83, 4, 1e9];
	const relBins = makeBins(REL_EDGES, (lo, hi, i) => ['<½×', '½–0.7×', '0.7–1×', '1–1.4×', '1.4–2×', '2–2.8×', '2.8–4×', '4×+'][i]);
	const relHist = $derived.by(() => {
		const rows = timed.filter((a) => a.med);
		const counts = relBins.map(() => 0);
		for (const a of rows) {
			const i = binOf(relBins, a.ms! / a.med!);
			if (i >= 0) counts[i]++;
		}
		return relBins.map((b, i) => ({ label: b.label, value: rows.length ? counts[i] / rows.length : 0, note: `${counts[i]} answers` }));
	});

	// ---- pauzy, skupienie i czas czytania feedbacku (nowy stoper) ----
	const pauseSummary = $derived.by(() => {
		const rows = stats.answers.filter((a) => a.wallMs !== null && (mode === 'all' || a.mode === mode));
		const cont = rows.filter((a) => (a.pauseCount ?? 0) === 0);
		const paused = rows.filter((a) => (a.pauseCount ?? 0) > 0);
		const activeMin = rows.reduce((s, a) => s + Math.min(a.ms ?? 0, CAP), 0) / 60_000;
		const pausedMin = rows.reduce((s, a) => s + (a.pausedMs ?? 0), 0) / 60_000;
		const feedbackRows = rows.filter((a) => a.answeredAt !== null && a.t >= a.answeredAt);
		const feedbackMin = feedbackRows.reduce((s, a) => s + Math.min(60_000, a.t - a.answeredAt!), 0) / 60_000;
		const feedbackMed = median(feedbackRows.map((a) => Math.min(60_000, a.t - a.answeredAt!)));
		return {
			n: rows.length,
			contN: cont.length,
			contAcc: cont.length ? cont.filter((a) => a.ok).length / cont.length : null,
			contMed: median(cont.filter((a) => a.ms !== null).map((a) => a.ms!)),
			pausedN: paused.length,
			pausedAcc: paused.length ? paused.filter((a) => a.ok).length / paused.length : null,
			pausedMed: median(paused.filter((a) => a.ms !== null).map((a) => a.ms!)),
			activeMin,
			pausedMin,
			feedbackMin,
			feedbackMed
		};
	});

	const s1 = (v: number) => `${v < 10 ? v.toFixed(1) : Math.round(v)}s`;
	const m1 = (v: number) => `${v < 10 ? v.toFixed(1) : Math.round(v)} min`;
	const dateFmt = (t: number) => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
</script>

<WithLog>
	<div class="space-y-4">
		<Effort />
		<TimeSinks />

		<div class="flex flex-wrap items-end justify-between gap-3 pt-8">
			<div>
				<h2 class="text-lg font-semibold tracking-tight">Answer speed</h2>
				<p class="text-[13px] text-muted">{timed.length} timed answers. Times over 2 minutes are left out.</p>
			</div>
			<div class="flex flex-wrap items-center gap-2">
				<Segmented label="Answers" options={[['correct', 'Correct'], ['wrong', 'Wrong'], ['all', 'All']]} bind:value={outcome} />
				<select class="field h-9 w-auto" bind:value={mode} aria-label="Exercise">
					<option value="all">All exercises</option>
					{#each modes as m (m)}<option value={m}>{m}</option>{/each}
				</select>
			</div>
		</div>

		<Panel title="How fast do you answer in each language?" sub="Spread of answer times and the change over the last week." method="geo mean = typical time robust to outliers · vs your median = time ÷ your running median for that language & question type (1.0× = usual) · trend = last 7 days vs the 3 weeks before">
		<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
		<div class="table-scroll" tabindex="0" role="region" aria-label="Response time per language">
			<table class="data-table">
				<thead>
					<tr>
						<th class="sticky left-0 z-10 bg-panel text-left" aria-sort={tblSort === 'lang' ? (tblAsc ? 'ascending' : 'descending') : 'none'}><button onclick={() => sortTbl('lang')}>lang{tblArrow('lang')}</button></th>
						{#each [['n', 'n'], ['p10', 'p10'], ['p25', 'p25'], ['p50', 'median'], ['p75', 'p75'], ['p90', 'p90'], ['geo', 'geo mean'], ['under3', '<3s'], ['relMedian', 'vs median'], ['trend', 'trend']] as [k, lbl] (k)}
							<th aria-sort={tblSort === k ? (tblAsc ? 'ascending' : 'descending') : 'none'}><button onclick={() => sortTbl(k)}>{lbl}{tblArrow(k)}</button></th>
						{/each}
					</tr>
				</thead>
				<tbody>
					{#each table as r (r.lang)}
						<tr>
							<td class="sticky left-0 z-10 bg-panel text-left"><span class="mr-1 inline-block h-2 w-2 rounded-full" style="background:{vizColor(r.lang)}"></span>{r.lang.toUpperCase()}</td>
							<td>{r.n}</td>
							<td class="text-muted">{secs(r.p10)}</td>
							<td class="text-muted">{secs(r.p25)}</td>
							<td class="font-medium text-ink">{secs(r.p50)}</td>
							<td class="text-muted">{secs(r.p75)}</td>
							<td class="text-muted">{secs(r.p90)}</td>
							<td>{secs(r.geo)}</td>
							<td>{pc(r.under3)}</td>
							<td>{r.relMedian === null ? '—' : `${r.relMedian.toFixed(2)}×`}</td>
							<td class="{r.trend === null ? '' : r.trend < 0 ? 'text-ok' : 'text-bad'}">{r.trend === null ? '—' : `${r.trend < 0 ? '↓' : '↑'} ${Math.abs(r.trend * 100).toFixed(0)}%`}</td>
						</tr>
					{:else}
						<tr><td colspan="11" class="py-3 text-center text-faint">no timed answers in this filter</td></tr>
					{/each}
				</tbody>
			</table>
		</div>
	</Panel>

		<Panel title="Are you getting faster?" sub="Median answer time per day." method="median response time per day; the shaded band is the middle 50% (shown when ≤2 languages are visible)">
		<LineChart series={trend} kind="linepoints" xScale="time" xFormat={dateFmt} yFormat={s1} yLabel="seconds" />
	</Panel>

		<Panel
			title="When does thinking longer stop helping?"
			sub="Accuracy by answer time, with 95% intervals."
			method="accuracy of answers given in each time bucket (all answers, with 95% CI). Steep drop = slow answers are usually guesses."
			guide={{
				why: 'Maps your speed–accuracy tradeoff: shows the exact cutoff after which thinking longer stops helping.',
				read: 'Flat high accuracy at 2–8s followed by a steep cliff after 15–20s means slow answers are mostly low-yield guesses.',
				action: 'When stuck past your cliff time, take a hint or check early instead of burning 40 seconds guessing.'
			}}
		>
			<LineChart series={speedAcc} kind="linepoints" xScale="log" xDomain={[1, 40]} xTicks={[1, 2, 5, 10, 20, 40]} yDomain={[0, 1]} xFormat={s1} yFormat={(v) => pc(v)} xLabel="response time (log)" height={240} />
		</Panel>

		<Panel
		title="Does a fast answer predict the next one?"
		sub="How often you remembered next time, by how slow the previous correct answer was."
		method="pairs: a correct FSRS review → the next FSRS review of the same word · x = answer time relative to your median · model adjusts for FSRS's own prediction of the next review"
		guide={{
			why: 'Memory research: a correct but effortful retrieval is a weaker memory than a fluent one. FSRS only sees right/wrong (plus coarse speed buckets); if latency still predicts the next outcome after controlling for R, the scheduler is leaving information on the table.',
			read: 'Bars: how often the next review succeeded, by how slow the previous correct answer was (95% CI), with FSRS\'s mean prediction as a tick. The odds ratio is per doubling of answer time, adjusted for FSRS R.',
			action: 'A clear OR < 1 means slow correct answers deserve shorter intervals — a candidate for tuning ratings (Hard for slow-correct).'
		}}
	>
		{#if fluency.fit}
			{@const c = fluency.fit.coefs[2]}
			<p class="mb-3 text-sm">
				Each doubling of answer time → odds of remembering next time <strong>×{c.or.toFixed(2)}</strong>
				<span class="text-faint">(95% CI {c.lo.toFixed(2)}–{c.hi.toFixed(2)}, p {c.p < 0.001 ? '<0.001' : c.p.toFixed(3)}, n = {fluency.n} pairs, adjusted for FSRS R)</span>
				— {c.hi < 1 ? 'slow correct answers are weaker memories than FSRS assumes.' : c.lo > 1 ? 'surprisingly, slower answers predict better recall.' : 'no detectable effect yet beyond what FSRS already predicts.'}
			</p>
			<div class="space-y-1.5 text-xs tabular-nums">
				{#each fluency.bins as b (b.label)}
					<div class="flex items-center gap-2">
						<span class="w-20 shrink-0 text-right text-faint">{b.label}</span>
						<div class="relative h-4 flex-1 rounded-sm bg-sunken">
							{#if b.acc !== null}
								<div class="absolute top-0 h-full rounded-sm bg-accent/70" style="width:{b.acc * 100}%"></div>
								{#if b.lo !== null && b.hi !== null}<div class="absolute top-1/2 h-px -translate-y-1/2 bg-ink" style="left:{b.lo * 100}%;width:{(b.hi - b.lo) * 100}%"></div>{/if}
								{#if b.predicted !== null}<div class="absolute top-0 h-full w-0.5 bg-warn" style="left:{b.predicted * 100}%" title="FSRS predicted {pc(b.predicted)}"></div>{/if}
							{/if}
						</div>
						<span class="w-44 shrink-0 whitespace-nowrap text-muted">{b.acc !== null ? `${pc(b.acc)} · FSRS ${pc(b.predicted)}` : '—'} · n {b.n}</span>
					</div>
				{/each}
			</div>
		{:else}
			<p class="py-6 text-center text-sm text-faint">Needs at least 40 pairs of consecutive FSRS reviews (now {fluency.n}).</p>
		{/if}
	</Panel>

		<More count={8}>
			<Panel title="Which exercise slows you down?" sub="Median, middle half and extremes for each language and exercise." method="which kind of question slows you down">
		<QuantileStrip rows={strips} />
	</Panel>
			<Panel title="How often are you slower than usual?" sub="Answer time divided by your usual time for that exercise." method="time ÷ your median for that question type at the moment of answering. The score uses this: much slower than usual lowers the FSRS rating.">
		<Columns items={relHist} color="var(--accent)" height={110} format={(v) => pc(v, 1)} />
	</Panel>
			<Panel
		title="Do interruptions hurt?"
		sub="Cards answered in one go compared with cards you paused on."
		method="collected by the pause-aware timer (tab switch, blur, sleep, 30s idle). Feedback time = Next − Check (capped at 60s)."
		guide={{
			why: 'Separates uninterrupted recall from distracted cards and measures how long you actually spend reading explanations.',
			read: 'Compare continuous vs paused accuracy — if paused cards score noticeably lower, multitasking is hurting encoding.',
			action: 'Spending 2–5s reading feedback after a mistake is healthy; rushing <1s skips the learning signal.'
		}}
	>
		{#if pauseSummary.n === 0}
			<p class="py-2 text-xs text-faint">No pause telemetry yet — new answers will appear here automatically.</p>
		{:else}
			<div class="grid gap-3 font-mono text-xs sm:grid-cols-4">
				<div class="rounded-xl bg-sunken p-2.5">
					<div class="text-xs text-faint">continuous cards</div>
					<div class="mt-1 text-base text-ink">{pc(pauseSummary.contAcc)} <span class="text-xs text-faint">({pauseSummary.contN})</span></div>
					<div class="text-xs text-faint">median {secs(pauseSummary.contMed)}</div>
				</div>
				<div class="rounded-xl bg-sunken p-2.5">
					<div class="text-xs text-faint">paused cards</div>
					<div class="mt-1 text-base text-ink">{pc(pauseSummary.pausedAcc)} <span class="text-xs text-faint">({pauseSummary.pausedN} · {pc(pauseSummary.pausedN / pauseSummary.n)})</span></div>
					<div class="text-xs text-faint">active med {secs(pauseSummary.pausedMed)}</div>
				</div>
				<div class="rounded-xl bg-sunken p-2.5">
					<div class="text-xs text-faint">active vs paused</div>
					<div class="mt-1 text-base text-ink">{m1(pauseSummary.activeMin)} <span class="text-xs text-faint">/ {m1(pauseSummary.pausedMin)} away</span></div>
					<div class="text-xs text-faint">n={pauseSummary.n} timed cards</div>
				</div>
				<div class="rounded-xl bg-sunken p-2.5">
					<div class="text-xs text-faint">reading feedback</div>
					<div class="mt-1 text-base text-ink">{m1(pauseSummary.feedbackMin)}</div>
					<div class="text-xs text-faint">median {secs(pauseSummary.feedbackMed)} / card</div>
				</div>
			</div>
		{/if}
	</Panel>
			<Panel title="How are your answer times spread?" sub="A long tail on the right means words you have to dig for." method="share of answers per time bucket (seconds, log-spaced) — a long right tail = words you have to dig for">
		<div class="grid gap-4 sm:grid-cols-2">
			{#each hists as h (h.lang)}
				<Columns title={h.lang.toUpperCase()} items={h.items} color={vizColor(h.lang)} height={110} format={(v) => pc(v, 1)} labelEvery={2} />
			{/each}
		</div>
	</Panel>
			<Panel
		title="How many answers come within a given time?"
		sub="A curve further to the left means faster answers."
		method="what share of answers came within t seconds. Curve further left = faster. Compare the languages at a glance."
		guide={{
			why: 'Compares retrieval & typing fluency across languages across the entire speed distribution, not just medians.',
			read: 'Pick any time t on the log X-axis — the curve height is the % of answers faster than t. Gaps reveal script/typing overhead (e.g. Cyrillic).',
			action: 'Watch curves shift leftward over weeks as lexical access becomes automatic.'
		}}
	>
		<LineChart series={ecdf} kind="step" xScale="log" xDomain={[0.5, 120]} yDomain={[0, 1]} xFormat={s1} yFormat={(v) => pc(v)} xLabel="seconds (log)" band={false} />
	</Panel>
			<Panel title="Do weak memories take longer?" sub="Answer time by predicted chance of recall." method="median time of correct reviews by FSRS-predicted R before the question. Weak memories should take longer.">
			<LineChart series={latByR} kind="linepoints" xDomain={[0.3, 1]} xFormat={(v) => pc(v)} yFormat={s1} xLabel="predicted recall R" height={240} />
		</Panel>
			<Panel title="Does a word get faster within a session?" sub="Answer time on the first, second and later showing." method="does a word get faster on the 2nd, 3rd… showing within a session?">
			<LineChart series={byAttempt} kind="linepoints" xDomain={[0.8, 6.2]} xTicks={[1, 2, 3, 4, 5, 6]} xFormat={(v) => (v === 6 ? '6+' : String(v))} yFormat={s1} xLabel="attempt" height={220} />
		</Panel>
			<Panel title="When are you fastest?" sub="Median answer time by hour of the day." method="median response time by hour (your local time)">
			<LineChart series={byHour} kind="linepoints" xDomain={[0, 23]} xTicks={[0, 4, 8, 12, 16, 20]} xFormat={(v) => `${v}h`} yFormat={s1} xLabel="hour" height={220} />
		</Panel>
		</More>
	</div>
</WithLog>
