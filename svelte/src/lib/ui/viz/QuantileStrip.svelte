<script lang="ts">
	// Rozkład w jednym wierszu: cienka kreska p10–p90, gruba p25–p75, znacznik mediany. Oś logarytmiczna (czas).
	export interface StripRow {
		key: string;
		label: string;
		sub?: string;
		color: string;
		q: [number, number, number, number, number]; // p10, p25, p50, p75, p90
		n: number;
	}
	let {
		rows,
		domain = [500, 60_000],
		ticks = [500, 1000, 2000, 5000, 10_000, 20_000, 60_000],
		format = (v: number) => `${v / 1000}s`
	}: { rows: StripRow[]; domain?: [number, number]; ticks?: number[]; format?: (v: number) => string } = $props();

	let width = $state(500);
	let hover = $state<string | null>(null);
	const L = 120;
	const R = 12;
	const RH = 22;
	const W = $derived(Math.max(100, width - L - R));
	const sx = (v: number) => L + Math.max(0, Math.min(1, (Math.log(v) - Math.log(domain[0])) / (Math.log(domain[1]) - Math.log(domain[0])))) * W;
	const height = $derived(rows.length * RH + 20);
</script>

<div class="relative w-full" bind:clientWidth={width}>
	{#if !rows.length}
		<div class="flex h-24 items-center justify-center rounded-lg border border-dashed border-line font-mono text-xs text-faint">not enough data yet</div>
	{:else}
		<svg {width} {height} class="block" role="img" aria-label="quantiles" onpointerleave={() => (hover = null)}>
			{#each ticks as t (t)}
				<line x1={sx(t)} x2={sx(t)} y1={0} y2={rows.length * RH} stroke="var(--viz-grid)" />
				<text x={sx(t)} y={rows.length * RH + 14} text-anchor="middle" class="fill-faint font-mono text-[10px]">{format(t)}</text>
			{/each}
			{#each rows as r, i (r.key)}
				{@const y = i * RH + RH / 2}
				<text x={L - 8} y={y} dy="0.32em" text-anchor="end" class="fill-muted font-mono text-[10px]">{r.label}{r.sub ? ` · ${r.sub}` : ''}</text>
				<line x1={sx(r.q[0])} x2={sx(r.q[4])} y1={y} y2={y} stroke={r.color} stroke-width="2" opacity="0.6" />
				<rect x={sx(r.q[1])} y={y - 5} width={Math.max(2, sx(r.q[3]) - sx(r.q[1]))} height="10" rx="3" fill={r.color} />
				<line x1={sx(r.q[2])} x2={sx(r.q[2])} y1={y - 8} y2={y + 8} stroke="var(--ink)" stroke-width="2" />
				<rect x={0} y={i * RH} width={width} height={RH} fill="transparent" role="presentation" onpointerenter={() => (hover = r.key)} />
			{/each}
		</svg>
		{#if hover}
			{@const r = rows.find((x) => x.key === hover)!}
			{@const i = rows.findIndex((x) => x.key === hover)}
			<div class="pointer-events-none absolute z-10 rounded-md border border-line bg-panel px-2 py-1 font-mono text-[11px] shadow-lg" style="top:{i * RH + RH}px;left:{Math.min(width - 190, sx(r.q[2]))}px">
				<div class="text-muted">{r.label}{r.sub ? ` · ${r.sub}` : ''} · n={r.n}</div>
				<div class="text-ink">median {format(r.q[2])}</div>
				<div class="text-faint">IQR {format(r.q[1])}–{format(r.q[3])} · p10–p90 {format(r.q[0])}–{format(r.q[4])}</div>
			</div>
		{/if}
		<p class="mt-1 font-mono text-[10px] text-faint">thin line p10–p90 · bar p25–p75 · tick = median · log scale</p>
	{/if}
</div>
