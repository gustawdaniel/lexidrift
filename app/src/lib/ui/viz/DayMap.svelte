<script lang="ts">
	import { onDestroy } from 'svelte';
	import { dayTick, statsWordUrl } from '../../langs';
	import { DIFFICULTY_TICKS, difficultyScale, difficultyText, GLIDE, positionAt, timeline, type Mover } from '../../stats/movement';

	// Plansza stabilność–trudność z ruchem słów w ciągu dnia. Domyślnie widać cały dzień (strzałki), animacja tylko na życzenie.
	let { words, height = 380 }: { words: Mover[]; height?: number } = $props();

	const uid = $props.id();
	let width = $state(320);
	const shown = $derived(words.filter((w) => w.path.length));
	const line = $derived(timeline(shown));
	const end = $derived(line.times.length + GLIDE);
	let pos = $state<number | null>(null); // null = koniec dnia
	let playing = $state(false);
	let frame = 0;
	const now = $derived(Math.min(pos ?? end, end));

	// cały dzień trwa 5–16 s, zależnie od liczby powtórek
	const seconds = $derived(Math.min(16, Math.max(5, end * 0.2)));
	function play() {
		if (playing) return stop();
		if (pos === null || pos >= end) pos = 0;
		playing = true;
		let last = performance.now();
		const step = (t: number) => {
			pos = Math.min(end, (pos ?? 0) + ((t - last) / 1000) * (end / seconds));
			last = t;
			if (pos >= end) return stop();
			frame = requestAnimationFrame(step);
		};
		frame = requestAnimationFrame(step);
	}
	function stop() {
		playing = false;
		cancelAnimationFrame(frame);
	}
	onDestroy(() => typeof cancelAnimationFrame === 'function' && cancelAnimationFrame(frame));

	const M = $derived({ l: 30, r: 14, t: 12, b: 34 });
	const W = $derived(Math.max(120, width - M.l - M.r));
	const H = $derived(height - M.t - M.b);
	const dom = $derived.by(() => {
		const all = shown.flatMap((w) => w.path);
		const s = all.map((p) => Math.log10(Math.max(p.s, 0.02)));
		const d = all.map((p) => difficultyScale(p.d));
		const top = difficultyScale(10);
		const low = Math.min(...d, difficultyScale(8));
		return { s: [Math.min(0, ...s) - 0.12, Math.max(1, ...s) + 0.12], d: [low - (top - low) * 0.05, top + (top - low) * 0.04] };
	});
	const sx = (v: number) => M.l + ((Math.log10(Math.max(v, 0.02)) - dom.s[0]) / (dom.s[1] - dom.s[0])) * W;
	const sy = (v: number) => M.t + H - ((difficultyScale(v) - dom.d[0]) / (dom.d[1] - dom.d[0])) * H;
	const xTicks = $derived([1 / 24, 0.25, 1, 3, 7, 30, 90, 365, 1825].filter((v) => Math.log10(v) >= dom.s[0] && Math.log10(v) <= dom.s[1]));
	const yTicks = $derived(DIFFICULTY_TICKS.filter((v) => difficultyScale(v) >= dom.d[0]));

	const marks = $derived(
		shown.flatMap((w) => {
			const at = positionAt(w.path, line.at.get(w.wi) ?? [], now);
			if (!at) return [];
			const trail = [...w.path.slice(0, at.step + 1).map((p) => [sx(p.s), sy(p.d)]), ...(at.moving ? [[sx(at.s), sy(at.d)]] : [])];
			const [x, y] = trail[trail.length - 1];
			// strzałka kończy się przed kropką; z bardzo krótkiego ruchu zostaje sama kropka
			const [px, py] = trail[trail.length - 2] ?? [x, y];
			const len = Math.hypot(x - px, y - py);
			if (trail.length > 1 && len > 8) trail[trail.length - 1] = [x - ((x - px) / len) * 5, y - ((y - py) / len) * 5];
			const from = w.path[0];
			const known = from.t === null;
			const kind = !known ? 'new' : at.s > from.s * 1.001 ? 'up' : at.s < from.s * 0.999 ? 'down' : 'still';
			return [{ w, x, y, x0: sx(from.s), y0: sy(from.d), kind, moving: at.moving, moved: trail.length > 1, arrow: trail.length > 1 && len > 8, trail: trail.map((p) => p.join(',')).join(' '), s: at.s, d: at.d, size: known ? Math.abs(Math.log(at.s / from.s)) : 0 }];
		})
	);
	const COLOR: Record<string, string> = { up: 'var(--viz-pos)', down: 'var(--viz-neg)', new: 'var(--stage-growing)', still: 'var(--muted)' };

	// podpisy największych zmian, bez nachodzenia na siebie
	const labels = $derived.by(() => {
		const out: { x: number; y: number; text: string; anchor: 'start' | 'end'; kind: string }[] = [];
		for (const m of [...marks].sort((a, b) => Number(b.moving) - Number(a.moving) || b.size - a.size)) {
			if (out.length >= (width < 480 ? 6 : 14)) break;
			if (!m.size && !m.moving) continue;
			const right = m.x + 8 + m.w.word.length * 7 < M.l + W;
			const l = { x: right ? m.x + 8 : m.x - 8, y: m.y, text: m.w.word, anchor: right ? ('start' as const) : ('end' as const), kind: m.kind };
			const box = (o: typeof l) => [o.anchor === 'start' ? o.x : o.x - o.text.length * 7, o.anchor === 'start' ? o.x + o.text.length * 7 : o.x];
			if (out.every((o) => Math.abs(o.y - l.y) > 12 || box(o)[0] > box(l)[1] || box(l)[0] > box(o)[1])) out.push(l);
		}
		return out;
	});

	let picked = $state<number | null>(null);
	const info = $derived(marks.find((m) => m.w.wi === picked) ?? null);
	function pick(e: PointerEvent) {
		const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
		let best = { wi: null as number | null, d: 24 };
		for (const m of marks) {
			const d = Math.hypot(m.x - (e.clientX - r.left), m.y - (e.clientY - r.top));
			if (d < best.d) best = { wi: m.w.wi, d };
		}
		if (best.wi !== null || e.type === 'pointerdown') picked = best.wi;
	}
	const done = $derived(line.times.filter((_, i) => i < now).length);
	const clock = $derived(now >= end ? 'End of the day' : done ? new Date(line.times[done - 1]).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : 'Before the first review');
