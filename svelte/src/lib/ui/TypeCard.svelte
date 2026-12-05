<script lang="ts">
	import { api, errorMessage, type Cloze, type Definition, type Verdict } from '../state/api';
	import type { Lang } from '../langs';
	import LangBadge from './LangBadge.svelte';
	import Speak from './Speak.svelte';
	import Kbd from './Kbd.svelte';

	// Przywołanie z pamięci przez wpisanie słowa: "produce" (z tłumaczenia) albo "cloze" (zdanie z luką od AI).
	let {
		definition,
		native,
		mode,
		onanswer
	}: {
		definition: Definition;
		native: Lang;
		mode: 'produce' | 'cloze';
		onanswer: (p: { correct: boolean; hinted: boolean; answer: string; timeTakenMs: number }) => void;
	} = $props();

	let cloze = $state<Cloze | null>(null);
	let loadError = $state<string | null>(null);
	let answer = $state('');
	let hintLevel = $state(0);
	let checking = $state(false);
	let verdict = $state<Verdict | null>(null);
	let checkError = $state<string | null>(null);
	let input: HTMLInputElement | undefined = $state();
	let startedAt = Date.now();

	const expected = $derived(mode === 'cloze' && cloze ? cloze.answer : definition.word);
	const promptText = $derived(
		mode === 'cloze' && cloze ? cloze.sentence : `${definition.translation[native]} — ${definition.definition[native]}`
	);
	const hint = $derived(hintLevel === 0 ? '' : expected.slice(0, Math.min(expected.length - 1, hintLevel)) + '…');

	$effect(() => {
		if (mode !== 'cloze') return;
		const id = definition.id;
		cloze = null;
		loadError = null;
		api<Cloze>('/v2/exercise/cloze', { method: 'POST', body: { definitionId: id } })
			.then((c) => {
				cloze = c;
				startedAt = Date.now();
			})
			.catch((e) => (loadError = errorMessage(e)));
	});

	$effect(() => {
		if (input && !verdict) input.focus();
	});

	async function check() {
		if (checking || verdict) return;
		checking = true;
		checkError = null;
		try {
			verdict = await api<Verdict>('/v2/check', {
				method: 'POST',
				body: { definitionId: definition.id, answer, expected, prompt: promptText }
			});
		} catch (e) {
			checkError = errorMessage(e);
		} finally {
			checking = false;
		}
	}

	function submit(correct: boolean) {
		onanswer({ correct, hinted: hintLevel > 0, answer, timeTakenMs: Date.now() - startedAt });
	}

	function onkeydown(e: KeyboardEvent) {
		if (e.key !== 'Enter') return;
		e.preventDefault();
		if (!verdict) void check();
		else submit(verdict.correct);
	}
</script>

<svelte:window onkeydown={(e) => verdict && e.key === 'Enter' && !(e.target instanceof HTMLInputElement) && submit(verdict.correct)} />

<article class="space-y-4">
	<div class="flex items-center justify-between">
		<span class="label-caps">{mode === 'cloze' ? 'fill the gap' : 'say it in'} <LangBadge lang={definition.lang} label={false} /></span>
		<LangBadge lang={definition.lang} />
	</div>

	{#if mode === 'cloze' && !cloze && !loadError}
		<div class="h-16 animate-pulse rounded-md bg-sunken"></div>
	{:else if loadError}
		<p class="rounded-md border border-bad/40 bg-bad-soft px-3 py-2 text-sm text-bad">Could not build the exercise: {loadError}</p>
	{:else if mode === 'cloze' && cloze}
		<p class="text-2xl leading-snug">{cloze.sentence}</p>
		<p class="text-sm text-faint">{cloze.translation}</p>
		{#if cloze.source === 'examples'}<p class="font-mono text-[11px] text-faint" title={cloze.aiError}>offline exercise (AI unavailable)</p>{/if}
	{:else}
		<p class="text-2xl text-accent-ink">{definition.translation[native]}</p>
		<p class="text-muted">{definition.definition[native]}</p>
	{/if}

	{#if !loadError}
		<div class="flex gap-2">
			<input
				bind:this={input}
				bind:value={answer}
				{onkeydown}
				disabled={Boolean(verdict) || checking}
				class="field h-10 text-base"
				placeholder={hint || `type in ${definition.lang.toUpperCase()}…`}
				autocomplete="off"
				autocapitalize="off"
				spellcheck="false"
				lang={definition.lang}
			/>
			{#if !verdict}
				<button class="btn h-10" onclick={() => (hintLevel += 1)} title="Hint (counts as Hard)">hint</button>
				<button class="btn-primary h-10" onclick={check} disabled={checking}>{checking ? '…' : 'Check'}<Kbd k="⏎" /></button>
			{/if}
		</div>
	{/if}

	{#if checkError}
		<p class="rounded-md border border-bad/40 bg-bad-soft px-3 py-2 text-sm text-bad">Check failed: {checkError}</p>
		<div class="flex gap-2">
			<button class="btn flex-1" onclick={() => submit(false)}>I was wrong</button>
			<button class="btn flex-1" onclick={() => submit(true)}>I was right</button>
		</div>
	{/if}

	{#if verdict}
		<div class="space-y-2 rounded-md border p-3 {verdict.correct ? 'border-ok/40 bg-ok-soft' : 'border-bad/40 bg-bad-soft'}">
			<div class="flex items-center gap-2">
				<span class="font-semibold {verdict.correct ? 'text-ok' : 'text-bad'}">{verdict.correct ? 'Correct' : 'Not quite'}</span>
				<span class="font-mono">{verdict.correctForm}</span>
				<Speak lang={definition.lang} text={verdict.correctForm} />
			</div>
			{#if verdict.feedback}<p class="text-sm">{verdict.feedback}</p>{/if}
			{#if verdict.by === 'fallback'}<p class="font-mono text-[11px] text-faint" title={verdict.aiError}>checked without AI (AI unavailable)</p>{/if}
		</div>
		<div class="flex gap-2">
			{#if !verdict.correct}
				<button class="btn" onclick={() => submit(true)} title="Count it as correct">I was right</button>
			{/if}
			<button class="btn-primary flex-1" onclick={() => submit(verdict!.correct)}>Next<Kbd k="⏎" /></button>
		</div>
	{/if}
</article>
