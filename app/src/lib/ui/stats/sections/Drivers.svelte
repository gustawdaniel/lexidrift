<script lang="ts">
	import type { Answer } from '#lib/stats/log.js';
	import { logistic, type Coef } from '#lib/stats/science.js';
	import { stats } from '#lib/stats/state.svelte.js';
	import Panel from '#lib/ui/stats/Panel.svelte';

	const answers = $derived(stats.answers);

	// ---------- 5. co naprawdę wpływa na przypomnienie: regresja logistyczna ----------
	// Wiersz = odpowiedź na słowo, które już było w FSRS (jest predykcja R). Zmienne naraz, więc efekty są oczyszczone.
	const regression = $derived.by(() => {
		const rows = [...answers].filter((a) => a.R !== null).sort((a, b) => a.t - b.t);
		if (rows.length < 80) return null;
		// pozycja w bloku nauki (przerwa > 20 min = nowy blok)
		const pos = new Map<Answer, number>();
		let prev = 0;
		let k = 0;
		for (const a of rows) {
			k = a.t - prev > 20 * 60_000 ? 0 : k + 1;
			prev = a.t;
			pos.set(a, k);
		}
		const count = (f: (a: Answer) => boolean) => rows.filter(f).length;
		const modes = ['chunk', 'produce', 'cloze'].filter((m) => count((a) => a.mode === m) >= 20 && count((a) => a.mode === 'recognize') >= 20);
		const baseLang = 'en';
		const langsIn = [...new Set(rows.map((a) => a.lang))].filter((l) => l !== baseLang && count((a) => a.lang === l) >= 20);
		const sources = (['relearn', 'drill'] as const).filter((src) => count((a) => a.source === src) >= 20);
		const hasHint = count((a) => a.hint > 0) >= 10;
		const lg = (x: number) => Math.log2(1 + x);
		const cols: { name: string; f: (a: Answer) => number }[] = [
			{ name: '(intercept)', f: () => 1 },
			{ name: 'FSRS prediction (logit R)', f: (a) => { const r = Math.min(0.98, Math.max(0.02, a.R!)); return Math.log(r / (1 - r)); } },
			...modes.map((m) => ({ name: `exercise: ${m} vs recognize`, f: (a: Answer) => (a.mode === m ? 1 : 0) })),
			...langsIn.map((l) => ({ name: `language: ${l} vs ${baseLang}`, f: (a: Answer) => (a.lang === l ? 1 : 0) })),
			...sources.map((src) => ({ name: `source: ${src} vs scheduled review`, f: (a: Answer) => (a.source === src ? 1 : 0) })),
			...(hasHint ? [{ name: 'used a hint', f: (a: Answer) => (a.hint > 0 ? 1 : 0) }] : []),
			{ name: 'fatigue: ×2 cards into the block', f: (a) => lg(pos.get(a) ?? 0) },
			{ name: 'attempt in session: ×2', f: (a) => Math.log2(Math.max(1, a.attempt ?? 1)) },
			{ name: 'in-session gap: ×2 cards', f: (a) => lg(a.gap ?? 0) },
			{ name: 'time of day (sin)', f: (a) => Math.sin((2 * Math.PI * new Date(a.t).getHours()) / 24) },
			{ name: 'time of day (cos)', f: (a) => Math.cos((2 * Math.PI * new Date(a.t).getHours()) / 24) }
		];
		const X = rows.map((a) => cols.map((c) => c.f(a)));
		const y = rows.map((a) => (a.ok ? 1 : 0));
		const fit = logistic(X, y, cols.map((c) => c.name));
		// pora dnia: amplituda i szczyt z (sin, cos)
		const bs = fit.coefs.find((c) => c.name.endsWith('(sin)'))!;
		const bc = fit.coefs.find((c) => c.name.endsWith('(cos)'))!;
		// efekt tylko w godzinach, w których faktycznie się uczysz (sinusoida poza danymi to ekstrapolacja)
		const hourN = new Map<number, number>();
		for (const a of rows) hourN.set(new Date(a.t).getHours(), (hourN.get(new Date(a.t).getHours()) ?? 0) + 1);
		const hours = [...hourN].filter(([, n]) => n >= 20).map(([h]) => h);
		const effect = (h: number) => bs.beta * Math.sin((2 * Math.PI * h) / 24) + bc.beta * Math.cos((2 * Math.PI * h) / 24);
		const bestH = hours.length ? hours.reduce((a, b) => (effect(b) > effect(a) ? b : a)) : 0;
		const worstH = hours.length ? hours.reduce((a, b) => (effect(b) < effect(a) ? b : a)) : 0;
		const amp = effect(bestH) - effect(worstH);
		const peak = bestH;
		const iS = cols.findIndex((c) => c.name.endsWith('(sin)'));
		const iC = cols.findIndex((c) => c.name.endsWith('(cos)'));
		// test łączny sin+cos (Wald, 2 st. swobody): χ² = bᵀ Σ⁻¹ b
		const a11 = fit.cov[iS][iS], a12 = fit.cov[iS][iC], a22 = fit.cov[iC][iC];
		const det = a11 * a22 - a12 * a12;
		const chi2 = det > 0 ? (a22 * bs.beta ** 2 - 2 * a12 * bs.beta * bc.beta + a11 * bc.beta ** 2) / det : 0;
		const pCirc = Math.exp(-chi2 / 2); // χ²(2): P(X > x) = e^{-x/2}
		return { fit, circadian: { amp, peak, worst: worstH, p: pCirc, hours: hours.length }, rows: rows.length };
	});
	const forest = $derived(regression ? regression.fit.coefs.filter((c) => c.name !== '(intercept)' && !c.name.startsWith('time of day')) : []);
	const OR_MIN = 0.1;
	const OR_MAX = 10;
	const orX = (v: number) => ((Math.log(Math.min(OR_MAX, Math.max(OR_MIN, v))) - Math.log(OR_MIN)) / (Math.log(OR_MAX) - Math.log(OR_MIN))) * 100;
	const pFmt = (p: number) => (p < 0.001 ? '<0.001' : p.toFixed(3));
	const sig = (c: Coef) => c.p < 0.05;

	const finding = $derived.by(() => {
		if (!regression) return null;
		const top = forest.filter((c) => sig(c) && !c.name.startsWith('FSRS')).sort((a, b) => Math.abs(Math.log(b.or)) - Math.abs(Math.log(a.or)))[0];
		return top ? `The strongest effect is “${top.name}”: it multiplies the odds of a correct answer by ${top.or.toFixed(2)} (95% CI ${top.lo.toFixed(2)}–${top.hi.toFixed(2)}).` : 'No factor has a clear effect of its own yet.';
	});
