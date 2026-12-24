<script lang="ts">
	import LangBadge from '#lib/ui/LangBadge.svelte';
	import { LANG_FLAG, statsWordUrl, type Lang } from '#lib/langs.js';
	import { days, num, pc } from '#lib/stats/log.js';
	import { stats, vizColor } from '#lib/stats/state.svelte.js';
	import Panel from '#lib/ui/stats/Panel.svelte';
	import ScatterPlot, { type ScatterPoint } from '#lib/ui/viz/ScatterPlot.svelte';

	const CAP_MS = 120_000;
	const answers = $derived(stats.answers);
	const words = $derived(stats.log?.words ?? []);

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
			href: statsWordUrl(r.w.lang, r.w.word)
		}))
	);
	const sinkMax = $derived(Math.max(5, Math.ceil((sinkRows[0]?.min ?? 5) / 5) * 5));
	const top10Share = $derived(totalMin ? sinkRows.slice(0, 10).reduce((s, r) => s + r.min, 0) / totalMin : 0);
	const finding = $derived(sinkRows.length >= 10 ? `10 words out of ${sinkRows.length} took ${pc(top10Share)} of your time. The most expensive is ${sinkRows[0].w.word}: ${num(sinkRows[0].min, 0)} minutes.` : null);
</script>

<Panel
			title="Which words take most of your time?"
			sub="One dot per word: minutes spent against how long the memory lasts now."
			method="each dot = one word · x = current stability S (log) · y = minutes spent answering it · red ring = >3× median time but still S < 3d"
			finding={finding}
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
				<table class="data-table">
					<thead>
						<tr>
							<th>word</th>
							<th>minutes</th>
							<th>share</th>
							<th>answers</th>
							<th>wrong</th>
							<th>S now</th>
							<th title="days of stability bought per minute">S / min</th>
						</tr>
					</thead>
					<tbody>
						{#each sinkRows.slice(0, 10) as r (r.wi)}
							<tr>
								<td><a class="hover:text-accent-ink" href={statsWordUrl(r.w.lang, r.w.word)}><LangBadge lang={r.w.lang as Lang} label={false} /> {r.w.word}</a></td>
								<td>{num(r.min, 1)}</td>
								<td class="text-faint">{pc(totalMin ? r.min / totalMin : 0, 1)}</td>
								<td>{r.n}</td>
								<td>{r.wrong}</td>
								<td>{days(r.card!.S)}</td>
								<td>{num(r.card!.S / Math.max(0.1, r.min), 2)}</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		</Panel>
