<script lang="ts">
	import { api, errorMessage, type Chunks, type Definition, type QueuedMeta } from '../state/api';
	import { LANG_FLAG, type Lang } from '../langs';
	import { session } from '../state/session.svelte';
	import LangBadge from './LangBadge.svelte';
	import Speak from './Speak.svelte';
	import WordImage from './WordImage.svelte';
	import Kbd from './Kbd.svelte';
	import ReportDialog from './ReportDialog.svelte';
	import { autoSpeak, stopSpeaking } from '../media';
	import { prefs } from '../state/prefs.svelte';

	// Pierwsze spotkanie ze słowem. Zwykłe słowo: obraz, wymowa, znaczenie, przykład.
	// Słowo funkcyjne (que, de, в…): kilka typowych zwrotów zamiast jednego "tłumaczenia".
	// "Got it" = słowo wraca za 2 karty jako pytanie; "Already know it" = od razu do FSRS (Easy).
	// via = język objaśnień; mono = wprowadzamy słowo w języku nauki (definicja w nim), tłumaczenie mniejsze pod spodem
	let { definition, via, mono, queued, onlearned }: { definition: Definition; via: Lang; mono: boolean; queued?: QueuedMeta; onlearned: (alreadyKnown: boolean) => void } = $props();
	const native = $derived(via);
	const bridge = $derived(via !== definition.lang);
	const example = $derived(definition.examples[0]);
	let chunks = $state<Chunks | null>(null);
	let chunksError = $state<string | null>(null);
	let busy = $state(false);
	let showBackup = $state(false);

	// opcjonalny podgląd w języku ojczystym użytkownika (np. PL gdy uczysz się DE → EN)
	const backupLang = $derived.by(() => {
		const nl = session.me?.nativeLanguage;
		if (!nl || nl === via || nl === definition.lang) return null;
		return definition.translation[nl] ? nl : null;
	});

	$effect(() => {
		definition.id;
		showBackup = false;
	});

	$effect(() => {
		if (!definition.functionWord) return;
		const id = definition.id;
		chunks = null;
		chunksError = null;
		api<Chunks>('/v2/exercise/chunks', { method: 'POST', body: { definitionId: id } })
			.then((c) => (chunks = c))
			.catch((e) => (chunksError = errorMessage(e)));
	});

	// auto-czytanie: słowo, potem przykład (albo pierwszy zwrot dla słowa funkcyjnego)
	let spokenFor = '';
	$effect(() => {
		if (!prefs.autoRead) return;
		const sentence = definition.functionWord ? chunks?.chunks[0]?.text : example?.[definition.lang];
		const translation = bridge ? (definition.functionWord ? chunks?.chunks[0]?.translation : example?.[native]) : undefined;
		if (definition.functionWord && !chunks && !chunksError) return; // czekamy na zwroty
		if (spokenFor === definition.id) return;
		spokenFor = definition.id;
		void autoSpeak([
			{ lang: definition.lang, text: definition.word },
			{ lang: definition.lang, text: sentence },
			{ lang: native, text: translation }
		]);
		return () => stopSpeaking();
	});

	// zgłoszenie problemu z kartą nowego słowa: tylko zapis do przeglądu
	let reportOpen = $state(false);

	function done(alreadyKnown: boolean) {
		if (busy) return;
		busy = true;
		onlearned(alreadyKnown);
	}

	function replayAudio() {
		const sentence = definition.functionWord ? chunks?.chunks[0]?.text : example?.[definition.lang];
		void autoSpeak([
			{ lang: definition.lang, text: definition.word },
			{ lang: definition.lang, text: sentence }
		]);
	}

	function onkey(e: KeyboardEvent) {
		if (reportOpen || e.target instanceof HTMLInputElement) return;
		if (e.altKey && e.code === 'KeyR') {
			e.preventDefault();
			replayAudio();
			return;
		}
		if (e.key === '1' || e.key === ' ' || e.key === 'Enter') {
			e.preventDefault();
			done(false);
		} else if (e.key === '2') done(true);
	}
</script>

<svelte:window onkeydown={onkey} />

