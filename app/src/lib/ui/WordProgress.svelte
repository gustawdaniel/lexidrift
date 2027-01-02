<script lang="ts" module>
	import type { MemoryLevels, ReviewPreview, WordMemoryHistory } from '../state/api';

	const DAY = 86_400_000;
	export type Trend = 'better' | 'worse' | 'same';
	export type Skill = 'passive' | 'active' | 'shared';
	export interface Step {
		t: number;
		s: number; // stabilność w dniach
		d: number | null; // trudność
		ok: boolean;
		asked: boolean; // pytanie sprawdzało tę pamięć, a nie tylko na nią wpłynęło
		now?: boolean; // odpowiedź z ekranu, jeszcze niezapisana
	}
	export const SKILLS: Skill[] = ['passive', 'active', 'shared'];
	export const SKILL_NAME: Record<Skill, string> = { passive: 'understand it', active: 'use it', shared: 'remember it' };

	// Każda pamięć osobno: pytanie o znaczenie i o samo słowo mierzą co innego, więc jedna linia skakałaby między nimi
	export function memorySteps(data: WordMemoryHistory, preview?: ReviewPreview | null): Record<Skill, Step[]> {
		const out: Record<Skill, Step[]> = { passive: [], active: [], shared: [] };
		const add = (memory: MemoryLevels, step: Omit<Step, 's' | 'd' | 'asked'>, skill?: string) => {
			for (const k of SKILLS) {
				const level = memory[k];
				if (!level) continue;
				const last = out[k].at(-1);
				const asked = k === 'shared' || k === skill;
				if (!asked && last && last.s === level[0] && last.d === level[1]) continue; // ta odpowiedź jej nie ruszyła
				out[k].push({ ...step, s: level[0], d: level[1], asked });
			}
		};
		for (const p of data.points) add(p.memory ?? { shared: [p.days, null] }, { t: Date.parse(p.at), ok: p.ok }, p.skill);
		if (preview?.after) add(preview.after.memory, { t: Date.parse(preview.at), ok: preview.rating > 1, now: true }, preview.skill);
		return out;
	}

	// Teraz wobec stanu sprzed dwóch tygodni (młodsze słowo: wobec pierwszej powtórki)
	export function memoryTrend(steps: Pick<Step, 't' | 's'>[]): { trend: Trend; now: number; before: number; since: number } | null {
		const last = steps.at(-1);
		if (!last || steps.length < 2) return null;
		const from = steps.findLast((p) => last.t - p.t >= 14 * DAY) ?? steps[0];
		const ratio = last.s / from.s;
		return { trend: ratio >= 1.25 ? 'better' : ratio <= 0.8 ? 'worse' : 'same', now: last.s, before: from.s, since: from.t };
	}
</script>

