<script lang="ts">
	import { makeBins, median, pc } from '#lib/stats/log.js';
	import type { Lang } from '#lib/langs.js';
	import { stats } from '#lib/stats/state.svelte.js';
	import Panel from '#lib/ui/stats/Panel.svelte';
	import Columns from '#lib/ui/viz/Columns.svelte';

	const CAP_MS = 120_000;
	const answers = $derived(stats.answers);
	// ---- Krzywa zmęczenia w ciągłym bloku nauki (przerwa > 20 min zaczyna nowy blok) ----
	const FATIGUE_EDGES = [1, 16, 31, 51, 81, 121, 1e9];
	const fatigueBins = makeBins(FATIGUE_EDGES, (_, __, i) => ['1–15', '16–30', '31–50', '51–80', '81–120', '120+'][i]);
	const fatigueSeries = $derived.by(() => {
		const BLOCK_GAP_MS = 20 * 60_000;
		const posRows: { pos: number; ok: boolean; ms: number | null; lang: Lang }[] = [];
		let prevT = -Infinity;
		let pos = 0;
		for (const a of answers) {
			if (a.t - prevT > BLOCK_GAP_MS) pos = 0;
			pos++;
			prevT = a.t;
			posRows.push({ pos, ok: a.ok, ms: a.ms, lang: a.lang });
		}
		const accBins = fatigueBins.map((b) => {
			const r = posRows.filter((x) => x.pos >= b.lo && x.pos < b.hi);
			const ok = r.filter((x) => x.ok).length;
			const med = median(r.filter((x) => x.ok && x.ms !== null && x.ms <= CAP_MS).map((x) => x.ms!));
			return {
				label: b.label,
				value: r.length >= 5 ? ok / r.length : 0,
				n: r.length,
				note: r.length ? `${ok}/${r.length} ok${med ? ` · med ${(med / 1000).toFixed(1)}s` : ''}` : 'no data'
			};
		});
		return accBins;
	});
</script>

<Panel
			title="Do you get tired during a session?"
			sub="Accuracy by how many cards you have already answered without a longer break."
			method="continuous study blocks split by >20 min breaks — reveals when your focus starts dropping"
			guide={{
				why: 'Measures cognitive fatigue across long uninterrupted sessions so you know your optimal session length.',
				read: 'Each bar is accuracy for cards 1–15, 16–30, 31–50, etc. within one continuous sitting. Tap a bar for median latency too.',
				action: 'Take a 10–20 minute break right before the bucket where your accuracy consistently dips.'
			}}
		>
			<Columns items={fatigueSeries} color="var(--effort-review)" height={125} max={1} format={(v) => pc(v)} />
		</Panel>