</script>

<Panel
			title="What really affects your recall?"
			sub="All factors tested together. Only bars that stay clear of 1 are real effects."
			method="logistic regression on every answer to a word already in FSRS — all factors at once, so each effect is adjusted for the others · odds ratio > 1 = helps recall · bars = 95% CI"
			finding={finding}
			guide={{
				why: 'Single charts (time of day, fatigue, exercise type…) are confounded: a bad hour may just be the hour you drill leeches at the end of a long session. A joint model separates the effects.',
				read: 'Each row: how the odds of a correct answer change with that factor, holding everything else fixed. A bar crossing 1 = no detectable effect. The FSRS row is the calibration slope: 1 means the scheduler ranks your words exactly right, < 1 overconfident, > 1 underconfident.',
				action: 'Act only on factors whose bar stays clear of 1. Big exercise effects mean the format, not your memory, drives errors.'
			}}
		>
			{#if regression}
				{@const f = regression.fit}
				<p class="mb-3 text-xs text-faint">n = {f.n} answers · AUC {f.auc.toFixed(3)} · McFadden R² {f.mcfadden.toFixed(3)} · ridge 0.5</p>
				<div class="space-y-1 text-xs tabular-nums">
					<div class="flex items-center gap-2 text-faint">
						<span class="w-56 shrink-0"></span>
						<div class="relative h-3 flex-1">
							{#each [0.1, 0.25, 0.5, 1, 2, 4, 10] as t (t)}
								<span class="absolute -translate-x-1/2" style="left:{orX(t)}%">{t}</span>
							{/each}
						</div>
						<span class="w-60 shrink-0"></span>
					</div>
					{#each forest as c (c.name)}
						<div class="flex items-center gap-2" title="β = {c.beta.toFixed(3)} ± {(1.96 * c.se).toFixed(3)}, p = {pFmt(c.p)}">
							<span class="w-56 shrink-0 truncate text-muted">{c.name}</span>
							<div class="relative h-4 flex-1 rounded-sm bg-sunken">
								<div class="absolute top-0 h-full w-px bg-line" style="left:{orX(1)}%"></div>
								<div class="absolute top-1/2 h-0.5 -translate-y-1/2 rounded" style="left:{orX(c.lo)}%;width:{Math.max(0.5, orX(c.hi) - orX(c.lo))}%;background:{sig(c) ? (c.or > 1 ? 'var(--viz-pos)' : 'var(--viz-neg)') : 'var(--viz-axis)'}"></div>
								<div class="absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-panel" style="left:{orX(c.or)}%;background:{sig(c) ? (c.or > 1 ? 'var(--viz-pos)' : 'var(--viz-neg)') : 'var(--viz-axis)'}"></div>
							</div>
							<span class="w-60 shrink-0 whitespace-nowrap {sig(c) ? 'text-ink' : 'text-faint'}">OR {c.or.toFixed(2)} [{c.lo.toFixed(2)}–{c.hi.toFixed(2)}] p {pFmt(c.p)}</span>
						</div>
					{/each}
					<div class="flex items-center gap-2 pt-1">
						<span class="w-56 shrink-0 text-muted">time of day (sin+cos, joint)</span>
						<span class="{regression.circadian.p < 0.05 ? 'text-ink' : 'text-faint'}">
							best {regression.circadian.peak}:00 vs worst {regression.circadian.worst}:00 (among {regression.circadian.hours} hours you study, ≥20 answers) · odds ×{Math.exp(regression.circadian.amp).toFixed(2)} · joint Wald p {pFmt(regression.circadian.p)}{regression.circadian.p >= 0.05 ? ' — no detectable daily rhythm once other factors are controlled' : ''}
						</span>
					</div>
				</div>
			{:else}
				<p class="py-6 text-center text-sm text-faint">Needs at least 80 answers on words already in FSRS.</p>
			{/if}
		</Panel>
