<script lang="ts">
	import { untrack } from 'svelte';
	import type { Lang } from '../langs';
	import { api, type RelatedWords } from '../state/api';
	import { load as stored, save } from '../state/storage';
	import Speak from './Speak.svelte';

	// Po odpowiedzi: słowa bliskie z różnicą i przeciwne. Ukryte raz zostają ukryte przy następnych kartach.
	let { id, lang, initial = null }: { id: string; lang: Lang; initial?: RelatedWords | null } = $props();

	const KEY = 'ld.related';
	let open = $state(stored(KEY, true));
	let data = $state<RelatedWords | null>(untrack(() => initial));
	let loading = $state(false);
	let failed = $state(false);

	async function load() {
		if (loading || data) return;
		loading = true;
		failed = false;
		try {
			// pierwszy raz opis dopiero powstaje, to trwa kilkanaście sekund
			data = await api<RelatedWords>(`/v2/words/${id}/related`, { timeoutMs: 60_000 });
		} catch {
			failed = true;
		} finally {
			loading = false;
		}
	}
	$effect(() => {
		if (open) untrack(() => void load());
	});
	function toggle(e: MouseEvent) {
		open = !open;
		save(KEY, open);
		// po kliknięciu myszą Enter ma dalej prowadzić do następnej karty
		if (e.detail) (e.currentTarget as HTMLElement).blur();
	}
	const empty = $derived(data !== null && !data.similar.length && !data.opposite.length);
</script>

{#if !empty}
	<!-- Enter i spacja na przycisku nie mogą przełączyć karty -->
	<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
	<div class="space-y-3 border-t border-line pt-3" role="group" aria-label="Similar and opposite words" onkeydown={(e) => e.stopPropagation()}>
		<div class="flex items-center justify-between gap-3">
			<span class="text-[13px] font-medium">Similar and opposite words</span>
			<button type="button" class="btn-quiet h-9" aria-expanded={open} onclick={toggle}>{open ? 'Hide' : 'Show'}</button>
		</div>
		{#if open}
			{#if failed}
				<div class="flex flex-wrap items-center gap-2 text-[13px] text-muted" role="status">
					<span>Could not load them.</span>
					<button type="button" class="btn-quiet h-9" onclick={() => void load()}>Try again</button>
				</div>
			{:else if !data}
				<div class="h-40 animate-pulse rounded-xl bg-sunken" aria-busy="true"></div>
			{:else}
				{#if data.similar.length}
					<ul class="space-y-3">
						{#each data.similar as s (s.word)}
							<li class="space-y-0.5 text-sm">
								<div class="flex flex-wrap items-center gap-x-2">
									<span class="font-semibold" {lang}>{s.word}</span>{#if s.rank}<span class="text-xs text-muted" title="Frequency rank">#{s.rank}</span>{/if}
									<Speak {lang} text={s.word} />
									<span class="text-muted">{s.meaning}</span>
									{#if s.learning}<span class="text-xs text-ok" title="This word is already among your cards">in your cards</span>{/if}
								</div>
								<p>{s.difference}</p>
								<p class="text-[13px] text-muted"><span {lang}>{s.example}</span> · {s.translation}{#if s.source}
										· <a class="text-xs text-faint underline underline-offset-2 hover:text-ink" href="https://tatoeba.org/en/sentences/show/{s.source.id}" target="_blank" rel="noreferrer" title="Sentence by {s.source.author}, Tatoeba, CC BY 2.0">{s.source.author} / Tatoeba</a>{/if}</p>
							</li>
						{/each}
					</ul>
				{/if}
				{#if data.opposite.length}
					<div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
						<span class="text-[13px] text-muted">Opposite:</span>
						{#each data.opposite as o (o.word)}
							<span class="inline-flex items-center gap-1.5"><span class="font-semibold" {lang}>{o.word}</span>{#if o.rank}<span class="text-xs text-muted" title="Frequency rank">#{o.rank}</span>{/if}<Speak {lang} text={o.word} /><span class="text-muted">{o.meaning}</span></span>
						{/each}
					</div>
				{/if}
			{/if}
		{/if}
	</div>
{/if}
