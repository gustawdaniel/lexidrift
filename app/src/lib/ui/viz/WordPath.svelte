<script lang="ts" module>
	export interface PathPoint {
		s: number; // stabilność w dniach
		d: number; // trudność 1–10
		ok?: boolean;
		note: string;
		now?: boolean; // skutek odpowiedzi, która jest teraz na ekranie
	}
	// Zakres z danych, nie mniej niż 2 stopnie trudności i dziesięciokrotność czasu: inaczej drobna zmiana wygląda jak przepaść
	export function pathDomain(points: PathPoint[]): { s: [number, number]; d: [number, number] } {
		const s = points.map((p) => Math.log10(Math.max(p.s, 0.02)));
		const d = points.map((p) => p.d);
		const widen = (v: number[], min: number, lo: number, hi: number): [number, number] => {
			const mid = (Math.min(...v) + Math.max(...v)) / 2;
			const half = Math.max(min, (Math.max(...v) - Math.min(...v)) * 1.25) / 2;
			return [Math.max(lo, mid - half), Math.min(hi, mid + half)];
		};
		return { s: widen(s, 1, -2, 4), d: widen(d, 2, 0.8, 10.2) };
	}
</script>

<script lang="ts">
	// Droga słowa po płaszczyźnie stabilność–trudność: każda strzałka to jedna powtórka
	let { points, height = 210, format }: { points: PathPoint[]; height?: number; format: (days: number) => string } = $props();

	const uid = $props.id();
	let width = $state(320);
	let picked = $state<number | null>(null);
	const M = { l: 30, r: 14, t: 12, b: 34 };
	const W = $derived(Math.max(120, width - M.l - M.r));
	const H = $derived(height - M.t - M.b);
	const dom = $derived(pathDomain(points));
	const sx = (v: number) => M.l + ((Math.log10(Math.max(v, 0.02)) - dom.s[0]) / (dom.s[1] - dom.s[0])) * W;
	const sy = (v: number) => M.t + H - ((v - dom.d[0]) / (dom.d[1] - dom.d[0])) * H;
	const xTicks = $derived([1 / 24, 0.25, 1, 3, 7, 30, 90, 365, 1825].filter((v) => Math.log10(v) >= dom.s[0] && Math.log10(v) <= dom.s[1]));
	const yTicks = $derived([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].filter((v) => v >= dom.d[0] && v <= dom.d[1] && (dom.d[1] - dom.d[0] < 5 || v % 2 === 0)));

	// strzałka kończy się przed kropką; bardzo krótki krok zostaje bez strzałki, bo kropki i tak się stykają
	const arrows = $derived(
		points.slice(1).flatMap((p, i) => {
			const a = points[i];
			const [x1, y1, x2, y2] = [sx(a.s), sy(a.d), sx(p.s), sy(p.d)];
			const len = Math.hypot(x2 - x1, y2 - y1);
			if (len < 14) return [];
			const k = 6 / len;
			return [{ x1: x1 + (x2 - x1) * k, y1: y1 + (y2 - y1) * k, x2: x2 - (x2 - x1) * k, y2: y2 - (y2 - y1) * k, now: p.now, age: points.length - 2 - i }];
		})
	);
	const shown = $derived(points[picked ?? points.length - 1]);

	function pick(e: PointerEvent) {
		const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
		let best = { i: -1, d: 28 };
		points.forEach((p, i) => {
			const d = Math.hypot(sx(p.s) - (e.clientX - r.left), sy(p.d) - (e.clientY - r.top));
			if (d <= best.d) best = { i, d };
		});
		picked = best.i < 0 ? null : best.i;
	}
</script>

<div class="w-full min-w-0 overflow-hidden" bind:clientWidth={width}>
	<p class="mb-1 text-[11px] text-faint">↑ difficulty (1 easy, 10 hard)</p>
	<svg {width} {height} class="block w-full max-w-full touch-pan-y select-none" role="img" aria-label="Path of this word: memory length and difficulty after each review" onpointerdown={pick} onpointermove={pick} onpointerleave={() => (picked = null)}>
		<defs>
			{#each [['old', 'var(--muted)'], ['now', 'var(--accent)']] as [name, color] (name)}
				<marker id="{uid}-{name}" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse" orient="auto"><path d="M0,0L8,4L0,8Z" fill={color} /></marker>
			{/each}
		</defs>
		{#each yTicks as v (v)}
			<line x1={M.l} x2={M.l + W} y1={sy(v)} y2={sy(v)} stroke="var(--viz-grid)" />
			<text x={M.l - 6} y={sy(v)} dy="0.32em" text-anchor="end" class="fill-faint text-[11px] tabular-nums">{v}</text>
		{/each}
		{#each xTicks as v (v)}
			<line x1={sx(v)} x2={sx(v)} y1={M.t} y2={M.t + H} stroke="var(--viz-grid)" />
			<text x={sx(v)} y={M.t + H + 14} text-anchor="middle" class="fill-faint text-[11px] tabular-nums">{format(v)}</text>
		{/each}
		<text x={M.l + W / 2} y={height - 4} text-anchor="middle" class="fill-faint text-[11px]">how long you remember it →</text>
		{#each arrows as a, i (i)}
			<line x1={a.x1} y1={a.y1} x2={a.x2} y2={a.y2} stroke={a.now ? 'var(--accent)' : 'var(--muted)'} stroke-width={a.now ? 2.5 : 1.5} opacity={a.now ? 1 : Math.max(0.35, 1 - a.age * 0.08)} marker-end="url(#{uid}-{a.now ? 'now' : 'old'})" />
		{/each}
		{#each points as p, i (i)}
			<circle cx={sx(p.s)} cy={sy(p.d)} r={p.now ? 6 : 4} fill={p.ok === false ? 'var(--stage-fragile)' : 'var(--stage-mature)'} stroke={p.now ? 'var(--accent)' : picked === i ? 'var(--ink)' : 'var(--panel)'} stroke-width="2" />
		{/each}
	</svg>
	{#if shown}<p class="mt-1 text-[11px] text-muted tabular-nums">{shown.note}: {format(shown.s)}, difficulty {shown.d.toFixed(1)}</p>{/if}
</div>
