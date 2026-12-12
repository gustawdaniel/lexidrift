<script lang="ts">
	import { LANG_FLAG, wordUrl, type Lang } from '#lib/langs.js';
	import { api } from '#lib/state/api.js';
	import { days, pc, type CardRow } from '#lib/stats/log.js';
	import { stats } from '#lib/stats/state.svelte.js';
	import Panel from '#lib/ui/stats/Panel.svelte';
	import VocabGrid, { type GridCell } from '#lib/ui/viz/VocabGrid.svelte';
	import StackedBars, { type StackItem, type StackSegment } from '#lib/ui/viz/StackedBars.svelte';
	import LineChart, { type Series } from '#lib/ui/viz/LineChart.svelte';

	// Mapa słownictwa: każde słowo listy frekwencyjnej jako kwadracik w kolejności rang, kolor = utrwalenie.
	const STAGES = [
		{ key: 'fragile', label: 'fragile (<1d)', color: 'var(--stage-fragile)', max: 1 },
		{ key: 'young', label: 'young (1–3d)', color: 'var(--stage-young)', max: 3 },
		{ key: 'growing', label: 'growing (3–7d)', color: 'var(--stage-growing)', max: 7 },
		{ key: 'strong', label: 'strong (7–21d)', color: 'var(--stage-strong)', max: 21 },
		{ key: 'mature', label: 'mature (21d+)', color: 'var(--stage-mature)', max: Infinity }
	] as const;
	const NOT_STARTED = { key: 'none', label: 'not started', color: 'var(--viz-mid)' };
	const stageOf = (S: number) => STAGES.find((s) => S < s.max) ?? STAGES[STAGES.length - 1];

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
		knownWords: number;
		n: number;
		probes: { rank: number; known: boolean }[];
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
		return [
			{ key: 'model', label: 'P(you know it)', color: 'var(--viz-pos)', markers: false, points: m.curve.map((c) => ({ x: c.rank, y: c.mean, lo: c.lo, hi: c.hi })) },
			{ key: 'known', label: 'quick check: known', color: 'var(--stage-mature)', line: false, points: m.probes.filter((p) => p.known).map((p) => ({ x: p.rank, y: 1 })) },
			{ key: 'unknown', label: 'quick check: new', color: 'var(--stage-fragile)', line: false, points: m.probes.filter((p) => !p.known).map((p) => ({ x: p.rank, y: 0 })) }
		];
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
			if (!card) return { rank, word, color: NOT_STARTED.color, detail: `#${rank} ${word ?? ''} — not started`, href: word ? wordUrl(lang, word) : undefined };
			const st = stageOf(card.S);
			return {
				rank,
				word: card.word,
				color: st.color,
				detail: `#${rank} ${card.word} — ${st.label} · S ${days(card.S)}${card.R !== null ? ` · recall now ${pc(card.R)}` : ''} · ${card.reps} reps`,
				href: wordUrl(lang, card.word)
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
	const segments: StackSegment[] = [...STAGES.map((s) => ({ key: s.key, label: s.label, color: s.color })), NOT_STARTED];
	function bandItems(lang: string): StackItem[] {
		const cards = [...(cardsByLang.get(lang)?.values() ?? [])];
		return BANDS.filter(([lo]) => lo <= limit).map(([lo, hi]) => {
			const top = Math.min(hi, limit);
			const values: Record<string, number> = Object.fromEntries(segments.map((s) => [s.key, 0]));
			const inBand = cards.filter((c) => c.rank! >= lo && c.rank! <= top);
			for (const c of inBand) values[stageOf(c.S).key]++;
			values.none = top - lo + 1 - inBand.length;
			return { label: `${lo}–${top}`, values, note: `${inBand.length}/${top - lo + 1}` };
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
	<div class="flex flex-wrap gap-x-3 gap-y-1 font-mono text-[11px] text-muted">
		{#each [...STAGES, NOT_STARTED] as s (s.key)}
			<span class="inline-flex items-center gap-1"><span class="inline-block h-2.5 w-2.5 rounded-sm" style="background:{s.color}"></span>{s.label}</span>
		{/each}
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
				action: 'New words are chosen by Thompson sampling from this model: maximising (P(unknown) + P(known)·P(unknown)) / rank — frequent unknown words first, uncertain ones get a quick check.'
			}}
		>
			{#if models[l]}
				{@const m = models[l]}
				<p class="mb-2 text-sm">
					Estimated vocabulary: <strong>~{Math.round(m.knownWords).toLocaleString()}</strong> of the 50k most frequent spoken words ·
					50% point θ ≈ rank <strong>{fmtRank(m.theta.median)}</strong>
					<span class="text-faint">(90% CI {fmtRank(m.theta.lo)}–{fmtRank(m.theta.hi)}, {m.n} quick checks{m.n < 10 ? ' — still mostly the prior' : ''})</span>
				</p>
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
				<StackedBars items={bandItems(l)} segments={segments} orientation="horizontal" normalized={true} format={(v) => String(Math.round(v))} />
			{:else}
				<div class="h-40 animate-pulse rounded-md bg-sunken"></div>
			{/if}
		</Panel>
	{/each}
</div>
