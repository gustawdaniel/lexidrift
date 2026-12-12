<script lang="ts">
	import { LANG_FLAG, wordUrl, type Lang } from '#lib/langs.js';
	import { api } from '#lib/state/api.js';
	import { days, pc, type CardRow } from '#lib/stats/log.js';
	import { stats } from '#lib/stats/state.svelte.js';
	import Panel from '#lib/ui/stats/Panel.svelte';
	import VocabGrid, { type GridCell } from '#lib/ui/viz/VocabGrid.svelte';
	import StackedBars, { type StackItem, type StackSegment } from '#lib/ui/viz/StackedBars.svelte';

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
				why: 'Shows your vocabulary against the frequency list: which of the most common spoken words you already hold, and how firmly.',
				read: 'Each square is one word, in frequency order: a column is 10 consecutive ranks, a row-block is 1000 words. Colour = memory stage, grey = not started yet.',
				action: 'Grey gaps among early ranks are the most valuable words to add next; warm colours mark words that still need reviews.'
			}}
		>
			{#if lists[l]}
				<VocabGrid cells={cellsFor(l)} />
				<p class="mt-4 mb-2 font-mono text-[11px] text-faint">by frequency band (log scale: each band ~3× wider than the previous)</p>
				<StackedBars items={bandItems(l)} segments={segments} orientation="horizontal" normalized={true} format={(v) => String(Math.round(v))} />
			{:else}
				<div class="h-40 animate-pulse rounded-md bg-sunken"></div>
			{/if}
		</Panel>
	{/each}
</div>
