<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import {
		ApiError,
		api,
		errorMessage,
		type SongDetail,
		type SongLine,
		type SongSummary,
		type SongVocabItem,
		type SyncAnchor
	} from '#lib/state/api.js';
	import { learn } from '#lib/state/learn.svelte.js';
	import LangBadge from '#lib/ui/LangBadge.svelte';
	import Kbd from '#lib/ui/Kbd.svelte';

	// Piosenki z YouTube: wklejasz link → LRCLIB + AI (autodetekcja języka, tłumaczenia ze slangiem/wulgaryzmami,
	// rozkład słownictwa) → odpytanie ze słówek i 1-klik wrzucenie do kolejki FSRS (`user_queue`).
	let songs = $state<SongSummary[]>([]);
	let loadingList = $state(true);
	let active = $state<SongDetail | null>(null);
	let loadingSong = $state(false);

	let url = $state('');
	let adding = $state(false);
	let error = $state<string | null>(null);

	// fallback, gdy LRCLIB nie znajdzie tekstu piosenki
	let manualOpen = $state(false);
	let manualArtist = $state('');
	let manualTitle = $state('');
	let manualLyrics = $state('');

	let tab = $state<'lyrics' | 'vocab' | 'quiz'>('lyrics');
	let showTranslations = $state(true);
	let vocabFilter = $state<'new' | 'all'>('new');
	let busyWord = $state<string | null>(null);

	// stan quizu słownictwa dla wybranej piosenki
	let quizRevealed = $state(false);
	let quizSkipped = $state<string[]>([]);

	// odtwarzacz YouTube IFrame API: przewijanie do wersu, podświetlanie aktywnego wersu i pętla na wers
	let playerEl = $state<HTMLDivElement | null>(null);
	let ytPlayer: {
		seekTo: (sec: number, allowSeekAhead: boolean) => void;
		playVideo: () => void;
		pauseVideo: () => void;
		getCurrentTime: () => number;
		getDuration: () => number;
		getPlayerState: () => number;
		destroy: () => void;
	} | null = null;
	let currentTime = $state(0);
	let ytDuration = $state(0);
	let syncing = $state(false);
	let loopLineIndex = $state<number | null>(null);
	let pollTimer: ReturnType<typeof setInterval> | null = null;

	const hasTimedLines = $derived(Boolean(active?.lines.some((l) => l.timeSec !== null)));
	const durationDiffSec = $derived.by(() => {
		if (!active || !ytDuration) return 0;
		const ref = active.lrcDurationSec ?? active.lines.reduce((m, l) => Math.max(m, l.rawTimeSec ?? l.timeSec ?? 0), 0);
		return ref ? Math.round(ytDuration - ref) : 0;
	});
	const anchorSet = $derived(new Set((active?.syncAnchors ?? []).map((a) => a.lineIndex)));

	function fmtTime(sec: number | null): string {
		if (sec === null || !Number.isFinite(sec)) return '—';
		const m = Math.floor(sec / 60);
		const s = Math.floor(sec % 60);
		return `${m}:${String(s).padStart(2, '0')}`;
	}

	const activeLineIndex = $derived.by(() => {
		if (!active) return -1;
		let idx = -1;
		for (const l of active.lines) {
			if (l.timeSec !== null && l.timeSec <= currentTime + 0.25) idx = l.index;
		}
		return idx;
	});

	const visibleVocab = $derived.by(() => {
		if (!active) return [];
		const list = vocabFilter === 'new' ? active.vocab.filter((v) => v.status === 'new' || v.status === 'queued') : active.vocab;
		const order: Record<SongVocabItem['status'], number> = { new: 0, queued: 1, card: 2, known: 3 };
		return [...list].sort((a, b) => order[a.status] - order[b.status] || (a.rank ?? 999_999) - (b.rank ?? 999_999));
	});

	const quizPool = $derived.by(() => {
		if (!active) return [];
		const skipped = new Set(quizSkipped);
		return active.vocab.filter((v) => v.status === 'new' && !skipped.has(v.word));
	});
	const quizWord = $derived(quizPool[0] ?? null);

	async function loadList() {
		loadingList = true;
		try {
			const res = await api<{ songs: SongSummary[] }>('/v2/songs');
			songs = res.songs;
		} catch (e) {
			error = errorMessage(e);
		} finally {
			loadingList = false;
		}
	}

	async function openSong(id: string) {
		loadingSong = true;
		error = null;
		loopLineIndex = null;
		quizRevealed = false;
		quizSkipped = [];
		try {
			active = await api<SongDetail>(`/v2/songs/${id}`);
			tab = 'lyrics';
		} catch (e) {
			error = errorMessage(e);
		} finally {
			loadingSong = false;
		}
	}

	async function submitSong(e: SubmitEvent) {
		e.preventDefault();
		if (!url.trim() || adding) return;
		adding = true;
		error = null;
		try {
			const body: { url: string; artist?: string; title?: string; lyrics?: string } = { url: url.trim() };
			if (manualOpen) {
				if (manualArtist.trim()) body.artist = manualArtist.trim();
				if (manualTitle.trim()) body.title = manualTitle.trim();
				if (manualLyrics.trim()) body.lyrics = manualLyrics.trim();
			}
			const created = await api<SongDetail>('/v2/songs', { method: 'POST', body });
			active = created;
			tab = 'lyrics';
			url = '';
			manualOpen = false;
			manualArtist = '';
			manualTitle = '';
			manualLyrics = '';
			quizRevealed = false;
			quizSkipped = [];
			await loadList();
		} catch (err) {
			if (err instanceof ApiError && err.data && typeof err.data === 'object' && 'code' in err.data && err.data.code === 'LYRICS_NOT_FOUND') {
				const d = err.data as { artist?: string; title?: string };
				manualOpen = true;
				manualArtist = d.artist ?? '';
				manualTitle = d.title ?? '';
			}
			error = errorMessage(err);
		} finally {
			adding = false;
		}
	}

	async function actWord(word: string, action: 'queue' | 'know' | 'unqueue') {
		if (!active || busyWord) return;
		busyWord = word;
		error = null;
		try {
			const updated = await api<SongDetail>(`/v2/songs/${active.id}/word`, {
				method: 'POST',
				body: { word, action }
			});
			active = updated;
			quizRevealed = false;
			songs = songs.map((s) => (s.id === updated.id ? { ...s, stats: updated.stats } : s));
			if (action === 'queue') learn.reset();
		} catch (e) {
			error = errorMessage(e);
		} finally {
			busyWord = null;
		}
	}

	async function removeSong(id: string) {
		error = null;
		try {
			await api(`/v2/songs/${id}`, { method: 'DELETE' });
			songs = songs.filter((s) => s.id !== id);
			if (active?.id === id) active = null;
		} catch (e) {
			error = errorMessage(e);
		}
	}

	// ---- YouTube IFrame Player API ----
	let ytApiReady: Promise<void> | null = null;
	function loadYtApi(): Promise<void> {
		if (typeof window === 'undefined') return Promise.resolve();
		const w = window as unknown as { YT?: { Player?: unknown }; onYouTubeIframeAPIReady?: () => void };
		if (w.YT?.Player) return Promise.resolve();
		ytApiReady ??= new Promise((resolve) => {
			const prev = w.onYouTubeIframeAPIReady;
			w.onYouTubeIframeAPIReady = () => {
				prev?.();
				resolve();
			};
			const tag = document.createElement('script');
			tag.src = 'https://www.youtube.com/iframe_api';
			document.head.appendChild(tag);
		});
		return ytApiReady;
	}

	function destroyPlayer() {
		if (pollTimer) {
			clearInterval(pollTimer);
			pollTimer = null;
		}
		try {
			ytPlayer?.destroy();
		} catch {
			// ignoruj błąd przy odmontowaniu
		}
		ytPlayer = null;
		ytDuration = 0;
	}

	$effect(() => {
		const vid = active?.youtubeId;
		const el = playerEl;
		if (!vid || !el) {
			destroyPlayer();
			return;
		}
		let cancelled = false;
		destroyPlayer();
		el.innerHTML = '';
		const mount = document.createElement('div');
		el.appendChild(mount);

		void loadYtApi().then(() => {
			if (cancelled) return;
			const YT = (window as unknown as { YT: { Player: new (node: HTMLElement, cfg: unknown) => typeof ytPlayer } }).YT;
			ytPlayer = new YT.Player(mount, {
				videoId: vid,
				width: '100%',
				height: '100%',
				playerVars: { rel: 0, modestbranding: 1, playsinline: 1 }
			});
			pollTimer = setInterval(() => {
				if (!ytPlayer || typeof ytPlayer.getCurrentTime !== 'function') return;
				const t = ytPlayer.getCurrentTime() || 0;
				currentTime = t;
				if (!ytDuration && typeof ytPlayer.getDuration === 'function') {
					const d = ytPlayer.getDuration() || 0;
					if (d > 0) ytDuration = d;
				}
				// pętla na wybrany wers
				if (loopLineIndex !== null && active) {
					const cur = active.lines[loopLineIndex];
					const next = active.lines.slice(loopLineIndex + 1).find((l) => l.timeSec !== null);
					const start = cur?.timeSec ?? null;
					const end = next?.timeSec ?? (start !== null ? start + 5 : null);
					if (start !== null && end !== null && t >= end - 0.1) {
						ytPlayer.seekTo(Math.max(0, start - 0.2), true);
					}
				}
			}, 250);
		});

		return () => {
			cancelled = true;
			destroyPlayer();
		};
	});

	async function saveAnchors(anchors: SyncAnchor[]) {
		if (!active || syncing) return;
		syncing = true;
		error = null;
		try {
			active = await api<SongDetail>(`/v2/songs/${active.id}/sync`, {
				method: 'PUT',
				body: { anchors }
			});
		} catch (e) {
			error = errorMessage(e);
		} finally {
			syncing = false;
		}
	}

	// Ustawia kotwicę synchronizacji na tym wersie do bieżącego czasu z odtwarzacza YouTube
	function syncLineHere(line: SongLine) {
		if (!active || line.rawTimeSec === null || line.rawTimeSec === undefined) return;
		const now = ytPlayer && typeof ytPlayer.getCurrentTime === 'function' ? ytPlayer.getCurrentTime() || 0 : currentTime;
		const offsetSec = +(now - line.rawTimeSec).toFixed(2);
		const prev = (active.syncAnchors ?? []).filter((a) => a.lineIndex !== line.index);
		void saveAnchors([...prev, { lineIndex: line.index, offsetSec }]);
	}

	// Drobna korekta aktywnej kotwicy (-1s / -0.5s / +0.5s / +1s)
	function nudgeSync(delta: number) {
		if (!active) return;
		const anchors = [...(active.syncAnchors ?? [])].sort((a, b) => a.lineIndex - b.lineIndex);
		if (!anchors.length) {
			void saveAnchors([{ lineIndex: 0, offsetSec: +delta.toFixed(2) }]);
			return;
		}
		const targetIdx = activeLineIndex >= 0 ? activeLineIndex : 0;
		let pick = 0;
		for (let i = 0; i < anchors.length; i++) {
			if (anchors[i].lineIndex <= targetIdx) pick = i;
		}
		anchors[pick] = { ...anchors[pick], offsetSec: +(anchors[pick].offsetSec + delta).toFixed(2) };
		void saveAnchors(anchors);
	}

	function playLine(line: SongLine | undefined, toggleLoop = false) {
		if (!line || line.timeSec === null || !ytPlayer) return;
		if (toggleLoop) {
			loopLineIndex = loopLineIndex === line.index ? null : line.index;
		} else if (loopLineIndex !== null && loopLineIndex !== line.index) {
			loopLineIndex = null;
		}
		ytPlayer.seekTo(Math.max(0, line.timeSec - 0.2), true);
		ytPlayer.playVideo();
	}

	function onKey(e: KeyboardEvent) {
		if (tab !== 'quiz' || !quizWord || busyWord) return;
		if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.metaKey || e.ctrlKey) return;
		if (!quizRevealed && (e.key === ' ' || e.key === 'Enter')) {
			e.preventDefault();
			quizRevealed = true;
		} else if (quizRevealed && e.key === '1') {
			e.preventDefault();
			void actWord(quizWord.word, 'queue');
		} else if (quizRevealed && e.key === '2') {
			e.preventDefault();
			void actWord(quizWord.word, 'know');
		}
	}

	onMount(() => void loadList());
	onDestroy(() => destroyPlayer());
