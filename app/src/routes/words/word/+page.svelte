<script lang="ts">
	import LangBadge from '#lib/ui/LangBadge.svelte';
	import { page } from '$app/state';
	import { statsWordUrl, wordUrl, type Lang } from '#lib/langs.js';
	import { days, median, pc, secs, wilson, type Answer, signed } from '#lib/stats/log.js';
	import { stats } from '#lib/stats/state.svelte.js';
	import { decayRows, estimateDecay, fitDecay, fsrsR, wordStability } from '#lib/stats/science.js';
	import { stabilityColor } from '#lib/stats/colormap.js';
	import Metric from '#lib/ui/stats/Metric.svelte';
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

	$effect(() => void stats.load());
</script>

<svelte:head><title>{word || 'word'} · Words · lexidrift</title></svelte:head>

{#if stats.error}
	<p class="notice-bad">{stats.error}</p>
{:else if !log}
	<div class="h-80 animate-pulse rounded-2xl bg-sunken"></div>
{:else if wi < 0}
	<p class="text-sm text-muted">No answers or card for “{word}” ({lang}). <a class="text-accent hover:underline" href="/words">Back to words</a></p>
{:else}
	<div class="space-y-4">
		<div class="flex flex-wrap items-end justify-between gap-3">
			<div>
				<a href="/words" class="text-[13px] text-muted hover:text-ink">All words</a>
				<h1 class="mt-1 text-2xl font-semibold">
					<LangBadge lang={lang as Lang} label={false} /> {word}
					<a href={wordUrl(lang, word)} target="_blank" rel="noopener noreferrer" class="ml-1 align-middle text-sm font-normal text-faint hover:text-accent" title="Open definition on lexidrift.com">definition ↗</a>
				</h1>
				<p class="text-xs text-faint">rank {rank ?? '—'} in spoken {lang} · first seen {answers.length ? dateFmt(answers[0].t) : '—'}</p>
			</div>
			{#if card}
				<div class="flex items-center gap-2 text-[13px] text-muted tabular-nums">
					<span class="inline-block h-4 w-4 rounded" style="background:{stabilityColor(card.S)}"></span>
					<span>Lasts {days(card.S)}, difficulty {card.D.toFixed(1)}, recall now {pc(card.R)}, next review {card.due <= Date.now() ? 'today' : `in ${days((card.due - Date.now()) / DAY)}`}</span>
				</div>
			{/if}
		</div>

		<div class="metrics">
			<Metric label="Answers" value={String(answers.length)} sub="{committed.length} scheduled, forgotten {card?.lapses ?? 0}×" />
			<Metric label="Correct" value={pc(acc)} sub={accCi ? `95% CI ${pc(accCi[0])}–${pc(accCi[1])}` : undefined} />
			<Metric label="Against expectation" value={oe.n ? signed(oe.obs - oe.exp) : '—'} sub={oe.n ? `${oe.obs} of ${oe.n} recalled, ${oe.exp.toFixed(1)} expected` : 'no scheduled reviews yet'} />
			<Metric label="Time spent" value={secs(totalMs)} sub="median {secs(myMedian)}, usual {secs(overallMedian)}" />
		</div>

		<Panel
			title="How has this memory held up?"
			sub="Predicted chance of recall between reviews. Dots are your answers."
			method="Predicted recall probability between reviews, reconstructed from the stability FSRS stored after each one, projected 30 days ahead. Dots: every answer (top = recalled, bottom = failed)."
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
				title="Is this word harder than the scheduler thinks?"
				sub="How long you keep it compared with the prediction. 1 means as predicted." method={rows.length ? `Posterior of k_w — how long you keep this word relative to FSRS (1 = as predicted). ${rows.length} scheduled reviews.` : 'Needs at least one scheduled review.'}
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

			<Panel title="How long does it last after each review?" sub="Each good review should move it up; forgetting resets it." method="Stability S after each scheduled review (log scale). Each successful review should multiply it; a lapse resets it.">
				<LineChart series={ladder} kind="step" xScale="time" xFormat={dateFmt} yDomain={sDomain} yTicks={S_TICKS} yFormat={(v) => days(10 ** v)} yLabel="S (log)" height={190} empty="no scheduled reviews yet" />
			</Panel>
		</div>

		<div class="grid gap-4 lg:grid-cols-2">
			<Panel title="What do you mix it up with?" sub="Wrong answers that were another word you are learning." method="Wrong answers that were another word you are learning — both directions.">
				{#if confusions.length}
					<table class="data-table">
						<thead><tr><th class="text-left">word</th><th title="you answered that word here">you said it</th><th title="you answered this word when asked for that one">it said this</th></tr></thead>
						<tbody>
							{#each confusions as c (c.word + c.lang)}
								<tr>
									<td><a class="hover:text-accent hover:underline" href={statsWordUrl(c.lang, c.word)}><LangBadge lang={c.lang as Lang} label={false} /> {c.word}</a></td>
									<td>{c.out || ''}</td>
									<td>{c.inn || ''}</td>
								</tr>
							{/each}
						</tbody>
					</table>
				{:else}
					<p class="text-sm text-faint">No confusions with other words.</p>
				{/if}
				{#if errCounts.length}
					<p class="mt-3 text-xs tabular-nums text-muted">error types: {errCounts.map(([k, n]) => `${k} ×${n}`).join(' · ')}</p>
				{/if}
			</Panel>

			<Panel title="Which exercise is hardest for this word?" sub="Accuracy with 95% intervals and median answer time." method="Accuracy per exercise format with 95% Wilson intervals, and median time of correct answers.">
				<table class="data-table">
					<thead><tr><th class="text-left">format</th><th>n</th><th>correct</th><th>95% CI</th><th>median</th></tr></thead>
					<tbody>
						{#each byMode as m (m.mode)}
							<tr>
								<td>{m.mode}</td>
								<td>{m.n}</td>
								<td>{pc(m.ok / m.n)}</td>
								<td class="text-faint">{m.ci ? `${pc(m.ci[0])}–${pc(m.ci[1])}` : ''}</td>
								<td>{secs(m.med)}</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</Panel>
		</div>

		<Panel title="Is recall becoming automatic?" sub="Every timed answer. Falling times mean yes." method="Every timed answer. Faster correct answers over time = the retrieval is becoming automatic.">
			<LineChart series={timing} kind="points" xScale="time" xFormat={dateFmt} yFormat={(v) => `${v.toFixed(0)}s`} yLabel="seconds" ref={overallMedian ? { type: 'y', value: overallMedian / 1000, label: `your ${lang} median` } : undefined} height={180} />
		</Panel>

		<Panel title="Full history" sub="Every answer, oldest first." method="Full history, oldest first.">
			<div class="table-scroll">
				<table class="data-table">
					<thead>
						<tr><th class="text-left">when</th><th class="text-left">format</th><th class="text-left">kind</th><th>result</th><th>time</th><th title="FSRS recall probability before the answer">R</th><th title="days since previous review">gap</th><th>S before → after</th><th class="text-left">note</th></tr>
					</thead>
					<tbody>
						{#each answers as a, i (i)}
							<tr>
								<td class="text-faint">{when(a.t)}</td>
								<td>{a.mode}</td>
								<td class="text-muted">{SRC[a.source] ?? a.source}{a.committed ? '' : ' ·'}</td>
								<td class="{a.ok ? 'text-ok' : 'text-bad'}">{a.ok ? '✓' : '✗'}{a.hint ? ' (hint)' : ''}</td>
								<td>{secs(a.ms)}</td>
								<td>{pc(a.R)}</td>
								<td class="text-faint">{a.elapsed !== null ? days(a.elapsed) : ''}</td>
								<td>{a.committed && a.Sa !== null ? `${days(a.S)} → ${days(a.Sa)}` : ''}</td>
								<td class="text-muted">{a.err ?? ''}{a.cw !== null && log.words[a.cw] ? ` → ${log.words[a.cw].word}` : ''}</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
			<p class="mt-2 text-xs text-faint">· = practice answer that did not update the schedule</p>
		</Panel>
	</div>
{/if}
