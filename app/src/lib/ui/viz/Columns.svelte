<script lang="ts">
	// Kolumny (histogram) w SVG: zaokrąglony koniec od strony danych, 2px przerwy, opis aktywnej kolumny (hover i dotyk).
	export interface Column {
		label: string;
		value: number;
		note?: string;
	}
	let {
		items,
		color = 'var(--accent)',
		height = 120,
		format = (v: number) => String(Math.round(v * 10) / 10),
		labelEvery = 1,
		max,
		title
	}: {
		items: Column[];
		color?: string;
		height?: number;
		format?: (v: number) => string;
		labelEvery?: number;
		max?: number;
		title?: string;
	} = $props();

	let width = $state(280);
	let hover = $state<number | null>(null);
	const M = { l: 4, r: 4, t: 6, b: 18 };
	const top = $derived(max ?? Math.max(1e-9, ...items.map((i) => i.value)));
	const H = $derived(height - M.t - M.b);
	const slot = $derived(items.length ? (width - M.l - M.r) / items.length : 0);
	const bw = $derived(Math.max(1, slot - 2));
	const step = $derived.by(() => {
		const auto = items.length ? Math.max(1, Math.ceil((items.length * 30) / Math.max(160, width))) : 1;
		return Math.max(labelEvery, auto);
	});
	const picked = $derived(hover !== null ? items[hover] ?? null : null);

	function bar(i: number, v: number) {
		const h = v > 0 ? Math.max(2, (v / top) * H) : 0;
		const x = M.l + i * slot + 1;
		const y = M.t + H - h;
		const r = Math.min(4, bw / 2, h);
		return `M${x},${M.t + H}V${y + r}Q${x},${y} ${x + r},${y}H${x + bw - r}Q${x + bw},${y} ${x + bw},${y + r}V${M.t + H}Z`;
	}
</script>

<div class="relative w-full min-w-0 overflow-hidden" bind:clientWidth={width}>
	<div class="mb-1 flex min-h-4 flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
		{#if title}<span class="text-muted">{title}</span>{/if}
		{#if picked}
			<span class="ml-auto text-[10px] text-ink">{picked.label}: {format(picked.value)}{#if picked.note} <span class="text-faint">· {picked.note}</span>{/if}</span>
		{/if}
	</div>
	<svg {width} {height} class="block w-full max-w-full" role="img" aria-label={title ?? 'histogram'} onpointerleave={() => (hover = null)}>
		<line x1={M.l} x2={width - M.r} y1={M.t + H} y2={M.t + H} stroke="var(--viz-axis)" />
		{#each items as it, i (i)}
			<path d={bar(i, it.value)} fill={color} opacity={hover === null || hover === i ? 1 : 0.5} />
			<!-- strefa najechania/tapnięcia większa niż słupek -->
			<rect
				x={M.l + i * slot}
				y={M.t}
				width={slot}
				height={H}
				fill="transparent"
				role="presentation"
				onpointerenter={() => (hover = i)}
				onpointerdown={() => (hover = hover === i ? null : i)}
			/>
			{#if i % step === 0}
				<text x={M.l + i * slot + slot / 2} y={height - 3} text-anchor="middle" class="fill-faint font-mono text-[9px]">{it.label}</text>
			{/if}
		{/each}
	</svg>
</div>
