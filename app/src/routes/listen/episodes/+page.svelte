<script lang="ts">
	import { onMount } from 'svelte';
	import { api, errorMessage, type Episode, type EpisodeLookup, type EpisodeSummary } from '#lib/state/api.js';
	import { session } from '#lib/state/session.svelte.js';
	import { scoreTrend, splitEpisodes, wordAt } from '#lib/episodes.js';
	import { page } from '$app/state';
	import { trackTime } from '#lib/studyTime.js';
	import { LANG_NAME, type Lang } from '#lib/langs.js';
	import LangBadge from '#lib/ui/LangBadge.svelte';
	import Mic from '#lib/ui/Mic.svelte';
	import Speak from '#lib/ui/Speak.svelte';

	// Odcinek: słuchanie z podświetlaniem słowo po słowie → pytania z pamięci (tekst schowany) → ocena i tekst z powrotem.
	const RATES = [0.7, 0.85, 1, 1.15] as const;
	let list = $state<EpisodeSummary[]>([]);
	let loading = $state(true);
	let error = $state<string | null>(null);
	let creating = $state<Lang | null>(null);
	let open = $state<Episode | null>(null);
	let view = $state<'listen' | 'questions'>('listen');
	let answers = $state<string[]>([]);
	let grading = $state(false);
	let translations = $state(false);

	let audio = $state<HTMLAudioElement | null>(null);
	let playing = $state(false);
	let position = $state(0);
	let heardEnd = $state(false);
	let rate = $state(Number(localStorage.getItem('ld-episode-rate')) || 1);
	let picked = $state<{ index: number; found: EpisodeLookup | null; error: string | null; busy: boolean } | null>(null);
	let textEl = $state<HTMLElement | null>(null);

	const langs = $derived((session.me?.learningLanguages ?? []) as Lang[]);
	const waiting = $derived(list.some((e) => e.status === 'pending' || e.status === 'rendering'));
	const current = $derived(open ? wordAt(open.words, position) : -1);
	// odcinki dla początkujących mają pytania w języku ojczystym
	const qLang = $derived(open?.newWords.length ? open.nativeLang : open?.lang);
	const lines = $derived.by(() => {
		if (!open) return [];
		const out = open.sentences.map((s) => ({ translation: s.translation, words: [] as { text: string; index: number }[] }));
		open.words.forEach((w, index) => out[w.sentence]?.words.push({ text: w.text, index }));
		return out;
	});
	const trends = $derived(
		langs.flatMap((lang) => {
			const scores = list.filter((e) => e.lang === lang && e.score !== null).sort((a, b) => a.finishedAt!.localeCompare(b.finishedAt!)).map((e) => e.score!);
			const trend = scoreTrend(scores);
			return trend ? [{ lang, scores: scores.slice(-20), ...trend }] : [];
		})
	);
	const groups = $derived(splitEpisodes(list));
	const time = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

	async function load() {
		try {
			list = (await api<{ episodes: EpisodeSummary[] }>('/v2/episodes')).episodes;
			error = null;
		} catch (e) {
			error = errorMessage(e);
		} finally {
			loading = false;
		}
	}
	onMount(() => {
		void load();
		const wanted = page.url.searchParams.get('open'); // odcinek z planu dnia
		if (wanted) void show(wanted);
		return trackTime('listen', () => open?.lang, () => playing);
	});
	$effect(() => {
		if (!waiting) return;
		const timer = setInterval(() => void load(), 3000);
		return () => clearInterval(timer);
	});

	async function create(lang: Lang) {
		creating = lang;
		error = null;
		try {
			await api('/v2/episodes', { method: 'POST', body: { lang } });
			await load();
		} catch (e) {
			error = errorMessage(e);
		} finally {
			creating = null;
		}
	}

	async function show(id: string) {
		error = null;
		try {
			const episode = await api<Episode>(`/v2/episodes/${id}`);
			open = episode;
			view = 'listen';
			answers = episode.questions.map(() => '');
			position = 0;
			heardEnd = false;
			picked = null;
			window.scrollTo({ top: 0 });
		} catch (e) {
			error = errorMessage(e);
		}
	}

	function close() {
		audio?.pause();
		open = null;
		void load();
	}

	async function remove(id: string) {
		try {
			await api(`/v2/episodes/${id}`, { method: 'DELETE' });
			await load();
		} catch (e) {
			error = errorMessage(e);
		}
	}

	// timeupdate przychodzi co ~250 ms, za rzadko na słowa: w trakcie odtwarzania czytamy czas co klatkę
	$effect(() => {
		if (!playing || !audio) return;
		const el = audio;
		let frame = requestAnimationFrame(function follow() {
			position = el.currentTime;
			frame = requestAnimationFrame(follow);
		});
		return () => cancelAnimationFrame(frame);
	});
	$effect(() => {
		if (audio) audio.playbackRate = rate;
	});
	// czytany fragment zostaje na ekranie, ale nie walczymy z ręcznym przewijaniem przy pauzie
	$effect(() => {
		if (!playing || current < 0) return;
		const el = textEl?.querySelector(`[data-word="${current}"]`);
		if (!el) return;
		const box = el.getBoundingClientRect();
		if (box.top > 90 && box.bottom < window.innerHeight - 150) return;
		el.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
	});

	function toggle() {
		if (!audio) return;
		if (audio.paused) void audio.play().catch((e) => (error = errorMessage(e)));
		else audio.pause();
	}
	function seek(to: number) {
		if (!audio) return;
		audio.currentTime = Math.max(0, Math.min(to, open?.durationSec ?? to));
		position = audio.currentTime;
	}
	function setRate(r: number) {
		rate = r;
		localStorage.setItem('ld-episode-rate', String(r));
	}

	async function look(index: number, learn = false) {
		if (!open) return;
		audio?.pause();
		const id = open.id;
		picked = { index, found: open.lookups[index] ?? null, error: null, busy: true };
		try {
			const found = learn || !picked.found ? await api<EpisodeLookup>(`/v2/episodes/${id}/word`, { method: 'POST', body: { index, learn } }) : picked.found;
			if (open?.id !== id) return;
			open.lookups[index] = found;
			if (picked?.index === index) picked = { index, found, error: null, busy: false };
		} catch (e) {
			if (picked?.index === index) picked = { index, found: picked.found, error: errorMessage(e), busy: false };
		}
	}

	function ask() {
		audio?.pause();
		picked = null;
		view = 'questions';
		window.scrollTo({ top: 0 });
	}

	async function submit(e: SubmitEvent) {
		e.preventDefault();
		if (!open || grading) return;
		grading = true;
		error = null;
		try {
			open = await api<Episode>(`/v2/episodes/${open.id}/answers`, { method: 'POST', body: { answers: [...answers] } });
			view = 'listen';
			window.scrollTo({ top: 0 });
		} catch (e) {
			error = errorMessage(e);
		} finally {
			grading = false;
		}
	}

	const GRADE = [
		{ label: 'Missed', style: 'bg-bad-soft text-bad' },
		{ label: 'Partly', style: 'bg-warn-soft text-warn' },
		{ label: 'Understood', style: 'bg-ok-soft text-ok' }
	];
