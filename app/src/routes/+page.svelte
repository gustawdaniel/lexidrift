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
			if (document.visibilityState !== 'hidden') learn.rolloverIfNeeded();
		};
		document.addEventListener('visibilitychange', onReturn);
		window.addEventListener('focus', onReturn);
		return () => {
			document.removeEventListener('visibilitychange', onReturn);
			window.removeEventListener('focus', onReturn);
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

<div class="mb-4 flex flex-wrap items-center gap-x-2.5 gap-y-2 font-mono text-[12px] text-faint">
	<span title="Answers today (all saved)">today {learn.today.answers} answers</span>
	{#if accuracy !== null}<span>· {accuracy}% ok</span>{/if}
	<span title="New words started today">· {learn.today.newWords} new</span>
	<span title="Words reviewed or learned today (saved to the schedule)">· {learn.today.finished} scheduled</span>
	<span title="Cards in the session queue">· queue {learn.queue.length}</span>
	{#if learn.practiceMode}
		<span class="text-accent-ink" title="Drill mode: does not change the schedule">· {learn.practiceScope === 'leeches' ? 'leeches' : 'drill'}</span>
	{/if}
	{#if learn.dueTotal}<span title="Reviews due">· {learn.dueTotal} due</span>{/if}
	<span class="ml-auto flex flex-wrap items-center gap-1.5">
		<button
			type="button"
			class="min-h-8 cursor-pointer rounded border border-line bg-panel px-2 py-1 text-[11px] text-muted hover:border-accent/60 hover:text-ink disabled:opacity-50 sm:min-h-0 sm:px-1.5 sm:py-0.5"
			onclick={() => learn.practice('leeches')}
			disabled={learn.loading}
			title="Drill currently fragile hard words (automatically graduate once stability ≥ 14d or 3 clean reviews)"
		>
			leeches
		</button>
		{#each session.me?.learningLanguages ?? [] as l (l)}
			<button
				type="button"
				class="inline-flex min-h-8 min-w-8 cursor-pointer items-center justify-center rounded-full px-1 py-0.5 transition-opacity sm:min-h-0 sm:min-w-0 {learn.focusLang === l ? 'ring-1 ring-accent bg-accent-soft' : learn.focusLang ? 'opacity-40 hover:opacity-80' : 'hover:bg-sunken'}"
				aria-pressed={learn.focusLang === l}
				title={learn.focusLang === l ? `Showing ${l.toUpperCase()} only — click to show all languages` : `Focus on ${l.toUpperCase()} only`}
				onclick={() => learn.setFocusLang(l)}
			>
				<LangBadge lang={l} label={false} />
			</button>
		{/each}
	</span>
</div>
{#if learn.practiceCount > 0}
	{@const dp = learn.practiceProgress}
	<div class="mb-4 space-y-2 rounded-lg border border-accent-line bg-accent-soft px-3 py-2.5 text-xs text-accent-ink">
		<div class="flex flex-wrap items-center justify-between gap-2">
			<span>
				<strong>{learn.practiceScope === 'leeches' ? 'Leeches drill' : 'Drill mode'}</strong>
				· {dp.done}/{dp.total} done ({dp.left} left)
				<span class="text-muted"> — does not change today's word count or schedule</span>
			</span>
			<button type="button" class="btn h-7 px-2.5 text-xs" onclick={() => learn.exitPractice()}>Exit drill</button>
		</div>
		<div class="flex items-center gap-2 font-mono text-[11px] text-accent-ink">
			<span class="w-12">drill</span>
			<div class="h-1.5 flex-1 overflow-hidden rounded-full bg-panel/70">
				<div class="h-full rounded-full bg-accent transition-[width]" style="width:{dp.ratio * 100}%"></div>
			</div>
			<span class="w-20 text-right">{dp.done}/{dp.total}</span>
		</div>
	</div>
{/if}
{#if learn.practiceEmpty}
	<p class="mb-3 rounded-md border border-line bg-sunken px-3 py-1.5 text-xs text-muted">{learn.practiceEmpty}</p>
{/if}

<!-- postęp dnia: słowa (zaległe + nowe) i czas względem celu -->
{#if learn.today.answers || learn.progress.total}
	{@const pr = learn.progress}
	{@const minRatio = Math.min(1, learn.today.minutes / Math.max(1, prefs.dailyMinutes))}
	<div class="mb-4 space-y-1.5" title="Words: reviews due + new words for today. Time: minutes answering vs your daily goal (Settings).">
		<div class="flex items-center gap-2 font-mono text-[11px] text-faint">
			<span class="w-12">words</span>
			<div class="h-1.5 flex-1 overflow-hidden rounded-full bg-line"><div class="h-full rounded-full {pr.ratio >= 1 ? 'bg-ok' : 'bg-accent'}" style="width:{pr.ratio * 100}%"></div></div>
			<span class="w-20 text-right">{pr.done}/{pr.total}</span>
		</div>
		<div class="flex items-center gap-2 font-mono text-[11px] text-faint">
			<span class="w-12">time</span>
			<div class="h-1.5 flex-1 overflow-hidden rounded-full bg-line"><div class="h-full rounded-full {minRatio >= 1 ? 'bg-ok' : 'bg-test'}" style="width:{minRatio * 100}%"></div></div>
			<span class="w-20 text-right">{Math.round(learn.today.minutes)}/{prefs.dailyMinutes} min</span>
		</div>
		{#if pr.ratio >= 1 || minRatio >= 1}
			<p class="text-xs text-ok">{pr.ratio >= 1 ? "Today's words are done." : 'Daily time goal reached.'} You can stop here — or keep going / drill weak words.</p>
		{/if}
	</div>
{/if}

{#if saveError}
	<p class="mb-4 rounded-md border border-bad/40 bg-bad-soft px-3 py-2 text-sm text-bad">Could not save: {saveError}</p>
{/if}

{#if learn.error}
	<div class="rounded-md border border-bad/40 bg-bad-soft p-4 text-sm text-bad">
		<p class="font-medium">Could not load the session</p>
		<p class="mt-1 font-mono text-xs break-words">{learn.error}</p>
		<button class="btn mt-3" onclick={() => learn.fetchMore()}>Try again</button>
	</div>
{:else if entry}
	<div class="rounded-xl border border-l-4 border-line bg-panel p-4 shadow-sm sm:p-5 {LANG_BORDER[entry.item.lang]}">
		{#key entry.key + ':' + entry.attempts + ':' + entry.mode}
			{#if entry.mode === 'learn'}
				<LearnCard definition={entry.item.definition} via={viaOf(entry)} mono={entry.item.explain?.mono ?? false} onlearned={(known) => learned(entry, known)} />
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
	<div class="mt-3 flex justify-end">
		<button class="text-xs text-faint hover:text-muted" onclick={() => entry && learn.skip(entry)}>skip for now</button>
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
