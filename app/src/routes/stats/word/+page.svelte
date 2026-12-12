<script lang="ts">
	import { page } from '$app/state';
	import { LANG_FLAG, statsWordUrl, wordUrl, type Lang } from '#lib/langs.js';
	import { days, median, pc, secs, wilson, type Answer } from '#lib/stats/log.js';
	import { stats } from '#lib/stats/state.svelte.js';
	import { decayRows, estimateDecay, fitDecay, fsrsR, wordStability } from '#lib/stats/science.js';
	import { stabilityColor } from '#lib/stats/colormap.js';
	import Panel from '#lib/ui/stats/Panel.svelte';
	import LineChart, { type Series } from '#lib/ui/viz/LineChart.svelte';

	// Jedno słowo pod mikroskopem: każda odpowiedź, krzywa pamięci odtworzona z FSRS, jak bardzo to słowo
	// odstaje od przewidywań (Bayes ze ściąganiem do FSRS), z czym je mylisz, ile czasu i w jakich ćwiczeniach.
	const DAY = 86_400_000;
	const lang = $derived(page.url.searchParams.get('lang') ?? '');
	const word = $derived(page.url.searchParams.get('w') ?? '');

	const log = $derived(stats.log);
	const wi = $derived(log ? log.words.findIndex((w) => w.word === word && w.lang === lang) : -1);
	const answers = $derived(log && wi >= 0 ? log.answers.filter((a) => a.wi === wi).sort((a, b) => a.t - b.t) : []);
	const card = $derived(log?.cards.find((c) => c.wi === wi) ?? null);
	const rank = $derived(wi >= 0 ? log!.words[wi].rank : null);

	// globalne parametry pamięci (wszystkie słowa): wykładnik d, Twoje k i ε
	const decay = $derived(log ? estimateDecay(log.answers.filter((a) => a.R !== null && a.elapsed !== null && a.S !== null).map((a) => ({ R: a.R!, t: a.elapsed!, S: a.S! }))) : 0.5);
	const globalFit = $derived(log ? fitDecay(decayRows(log.answers), decay) : null);
	const eps = $derived(globalFit?.eps ?? 0);

	const rows = $derived(decayRows(answers));
	const kw = $derived(wordStability(rows, decay, eps));

	// percentyl: ten sam model dla wszystkich słów z ≥ 3 zaplanowanymi powtórkami
	const percentile = $derived.by(() => {
		if (!log || rows.length < 3) return null;
		const by = new Map<number, Answer[]>();
		for (const a of log.answers) {
			if (!by.has(a.wi)) by.set(a.wi, []);
			by.get(a.wi)!.push(a);
		}
		const ks: number[] = [];
		for (const list of by.values()) {
			const r = decayRows(list);
			if (r.length >= 3) ks.push(wordStability(r, decay, eps).median);
		}
		if (ks.length < 5) return null;
		return { below: ks.filter((k) => k < kw.median).length / ks.length, n: ks.length };
	});

	// ---- krzywa pamięci: piła FSRS między zapisanymi powtórkami, plus projekcja 30 dni ----
	const committed = $derived(answers.filter((a) => a.committed && a.Sa !== null && a.Sa > 0));
	const trajectory = $derived.by((): Series[] => {
		if (!committed.length) return [];
		const fsrs: { x: number; y: number }[] = [];
		const mine: { x: number; y: number }[] = [];
		const k = kw.median;
		const end = Math.max(Date.now(), committed[committed.length - 1].t) + 30 * DAY;
		committed.forEach((e, i) => {
			const until = i + 1 < committed.length ? committed[i + 1].t : end;
			fsrs.push({ x: e.t, y: 1 });
			mine.push({ x: e.t, y: 1 - eps });
			const span = (until - e.t) / DAY;
			for (let j = 1; j <= 40; j++) {
				const t = span * (j / 40) ** 2; // gęściej przy starcie, gdzie krzywa spada najszybciej
				fsrs.push({ x: e.t + t * DAY, y: fsrsR(t, e.Sa!, decay) });
				mine.push({ x: e.t + t * DAY, y: (1 - eps) * fsrsR(t, k * e.Sa!, decay) });
			}
		});
		const dot = (ok: boolean) => answers.filter((a) => a.ok === ok).map((a) => ({ x: a.t, y: ok ? 1 : 0, note: `${a.mode} · ${a.source}${a.R !== null ? ` · R ${pc(a.R)}` : ''}` }));
		return [
			{ key: 'fsrs', label: 'FSRS prediction', color: 'var(--viz-mid)', markers: false, points: fsrs },
			{ key: 'mine', label: 'this word (k_w, ε)', color: 'var(--viz-pos)', markers: false, dashed: true, points: mine },
			{ key: 'ok', label: 'recalled', color: 'var(--stage-mature)', line: false, points: dot(true) },
			{ key: 'no', label: 'failed', color: 'var(--stage-fragile)', line: false, points: dot(false) }
		];
	});

	// ---- drabina stabilności: log10(S) po każdej zapisanej powtórce ----
	const ladder = $derived.by((): Series[] =>
		committed.length
			? [{ key: 'S', label: 'stability S', color: 'var(--viz-pos)', points: committed.map((a) => ({ x: a.t, y: Math.log10(a.Sa!), note: `${a.ok ? 'recalled' : 'failed'} · rating ${a.rating ?? '—'}` })) }]
			: []
	);
	// oś log: zakres z danych (z marginesem), podziałka tylko w zakresie
	const sDomain = $derived.by((): [number, number] => {
		const v = committed.map((a) => Math.log10(a.Sa!));
		return v.length ? [Math.min(-1.5, Math.min(...v) - 0.2), Math.max(1, Math.max(...v) + 0.2)] : [-1.5, 1];
	});
	const S_TICKS = $derived([1 / 24, 1, 7, 30, 180, 365, 1825].map((s) => Math.log10(s)).filter((v) => v >= sDomain[0] && v <= sDomain[1]));

	// ---- rozkład a posteriori k_w (gęstość na osi log) ----
	const kSeries = $derived.by((): Series[] => {
		const g = kw.grid;
		const step = Math.log(g[1].k) - Math.log(g[0].k);
		return [{ key: 'post', label: 'posterior of k_w', color: 'var(--viz-pos)', markers: false, points: g.map((x) => ({ x: x.k, y: x.w / step })) }];
	});

	// ---- czas odpowiedzi ----
	const myMedian = $derived(median(answers.filter((a) => a.ok && a.ms).map((a) => a.ms!)));
	const overallMedian = $derived(log ? median(log.answers.filter((a) => a.ok && a.ms && a.lang === lang).map((a) => a.ms!)) : null);
	const timing = $derived.by((): Series[] => [
		{ key: 'ok', label: 'recalled', color: 'var(--stage-mature)', line: false, points: answers.filter((a) => a.ok && a.ms).map((a) => ({ x: a.t, y: a.ms! / 1000, note: a.mode })) },
		{ key: 'no', label: 'failed', color: 'var(--stage-fragile)', line: false, points: answers.filter((a) => !a.ok && a.ms).map((a) => ({ x: a.t, y: a.ms! / 1000, note: a.mode })) }
	]);

	// ---- ćwiczenia ----
	const byMode = $derived.by(() => {
		const m = new Map<string, { n: number; ok: number; ms: number[] }>();
		for (const a of answers) {
			const x = m.get(a.mode) ?? { n: 0, ok: 0, ms: [] };
			x.n++;
			if (a.ok) {
				x.ok++;
				if (a.ms) x.ms.push(a.ms);
			}
			m.set(a.mode, x);
		}
		return [...m].map(([mode, x]) => ({ mode, ...x, ci: wilson(x.ok, x.n), med: median(x.ms) })).sort((a, b) => b.n - a.n);
	});

	// ---- pomyłki w obie strony ----
	const confusions = $derived.by(() => {
		if (!log || wi < 0) return [];
		const m = new Map<number, { out: number; inn: number }>();
		for (const a of answers) if (a.cw !== null && a.cw !== wi) m.set(a.cw, { ...(m.get(a.cw) ?? { out: 0, inn: 0 }), out: (m.get(a.cw)?.out ?? 0) + 1 });
		for (const a of log.answers) if (a.cw === wi && a.wi !== wi) m.set(a.wi, { ...(m.get(a.wi) ?? { out: 0, inn: 0 }), inn: (m.get(a.wi)?.inn ?? 0) + 1 });
		return [...m].map(([i, c]) => ({ ...log.words[i], ...c })).sort((a, b) => b.out + b.inn - (a.out + a.inn));
	});
	const errCounts = $derived.by(() => {
		const m = new Map<string, number>();
		for (const a of answers) if (!a.ok && a.err) m.set(a.err, (m.get(a.err) ?? 0) + 1);
		return [...m].sort((a, b) => b[1] - a[1]);
	});

	// obserwowane vs oczekiwane na zaplanowanych powtórkach
	const oe = $derived.by(() => {
		const r = answers.filter((a) => a.committed && a.R !== null);
		return { n: r.length, obs: r.filter((a) => a.ok).length, exp: r.reduce((s, a) => s + a.R!, 0) };
	});

	const acc = $derived(answers.length ? answers.filter((a) => a.ok).length / answers.length : null);
	const accCi = $derived(wilson(answers.filter((a) => a.ok).length, answers.length));
	const totalMs = $derived(answers.reduce((s, a) => s + (a.ms ?? 0), 0));
	const dateFmt = (t: number) => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
	const when = (t: number) => new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
	const kFmt = (k: number) => (k >= 10 ? k.toFixed(0) : k >= 1 ? k.toFixed(1) : k.toFixed(2));
	const SRC: Record<string, string> = { new: 'learning', review: 'scheduled review', relearn: 'relearn after miss', drill: 'drill' };
