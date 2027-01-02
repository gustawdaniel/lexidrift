<script lang="ts">
	import { LANG_NAME, statsWordUrl, wordUrl, type Lang } from '#lib/langs.js';
	import { api } from '#lib/state/api.js';
	import { days, pc, type CardRow } from '#lib/stats/log.js';
	import { stats } from '#lib/stats/state.svelte.js';
	import { groupChecks, knowledgeOf, type KnownLang } from '#lib/stats/known.js';
	import KnownWords from '#lib/ui/stats/KnownWords.svelte';
	import Coverage from '#lib/ui/stats/sections/Coverage.svelte';
	import Segmented from '#lib/ui/Segmented.svelte';
	import WithLog from '#lib/ui/stats/WithLog.svelte';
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
		evidenceSummary: Record<'probe', { n: number; ok: number; maxRank: number }>;
		evidence: { rank: number; ok: boolean; kind: 'probe'; skill?: 'active' }[];
		use?: { curve: { rank: number; mean: number; lo: number; hi: number }[]; n: number; ok: number };
	}
	// ile i których słów znasz
	let known = $state<KnownLang[] | null>(null);
	$effect(() => {
		api<{ langs: KnownLang[] }>('/v2/stats/known')
			.then((r) => (known = r.langs))
			.catch((e) => (error = String(e)));
	});
	const knownShown = $derived((known ?? []).filter((k) => langs.includes(k.lang)));
	const wordsOf = $derived(new Map(knownShown.map((k) => [k.lang as string, new Map(k.words.map((w) => [w[0], w]))])));
	let colour = $state<'know' | 'memory'>('know');

	let models = $state<Record<string, VocabModel>>({});
	$effect(() => {
		for (const l of langs) {
			if (models[l]) continue;
			api<VocabModel>(`/v2/stats/vocab-model?lang=${l}`)
				.then((m) => (models = { ...models, [l]: m }))
				.catch((e) => (error = String(e)));
		}
	});
	// Kropka = słowo z nauki na wysokości własnej szansy. Wąsy = odsetek dobrych szybkich sprawdzeń w grupie podobnie częstych słów.
	function modelSeries(m: VocabModel, learned: KnownLang['learned']): Series[] {
		const own = (at: 2 | 3) => learned.flatMap((w) => (w[at] === null ? [] : [{ x: w[1], y: w[at], note: w[0] }]));
		const checks = (use: boolean) => groupChecks(m.evidence.filter((e) => (e.skill === 'active') === use));
		return [
			{ key: 'model', label: 'estimate: understand', color: 'var(--viz-pos)', markers: false, points: m.curve.map((c) => ({ x: c.rank, y: c.mean })) },
			{ key: 'use', label: 'estimate: can use', color: 'var(--stage-young)', markers: false, dashed: true, points: (m.use?.curve ?? []).map((c) => ({ x: c.rank, y: c.mean, note: `10–90%: ${pc(c.lo)}–${pc(c.hi)}` })) },
			{ key: 'own-understand', label: 'word you learn: understand now', color: 'color-mix(in srgb, var(--viz-pos) 55%, var(--panel))', line: false, r: 3, points: own(2) },
			{ key: 'own-use', label: 'word you learn: can use now', color: 'color-mix(in srgb, var(--stage-young) 55%, var(--panel))', line: false, r: 3, points: own(3) },
			{ key: 'checks', label: 'quick checks: share right', color: 'var(--stage-mature)', line: false, r: 5, points: checks(false) },
			{ key: 'checks-use', label: 'quick checks of use: share right', color: 'var(--stage-fragile)', line: false, r: 5, points: checks(true) }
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
			const state = colour === 'know' ? wordsOf.get(lang)?.get(rank) : undefined;
			if (state) {
				const { color, text } = knowledgeOf(state);
				return { rank, word: card?.word ?? word, color, detail: `#${rank} ${card?.word ?? word ?? ''} — ${text}`, href: card ? statsWordUrl(lang, card.word) : word ? wordUrl(lang, word) : undefined };
			}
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

<WithLog>
<div class="space-y-4">
	{#if known}<KnownWords langs={knownShown} />{:else if !error}<div class="h-96 animate-pulse rounded-2xl border border-line bg-panel" aria-label="Counting the words you know"></div>{/if}
	<div class="flex flex-wrap items-center gap-3">
		<Segmented label="Words shown" options={[[500, '500'], [1000, '1000'], [2000, '2000'], [5000, '5000']]} bind:value={limit} />
		<Segmented label="Colour of squares" options={[['know', 'What you know'], ['memory', 'How long it lasts']]} bind:value={colour} />
		<span class="text-[13px] text-muted">most frequent words of the spoken language (OpenSubtitles)</span>
	</div>
	{#if colour === 'memory'}<div class="max-w-md text-xs tabular-nums text-muted">
		<div class="mb-1 flex items-center justify-between"><span>How long the memory lasts (stability S, log scale)</span><span class="inline-flex items-center gap-1"><span class="inline-block h-2.5 w-2.5 rounded-sm" style="background:{NOT_STARTED}"></span>not started</span></div>
		<div class="h-2.5 rounded-sm" style="background:{GRADIENT_CSS}"></div>
		<div class="relative h-3">
			{#each LEGEND_TICKS as t (t.label)}
				<span class="absolute -translate-x-1/2" style="left:{t.at * 100}%">{t.label}</span>
			{/each}
		</div>
	</div>{/if}
	{#if error}<p class="notice-bad">{error}</p>{/if}

	{#each langs as l (l)}
		{@const s = summary(l)}
		<Panel
			title={LANG_NAME[l as Lang]}
			finding={`${s.started} of the ${limit} most frequent words started, ${s.mature} of them lasting three weeks or more.${s.front ? ` You cover at least 80% of the list up to rank ${s.front}.` : ''}`}
			guide={{
				why: 'Shows your vocabulary against the frequency list of spoken language, and the model that picks your next new words.',
				read: 'Curve: Bayesian estimate of P(you know a word) by rank — logistic in log-rank, fitted only to your quick checks, so it is about words the app has not taught you. Small dots: words you learn, each at its own chance from your answers. Large dots: share of quick checks you got right among similarly frequent words, with a 95% range. Squares: each word in frequency order (column = 10 ranks, row-block = 1000 words), colour = memory stage, grey = not started.',
				action: 'Each new word is the one with the highest expected value of learning it: what you are missing / rank. The slider in Settings says how much using the word counts next to understanding it. Words you missed in a quick check have a high value, so they come back to be taught first. A word starts as a quick check only when P(known) × (answers a new word costs you) > 1.'
			}}
		>
			{#if models[l]}
				{@const m = models[l]}
				{@const ev = m.evidenceSummary}
				{@const reach = ev.probe.maxRank}
				<div class="mb-3 grid gap-2 text-sm sm:grid-cols-2">
					<div class="rounded-xl bg-sunken p-2.5">
						<p class="mb-1 font-medium">Observed</p>
						<p><strong>{m.observed.started}</strong> words started in the app · <strong>≈{Math.round(m.observed.recalledNow)}</strong> recalled right now <span class="text-faint">(Σ FSRS recall probability)</span></p>
						<p class="mt-1 text-xs text-muted">
							quick checks: {ev.probe.ok}/{ev.probe.n} known
						</p>
					</div>
					<div class="rounded-xl bg-sunken p-2.5">
						<p class="mb-1 font-medium">Estimated for words not seen yet</p>
						<p>≈<strong>{Math.round(m.unseen.mean).toLocaleString()}</strong> of the unseen top-50k already known <span class="text-faint">(90% CI {Math.round(m.unseen.lo).toLocaleString()}–{Math.round(m.unseen.hi).toLocaleString()})</span></p>
						<p class="mt-1 text-xs text-muted">
							50% point θ ≈ rank {fmtRank(m.theta.median)} (CI {fmtRank(m.theta.lo)}–{fmtRank(m.theta.hi)}) · {!reach ? 'no quick checks yet, so this is only a starting guess' : `evidence only up to rank ${fmtRank(reach)}${reach < 5000 ? ', beyond that it is extrapolation until quick checks reach there' : ''}`}
						</p>
					</div>
				</div>
				{#if m.use}
					<p class="mb-2 text-xs text-muted">
						Dashed line: can you use the word yourself. {m.use.n ? `Checked on ${m.use.n} words, ${m.use.ok} of them right.` : 'Not checked yet, so for now it is only a rough guess below the understanding curve.'}
					</p>
				{/if}
				<LineChart
					series={modelSeries(m, knownShown.find((k) => k.lang === l)?.learned ?? [])}
					kind="linepoints"
					endNames={false}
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
				<p class="mt-4 mb-2 text-xs text-faint">every word of the list, in frequency order</p>
				<VocabGrid cells={cellsFor(l)} />
				<p class="mt-4 mb-2 text-xs text-faint">by frequency band (log scale: each band ~3× wider than the previous)</p>
				<div class="space-y-1.5">
					{#each bandStrips(l) as b (b.label)}
						<div class="flex items-center gap-2 text-xs text-faint">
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
	<Coverage />
</div>
</WithLog>
