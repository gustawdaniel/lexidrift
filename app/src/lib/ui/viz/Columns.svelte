<script lang="ts">
	// Kolumny (histogram) w SVG: zaokrąglony koniec od strony danych, 2px przerwy, tooltip na każdej kolumnie.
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

	let width = $state(300);
	let hover = $state<number | null>(null);
	const M = { l: 4, r: 4, t: 6, b: 16 };
	const top = $derived(max ?? Math.max(1e-9, ...items.map((i) => i.value)));
	const H = $derived(height - M.t - M.b);
	const slot = $derived(items.length ? (width - M.l - M.r) / items.length : 0);
	const bw = $derived(Math.max(1, slot - 2));

	function bar(i: number, v: number) {
		const h = v > 0 ? Math.max(2, (v / top) * H) : 0;
		const x = M.l + i * slot + 1;
		const y = M.t + H - h;
		const r = Math.min(4, bw / 2, h);
		return `M${x},${M.t + H}V${y + r}Q${x},${y} ${x + r},${y}H${x + bw - r}Q${x + bw},${y} ${x + bw},${y + r}V${M.t + H}Z`;
	}
</script>

<div class="relative w-full" bind:clientWidth={width}>
	{#if title}<p class="mb-1 font-mono text-[11px] text-muted">{title}</p>{/if}
	<svg {width} {height} class="block" role="img" aria-label={title ?? 'histogram'} onpointerleave={() => (hover = null)}>
		<line x1={M.l} x2={width - M.r} y1={M.t + H} y2={M.t + H} stroke="var(--viz-axis)" />
		{#each items as it, i (i)}
			<path d={bar(i, it.value)} fill={color} opacity={hover === null || hover === i ? 1 : 0.55} />
			<!-- strefa najechania większa niż słupek -->
			<rect x={M.l + i * slot} y={M.t} width={slot} height={H} fill="transparent" role="presentation" onpointerenter={() => (hover = i)} />
			{#if i % labelEvery === 0}
				<text x={M.l + i * slot + slot / 2} y={height - 3} text-anchor="middle" class="fill-faint font-mono text-[9px]">{it.label}</text>
			{/if}
		{/each}
	</svg>
	{#if hover !== null && items[hover]}
		{@const it = items[hover]}
		<div
			class="pointer-events-none absolute z-10 rounded-md border border-line bg-panel px-2 py-1 font-mono text-[11px] whitespace-nowrap shadow-lg"
			style="top:0;{M.l + hover * slot > width * 0.6 ? `right:${width - (M.l + hover * slot)}px` : `left:${M.l + (hover + 1) * slot + 4}px`}"
		>
			<div class="text-faint">{it.label}</div>
			<div class="text-ink">{format(it.value)}</div>
			{#if it.note}<div class="text-faint">{it.note}</div>{/if}
		</div>
	{/if}
</div>
