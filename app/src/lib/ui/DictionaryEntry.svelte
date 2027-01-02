<script lang="ts">
	import { api, errorMessage, ApiError } from '../state/api';
	import { session } from '../state/session.svelte';
	import { LANGS, LANG_NAME, statsWordUrl, wordUrl, type Lang } from '../langs';
	import LangBadge from './LangBadge.svelte';

	type Texts = Partial<Record<Lang, string>>;
	type Related = { word: string; link?: string; meaning: string; difference?: string; example?: string; translation?: string; source?: {author: string; id: string} };
	type Entry = {
		lang: Lang; word: string; rank: number; english?: string; definition?: Texts;
		translations: {lang: Lang; text: string; word?: string}[];
		examples: {text: string; translations: Texts}[];
		related: {nativeLang: Lang; similar: Related[]; opposite: Related[]}[];
		nearby: {word: string; rank: number}[];
	};
	let { lang, word, learning }: {lang: string; word: string; learning: boolean} = $props();
	let entry = $state<Entry | null>();
	let error = $state('');
	let queue = $state('');
	const native = $derived(session.me?.nativeLanguage ?? 'en');
	const via = $derived(entry && entry.lang !== native && entry.definition?.[native] ? native : 'en');

	$effect(() => {
		let live = true;
		api<{entry: Entry | null}>(`/v2/dictionary/entry?lang=${encodeURIComponent(lang)}&word=${encodeURIComponent(word)}`)
			.then(data => { if (live) entry = data.entry; })
			.catch(e => { if (live) error = errorMessage(e); });
		return () => { live = false; };
	});
	async function add() {
		if (!entry) return;
		queue = 'Adding…';
		try {
			await api('/v2/queue', {method: 'POST', body: {lang: entry.lang, word: entry.word}});
			queue = 'In your queue';
		} catch (e) {
			queue = e instanceof ApiError && e.status === 409 ? 'In your cards' : errorMessage(e);
		}
	}
</script>

{#snippet linked(text: string, l: Lang, target?: string)}
	{#if target}<a class="font-medium text-accent hover:underline" lang={l} href={statsWordUrl(l,target)}>{text}</a>
	{:else}<span lang={l}>{text}</span>{/if}
{/snippet}

{#if error}<p class="notice-bad">{error}</p>
{:else if entry === undefined}<p role="status" class="text-muted">Loading dictionary…</p>
{:else if entry}
	{@const d = entry}
	<section class="card mb-5 space-y-5 p-5">
		<div class="flex flex-wrap items-center gap-3">
			<h1 class="text-2xl font-semibold"><LangBadge lang={d.lang} /> {d.word}</h1>
			<span class="text-sm text-muted">{LANG_NAME[d.lang]} · #{d.rank}</span>
			{#if d.definition}<a class="text-sm text-accent hover:underline" href={wordUrl(d.lang,d.word)} target="_blank" rel="noreferrer">Public page ↗</a>{/if}
			{#if !learning}
				{#if queue}<span role="status">{queue}</span>{:else}<button class="btn ml-auto" onclick={add}>Add to queue</button>{/if}
			{/if}
		</div>
		{#if d.english}
			<p class="text-xl font-medium" lang="en"><LangBadge lang="en" /> {d.english}</p>
		{/if}
		{#if d.definition}
			<div class="space-y-1">
				<p lang={d.lang}>{d.definition[d.lang]}</p>
				{#if via !== d.lang}<p class="text-muted" lang={via}>{d.definition[via]}</p>{/if}
			</div>
			<div class="flex flex-wrap gap-2">
				{#each d.translations as t}
					<span class="rounded-lg border border-line px-2 py-1"><LangBadge lang={t.lang} /> {@render linked(t.text,t.lang,t.word)}</span>
				{/each}
			</div>
		{:else}<p class="text-sm text-muted">No definition or translations yet.</p>{/if}
		{#each d.related as r}
			{#each [{title: 'Similar words', list: r.similar}, {title: 'Antonyms', list: r.opposite}] as group}
				{#if group.list.length}
					<div class="space-y-2">
						<h2 class="font-semibold">{group.title}</h2>
						{#each group.list as w}
							<div class="rounded-xl bg-sunken p-3">
								{@render linked(w.word,d.lang,w.link)} · {w.meaning}
								{#if w.difference}<p class="text-sm text-muted">{w.difference}</p>{/if}
								{#if w.example}<p class="mt-2" lang={d.lang}>{w.example}</p><p class="text-sm text-muted">{w.translation}</p>{/if}
								{#if w.source}<a class="text-xs underline" href="https://tatoeba.org/en/sentences/show/{w.source.id}">{w.source.author} / Tatoeba · CC BY 2.0</a>{/if}
							</div>
						{/each}
					</div>
				{/if}
			{/each}
		{/each}
		{#if d.examples.length}
			<div>
				<h2 class="font-semibold">Examples in context · {d.examples.length}</h2>
				<ol class="divide-y divide-line-soft">
					{#each d.examples as e}
						<li class="py-2">
							<p lang={d.lang}>{e.text}</p>
							{#each LANGS.filter(l => e.translations[l]) as l}
								<p class="text-sm text-muted" lang={l}><LangBadge lang={l} /> {e.translations[l]}</p>
							{/each}
						</li>
					{/each}
				</ol>
			</div>
		{/if}
		{#if d.nearby.length}
			<h2 class="font-semibold">Similar frequency</h2>
			<div class="flex flex-wrap gap-2">
				{#each d.nearby as n}
					<a class="rounded-lg border border-line px-2 py-1 hover:text-accent" href={statsWordUrl(d.lang,n.word)}>{n.word} <span class="text-xs text-muted">#{n.rank}</span></a>
				{/each}
			</div>
		{/if}
	</section>
{/if}
