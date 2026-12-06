<script lang="ts">
	// Poziome słupki rozbieżne od zera: w prawo (niebieski) = lepiej niż oczekiwano, w lewo (czerwony) = gorzej. Wąsy = 95% CI.
	export interface DivRow {
		key: string;
		label: string;
		value: number | null;
		lo?: number | null;
		hi?: number | null;
		note?: string;
	}
	let {
		rows,
		format = (v: number) => v.toFixed(2),
		posLabel = 'better than expected',
		negLabel = 'worse than expected'
	}: { rows: DivRow[]; format?: (v: number) => string; posLabel?: string; negLabel?: string } = $props();

	let width = $state(500);
	const L = 90;
	const R = 70;
	const RH = 26;
	const W = $derived(Math.max(100, width - L - R));
	const ext = $derived(Math.max(0.02, ...rows.flatMap((r) => [r.value, r.lo, r.hi]).filter((v): v is number => typeof v === 'number').map(Math.abs)) * 1.1);
	const sx = (v: number) => L + ((v + ext) / (2 * ext)) * W;
	const height = $derived(rows.length * RH + 18);
</script>

<div class="w-full" bind:clientWidth={width}>
	<svg {width} {height} class="block" role="img" aria-label="surplus vs expectation">
		<text x={sx(-ext)} y={10} class="fill-faint font-mono text-[10px]">← {negLabel}</text>
		<text x={sx(ext)} y={10} text-anchor="end" class="fill-faint font-mono text-[10px]">{posLabel} →</text>
		{#each rows as r, i (r.key)}
			{@const y = 18 + i * RH + RH / 2}
			<text x={L - 8} y={y} dy="0.32em" text-anchor="end" class="fill-muted font-mono text-[11px]">{r.label}</text>
			{#if r.value !== null}
				{@const x0 = sx(0)}
				{@const x1 = sx(r.value)}
				<rect x={Math.min(x0, x1)} y={y - 7} width={Math.max(2, Math.abs(x1 - x0))} height="14" rx="3" fill={r.value >= 0 ? 'var(--viz-pos)' : 'var(--viz-neg)'}>
					<title>{r.label}: {format(r.value)}{r.note ? ` · ${r.note}` : ''}</title>
				</rect>
				{#if typeof r.lo === 'number' && typeof r.hi === 'number'}
					<line x1={sx(r.lo)} x2={sx(r.hi)} y1={y} y2={y} stroke="var(--ink)" stroke-width="1.5" opacity="0.55" />
					<line x1={sx(r.lo)} x2={sx(r.lo)} y1={y - 4} y2={y + 4} stroke="var(--ink)" stroke-width="1.5" opacity="0.55" />
					<line x1={sx(r.hi)} x2={sx(r.hi)} y1={y - 4} y2={y + 4} stroke="var(--ink)" stroke-width="1.5" opacity="0.55" />
				{/if}
				<text x={width - R + 6} y={y} dy="0.32em" class="fill-ink font-mono text-[11px]">{format(r.value)}</text>
			{:else}
				<text x={sx(0) + 6} y={y} dy="0.32em" class="fill-faint font-mono text-[10px]">no data</text>
			{/if}
		{/each}
		<line x1={sx(0)} x2={sx(0)} y1={16} y2={height} stroke="var(--viz-axis)" stroke-width="1.5" />
	</svg>
</div>
