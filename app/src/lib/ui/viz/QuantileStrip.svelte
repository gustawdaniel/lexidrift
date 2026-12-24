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
		scale = 'log',
		domain = [500, 60_000],
		ticks = [500, 1000, 2000, 5000, 10_000, 20_000, 60_000],
		format = (v: number) => `${v / 1000}s`,
		caption
	}: {
		rows: StripRow[];
		scale?: 'log' | 'linear';
		domain?: [number, number];
		ticks?: number[];
		format?: (v: number) => string;
		caption?: string;
	} = $props();

	let width = $state(320);
	let hover = $state<string | null>(null);
	const compact = $derived(width < 430);
	const L = $derived(compact ? 92 : 120);
	const R = 12;
	const RH = 24;
	const W = $derived(Math.max(100, width - L - R));
	const visibleTicks = $derived(
		compact && ticks.length > 5
			? ticks.filter((_, i) => i % 2 === 0 || i === ticks.length - 1)
			: ticks
	);
	const sx = (v: number) => {
		const [a, b] = domain;
		const t = scale === 'log' ? (Math.log(Math.max(v, 1e-6)) - Math.log(a)) / (Math.log(b) - Math.log(a)) : (v - a) / (b - a);
		return L + Math.max(0, Math.min(1, t)) * W;
	};
	const height = $derived(rows.length * RH + 22);
</script>

<div class="relative w-full min-w-0 overflow-hidden" bind:clientWidth={width}>
	{#if !rows.length}
		<div class="flex h-24 items-center justify-center rounded-lg border border-dashed border-line text-xs text-faint">not enough data yet</div>
	{:else}
		<svg {width} {height} class="block w-full max-w-full" role="img" aria-label="quantiles" onpointerleave={() => (hover = null)}>
			{#each visibleTicks as t (t)}
				<line x1={sx(t)} x2={sx(t)} y1={0} y2={rows.length * RH} stroke="var(--viz-grid)" />
				<text x={sx(t)} y={rows.length * RH + 15} text-anchor="middle" class="fill-faint text-[11px] tabular-nums">{format(t)}</text>
			{/each}
			{#each rows as r, i (r.key)}
				{@const y = i * RH + RH / 2}
				<text x={L - 6} y={y} dy="0.32em" text-anchor="end" class="fill-muted text-[11px] tabular-nums">{r.label}{r.sub ? ` · ${r.sub}` : ''}</text>
				<line x1={sx(r.q[0])} x2={sx(r.q[4])} y1={y} y2={y} stroke={r.color} stroke-width="2" opacity="0.6" />
				<rect x={sx(r.q[1])} y={y - 5} width={Math.max(2, sx(r.q[3]) - sx(r.q[1]))} height="10" rx="3" fill={r.color} />
				<line x1={sx(r.q[2])} x2={sx(r.q[2])} y1={y - 8} y2={y + 8} stroke="var(--ink)" stroke-width="2" />
				<rect
					x={0}
					y={i * RH}
					{width}
					height={RH}
					fill="transparent"
					role="presentation"
					onpointerenter={() => (hover = r.key)}
					onpointerdown={() => (hover = hover === r.key ? null : r.key)}
				/>
			{/each}
		</svg>
		{#if hover}
			{@const r = rows.find((x) => x.key === hover)}
			{#if r}
				<div class="mt-1.5 rounded-md border border-line bg-sunken px-2.5 py-1.5 text-[11px] tabular-nums">
					<span class="text-muted">{r.label}{r.sub ? ` · ${r.sub}` : ''} (n={r.n}):</span>
					<span class="text-ink"> median {format(r.q[2])}</span>
					<span class="text-faint"> · IQR {format(r.q[1])}–{format(r.q[3])} · p10–p90 {format(r.q[0])}–{format(r.q[4])}</span>
				</div>
			{/if}
		{/if}
		<p class="mt-1 text-[11px] tabular-nums text-faint">{caption ?? `thin line p10–p90 · bar p25–p75 · tick = median · ${scale} scale (tap row for exact numbers)`}</p>
	{/if}
</div>