</script>

<div class="w-full min-w-0" bind:clientWidth={width}>
	<div class="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
		<span class="inline-flex items-center gap-1.5"><span class="h-2 w-2 rounded-full" style="background:{COLOR.up}"></span>lasts longer</span>
		<span class="inline-flex items-center gap-1.5"><span class="h-2 w-2 rounded-full" style="background:{COLOR.down}"></span>lasts shorter</span>
		<span class="inline-flex items-center gap-1.5"><span class="h-2 w-2 rounded-full" style="background:{COLOR.new}"></span>new today</span>
		<span>↑ difficulty (1 easy, 10 hard, stretched near 10)</span>
	</div>
	<svg {width} {height} class="block w-full max-w-full touch-pan-y select-none" role="img" aria-label="Stability and difficulty of each word, moving from before to after the day's reviews" onpointermove={pick} onpointerdown={pick}>
		<defs>
			{#each ['up', 'down', 'new', 'still'] as k (k)}
				<marker id="{uid}-{k}" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" markerUnits="userSpaceOnUse" orient="auto"><path d="M0,0L8,4L0,8Z" fill={COLOR[k]} /></marker>
			{/each}
		</defs>
		{#each yTicks as v (v)}
			<line x1={M.l} x2={M.l + W} y1={sy(v)} y2={sy(v)} stroke="var(--viz-grid)" />
			<text x={M.l - 6} y={sy(v)} dy="0.32em" text-anchor="end" class="fill-faint text-[11px] tabular-nums">{v}</text>
		{/each}
		{#each xTicks as v (v)}
			<line x1={sx(v)} x2={sx(v)} y1={M.t} y2={M.t + H} stroke="var(--viz-grid)" />
			<text x={sx(v)} y={M.t + H + 14} text-anchor="middle" class="fill-faint text-[11px] tabular-nums">{dayTick(v)}</text>
		{/each}
		<text x={M.l + W / 2} y={height - 4} text-anchor="middle" class="fill-faint text-[11px]">how long you remember it (log scale) →</text>
		{#each marks as m (m.w.wi)}
			{@const dim = picked !== null && picked !== m.w.wi}
			<g opacity={dim ? 0.25 : 1}>
				{#if m.moved}
					<polyline points={m.trail} fill="none" stroke={COLOR[m.kind]} stroke-width={m.moving ? 2.2 : 1.3} opacity={m.moving ? 1 : 0.55} marker-end={m.arrow ? `url(#${uid}-${m.kind})` : undefined} />
					<circle cx={m.x0} cy={m.y0} r="2.5" fill="var(--panel)" stroke={COLOR[m.kind]} stroke-width="1.2" />
				{/if}
				<circle cx={m.x} cy={m.y} r={m.moving || picked === m.w.wi ? 6 : 4} fill={COLOR[m.kind]} stroke="var(--panel)" stroke-width="1.2" />
			</g>
		{/each}
		{#each labels as l (l.text + l.x)}
			<text x={l.x} y={l.y} dy="0.32em" text-anchor={l.anchor} class="fill-ink text-[11px]" stroke="var(--panel)" stroke-width="3" paint-order="stroke">{l.text}</text>
		{/each}
	</svg>
	<div class="mt-2 flex items-center gap-3">
		<button type="button" class="btn h-9 w-24 justify-center" onclick={play} disabled={!line.times.length}>{playing ? 'Pause' : 'Play day'}</button>
		<input type="range" class="min-w-0 flex-1 accent-(--accent)" min="0" max={end} step="0.1" value={now} aria-label="Moment of the day" aria-valuetext={clock} oninput={(e) => { stop(); pos = Number(e.currentTarget.value); }} />
		<span class="w-32 text-right text-xs text-muted tabular-nums">{clock}<br />{Math.min(done, line.times.length)} of {line.times.length} reviews</span>
	</div>
	<p class="mt-2 min-h-5 text-[13px] text-muted tabular-nums">
		{#if info}
			<a class="font-semibold text-accent-ink hover:underline" href={statsWordUrl(info.w.lang, info.w.word)}>{info.w.word}</a>
			{#if info.kind !== 'new'}{dayTick(info.w.path[0].s)} → {/if}{dayTick(info.s)}, difficulty {#if info.kind !== 'new'}{difficultyText(info.w.path[0].d)} → {/if}{difficultyText(info.d)}
		{:else}Hover or tap a word for its numbers.{/if}
	</p>
</div>