</script>

{#snippet del(e: EpisodeSummary)}
	<button type="button" class="btn-quiet text-sm" aria-label="Delete {e.title}" onclick={() => remove(e.id)}>Delete</button>
{/snippet}

<div class="space-y-5">
	{#if error}<p class="notice-bad" role="alert">{error}</p>{/if}

	{#if open}
		<button type="button" class="btn-quiet" onclick={close}>← All episodes</button>
		<header>
			<div class="flex items-center gap-2"><LangBadge lang={open.lang} /><span class="text-sm text-muted">{time(open.durationSec)}</span></div>
			<h2 class="mt-2 text-2xl font-semibold text-balance">{open.title}</h2>
		</header>

		{#if view === 'questions'}
			<form class="space-y-6" onsubmit={submit}>
				<p class="text-muted">Answer from memory, in {LANG_NAME[open.lang]} or {LANG_NAME[open.nativeLang]}. Only understanding counts, not mistakes in the language.</p>
				{#each open.questions as question, i (i)}
					<div>
						<label class="mb-2 block font-medium" for="answer-{i}" lang={qLang}>{i + 1}. {question}</label>
						<div class="flex items-start gap-2">
							<textarea id="answer-{i}" class="field min-h-20 flex-1" rows="2" maxlength="1000" bind:value={answers[i]} disabled={grading}></textarea>
							<Mic lang={qLang ?? open.lang} disabled={grading} onresult={(t) => (answers[i] = `${answers[i]} ${t}`.trim())} />
						</div>
					</div>
				{/each}
				<div class="flex flex-wrap gap-2">
					<button type="submit" class="btn-primary" disabled={grading || answers.every((a) => !a.trim())}>{grading ? 'Checking…' : 'Check my answers'}</button>
					<button type="button" class="btn" onclick={() => (view = 'listen')} disabled={grading}>Listen again</button>
				</div>
			</form>
		{:else}
			{#if open.result}
				<section class="rounded-2xl border border-line bg-panel p-5">
					<p class="text-3xl font-semibold tabular-nums">{open.result.score}% <span class="text-base font-normal text-muted">understood</span></p>
					<ol class="mt-4 space-y-5">
						{#each open.result.answers as a, i (i)}
							<li>
								<p class="font-medium" lang={qLang}>{i + 1}. {open.questions[i]}</p>
								<p class="mt-1 text-muted">{a.answer || 'No answer'}</p>
								<p class="mt-2"><span class="mr-2 rounded px-2 py-0.5 text-sm font-medium {GRADE[a.points].style}">{GRADE[a.points].label}</span>{a.feedback}</p>
								{#if a.points < 2}<p class="mt-1 text-sm" lang={qLang}><span class="text-muted">Expected:</span> {a.expected}</p>{/if}
							</li>
						{/each}
					</ol>
				</section>
			{/if}

			{#if open.newWords.length && !open.result}
				<section class="rounded-2xl border border-line bg-panel p-5">
					<h3 class="font-semibold">New words in this story</h3>
					<dl class="mt-3 grid gap-x-8 gap-y-2 sm:grid-cols-2">
						{#each open.newWords as w (w.word)}
							<div class="flex items-center gap-2">
								<Speak lang={open.lang} text={w.word} />
								<dt class="font-medium" lang={open.lang}>{w.word}</dt>
								<dd class="text-muted" lang={open.nativeLang}>{w.translation}</dd>
							</div>
						{/each}
					</dl>
					<p class="mt-3 text-sm text-muted">They also wait for you in Learn.</p>
				</section>
			{/if}

			<div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted">
				<span>Tap a word to see what it means.</span>
				<label class="flex items-center gap-2"><input type="checkbox" bind:checked={translations} /> Show translations</label>
			</div>
			<div class="pb-4 text-xl leading-relaxed" lang={open.lang} bind:this={textEl}>
				{#each lines as line, s (s)}
					<span class={translations ? 'mb-3 block' : ''}>
						{#each line.words as w (w.index)}<button
								type="button"
								data-word={w.index}
								class="-mx-0.5 cursor-pointer rounded px-0.5 text-left {w.index === current ? 'bg-accent text-on-accent' : picked?.index === w.index ? 'bg-accent-soft text-accent-ink' : open.lookups[w.index]?.queued ? 'underline decoration-accent decoration-2 underline-offset-4' : 'hover:bg-accent-soft'}"
								onclick={() => look(w.index)}>{w.text}</button
							>{' '}{/each}
						{#if translations}<span class="block text-base text-muted" lang={open.nativeLang}>{line.translation}</span>{/if}
					</span>
				{/each}
			</div>

			<div class="sticky bottom-3 z-10 space-y-3 rounded-2xl border border-line bg-panel p-4 shadow-card sm:bottom-4">
				{#if picked}
					<div class="flex flex-wrap items-center gap-3 border-b border-line pb-3" aria-live="polite">
						<p class="min-w-0 basis-full sm:flex-1 sm:basis-0">
							{#if picked.found}<b lang={open.lang}>{picked.found.lemma}</b> <span class="text-muted">{picked.found.translation}</span>
							{:else if picked.busy}<span class="text-muted">Looking up {open.words[picked.index].text}…</span>{/if}
							{#if picked.error}<span class="text-bad">{picked.error}</span>{/if}
						</p>
						{#if picked.found?.queued}<span class="text-sm text-ok">Added to learning</span>
						{:else if picked.found}<button type="button" class="btn" disabled={picked.busy} onclick={() => look(picked!.index, true)}>Learn this word</button>{/if}
						<button type="button" class="btn-quiet" onclick={() => seek(open!.words[picked!.index].start)}>Play from here</button>
						<button type="button" class="btn-quiet" aria-label="Close" onclick={() => (picked = null)}>✕</button>
					</div>
				{/if}
				<audio
					bind:this={audio}
					src={open.audioUrl}
					preload="auto"
					onplay={() => (playing = true)}
					onpause={() => (playing = false)}
					onended={() => ((playing = false), (heardEnd = true))}
					onloadedmetadata={() => audio && (audio.playbackRate = rate)}
					ontimeupdate={() => audio && (position = audio.currentTime)}
					onerror={() => (error = 'The recording could not be loaded.')}
				></audio>
				<div class="flex items-center gap-3">
					<button type="button" class="btn-primary min-w-20" onclick={toggle}>{playing ? 'Pause' : 'Play'}</button>
					<button type="button" class="btn" onclick={() => seek(position - 5)} aria-label="Back 5 seconds">−5 s</button>
					<input type="range" class="min-w-0 flex-1" min="0" max={open.durationSec} step="0.1" value={position} aria-label="Position" oninput={(e) => seek(Number(e.currentTarget.value))} />
					<span class="text-sm tabular-nums text-muted">{time(position)}</span>
				</div>
				<div class="flex flex-wrap items-center gap-2">
					<div class="flex gap-1" role="group" aria-label="Speed">
						{#each RATES as r (r)}<button type="button" class="btn px-2 text-sm {rate === r ? 'btn-on' : ''}" aria-pressed={rate === r} onclick={() => setRate(r)}>{r}×</button>{/each}
					</div>
					{#if !open.result}<button type="button" class="ml-auto {heardEnd ? 'btn-primary' : 'btn'}" onclick={ask}>Answer questions</button>{/if}
				</div>
			</div>
			{#if open.source}<p class="text-sm text-muted">Based on <a class="underline" href={open.source.url} target="_blank" rel="noreferrer">{open.source.title}</a>, {open.source.name}. The voice is computer-made.</p>{/if}
		{/if}
	{:else}
		<div class="flex flex-wrap items-center gap-2">
			<span class="mr-1 text-muted">New episode in</span>
			{#each langs as lang (lang)}
				<button type="button" class="btn" disabled={creating !== null || list.some((e) => e.lang === lang && (e.status === 'pending' || e.status === 'rendering'))} onclick={() => create(lang)}>{LANG_NAME[lang]}</button>
			{/each}
		</div>

		{#if trends.length}
			<section class="rounded-2xl border border-line bg-panel p-5">
				<h2 class="font-semibold">How much you understand</h2>
				<ul class="mt-3 space-y-3">
					{#each trends as t (t.lang)}
						<li class="flex items-center gap-3">
							<LangBadge lang={t.lang} />
							<span class="w-14 text-lg font-semibold tabular-nums">{t.recent}%</span>
							<span class="flex h-9 items-end gap-1" role="img" aria-label="Last scores: {t.scores.join(', ')} percent">
								{#each t.scores as score, i (i)}<span class="w-2 rounded-sm" style="height:{Math.max(6, score)}%;background:var(--l-{t.lang})"></span>{/each}
							</span>
							{#if t.before !== null}<span class="text-sm text-muted">before: {t.before}%</span>{/if}
						</li>
					{/each}
				</ul>
			</section>
		{/if}

		{#if loading}
			<div class="h-40 animate-pulse rounded-2xl border border-line bg-panel"></div>
		{:else if !list.length}
			<p class="text-muted">No episodes yet. Pick a language above: a short story made for your level is ready in a few minutes. After your first finished episode, a new one waits for you each day, in the next language.</p>
		{:else}
			<section aria-labelledby="to-listen">
				<h2 id="to-listen" class="mb-2 font-semibold">To listen <span class="ml-1 font-normal tabular-nums text-muted">{groups.ready}</span></h2>
				{#if groups.open.length}
					<ul class="divide-y divide-line rounded-2xl border border-line bg-panel">
						{#each groups.open as e (e.id)}
							<li class="flex items-center gap-3 px-4 py-3">
								<LangBadge lang={e.lang} />
								{#if e.status === 'ready'}
									<button type="button" class="min-w-0 flex-1 cursor-pointer text-left hover:text-accent-ink" onclick={() => show(e.id)}>
										<span class="block font-semibold" lang={e.lang}>{e.title}</span>
										<span class="text-sm tabular-nums text-muted">{time(e.durationSec)} min</span>
									</button>
									{@render del(e)}
									<button type="button" class="btn-primary" aria-label="Listen to {e.title}" onclick={() => show(e.id)}>Listen</button>
								{:else if e.status === 'failed'}
									<span class="min-w-0 flex-1 text-bad">Not made: {e.error}</span>
									{@render del(e)}
								{:else}
									<span class="min-w-0 flex-1 animate-pulse text-muted" role="status">{e.step || 'Starting'}…</span>
								{/if}
							</li>
						{/each}
					</ul>
				{:else}
					<p class="text-muted">You have finished them all. Pick a language above for a new one.</p>
				{/if}
			</section>
			{#if groups.finished.length}
				<section aria-labelledby="finished">
					<h2 id="finished" class="mb-2 font-semibold">Finished <span class="ml-1 font-normal tabular-nums text-muted">{groups.finished.length}</span></h2>
					<ul class="divide-y divide-line rounded-2xl border border-line">
						{#each groups.finished as e (e.id)}
							<li class="flex items-center gap-3 px-4 py-3">
								<LangBadge lang={e.lang} />
								<button type="button" class="min-w-0 flex-1 cursor-pointer text-left text-muted hover:text-ink" onclick={() => show(e.id)}>
									<span class="block" lang={e.lang}>{e.title}</span>
									<span class="text-sm">{new Date(e.finishedAt!).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}</span>
								</button>
								{@render del(e)}
								<span class="shrink-0 text-right"><span class="block font-semibold tabular-nums">{e.score}%</span><span class="text-sm text-muted">understood</span></span>
							</li>
						{/each}
					</ul>
				</section>
			{/if}
		{/if}
	{/if}
</div>