</script>

<svelte:head><title>{word || 'word'} · stats · lexidrift</title></svelte:head>

{#if !log}
	<div class="h-40 animate-pulse rounded-md bg-sunken"></div>
{:else if wi < 0}
	<p class="text-sm text-muted">No answers or card for “{word}” ({lang}). <a class="text-accent hover:underline" href="/stats/words">Back to words</a></p>
{:else}
	<div class="space-y-4">
		<div class="flex flex-wrap items-end justify-between gap-3">
			<div>
				<a href="/stats/words" class="font-mono text-[11px] text-faint hover:text-ink">← words</a>
				<h1 class="mt-1 text-2xl font-semibold">
					{LANG_FLAG[lang as Lang] ?? ''} {word}
					<a href={wordUrl(lang, word)} target="_blank" rel="noopener noreferrer" class="ml-1 align-middle text-sm font-normal text-faint hover:text-accent" title="Open definition on lexidrift.com">definition ↗</a>
				</h1>
				<p class="font-mono text-[11px] text-faint">rank {rank ?? '—'} in spoken {lang} · first seen {answers.length ? dateFmt(answers[0].t) : '—'}</p>
			</div>
			{#if card}
				<div class="flex items-center gap-2 font-mono text-xs">
					<span class="inline-block h-4 w-4 rounded" style="background:{stabilityColor(card.S)}"></span>
					<span>S {days(card.S)} · D {card.D.toFixed(1)} · R now {pc(card.R)} · next {card.due <= Date.now() ? 'today' : `in ${days((card.due - Date.now()) / DAY)}`}</span>
				</div>
			{/if}
		</div>

		<div class="grid grid-cols-2 gap-2 sm:grid-cols-4">
			{#each [
				{ k: 'answers', v: String(answers.length), s: `${committed.length} scheduled · ${card?.lapses ?? 0} lapses` },
				{ k: 'accuracy', v: pc(acc), s: accCi ? `95% CI ${pc(accCi[0])}–${pc(accCi[1])}` : '' },
				{ k: 'observed − expected', v: oe.n ? `${oe.obs - oe.exp >= 0 ? '+' : '−'}${Math.abs(oe.obs - oe.exp).toFixed(1)}` : '—', s: oe.n ? `${oe.obs}/${oe.n} recalled vs ${oe.exp.toFixed(1)} FSRS expected` : 'no scheduled reviews yet' },
				{ k: 'time spent', v: secs(totalMs), s: `median correct ${secs(myMedian)} (yours in ${lang}: ${secs(overallMedian)})` }
			] as t (t.k)}
				<div class="rounded-xl border border-line bg-panel p-3">
					<p class="label-caps">{t.k}</p>
					<p class="mt-1 font-mono text-xl">{t.v}</p>
					<p class="mt-0.5 text-[11px] text-faint">{t.s}</p>
				</div>
			{/each}
		</div>

		<Panel
			title="memory trajectory"
			hint="Predicted recall probability between reviews, reconstructed from the stability FSRS stored after each one, projected 30 days ahead. Dots: every answer (top = recalled, bottom = failed)."
			guide={{
				why: 'Shows the actual life of this memory: how quickly it decayed after each review and whether your answers agreed with the prediction.',
				read: `Solid: FSRS forgetting curve R(t) = (1 + f·t/S)^(−d), d = ${decay.toFixed(3)} read from your scheduler. Dashed: the same with this word's stability multiplier k_w and your time-independent error rate ε = ${pc(eps)} (from Memory science). Each jump back to the top is a scheduled review.`,
				action: 'A failed dot high on the curve = the word was predicted to be easy but you missed it: likely interference (see confusions below) or an ambiguous exercise.'
			}}
		>
			<LineChart series={trajectory} kind="linepoints" xScale="time" xFormat={dateFmt} yDomain={[0, 1]} yFormat={(v) => pc(v)} yLabel="P(recall)" ref={{ type: 'y', value: 0.9, label: 'target' }} height={240} empty="no scheduled reviews yet — the curve starts after the first one" />
		</Panel>

		<div class="grid gap-4 lg:grid-cols-2">
			<Panel
				title="is this word harder than FSRS thinks?"
				hint={rows.length ? `Posterior of k_w — how long you keep this word relative to FSRS (1 = as predicted). ${rows.length} scheduled reviews.` : 'Needs at least one scheduled review.'}
				guide={{
					why: 'Per-word difficulty with honest uncertainty: a single miss should not label a word as hard.',
					read: 'Bayesian model R_obs = (1 − ε)·R(t, k_w·S) with prior ln k_w ~ N(0, 0.8²) — shrinkage towards FSRS (partial pooling). The curve is the posterior density on a log axis; the band is the 90% credible interval.',
					action: 'k_w well below 1 with the interval excluding 1 → a genuinely leaky word: give it a mnemonic, an example sentence, or contrast it with the word you confuse it with.'
				}}
			>
				{#if rows.length}
					<p class="mb-2 text-sm">
						k<sub>w</sub> ≈ <strong>{kFmt(kw.median)}</strong> <span class="text-faint">(90% CI {kFmt(kw.lo)}–{kFmt(kw.hi)})</span> ·
						P(shorter than FSRS) = <strong>{pc(kw.pBelow)}</strong>
						{#if percentile}<span class="text-muted"> · lasts longer than {pc(percentile.below)} of your {percentile.n} words with ≥3 reviews</span>{/if}
					</p>
					<LineChart series={kSeries} kind="line" xScale="log" xDomain={[0.05, 8]} xTicks={[0.1, 0.25, 0.5, 1, 2, 4, 8]} xFormat={(v) => `×${kFmt(v)}`} yFormat={(v) => v.toFixed(1)} xLabel="stability multiplier k_w (log)" yLabel="density" height={170} />
				{/if}
			</Panel>

			<Panel title="stability ladder" hint="Stability S after each scheduled review (log scale). Each successful review should multiply it; a lapse resets it.">
				<LineChart series={ladder} kind="step" xScale="time" xFormat={dateFmt} yDomain={sDomain} yTicks={S_TICKS} yFormat={(v) => days(10 ** v)} yLabel="S (log)" height={190} empty="no scheduled reviews yet" />
			</Panel>
		</div>

		<div class="grid gap-4 lg:grid-cols-2">
			<Panel title="confusions" hint="Wrong answers that were another word you are learning — both directions.">
				{#if confusions.length}
					<table class="w-full font-mono text-xs">
						<thead class="text-faint"><tr><th class="py-1 text-left">word</th><th class="text-right" title="you answered that word here">you said it</th><th class="text-right" title="you answered this word when asked for that one">it said this</th></tr></thead>
						<tbody>
							{#each confusions as c (c.word + c.lang)}
								<tr class="border-t border-line-soft">
									<td class="py-1"><a class="hover:text-accent hover:underline" href={statsWordUrl(c.lang, c.word)}>{LANG_FLAG[c.lang]} {c.word}</a></td>
									<td class="text-right">{c.out || ''}</td>
									<td class="text-right">{c.inn || ''}</td>
								</tr>
							{/each}
						</tbody>
					</table>
				{:else}
					<p class="text-sm text-faint">No confusions with other words.</p>
				{/if}
				{#if errCounts.length}
					<p class="mt-3 font-mono text-[11px] text-muted">error types: {errCounts.map(([k, n]) => `${k} ×${n}`).join(' · ')}</p>
				{/if}
			</Panel>

			<Panel title="by exercise" hint="Accuracy per exercise format with 95% Wilson intervals, and median time of correct answers.">
				<table class="w-full font-mono text-xs">
					<thead class="text-faint"><tr><th class="py-1 text-left">format</th><th class="text-right">n</th><th class="text-right">correct</th><th class="text-right">95% CI</th><th class="text-right">median</th></tr></thead>
					<tbody>
						{#each byMode as m (m.mode)}
							<tr class="border-t border-line-soft">
								<td class="py-1">{m.mode}</td>
								<td class="text-right">{m.n}</td>
								<td class="text-right">{pc(m.ok / m.n)}</td>
								<td class="text-right text-faint">{m.ci ? `${pc(m.ci[0])}–${pc(m.ci[1])}` : ''}</td>
								<td class="text-right">{secs(m.med)}</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</Panel>
		</div>

		<Panel title="response time" hint="Every timed answer. Faster correct answers over time = the retrieval is becoming automatic.">
			<LineChart series={timing} kind="points" xScale="time" xFormat={dateFmt} yFormat={(v) => `${v.toFixed(0)}s`} yLabel="seconds" ref={overallMedian ? { type: 'y', value: overallMedian / 1000, label: `your ${lang} median` } : undefined} height={180} />
		</Panel>

		<Panel title="every answer" hint="Full history, oldest first.">
			<div class="table-scroll">
				<table class="w-full font-mono text-xs whitespace-nowrap">
					<thead class="text-faint">
						<tr><th class="py-1 text-left">when</th><th class="text-left">format</th><th class="text-left">kind</th><th class="text-right">result</th><th class="text-right">time</th><th class="text-right" title="FSRS recall probability before the answer">R</th><th class="text-right" title="days since previous review">gap</th><th class="pr-3 text-right">S before → after</th><th class="pl-3 text-left">note</th></tr>
					</thead>
					<tbody>
						{#each answers as a, i (i)}
							<tr class="border-t border-line-soft">
								<td class="py-1 pr-2 text-faint">{when(a.t)}</td>
								<td class="pr-2">{a.mode}</td>
								<td class="pr-2 text-muted">{SRC[a.source] ?? a.source}{a.committed ? '' : ' ·'}</td>
								<td class="text-right {a.ok ? 'text-ok' : 'text-bad'}">{a.ok ? '✓' : '✗'}{a.hint ? ' (hint)' : ''}</td>
								<td class="text-right">{secs(a.ms)}</td>
								<td class="text-right">{pc(a.R)}</td>
								<td class="text-right text-faint">{a.elapsed !== null ? days(a.elapsed) : ''}</td>
								<td class="pr-3 text-right">{a.committed && a.Sa !== null ? `${days(a.S)} → ${days(a.Sa)}` : ''}</td>
								<td class="pl-3 text-muted">{a.err ?? ''}{a.cw !== null && log.words[a.cw] ? ` → ${log.words[a.cw].word}` : ''}</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
			<p class="mt-2 font-mono text-[10px] text-faint">· = practice answer that did not update the schedule</p>
		</Panel>
	</div>
{/if}
