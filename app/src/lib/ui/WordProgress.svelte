<script lang="ts" module>
	import type { WordMemoryHistory } from '../state/api';

	const DAY = 86_400_000;
	export type Trend = 'better' | 'worse' | 'same';

	// Teraz wobec stanu sprzed dwóch tygodni (młodsze słowo: wobec pierwszej powtórki)
	export function memoryTrend(points: WordMemoryHistory['points']): { trend: Trend; now: number; before: number; since: string } | null {
		const last = points.at(-1);
		if (!last || points.length < 2) return null;
		const from = points.findLast((p) => Date.parse(last.at) - Date.parse(p.at) >= 14 * DAY) ?? points[0];
		const ratio = last.days / from.days;
		return { trend: ratio >= 1.25 ? 'better' : ratio <= 0.8 ? 'worse' : 'same', now: last.days, before: from.days, since: from.at };
	}
</script>

<script lang="ts">
	import { LANG_NAME, type Lang } from '../langs';
	import { api, errorMessage } from '../state/api';
	import LineChart, { type Series } from './viz/LineChart.svelte';

	// Po odpowiedzi: miejsce słowa na liście częstości i, na życzenie, wykres jego pamięci w czasie
	let { id, lang, rank }: { id: string; lang: Lang; rank?: number | null } = $props();

	let open = $state(false);
	let data = $state<WordMemoryHistory | null>(null);
	let loading = $state(false);
	let error = $state<string | null>(null);

	async function load() {
		if (loading || data) return;
		loading = true;
		error = null;
		try {
			data = await api<WordMemoryHistory>(`/v2/words/${id}/memory`, { timeoutMs: 15_000 });
		} catch (e) {
			error = errorMessage(e);
		} finally {
			loading = false;
		}
	}
	function toggle(e: MouseEvent) {
		open = !open;
		if (open) void load();
		// po kliknięciu myszą Enter ma dalej prowadzić do następnej karty
		if (e.detail) (e.currentTarget as HTMLElement).blur();
	}

	const TEXT: Record<Trend, string> = { better: 'Getting better', worse: 'Getting worse', same: 'About the same' };
	const COLOR: Record<Trend, string> = { better: 'text-ok', worse: 'text-bad', same: 'text-ink' };
	const trend = $derived(data ? memoryTrend(data.points) : null);
	const pts = $derived((data?.points ?? []).map((p) => ({ x: Date.parse(p.at), y: Math.log10(p.days), ok: p.ok, note: p.ok ? 'correct' : 'wrong' })));
	const series = $derived.by((): Series[] => [
		{ key: 'line', label: 'you remember it for', color: 'var(--viz-pos)', markers: false, points: pts.map(({ x, y }) => ({ x, y })) },
		{ key: 'ok', label: 'correct', color: 'var(--stage-mature)', line: false, points: pts.filter((p) => p.ok) },
		{ key: 'no', label: 'wrong', color: 'var(--stage-fragile)', line: false, points: pts.filter((p) => !p.ok) }
	]);
	// skala logarytmiczna: skok z 1 na 3 dni znaczy tyle, co z 10 na 30
	const yDomain = $derived.by((): [number, number] => [Math.min(0, ...pts.map((p) => p.y)) - 0.1, Math.max(1, ...pts.map((p) => p.y)) + 0.1]);
	const yTicks = $derived([1 / 24, 1, 3, 7, 30, 90, 365, 1825].map(Math.log10).filter((v) => v >= yDomain[0] && v <= yDomain[1]));
	const span = (d: number) => (d < 1 ? 'less than a day' : d < 60 ? `${Math.round(d)} ${Math.round(d) === 1 ? 'day' : 'days'}` : `${Math.round(d / 30)} months`);
	const dayTick = (d: number) => (d < 0.9 ? `${Math.round(d * 24)}h` : d < 60 ? `${Math.round(d)}d` : d < 360 ? `${Math.round(d / 30)}mo` : `${Math.round(d / 365)}y`);
	const dateFmt = (t: number) => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
</script>

<!-- Enter i spacja na przycisku nie mogą przełączyć karty -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div class="space-y-3 border-t border-line pt-3" role="group" aria-label="Word progress" onkeydown={(e) => e.stopPropagation()}>
	<div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
		{#if rank}
			<span class="text-[13px] text-muted" title="Position on the list of the most frequent {LANG_NAME[lang]} words; #1 is the most common"><span class="font-medium text-ink tabular-nums">#{rank}</span> most common in {LANG_NAME[lang]}</span>
		{/if}
		<button type="button" class="btn-quiet h-9" aria-expanded={open} onclick={toggle}>{open ? 'Hide progress' : 'Show progress'}</button>
	</div>
	{#if open}
		{#if error}
			<div class="flex flex-wrap items-center gap-2 rounded-xl bg-bad-soft px-3 py-2 text-[13px] text-bad" role="alert">
				<span class="min-w-0 [overflow-wrap:anywhere]">Could not load the progress: {error}</span>
				<button type="button" class="btn-quiet h-9 text-bad hover:bg-bad-soft hover:text-bad" onclick={() => void load()}>Try again</button>
			</div>
		{:else if !data}
			<div class="h-44 animate-pulse rounded-xl bg-sunken" aria-busy="true"></div>
		{:else if !trend}
			<p class="text-[13px] text-muted">The chart starts after two scheduled reviews.</p>
		{:else}
			<p class="text-[13px] text-muted">
				<span class="font-semibold {COLOR[trend.trend]}">{TEXT[trend.trend]}.</span>
				It now lasts about {span(trend.now)} in memory, on {dateFmt(Date.parse(trend.since))} it was {span(trend.before)}. {data.correct} of {data.answers} answers correct.
			</p>
			<LineChart {series} kind="linepoints" xScale="time" xFormat={dateFmt} {yDomain} {yTicks} yFormat={(v) => dayTick(10 ** v)} yLabel="how long you remember it" endNames={false} height={180} />
		{/if}
	{/if}
</div>
