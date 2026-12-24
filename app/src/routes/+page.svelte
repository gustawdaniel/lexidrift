<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { errorMessage, type AnswerMode, type AnswerPayload } from '#lib/state/api.js';
	import { learn, type Entry } from '#lib/state/learn.svelte.js';
	import { session } from '#lib/state/session.svelte.js';
	import { LANG_NAME } from '#lib/langs.js';
	import ContrastCard from '#lib/ui/ContrastCard.svelte';
	import LearnCard from '#lib/ui/LearnCard.svelte';
	import AnswerCard from '#lib/ui/AnswerCard.svelte';
	import LangBadge from '#lib/ui/LangBadge.svelte';
	import { prefs } from '#lib/state/prefs.svelte.js';

	let saveError = $state<string | null>(null);

	onMount(() => {
		learn.start();
		const onReturn = () => {
			if (document.visibilityState !== 'hidden' && !learn.rolloverIfNeeded()) void learn.reconnect();
		};
		document.addEventListener('visibilitychange', onReturn);
		window.addEventListener('focus', onReturn);
		window.addEventListener('online', onReturn);
		return () => {
			document.removeEventListener('visibilitychange', onReturn);
			window.removeEventListener('focus', onReturn);
			window.removeEventListener('online', onReturn);
		};
	});
	onDestroy(() => learn.stop());

	const entry = $derived(learn.current);
	const native = $derived(session.me?.nativeLanguage ?? 'pl');
	const accuracy = $derived(learn.today.answers ? Math.round((learn.today.correct / learn.today.answers) * 100) : null);

	// język objaśnień tej karty (stare zapisane kolejki nie mają pola explain)
	function viaOf(e: Entry) {
		return e.item.explain?.via ?? session.me?.explainVia?.[e.item.lang] ?? native;
	}

	async function learned(e: Entry, alreadyKnown: boolean) {
		saveError = null;
		try {
			await learn.learned(e, alreadyKnown);
		} catch (err) {
			saveError = errorMessage(err);
		}
	}

	// plan mylonych par: testy wchodzą między karty, lista jest na końcu sesji
	$effect(() => void learn.loadMixedUp());

	// błąd zapisu pokazuje sama karta (zostaje na ekranie, można ponowić)
	function answered(e: Entry, p: AnswerPayload) {
		return learn.answer(e, p);
	}
</script>

<svelte:head><title>Learn · lexidrift</title></svelte:head>