<script lang="ts">
	import { LANG_NAME, type Lang } from '../langs';
	import { api, errorMessage } from '../state/api';
	import LineChart, { type Series } from './viz/LineChart.svelte';
	import WordPath, { type PathPoint } from './viz/WordPath.svelte';

	// Po odpowiedzi: miejsce słowa na liście częstości i, na życzenie, jego pamięć w czasie razem ze skutkiem tej odpowiedzi
	let { id, lang, rank, learning = false, preview }: { id: string; lang: Lang; rank?: number | null; learning?: boolean; preview?: () => Promise<ReviewPreview> } = $props();

	let open = $state(false);
	let data = $state<WordMemoryHistory | null>(null);
	let effect = $state<ReviewPreview | null>(null);
	let effectError = $state<string | null>(null);
	let loading = $state(false);
	let error = $state<string | null>(null);

	async function load() {
		if (loading || data) return;
		loading = true;
		error = null;
		try {
			// bez podglądu historia nadal się przyda, więc jego błąd jej nie zasłania
			const [history] = await Promise.all([
				api<WordMemoryHistory>(`/v2/words/${id}/memory`, { timeoutMs: 15_000 }),
				preview?.().then((p) => (effect = p)).catch((e) => (effectError = errorMessage(e)))
			]);
			data = history;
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
	const LINE: Record<Skill, string> = { passive: 'var(--stage-growing)', active: 'var(--viz-pos)', shared: 'var(--viz-pos)' };
	const steps = $derived(data ? memorySteps(data, effect) : null);
	const skills = $derived(steps ? SKILLS.filter((k) => steps[k].length) : []);
	const trends = $derived(steps ? skills.flatMap((k) => { const t = memoryTrend(steps[k]); return t ? [{ skill: k, ...t }] : []; }) : []);
	const pts = $derived(steps ? skills.flatMap((k) => steps[k].map((p) => ({ x: p.t, y: Math.log10(p.s), ok: p.ok, asked: p.asked, now: p.now, note: `${SKILL_NAME[k]}, ${p.ok ? 'correct' : 'wrong'}` }))) : []);
	const series = $derived.by((): Series[] => [
		...skills.map((k): Series => ({ key: k, label: SKILL_NAME[k], color: LINE[k], markers: false, points: steps![k].map((p) => ({ x: p.t, y: Math.log10(p.s) })) })),
		{ key: 'ok', label: 'correct', color: 'var(--stage-mature)', line: false, points: pts.filter((p) => p.asked && p.ok && !p.now) },
		{ key: 'no', label: 'wrong', color: 'var(--stage-fragile)', line: false, points: pts.filter((p) => p.asked && !p.ok && !p.now) },
		{ key: 'now', label: 'this answer', color: effect && effect.rating > 1 ? 'var(--stage-mature)' : 'var(--stage-fragile)', ring: 'var(--accent)', r: 7, line: false, points: pts.filter((p) => p.asked && p.now) }
	]);

	// droga po diagramie trudności: domyślnie ta pamięć, o którą było pytanie
	let chosen = $state<Skill | null>(null);
	const withPath = $derived(steps ? skills.filter((k) => steps[k].filter((p) => p.d !== null).length >= 2) : []);
	const pathSkill = $derived(withPath.find((k) => k === (chosen ?? effect?.skill ?? data?.points.at(-1)?.skill)) ?? withPath[0]);
	const PATH_STEPS = 12;
	const path = $derived<PathPoint[]>(
		pathSkill ? steps![pathSkill].filter((p) => p.d !== null).slice(-PATH_STEPS).map((p) => ({ s: p.s, d: p.d!, ok: p.ok, now: p.now, note: p.now ? 'After this answer' : dateFmt(p.t) })) : []
	);

	// co zmieni ta odpowiedź: termin, a potem obie pamięci
	const changes = $derived.by(() => {
		const after = effect?.after;
		if (!effect || !after) return [];
		const { before } = effect;
		const pair = (a: string | null, b: string) => ({ from: a, to: b, same: a === b });
		return SKILLS.flatMap((k) => {
			const b = after.memory[k];
			if (!b) return [];
			const a = before.memory[k];
			const same = a && a[0] === b[0] && a[1] === b[1];
			return [{ name: SKILL_NAME[k], unchanged: Boolean(same), lasts: pair(a ? span(a[0]) : null, span(b[0])), difficulty: pair(a ? level(a[1]) : null, level(b[1])) }];
		});
	});
	const level = (d: number | null) => (d === null ? '–' : d.toFixed(1));
	// skala logarytmiczna: skok z 1 na 3 dni znaczy tyle, co z 10 na 30
	const yDomain = $derived.by((): [number, number] => [Math.min(0, ...pts.map((p) => p.y)) - 0.1, Math.max(1, ...pts.map((p) => p.y)) + 0.1]);
	const yTicks = $derived([1 / 24, 1, 3, 7, 30, 90, 365, 1825].map(Math.log10).filter((v) => v >= yDomain[0] && v <= yDomain[1]));
	// małe wartości z ułamkiem: inaczej zmiana z 1,2 na 1,4 dnia wygląda na brak zmiany
	const span = (d: number) => (d < 0.95 ? `${Math.max(1, Math.round(d * 24))} h` : d < 9.95 ? `${d.toFixed(1).replace('.0', '')} ${d.toFixed(1) === '1.0' ? 'day' : 'days'}` : d < 60 ? `${Math.round(d)} days` : `${Math.round(d / 30)} months`);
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
		{:else}
			{#if effect?.after}
				<div class="space-y-1.5 rounded-xl bg-sunken p-3 text-[13px]">
					<p class="font-medium">What this answer changes</p>
					<dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 tabular-nums">
						<dt class="text-muted">Next review</dt>
						<dd>{#if effect.before.due}{dateFmt(Date.parse(effect.before.due))} →{' '}{/if}<span class="font-semibold">around {dateFmt(Date.parse(effect.after.due))}</span></dd>
						{#each changes as c (c.name)}
							<dt class="text-muted">You {c.name}</dt>
							<dd>
								{#if c.unchanged}<span class="text-muted">no change, {c.lasts.to}, difficulty {c.difficulty.to}</span>
								{:else}
									<span class="whitespace-nowrap">for {#if c.lasts.from}{c.lasts.from} →{' '}{/if}<span class="font-semibold">{c.lasts.to}</span>,</span>
									<span class="whitespace-nowrap">difficulty {#if c.difficulty.from && !c.difficulty.same}{c.difficulty.from} →{' '}{/if}<span class="font-semibold">{c.difficulty.to}</span></span>
								{/if}
							</dd>
						{/each}
					</dl>
				</div>
			{:else if effect}
				<p class="text-[13px] text-muted">{learning ? 'The first review date is set when you finish learning this word.' : 'This is extra practice: the review date and memory stay as they are.'}</p>
			{:else if effectError}
				<p class="text-[13px] text-bad" role="alert">Could not work out what this answer changes: {effectError}</p>
			{/if}
			{#if !trends.length}
				<p class="text-[13px] text-muted">The chart starts after two scheduled reviews.</p>
			{:else}
				<div class="space-y-1 text-[13px] text-muted">
					{#each trends as t (t.skill)}
						<p>You {SKILL_NAME[t.skill]}: <span class="font-semibold {COLOR[t.trend]}">{TEXT[t.trend]}.</span> Lasts about {span(t.now)}, on {dateFmt(t.since)} it was {span(t.before)}.</p>
					{/each}
					<p>{data.correct} of {data.answers} saved answers correct.</p>
				</div>
				<LineChart {series} kind="linepoints" xScale="time" xFormat={dateFmt} {yDomain} {yTicks} yFormat={(v) => dayTick(10 ** v)} yLabel="how long you remember it" endNames={false} height={180} />
			{/if}
			{#if path.length >= 2}
				<div class="flex flex-wrap items-center justify-between gap-2">
					<p class="text-[13px] font-medium">Path of this word <span class="font-normal text-muted">(each arrow is one review)</span></p>
					{#if withPath.length > 1}
						<div class="flex gap-1" role="group" aria-label="Which memory">
							{#each withPath as k (k)}
								<button type="button" class="btn-quiet h-8 text-xs {k === pathSkill ? 'bg-sunken font-semibold text-ink' : ''}" aria-pressed={k === pathSkill} onclick={() => (chosen = k)}>{SKILL_NAME[k]}</button>
							{/each}
						</div>
					{/if}
				</div>
				<WordPath points={path} format={dayTick} />
			{/if}
		{/if}
	{/if}
</div>
