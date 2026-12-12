<script lang="ts" module>
	export interface ActivityDay {
		day: string; // YYYY-MM-DD
		answers: number;
		correct: number;
		minutes: number;
		newWords: number;
	}
</script>

<script lang="ts">
	import { viridis } from '#lib/stats/colormap.js';

	// Aktywność dzienna w jednym obrazie, zamiast dwóch słupków obok siebie i dwóch osobnych wykresów:
	// - słupek = wszystkie odpowiedzi, podzielony na poprawne (dół) i błędy (góra) → skuteczność widać jako proporcję,
	// - nad słupkiem skuteczność w %, przerywana linia = średnia krocząca 7 dni (ta sama oś),
	// - pod osią dwa paski: minuty (ciągła skala viridis, jak stabilność) i nowe słowa (pole koła ∝ liczba),
	// - weekendy lekko podświetlone, żeby widać było rytm tygodnia.
	let { days }: { days: ActivityDay[] } = $props();

	let width = $state(600);
	let active = $state<number | null>(null);

	const PLOT = 150;
	const TOP = 16; // miejsce na % nad słupkiem
	const ROW = 18;
	const L = 34;
	const R = 6;
	const n = $derived(days.length);
	const band = $derived(Math.max(4, (width - L - R) / Math.max(1, n)));
	const barW = $derived(Math.max(2, Math.min(28, band * 0.68)));
	const maxA = $derived(Math.max(1, ...days.map((d) => d.answers)));
	const maxM = $derived(Math.max(1, ...days.map((d) => d.minutes)));
	const maxN = $derived(Math.max(1, ...days.map((d) => d.newWords)));
	const step = $derived.by(() => {
		const raw = maxA / 4;
		const mag = 10 ** Math.floor(Math.log10(raw));
		return [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => maxA / s <= 4) ?? raw;
	});
	const ticks = $derived(Array.from({ length: Math.floor(maxA / step) + 1 }, (_, i) => i * step));
	const yMax = $derived(Math.max(maxA, ticks[ticks.length - 1]) * 1.02);
	const y = (v: number) => TOP + PLOT - (v / yMax) * PLOT;
	const cx = (i: number) => L + band * (i + 0.5);

	// średnia krocząca 7 dni (tylko gdy jest z czego liczyć)
	const rolling = $derived(
		days.map((_, i) => {
			const w = days.slice(Math.max(0, i - 6), i + 1);
			return w.reduce((s, d) => s + d.answers, 0) / w.length;
		})
	);
	const rollPath = $derived(n >= 8 ? rolling.map((v, i) => `${i ? 'L' : 'M'}${cx(i).toFixed(1)},${y(v).toFixed(1)}`).join('') : '');

	const rowMin = $derived(TOP + PLOT + 8);
	const rowNew = $derived(rowMin + ROW + 4);
	const H = $derived(rowNew + ROW + 18);
	const date = (d: string) => new Date(`${d}T12:00:00`);
	const weekend = (d: string) => [0, 6].includes(date(d).getDay());
	const labelEvery = $derived(Math.max(1, Math.ceil(30 / band)));
	const fmtDay = (d: string) => date(d).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
	const acc = (d: ActivityDay) => (d.answers ? d.correct / d.answers : null);
	const pct = (v: number | null) => (v === null ? '—' : `${Math.round(v * 100)}%`);
	// czytelny tekst na kolorze viridis: jasne tło (t > 0.55) → ciemny tekst
	const ink = (t: number) => (t > 0.55 ? '#1b1b1b' : '#f5f5f5');

	const total = $derived.by(() => {
		const a = days.reduce((s, d) => s + d.answers, 0);
		const c = days.reduce((s, d) => s + d.correct, 0);
		return { active: days.filter((d) => d.answers > 0).length, a, c, m: days.reduce((s, d) => s + d.minutes, 0), nw: days.reduce((s, d) => s + d.newWords, 0) };
	});
	const picked = $derived(active !== null ? days[active] : null);
</script>

