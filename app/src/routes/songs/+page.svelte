<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import {
		ApiError,
		api,
		errorMessage,
		type SongBackup,
		type SongDetail,
		type SongLine,
		type SongSummary,
		type SongVocabItem
	} from '#lib/state/api.js';
	import { LANG_FLAG } from '#lib/langs.js';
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
	let vocabSort = $state<'rare' | 'song' | 'common'>('rare');
	let busyWord = $state<string | null>(null);

	// opcjonalne zapasowe tłumaczenie w języku ojczystym (np. PL gdy uczysz się DE → EN)
	let backup = $state<SongBackup | null>(null);
	let loadingBackup = $state(false);
	let showBackupAll = $state(false);
	let peekedLines = $state<number[]>([]);
	let peekedWords = $state<string[]>([]);

	// stan quizu słownictwa dla wybranej piosenki
	let quizRevealed = $state(false);
	let quizSkipped = $state<string[]>([]);

	// odtwarzacz YouTube IFrame API: przewijanie, pauza/wznowienie, pętla na wers i pomijanie długich przerw bez tekstu
	let playerEl = $state<HTMLDivElement | null>(null);
	let ytPlayer: {
		seekTo: (sec: number, allowSeekAhead: boolean) => void;
		playVideo: () => void;
		pauseVideo: () => void;
		getCurrentTime: () => number;
		getPlayerState: () => number;
		destroy: () => void;
	} | null = null;
	let currentTime = $state(0);
	let isPlaying = $state(false);
	let loopLineIndex = $state<number | null>(null);
	let skipGaps = $state(typeof localStorage !== 'undefined' ? localStorage.getItem('ld-song-skip-gaps') !== '0' : true);
	let skipNotice = $state<string | null>(null);
	let lastSkipAt = 0;
	let skipNoticeTimer: ReturnType<typeof setTimeout> | null = null;
	let pollTimer: ReturnType<typeof setInterval> | null = null;

	function toggleSkipGaps() {
		skipGaps = !skipGaps;
		if (typeof localStorage !== 'undefined') localStorage.setItem('ld-song-skip-gaps', skipGaps ? '1' : '0');
	}

	function estimateLineEnd(line: SongLine, nextStart: number | null): number | null {
		if (line.timeSec === null) return null;
		if (line.endSec != null && line.endSec > line.timeSec) return line.endSec;
		const words = line.text.trim().split(/\s+/).filter(Boolean).length;
		const est = line.timeSec + Math.max(3.2, Math.min(7.5, words * 0.48));
		return nextStart !== null ? Math.min(nextStart, est) : est;
	}

	const backupLineByIdx = $derived(new Map((backup?.lines ?? []).map((l) => [l.index, l])));

	async function ensureBackup(): Promise<SongBackup | null> {
		if (!active?.backupLang) return null;
		if (backup && backup.lang === active.backupLang) return backup;
		if (loadingBackup) return null;
		loadingBackup = true;
		error = null;
		try {
			backup = await api<SongBackup>(`/v2/songs/${active.id}/backup`);
			return backup;
		} catch (e) {
			error = errorMessage(e);
			return null;
		} finally {
			loadingBackup = false;
		}
	}

	async function toggleBackupAll() {
		if (showBackupAll) {
			showBackupAll = false;
			return;
		}
		const b = await ensureBackup();
		if (b) showBackupAll = true;
	}

	async function peekLine(index: number) {
		if (peekedLines.includes(index)) {
			peekedLines = peekedLines.filter((i) => i !== index);
			return;
		}
		const b = await ensureBackup();
		if (b) peekedLines = [...peekedLines, index];
	}

	async function peekWord(word: string) {
		const k = word.toLowerCase();
		if (peekedWords.includes(k)) {
			peekedWords = peekedWords.filter((w) => w !== k);
			return;
		}
		const b = await ensureBackup();
		if (b) peekedWords = [...peekedWords, k];
	}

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

	// Rzadkie / nieznane wg modelu (pKnow) na górze, najczęstsze funkcyjne (ich/und/der) na dole — zero ukrywania słów
	function compareRarestFirst(a: SongVocabItem, b: SongVocabItem): number {
		const pa = a.pKnow ?? null;
		const pb = b.pKnow ?? null;
		if (pa !== null && pb !== null && pa !== pb) return pa - pb;
		return (b.rank ?? 999_999) - (a.rank ?? 999_999) || a.lineIndex - b.lineIndex;
	}

	const visibleVocab = $derived.by(() => {
		if (!active) return [];
		const list = vocabFilter === 'new' ? active.vocab.filter((v) => v.status === 'new' || v.status === 'queued') : active.vocab;
		const order: Record<SongVocabItem['status'], number> = { new: 0, queued: 1, card: 2, known: 3 };
		return [...list].sort((a, b) => {
			if (vocabSort === 'song') return a.lineIndex - b.lineIndex || a.word.localeCompare(b.word);
			if (order[a.status] !== order[b.status]) return order[a.status] - order[b.status];
			if (vocabSort === 'common') return (a.rank ?? 999_999) - (b.rank ?? 999_999);
			return compareRarestFirst(a, b);
		});
	});

	const quizPool = $derived.by(() => {
		if (!active) return [];
		const skipped = new Set(quizSkipped);
		return active.vocab.filter((v) => v.status === 'new' && !skipped.has(v.word)).sort(compareRarestFirst);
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
		backup = null;
		showBackupAll = false;
		peekedLines = [];
		peekedWords = [];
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
			backup = null;
			showBackupAll = false;
			peekedLines = [];
			peekedWords = [];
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
		isPlaying = false;
	}

	// Gdy worker Whisper w tle dopasowuje timestampy do audio YouTube, odświeżamy po cichu co 4s
	$effect(() => {
		const songId = active?.id;
		const pending = active?.syncStatus === 'pending';
		if (!songId || !pending) return;
		const timer = setInterval(async () => {
			try {
				const fresh = await api<SongDetail>(`/v2/songs/${songId}`);
				if (active?.id === songId && fresh.syncStatus !== 'pending') {
					active = fresh;
					songs = songs.map((s) => (s.id === fresh.id ? { ...s, syncStatus: fresh.syncStatus } : s));
				}
			} catch {
				// ignoruj chwilowy błąd sieci podczas odświeżania
			}
		}, 4_000);
		return () => clearInterval(timer);
	});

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
				playerVars: { rel: 0, modestbranding: 1, playsinline: 1 },
				events: {
					onStateChange: (ev: { data: number }) => {
						isPlaying = ev.data === 1;
					}
				}
			});
			pollTimer = setInterval(() => {
				if (!ytPlayer || typeof ytPlayer.getCurrentTime !== 'function') return;
				const t = ytPlayer.getCurrentTime() || 0;
				currentTime = t;
				const playingNow = typeof ytPlayer.getPlayerState === 'function' ? ytPlayer.getPlayerState() === 1 : isPlaying;
				isPlaying = playingNow;
				if (!active) return;

				// 1. pętla na wybrany wers
				if (loopLineIndex !== null) {
					const cur = active.lines[loopLineIndex];
					const next = active.lines.slice(loopLineIndex + 1).find((l) => l.timeSec !== null);
					const start = cur?.timeSec ?? null;
					const end = next?.timeSec ?? (start !== null ? start + 5 : null);
					if (start !== null && end !== null && t >= end - 0.1) {
						ytPlayer.seekTo(Math.max(0, start - 0.2), true);
					}
					return;
				}

				// 2. płynne pomijanie długich przerw instrumentalnych / scenek w teledysku (>6s bez śpiewu)
				if (skipGaps && playingNow && Date.now() - lastSkipAt > 2_000) {
					const timed = active.lines.filter((l) => l.timeSec !== null);
					if (!timed.length) return;
					const first = timed[0];
					if (first.timeSec! >= 8 && t < first.timeSec! - 4) {
						const skipped = Math.round(first.timeSec! - t);
						lastSkipAt = Date.now();
						ytPlayer.seekTo(Math.max(0, first.timeSec! - 0.5), true);
						showSkipBanner(`Skipped ${skipped}s intro → ${fmtTime(first.timeSec)}`);
						return;
					}
					let pos = -1;
					for (let i = 0; i < timed.length; i++) {
						if (timed[i].timeSec! <= t + 0.1) pos = i;
					}
					const cur = pos >= 0 ? timed[pos] : null;
					const next = pos >= 0 && pos + 1 < timed.length ? timed[pos + 1] : null;
					if (cur && next) {
						const curEnd = estimateLineEnd(cur, next.timeSec)!;
						const gapSec = next.timeSec! - curEnd;
						if (gapSec >= 6 && t >= curEnd + 0.7 && t < next.timeSec! - 2.0) {
							const skipped = Math.round(next.timeSec! - t);
							lastSkipAt = Date.now();
							ytPlayer.seekTo(Math.max(0, next.timeSec! - 0.5), true);
							showSkipBanner(`Skipped ${skipped}s break → ${fmtTime(next.timeSec)}`);
						}
					}
				}
			}, 250);
		});

		return () => {
			cancelled = true;
			destroyPlayer();
		};
	});

	function showSkipBanner(msg: string) {
		skipNotice = msg;
		if (skipNoticeTimer) clearTimeout(skipNoticeTimer);
		skipNoticeTimer = setTimeout(() => (skipNotice = null), 3_000);
	}

	function togglePlayback() {
		if (!ytPlayer) return;
		if (isPlaying) {
			ytPlayer.pauseVideo();
			isPlaying = false;
		} else {
			ytPlayer.playVideo();
			isPlaying = true;
		}
	}

	function playLine(line: SongLine | undefined, toggleLoop = false) {
		if (!line || line.timeSec === null || !ytPlayer) return;
		// kliknięcie w przycisk aktywnego, aktualnie granego wersu → pauza (żeby na spokojnie rozkminić wers)
		if (!toggleLoop && isPlaying && activeLineIndex === line.index && Math.abs(currentTime - line.timeSec) < 8) {
			ytPlayer.pauseVideo();
			isPlaying = false;
			return;
		}
		if (toggleLoop) {
			loopLineIndex = loopLineIndex === line.index ? null : line.index;
		} else if (loopLineIndex !== null && loopLineIndex !== line.index) {
			loopLineIndex = null;
		}
		ytPlayer.seekTo(Math.max(0, line.timeSec - 0.2), true);
		ytPlayer.playVideo();
		isPlaying = true;
	}

	function onKey(e: KeyboardEvent) {
		if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.metaKey || e.ctrlKey) return;
		// Spacja na zakładce Lyrics = pauza / wznowienie odtwarzania
		if (tab === 'lyrics' && active && ytPlayer && e.key === ' ') {
			e.preventDefault();
			togglePlayback();
			return;
		}
		if (tab !== 'quiz' || !quizWord || busyWord) return;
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
					<div class="ml-auto flex flex-wrap items-center gap-3">
						{#if active.backupLang}
							<button
								type="button"
								class="btn h-7 px-2 font-mono text-[11px] {showBackupAll ? 'border-accent bg-accent-soft text-accent-ink' : ''}"
								onclick={toggleBackupAll}
								disabled={loadingBackup}
								title="Show backup translations in your native language ({active.backupLang.toUpperCase()})"
							>
								{loadingBackup ? '…' : `${LANG_FLAG[active.backupLang]} +${active.backupLang.toUpperCase()}`}
							</button>
						{/if}
						<label class="flex items-center gap-1.5 text-xs text-muted">
							<input type="checkbox" bind:checked={showTranslations} />
							Translations
						</label>
					</div>
				{/if}
			</div>

			{#if tab === 'lyrics'}
				{#if active.syncStatus === 'pending'}
					<p class="flex items-center gap-2 rounded-lg border border-line bg-panel px-3 py-2 font-mono text-xs text-muted">
						<span class="inline-block h-2 w-2 animate-pulse rounded-full bg-accent"></span>
						Aligning lyrics automatically to YouTube audio…
					</p>
				{/if}

				<!-- Pasek sterowania odtwarzaniem (przyklejony podczas przewijania tekstu) -->
				<div class="sticky top-2 z-10 flex flex-wrap items-center gap-2 rounded-xl border border-line bg-panel/95 px-3 py-2 shadow-sm backdrop-blur">
					<button type="button" class="btn-primary h-7 px-3 text-xs" onclick={togglePlayback}>
						{isPlaying ? '⏸ Pause' : '▶ Play'} <Kbd k="Space" />
					</button>
					<button
						type="button"
						class="btn h-7 px-2.5 text-xs {skipGaps ? 'border-accent bg-accent-soft text-accent-ink' : 'text-muted'}"
						onclick={toggleSkipGaps}
						title="Automatically jump over long instrumental breaks or music-video skits (>6s without lyrics)"
					>
						⏭ Skip breaks {skipGaps ? 'on' : 'off'}
					</button>
					<span class="font-mono text-[11px] text-faint">{fmtTime(currentTime)}</span>
					{#if skipNotice}
						<span class="rounded bg-accent-soft px-2 py-0.5 font-mono text-[11px] text-accent-ink">{skipNotice}</span>
					{/if}
					{#if loopLineIndex !== null}
						<button type="button" class="ml-auto font-mono text-[11px] text-accent-ink underline" onclick={() => (loopLineIndex = null)}>
							stop loop
						</button>
					{/if}
				</div>

				<ul class="divide-y divide-line-soft rounded-xl border border-line bg-panel">
					{#each active.lines as line (line.index)}
						{@const isCurrent = line.index === activeLineIndex}
						{@const isLooped = line.index === loopLineIndex}
						{@const showLineBackup = showBackupAll || peekedLines.includes(line.index)}
						{@const lineBackup = backupLineByIdx.get(line.index)}
						<li class="flex items-start gap-2.5 px-3 py-2.5 transition-colors {isCurrent ? 'bg-accent-soft/60' : ''}">
							{#if line.timeSec !== null}
								<button
									type="button"
									class="mt-0.5 shrink-0 cursor-pointer rounded border bg-sunken px-1.5 py-0.5 font-mono text-[11px] hover:border-accent hover:text-ink {isCurrent && isPlaying ? 'border-accent text-accent-ink' : 'border-line text-muted'}"
									title={isCurrent && isPlaying ? 'Pause' : `Jump to ${fmtTime(line.timeSec)}`}
									onclick={() => playLine(line)}
								>
									{isCurrent && isPlaying ? '⏸' : '▶'} {fmtTime(line.timeSec)}
								</button>
							{/if}
							<div class="min-w-0 flex-1">
								<p class="text-[15px] leading-snug {isCurrent ? 'font-medium text-ink' : ''}">{line.text}</p>
								{#if showTranslations && line.translation}
									<p class="mt-0.5 text-sm text-muted">{line.translation}</p>
								{/if}
								{#if showLineBackup && lineBackup?.translation}
									<p class="mt-0.5 text-xs text-faint">
										<span class="mr-1 font-mono text-[10px] uppercase">{active.backupLang}</span>{lineBackup.translation}
									</p>
								{/if}
								{#if showTranslations && line.note}
									<p class="mt-0.5 font-mono text-[11px] text-accent-ink">↳ {line.note}</p>
								{/if}
							</div>
							<div class="flex shrink-0 items-center gap-1">
								{#if active.backupLang && !showBackupAll}
									<button
										type="button"
										class="cursor-pointer rounded px-1.5 py-0.5 font-mono text-[10px] {peekedLines.includes(line.index) ? 'bg-accent-soft text-accent-ink' : 'text-faint hover:text-ink'}"
										title="Peek {active.backupLang.toUpperCase()} translation for this line"
										onclick={() => peekLine(line.index)}
										disabled={loadingBackup}
									>
										{active.backupLang.toUpperCase()}
									</button>
								{/if}
								{#if line.timeSec !== null}
									<button
										type="button"
										class="cursor-pointer rounded px-1.5 py-0.5 font-mono text-[11px] {isLooped ? 'bg-accent text-white' : 'text-faint hover:text-ink'}"
										title="Loop this line"
										onclick={() => playLine(line, true)}
									>
										↻
									</button>
								{/if}
							</div>
						</li>
					{/each}
				</ul>
			{:else if tab === 'vocab'}
				<div class="flex flex-wrap items-center gap-2 text-xs">
					<button type="button" class="btn h-7 px-2.5 text-xs {vocabFilter === 'new' ? 'border-accent bg-accent-soft' : ''}" onclick={() => (vocabFilter = 'new')}>
						To review ({active.stats.newCount + active.stats.queuedCount})
					</button>
					<button type="button" class="btn h-7 px-2.5 text-xs {vocabFilter === 'all' ? 'border-accent bg-accent-soft' : ''}" onclick={() => (vocabFilter = 'all')}>
						All ({active.vocab.length})
					</button>
					<div class="ml-auto flex items-center gap-1">
						<span class="font-mono text-[11px] text-faint">Sort:</span>
						<button type="button" class="btn h-7 px-2 text-xs {vocabSort === 'rare' ? 'border-accent bg-accent-soft' : ''}" onclick={() => (vocabSort = 'rare')}>
							Rarest
						</button>
						<button type="button" class="btn h-7 px-2 text-xs {vocabSort === 'song' ? 'border-accent bg-accent-soft' : ''}" onclick={() => (vocabSort = 'song')}>
							In song
						</button>
						<button type="button" class="btn h-7 px-2 text-xs {vocabSort === 'common' ? 'border-accent bg-accent-soft' : ''}" onclick={() => (vocabSort = 'common')}>
							Common
						</button>
					</div>
				</div>

				<ul class="divide-y divide-line-soft rounded-xl border border-line bg-panel">
					{#each visibleVocab as v (v.word)}
						{@const line = active.lines[v.lineIndex]}
						{@const wordBackup = backup?.vocab[v.word.toLowerCase()]}
						{@const showWordBackup = showBackupAll || peekedWords.includes(v.word.toLowerCase())}
						<li class="flex flex-wrap items-start gap-3 px-3.5 py-2.5">
							<div class="min-w-0 flex-1">
								<div class="flex flex-wrap items-baseline gap-2">
									<span class="text-base font-medium">{v.word}</span>
									{#if v.surface.toLowerCase() !== v.word.toLowerCase()}
										<span class="font-mono text-xs text-faint">({v.surface})</span>
									{/if}
									<span class="text-sm text-accent-ink">{v.translation}</span>
									{#if showWordBackup && wordBackup}
										<span class="text-xs text-faint">· {active.backupLang?.toUpperCase()}: {wordBackup}</span>
									{:else if active.backupLang}
										<button
											type="button"
											class="cursor-pointer rounded px-1 py-0.5 font-mono text-[10px] text-faint hover:bg-sunken hover:text-ink"
											onclick={() => peekWord(v.word)}
											disabled={loadingBackup}
											title="Show {active.backupLang.toUpperCase()} backup translation"
										>
											{active.backupLang.toUpperCase()}
										</button>
									{/if}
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
							{@const qBackup = backup?.vocab[quizWord.word.toLowerCase()]}
							{@const qShowBackup = showBackupAll || peekedWords.includes(quizWord.word.toLowerCase())}
							<div class="rounded-md border border-accent-line bg-accent-soft/50 p-3">
								<div class="flex items-baseline justify-between gap-2">
									<p class="text-lg font-medium text-accent-ink">{quizWord.translation}</p>
									{#if active.backupLang && !qShowBackup}
										<button
											type="button"
											class="btn h-6 px-1.5 font-mono text-[10px]"
											onclick={() => peekWord(quizWord.word)}
											disabled={loadingBackup}
										>
											{LANG_FLAG[active.backupLang]} {active.backupLang.toUpperCase()}
										</button>
									{/if}
								</div>
								{#if qShowBackup && qBackup}
									<p class="mt-0.5 text-sm text-muted">{LANG_FLAG[active.backupLang!]} {qBackup}</p>
								{/if}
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
