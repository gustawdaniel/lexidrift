<script lang="ts">
	import { statsWordUrl, type Lang } from '#lib/langs.js';
	import { groupBy, pc, type Answer, type ErrorClass } from '#lib/stats/log.js';
	import { confusionEdges, forceLayout } from '#lib/stats/science.js';
	import { stats, vizColor } from '#lib/stats/state.svelte.js';
	import Panel from '#lib/ui/stats/Panel.svelte';
	import StackedBars, { type StackItem, type StackSegment } from '#lib/ui/viz/StackedBars.svelte';

	const answers = $derived(stats.answers);
	const words = $derived(stats.log?.words ?? []);
	const langs = $derived(stats.activeLangs.filter((l) => answers.some((a) => a.lang === l)));
	const flag = (l: string) => l.toUpperCase();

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

	const errFinding = $derived.by(() => {
		if (wrong.length < 10) return null;
		const top = [...ERR].sort((a, b) => errShare[b.key] - errShare[a.key])[0];
		return `The most common kind is “${top.label}”: ${pc(errShare[top.key])} of ${wrong.length} mistakes.`;
	});
	const netFinding = $derived(edges[0] ? `The strongest pair is ${words[edges[0].a]?.word} and ${words[edges[0].b]?.word}, mixed up ${edges[0].n} times.` : null);
</script>

<Panel
			title="What kind of mistakes do you make?"
			sub="Every wrong answer sorted by cause."
			method="every wrong answer classified: near miss, wrong form/ending, confusion with another word you learn, a different word, wrong meaning, blank"
			finding={errFinding}
			guide={{
				why: 'Different errors need different fixes: a typo is precision, a wrong ending is grammar, a confusion is interference between two memories.',
				read: 'Bars are 100% of wrong answers per language / exercise type; hover a segment for counts.',
				action: 'Lots of “wrong form” → drill the paradigm (der/den/dem). Lots of “confused” → study the pair together (see the network below).'
			}}
		>
			<StackedBars items={errByLang} segments={errSegments} orientation="horizontal" normalized={true} format={(v) => String(Math.round(v))} empty="no classified mistakes yet" />
			<p class="mt-4 mb-2 text-xs text-faint">by exercise type</p>
			<StackedBars items={errByMode} segments={errSegments} orientation="horizontal" normalized={true} format={(v) => String(Math.round(v))} empty="no classified mistakes yet" />
			{#if unclassified}<p class="mt-2 text-xs text-faint">{unclassified} older wrong answers have no stored text and are not classified</p>{/if}
		</Panel>

<Panel
			title="Which words compete in your memory?"
			sub="A line joins two words you typed in place of each other. Thicker means more often."
			method="words you typed instead of each other · edge thickness = how often · node size = total confusions"
			finding={netFinding}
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
						<a href={w ? statsWordUrl(w.lang, w.word) : undefined}><g
							transform="translate({n.x * W},{n.y * H})"
							opacity={lit ? 1 : 0.25}
							onmouseenter={() => (hoverNode = n.id)}
							onmouseleave={() => (hoverNode = null)}
							class="cursor-pointer"
						>
							<circle r={5 + Math.min(10, Math.sqrt(n.deg) * 2.5)} fill={vizColor(w?.lang ?? 'en')} stroke="var(--panel)" stroke-width="2" />
							<text y={-(9 + Math.min(10, Math.sqrt(n.deg) * 2.5))} text-anchor="middle" class="fill-ink text-xs tabular-nums">{w?.word}</text>
						</g></a>
					{/each}
				</svg>
			{:else}
				<p class="py-6 text-center text-sm text-faint">No confusions detected yet — the network appears once you type one learned word in place of another.</p>
			{/if}
		</Panel>
