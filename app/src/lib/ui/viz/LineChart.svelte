<script lang="ts" module>
	export interface Pt {
		x: number;
		y: number;
		lo?: number | null; // przedział (pasmo albo wąsy)
		hi?: number | null;
		note?: string; // dopisek w tooltipie, np. n=12
	}
	export interface Series {
		key: string;
		label: string;
		color: string;
		points: Pt[];
		dashed?: boolean;
		markers?: boolean; // false = sama linia (np. gładka krzywa modelu przy kind="linepoints")
		line?: boolean; // false = same punkty (np. obserwacje z przedziałami)
		r?: number; // promień punktu
		ring?: string; // obwódka wyróżnionego punktu
	}
</script>

<script lang="ts">
	// Wykres liniowy / punktowy w SVG, bez bibliotek: skala liniowa, log albo czas,
	// pasma/wąsy przedziałów, linia odniesienia, crosshair + tooltip, etykiety na końcach linii.
	let {
		series,
		kind = 'line',
		xScale = 'linear',
		xDomain,
		yDomain,
		xTicks,
		yTicks,
		xFormat = (v: number) => String(Math.round(v * 100) / 100),
		yFormat = (v: number) => String(Math.round(v * 100) / 100),
		xLabel,
		yLabel,
		ref,
		band = true,
		endNames = true, // nazwy serii przy końcach linii (na szerokim ekranie)
		height = 220,
		empty = 'not enough data yet'
	}: {
		series: Series[];
		kind?: 'line' | 'points' | 'linepoints' | 'step';
		xScale?: 'linear' | 'log' | 'time';
		xDomain?: [number, number];
		yDomain?: [number, number];
		xTicks?: number[];
		yTicks?: number[];
		xFormat?: (v: number) => string;
		yFormat?: (v: number) => string;
		xLabel?: string;
		yLabel?: string;
		ref?: { type: 'diagonal' } | { type: 'y'; value: number; label?: string };
		band?: boolean;
		endNames?: boolean;
		height?: number;
		empty?: string;
	} = $props();

	let width = $state(320);
	let hover = $state<{ px: number; py: number; rows: { s: Series; p: Pt }[]; x: number } | null>(null);

	const visible = $derived(series.filter((s) => s.points.length));
	const all = $derived(visible.flatMap((s) => s.points));
	const lines = $derived(kind !== 'points');
	// Na wąskich ekranach nie zabieramy 70px po prawej — legenda nad wykresem wystarczy
	const directLabels = $derived(endNames && width >= 480 && lines && visible.length >= 1 && visible.length <= 4 && kind !== 'step');

	const M = $derived({ l: width < 400 ? 38 : 46, r: directLabels ? 70 : 12, t: 10, b: xLabel ? 36 : 24 });
	const W = $derived(Math.max(120, width - M.l - M.r));
	const H = $derived(height - M.t - M.b);

	const xd = $derived.by((): [number, number] => {
		if (xDomain) return xDomain;
		if (!all.length) return [0, 1];
		let lo = Math.min(...all.map((p) => p.x));
		let hi = Math.max(...all.map((p) => p.x));
		if (xScale === 'time') return [lo - 43_200_000, hi + 43_200_000]; // pół dnia marginesu
		if (lo === hi) [lo, hi] = xScale === 'log' ? [lo / 2, hi * 2] : [lo - 1, hi + 1];
		return [lo, hi];
	});
	const yd = $derived.by((): [number, number] => {
		if (yDomain) return yDomain;
		if (!all.length) return [0, 1];
		const vals = all.flatMap((p) => [p.y, ...(band ? [p.lo, p.hi] : [])]).filter((v): v is number => typeof v === 'number');
		if (ref?.type === 'y') vals.push(ref.value);
		let lo = Math.min(0, ...vals);
		let hi = Math.max(...vals);
		if (lo === hi) hi = lo + 1;
		const pad = (hi - lo) * 0.06;
		return [lo < 0 ? lo - pad : lo, hi + pad];
	});

	const sx = (v: number) => {
		const [a, b] = xd;
		const t = xScale === 'log' ? (Math.log(Math.max(v, 1e-9)) - Math.log(a)) / (Math.log(b) - Math.log(a)) : (v - a) / (b - a);
		return M.l + Math.max(0, Math.min(1, t)) * W;
	};
	const sy = (v: number) => {
		const [a, b] = yd;
		return M.t + H - ((Math.max(a, Math.min(b, v)) - a) / (b - a)) * H;
	};

	function niceTicks([a, b]: [number, number], count = 5): number[] {
		const span = b - a;
		if (span <= 0) return [a];
		const raw = span / count;
		const mag = 10 ** Math.floor(Math.log10(raw));
		const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= count) ?? raw;
		const out: number[] = [];
		for (let v = Math.ceil(a / step) * step; v <= b + step * 1e-9; v += step) out.push(Math.round(v / step) * step);
		return out;
	}
	const xt = $derived.by(() => {
		if (xTicks) return xTicks.filter((v) => v >= xd[0] && v <= xd[1]);
		if (xScale === 'log') return [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000].filter((v) => v >= xd[0] && v <= xd[1]);
		const n = Math.max(2, Math.floor(W / 90));
		if (xScale === 'time') {
			// znaczniki w południe (tam leżą punkty dzienne), co pełną liczbę dni
			const DAY = 86_400_000;
			const step = Math.max(1, Math.ceil((xd[1] - xd[0]) / DAY / n)) * DAY;
			const first = new Date(xd[0]);
			first.setHours(12, 0, 0, 0);
			if (first.getTime() < xd[0]) first.setDate(first.getDate() + 1);
			const out: number[] = [];
			for (let t = first.getTime(); t <= xd[1]; t += step) out.push(t);
			return out;
		}
		return niceTicks(xd, n);
	});
	const yt = $derived(yTicks ?? niceTicks(yd, Math.max(2, Math.floor(H / 40))));

	function pathOf(s: Series) {
		const pts = [...s.points].sort((a, b) => a.x - b.x);
		if (kind === 'step') {
			return pts.map((p, i) => (i === 0 ? `M${sx(p.x)},${sy(p.y)}` : `H${sx(p.x)}V${sy(p.y)}`)).join('');
		}
		return pts.map((p, i) => `${i ? 'L' : 'M'}${sx(p.x)},${sy(p.y)}`).join('');
	}
	function bandOf(s: Series) {
		const pts = [...s.points].filter((p) => typeof p.lo === 'number' && typeof p.hi === 'number').sort((a, b) => a.x - b.x);
		if (pts.length < 2) return '';
		return pts.map((p, i) => `${i ? 'L' : 'M'}${sx(p.x)},${sy(p.hi!)}`).join('') + [...pts].reverse().map((p) => `L${sx(p.x)},${sy(p.lo!)}`).join('') + 'Z';
	}

	// etykiety na końcach linii, rozsunięte, żeby nie nachodziły
	const endLabels = $derived.by(() => {
		if (!directLabels) return [];
		const items = visible.map((s) => {
			const last = [...s.points].sort((a, b) => a.x - b.x).at(-1)!;
			return { s, y: sy(last.y), x: sx(last.x) };
		});
		items.sort((a, b) => a.y - b.y);
		for (let i = 1; i < items.length; i++) if (items[i].y - items[i - 1].y < 13) items[i].y = items[i - 1].y + 13;
		return items;
	});

	function onmove(e: PointerEvent) {
		const svg = e.currentTarget as SVGSVGElement;
		const r = svg.getBoundingClientRect();
		const px = e.clientX - r.left;
		const py = e.clientY - r.top;
		if (!all.length) return (hover = null);
		if (kind === 'points') {
			let best: { s: Series; p: Pt; d: number } | null = null;
			for (const s of visible)
				for (const p of s.points) {
					const d = Math.hypot(sx(p.x) - px, sy(p.y) - py);
					if (d < 28 && (!best || d < best.d)) best = { s, p, d };
				}
			hover = best ? { px: sx(best.p.x), py: sy(best.p.y), rows: [{ s: best.s, p: best.p }], x: best.p.x } : null;
			return;
		}
		// najbliższy x spośród wszystkich punktów, potem wartość każdej serii w tym x (jeśli ma tam punkt)
		let bx = all[0].x;
		for (const p of all) if (Math.abs(sx(p.x) - px) < Math.abs(sx(bx) - px)) bx = p.x;
		const rows = visible
			.map((s) => {
				let best: Pt | null = null;
				for (const p of s.points) if (!best || Math.abs(sx(p.x) - sx(bx)) < Math.abs(sx(best.x) - sx(bx))) best = p;
				return best && Math.abs(sx(best.x) - sx(bx)) < 6 ? { s, p: best } : null;
			})
			.filter((r): r is { s: Series; p: Pt } => r !== null);
		hover = { px: sx(bx), py, rows, x: bx };
	}
