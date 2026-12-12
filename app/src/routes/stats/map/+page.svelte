<script lang="ts">
	import { LANG_FLAG, statsWordUrl, wordUrl, type Lang } from '#lib/langs.js';
	import { api } from '#lib/state/api.js';
	import { days, pc, type CardRow } from '#lib/stats/log.js';
	import { stats } from '#lib/stats/state.svelte.js';
	import Panel from '#lib/ui/stats/Panel.svelte';
	import VocabGrid, { type GridCell } from '#lib/ui/viz/VocabGrid.svelte';
	import { GRADIENT_CSS, LEGEND_TICKS, stabilityColor, viridis } from '#lib/stats/colormap.js';
	import LineChart, { type Series } from '#lib/ui/viz/LineChart.svelte';

	// Mapa słownictwa: każde słowo listy frekwencyjnej jako kwadracik w kolejności rang.
	// Kolor = stabilność pamięci S na ciągłej skali (viridis, logarytmiczna funkcja ściskająca — colormap.ts).
	const NOT_STARTED = 'var(--viz-mid)';

	let limit = $state(1000);
	let lists = $state<Record<string, string[]>>({});
	let error = $state<string | null>(null);

	const langs = $derived(stats.activeLangs);
	$effect(() => {
		const need = limit;
		for (const l of langs) {
			if ((lists[l]?.length ?? 0) >= need) continue;
			api<{ lang: string; words: string[] }>(`/v2/stats/wordlist?lang=${l}&limit=${need}`)
				.then((r) => (lists = { ...lists, [l]: r.words }))
				.catch((e) => (error = String(e)));
		}
	});

	// model znajomości słownictwa (API: rozkład a posteriori z prób)
	interface VocabModel {
		theta: { median: number; lo: number; hi: number };
		curve: { rank: number; mean: number; lo: number; hi: number }[];
		unseen: { mean: number; lo: number; hi: number };
		n: number;
		observed: { started: number; recalledNow: number };
		evidenceSummary: Record<'probe' | 'firstReview', { n: number; ok: number; maxRank: number }>;
		evidence: { rank: number; ok: boolean; kind: 'probe' | 'first-review' }[];
	}
	let models = $state<Record<string, VocabModel>>({});
	$effect(() => {
		for (const l of langs) {
			if (models[l]) continue;
			api<VocabModel>(`/v2/stats/vocab-model?lang=${l}`)
				.then((m) => (models = { ...models, [l]: m }))
				.catch((e) => (error = String(e)));
		}
	});
	function modelSeries(m: VocabModel): Series[] {
		const pts = (kind: string, ok: boolean) => m.evidence.filter((e) => e.kind === kind && e.ok === ok).map((e) => ({ x: e.rank, y: ok ? 1 : 0, note: kind }));
		return [
			{ key: 'model', label: 'P(you know it)', color: 'var(--viz-pos)', markers: false, points: m.curve.map((c) => ({ x: c.rank, y: c.mean, lo: c.lo, hi: c.hi })) },
			{ key: 'rev-ok', label: 'first review ≥1d: kept', color: viridis(0.75), line: false, points: pts('first-review', true) },
			{ key: 'rev-no', label: 'first review ≥1d: forgot', color: viridis(0.1), line: false, points: pts('first-review', false) },
			{ key: 'probe-ok', label: 'quick check: known', color: 'var(--stage-mature)', line: false, points: pts('probe', true) },
			{ key: 'probe-no', label: 'quick check: new', color: 'var(--stage-fragile)', line: false, points: pts('probe', false) }
		].filter((x) => x.points.length);
	}
	const fmtRank = (v: number) => (v >= 1000 ? `${Math.round(v / 1000)}k` : String(Math.round(v)));

	const cardsByLang = $derived.by(() => {
		const m = new Map<string, Map<number, CardRow>>();
		for (const c of stats.log?.cards ?? []) {
			if (c.rank === null || c.state === 0) continue;
			if (!m.has(c.lang)) m.set(c.lang, new Map());
			m.get(c.lang)!.set(c.rank, c);
		}
		return m;
	});

	function cellsFor(lang: string): GridCell[] {
		const words = lists[lang] ?? [];
		const cards = cardsByLang.get(lang) ?? new Map();
		return Array.from({ length: Math.min(limit, Math.max(words.length, 0)) }, (_, i) => {
			const rank = i + 1;
			const word = words[i] ?? null;
			const card = cards.get(rank);
			if (!card) return { rank, word, color: NOT_STARTED, detail: `#${rank} ${word ?? ''} — not started`, href: word ? wordUrl(lang, word) : undefined };
			return {
				rank,
				word: card.word,
				color: stabilityColor(card.S),
				detail: `#${rank} ${card.word} — stability ${days(card.S)}${card.R !== null ? ` · recall now ${pc(card.R)}` : ''} · ${card.reps} reps`,
				href: statsWordUrl(lang, card.word)
			};
		});
	}

	function summary(lang: string) {
		const cards = [...(cardsByLang.get(lang)?.values() ?? [])].filter((c) => c.rank! <= limit);
		const mature = cards.filter((c) => c.S >= 21).length;
		// "front" = najwyższa ranga, do której masz zaczęte ≥ 80% słów
		const started = new Set(cards.map((c) => c.rank));
		let front = 0;
		let have = 0;
		for (let r = 1; r <= limit; r++) {
			if (started.has(r)) have++;
			if (have / r >= 0.8) front = r;
		}
		return { started: cards.length, mature, front };
	}

	// widok logarytmiczny: pasma rang rosnące ×3 / ×3.3
	const BANDS = [
		[1, 10],
		[11, 30],
		[31, 100],
		[101, 300],
		[301, 1000],
		[1001, 3000],
		[3001, 10000]
	];
	// pasmo = rząd słów posortowanych od najsilniejszej pamięci; każde w kolorze swojej stabilności, nierozpoczęte na końcu
	function bandStrips(lang: string) {
		const cards = [...(cardsByLang.get(lang)?.values() ?? [])];
		return BANDS.filter(([lo]) => lo <= limit).map(([lo, hi]) => {
			const top = Math.min(hi, limit);
			const inBand = cards.filter((c) => c.rank! >= lo && c.rank! <= top).sort((a, b) => b.S - a.S);
			return { label: `${lo}–${top}`, total: top - lo + 1, cards: inBand };
		});
	}