<article class="space-y-4">
	<div class="flex items-center justify-between">
		<span class="label-caps">
			new word · #{definition.rank}{definition.functionWord ? ' · learn it in phrases' : ''}{#if queued} · from {queued.bookTitle ?? (queued.source === 'readest' ? 'Readest' : queued.source === 'song' ? 'song' : 'queue')}{/if}
		</span>
		<LangBadge lang={definition.lang} />
	</div>
	{#if !definition.functionWord}<WordImage prompt={example?.image_prompt} />{/if}
	<div class="flex items-center gap-2">
		<h2 class="text-3xl font-semibold tracking-tight">{definition.word}</h2>
		<Speak lang={definition.lang} text={definition.word} />
		{#if example?.part_of_speech}<span class="font-mono text-xs text-faint">{example.part_of_speech}</span>{/if}
	</div>
	{#if mono || !bridge}
		<p class="text-lg text-accent-ink">{definition.definition[definition.lang]}</p>
		{#if bridge}<p class="text-sm text-faint">≈ {definition.translation[native]}</p>{/if}
	{:else}
		<p class="text-lg text-accent-ink">{definition.translation[native]}</p>
		<p class="text-muted">{definition.definition[native]}</p>
	{/if}
	{#if backupLang}
		{#if showBackup}
			<div class="rounded-md border border-line-soft bg-sunken/70 px-3 py-2 text-sm">
				<p class="font-medium text-ink">
					<span class="mr-1.5 text-xs">{LANG_FLAG[backupLang]}</span>{definition.translation[backupLang]}
				</p>
				{#if definition.definition[backupLang]}
					<p class="mt-0.5 text-xs text-muted">{definition.definition[backupLang]}</p>
				{/if}
				{#if example?.[backupLang]}
					<p class="mt-1 text-xs text-faint">“{example[backupLang]}”</p>
				{/if}
			</div>
		{:else}
			<button
				type="button"
				class="cursor-pointer rounded border border-line bg-sunken px-2 py-0.5 font-mono text-[11px] text-faint hover:border-accent hover:text-ink"
				onclick={() => (showBackup = true)}
			>
				{LANG_FLAG[backupLang]} Show in {backupLang.toUpperCase()}
			</button>
		{/if}
	{/if}

	{#if queued?.contextSentence}
		<div class="space-y-1 rounded-md border border-accent-line bg-accent-soft/50 p-3">
			<p class="font-mono text-[10px] tracking-wider text-accent-ink uppercase">{queued.bookTitle ? `From ${queued.bookTitle}` : 'From your reading'}</p>
			<div class="flex items-start gap-2">
				<p class="flex-1 text-sm">{queued.contextSentence}</p>
				<Speak lang={definition.lang} text={queued.contextSentence} label="Play book sentence" />
			</div>
		</div>
	{/if}

	{#if definition.functionWord}
		{#if chunks}
			<ul class="space-y-2">
				{#each chunks.chunks as c (c.text)}
					<li class="rounded-md border border-line-soft bg-sunken p-3">
						<div class="flex items-start gap-2">
							<p class="flex-1">{c.text}</p>
							<Speak lang={definition.lang} text={c.text} label="Play phrase" />
						</div>
						{#if c.translation}<p class="text-sm text-faint">{c.translation}</p>{/if}
					</li>
				{/each}
			</ul>
			{#if chunks.source === 'examples'}<p class="font-mono text-[11px] text-faint" title={chunks.aiError}>phrases from examples (AI unavailable)</p>{/if}
		{:else if chunksError}
			<p class="rounded-md border border-bad/40 bg-bad-soft px-3 py-2 text-sm text-bad">Could not load phrases: {chunksError}</p>
		{:else}
			<div class="h-24 animate-pulse rounded-md bg-sunken"></div>
		{/if}
	{:else if example}
		<div class="space-y-1 rounded-md border border-line-soft bg-sunken p-3">
			<div class="flex items-start gap-2">
				<p class="flex-1">{example[definition.lang]}</p>
				<Speak lang={definition.lang} text={example[definition.lang]} label="Play example" />
			</div>
			{#if bridge}<p class="text-sm text-faint">{example[native]}</p>{/if}
		</div>
	{/if}
	<div class="flex gap-2 pt-2">
		<button class="btn-primary flex-1" onclick={() => done(false)} disabled={busy}>Got it <Kbd k="⏎" /></button>
		<button class="btn flex-1" onclick={() => done(true)} disabled={busy}>Already know it <Kbd k="2" /></button>
	</div>
	<div class="flex justify-end">
		<button class="text-[11px] text-faint hover:text-bad" onclick={() => { stopSpeaking(); reportOpen = true; }}>report a problem</button>
	</div>
	{#if reportOpen}
		<ReportDialog
			context={{
				definitionId: definition.id,
				mode: 'learn',
				shown: {
					word: definition.word,
					translation: definition.translation[native],
					definition: definition.definition[mono || !bridge ? definition.lang : native],
					sentence: definition.functionWord ? chunks?.chunks.map((c) => c.text).join(' | ') : example?.[definition.lang],
					sentenceTranslation: definition.functionWord ? chunks?.chunks.map((c) => c.translation).join(' | ') : example?.[native],
					imagePrompt: definition.functionWord ? undefined : example?.image_prompt
				}
			}}
			onclose={() => (reportOpen = false)}
			ondone={() => undefined}
		/>
	{/if}
</article>
