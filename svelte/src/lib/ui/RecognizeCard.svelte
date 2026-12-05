<script lang="ts">
	import type { Definition } from '../state/api';
	import type { Lang } from '../langs';
	import LangBadge from './LangBadge.svelte';
	import Speak from './Speak.svelte';
	import WordImage from './WordImage.svelte';
	import Kbd from './Kbd.svelte';

	// Rozpoznanie: widzisz słowo, przypominasz sobie znaczenie, odkrywasz i oceniasz się sam (1–4).
	let { definition, native, onrate }: { definition: Definition; native: Lang; onrate: (rating: number, ms: number) => void } = $props();
	let revealed = $state(false);
	const startedAt = Date.now();
	const example = $derived(definition.examples[0]);

	const grades = [
		{ r: 1, label: 'Again', cls: 'btn-danger' },
		{ r: 2, label: 'Hard', cls: 'btn' },
		{ r: 3, label: 'Good', cls: 'btn-primary' },
		{ r: 4, label: 'Easy', cls: 'btn' }
	];

	function onkey(e: KeyboardEvent) {
		if (e.target instanceof HTMLInputElement) return;
		if (!revealed && (e.key === ' ' || e.key === 'Enter')) {
			e.preventDefault();
			revealed = true;
		} else if (revealed && ['1', '2', '3', '4'].includes(e.key)) {
			onrate(Number(e.key), Date.now() - startedAt);
		} else if (revealed && (e.key === ' ' || e.key === 'Enter')) {
			e.preventDefault();
			onrate(3, Date.now() - startedAt);
		}
	}
</script>

<svelte:window onkeydown={onkey} />

<article class="space-y-4">
	<div class="flex items-center justify-between">
		<span class="label-caps">what does it mean?</span>
		<LangBadge lang={definition.lang} />
	</div>
	<div class="flex items-center gap-2">
		<h2 class="text-3xl font-semibold tracking-tight">{definition.word}</h2>
		<Speak lang={definition.lang} text={definition.word} />
	</div>
	{#if example}<p class="text-muted">{example[definition.lang]}</p>{/if}

	{#if !revealed}
		<button class="btn-primary w-full" onclick={() => (revealed = true)}>Show answer <Kbd k="space" /></button>
	{:else}
		<WordImage prompt={example?.image_prompt} />
		<p class="text-lg text-accent-ink">{definition.translation[native]}</p>
		<p class="text-sm text-muted">{definition.definition[native]}</p>
		{#if example}<p class="text-sm text-faint">{example[native]}</p>{/if}
		<div class="grid grid-cols-4 gap-2 pt-2">
			{#each grades as g (g.r)}
				<button class={g.cls} onclick={() => onrate(g.r, Date.now() - startedAt)}>{g.label}<Kbd k={String(g.r)} /></button>
			{/each}
		</div>
	{/if}
</article>
