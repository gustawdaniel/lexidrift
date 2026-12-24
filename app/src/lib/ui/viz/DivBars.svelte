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

	let width = $state(320);
	let active = $state<string | null>(null);
	const compact = $derived(width < 430);
	const L = $derived(compact ? 62 : 90);
	const R = $derived(compact ? 56 : 70);
	const RH = 28;
	const W = $derived(Math.max(100, width - L - R));
	const ext = $derived(Math.max(0.02, ...rows.flatMap((r) => [r.value, r.lo, r.hi]).filter((v): v is number => typeof v === 'number').map(Math.abs)) * 1.1);
	const sx = (v: number) => L + ((v + ext) / (2 * ext)) * W;
	const height = $derived(rows.length * RH + 20);
	const picked = $derived(active ? rows.find((r) => r.key === active) ?? null : null);
</script>

<div class="w-full min-w-0 overflow-hidden" bind:clientWidth={width}>
	<svg {width} {height} class="block w-full max-w-full" role="img" aria-label="surplus vs expectation" onpointerleave={() => (active = null)}>
		<text x={sx(-ext)} y={11} class="fill-faint text-[11px] tabular-nums">← {compact ? 'worse' : negLabel}</text>
		<text x={sx(ext)} y={11} text-anchor="end" class="fill-faint text-[11px] tabular-nums">{compact ? 'better' : posLabel} →</text>
		{#each rows as r, i (r.key)}
			{@const y = 20 + i * RH + RH / 2}
			<text x={L - 6} y={y} dy="0.32em" text-anchor="end" class="fill-muted text-[11px] tabular-nums">{r.label}</text>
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
				<text x={width - R + 6} y={y} dy="0.32em" class="fill-ink text-[11px] tabular-nums">{format(r.value)}</text>
			{:else}
				<text x={sx(0) + 6} y={y} dy="0.32em" class="fill-faint text-[11px] tabular-nums">no data</text>
			{/if}
			<rect
				x={0}
				y={20 + i * RH}
				{width}
				height={RH}
				fill="transparent"
				role="presentation"
				onpointerenter={() => (active = r.key)}
				onpointerdown={() => (active = active === r.key ? null : r.key)}
			/>
		{/each}
		<line x1={sx(0)} x2={sx(0)} y1={18} y2={height} stroke="var(--viz-axis)" stroke-width="1.5" />
	</svg>
	{#if picked && picked.note}
		<p class="mt-1 text-[11px] tabular-nums text-muted">{picked.label}: {picked.value === null ? '—' : format(picked.value)} · {picked.note}</p>
	{/if}
</div>
