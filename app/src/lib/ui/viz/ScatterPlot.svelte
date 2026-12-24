<script lang="ts" module>
	export interface ScatterPoint {
		id: string;
		x: number;
		y: number;
		r?: number;
		color: string;
		ring?: string; // np. obwódka dla pijawek (lapses >= 2)
		label: string;
		detail: string;
		href?: string; // opcjonalny link: historia słowa (/words/word) albo zewnętrzny
	}
	export interface QuadrantLabels {
		tl: string;
		tr: string;
		bl: string;
		br: string;
	}
</script>

<script lang="ts">
	// Wykres punktowy (przestrzeń fazowa FSRS: Stabilność S vs Trudność D) z kwadrantami i obsługą dotyku.
	let {
		points,
		xScale = 'log',
		xDomain = [0.05, 60],
		yDomain = [1, 10],
		xTicks = [0.1, 0.5, 1, 3, 7, 21, 60],
		yTicks = [1, 3, 5, 7, 9, 10],
		xRef,
		yRef,
		quadrants,
		xFormat = (v: number) => (v < 1 ? `${Math.round(v * 24)}h` : `${v}d`),
		yFormat = (v: number) => String(v),
		xLabel = 'stability S (log)',
		yLabel = 'difficulty D (1–10)',
		height = 280,
		empty = 'not enough cards yet',
		label = 'FSRS stability vs difficulty phase space',
		legend = 'tap or hover any word · red ring = leech (lapses ≥ 2) · dot size = reps'
	}: {
		points: ScatterPoint[];
		xScale?: 'linear' | 'log';
		xDomain?: [number, number];
		yDomain?: [number, number];
		xTicks?: number[];
		yTicks?: number[];
		xRef?: number;
		yRef?: number;
		quadrants?: QuadrantLabels;
		xFormat?: (v: number) => string;
		yFormat?: (v: number) => string;
		xLabel?: string;
		yLabel?: string;
		height?: number;
		empty?: string;
		label?: string;
		legend?: string;
	} = $props();

	let width = $state(320);
	let hovered = $state<ScatterPoint | null>(null);
	let pinned = $state<ScatterPoint | null>(null);
	const picked = $derived(pinned ?? hovered);

	const M = $derived({ l: width < 400 ? 34 : 42, r: 12, t: 12, b: 34 });
	const W = $derived(Math.max(140, width - M.l - M.r));
	const H = $derived(height - M.t - M.b);

	const sx = (v: number) => {
		const [a, b] = xDomain;
		const clamped = Math.max(a, Math.min(b, v));
		const t = xScale === 'log' ? (Math.log(Math.max(clamped, 1e-6)) - Math.log(a)) / (Math.log(b) - Math.log(a)) : (clamped - a) / (b - a);
		return M.l + Math.max(0, Math.min(1, t)) * W;
	};
	const sy = (v: number) => {
		const [a, b] = yDomain;
		const clamped = Math.max(a, Math.min(b, v));
		return M.t + H - ((clamped - a) / (b - a)) * H;
	};
	const visibleXTicks = $derived(width < 400 ? xTicks.filter((_, i) => i % 2 === 0 || i === xTicks.length - 1) : xTicks);

	function nearestPoint(e: PointerEvent): ScatterPoint | null {
		if (!points.length) return null;
		const svg = e.currentTarget as SVGSVGElement;
		const r = svg.getBoundingClientRect();
		const px = e.clientX - r.left;
		const py = e.clientY - r.top;
		let best: { p: ScatterPoint; d: number } | null = null;
		for (const p of points) {
			const d = Math.hypot(sx(p.x) - px, sy(p.y) - py);
			if (d < 28 && (!best || d < best.d)) best = { p, d };
		}
		return best?.p ?? null;
	}

	function onmove(e: PointerEvent) {
		hovered = nearestPoint(e);
	}

	function ondown(e: PointerEvent) {
		const hit = nearestPoint(e);
		pinned = hit && pinned?.id === hit.id ? null : hit;
	}
</script>

