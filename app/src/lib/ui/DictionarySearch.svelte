<script lang="ts">
	import { api, errorMessage } from '../state/api';
	import { LANGS, LANG_NAME, statsWordUrl, type Lang } from '../langs';
	import LangBadge from './LangBadge.svelte';

	let { query = $bindable(), languages = $bindable() }: {query: string; languages: Lang[]} = $props();
	type Hit = {lang: Lang; word: string; rank: number; reason: string};
	let hits = $state<Hit[]>([]);
	let more = $state(false);
	let loading = $state(false);
	let error = $state('');
	let generation = 0;
	async function search(q: string, langs: string, offset: number, version: number) {
		loading = true;
		error = '';
		try {
			const data = await api<{matches: Hit[]; more: boolean}>(`/v2/dictionary?q=${encodeURIComponent(q)}&langs=${langs}&offset=${offset}`);
			if (generation !== version) return;
			hits = offset ? [...hits, ...data.matches] : data.matches;
			more = data.more;
		} catch (e) {
			if (generation === version) error = errorMessage(e);
		} finally {
			if (generation === version) loading = false;
		}
	}
	$effect(() => {
		const q = query.trim(), langs = languages.join(','), version = ++generation;
		hits = [];
		more = false;
		error = '';
		loading = !!q;
		if (!q) return;
		const timer = setTimeout(() => search(q, langs, 0, version), 220);
		return () => clearTimeout(timer);
	});
</script>

<section class="card mb-5 space-y-3 p-4">
	<label class="block font-semibold" for="dictionary">Discover words</label>
	<input id="dictionary" type="search" class="field w-full" placeholder="Search a word or translation, e.g. iść" maxlength="100" bind:value={query} />
	<div class="flex flex-wrap gap-2">
		{#each LANGS as l}
			<button class="btn h-8 {languages.includes(l) ? 'text-accent' : 'opacity-55'}" aria-pressed={languages.includes(l)}
				onclick={() => languages = languages.includes(l) ? languages.filter(x => x !== l) : [...languages, l]}
				disabled={languages.length === 1 && languages.includes(l)}><LangBadge lang={l} /> {LANG_NAME[l]}</button>
		{/each}
	</div>
	{#if query.trim()}
		{#each [['Meaning & related words', true], ['Spelling', false]] as [label, semantic]}
			{@const group = hits.filter(h => ['translation','similar'].includes(h.reason) === semantic)}
			{#if group.length}
				<h3 class="text-sm text-muted">{label}</h3>
				<div class="flex flex-wrap items-center gap-2">
					{#each group as h}
						<a class="rounded-xl border border-line px-3 py-2 hover:border-accent hover:text-accent" href={statsWordUrl(h.lang, h.word)}>
							<LangBadge lang={h.lang} /> <strong lang={h.lang}>{h.word}</strong>
							<span class="text-xs text-muted">#{h.rank}{h.reason === 'similar' ? ' · similar' : ''}</span>
						</a>
					{/each}
				</div>
			{/if}
		{/each}
		{#if error}<p class="notice-bad">{error}</p>
		{:else if loading}<p role="status" class="text-sm text-muted">Searching the dictionary…</p>
		{:else if !hits.length}<p class="text-sm text-muted">No matches in these languages.</p>
		{:else if more}<button class="btn" onclick={() => search(query.trim(), languages.join(','), hits.length, generation)}>More words</button>{/if}
		<p class="text-xs text-faint">Frequency ranks · <a class="underline" href="https://github.com/hermitdave/FrequencyWords">OpenSubtitles 2018 / FrequencyWords</a> · <a class="underline" href="https://creativecommons.org/licenses/by-sa/4.0/">CC BY-SA 4.0</a></p>
	{/if}
</section>
