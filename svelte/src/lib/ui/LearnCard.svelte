<script lang="ts">
	import type { Definition } from '../state/api';
	import type { Lang } from '../langs';
	import LangBadge from './LangBadge.svelte';
	import Speak from './Speak.svelte';
	import WordImage from './WordImage.svelte';
	import Kbd from './Kbd.svelte';

	// Pierwsze spotkanie ze słowem: obraz, wymowa, znaczenie i przykład w kontekście.
	// "Nowe" = krótki krok nauki (wróci za minutę jako test), "Już znam" = od razu dłuższy odstęp.
	let { definition, native, onrate }: { definition: Definition; native: Lang; onrate: (rating: number) => void } = $props();
	const example = $derived(definition.examples[0]);

	function onkey(e: KeyboardEvent) {
		if (e.target instanceof HTMLInputElement) return;
		if (e.key === '1' || e.key === ' ' || e.key === 'Enter') {
			e.preventDefault();
			onrate(1);
		} else if (e.key === '2') onrate(4);
	}
</script>

<svelte:window onkeydown={onkey} />

<article class="space-y-4">
	<div class="flex items-center justify-between">
		<span class="label-caps">new word · #{definition.rank}</span>
		<LangBadge lang={definition.lang} />
	</div>
	<WordImage prompt={example?.image_prompt} />
	<div class="flex items-center gap-2">
		<h2 class="text-3xl font-semibold tracking-tight">{definition.word}</h2>
		<Speak lang={definition.lang} text={definition.word} />
		{#if example?.part_of_speech}<span class="font-mono text-xs text-faint">{example.part_of_speech}</span>{/if}
	</div>
	<p class="text-lg text-accent-ink">{definition.translation[native]}</p>
	<p class="text-muted">{definition.definition[native]}</p>
	{#if example}
		<div class="space-y-1 rounded-md border border-line-soft bg-sunken p-3">
			<div class="flex items-start gap-2">
				<p class="flex-1">{example[definition.lang]}</p>
				<Speak lang={definition.lang} text={example[definition.lang]} label="Play example" />
			</div>
			<p class="text-sm text-faint">{example[native]}</p>
		</div>
	{/if}
	<div class="flex gap-2 pt-2">
		<button class="btn-primary flex-1" onclick={() => onrate(1)}>New to me <Kbd k="1" /></button>
		<button class="btn flex-1" onclick={() => onrate(4)}>Already know it <Kbd k="2" /></button>
	</div>
</article>