<div class="w-full min-w-0" bind:clientWidth={width}>
	<div class="mb-2 flex min-h-5 flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[11px]">
		{#if picked}
			<span class="text-ink">{fmtDay(picked.day)}</span>
			<span><strong class="text-ink">{picked.answers}</strong> <span class="text-faint">answers</span></span>
			<span class="text-ok">{picked.correct} correct</span>
			<span class="text-bad">{picked.answers - picked.correct} mistakes</span>
			<span class="text-muted">{pct(acc(picked))} accuracy</span>
			<span class="text-muted">{Math.round(picked.minutes)} min</span>
			<span class="text-muted">{picked.newWords} new</span>
		{:else}
			<span class="inline-flex items-center gap-1.5 text-muted"><span class="inline-block h-2.5 w-2.5 rounded-sm" style="background:var(--stage-mature)"></span>correct</span>
			<span class="inline-flex items-center gap-1.5 text-muted"><span class="inline-block h-2.5 w-2.5 rounded-sm" style="background:var(--viz-neg)"></span>mistakes</span>
			{#if rollPath}<span class="inline-flex items-center gap-1.5 text-muted"><span class="inline-block w-3.5 border-t-2 border-dashed border-muted"></span>7-day mean</span>{/if}
			<span class="ml-auto text-faint">{total.active}/{n} days active · {total.a ? pct(total.c / total.a) : '—'} accuracy · {Math.round(total.m)} min · {total.nw} new</span>
		{/if}
	</div>

	<svg viewBox="0 0 {width} {H}" width={width} height={H} class="block overflow-visible" role="img" aria-label="Daily answers split into correct and mistakes, with minutes and new words per day">
		<!-- siatka i oś -->
		{#each ticks as t (t)}
			<line x1={L} x2={width - R} y1={y(t)} y2={y(t)} stroke="var(--viz-grid, var(--line))" stroke-width="1" />
			<text x={L - 6} y={y(t)} dy="0.32em" text-anchor="end" class="fill-faint font-mono text-[10px]">{t}</text>
		{/each}

		{#each days as d, i (d.day)}
			{@const x = cx(i)}
			{@const wrong = d.answers - d.correct}
			{@const a = acc(d)}
			{@const tm = d.minutes / maxM}
			<!-- tło kolumny: weekend / aktywna kolumna -->
			<rect x={L + band * i} y={TOP - 14} width={band} height={H - TOP + 14 - 14} fill={active === i ? 'var(--sunken)' : weekend(d.day) ? 'color-mix(in srgb, var(--sunken) 55%, transparent)' : 'transparent'} rx="3" />
			{#if d.answers > 0}
				<!-- poprawne (dół) -->
				<rect x={x - barW / 2} y={y(d.correct)} width={barW} height={Math.max(0, y(0) - y(d.correct))} fill="var(--stage-mature)" rx={wrong ? 0 : 3} />
				<!-- błędy (góra), 2 px przerwy od poprawnych -->
				{#if wrong > 0}
					<rect x={x - barW / 2} y={y(d.answers)} width={barW} height={Math.max(1.5, y(d.correct) - y(d.answers) - 2)} fill="var(--viz-neg)" rx="3" />
				{/if}
				{#if band >= 24}
					<text x={x} y={y(d.answers) - 4} text-anchor="middle" class="font-mono text-[9px] {a !== null && a < 0.72 ? 'fill-bad' : 'fill-faint'}">{pct(a)}</text>
				{/if}
			{/if}

			<!-- minuty: ciągła skala viridis -->
			{#if d.minutes > 0}
				<rect x={L + band * i + 1} y={rowMin} width={band - 2} height={ROW} rx="3" fill={viridis(0.15 + 0.85 * tm)}><title>{Math.round(d.minutes)} min</title></rect>
				{#if band >= 22}<text x={x} y={rowMin + ROW / 2} dy="0.34em" text-anchor="middle" class="font-mono text-[9px]" fill={ink(0.15 + 0.85 * tm)}>{Math.round(d.minutes)}</text>{/if}
			{:else}
				<rect x={L + band * i + 1} y={rowMin} width={band - 2} height={ROW} rx="3" fill="var(--viz-mid)" opacity="0.5" />
			{/if}

			<!-- nowe słowa: pole koła ∝ liczba -->
			{#if d.newWords > 0}
				{@const r = Math.max(2, Math.min(ROW / 2, band / 2 - 1) * Math.sqrt(d.newWords / maxN))}
				<circle cx={x} cy={rowNew + ROW / 2} r={r} fill="var(--viz-pos)" opacity="0.85"><title>{d.newWords} new words</title></circle>
				{#if band >= 22 && r >= 6}<text x={x} y={rowNew + ROW / 2} dy="0.34em" text-anchor="middle" class="font-mono text-[9px]" fill="#fff">{d.newWords}</text>{/if}
			{/if}

			{#if i % labelEvery === 0 || i === n - 1}
				<text x={x} y={H - 4} text-anchor="middle" class="fill-faint font-mono text-[9px]">{fmtDay(d.day)}</text>
			{/if}

			<!-- obszar trafienia: cała kolumna -->
			<!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
			<rect x={L + band * i} y="0" width={band} height={H} fill="transparent" onmouseenter={() => (active = i)} onmouseleave={() => (active = null)} onclick={() => (active = active === i ? null : i)} />
		{/each}

		<line x1={L} x2={width - R} y1={y(0)} y2={y(0)} stroke="var(--viz-axis, var(--line))" />
		{#if rollPath}<path d={rollPath} fill="none" stroke="var(--muted)" stroke-width="1.5" stroke-dasharray="4 3" opacity="0.8" pointer-events="none" />{/if}

		<text x={L - 6} y={rowMin + ROW / 2} dy="0.32em" text-anchor="end" class="fill-faint font-mono text-[9px]">min</text>
		<text x={L - 6} y={rowNew + ROW / 2} dy="0.32em" text-anchor="end" class="fill-faint font-mono text-[9px]">new</text>
	</svg>
</div>
