<script lang="ts">
	import { LANG_FLAG, wordUrl, type Lang } from '#lib/langs.js';
	import { days, groupBy, num, pc, wilson, type Answer, type ErrorClass } from '#lib/stats/log.js';
	import { confusionEdges, decayRows, estimateDecay, fitDecay, fitR, forceLayout, fsrsR, type DecayRow, type Fit } from '#lib/stats/science.js';
	import { stats, vizColor } from '#lib/stats/state.svelte.js';
	import Panel from '#lib/ui/stats/Panel.svelte';
	import LineChart, { type Series } from '#lib/ui/viz/LineChart.svelte';
	import StackedBars, { type StackItem, type StackSegment } from '#lib/ui/viz/StackedBars.svelte';
	import ScatterPlot, { type ScatterPoint } from '#lib/ui/viz/ScatterPlot.svelte';

	// Memory science: osobiste prawo zapominania (MLE względem FSRS), anatomia błędów, sieć pomyłek, pochłaniacze czasu.
	const CAP_MS = 120_000;
	const answers = $derived(stats.answers);
	const words = $derived(stats.log?.words ?? []);
	const langs = $derived(stats.activeLangs.filter((l) => answers.some((a) => a.lang === l)));
	const flag = (l: string) => `${LANG_FLAG[l as Lang] ?? ''} ${l}`;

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
	// ---------- 2. anatomia błędów ----------
	const ERR: { key: ErrorClass; label: string; color: string }[] = [
		{ key: 'typo', label: 'near miss / typo', color: 'var(--stage-mature)' },
		{ key: 'form', label: 'wrong form / ending', color: 'var(--stage-growing)' },
		{ key: 'confusion', label: 'confused with another word', color: 'var(--stage-fragile)' },
		{ key: 'other', label: 'different word', color: 'var(--stage-strong)' },
		{ key: 'meaning', label: 'wrong meaning (recognize)', color: 'var(--effort-drill)' },
		{ key: 'blank', label: 'blank', color: 'var(--viz-axis)' }
	];
	const errSegments: StackSegment[] = ERR.map((e) => ({ key: e.key, label: e.label, color: e.color }));
	const wrong = $derived(answers.filter((a) => !a.ok && a.err));
	const unclassified = $derived(answers.filter((a) => !a.ok && !a.err).length);
	function errItem(label: string, rows: Answer[]): StackItem {
		const values: Record<string, number> = Object.fromEntries(ERR.map((e) => [e.key, 0]));
		for (const r of rows) values[r.err!]++;
		return { label, values, note: `n=${rows.length}` };
	}
	const errByLang = $derived(langs.map((l) => errItem(flag(l), wrong.filter((a) => a.lang === l))).filter((i) => Object.values(i.values).some(Boolean)));
	const errByMode = $derived(
		[...groupBy(wrong, (a) => a.mode)].sort((a, b) => b[1].length - a[1].length).map(([m, rows]) => errItem(m, rows))
	);
	const errShare = $derived(Object.fromEntries(ERR.map((e) => [e.key, wrong.length ? wrong.filter((a) => a.err === e.key).length / wrong.length : 0])));

	// ---------- 3. sieć pomyłek ----------
	const W = 720;
	const H = 380;
	const edges = $derived(confusionEdges(answers).slice(0, 40));
	const graph = $derived.by(() => {
		const nodes = [...new Set(edges.flatMap((e) => [e.a, e.b]))];
		const pos = forceLayout(nodes, edges, W / H);
		return { pos, byId: new Map(pos.map((p) => [p.id, p])) };
	});
	const maxEdge = $derived(Math.max(1, ...edges.map((e) => e.n)));
	let hoverNode = $state<number | null>(null);

	// ---------- 4. pochłaniacze czasu ----------
	const cardByWi = $derived(new Map((stats.log?.cards ?? []).map((c) => [c.wi, c])));
	const sinkRows = $derived.by(() => {
		const m = new Map<number, { wi: number; ms: number; n: number; wrong: number }>();
		for (const a of answers) {
			const r = m.get(a.wi) ?? { wi: a.wi, ms: 0, n: 0, wrong: 0 };
			r.ms += Math.min(a.ms ?? 0, CAP_MS);
			r.n++;
			if (!a.ok) r.wrong++;
			m.set(a.wi, r);
		}
		return [...m.values()]
			.map((r) => ({ ...r, min: r.ms / 60_000, card: cardByWi.get(r.wi), w: words[r.wi] }))
			.filter((r) => r.w && r.card && r.card.S > 0)
			.sort((a, b) => b.min - a.min);
	});
	const totalMin = $derived(sinkRows.reduce((s, r) => s + r.min, 0));
	const medianMin = $derived(sinkRows.length ? [...sinkRows].sort((a, b) => a.min - b.min)[Math.floor(sinkRows.length / 2)].min : 0);
	const sinkPoints = $derived<ScatterPoint[]>(
		sinkRows.map((r) => ({
			id: String(r.wi),
			x: Math.min(60, Math.max(0.05, r.card!.S)),
			y: r.min,
			r: 3 + Math.min(6, Math.sqrt(r.n)),
			color: vizColor(r.w.lang),
			ring: r.min > 3 * medianMin && r.card!.S < 3 ? 'var(--viz-neg)' : undefined,
			label: `${LANG_FLAG[r.w.lang]} ${r.w.word}`,
			detail: `${num(r.min, 1)} min · ${r.n} answers · ${r.wrong} wrong · S ${days(r.card!.S)}`,
			href: wordUrl(r.w.lang, r.w.word)
		}))
	);
	const sinkMax = $derived(Math.max(5, Math.ceil((sinkRows[0]?.min ?? 5) / 5) * 5));
	const top10Share = $derived(totalMin ? sinkRows.slice(0, 10).reduce((s, r) => s + r.min, 0) / totalMin : 0);

	// ---------- kluczowe wnioski ----------
	const insights = $derived.by(() => {
		const out: { tag: string; text: string; tone: string }[] = [];
		const v = verdict(fitAll);
		if (fitAll.k !== null) {
			const f = fitAll;
			const decayTxt = kReal(f)
				? `time-based forgetting is ${f.k! < 1 ? num(1 / f.k!, 1) + '× faster' : num(f.k, 1) + '× slower'} than FSRS assumes (k ${num(f.k, 2)}, CI ${num(f.lo, 2)}–${num(f.hi, 2)})`
				: `time-based forgetting is compatible with FSRS (k ${num(f.k, 2)}, CI ${num(f.lo, 2)}–${num(f.hi, 2)})`;
			const epsTxt = epsReal(f)
				? `, but ~${pc(f.eps)} of reviews fail regardless of the interval (ε CI ${pc(f.epsLo)}–${pc(f.epsHi)}) — interference / ambiguous exercises, not forgetting`
				: '';
			out.push({ tag: 'memory law', tone: significant(f) ? 'warn' : 'info', text: `${v.text === 'consistent with FSRS' ? 'Your memory behaves as FSRS predicts' : 'Two-factor fit'}: ${decayTxt}${epsTxt} (n = ${f.n}).` });
		}
		const worst = fitRows.filter((r) => r.fit.k !== null && significant(r.fit) && (kReal(r.fit) || epsReal(r.fit))).sort((a, b) => fitR(a.fit, 1, 1, decay) - fitR(b.fit, 1, 1, decay))[0];
		if (worst) out.push({ tag: 'weakest link', tone: 'warn', text: `${worst.label}: at the planned interval you recall ~${pc(fitR(worst.fit, 1, 1, decay))} instead of 90% (${verdict(worst.fit).text}).` });
		if (wrong.length >= 10) {
			const top = [...ERR].sort((a, b) => errShare[b.key] - errShare[a.key])[0];
			out.push({ tag: 'error anatomy', tone: 'info', text: `${pc(errShare[top.key])} of your mistakes are “${top.label}” (n = ${wrong.length}). ${errShare.typo > 0.2 ? 'Many are near-misses — knowledge is there, precision is not.' : ''}` });
		}
		if (edges[0]) {
			const a = words[edges[0].a];
			const b = words[edges[0].b];
			out.push({ tag: 'interference', tone: 'warn', text: `Strongest confusion: ${LANG_FLAG[a.lang]} ${a.word} ↔ ${b.word} (${edges[0].n}×). Interference between similar words is a classic retrieval failure — contrast them side by side.` });
		}
		if (sinkRows.length >= 10) {
			const s = sinkRows[0];
			out.push({ tag: 'time sink', tone: 'warn', text: `10 words (${pc(sinkRows.length ? 10 / sinkRows.length : 0)} of vocabulary) took ${pc(top10Share)} of your time. #1: ${LANG_FLAG[s.w.lang]} ${s.w.word} — ${num(s.min, 0)} min, still S = ${days(s.card!.S)}.` });
		}
		return out;
	});
	const TONE: Record<string, string> = {
		ok: 'bg-ok-soft text-ok',
		warn: 'bg-warn-soft text-warn',
		bad: 'bg-bad-soft text-bad',
		info: 'bg-accent-soft text-accent-ink'
	};