</script>

<svelte:head><title>{active ? `${active.artist} — ${active.title} · ` : ''}Songs · lexidrift</title></svelte:head>
<svelte:window onkeydown={onKey} />

<div class="space-y-5">
	<header class="flex flex-wrap items-baseline justify-between gap-2">
		<div>
			<h1 class="text-xl font-semibold">Songs</h1>
			<p class="mt-0.5 text-sm text-muted">Paste a YouTube song — get synced lyrics, unfiltered slang translations, and pick words for your daily FSRS queue.</p>
		</div>
		{#if active}
			<button type="button" class="btn text-xs" onclick={() => { active = null; loopLineIndex = null; }}>← All songs ({songs.length})</button>
		{/if}
	</header>

	<!-- Formularz dodawania piosenki -->
	{#if !active}
		<form class="space-y-3 rounded-xl border border-line bg-panel p-4" onsubmit={submitSong}>
			<div class="flex flex-col gap-2 sm:flex-row">
				<input
					type="url"
					class="field min-w-0 flex-1 text-sm"
					placeholder="Paste YouTube URL (e.g. https://www.youtube.com/watch?v=iax855jAlak)…"
					bind:value={url}
					disabled={adding}
				/>
				<button type="submit" class="btn-primary shrink-0" disabled={adding || !url.trim()}>
					{adding ? 'Analyzing…' : 'Add song'}
				</button>
			</div>
			<p class="text-xs text-faint">Language is detected automatically from the lyrics (EN / DE / ES / PL / RU). Slang and profanity are kept uncensored.</p>

			{#if manualOpen}
				<div class="space-y-2 border-t border-line-soft pt-3">
					<p class="text-xs font-medium text-muted">Retry LRCLIB with adjusted artist/title, or paste lyrics manually:</p>
					<div class="grid gap-2 sm:grid-cols-2">
						<input type="text" class="field text-sm" placeholder="Artist" bind:value={manualArtist} disabled={adding} />
						<input type="text" class="field text-sm" placeholder="Song title" bind:value={manualTitle} disabled={adding} />
					</div>
					<textarea
						rows="6"
						class="field w-full font-mono text-xs"
						placeholder="Optional: paste lyrics here (one line per verse) if LRCLIB doesn't have this track…"
						bind:value={manualLyrics}
						disabled={adding}
					></textarea>
					<div class="flex gap-2">
						<button type="submit" class="btn-primary text-xs" disabled={adding}>{adding ? 'Analyzing…' : 'Analyze song'}</button>
						<button type="button" class="btn text-xs" onclick={() => { manualOpen = false; error = null; }} disabled={adding}>Cancel</button>
					</div>
				</div>
			{/if}
		</form>
	{/if}

	{#if error}
		<p class="rounded-md border border-bad/40 bg-bad-soft px-3 py-2 text-sm text-bad">{error}</p>
	{/if}

	{#if loadingSong}
		<div class="h-72 animate-pulse rounded-xl border border-line bg-panel"></div>
	{:else if active}
		<!-- Widok pojedynczej piosenki -->
		<section class="space-y-4">
			<div class="rounded-xl border border-line bg-panel p-4">
				<div class="flex flex-wrap items-start justify-between gap-3">
					<div class="min-w-0">
						<div class="flex items-center gap-2">
							<LangBadge lang={active.lang} />
							<span class="font-mono text-xs text-faint">
								{active.stats.coveragePct}% known · {active.stats.queuedCount} queued · {active.stats.newCount} to review
							</span>
						</div>
						<h2 class="mt-1.5 text-lg font-semibold leading-snug">{active.artist ? `${active.artist} — ${active.title}` : active.title}</h2>
					</div>
					<button type="button" class="text-xs text-faint hover:text-bad" onclick={() => active && removeSong(active.id)}>Remove</button>
				</div>

				<!-- Pasek pokrycia -->
				<div class="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-line">
					<div class="h-full rounded-full bg-ok transition-[width]" style="width:{active.stats.coveragePct}%"></div>
				</div>

				<!-- Odtwarzacz YouTube -->
				<div class="mt-4 aspect-video w-full overflow-hidden rounded-lg border border-line bg-black" bind:this={playerEl}></div>
				{#if loopLineIndex !== null}
					<div class="mt-2 flex items-center justify-between rounded-md border border-accent-line bg-accent-soft px-2.5 py-1 text-xs text-accent-ink">
						<span>Looping line: “{active.lines[loopLineIndex]?.text}”</span>
						<button type="button" class="font-mono underline" onclick={() => (loopLineIndex = null)}>stop loop</button>
					</div>
				{/if}
			</div>

			<!-- Zakładki -->
			<div class="flex flex-wrap items-center gap-2">
				<button type="button" class="btn text-sm {tab === 'lyrics' ? 'border-accent bg-accent-soft text-accent-ink' : ''}" onclick={() => (tab = 'lyrics')}>
					Lyrics ({active.lines.length})
				</button>
				<button type="button" class="btn text-sm {tab === 'vocab' ? 'border-accent bg-accent-soft text-accent-ink' : ''}" onclick={() => (tab = 'vocab')}>
					Vocabulary ({active.vocab.length})
				</button>
				<button
					type="button"
					class="btn text-sm {tab === 'quiz' ? 'border-accent bg-accent-soft text-accent-ink' : ''}"
					onclick={() => { tab = 'quiz'; quizRevealed = false; }}
				>
					Quiz me ({active.stats.newCount})
				</button>
				{#if tab === 'lyrics'}
					<label class="ml-auto flex items-center gap-1.5 text-xs text-muted">
						<input type="checkbox" bind:checked={showTranslations} />
						Show translations
					</label>
				{/if}
			</div>

			{#if tab === 'lyrics'}
				{#if hasTimedLines}
					<div class="space-y-2 rounded-lg border border-line bg-panel px-3 py-2 text-xs">
						<div class="flex flex-wrap items-center gap-2">
							<span class="font-mono text-faint">
								Sync:
								{#if active.syncAnchors?.length}
									<span class="text-ink">
										{active.syncAnchors.map((a) => `L${a.lineIndex + 1} ${a.offsetSec >= 0 ? '+' : ''}${a.offsetSec.toFixed(1)}s`).join(' · ')}
									</span>
								{:else}
									default
								{/if}
							</span>
							<div class="ml-auto flex flex-wrap items-center gap-1">
								<button type="button" class="btn h-6 px-1.5 font-mono text-[11px]" onclick={() => nudgeSync(-1)} disabled={syncing}>-1s</button>
								<button type="button" class="btn h-6 px-1.5 font-mono text-[11px]" onclick={() => nudgeSync(-0.5)} disabled={syncing}>-0.5s</button>
								<button type="button" class="btn h-6 px-1.5 font-mono text-[11px]" onclick={() => nudgeSync(0.5)} disabled={syncing}>+0.5s</button>
								<button type="button" class="btn h-6 px-1.5 font-mono text-[11px]" onclick={() => nudgeSync(1)} disabled={syncing}>+1s</button>
								{#if active.syncAnchors?.length}
									<button type="button" class="btn h-6 px-2 text-[11px] text-faint hover:text-bad" onclick={() => saveAnchors([])} disabled={syncing}>Reset</button>
								{/if}
							</div>
						</div>
						{#if Math.abs(durationDiffSec) >= 8 && !active.syncAnchors?.length}
							<p class="text-[11px] text-accent-ink">
								YouTube video is {Math.abs(durationDiffSec)}s {durationDiffSec > 0 ? 'longer' : 'shorter'} than the album lyrics (likely a music video intro or break).
								Play the video and tap <span class="font-mono font-semibold">⌖</span> on any line right when you hear it — you can add multiple anchors if there's a pause mid-video.
							</p>
						{/if}
					</div>
				{/if}

				<ul class="divide-y divide-line-soft rounded-xl border border-line bg-panel">
					{#each active.lines as line (line.index)}
						{@const isCurrent = line.index === activeLineIndex}
						{@const isLooped = line.index === loopLineIndex}
						{@const isAnchored = anchorSet.has(line.index)}
						<li class="flex items-start gap-2.5 px-3 py-2.5 transition-colors {isCurrent ? 'bg-accent-soft/60' : ''}">
							{#if line.timeSec !== null}
								<button
									type="button"
									class="mt-0.5 shrink-0 cursor-pointer rounded border border-line bg-sunken px-1.5 py-0.5 font-mono text-[11px] text-muted hover:border-accent hover:text-ink"
									title="Jump to {fmtTime(line.timeSec)}"
									onclick={() => playLine(line)}
								>
									▶ {fmtTime(line.timeSec)}
								</button>
							{/if}
							<div class="min-w-0 flex-1">
								<p class="text-[15px] leading-snug {isCurrent ? 'font-medium text-ink' : ''}">{line.text}</p>
								{#if showTranslations && line.translation}
									<p class="mt-0.5 text-sm text-muted">{line.translation}</p>
								{/if}
								{#if showTranslations && line.note}
									<p class="mt-0.5 font-mono text-[11px] text-accent-ink">↳ {line.note}</p>
								{/if}
							</div>
							{#if line.timeSec !== null}
								<div class="flex shrink-0 items-center gap-1">
									<button
										type="button"
										class="cursor-pointer rounded px-1.5 py-0.5 font-mono text-[11px] {isAnchored ? 'bg-accent-soft text-accent-ink ring-1 ring-accent' : 'text-faint hover:text-ink'}"
										title="Sync lyrics from this line to current video time"
										onclick={() => syncLineHere(line)}
										disabled={syncing}
									>
										⌖
									</button>
									<button
										type="button"
										class="cursor-pointer rounded px-1.5 py-0.5 font-mono text-[11px] {isLooped ? 'bg-accent text-white' : 'text-faint hover:text-ink'}"
										title="Loop this line"
										onclick={() => playLine(line, true)}
									>
										↻
									</button>
								</div>
							{/if}
						</li>
					{/each}
				</ul>
			{:else if tab === 'vocab'}
				<div class="flex items-center gap-2 text-xs">
					<button type="button" class="btn h-7 px-2.5 text-xs {vocabFilter === 'new' ? 'border-accent bg-accent-soft' : ''}" onclick={() => (vocabFilter = 'new')}>
						To pick ({active.stats.newCount + active.stats.queuedCount})
					</button>
					<button type="button" class="btn h-7 px-2.5 text-xs {vocabFilter === 'all' ? 'border-accent bg-accent-soft' : ''}" onclick={() => (vocabFilter = 'all')}>
						All ({active.vocab.length})
					</button>
				</div>

				<ul class="divide-y divide-line-soft rounded-xl border border-line bg-panel">
					{#each visibleVocab as v (v.word)}
						{@const line = active.lines[v.lineIndex]}
						<li class="flex flex-wrap items-start gap-3 px-3.5 py-2.5">
							<div class="min-w-0 flex-1">
								<div class="flex flex-wrap items-baseline gap-2">
									<span class="text-base font-medium">{v.word}</span>
									{#if v.surface.toLowerCase() !== v.word.toLowerCase()}
										<span class="font-mono text-xs text-faint">({v.surface})</span>
									{/if}
									<span class="text-sm text-accent-ink">{v.translation}</span>
									{#if v.note}
										<span class="rounded bg-sunken px-1.5 py-0.5 font-mono text-[10px] text-muted">{v.note}</span>
									{/if}
									<span class="font-mono text-[11px] text-faint">{v.rank ? `#${v.rank}` : 'slang/rare'}</span>
								</div>
								{#if line}
									<div class="mt-1 flex items-center gap-2 text-xs text-muted">
										{#if line.timeSec !== null}
											<button type="button" class="shrink-0 font-mono text-accent-ink hover:underline" onclick={() => playLine(line)}>
												▶ {fmtTime(line.timeSec)}
											</button>
										{/if}
										<span class="truncate">{line.text}</span>
									</div>
								{/if}
							</div>

							<div class="flex shrink-0 items-center gap-1.5">
								{#if v.status === 'card'}
									<span class="rounded-full bg-ok/15 px-2.5 py-0.5 font-mono text-[11px] text-ok">in cards</span>
								{:else if v.status === 'queued'}
									<span class="rounded-full bg-accent-soft px-2.5 py-0.5 font-mono text-[11px] text-accent-ink">queued</span>
									<button type="button" class="btn h-7 px-2 text-xs" onclick={() => actWord(v.word, 'unqueue')} disabled={busyWord === v.word}>×</button>
								{:else if v.status === 'known'}
									<span class="rounded-full bg-sunken px-2.5 py-0.5 font-mono text-[11px] text-faint">known</span>
									<button type="button" class="btn h-7 px-2 text-xs" onclick={() => actWord(v.word, 'queue')} disabled={busyWord === v.word}>+ Queue</button>
								{:else}
									<button type="button" class="btn-primary h-7 px-2.5 text-xs" onclick={() => actWord(v.word, 'queue')} disabled={busyWord === v.word}>+ Queue</button>
									<button type="button" class="btn h-7 px-2 text-xs" onclick={() => actWord(v.word, 'know')} disabled={busyWord === v.word}>Know</button>
								{/if}
							</div>
						</li>
					{/each}
				</ul>
			{:else}
				<!-- Quiz me: szybkie odpytanie z nieznanych słówek tej piosenki -->
				{#if quizWord}
					{@const line = active.lines[quizWord.lineIndex]}
					<div class="space-y-4 rounded-xl border border-line bg-panel p-5">
						<div class="flex items-center justify-between font-mono text-xs text-faint">
							<span>{quizPool.length} word{quizPool.length === 1 ? '' : 's'} left in this song</span>
							<span>{quizWord.rank ? `#${quizWord.rank}` : 'slang/rare'}</span>
						</div>

						<div>
							<h3 class="text-3xl font-semibold tracking-tight">{quizWord.word}</h3>
							{#if quizWord.surface.toLowerCase() !== quizWord.word.toLowerCase()}
								<p class="mt-0.5 font-mono text-xs text-faint">in song: “{quizWord.surface}”</p>
							{/if}
						</div>

						{#if line}
							<div class="space-y-1 rounded-md border border-line-soft bg-sunken p-3">
								<div class="flex items-start justify-between gap-2">
									<p class="text-sm">{line.text}</p>
									{#if line.timeSec !== null}
										<button type="button" class="btn h-7 shrink-0 px-2 font-mono text-[11px]" onclick={() => playLine(line)}>
											▶ {fmtTime(line.timeSec)}
										</button>
									{/if}
								</div>
								{#if quizRevealed && line.translation}
									<p class="text-xs text-muted">{line.translation}</p>
								{/if}
							</div>
						{/if}

						{#if quizRevealed}
							<div class="rounded-md border border-accent-line bg-accent-soft/50 p-3">
								<p class="text-lg font-medium text-accent-ink">{quizWord.translation}</p>
								{#if quizWord.note}<p class="mt-0.5 font-mono text-xs text-muted">{quizWord.note}</p>{/if}
							</div>
							<div class="flex flex-wrap gap-2">
								<button type="button" class="btn-primary flex-1" onclick={() => actWord(quizWord.word, 'queue')} disabled={busyWord === quizWord.word}>
									+ Add to learning queue <Kbd k="1" />
								</button>
								<button type="button" class="btn flex-1" onclick={() => actWord(quizWord.word, 'know')} disabled={busyWord === quizWord.word}>
									Already know <Kbd k="2" />
								</button>
							</div>
						{:else}
							<div class="flex gap-2">
								<button type="button" class="btn-primary flex-1" onclick={() => (quizRevealed = true)}>
									Reveal meaning <Kbd k="Space" />
								</button>
								<button type="button" class="btn" onclick={() => { quizSkipped = [...quizSkipped, quizWord.word]; quizRevealed = false; }}>
									Skip
								</button>
							</div>
						{/if}
					</div>
				{:else}
					<div class="rounded-xl border border-line bg-panel p-6 text-center">
						<p class="font-medium">All words in this song have been reviewed!</p>
						<p class="mt-1 text-sm text-muted">
							{active.stats.coveragePct}% known · {active.stats.queuedCount} waiting in your learning queue.
						</p>
						<div class="mt-4 flex justify-center gap-2">
							<a href="/" class="btn-primary text-sm">Go learn them →</a>
							<button type="button" class="btn text-sm" onclick={() => (tab = 'lyrics')}>Back to lyrics</button>
						</div>
					</div>
				{/if}
			{/if}
		</section>
	{:else if loadingList}
		<div class="h-32 animate-pulse rounded-xl border border-line bg-panel"></div>
	{:else if songs.length}
		<!-- Lista zapisanych piosenek -->
		<ul class="grid gap-3 sm:grid-cols-2">
			{#each songs as song (song.id)}
				<li class="flex flex-col justify-between rounded-xl border border-line bg-panel p-3.5 transition-colors hover:border-accent/60">
					<button type="button" class="flex cursor-pointer items-start gap-3 text-left" onclick={() => openSong(song.id)}>
						<img src={song.thumbnailUrl} alt="" class="h-14 w-24 shrink-0 rounded-md border border-line object-cover" loading="lazy" />
						<div class="min-w-0 flex-1">
							<div class="flex items-center gap-1.5">
								<LangBadge lang={song.lang} label={false} />
								<span class="truncate text-xs text-faint">{song.artist}</span>
							</div>
							<p class="mt-0.5 line-clamp-2 font-medium leading-snug">{song.title}</p>
						</div>
					</button>
					<div class="mt-3 space-y-1.5">
						<div class="h-1.5 w-full overflow-hidden rounded-full bg-line">
							<div class="h-full rounded-full bg-ok" style="width:{song.stats.coveragePct}%"></div>
						</div>
						<div class="flex items-center justify-between font-mono text-[11px] text-faint">
							<span>{song.stats.coveragePct}% known · {song.stats.queuedCount} queued · {song.stats.newCount} new</span>
							<button type="button" class="hover:text-bad" onclick={() => removeSong(song.id)}>×</button>
						</div>
					</div>
				</li>
			{/each}
		</ul>
	{:else}
		<div class="rounded-xl border border-dashed border-line p-8 text-center text-sm text-muted">
			No songs yet. Paste a YouTube link above to break down your first track.
		</div>
	{/if}
</div>
