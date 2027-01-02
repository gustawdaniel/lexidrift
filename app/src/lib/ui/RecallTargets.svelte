<script lang="ts">
	import { onMount } from 'svelte';
	import { api, errorMessage, type RecallTargets, type TargetGroup, type Targets } from '#lib/state/api.js';
	import { LANG_FLAG, LANG_NAME, type Lang } from '#lib/langs.js';

	// Suwak na język i rodzaj pamięci. Zakres przychodzi z API: tylko cele osiągalne i potwierdzone odpowiedziami ucznia.
	let { targets = $bindable(), limit }: { targets: Targets; limit: number } = $props();

	let data = $state<RecallTargets | null>(null);
	let error = $state('');
	onMount(load);
	async function load() {
		error = '';
		try {
			data = await api<RecallTargets>('/v2/targets');
		} catch (e) {
			error = errorMessage(e);
		}
	}

	const pc = (v: number) => `${Math.round(v * 100)}%`;
	const about = (v: number) => (v < 1 ? 'less than 1' : `about ${Math.round(v)}`);
	const chosen = (g: TargetGroup) => targets[g.lang]?.[g.skill] ?? null;
	const nearest = (g: TargetGroup, v: number) => g.points.reduce((a, b) => (Math.abs(b.target - v) < Math.abs(a.target - v) ? b : a));
	const effect = (g: TargetGroup) => {
		const v = chosen(g);
		return v === null || !g.points.length ? g.current : nearest(g, v);
	};
	const set = (g: TargetGroup, v: number | null) => (targets = { ...targets, [g.lang]: { ...targets[g.lang], [g.skill]: v } });

	const langs = $derived([...new Set((data?.groups ?? []).map((g) => g.lang))] as Lang[]);
	const total = $derived((data?.groups ?? []).reduce((s, g) => s + effect(g).perDay + (effect(g).meaning ?? 0), 0));
	const due = $derived((data?.groups ?? []).reduce((s, g) => s + effect(g).due, 0));
</script>

<div>
	<h2 class="label-caps mb-2">How much I want to remember</h2>
	<p class="max-w-prose text-[13px] text-muted">
		The share of reviews you want to get right at the first try, without a hint. A higher target brings words back sooner, so it costs more reviews. The numbers come from your own answers.
	</p>

	{#if error}
		<p class="mt-3 text-sm text-bad">{error} <button type="button" class="btn-quiet" onclick={load}>Try again</button></p>
	{:else if !data}
		<p class="mt-3 text-sm text-muted">Counting your reviews…</p>
	{:else if !data.groups.length}
		<p class="mt-3 text-sm text-muted">Targets appear here after your first reviews.</p>
	{:else}
		<div class="mt-4 space-y-5">
			{#each langs as l (l)}
				<div>
					<h3 class="text-sm font-medium">{LANG_FLAG[l]} {LANG_NAME[l]}</h3>
					{#each data.groups.filter((g) => g.lang === l) as g (g.skill)}
						{@const v = chosen(g)}
						{@const now = effect(g)}
						<div class="mt-2">
							<div class="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
								<span class="text-muted">{g.skill === 'active' ? 'Using the word' : 'Understanding it'} <span class="text-faint">· {g.words} {g.words === 1 ? 'word' : 'words'}</span></span>
								<span class="tabular-nums"><b class="font-medium">{v === null ? 'Automatic' : `Target ${pc(v)}`}</b> · {about(now.perDay)} a day</span>
							</div>
							{#if g.points.length > 1}
								<input
									type="range"
									class="mt-1 w-full accent-accent"
									min={Math.round(g.points[0].target * 100)}
									max={Math.round(g.points[g.points.length - 1].target * 100)}
									step="1"
									value={Math.round(nearest(g, v ?? g.current.real).target * 100)}
									aria-label="{LANG_NAME[l]}, target for {g.skill === 'active' ? 'using words' : 'understanding words'}, percent"
									aria-valuetext="{v === null ? 'Automatic' : pc(v)}, {about(now.perDay)} reviews a day"
									oninput={(e) => set(g, Number(e.currentTarget.value) / 100)}
								/>
							{/if}
							<div class="flex min-h-7 flex-wrap items-center justify-between gap-x-3 text-[13px] text-muted">
								<span>
									Expected: {pc(now.real)} right{#if now.meaning}{' · '}{about(now.meaning)} more a day ask for the meaning first{/if}{#if v !== null && now.due > g.current.due}<span>{' · '}{now.due - g.current.due} more today</span>{/if}
								</span>
								{#if v !== null}<button type="button" class="btn-quiet h-7 px-2 text-[13px]" onclick={() => set(g, null)}>Back to automatic</button>{/if}
							</div>
						</div>
					{/each}
				</div>
			{/each}
		</div>
		<p class="mt-4 rounded-lg bg-sunken px-3 py-2 text-sm">
			<b class="font-medium">All together {about(total)} reviews a day</b>{#if due}, {due} waiting today{/if}.
			{#if data.usualPerDay}<span class="text-muted">You usually do {data.usualPerDay}.</span>{/if}
			{#if total > limit}<span class="text-warn">That is above your daily limit of {limit}, so some words will come later than planned.</span>{/if}
		</p>
		<p class="mt-2 text-[13px] text-muted">
			Automatic keeps the plain FSRS dates. The expected result can stay below the target, because no word comes back sooner than the next day. Words whose meaning is still weak keep their usual dates: you are asked for the meaning first. As words get stronger, the same target costs fewer reviews. Dates change when you save.
			{#if data.check.n >= 20}
				Checked on your last {data.check.n} first tries: the error of these forecasts is {data.check.calibrated.toFixed(2)}, of plain FSRS {data.check.fsrs.toFixed(2)} (lower is better).
			{/if}
		</p>
	{/if}
</div>
