<script lang="ts">
	import type { StudyMix } from '#lib/state/api.js';
	import { dayPlan } from '#lib/state/plan.svelte.js';

	// Plan dnia: czas dzielony między słówka i słuchanie, a pisanie to jeden tekst dziennie. Języki i kolejność dobiera serwer.
	let { mix = $bindable(), usual }: { mix: StudyMix | null; usual: number } = $props();

	const saved = $derived(dayPlan.today);
	$effect(() => void dayPlan.load());

	function toggle(on: boolean) {
		mix = on ? { minutes: usual, write: 1, listen: 0.2 } : null;
	}
</script>

<div>
	<h2 class="label-caps mb-2">My day</h2>
	<label class="flex items-center gap-2 text-sm"><input type="checkbox" checked={mix !== null} onchange={(e) => toggle(e.currentTarget.checked)} /> Plan my time between words, writing and listening</label>
	{#if mix}
		<label class="mt-4 flex items-center gap-2 text-sm"><input type="number" min="5" max="240" step="5" class="field w-24" value={mix.minutes} onchange={(e) => mix && (mix = { ...mix, minutes: Math.max(5, Math.min(240, Math.round(Number(e.currentTarget.value)) || mix.minutes)) })} /> minutes a day</label>
		<div class="mt-4">
			<div class="flex items-baseline justify-between gap-3 text-sm tabular-nums"><span>Words: {Math.round(mix.minutes * (1 - mix.listen))} min</span><span>Listening: {Math.round(mix.minutes * mix.listen)} min</span></div>
			<input type="range" class="w-full accent-accent" min="0" max="1" step="0.05" value={mix.listen} aria-label="Share of time for listening" aria-valuetext="{Math.round(mix.listen * 100)}%" oninput={(e) => mix && (mix = { ...mix, listen: Number(e.currentTarget.value) })} />
		</div>
		<label class="mt-2 flex items-center gap-2 text-sm"><input type="checkbox" checked={mix.write > 0} onchange={(e) => mix && (mix = { ...mix, write: e.currentTarget.checked ? 1 : 0 })} /> Write one sentence or text a day</label>
		<p class="mt-2 text-[13px] text-muted">
			{#if saved}At your pace the saved plan leaves room for about {saved.reviews} reviews a day.{' '}{/if}Rare words wait when there is no room, and you get fewer new ones. The app picks the language: writing where you understand more than you use, listening where you understand least. Missed listening is spread over the next days. One finished episode is enough for a day.
		</p>
	{/if}
</div>