</script>

<svelte:head><title>Memory science · stats · lexidrift</title></svelte:head>

{#if !stats.log}
	<div class="h-80 animate-pulse rounded-xl border border-line bg-panel"></div>
{:else}
	<div class="space-y-4">
		<section class="rounded-xl border border-line bg-panel p-4">
			<p class="label-caps mb-2">key findings</p>
			{#if insights.length}
				<ul class="space-y-2 text-sm">
					{#each insights as i (i.tag)}
						<li class="flex items-start gap-2">
							<span class="mt-0.5 shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] uppercase {TONE[i.tone]}">{i.tag}</span>
							<span>{i.text}</span>
						</li>
					{/each}
				</ul>
			{:else}
				<p class="text-sm text-faint">Not enough reviews yet — come back after a few days of study.</p>
			{/if}
		</section>

		<Panel
			title="your personal forgetting law"
			hint="two-parameter maximum-likelihood fit to every first-try review: R(t) = (1 − ε)·(1 + f·t / (k·S))^−d · k = speed of forgetting vs FSRS, ε = misses that happen at any interval · FSRS = k 1, ε 0"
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
				<table class="w-full font-mono text-[12px]">
					<thead class="text-left text-faint">
						<tr>
							<th class="py-1 pr-3 font-normal">group</th>
							<th class="py-1 pr-3 text-right font-normal">n</th>
							<th class="py-1 pr-3 text-right font-normal">k̂</th>
							<th class="py-1 pr-3 text-right font-normal">95% CI</th>
							<th class="py-1 pr-3 text-right font-normal" title="share of reviews failed regardless of the interval">ε̂</th>
							<th class="py-1 pr-3 text-right font-normal">ε 95% CI</th>
							<th class="py-1 pr-3 text-right font-normal" title="predicted recall at the moment FSRS schedules the review (target 90%)">R at due</th>
							<th class="py-1 pr-3 text-right font-normal" title="Brier score: FSRS → your fit (lower is better)">Brier</th>
							<th class="py-1 font-normal">verdict</th>
						</tr>
					</thead>
					<tbody>
						{#each [{ key: 'all', label: 'all', fit: fitAll }, ...fitRows] as r (r.key)}
							{@const v = verdict(r.fit)}
							<tr class="border-t border-line-soft {r.key === 'all' ? 'font-medium' : ''}">
								<td class="py-1 pr-3">{r.label}</td>
								<td class="py-1 pr-3 text-right">{r.fit.n}</td>
								<td class="py-1 pr-3 text-right" title={r.fit.k !== null && !kIdentified(r.fit) ? 'not identifiable yet: too few long intervals to separate decay speed from time-independent misses' : undefined}>{r.fit.k === null ? '—' : kIdentified(r.fit) ? num(r.fit.k, 2) : 'n/i'}</td>
								<td class="py-1 pr-3 text-right text-faint">{r.fit.k === null || !kIdentified(r.fit) ? '—' : `${num(r.fit.lo, 2)}–${num(r.fit.hi, 2)}`}</td>
								<td class="py-1 pr-3 text-right">{pc(r.fit.eps)}</td>
								<td class="py-1 pr-3 text-right text-faint">{r.fit.k === null ? '—' : `${pc(r.fit.epsLo)}–${pc(r.fit.epsHi)}`}</td>
								<td class="py-1 pr-3 text-right">{r.fit.k === null ? '—' : pc(fitR(r.fit, 1, 1, decay))}</td>
								<td class="py-1 pr-3 text-right text-faint">{r.fit.k === null ? '—' : `${num(r.fit.brierFsrs, 3)} → ${num(r.fit.brierFit, 3)}`}</td>
								<td class="py-1 {v.cls}">{v.text}</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
			<p class="mt-2 font-mono text-[10px] text-faint">curve exponent d = {num(decay, 3)} (read from the scheduler's own predictions) · n/i = not identifiable yet: too few long intervals to separate decay speed (k) from time-independent misses (ε)</p>
		</Panel>

		<Panel
			title="error anatomy"
			hint="every wrong answer classified: near miss, wrong form/ending, confusion with another word you learn, a different word, wrong meaning, blank"
			guide={{
				why: 'Different errors need different fixes: a typo is precision, a wrong ending is grammar, a confusion is interference between two memories.',
				read: 'Bars are 100% of wrong answers per language / exercise type; hover a segment for counts.',
				action: 'Lots of “wrong form” → drill the paradigm (der/den/dem). Lots of “confused” → study the pair together (see the network below).'
			}}
		>
			<StackedBars items={errByLang} segments={errSegments} orientation="horizontal" normalized={true} format={(v) => String(Math.round(v))} empty="no classified mistakes yet" />
			<p class="mt-4 mb-2 font-mono text-[11px] text-faint">by exercise type</p>
			<StackedBars items={errByMode} segments={errSegments} orientation="horizontal" normalized={true} format={(v) => String(Math.round(v))} empty="no classified mistakes yet" />
			{#if unclassified}<p class="mt-2 font-mono text-[10px] text-faint">{unclassified} older wrong answers have no stored text and are not classified</p>{/if}
		</Panel>

		<Panel
			title="interference network"
			hint="words you typed instead of each other · edge thickness = how often · node size = total confusions"
			guide={{
				why: 'Proactive/retroactive interference: similar words compete during recall. Clusters reveal which groups of words your memory has not separated yet.',
				read: 'Each edge joins two words where you answered one while the other was expected. Hover a word to highlight its links.',
				action: 'Take the thickest edges and learn the pair contrastively — one sentence for each, side by side.'
			}}
		>
			{#if edges.length}
				<svg viewBox="0 0 {W} {H}" class="h-auto w-full" role="img" aria-label="Network of confused words">
					{#each edges as e (`${e.a}:${e.b}`)}
						{@const p = graph.byId.get(e.a)!}
						{@const q = graph.byId.get(e.b)!}
						{@const lit = hoverNode === null || hoverNode === e.a || hoverNode === e.b}
						<line
							x1={p.x * W}
							y1={p.y * H}
							x2={q.x * W}
							y2={q.y * H}
							stroke="var(--viz-neg)"
							stroke-width={1 + (4 * e.n) / maxEdge}
							stroke-linecap="round"
							opacity={lit ? 0.55 : 0.08}
						>
							<title>{words[e.a]?.word} ↔ {words[e.b]?.word}: {e.n}×</title>
						</line>
					{/each}
					{#each graph.pos as n (n.id)}
						{@const w = words[n.id]}
						{@const lit = hoverNode === null || hoverNode === n.id || edges.some((e) => (e.a === n.id && e.b === hoverNode) || (e.b === n.id && e.a === hoverNode))}
						<!-- svelte-ignore a11y_no_static_element_interactions -->
						<g
							transform="translate({n.x * W},{n.y * H})"
							opacity={lit ? 1 : 0.25}
							onmouseenter={() => (hoverNode = n.id)}
							onmouseleave={() => (hoverNode = null)}
							class="cursor-default"
						>
							<circle r={5 + Math.min(10, Math.sqrt(n.deg) * 2.5)} fill={vizColor(w?.lang ?? 'en')} stroke="var(--panel)" stroke-width="2" />
							<text y={-(9 + Math.min(10, Math.sqrt(n.deg) * 2.5))} text-anchor="middle" class="fill-ink font-mono text-[11px]">{w?.word}</text>
						</g>
					{/each}
				</svg>
				<div class="mt-3 flex flex-wrap gap-1.5 font-mono text-[11px]">
					{#each edges.slice(0, 12) as e (`${e.a}:${e.b}`)}
						<span class="rounded border border-line px-1.5 py-0.5 text-muted">{LANG_FLAG[words[e.a].lang]} {words[e.a].word} ↔ {words[e.b].word} · {e.n}×</span>
					{/each}
				</div>
			{:else}
				<p class="py-6 text-center text-sm text-faint">No confusions detected yet — the network appears once you type one learned word in place of another.</p>
			{/if}
		</Panel>

		<Panel
			title="time sinks · effort vs memory gained"
			hint="each dot = one word · x = current stability S (log) · y = minutes spent answering it · red ring = >3× median time but still S < 3d"
			guide={{
				why: 'Spaced repetition promises effort proportional to difficulty — this shows where your minutes actually went and whether they bought durable memory.',
				read: `Top-left = expensive and still fragile (time sinks). Bottom-right = cheap and solid. The top 10 words used ${pc(top10Share)} of all study time.`,
				action: 'Ringed words need a different strategy (mnemonic, contrastive pair, report a broken exercise) — more repetitions of the same kind are not working.'
			}}
		>
			<ScatterPlot
				points={sinkPoints}
				xScale="log"
				xDomain={[0.05, 60]}
				yDomain={[0, sinkMax]}
				yTicks={[0, sinkMax / 4, sinkMax / 2, (3 * sinkMax) / 4, sinkMax]}
				xRef={3}
				yRef={Math.max(1, medianMin * 3)}
				quadrants={{ tl: 'TIME SINKS', tr: 'HARD-WON', bl: 'FRESH', br: 'EFFICIENT' }}
				yFormat={(v) => `${Math.round(v)}m`}
				xLabel="stability S now (log)"
				yLabel="minutes spent"
				height={280}
				empty="not enough answers yet"
				legend="tap or hover any word · red ring = >3× median time and still S < 3d · dot size = answers"
			/>
			<div class="mt-4 table-scroll">
				<table class="w-full font-mono text-[12px]">
					<thead class="text-left text-faint">
						<tr>
							<th class="py-1 pr-3 font-normal">word</th>
							<th class="py-1 pr-3 text-right font-normal">minutes</th>
							<th class="py-1 pr-3 text-right font-normal">share</th>
							<th class="py-1 pr-3 text-right font-normal">answers</th>
							<th class="py-1 pr-3 text-right font-normal">wrong</th>
							<th class="py-1 pr-3 text-right font-normal">S now</th>
							<th class="py-1 text-right font-normal" title="days of stability bought per minute">S / min</th>
						</tr>
					</thead>
					<tbody>
						{#each sinkRows.slice(0, 10) as r (r.wi)}
							<tr class="border-t border-line-soft">
								<td class="py-1 pr-3"><a class="hover:text-accent-ink" href={wordUrl(r.w.lang, r.w.word)} target="_blank" rel="noopener">{LANG_FLAG[r.w.lang]} {r.w.word}</a></td>
								<td class="py-1 pr-3 text-right">{num(r.min, 1)}</td>
								<td class="py-1 pr-3 text-right text-faint">{pc(totalMin ? r.min / totalMin : 0, 1)}</td>
								<td class="py-1 pr-3 text-right">{r.n}</td>
								<td class="py-1 pr-3 text-right">{r.wrong}</td>
								<td class="py-1 pr-3 text-right">{days(r.card!.S)}</td>
								<td class="py-1 text-right">{num(r.card!.S / Math.max(0.1, r.min), 2)}</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		</Panel>
	</div>
{/if}
