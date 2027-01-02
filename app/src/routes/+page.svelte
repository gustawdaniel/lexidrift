<script lang="ts">
	import Daily from '#lib/ui/stats/Daily.svelte';
	import { onDestroy, onMount } from 'svelte';
	import { errorMessage, type AnswerMode, type AnswerPayload } from '#lib/state/api.js';
	import { learn, type Entry } from '#lib/state/learn.svelte.js';
	import { session } from '#lib/state/session.svelte.js';
	import { LANG_FLAG, LANG_NAME } from '#lib/langs.js';
	import ContrastCard from '#lib/ui/ContrastCard.svelte';
	import LearnCard from '#lib/ui/LearnCard.svelte';
	import AnswerCard from '#lib/ui/AnswerCard.svelte';
	import LangBadge from '#lib/ui/LangBadge.svelte';
	import { prefs } from '#lib/state/prefs.svelte.js';
	import { dayPlan } from '#lib/state/plan.svelte.js';
	import type { PlanPart } from '#lib/state/api.js';

	let saveError = $state<string | null>(null);

	onMount(() => {
		learn.start();
		const onReturn = () => {
			if (document.visibilityState !== 'hidden') void dayPlan.load();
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

	// plan dnia: co zostało poza słówkami
	const plan = $derived(dayPlan.today);
	$effect(() => {
		if (session.me?.studyPlan) void dayPlan.load(); // dopiero gdy wiadomo, czyje to konto
	});
	const closed = (p: PlanPart & { finished?: boolean }) => Boolean(p.finished) || Math.round(p.done) >= p.minutes; // tak samo zaokrąglone jak na pasku
	const leftOf = (p: PlanPart & { finished?: boolean }) => (closed(p) ? 0 : Math.max(1, p.minutes - Math.round(p.done)));
	const toWrite = $derived(Boolean(plan?.write.wanted && !plan.write.finished));
	const writeUrl = $derived(`/write?lang=${plan?.write.lang}`);
	const listenUrl = $derived(plan?.listen.episode ? `/listen/episodes?open=${plan.listen.episode.id}` : '/listen/episodes');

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

	// ćwiczenia następnych kart powstają, gdy odpowiadasz na tę
	$effect(() => learn.prepareNext());

	// błąd zapisu pokazuje sama karta (zostaje na ekranie, można ponowić)
	function answered(e: Entry, p: AnswerPayload) {
		return learn.answer(e, p);
	}
</script>

<svelte:head><title>Learn · lexidrift</title></svelte:head>

<!-- jedna kolumna: na ekranie nauki liczy się tylko karta -->
<div class="mx-auto max-w-2xl">
<!-- nad kartą jeden wąski wiersz: słowa (albo drill) i czas w równych kolumnach; czas widać zawsze -->
{#snippet meter(name: string, value: string, ratio: number, fill: string, hint: string)}
	<div title={hint}>
		<div class="mb-1.5 flex items-baseline justify-between gap-2">
			<span>{name}</span>
			<span class="font-medium {ratio >= 1 ? 'text-ok' : 'text-ink'}">{value}</span>
		</div>
		<div class="h-1 overflow-hidden rounded-full bg-line" role="progressbar" aria-label={name} aria-valuemin="0" aria-valuemax="100" aria-valuenow={Math.round(ratio * 100)}>
			<div class="h-full rounded-full transition-[width] duration-300 {ratio >= 1 ? 'bg-ok' : fill}" style="width:{ratio * 100}%"></div>
		</div>
	</div>
{/snippet}
{#snippet part(name: string, p: PlanPart & { finished?: boolean }, href: string, hint: string)}
	<a {href} class="block rounded hover:text-ink">{@render meter(name, p.finished ? 'Done' : `${Math.round(p.done)} / ${p.minutes} min`, closed(p) ? 1 : p.done / p.minutes, 'bg-test', hint)}</a>
{/snippet}
{#if learn.practiceCount > 0 || learn.today.answers || learn.progress.total}
	{@const drill = learn.practiceCount > 0}
	{@const pr = drill ? learn.practiceProgress : learn.progress}
	<div class="mb-4 flex items-center gap-4 text-[13px] text-muted tabular-nums">
		<div class="grid min-w-0 flex-1 {plan?.write.wanted && !drill ? 'grid-cols-3' : 'grid-cols-2'} gap-4 sm:gap-6">
			{@render meter(
				drill ? (learn.practiceScope === 'leeches' ? 'Hard words' : 'Drill') : 'Words',
				`${pr.done} / ${pr.total}`,
				pr.ratio,
				'bg-accent',
				drill ? "Drill does not change today's word count or schedule" : 'Reviews and new words for today'
			)}
			{#if plan && !drill}
				{#if plan.write.wanted}<a href={writeUrl} class="block rounded hover:text-ink">{@render meter(plan.write.finished ? 'Write' : `Write ${LANG_FLAG[plan.write.lang]}`, plan.write.finished ? 'Done' : '0 / 1', plan.write.finished ? 1 : 0, 'bg-test', 'One sentence or text a day')}</a>{/if}
				{@render part(`Listen ${LANG_FLAG[plan.listen.lang]}`, plan.listen, listenUrl, `Listening to ${LANG_NAME[plan.listen.lang]} today`)}
			{:else}{@render meter('Time', `${Math.round(learn.today.minutes)} / ${prefs.dailyMinutes} min`, Math.min(1, learn.today.minutes / Math.max(1, prefs.dailyMinutes)), 'bg-test', 'Minutes of answering and your daily goal (Settings)')}{/if}
		</div>
		{#if drill}<button type="button" class="btn-quiet h-8" onclick={() => learn.exitPractice()}>Exit</button>{/if}
	</div>
{/if}
{#if learn.postponed && !learn.practiceCount && entry}
	<p class="mb-3 text-xs text-muted">
		{learn.postponed} more {learn.postponed === 1 ? 'review waits' : 'reviews wait'} beyond your daily limit. <a href="/settings" class="underline hover:text-ink">Change the limit</a>
	</p>
{/if}
{#if learn.waitingToSync}
	<p role="status" class="mb-3 text-xs text-muted" title="Saved on this device. They are sent as soon as the connection is back.">
		{learn.waitingToSync} answer{learn.waitingToSync === 1 ? '' : 's'} waiting to sync
	</p>
{/if}
{#if learn.notesWaiting}
	<p role="status" class="mb-3 text-xs text-muted" title="Saved on this device. They are sent as soon as the connection is back.">
		{learn.notesWaiting} note{learn.notesWaiting === 1 ? '' : 's'} waiting to sync
	</p>
{/if}
{#each learn.notesFailed as n (n.id)}
	<div class="mb-3 notice-bad">
		<p>A note could not be saved: {n.error}</p>
		{#if n.text}<p class="mt-1 break-words whitespace-pre-wrap text-ink">{n.text}</p>{/if}
		<div class="mt-2 flex gap-2">
			<button type="button" class="btn" onclick={() => learn.retryNotes()}>Try again</button>
			<button type="button" class="btn" onclick={() => learn.discardNote(n.id)}>Discard</button>
		</div>
	</div>
{/each}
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
	<div class="card card-lang p-5 sm:p-8" style="--lc:var(--l-{learn.lesson.lang})">
		{#key learn.lesson}
			<ContrastCard lesson={learn.lesson} onfinish={(correct, total) => learn.finishLesson(correct, total)} />
		{/key}
	</div>
{:else if entry}
	{#if entry.isProbe}
		<p class="mb-2 text-[13px] text-muted" title="A new word shown as a question first. Right without hints → it goes straight to your known words. Wrong → nothing to learn now: it stays in the pool and comes back when it is the most useful word to learn. Every answer tunes the vocabulary model (Stats → Word map).">
			{entry.item.probeSkill === 'active' ? 'Quick check: can you use this word yourself?' : 'Quick check: do you already know this word?'}
		</p>
	{/if}
	<div class="card card-lang p-5 sm:p-8" style="--lc:var(--l-{entry.item.lang})">
		{#key entry.key + ':' + entry.attempts + ':' + entry.mode}
			{#if entry.mode === 'learn'}
				<LearnCard definition={entry.item.definition} via={viaOf(entry)} mono={entry.item.explain?.mono ?? false} queued={entry.item.queued} {entry} onlearned={(known) => learned(entry, known)} />
			{:else}
				<AnswerCard
					definition={entry.item.definition}
					via={viaOf(entry)}
					mono={entry.item.explain?.mono ?? false}
					mode={entry.mode as AnswerMode}
					streak={entry.streak}
					needed={learn.needed(entry)}
					attempt={entry.attempts}
					{entry}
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
			<h1 class="text-2xl font-semibold tracking-tight">{plan && (toWrite || leftOf(plan.listen)) ? 'Words done for today' : learn.postponed ? 'That is your limit for today' : 'All done for today'}</h1>
			<p class="max-w-prose text-muted">
				{#if learn.postponed}
					{learn.postponed} more {learn.postponed === 1 ? 'review waits' : 'reviews wait'} and will be spread over the next days, the most useful words first.{#if learn.newPaused} New words are paused until fewer than 100 are waiting.{/if}
				{:else}
					No reviews are left. The next ones come back when you are about to forget them.
				{/if}
			</p>
		</div>
		{#if plan && (toWrite || leftOf(plan.listen))}
			<ul class="space-y-3 border-y border-line py-5">
				{#if toWrite}
					<li class="flex flex-wrap items-center justify-between gap-3">
						<div>
							<h2 class="font-semibold">Write in {LANG_NAME[plan.write.lang]}</h2>
							<p class="mt-0.5 text-muted">One sentence is enough for today, with words you understand but do not use yet</p>
						</div>
						<a href={writeUrl} class="btn-primary h-11 px-5">Write</a>
					</li>
				{/if}
				{#if leftOf(plan.listen)}
					<li class="flex flex-wrap items-center justify-between gap-3">
						<div class="min-w-0">
							<h2 class="font-semibold">Listen in {LANG_NAME[plan.listen.lang]}</h2>
							<p class="mt-0.5 text-muted">{plan.listen.episode ? `“${plan.listen.episode.title}” is enough for today` : 'One episode is enough for today'}, or {leftOf(plan.listen)} more min of songs</p>
						</div>
						<a href={listenUrl} class="btn-primary h-11 px-5">{plan.listen.episode ? 'Listen' : 'New episode'}</a>
					</li>
				{/if}
			</ul>
		{/if}
		<div class="flex flex-wrap gap-2">
			{#if learn.postponed}
				<button class="btn h-11 px-5" onclick={() => learn.reviewMore(20)}>Review {Math.min(20, learn.postponed)} more</button>
			{/if}
			<a href="/stats/day" class="btn-primary h-11 px-5">Full daily review</a>
			<button class="btn h-11 px-5" onclick={() => learn.practice('today')}>Drill today's weak words</button>
			{#if learn.focusLang}
				<button class="btn h-11 px-5" onclick={() => learn.setFocusLang(null)}>Show all languages</button>
			{/if}
		</div>
		{#if learn.today.answers}
			<Daily compact />
		{/if}
		{#if !plan}<div class="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-6">
			<div>
				<h2 class="font-semibold">Now use them</h2>
				<p class="mt-1 text-muted">Write one sentence with words you understand but do not use yet.</p>
			</div>
			<a href="/write" class="btn-primary h-11 px-5">Write a sentence</a>
		</div>{/if}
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
				<LangBadge lang={l} />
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