</script>

<div class="relative w-full min-w-0 overflow-hidden" bind:clientWidth={width}>
	{#if yLabel}<p class="mb-1 text-[11px] tabular-nums text-faint">↑ {yLabel}</p>{/if}
	{#if visible.length >= 2}
		<div class="mb-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] tabular-nums text-muted">
			{#each visible as s (s.key)}
				<span class="inline-flex items-center gap-1.5">
					{#if lines && s.line !== false}<span class="inline-block h-[2px] w-3.5 rounded" style="background:{s.color}"></span>{:else}<span class="inline-block h-2 w-2 rounded-full" style="background:{s.color}"></span>{/if}
					{s.label}
				</span>
			{/each}
		</div>
	{/if}
	{#if !all.length}
		<div class="flex items-center justify-center rounded-lg border border-dashed border-line text-xs text-faint" style="height:{height}px">{empty}</div>
	{:else}
		<svg
			{width}
			{height}
			class="block w-full max-w-full touch-pan-y select-none"
			role="img"
			aria-label={series.map((s) => s.label).join(', ')}
			onpointerdown={onmove}
			onpointermove={onmove}
			onpointerleave={() => (hover = null)}
		>
			<!-- siatka i osie -->
			{#each yt as v (v)}
				<line x1={M.l} x2={M.l + W} y1={sy(v)} y2={sy(v)} stroke="var(--viz-grid)" stroke-width="1" />
				<text x={M.l - 6} y={sy(v)} dy="0.32em" text-anchor="end" class="fill-faint text-[11px] tabular-nums">{yFormat(v)}</text>
			{/each}
			{#each xt as v (v)}
				<text x={sx(v)} y={M.t + H + 14} text-anchor="middle" class="fill-faint text-[11px] tabular-nums">{xFormat(v)}</text>
			{/each}
			<line x1={M.l} x2={M.l + W} y1={M.t + H} y2={M.t + H} stroke="var(--viz-axis)" stroke-width="1" />
			{#if xLabel}<text x={M.l + W / 2} y={height - 4} text-anchor="middle" class="fill-faint text-[11px] tabular-nums">{xLabel}</text>{/if}

			{#if ref?.type === 'diagonal'}
				<line x1={sx(Math.max(xd[0], yd[0]))} y1={sy(Math.max(xd[0], yd[0]))} x2={sx(Math.min(xd[1], yd[1]))} y2={sy(Math.min(xd[1], yd[1]))} stroke="var(--viz-axis)" stroke-dasharray="4 4" />
			{:else if ref?.type === 'y'}
				<line x1={M.l} x2={M.l + W} y1={sy(ref.value)} y2={sy(ref.value)} stroke="var(--viz-axis)" stroke-width="1.5" stroke-dasharray={ref.value === 0 ? undefined : '4 4'} />
				{#if ref.label}<text x={M.l + 4} y={sy(ref.value) - 4} class="fill-faint text-[11px] tabular-nums">{ref.label}</text>{/if}
			{/if}

			{#each visible as s (s.key)}
				{#if band && lines && visible.length <= 2}
					<path d={bandOf(s)} fill={s.color} opacity="0.14" />
				{/if}
				{#if lines && s.line !== false}
					<path d={pathOf(s)} fill="none" stroke={s.color} stroke-width="2" stroke-linejoin="round" stroke-linecap="round" stroke-dasharray={s.dashed ? '5 4' : undefined} />
				{/if}
				{#if (kind === 'points' || kind === 'linepoints') && s.markers !== false}
					{#each s.points as p, i (i)}
						{#if band && typeof p.lo === 'number' && typeof p.hi === 'number'}
							<line x1={sx(p.x)} x2={sx(p.x)} y1={sy(p.lo)} y2={sy(p.hi)} stroke={s.color} stroke-width="1.5" opacity="0.7" />
						{/if}
						<circle cx={sx(p.x)} cy={sy(p.y)} r={s.r ?? 4} fill={s.color} stroke={s.ring ?? 'var(--panel)'} stroke-width="2" />
					{/each}
				{/if}
			{/each}

			{#each endLabels as l (l.s.key)}
				<line x1={l.x + 4} x2={l.x + 10} y1={l.y} y2={l.y} stroke={l.s.color} stroke-width="2" />
				<text x={l.x + 13} y={l.y} dy="0.32em" class="fill-muted text-[11px] tabular-nums">{l.s.label}</text>
			{/each}

			{#if hover}
				{#if kind !== 'points'}<line x1={hover.px} x2={hover.px} y1={M.t} y2={M.t + H} stroke="var(--viz-axis)" stroke-width="1" />{/if}
				{#each hover.rows as r (r.s.key)}
					<circle cx={sx(r.p.x)} cy={sy(r.p.y)} r="5" fill={r.s.color} stroke="var(--panel)" stroke-width="2" />
				{/each}
			{/if}
		</svg>
		{#if hover && hover.rows.length}
			{@const tipLeft = hover.px > width * 0.55 ? Math.max(4, hover.px - 176) : Math.min(Math.max(4, width - 176), hover.px + 12)}
			<div
				class="pointer-events-none absolute z-10 w-42 max-w-[calc(100%-8px)] rounded-lg border border-line bg-panel px-2.5 py-1.5 text-[11px] tabular-nums shadow-lg"
				style="top:{Math.max(0, Math.min(height - 56, hover.py - 10)) + (visible.length >= 2 ? 24 : 0) + (yLabel ? 16 : 0)}px;left:{tipLeft}px"
			>
				<div class="mb-1 text-faint">{xFormat(hover.x)}</div>
				{#each hover.rows as r (r.s.key)}
					<div class="flex items-center gap-1.5 text-ink">
						<span class="inline-block h-2 w-2 shrink-0 rounded-full" style="background:{r.s.color}"></span>
						<span class="text-muted">{r.s.label}</span>
						<span class="ml-auto pl-2">{yFormat(r.p.y)}</span>
					</div>
					{#if typeof r.p.lo === 'number' && typeof r.p.hi === 'number'}<div class="pl-3.5 text-faint">95% {yFormat(r.p.lo)}–{yFormat(r.p.hi)}</div>{/if}
					{#if r.p.note}<div class="pl-3.5 text-faint">{r.p.note}</div>{/if}
				{/each}
			</div>
		{/if}
	{/if}
</div>
