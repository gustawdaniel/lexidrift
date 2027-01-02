<script lang="ts">
	import { untrack } from 'svelte';
	import { ActiveTimer, initialPause, watchTimer } from '../timer';
	import { outbox } from '../state/outbox.svelte';
	import { session } from '../state/session.svelte';
	import type { ContrastLesson } from '../state/api';
	import LangBadge from './LangBadge.svelte';
	import Speak from './Speak.svelte';
	import Kbd from './Kbd.svelte';

	// Dwa mylone słowa obok siebie: jedna reguła, potem kilka zdań z wyborem jednego z dwóch.
	let { lesson, onfinish }: { lesson: ContrastLesson & { exerciseId?: string }; onfinish: (correct: number, total: number) => void } = $props();

	const owner = untrack(() => session.userId);
	const timer = new ActiveTimer({initiallyPaused: initialPause()});
	let runId = '';
	$effect(() => watchTimer(timer));
	let index = $state(0);
	let picked = $state<string | null>(null);
	let correct = $state(0);

	// od drugiego testu reguła jest schowana: przypominanie sobie uczy, czytanie nie. Po błędzie pokazuje się sama.
	let ruleShown = $state<'opened' | 'after-error' | null>(null);
	const ruleOpen = $derived(ruleShown || lesson.step === 0);
	const DAYS = [1, 3, 7, 21];
	const verdict = $derived(correct === lesson.items.length ? (lesson.step >= 3 ? 'All correct. This pair is done.' : `All correct. Next test in ${DAYS[lesson.step]} ${lesson.step === 0 ? 'day' : 'days'}.`) : 'You will see this pair again tomorrow.');

	const item = $derived(lesson.items[index]);
	const last = $derived(index === lesson.items.length - 1);
	const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
	const right = $derived(picked !== null && same(picked, item.answer));

	function record(word: string | null) {
		const exerciseId = lesson.exerciseId;
		if (!owner || !exerciseId || owner !== session.userId) return;
		runId ||= crypto.randomUUID();
		outbox.recordChoice(owner, {
			runId, exerciseId, words: [...lesson.words], index, step: lesson.step,
			picked: word === null ? null : lesson.words.indexOf(word),
			rule: lesson.step === 0 ? 'initial' : ruleShown ?? 'hidden',
			...timer.freeze()
		});
	}

	function pick(word: string) {
		if (picked !== null) return;
		record(word);
		picked = word;
		if (same(word, item.answer)) correct++;
		else ruleShown ??= 'after-error';
	}

	function next() {
		if (picked === null) return;
		if (last) return onfinish(correct, lesson.items.length);
		timer.reset(initialPause());
		index++;
		picked = null;
	}

	function onkeydown(e: KeyboardEvent) {
		if (e.metaKey || e.ctrlKey || e.altKey) return;
		if (e.key === '1' || e.key === '2') pick(lesson.words[Number(e.key) - 1]);
		else if (e.key === 'Enter' && picked !== null) {
			e.preventDefault(); // Enter na przycisku odpowiedzi nie może wybrać jej drugi raz
			next();
		}
	}
</script>

<svelte:window {onkeydown} />

<article class="space-y-5">
	<div class="flex items-center justify-between gap-2">
		<p class="text-sm text-muted">{lesson.step === 0 ? 'You mix these two up' : `Test ${lesson.step + 1} of 4`}</p>
		<LangBadge lang={lesson.lang} big />
	</div>
	<div class="space-y-2">
		<h2 class="flex flex-wrap items-center gap-x-3 gap-y-1 text-3xl font-semibold tracking-tight">
			{#each lesson.words as word, i (word)}
				{#if i}<span class="text-xl font-normal text-faint">or</span>{/if}
				<span class="inline-flex items-center gap-1.5">{word}<Speak lang={lesson.lang} text={word} /></span>
			{/each}
		</h2>
		{#if ruleOpen}
			<p class="max-w-prose leading-relaxed text-muted">{lesson.rule}</p>
		{:else}
			<button type="button" class="btn-quiet -ml-2.5" onclick={() => (ruleShown = 'opened')}>Show the rule</button>
		{/if}
	</div>

	<div class="space-y-4 rounded-xl bg-sunken p-4 sm:p-5">
		<div class="flex gap-1.5" role="img" aria-label="Sentence {index + 1} of {lesson.items.length}">
			{#each lesson.items as _, i (i)}<span class="h-1 flex-1 rounded-full {i < index || picked !== null && i === index ? 'bg-accent' : 'bg-line'}"></span>{/each}
		</div>
		<div>
			<p class="text-2xl leading-snug font-medium">{picked === null ? item.gapped : item.gapped.replace('___', item.answer)}</p>
			<p class="mt-1 text-sm text-muted">{item.translation}</p>
		</div>
		<div class="grid grid-cols-2 gap-2">
			{#each lesson.words as word, i (word)}
				{@const isAnswer = same(word, item.answer)}
				<button
					type="button"
					class="btn h-12 text-base {picked === null ? '' : isAnswer ? 'border-ok/50 bg-ok-soft text-ok' : picked === word ? 'border-bad/50 bg-bad-soft text-bad' : ''}"
					onclick={() => pick(word)}
					disabled={picked !== null}
					style={picked !== null && (isAnswer || picked === word) ? 'opacity: 1' : ''}
				>
					{word}<Kbd k={String(i + 1)} />
				</button>
			{/each}
		</div>
		<p class="min-h-5 text-sm font-medium {right ? 'text-ok' : 'text-bad'}" role="status">
			{#if picked !== null}{right ? 'Correct.' : `Here it has to be “${item.answer}”.`}{#if last}<span class="font-normal text-muted"> {verdict}</span>{/if}{/if}
		</p>
	</div>

	<div class="flex items-center justify-between gap-2">
		<button type="button" class="btn-quiet" onclick={() => { if (!picked) record(null); onfinish(0, 0); }}>Skip for now</button>
		<button type="button" class="btn-primary h-11 px-6" onclick={next} disabled={picked === null}>{last ? 'Done' : 'Next'}<Kbd k="⏎" /></button>
	</div>
</article>
