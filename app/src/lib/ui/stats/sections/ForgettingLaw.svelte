<script lang="ts">
	import { type Lang } from '#lib/langs.js';
	import { num, pc, wilson } from '#lib/stats/log.js';
	import { decayRows, estimateDecay, fitDecay, fitR, fsrsR, type DecayRow, type Fit } from '#lib/stats/science.js';
	import { stats } from '#lib/stats/state.svelte.js';
	import Panel from '#lib/ui/stats/Panel.svelte';
	import LineChart, { type Series } from '#lib/ui/viz/LineChart.svelte';

	// Osobiste prawo zapominania: dopasowanie największej wiarygodności względem FSRS
	const answers = $derived(stats.answers);
	const langs = $derived(stats.activeLangs.filter((l) => answers.some((a) => a.lang === l)));
	const flag = (l: string) => l.toUpperCase();

	// ---------- 1. prawo zapominania ----------
	const allDecay = $derived(decayRows(answers));
	// wykładnik krzywej odczytany z przewidywań zapisanych przy odpowiedziach (FSRS-6: ~0.15, FSRS-4.5/5: 0.5)
	const decay = $derived(
		estimateDecay(answers.filter((a) => a.committed && a.R !== null && a.S && a.elapsed).map((a) => ({ R: a.R!, t: a.elapsed!, S: a.S! })))
	);
	const fitAll = $derived(fitDecay(allDecay, decay));
	const fitRows = $derived([
		...langs.map((l) => ({ key: l, label: flag(l), fit: fitDecay(decayRows(answers.filter((a) => a.lang === l)), decay) })),
		...[...new Set(answers.map((a) => a.mode))]
			.sort()
			.map((m) => ({ key: `mode:${m}`, label: m, fit: fitDecay(decayRows(answers.filter((a) => a.mode === m)), decay) }))
	]);

	// istotność względem FSRS (k=1, ε=0): 2 parametry → próg ΔLL > 3.0 (χ² 5.99 / 2)
	const significant = (f: Fit) => (f.llGain ?? 0) > 3;
	const kIdentified = (f: Fit) => f.k !== null && f.lo !== null && f.hi !== null && f.hi / f.lo < 20 && f.lo > 0.051 && f.hi < 7.9;
	const kReal = (f: Fit) => f.hi !== null && f.lo !== null && (f.hi < 1 || f.lo > 1);
	const epsReal = (f: Fit) => (f.epsLo ?? 0) > 0;
	function verdict(f: Fit): { text: string; cls: string } {
		if (f.k === null) return { text: 'too few reviews', cls: 'text-faint' };
		if (!significant(f)) return { text: 'consistent with FSRS', cls: 'text-muted' };
		const parts: string[] = [];
		if (kReal(f)) parts.push(f.k < 1 ? `decays ${num(1 / f.k, 1)}× faster` : `holds ${num(f.k, 1)}× longer`);
		if (epsReal(f)) parts.push(`${pc(f.eps)} time-independent misses`);
		if (!parts.length) parts.push('differs, cause unclear');
		return { text: parts.join(' · '), cls: kReal(f) && f.k < 1 ? 'text-bad' : 'text-warn' };
	}

	// wykres: obserwowane przypomnienie vs t/S (log-kosze) + krzywa FSRS (k=1) i Twoja (k̂)
	const RATIO_EDGES = [0.03, 0.1, 0.3, 0.6, 1, 2, 4, 10, 40];
	const curveSeries = $derived.by((): Series[] => {
		if (fitAll.k === null) return [];
		const bins = RATIO_EDGES.slice(0, -1).map((lo, i) => ({ lo, hi: RATIO_EDGES[i + 1], rows: [] as DecayRow[] }));
		for (const r of allDecay) {
			const x = r.t / r.S;
			const b = bins.find((b) => x >= b.lo && x < b.hi);
			if (b) b.rows.push(r);
		}
		const obs = bins
			.filter((b) => b.rows.length >= 5)
			.map((b) => {
				const ok = b.rows.filter((r) => r.ok).length;
				const ci = wilson(ok, b.rows.length);
				const x = Math.exp(b.rows.reduce((s, r) => s + Math.log(Math.max(1e-3, r.t / r.S)), 0) / b.rows.length);
				return { x, y: ok / b.rows.length, lo: ci?.[0] ?? null, hi: ci?.[1] ?? null, note: `n=${b.rows.length}` };
			});
		const xs = Array.from({ length: 60 }, (_, i) => Math.exp(Math.log(0.03) + (i / 59) * (Math.log(40) - Math.log(0.03))));
		return [
			{ key: 'fsrs', label: 'FSRS model', color: 'var(--viz-axis)', dashed: true, markers: false, points: xs.map((x) => ({ x, y: fsrsR(x, 1, decay) })) },
			{ key: 'you', label: `your fit (k ${num(fitAll.k, 2)}, ε ${pc(fitAll.eps)})`, color: 'var(--viz-neg)', markers: false, points: xs.map((x) => ({ x, y: fitR(fitAll, x, 1, decay) })) },
			{ key: 'obs', label: 'observed (95% CI)', color: 'var(--viz-pos)', line: false, points: obs }
		];
	});

	const finding = $derived.by(() => {
		const f = fitAll;
		if (f.k === null) return 'Not enough reviews yet.';
		if (!significant(f)) return `Your memory behaves as the model predicts (n = ${f.n}).`;
		const parts: string[] = [];
		if (kReal(f)) parts.push(f.k < 1 ? `you forget ${num(1 / f.k, 1)}× faster than the model assumes` : `you remember ${num(f.k, 1)}× longer than the model assumes`);
		if (epsReal(f)) parts.push(`about ${pc(f.eps)} of reviews fail whatever the interval, which points to mix-ups or unclear exercises rather than forgetting`);
		if (!parts.length) return `Your memory differs from the model, but the cause is not clear yet (n = ${f.n}).`;
		const text = parts.join(', and ');
		return `${text[0].toUpperCase()}${text.slice(1)} (n = ${f.n}).`;
	});
