<script lang="ts">
	import { onDestroy } from 'svelte';
	import { api, errorMessage, type SessionItem, type SessionResponse } from '#lib/state/api.js';
	import { session } from '#lib/state/session.svelte.js';
	import { audioUrl } from '#lib/media.js';
	import { renderTrack, toWav, type TimelineEntry, type TrackItem } from '#lib/techno/engine.js';
	import LangBadge from '#lib/ui/LangBadge.svelte';
	import type { Lang } from '#lib/langs.js';

	// Proof of concept: słówka wplecione w techno (do słuchania np. na siłowni).
	// Słowo na "raz" → break z riserem (Ty przypominasz sobie znaczenie) → drop z tłumaczeniem → zdanie.
	let source = $state<'weak' | 'session' | 'both'>('both');
	let count = $state(12);
	let bpm = $state(128);
	let status = $state<string | null>(null);
	let error = $state<string | null>(null);
	let building = $state(false);
	let progress = $state(0);
	let progressStarted = 0;
	const eta = $derived.by(() => {
		if (!building || progress < 0.35) return null;
		const elapsed = (Date.now() - progressStarted) / 1000;
		const renderPart = (progress - 0.3) / 0.7;
		return renderPart > 0 ? Math.max(0, Math.round((elapsed / renderPart) * (1 - renderPart))) : null;
	});

	let buffer = $state<AudioBuffer | null>(null);
	let timeline = $state<TimelineEntry[]>([]);
	let playing = $state(false);
	let position = $state(0);

	let ctx: AudioContext | null = null;
	let node: AudioBufferSourceNode | null = null;
	let startedAt = 0;
	let raf = 0;

	const current = $derived(timeline.find((e) => position >= e.start && position < e.end) ?? null);
	const phase = $derived(!current ? 'idle' : position < current.recallFrom ? 'word' : position < current.revealAt ? 'recall' : 'answer');

	// "A conjunction used to connect words of the same part of speech, …" → "A conjunction used to connect words"
	function gloss(definition: string): string {
		const first = definition.split(/[,;:.(]/)[0].trim();
		const words = first.split(/\s+/).slice(0, 7);
		// bez urwanego końca: "… words of" → "… words"
		while (words.length > 3 && /^(of|the|a|an|to|and|or|that|which|with|for|in|on|by|as|is|are)$/i.test(words[words.length - 1])) words.pop();
		return words.join(' ');
	}

	function toItem(i: SessionItem): TrackItem {
		const lang = i.lang;
		const via = (i.explain?.via ?? session.me?.explainVia?.[lang] ?? session.me?.nativeLanguage ?? 'en') as Lang;
		const ex = i.definition.examples[0];
		const mono = via === lang;
		return {
			word: i.definition.word,
			wordLang: lang,
			// jednojęzycznie (np. angielski po angielsku) zamiast tłumaczenia krótka glosa: pierwsza fraza definicji
			translation: mono ? gloss(i.definition.definition[lang]) : i.definition.translation[via],
			translationLang: via,
			sentence: ex?.[lang],
			sentenceTranslation: mono ? undefined : ex?.[via]
		};
	}

	async function loadWords(): Promise<SessionItem[]> {
		const out: SessionItem[] = [];
		if (source !== 'session') out.push(...(await api<SessionResponse>(`/v2/practice?limit=${count}`)).items);
		if (source !== 'weak' && out.length < count) {
			const have = new Set(out.map((i) => i.definition.id));
			out.push(...(await api<SessionResponse>(`/v2/session?limit=${count}`)).items.filter((i) => !have.has(i.definition.id)));
		}
		return out.slice(0, count);
	}

	async function decode(lang: string, text: string): Promise<AudioBuffer> {
		const url = await audioUrl(lang as Lang, text);
		const res = await fetch(url);
		if (!res.ok) throw new Error(`audio ${res.status}`);
		ctx ??= new AudioContext();
		return ctx.decodeAudioData(await res.arrayBuffer());
	}

	async function build() {
		stop();
		building = true;
		error = null;
		buffer = null;
		try {
			status = 'picking words…';
			const words = await loadWords();
			if (!words.length) throw new Error('No words yet — learn a few first.');
			progress = 0;
			const res = await renderTrack(words.map(toItem), {
				bpm,
				load: decode,
				onProgress: (m, f) => {
					status = m;
					if (f === undefined) return;
					if (f >= 0.3 && progress < 0.3) progressStarted = Date.now(); // początek renderu — od tego liczymy ETA
					progress = f;
				}
			});
			progress = 1;
			buffer = res.buffer;
			timeline = res.timeline;
			if (import.meta.env.DEV) (window as unknown as { __ldTrack: unknown }).__ldTrack = res; // do pomiarów w dev
			status = null;
		} catch (e) {
			error = errorMessage(e);
			status = null;
		} finally {
			building = false;
		}
	}

	function play(from = 0) {
		if (!buffer) return;
		stop();
		ctx ??= new AudioContext();
		node = ctx.createBufferSource();
		node.buffer = buffer;
		node.connect(ctx.destination);
		node.onended = () => {
			if (playing && position >= buffer!.duration - 0.5) stop();
		};
		node.start(0, from);
		startedAt = ctx.currentTime - from;
		playing = true;
		const tick = () => {
			if (!ctx || !playing) return;
			position = ctx.currentTime - startedAt;
			raf = requestAnimationFrame(tick);
		};
		tick();
		if ('mediaSession' in navigator) {
			navigator.mediaSession.metadata = new MediaMetadata({ title: 'LexiDrift techno', artist: 'your words' });
			navigator.mediaSession.setActionHandler('pause', () => stop());
			navigator.mediaSession.setActionHandler('play', () => play(position));
		}
	}

	function stop() {
		playing = false;
		cancelAnimationFrame(raf);
		try {
			node?.stop();
		} catch {
			// już zatrzymany
		}
		node = null;
	}

	function download() {
		if (!buffer) return;
		const a = document.createElement('a');
		a.href = URL.createObjectURL(toWav(buffer));
		a.download = `lexidrift-techno-${new Date().toISOString().slice(0, 10)}.wav`;
		a.click();
		setTimeout(() => URL.revokeObjectURL(a.href), 5000);
	}

	const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

	onDestroy(() => {
		stop();
		void ctx?.close();
	});
</script>

<svelte:head><title>Listen · lexidrift</title></svelte:head>

<h1 class="mb-1 text-xl font-semibold">Listen <span class="font-mono text-xs text-faint">techno · proof of concept</span></h1>
<p class="mb-5 text-sm text-muted">
	Your words on a 4/4 beat: the word drops on the one, the break is your time to recall it, the drop gives the answer, then the example sentence.
	Built entirely in your browser — the music is synthesized, voices come from the cache.
</p>

<section class="space-y-4 rounded-xl border border-line bg-panel p-4">
	<div class="grid gap-4 sm:grid-cols-3">
		<label class="text-sm">
			<span class="label-caps mb-1 block">words from</span>
			<select class="field" bind:value={source} disabled={building}>
				<option value="both">today's weak + next in queue</option>
				<option value="weak">today's weak words</option>
				<option value="session">next in queue (due + new)</option>
			</select>
		</label>
		<label class="text-sm">
			<span class="label-caps mb-1 block">words · {count}</span>
			<input type="range" min="4" max="32" step="4" bind:value={count} disabled={building} class="w-full" />
		</label>
		<label class="text-sm">
			<span class="label-caps mb-1 block">tempo · {bpm} bpm</span>
			<input type="range" min="118" max="140" step="1" bind:value={bpm} disabled={building} class="w-full" />
		</label>
	</div>
	<div class="flex flex-wrap items-center gap-2">
		<button class="btn-primary" onclick={build} disabled={building}>{building ? 'building…' : buffer ? 'rebuild' : 'build track'}</button>
		{#if buffer}
			{#if playing}<button class="btn" onclick={stop}>stop</button>{:else}<button class="btn" onclick={() => play(position >= buffer!.duration ? 0 : position)}>play</button>{/if}
			<button class="btn" onclick={download}>download wav</button>
			<span class="font-mono text-xs text-faint">{fmt(position)} / {fmt(buffer.duration)} · {timeline.length} words</span>
		{/if}
		{#if status}<span class="font-mono text-xs text-faint">{status}</span>{/if}
	</div>
	{#if building}
		<div class="space-y-1">
			<div class="h-1.5 overflow-hidden rounded-full bg-line"><div class="h-full rounded-full bg-accent transition-[width]" style="width:{progress * 100}%"></div></div>
			<p class="font-mono text-[11px] text-faint">
				{Math.round(progress * 100)}%{#if eta !== null} · about {eta} s left{/if} · runs in your browser (no server cost); keep this tab open
			</p>
		</div>
	{/if}
	{#if error}<p class="rounded-md border border-bad/40 bg-bad-soft px-3 py-2 text-sm text-bad">{error}</p>{/if}
	{#if buffer}
		<input
			type="range"
			min="0"
			max={buffer.duration}
			step="0.1"
			value={position}
			class="w-full"
			onchange={(e) => {
				position = Number(e.currentTarget.value);
				if (playing) play(position);
			}}
		/>
	{/if}
</section>

{#if buffer}
	<!-- duży ekran "teraz grane" — da się patrzeć z daleka, np. z ławeczki -->
	<section class="mt-4 flex min-h-56 flex-col items-center justify-center rounded-xl border border-line bg-panel p-6 text-center">
		{#if current}
			<LangBadge lang={current.item.wordLang as Lang} />
			<p class="mt-3 text-5xl font-semibold tracking-tight">{current.item.word}</p>
			{#if phase === 'recall'}
				<p class="mt-4 animate-pulse font-mono text-2xl text-faint">?</p>
			{:else if phase === 'answer'}
				{#if !current.answerSkipped}<p class="mt-4 text-2xl text-accent-ink">{current.item.translation}</p>{/if}
				{#if current.item.sentence}<p class="mt-3 text-muted">{current.item.sentence}</p>{/if}
				{#if current.item.sentenceTranslation}<p class="text-sm text-faint">{current.item.sentenceTranslation}</p>{/if}
			{/if}
		{:else}
			<p class="font-mono text-sm text-faint">{playing ? 'intro…' : 'press play'}</p>
		{/if}
	</section>

	<section class="mt-4 rounded-xl border border-line bg-panel p-4">
		<p class="label-caps mb-2">tracklist</p>
		<ol class="space-y-1 font-mono text-xs">
			{#each timeline as e (e.index)}
				<li>
					<button class="w-full text-left hover:text-accent-ink {current?.index === e.index ? 'text-accent-ink' : 'text-muted'}" onclick={() => play(e.start)}>
						{fmt(e.start)} · {e.item.word}{e.answerSkipped ? '' : ` — ${e.item.translation}`}
					</button>
				</li>
			{/each}
		</ol>
	</section>
{/if}