</script>

<svelte:head><title>Word map · stats · lexidrift</title></svelte:head>

<div class="space-y-4">
	<div class="flex flex-wrap items-center gap-3 font-mono text-[11px]">
		<span class="text-faint">first</span>
		{#each [500, 1000, 2000, 5000] as n (n)}
			<button
				type="button"
				class="rounded-full border px-2.5 py-0.5 {limit === n ? 'border-accent bg-accent-soft text-accent-ink' : 'border-line text-muted hover:text-ink'}"
				onclick={() => (limit = n)}>{n}</button
			>
		{/each}
		<span class="text-faint">words of each frequency list (OpenSubtitles — spoken language)</span>
	</div>
	<div class="max-w-md font-mono text-[10px] text-muted">
		<div class="mb-1 flex items-center justify-between"><span>memory stability S (log-squashed)</span><span class="inline-flex items-center gap-1"><span class="inline-block h-2.5 w-2.5 rounded-sm" style="background:{NOT_STARTED}"></span>not started</span></div>
		<div class="h-2.5 rounded-sm" style="background:{GRADIENT_CSS}"></div>
		<div class="relative h-3">
			{#each LEGEND_TICKS as t (t.label)}
				<span class="absolute -translate-x-1/2" style="left:{t.at * 100}%">{t.label}</span>
			{/each}
		</div>
	</div>
	{#if error}<p class="rounded-md border border-bad/40 bg-bad-soft px-3 py-2 text-sm text-bad">{error}</p>{/if}

	{#each langs as l (l)}
		{@const s = summary(l)}
		<Panel
			title="{LANG_FLAG[l as Lang]} {l} · word map"
			hint="{s.started} of the first {limit} words started · {s.mature} mature · 80% coverage up to rank {s.front || '—'}"
			guide={{
				why: 'Shows your vocabulary against the frequency list of spoken language, and the model that picks your next new words.',
				read: 'Curve: Bayesian estimate of P(you know a word) by rank — logistic in log-rank, fitted to your quick checks (band = 10–90% credible interval). Squares: each word in frequency order (column = 10 ranks, row-block = 1000 words), colour = memory stage, grey = not started.',
				action: 'New words are chosen in one stream by Information-Directed Sampling: each pick minimises (expected learning regret)² / (information about your vocabulary). An uncertain model measures more, a confident one mostly teaches. A word starts as a quick check only when P(known) × (answers a new word costs you) > 1.'
			}}
		>
			{#if models[l]}
				{@const m = models[l]}
				{@const ev = m.evidenceSummary}
				{@const reach = Math.max(ev.probe.maxRank, ev.firstReview.maxRank)}
				<div class="mb-3 grid gap-2 text-sm sm:grid-cols-2">
					<div class="rounded-md border border-line-soft bg-sunken p-2.5">
						<p class="label-caps mb-1">observed</p>
						<p><strong>{m.observed.started}</strong> words started in the app · <strong>≈{Math.round(m.observed.recalledNow)}</strong> recalled right now <span class="text-faint">(Σ FSRS recall probability)</span></p>
						<p class="mt-1 text-xs text-muted">
							first review after ≥1 day: {ev.firstReview.ok}/{ev.firstReview.n} kept ({ev.firstReview.n ? pc(ev.firstReview.ok / ev.firstReview.n) : '—'}) · quick checks: {ev.probe.ok}/{ev.probe.n} known
						</p>
					</div>
					<div class="rounded-md border border-line-soft bg-sunken p-2.5">
						<p class="label-caps mb-1">modelled (words not seen yet)</p>
						<p>≈<strong>{Math.round(m.unseen.mean).toLocaleString()}</strong> of the unseen top-50k already known <span class="text-faint">(90% CI {Math.round(m.unseen.lo).toLocaleString()}–{Math.round(m.unseen.hi).toLocaleString()})</span></p>
						<p class="mt-1 text-xs text-muted">
							50% point θ ≈ rank {fmtRank(m.theta.median)} (CI {fmtRank(m.theta.lo)}–{fmtRank(m.theta.hi)}) · evidence only up to rank {reach ? fmtRank(reach) : '—'}{reach < 5000 ? ' — beyond that it is extrapolation until quick checks reach there' : ''}
						</p>
					</div>
				</div>
				<LineChart
					series={modelSeries(m)}
					kind="linepoints"
					xScale="log"
					xDomain={[1, 50000]}
					xTicks={[1, 10, 100, 1000, 10000, 50000]}
					yDomain={[0, 1]}
					xFormat={fmtRank}
					yFormat={(v) => pc(v)}
					xLabel="frequency rank (log)"
					yLabel="P(you know the word)"
					height={200}
				/>
			{/if}
			{#if lists[l]}
				<p class="mt-4 mb-2 font-mono text-[11px] text-faint">every word of the list, in frequency order</p>
				<VocabGrid cells={cellsFor(l)} />
				<p class="mt-4 mb-2 font-mono text-[11px] text-faint">by frequency band (log scale: each band ~3× wider than the previous)</p>
				<div class="space-y-1.5">
					{#each bandStrips(l) as b (b.label)}
						<div class="flex items-center gap-2 font-mono text-[10px] text-faint">
							<span class="w-20 shrink-0 text-right">{b.label}</span>
							<svg viewBox="0 0 {b.total} 1" preserveAspectRatio="none" class="h-3 flex-1 overflow-hidden rounded-sm" role="img" aria-label="words {b.label} by stability">
								<rect x="0" y="0" width={b.total} height="1" fill={NOT_STARTED} />
								{#each b.cards as c, i (c.wi)}
									<rect x={i} y="0" width="1.02" height="1" fill={stabilityColor(c.S)}><title>#{c.rank} {c.word} — stability {days(c.S)}</title></rect>
								{/each}
							</svg>
							<span class="w-16 shrink-0">{b.cards.length}/{b.total}</span>
						</div>
					{/each}
				</div>
			{:else}
				<div class="h-40 animate-pulse rounded-md bg-sunken"></div>
			{/if}
		</Panel>
	{/each}
</div>
