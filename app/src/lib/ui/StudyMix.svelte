<script lang="ts">
	import type { StudyMix } from '#lib/state/api.js';
	import { dayPlan } from '#lib/state/plan.svelte.js';
	import { shareOut } from '#lib/studyMix.js';

	// Plan dnia: czas i trzy udziały, które zawsze dają 100%. Języki i kolejność dobiera serwer.
	let { mix = $bindable(), usual }: { mix: StudyMix | null; usual: number } = $props();

	const PARTS = [
		['words', 'Words'],
		['write', 'Writing'],
		['listen', 'Listening']
	] as const;
	const saved = $derived(dayPlan.today);
	$effect(() => void dayPlan.load());

	function toggle(on: boolean) {
		mix = on ? { minutes: usual, words: 0.6, write: 0.2, listen: 0.2 } : null;
	}
</script>

<div>
	<h2 class="label-caps mb-2">My day</h2>
	<label class="flex items-center gap-2 text-sm"><input type="checkbox" checked={mix !== null} onchange={(e) => toggle(e.currentTarget.checked)} /> Plan my time between words, writing and listening</label>
	{#if mix}
		<label class="mt-4 flex items-center gap-2 text-sm"><input type="number" min="5" max="240" step="5" class="field w-24" value={mix.minutes} onchange={(e) => mix && (mix = { ...mix, minutes: Math.max(5, Math.min(240, Math.round(Number(e.currentTarget.value)) || mix.minutes)) })} /> minutes a day</label>
		<div class="mt-4 space-y-3">
			{#each PARTS as [key, name] (key)}
				<div>
					<div class="flex items-baseline justify-between gap-3 text-sm"><span class="text-muted">{name}</span><span class="font-medium tabular-nums">{Math.round(mix[key] * 100)}% · {Math.round(mix.minutes * mix[key])} min</span></div>
					<input type="range" class="w-full accent-accent" min="0" max="1" step="0.05" value={mix[key]} aria-label="Share of time for {name.toLowerCase()}" aria-valuetext="{Math.round(mix[key] * 100)}%" oninput={(e) => mix && (mix = shareOut(mix, key, Number(e.currentTarget.value)))} />
				</div>
			{/each}
		</div>
		<p class="mt-2 text-[13px] text-muted">
			{#if saved}At your pace the saved plan leaves room for about {saved.reviews} reviews a day.{' '}{/if}Rare words wait when there is no room, and you get fewer new ones. The app picks the language: writing where you understand more than you use, listening where you understand least. A missed day is spread over the next ones.
		</p>
	{/if}
</div>
