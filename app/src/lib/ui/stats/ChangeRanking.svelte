<script lang="ts">
	import { dayTick, statsWordUrl } from '../../langs';
	import type { Day } from '../../stats/day';

	// Każde słowo: skąd dokąd przesunęła się pamięć, od największego zysku do największej straty.
	// Skala logarytmiczna, więc ta sama długość strzałki to zawsze ta sama krotność.
	let { words }: { words: Day['words'] } = $props();
	const TOP = 12;
	let all = $state(false);
	const ranked = $derived(words.filter((w) => w.ds !== null && w.s && w.sa).map((w) => ({ ...w, s: w.s!, sa: w.sa!, factor: w.sa! / w.s! })).sort((a, b) => b.factor - a.factor));
	const rows = $derived(all || ranked.length <= 2 * TOP ? ranked : [...ranked.slice(0, TOP), ...ranked.slice(-TOP)]);
	const dom = $derived.by(() => {
		const v = ranked.flatMap((w) => [Math.log10(w.s), Math.log10(w.sa)]);
		return [Math.min(0, ...v) - 0.05, Math.max(1, ...v) + 0.05];
	});
	const x = (v: number) => ((Math.log10(v) - dom[0]) / (dom[1] - dom[0])) * 100;
	const ticks = $derived([1 / 24, 0.25, 1, 7, 30, 365].filter((v) => Math.log10(v) > dom[0] && Math.log10(v) < dom[1]));
	const times = (f: number) => (f >= 1 ? `×${f < 10 ? f.toFixed(1) : f.toFixed(0)}` : `÷${1 / f < 10 ? (1 / f).toFixed(1) : (1 / f).toFixed(0)}`);
	const COLS = 'grid grid-cols-[6.5rem_1fr_3rem] sm:grid-cols-[9rem_1fr_3.5rem_5.5rem] items-center gap-x-3';
</script>

<div class="text-[13px] tabular-nums">
	<div class="{COLS} pb-1 text-[11px] text-faint">
		<span>Word</span>
		<span class="relative h-4">{#each ticks as t (t)}<span class="absolute -translate-x-1/2" style:left="{x(t)}%">{dayTick(t)}</span>{/each}</span>
		<span class="text-right">Change</span>
		<span class="hidden text-right sm:block">Difficulty</span>
	</div>
	{#each rows as w, i (w.wi)}
		{@const color = w.factor >= 1 ? 'var(--viz-pos)' : 'var(--viz-neg)'}
		{#if !all && rows.length < ranked.length && i === TOP}
			<button type="button" class="btn-quiet my-1 w-full justify-center text-xs" onclick={() => (all = true)}>Show {ranked.length - rows.length} words in between</button>
		{/if}
		<a class="{COLS} rounded py-0.5 hover:bg-sunken" href={statsWordUrl(w.lang, w.word)}>
			<span class="truncate"><span class="font-medium">{w.word}</span> <span class="text-[11px] text-faint">{w.lang}</span></span>
			<span class="relative h-4">
				{#each ticks as t (t)}<span class="absolute inset-y-0 w-px bg-(--viz-grid)" style:left="{x(t)}%"></span>{/each}
				<span class="absolute top-1/2 h-0.5 -translate-y-1/2" style="left:{Math.min(x(w.s), x(w.sa))}%;width:{Math.abs(x(w.sa) - x(w.s))}%;background:{color}"></span>
				<span class="absolute top-1/2 h-2 w-2 -translate-1/2 rounded-full border bg-panel" style="left:{x(w.s)}%;border-color:{color}" title="before: {dayTick(w.s)}"></span>
				<span class="absolute top-1/2 h-2.5 w-2.5 -translate-1/2 rounded-full" style="left:{x(w.sa)}%;background:{color}" title="after: {dayTick(w.sa)}"></span>
			</span>
			<span class="text-right font-medium">{times(w.factor)}</span>
			<span class="hidden text-right text-muted sm:block">{w.d?.toFixed(1)} → {w.da?.toFixed(1)}</span>
		</a>
	{/each}
</div>
