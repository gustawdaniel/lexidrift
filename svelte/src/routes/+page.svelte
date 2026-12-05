<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { errorMessage } from '#lib/state/api.js';
	import { learn } from '#lib/state/learn.svelte.js';
	import { session } from '#lib/state/session.svelte.js';
	import { LANG_BORDER } from '#lib/langs.js';
	import LearnCard from '#lib/ui/LearnCard.svelte';
	import RecognizeCard from '#lib/ui/RecognizeCard.svelte';
	import TypeCard from '#lib/ui/TypeCard.svelte';
	import LangBadge from '#lib/ui/LangBadge.svelte';

	let saveError = $state<string | null>(null);
	let saving = $state(false);

	onMount(() => learn.start());
	onDestroy(() => learn.stop());

	const item = $derived(learn.current);
	const native = $derived(session.me?.nativeLanguage ?? 'pl');
	const accuracy = $derived(learn.reviewedThisSession ? Math.round((learn.correctThisSession / learn.reviewedThisSession) * 100) : null);

	async function send(payload: { rating?: number; correct?: boolean; hinted?: boolean; answer?: string; timeTakenMs: number }) {
		if (!item || saving) return;
		saving = true;
		saveError = null;
		try {
			await learn.answer(item, payload);
		} catch (e) {
			saveError = errorMessage(e);
		} finally {
			saving = false;
		}
	}
</script>

<svelte:head><title>Learn · lexidrift</title></svelte:head>

<div class="mb-4 flex items-center gap-3 font-mono text-[12px] text-faint">
	<span>done {learn.reviewedThisSession}</span>
	{#if accuracy !== null}<span>· {accuracy}% ok</span>{/if}
	<span>· queue {learn.queue.length}</span>
	{#if learn.waiting}<span title="Words in a learning step come back in a few minutes">· {learn.waiting} coming back</span>{/if}
	<span class="ml-auto flex gap-2">
		{#each session.me?.learningLanguages ?? [] as l (l)}<LangBadge lang={l} label={false} />{/each}
	</span>
</div>

{#if saveError}
	<p class="mb-4 rounded-md border border-bad/40 bg-bad-soft px-3 py-2 text-sm text-bad">Could not save the answer: {saveError}</p>
{/if}

{#if learn.error}
	<div class="rounded-md border border-bad/40 bg-bad-soft p-4 text-sm text-bad">
		<p class="font-medium">Could not load the session</p>
		<p class="mt-1 font-mono text-xs break-words">{learn.error}</p>
		<button class="btn mt-3" onclick={() => learn.fetchMore()}>Try again</button>
	</div>
{:else if item}
	<div class="rounded-xl border-l-4 border border-line bg-panel p-5 shadow-sm {LANG_BORDER[item.lang]}" aria-busy={saving}>
		{#key item.key}
			{#if item.mode === 'learn'}
				<LearnCard definition={item.definition} {native} onrate={(rating) => send({ rating, timeTakenMs: 0 })} />
			{:else if item.mode === 'recognize'}
				<RecognizeCard definition={item.definition} {native} onrate={(rating, ms) => send({ rating, timeTakenMs: ms })} />
			{:else}
				<TypeCard definition={item.definition} {native} mode={item.mode} onanswer={(p) => send(p)} />
			{/if}
		{/key}
	</div>
	<div class="mt-3 flex justify-end">
		<button class="text-xs text-faint hover:text-muted" onclick={() => item && learn.skip(item)}>skip for now</button>
	</div>
{:else if learn.loading}
	<div class="h-80 animate-pulse rounded-xl border border-line bg-panel"></div>
{:else}
	<div class="rounded-xl border border-line bg-panel p-8 text-center">
		<p class="text-lg font-semibold">All done for now.</p>
		<p class="mt-2 text-muted">No reviews due and today's new words are in. Come back later — spacing is what makes it stick.</p>
		<button class="btn mt-4" onclick={() => { learn.reset(); learn.fetchMore(); }}>Check again</button>
	</div>
{/if}