<!-- jedna kolumna: na ekranie nauki liczy się tylko karta -->
<div class="mx-auto max-w-2xl">
<!-- nad kartą tylko jeden wąski pasek postępu (albo drill), żeby karta mieściła się nad klawiaturą -->
{#if learn.practiceCount > 0}
	{@const dp = learn.practiceProgress}
	<div class="mb-3 flex items-center gap-3 text-[13px] text-muted tabular-nums" title="Drill does not change today's word count or schedule">
		<span class="font-medium text-ink">{learn.practiceScope === 'leeches' ? 'Hard words' : 'Drill'}</span>
		<div class="h-1.5 flex-1 overflow-hidden rounded-full bg-line">
			<div class="h-full rounded-full bg-accent transition-[width] duration-200" style="width:{dp.ratio * 100}%"></div>
		</div>
		<span>{dp.done} / {dp.total}</span>
		<button type="button" class="btn-quiet h-8" onclick={() => learn.exitPractice()}>Exit</button>
	</div>
{:else if learn.today.answers || learn.progress.total}
	{@const pr = learn.progress}
	<div class="mb-3 flex items-center gap-3 text-[13px] text-muted tabular-nums">
		<div class="h-1.5 flex-1 overflow-hidden rounded-full bg-line" role="progressbar" aria-label="Words done today" aria-valuemin="0" aria-valuemax={pr.total} aria-valuenow={pr.done}>
			<div class="h-full rounded-full transition-[width] duration-200 {pr.ratio >= 1 ? 'bg-ok' : 'bg-accent'}" style="width:{pr.ratio * 100}%"></div>
		</div>
		<span title="Reviews and new words for today">{pr.done} / {pr.total}</span>
		<span class={learn.today.minutes >= prefs.dailyMinutes ? 'text-ok' : ''} title="Minutes of answering and your daily goal (Settings)">{Math.round(learn.today.minutes)} / {prefs.dailyMinutes} min</span>
	</div>
{/if}
{#if learn.waitingToSync}
	<p role="status" class="mb-3 text-xs text-muted" title="Saved on this device. They are sent as soon as the connection is back.">
		{learn.waitingToSync} answer{learn.waitingToSync === 1 ? '' : 's'} waiting to sync
	</p>
{/if}
{#if learn.practiceEmpty}
	<p class="mb-3 rounded-lg bg-sunken px-3 py-2 text-sm text-muted">{learn.practiceEmpty}</p>
{/if}

{#if saveError}
	<p class="mb-3 notice-bad">Could not save: {saveError}</p>
{/if}

{#if learn.error}
	<div class="rounded-2xl border border-bad/40 bg-bad-soft p-5 text-sm text-bad">
		<p class="font-medium">Could not load the session</p>
		<p class="mt-1 font-mono text-xs break-words">{learn.error}</p>
		<button class="btn mt-3" onclick={() => learn.fetchMore()}>Try again</button>
	</div>
{:else if learn.lesson}
	<div class="card p-4 sm:p-7">
		{#key learn.lesson}
			<ContrastCard lesson={learn.lesson} onfinish={(correct, total) => learn.finishLesson(correct, total)} />
		{/key}
	</div>
{:else if entry}
	{#if entry.isProbe}
		<p class="mb-2 text-[13px] text-muted" title="A new word shown as a question first. Right without hints → it goes straight to your known words. Wrong → nothing to learn now: it stays in the pool and comes back when it is the most useful word to learn. Every answer tunes the vocabulary model (Stats → Word map).">
			Quick check: do you already know this word?
		</p>
	{/if}
	<div class="card p-4 sm:p-7">
		{#key entry.key + ':' + entry.attempts + ':' + entry.mode}
			{#if entry.mode === 'learn'}
				<LearnCard definition={entry.item.definition} via={viaOf(entry)} mono={entry.item.explain?.mono ?? false} queued={entry.item.queued} onlearned={(known) => learned(entry, known)} />
			{:else}
				<AnswerCard
					definition={entry.item.definition}
					via={viaOf(entry)}
					mono={entry.item.explain?.mono ?? false}
					mode={entry.mode as AnswerMode}
					streak={entry.streak}
					needed={learn.needed(entry)}
					attempt={entry.attempts}
					chunkSeed={entry.chunkSeed ?? 0}
					onanswer={(p) => answered(entry, p)}
					onvoid={() => learn.voidAnswer(entry)}
				/>
			{/if}
		{/key}
	</div>
{:else if learn.loading}
	<div class="card h-80 animate-pulse"></div>
{:else}
	<div class="card space-y-6 p-6 sm:p-8">
		<div class="space-y-2">
			<h1 class="text-2xl font-semibold tracking-tight">{learn.postponed ? 'That is your limit for today' : 'All done for today'}</h1>
			<p class="max-w-prose text-muted">
				{#if learn.postponed}
					{learn.postponed} more {learn.postponed === 1 ? 'review waits' : 'reviews wait'} and will be spread over the next days, the words closest to being forgotten first.{#if learn.newPaused} New words are paused until fewer than 100 are waiting.{/if}
				{:else}
					No reviews are left. The next ones come back when you are about to forget them.
				{/if}
			</p>
		</div>
		<div class="flex flex-wrap gap-2">
			{#if learn.postponed}
				<button class="btn h-11 px-5" onclick={() => learn.reviewMore(20)}>Review {Math.min(20, learn.postponed)} more</button>
			{/if}
			<button class="btn h-11 px-5" onclick={() => learn.practice('today')}>Drill today's weak words</button>
			{#if learn.focusLang}
				<button class="btn h-11 px-5" onclick={() => learn.setFocusLang(null)}>Show all languages</button>
			{/if}
		</div>
		<div class="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-6">
			<div>
				<h2 class="font-semibold">Now use them</h2>
				<p class="mt-1 text-muted">Write one sentence with words you understand but do not use yet.</p>
			</div>
			<a href="/write" class="btn-primary h-11 px-5">Write a sentence</a>
		</div>
		{#if learn.lessonError}<p class="notice-bad">{learn.lessonError}</p>{/if}
		{#if learn.duePairs.length}
			{@const run = learn.duePairs.slice(0, 5)}
			<div class="space-y-3 border-t border-line pt-6">
				<div>
					<h2 class="font-semibold">Words you mix up</h2>
					<p class="mt-1 text-muted">{run.map((p) => p.words.join(' / ')).join(', ')}</p>
				</div>
				<div class="flex flex-wrap gap-2">
					<button class="btn h-11 px-5" onclick={() => learn.runLessons(run)} disabled={learn.lessonLoading !== null}>{learn.lessonLoading ? 'Preparing…' : `Practise ${run.length === 1 ? 'this pair' : `these ${run.length}`}`}</button>
					<a href="/words/mix-ups" class="btn h-11 px-5">See all mix-ups</a>
				</div>
			</div>
		{/if}
	</div>
{/if}

<!-- filtr języka i akcje poboczne pod kartą — nie zabierają miejsca nad klawiaturą -->
{#if !learn.lesson}
	<div class="mt-3 flex flex-wrap items-center gap-x-1 gap-y-1">
		{#each session.me?.learningLanguages ?? [] as l (l)}
			<button
				type="button"
				class="inline-flex h-9 min-w-9 cursor-pointer items-center justify-center rounded-lg px-1 transition-opacity {learn.focusLang && learn.focusLang !== l ? 'opacity-45 hover:opacity-90' : 'hover:bg-sunken'}"
				aria-pressed={learn.focusLang === l}
				aria-label={learn.focusLang === l ? 'Show all languages' : `Only ${LANG_NAME[l]}`}
				title={learn.focusLang === l ? 'Show all languages' : `Only ${LANG_NAME[l]}`}
				onclick={() => learn.setFocusLang(l)}
			>
				<LangBadge lang={l} label={false} />
			</button>
		{/each}
		<span class="ml-auto flex items-center">
			<button type="button" class="btn-quiet" onclick={() => learn.practice('leeches')} disabled={learn.loading} title="Drill words you keep forgetting. Does not change the schedule.">Hard words</button>
			{#if entry}
				<button type="button" class="btn-quiet" onclick={() => entry && learn.skip(entry)}>Skip for now</button>
			{/if}
		</span>
	</div>
	{#if learn.today.answers}
		<p class="mt-1 px-1 text-xs text-faint tabular-nums">
			{learn.today.answers} answers today{#if accuracy !== null}, {accuracy}% correct{/if}{#if learn.postponed && entry}. {learn.postponed} reviews moved to the next days{/if}
		</p>
	{/if}
{/if}
</div>