</script>

<Panel
			title="How fast do you forget compared with the model?"
			sub="Your recall against the scheduler’s forgetting curve, with 95% intervals."
			method="two-parameter maximum-likelihood fit to every first-try review: R(t) = (1 − ε)·(1 + f·t / (k·S))^−d · k = speed of forgetting vs FSRS, ε = misses that happen at any interval · FSRS = k 1, ε 0"
			finding={finding}
			guide={{
				why: 'FSRS uses population-default parameters. This measures how YOUR memory actually decays relative to that model, per language and per exercise type.',
				read: 'k < 1 = memories fade faster than planned; ε > 0 = a floor of misses that no interval fixes (interference, ambiguous gaps, attention). CIs are profile-likelihood 95% intervals; with few long intervals k and ε trade off, so CIs widen.',
				action: 'Low k → optimise FSRS parameters / raise desired retention. High ε → fix exercises and contrast confused words (see error anatomy & network) — shorter intervals will not help.'
			}}
		>
			<LineChart
				series={curveSeries}
				kind="linepoints"
				xScale="log"
				xDomain={[0.03, 40]}
				xTicks={[0.03, 0.1, 0.3, 1, 3, 10, 40]}
				yDomain={[0, 1]}
				xFormat={(v) => `${v}`}
				yFormat={(v) => pc(v)}
				xLabel="elapsed time / stability (t / S, log)"
				yLabel="recall probability"
				ref={{ type: 'y', value: 0.9, label: '90% target' }}
				height={270}
				empty="needs ≥15 first-try reviews with a prediction"
			/>
			<div class="mt-4 table-scroll">
				<table class="data-table">
					<thead>
						<tr>
							<th>group</th>
							<th>n</th>
							<th>k̂</th>
							<th>95% CI</th>
							<th title="share of reviews failed regardless of the interval">ε̂</th>
							<th>ε 95% CI</th>
							<th title="predicted recall at the moment FSRS schedules the review (target 90%)">R at due</th>
							<th title="Brier score: FSRS → your fit (lower is better)">Brier</th>
							<th>verdict</th>
						</tr>
					</thead>
					<tbody>
						{#each [{ key: 'all', label: 'all', fit: fitAll }, ...fitRows] as r (r.key)}
							{@const v = verdict(r.fit)}
							<tr class="{r.key === 'all' ? 'font-medium' : ''}">
								<td>{r.label}</td>
								<td>{r.fit.n}</td>
								<td title={r.fit.k !== null && !kIdentified(r.fit) ? 'not identifiable yet: too few long intervals to separate decay speed from time-independent misses' : undefined}>{r.fit.k === null ? '—' : kIdentified(r.fit) ? num(r.fit.k, 2) : 'n/i'}</td>
								<td class="text-faint">{r.fit.k === null || !kIdentified(r.fit) ? '—' : `${num(r.fit.lo, 2)}–${num(r.fit.hi, 2)}`}</td>
								<td>{pc(r.fit.eps)}</td>
								<td class="text-faint">{r.fit.k === null ? '—' : `${pc(r.fit.epsLo)}–${pc(r.fit.epsHi)}`}</td>
								<td>{r.fit.k === null ? '—' : pc(fitR(r.fit, 1, 1, decay))}</td>
								<td class="text-faint">{r.fit.k === null ? '—' : `${num(r.fit.brierFsrs, 3)} → ${num(r.fit.brierFit, 3)}`}</td>
								<td class="{v.cls}">{v.text}</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
			<p class="mt-2 text-xs text-faint">curve exponent d = {num(decay, 3)} (read from the scheduler's own predictions) · n/i = not identifiable yet: too few long intervals to separate decay speed (k) from time-independent misses (ε)</p>
		</Panel>
