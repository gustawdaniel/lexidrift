<script lang="ts">
	import { onMount } from 'svelte';
	import { LANG_NAME, type Lang } from '#lib/langs.js';
	import { listen, speechSupported, type Listening } from '#lib/speech.js';
	import { api, errorMessage, type Writing, type WritingTask } from '#lib/state/api.js';
	import { session } from '#lib/state/session.svelte.js';
	import { load, save } from '#lib/state/storage.js';
	import { vocabulary } from '#lib/stats/vocabulary.svelte.js';
	import Segmented from '#lib/ui/Segmented.svelte';
	import { trackTime } from '#lib/studyTime.js';
	import { page } from '$app/state';
	import { countWords } from '#lib/write/mark.js';
	import WritingResult from '#lib/write/WritingResult.svelte';

	// Szkic przeżywa odświeżenie strony; clientId sprawia, że ponowione wysłanie nie liczy się podwójnie
	interface Draft {
		owner: string;
		count: number;
		task: WritingTask;
		text: string;
		revealed: string[];
		activeMs: number;
		clientId: string;
	}
	const KEY = 'ld.draft';
	const IDLE_MS = 20_000; // dłuższa przerwa między znakami to nie pisanie

	let task = $state<WritingTask | null>(null);
	let lang = $state<Lang | null>(null);
	let count = $state(3);
	let text = $state('');
	let revealed = $state<string[]>([]);
	let result = $state<Writing | null>(null);
	let error = $state<string | null>(null);
	let loading = $state(false);
	let sending = $state(false);
	let activeMs = 0;
	let lastKey = 0;
	let clientId = '';
	let request = 0;

	const langs = $derived(session.me?.learningLanguages ?? []);
	const words = $derived(countWords(text));
	const typed = $derived(new Set(text.toLowerCase().match(/\p{L}[\p{L}\p{M}'’-]*/gu) ?? []));

	// Konto, które pisze. Odpowiedź serwera może przyjść już po zalogowaniu innego: wtedy nie ruszamy jego szkicu.
	const owner = session.userId;
	const ownDraft = () => session.userId === owner;

	let restored = false;
	$effect(() => {
		const me = session.me;
		if (!me || restored) return;
		restored = true;
		const d = load<Draft | null>(KEY, null);
		if (d && d.owner === me.id && d.text.trim() && me.learningLanguages.includes(d.task.lang)) {
			({ task, text, revealed, activeMs, clientId, count } = d);
			lang = d.task.lang;
		} else {
			// język z planu dnia
			const wanted = page.url.searchParams.get('lang') as Lang;
			if (wanted) count = 1; // plan dnia prosi o jedno zdanie
			lang = me.learningLanguages.includes(wanted) ? wanted : me.learningLanguages[0];
			void newTask();
		}
	});

	function persist() {
		if (task && session.me && ownDraft()) save(KEY, { owner: session.me.id, count, task: $state.snapshot(task), text, revealed: $state.snapshot(revealed), activeMs, clientId } satisfies Draft);
	}

	async function newTask() {
		if (!lang) return;
		const mine = ++request;
		loading = true;
		error = null;
		try {
			const next = await api<WritingTask>(`/v2/writing/task?lang=${lang}&count=${count}`, {timeoutMs: 60000});
			if (mine !== request || !ownDraft()) return; // w międzyczasie zmieniono język albo długość
			task = next;
			revealed = [];
			result = null;
			if (!text.trim()) activeMs = 0;
			clientId = crypto.randomUUID();
			persist();
		} catch (e) {
			if (mine === request) error = `Could not prepare a task: ${errorMessage(e)}`;
		} finally {
			if (mine === request) loading = false;
		}
	}

	function onType() {
		const now = Date.now();
		if (lastKey) activeMs += Math.min(now - lastKey, IDLE_MS);
		lastKey = now;
		persist();
	}

	async function check() {
		if (!task || sending || words < 1) return;
		stopListening();
		sending = true;
		error = null;
		try {
			const checked = await api<Writing>('/v2/writing', {
				method: 'POST',
				timeoutMs: 90_000,
				body: { lang: task.lang, topic: task.topic, text: text.trim(), activeMs, clientId, targets: task.targets.map((t) => ({ definitionId: t.definitionId, revealed: revealed.includes(t.definitionId) })) }
			});
			if (!ownDraft()) return;
			result = checked;
			text = '';
			activeMs = 0;
			lastKey = 0;
			save(KEY, null);
			void vocabulary.load(true);
		} catch (e) {
			error = `Your text is still here, but it was not checked: ${errorMessage(e)}`;
		} finally {
			sending = false;
		}
	}

	// dyktowanie: jedno zdanie na raz, dopisywane na końcu
	let canSpeak = $state(false);
	let listening = $state<Listening | null>(null);
	onMount(() => {
		canSpeak = speechSupported();
		const stopTime = trackTime('write', () => task?.lang, () => listening !== null);
		return () => {
			stopListening();
			stopTime();
		};
	});
	function stopListening() {
		listening?.stop();
	}
	async function speak() {
		if (!task) return;
		if (listening) return stopListening();
		const started = Date.now();
		error = null;
		try {
			listening = listen(task.lang);
			const said = await listening.result;
			if (said && !sending && !result) {
				text = `${text.trimEnd()}${text.trim() ? ' ' : ''}${said}`;
				activeMs += Date.now() - started;
				lastKey = 0;
				persist();
			}
		} catch (e) {
			error = errorMessage(e);
		} finally {
			listening = null;
		}
	}
</script>

{#if result}
	<div class="card space-y-6 p-5 sm:p-7">
		<h2 class="font-semibold">{result.topic}</h2>
		<WritingResult writing={result} meanings={task?.targets.map(t => t.meaning)} />
		<div class="flex flex-wrap gap-2 border-t border-line pt-5">
			<button type="button" class="btn-primary h-11 px-6" onclick={newTask} disabled={loading}>{loading ? 'Preparing…' : 'Write another'}</button>
			<a href="/stats/active" class="btn h-11 px-5">See your active words</a>
		</div>
		{#if error}<p class="notice-bad">{error}</p>{/if}
	</div>
{:else}
	<div class="space-y-4">
		<div class="flex flex-wrap gap-2">
			{#if langs.length > 1 && lang}<Segmented label="Language" options={langs.map((l) => [l, LANG_NAME[l]] as const)} bind:value={lang} onchange={() => void newTask()} />{/if}
			<Segmented label="Length" options={[[1, 'One sentence'], [3, 'Short'], [5, 'Longer']]} bind:value={count} onchange={() => void newTask()} />
		</div>
		{#if error}
			<div class="notice-bad flex flex-wrap items-center justify-between gap-3"><span>{error}</span>{#if !task}<button type="button" class="btn" onclick={newTask}>Try again</button>{/if}</div>
		{/if}
		{#if task}
			<div class="card space-y-6 p-5 sm:p-7">
				<div class="flex flex-wrap items-start justify-between gap-3">
					<h2 class="max-w-prose flex-1 basis-60 text-lg font-semibold">{task.topic}</h2>
					<button type="button" class="btn-quiet" onclick={newTask} disabled={loading}>Another topic</button>
				</div>

				{#if session.me && !session.me.interests?.length}<p class="-mt-3 text-[13px] text-muted"><a class="underline hover:text-ink" href="/settings">Add topics you like</a> to write about them more often.</p>{/if}

				{#if task.targets.length}
					<div>
						<p class="mb-2 text-[13px] text-muted">Try to use the {LANG_NAME[task.lang]} {task.targets.length === 1 ? 'word' : 'words'} for:</p>
						<ul class="space-y-1.5">
							{#each task.targets as t (t.definitionId)}
								{@const open = revealed.includes(t.definitionId)}
								<li class="flex flex-wrap items-center gap-x-3 gap-y-1">
									<span class="font-medium">{t.meaning}</span>
									{#if open}<span class="text-accent-ink" lang={task.lang}>{t.word}</span>
									{:else if typed.has(t.word.toLowerCase())}<span class="text-[13px] text-ok">used</span>
									{:else}<button type="button" class="btn-quiet h-8" onclick={() => { revealed = [...revealed, t.definitionId]; persist(); }}>Show the word</button>{/if}
								</li>
							{/each}
						</ul>
					</div>
				{:else}
					<p class="text-[13px] text-muted">There are no words waiting to be used in {LANG_NAME[task.lang]}, so write freely.</p>
				{/if}

				<div>
					<label class="sr-only" for="own-text">Your text in {LANG_NAME[task.lang]}</label>
					<textarea
						id="own-text"
						class="field min-h-40 !px-4 !py-3 !text-[17px] leading-relaxed"
						lang={task.lang}
						rows={count === 1 ? 3 : 7}
						maxlength="3000"
						spellcheck="false"
						autocomplete="off"
						placeholder="Write in {LANG_NAME[task.lang]}"
						bind:value={text}
						oninput={onType}
						onkeydown={(e) => {
							if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void check();
						}}
						disabled={sending}
					></textarea>
					<p class="mt-2 text-[13px] text-muted">Missing a word? Put it in brackets in any language, like [bridge], and keep writing.</p>
				</div>

				<div class="flex flex-wrap items-center gap-2">
					<button type="button" class="btn-primary h-11 px-6" onclick={check} disabled={sending || words < 1}>{sending ? 'Checking…' : 'Check my text'}</button>
					{#if canSpeak}<button type="button" class="btn h-11 px-5 {listening ? 'btn-on' : ''}" aria-pressed={listening !== null} onclick={speak} disabled={sending}>{listening ? 'Listening, tap to stop' : 'Say a sentence'}</button>{/if}
					<span class="ml-auto text-[13px] text-muted tabular-nums">{words} {words === 1 ? 'word' : 'words'}</span>
				</div>
			</div>
		{:else if !error}
			<div class="card h-96 animate-pulse" aria-label="Preparing a task"></div>
		{/if}
	</div>
{/if}
