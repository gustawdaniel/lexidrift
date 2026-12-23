<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { errorMessage, type AnswerMode, type AnswerPayload } from '#lib/state/api.js';
	import { learn, type Entry } from '#lib/state/learn.svelte.js';
	import { session } from '#lib/state/session.svelte.js';
	import { LANG_BORDER } from '#lib/langs.js';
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

	// błąd zapisu pokazuje sama karta (zostaje na ekranie, można ponowić)
	function answered(e: Entry, p: AnswerPayload) {
		return learn.answer(e, p);
	}
</script>

<svelte:head><title>Learn · lexidrift</title></svelte:head>

<!-- nad kartą tylko jeden wąski pasek postępu (albo drill), żeby karta mieściła się nad klawiaturą -->
{#if learn.practiceCount > 0}
	{@const dp = learn.practiceProgress}
	<div class="mb-2.5 flex items-center gap-2 rounded-lg border border-accent-line bg-accent-soft px-2.5 py-1 font-mono text-[11px] text-accent-ink sm:mb-3" title="Drill does not change today's word count or schedule">
		<strong class="font-sans text-xs">{learn.practiceScope === 'leeches' ? 'Leeches' : 'Drill'}</strong>
		<div class="h-1.5 flex-1 overflow-hidden rounded-full bg-panel/70">
			<div class="h-full rounded-full bg-accent transition-[width]" style="width:{dp.ratio * 100}%"></div>
		</div>
		<span class="tabular-nums">{dp.done}/{dp.total}</span>
		<button type="button" class="btn h-6 px-2 text-[11px]" onclick={() => learn.exitPractice()}>Exit</button>
	</div>
{:else if learn.today.answers || learn.progress.total}
	{@const pr = learn.progress}
	{@const minRatio = Math.min(1, learn.today.minutes / Math.max(1, prefs.dailyMinutes))}
	<div
		class="mb-2.5 flex items-center gap-3 font-mono text-[11px] text-faint sm:mb-3"
		title="Words: reviews due + new words for today. Time: minutes answering vs your daily goal (Settings)."
	>
		<div class="flex min-w-0 flex-1 items-center gap-1.5">
			<div class="h-1.5 flex-1 overflow-hidden rounded-full bg-line">
				<div class="h-full rounded-full {pr.ratio >= 1 ? 'bg-ok' : 'bg-accent'}" style="width:{pr.ratio * 100}%"></div>
			</div>
			<span class="shrink-0 tabular-nums">{pr.done}/{pr.total}</span>
		</div>
		<div class="flex w-24 shrink-0 items-center gap-1.5 sm:w-36">
			<div class="h-1.5 flex-1 overflow-hidden rounded-full bg-line">
				<div class="h-full rounded-full {minRatio >= 1 ? 'bg-ok' : 'bg-test'}" style="width:{minRatio * 100}%"></div>
			</div>
			<span class="shrink-0 tabular-nums {minRatio >= 1 ? 'text-ok' : ''}">{Math.round(learn.today.minutes)}/{prefs.dailyMinutes}m</span>
		</div>
		{#if learn.focusLang}
			<button
				type="button"
				class="inline-flex shrink-0 cursor-pointer items-center gap-0.5 rounded-full bg-accent-soft px-1.5 py-0.5 text-[10px] text-accent-ink ring-1 ring-accent/50"
				title="Showing {learn.focusLang.toUpperCase()} only — click to show all languages"
				onclick={() => learn.setFocusLang(null)}
			>
				<LangBadge lang={learn.focusLang} label={false} /><span>×</span>
			</button>
		{/if}
	</div>
{/if}
{#if learn.waitingToSync}
	<p role="status" class="mb-2.5 font-mono text-[11px] text-faint" title="Saved on this device. They are sent as soon as the connection is back.">
		{learn.waitingToSync} answer{learn.waitingToSync === 1 ? '' : 's'} waiting to sync
	</p>
{/if}
{#if learn.practiceEmpty}
	<p class="mb-2.5 rounded-md border border-line bg-sunken px-3 py-1.5 text-xs text-muted">{learn.practiceEmpty}</p>
{/if}

{#if saveError}
	<p class="mb-3 rounded-md border border-bad/40 bg-bad-soft px-3 py-2 text-sm text-bad">Could not save: {saveError}</p>
{/if}

{#if learn.error}
	<div class="rounded-md border border-bad/40 bg-bad-soft p-4 text-sm text-bad">
		<p class="font-medium">Could not load the session</p>
		<p class="mt-1 font-mono text-xs break-words">{learn.error}</p>
		<button class="btn mt-3" onclick={() => learn.fetchMore()}>Try again</button>
	</div>
{:else if entry}
	{#if entry.isProbe}
		<p class="mb-2 font-mono text-[11px] text-accent-ink" title="A new word shown as a question first. Right without hints → it goes straight to your known words. Wrong → nothing to learn now: it stays in the pool and comes back when it is the most useful word to learn. Every answer tunes the vocabulary model (Stats → Word map).">
			quick check · do you already know this word?
		</p>
	{/if}
	<div class="rounded-xl border border-l-4 border-line bg-panel p-3.5 shadow-sm sm:p-5 {LANG_BORDER[entry.item.lang]}">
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
	<div class="h-80 animate-pulse rounded-xl border border-line bg-panel"></div>
{:else}
	<div class="rounded-xl border border-line bg-panel p-8 text-center">
		<p class="text-lg font-semibold">All done for now.</p>
		<p class="mt-2 text-muted">No reviews due and today's new words are in. The schedule is saved — spacing is what makes it stick.</p>
		<p class="mt-2 text-muted">Not confident yet? Drill the words that went badly today until you get them right (does not change the schedule).</p>
		<div class="mt-4 flex flex-wrap justify-center gap-2">
			<button class="btn-primary" onclick={() => learn.practice('today')}>Drill today's weak words</button>
			<button class="btn" onclick={() => learn.practice('leeches')} title="Hard words with stability < 14d (graduate automatically after 3 clean reviews)">Drill leeches</button>
			{#if learn.focusLang}
				<button class="btn" onclick={() => learn.setFocusLang(null)}>Show all languages</button>
			{/if}
			<button class="btn" onclick={() => { learn.reset(); learn.fetchMore(); }}>Check for reviews</button>
		</div>
	</div>
{/if}

<!-- akcje i szczegółowe liczniki sesji pod kartą — nie zabierają miejsca nad klawiaturą -->
<div class="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1.5">
	<button
		type="button"
		class="cursor-pointer rounded border border-line bg-panel px-2 py-0.5 font-mono text-[11px] text-muted hover:border-accent/60 hover:text-ink disabled:opacity-50"
		onclick={() => learn.practice('leeches')}
		disabled={learn.loading}
		title="Drill currently fragile hard words (automatically graduate once stability ≥ 14d or 3 clean reviews)"
	>
		leeches
	</button>
	<span class="flex items-center gap-1">
		{#each session.me?.learningLanguages ?? [] as l (l)}
			<button
				type="button"
				class="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-full transition-opacity sm:h-6 sm:w-6 {learn.focusLang === l ? 'ring-1 ring-accent bg-accent-soft' : learn.focusLang ? 'opacity-40 hover:opacity-80' : 'hover:bg-sunken'}"
				aria-pressed={learn.focusLang === l}
				title={learn.focusLang === l ? `Showing ${l.toUpperCase()} only — click to show all languages` : `Focus on ${l.toUpperCase()} only`}
				onclick={() => learn.setFocusLang(l)}
			>
				<LangBadge lang={l} label={false} />
			</button>
		{/each}
	</span>
	{#if entry}
		<button class="ml-auto text-xs text-faint hover:text-muted" onclick={() => entry && learn.skip(entry)}>skip for now</button>
	{/if}
</div>
<div class="mt-2 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[11px] text-faint">
	<span title="Answers today (all saved)">today {learn.today.answers}</span>
	{#if accuracy !== null}<span>· {accuracy}% ok</span>{/if}
	<span title="New words started today">· {learn.today.newWords} new</span>
	<span title="Words reviewed or learned today (saved to the schedule)">· {learn.today.finished} scheduled</span>
	<span title="Cards in the session queue">· queue {learn.queue.length}</span>
	{#if learn.dueTotal}<span title="Reviews due">· {learn.dueTotal} due</span>{/if}
</div>