<div class="relative w-full min-w-0 overflow-hidden" bind:clientWidth={width}>
	{#if yLabel}<p class="mb-1 text-[11px] tabular-nums text-faint">↑ {yLabel}</p>{/if}
	{#if !points.length}
		<div class="flex items-center justify-center rounded-lg border border-dashed border-line text-xs text-faint" style="height:{height}px">{empty}</div>
	{:else}
		<svg
			{width}
			{height}
			class="block w-full max-w-full touch-pan-y select-none"
			role="img"
			aria-label={label}
			onpointerdown={ondown}
			onpointermove={onmove}
			onpointerleave={() => (hovered = null)}
		>
			<!-- strefa pijawek (lewy górny kwadrant) delikatnie podświetlona -->
			{#if xRef !== undefined && yRef !== undefined}
				<rect x={M.l} y={M.t} width={Math.max(0, sx(xRef) - M.l)} height={Math.max(0, sy(yRef) - M.t)} fill="var(--viz-neg)" opacity="0.06" />
				<rect x={sx(xRef)} y={sy(yRef)} width={Math.max(0, M.l + W - sx(xRef))} height={Math.max(0, M.t + H - sy(yRef))} fill="var(--viz-pos)" opacity="0.05" />
			{/if}

			<!-- siatka -->
			{#each yTicks as v (v)}
				<line x1={M.l} x2={M.l + W} y1={sy(v)} y2={sy(v)} stroke="var(--viz-grid)" stroke-width="1" />
				<text x={M.l - 6} y={sy(v)} dy="0.32em" text-anchor="end" class="fill-faint text-[11px] tabular-nums">{yFormat(v)}</text>
			{/each}
			{#each visibleXTicks as v (v)}
				<line x1={sx(v)} x2={sx(v)} y1={M.t} y2={M.t + H} stroke="var(--viz-grid)" stroke-width="1" />
				<text x={sx(v)} y={M.t + H + 14} text-anchor="middle" class="fill-faint text-[11px] tabular-nums">{xFormat(v)}</text>
			{/each}
			<line x1={M.l} x2={M.l + W} y1={M.t + H} y2={M.t + H} stroke="var(--viz-axis)" stroke-width="1" />
			<text x={M.l + W / 2} y={height - 4} text-anchor="middle" class="fill-faint text-[11px] tabular-nums">{xLabel}</text>

			<!-- linie podziału kwadrantów -->
			{#if xRef !== undefined}
				<line x1={sx(xRef)} x2={sx(xRef)} y1={M.t} y2={M.t + H} stroke="var(--viz-axis)" stroke-width="1.2" stroke-dasharray="4 4" />
			{/if}
			{#if yRef !== undefined}
				<line x1={M.l} x2={M.l + W} y1={sy(yRef)} y2={sy(yRef)} stroke="var(--viz-axis)" stroke-width="1.2" stroke-dasharray="4 4" />
			{/if}

			{#if quadrants}
				<text x={M.l + 5} y={M.t + 12} class="fill-bad text-[9px] opacity-80">{quadrants.tl}</text>
				<text x={M.l + W - 5} y={M.t + 12} text-anchor="end" class="fill-faint text-[9px]">{quadrants.tr}</text>
				<text x={M.l + 5} y={M.t + H - 5} class="fill-faint text-[9px]">{quadrants.bl}</text>
				<text x={M.l + W - 5} y={M.t + H - 5} text-anchor="end" class="fill-ok text-[9px] opacity-85">{quadrants.br}</text>
			{/if}

			<!-- punkty (słowa) -->
			{#each points as p (p.id)}
				{@const cx = sx(p.x)}
				{@const cy = sy(p.y)}
				{@const isPicked = picked?.id === p.id}
				<circle
					{cx}
					{cy}
					r={isPicked ? (p.r ?? 4.5) + 2 : (p.r ?? 4.5)}
					fill={p.color}
					fill-opacity={picked && !isPicked ? 0.45 : 0.85}
					stroke={isPicked ? 'var(--ink)' : (p.ring ?? 'var(--panel)')}
					stroke-width={isPicked ? 2 : p.ring ? 1.8 : 1.2}
				/>
			{/each}
		</svg>
		<div class="mt-1.5 min-h-6 text-[11px] tabular-nums text-faint">
			{#if picked}
				<div class="flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded-md bg-sunken px-2 py-1 text-ink">
					<span class="inline-block h-2.5 w-2.5 shrink-0 rounded-full" style="background:{picked.color}"></span>
					{#if picked.href}
						<a href={picked.href} target={picked.href.startsWith('/') ? undefined : '_blank'} rel="noopener noreferrer" class="font-medium text-accent hover:underline" title="Open this word">{picked.label} →</a>
					{:else}
						<span class="font-medium">{picked.label}</span>
					{/if}
					<span class="text-muted">{picked.detail}</span>
				</div>
			{:else}
				<span class="text-[11px]">{legend}</span>
			{/if}
		</div>
	{/if}
</div>
