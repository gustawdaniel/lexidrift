<script lang="ts">
	import { onMount } from 'svelte';
	import { api, errorMessage, type ListenTrack } from '#lib/state/api.js';
	import LangBadge from '#lib/ui/LangBadge.svelte';
	import type { Lang } from '#lib/langs.js';

	// Listen: gotowe miksy audio MP3 generowane automatycznie w tle na serwerze (S3 + MongoDB).
	// Odtwarzacz oparty o natywne <audio> (działa na wygaszonym ekranie, w słuchawkach BT i w aucie).
	let tracks = $state<ListenTrack[]>([]);
	let loading = $state(true);
	let error = $state<string | null>(null);
	let activeId = $state<string | null>(null);

	// opcjonalny generator dodatkowego miksu (zwinięty domyślnie, kolejkuje render w tle)
	let newOpen = $state(false);
	let newCount = $state(12);
	let newBpm = $state(128);
	let creating = $state(false);

	// stan natywnego odtwarzacza <audio>
	const RATES = [0.9, 1, 1.15, 1.25, 1.35, 1.5] as const;
	let audioEl = $state<HTMLAudioElement | null>(null);
	let playing = $state(false);
	let position = $state(0);
	let duration = $state(0);
	let rate = $state<number>(
		typeof localStorage !== 'undefined' ? Number(localStorage.getItem('ld-listen-rate')) || 1.15 : 1.15
	);

	const active = $derived(tracks.find((t) => t.id === activeId && t.status === 'ready') ?? null);
	const hasPending = $derived(tracks.some((t) => t.status === 'pending' || t.status === 'rendering'));

	const currentEntry = $derived.by(() => {
		if (!active) return null;
		return active.timeline.find((e) => position >= e.start && position < e.end) ?? null;
	});

	const phase = $derived(
		!currentEntry ? 'idle' : position < currentEntry.recallFrom ? 'word' : position < currentEntry.revealAt ? 'recall' : 'answer'
	);

	const fmt = (s: number) => {
		if (!Number.isFinite(s) || s < 0) return '0:00';
		return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
	};

	function fmtSpent(sec: number): string {
		if (sec >= 60) return `${(sec / 60).toFixed(1)}m spent`;
		if (sec > 0) return `${sec}s spent`;
		return '';
	}

	function fmtDate(iso: string): string {
		const d = new Date(iso);
		return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
	}

	async function loadTracks(silent = false) {
		if (!silent) loading = true;
		try {
			const res = await api<{ tracks: ListenTrack[] }>('/v2/listen/tracks');
			tracks = res.tracks;
			// automatycznie wybierz najnowszy gotowy miks, żeby od razu móc kliknąć Play
			if (!activeId || !tracks.some((t) => t.id === activeId && t.status === 'ready')) {
				const firstReady = tracks.find((t) => t.status === 'ready');
				if (firstReady) {
					activeId = firstReady.id;
					duration = firstReady.durationSec;
				}
			}
		} catch (e) {
			if (!silent) error = errorMessage(e);
		} finally {
			if (!silent) loading = false;
		}
	}

	// Gdy którykolwiek miks renderuje się w tle, odświeżamy po cichu co 3s
	$effect(() => {
		if (!hasPending) return;
		const timer = setInterval(() => void loadTracks(true), 3_000);
		return () => clearInterval(timer);
	});

	// Synchronizacja tempa i MediaSession (sterowanie z ekranu blokady / słuchawek)
	$effect(() => {
		if (audioEl) audioEl.playbackRate = rate;
	});

	$effect(() => {
		const track = active;
		if (!track || typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
		navigator.mediaSession.metadata = new MediaMetadata({
			title: track.title,
			artist: `LexiDrift · ${track.langs.map((l) => l.toUpperCase()).join(' / ')}`,
			album: `${track.wordCount} hard words · ${track.bpm} BPM`
		});
		navigator.mediaSession.setActionHandler('play', () => void audioEl?.play());
		navigator.mediaSession.setActionHandler('pause', () => audioEl?.pause());
		navigator.mediaSession.setActionHandler('seekbackward', () => seekBy(-15));
		navigator.mediaSession.setActionHandler('seekforward', () => seekBy(15));
	});

	function selectTrack(track: ListenTrack, autoplay = false) {
		if (track.status !== 'ready' || !track.audioUrl) return;
		const same = activeId === track.id;
		activeId = track.id;
		if (!same) {
			position = 0;
			duration = track.durationSec;
		}
		if (autoplay) {
			queueMicrotask(() => {
				if (!audioEl) return;
				if (!same) audioEl.currentTime = 0;
				void audioEl.play();
			});
		}
	}

	function togglePlay() {
		if (!audioEl || !active) return;
		if (audioEl.paused) {
			void audioEl.play();
		} else {
			audioEl.pause();
		}
	}

	function seekTo(sec: number, autoplay = false) {
		if (!audioEl) return;
		const target = Math.max(0, Math.min(duration || active?.durationSec || 0, sec));
		audioEl.currentTime = target;
		position = target;
		if (autoplay && audioEl.paused) void audioEl.play();
	}

	function seekBy(delta: number) {
		seekTo(position + delta);
	}

	function setRate(next: number) {
		rate = next;
		if (audioEl) audioEl.playbackRate = next;
		if (typeof localStorage !== 'undefined') localStorage.setItem('ld-listen-rate', String(next));
	}

	async function createMix(e: SubmitEvent) {
		e.preventDefault();
		if (creating) return;
		creating = true;
		error = null;
		try {
			const created = await api<ListenTrack>('/v2/listen/tracks', {
				method: 'POST',
				body: { count: newCount, bpm: newBpm }
			});
			tracks = [created, ...tracks];
			newOpen = false;
		} catch (e) {
			error = errorMessage(e);
		} finally {
			creating = false;
		}
	}

	async function removeTrack(id: string) {
		error = null;
		try {
			await api(`/v2/listen/tracks/${id}`, { method: 'DELETE' });
			if (activeId === id) {
				audioEl?.pause();
				activeId = null;
				position = 0;
			}
			tracks = tracks.filter((t) => t.id !== id);
			if (!activeId) {
				const next = tracks.find((t) => t.status === 'ready');
				if (next) activeId = next.id;
			}
		} catch (e) {
			error = errorMessage(e);
		}
	}

	onMount(() => void loadTracks());
</script>

<svelte:head><title>Listen · lexidrift</title></svelte:head>

<div class="space-y-5">
	<header class="flex flex-wrap items-start justify-between gap-3">
		<div>
			<h1 class="text-xl font-semibold">Listen</h1>
			<p class="mt-0.5 text-sm text-muted">
				Daily audio drills built automatically in the background from your hardest, most time-consuming words across all languages — saved as MP3 so you just press Play.
			</p>
		</div>
		<button type="button" class="btn shrink-0 text-xs" onclick={() => (newOpen = !newOpen)}>
			{newOpen ? 'Close' : '+ New mix'}
		</button>
	</header>

	{#if newOpen}
		<form class="space-y-3 rounded-xl border border-line bg-panel p-4" onsubmit={createMix}>
			<div class="grid gap-4 sm:grid-cols-2">
				<label class="text-sm">
					<span class="label-caps mb-1 block">words · {newCount}</span>
					<input type="range" min="6" max="24" step="2" bind:value={newCount} disabled={creating} class="w-full" />
				</label>
				<label class="text-sm">
					<span class="label-caps mb-1 block">tempo · {newBpm} bpm</span>
					<input type="range" min="116" max="140" step="2" bind:value={newBpm} disabled={creating} class="w-full" />
				</label>
			</div>
			<div class="flex flex-wrap items-center gap-2">
				<button type="submit" class="btn-primary text-xs" disabled={creating}>
					{creating ? 'Queueing…' : 'Generate in background'}
				</button>
				<span class="font-mono text-[11px] text-faint">Mixes all learning languages · renders on the server, you can close this tab.</span>
			</div>
		</form>
	{/if}

	{#if error}
		<p class="rounded-md border border-bad/40 bg-bad-soft px-3 py-2 text-sm text-bad">{error}</p>
	{/if}

	{#if hasPending}
		<div class="flex items-center gap-2.5 rounded-xl border border-accent-line bg-accent-soft/40 px-3.5 py-2.5 text-xs text-accent-ink">
			<span class="inline-block h-2 w-2 shrink-0 animate-pulse rounded-full bg-accent"></span>
			<span>Building a fresh mix in the background… You don't need to wait here — it will appear ready to play automatically.</span>
		</div>
	{/if}

	{#if loading}
		<div class="h-56 animate-pulse rounded-xl border border-line bg-panel"></div>
	{:else if active && active.audioUrl}
		<!-- Natywny odtwarzacz MP3 (działa z wygaszonym ekranem / Bluetooth) -->
		<audio
			bind:this={audioEl}
			src={active.audioUrl}
			preload="metadata"
			onplay={() => {
				playing = true;
				if (audioEl) audioEl.playbackRate = rate;
			}}
			onpause={() => (playing = false)}
			onended={() => (playing = false)}
			ontimeupdate={() => (position = audioEl?.currentTime ?? 0)}
			onloadedmetadata={() => {
				if (audioEl) {
					audioEl.playbackRate = rate;
					if (Number.isFinite(audioEl.duration)) duration = audioEl.duration;
				}
			}}
		></audio>

		<!-- Aktywny kawałek + Now Playing -->
		<section class="overflow-hidden rounded-xl border border-line bg-panel">
			<div class="flex min-h-52 flex-col items-center justify-center px-6 py-7 text-center">
				{#if currentEntry}
					{@const it = currentEntry.item}
					<div class="flex items-center gap-2">
						<LangBadge lang={it.wordLang as Lang} />
						{#if it.lapses > 0 || it.timeSpentSec > 0}
							<span class="font-mono text-[11px] text-faint">
								{[it.lapses > 0 ? `${it.lapses} lapses` : '', fmtSpent(it.timeSpentSec)].filter(Boolean).join(' · ')}
							</span>
						{/if}
					</div>
					<p class="mt-3 text-4xl font-semibold tracking-tight sm:text-5xl">{it.word}</p>

					{#if phase === 'recall'}
						<p class="mt-4 animate-pulse font-mono text-2xl text-faint">?</p>
					{:else if phase === 'answer'}
						<p class="mt-4 max-w-xl text-xl font-medium text-accent-ink sm:text-2xl">{it.translation}</p>
						{#if !it.mono && it.definition && it.definition.toLowerCase() !== it.translation.toLowerCase()}
							<p class="mt-1 max-w-xl text-sm text-muted">{it.definition}</p>
						{/if}
						{#if it.sentence}
							<p class="mt-3 max-w-xl text-sm text-ink">{it.sentence}</p>
						{/if}
						{#if it.sentenceTranslation}
							<p class="mt-0.5 max-w-xl text-xs text-faint">{it.sentenceTranslation}</p>
						{/if}
					{/if}
				{:else}
					<div class="flex flex-wrap items-center justify-center gap-1.5">
						{#each active.langs as lang (lang)}
							<LangBadge {lang} />
						{/each}
					</div>
					<p class="mt-2.5 text-lg font-semibold">{active.title}</p>
					<p class="mt-1 font-mono text-xs text-faint">
						{active.wordCount} hardest words · {fmt(duration || active.durationSec)} · {active.bpm} BPM
					</p>
				{/if}
			</div>

			<!-- Pasek transportu -->
			<div class="space-y-3 border-t border-line-soft bg-sunken/50 px-4 py-3.5">
				<div class="flex items-center gap-2.5">
					<span class="w-10 font-mono text-[11px] text-faint">{fmt(position)}</span>
					<input
						type="range"
						min="0"
						max={duration || active.durationSec || 1}
						step="0.2"
						value={position}
						class="min-w-0 flex-1"
						oninput={(e) => seekTo(Number(e.currentTarget.value))}
					/>
					<span class="w-10 text-right font-mono text-[11px] text-faint">{fmt(duration || active.durationSec)}</span>
				</div>

				<div class="flex flex-wrap items-center gap-2">
					<button type="button" class="btn-primary min-w-24 text-sm" onclick={togglePlay}>
						{playing ? '⏸ Pause' : '▶ Play'}
					</button>
					<button type="button" class="btn px-2.5 font-mono text-xs" onclick={() => seekBy(-15)}>-15s</button>
					<button type="button" class="btn px-2.5 font-mono text-xs" onclick={() => seekBy(15)}>+15s</button>
					<div class="flex items-center gap-0.5 rounded-lg border border-line bg-panel p-0.5" role="group" aria-label="Playback speed">
						{#each RATES as r (r)}
							<button
								type="button"
								class="cursor-pointer rounded px-1.5 py-0.5 font-mono text-[11px] transition-colors {rate === r ? 'bg-accent text-white' : 'text-muted hover:text-ink'}"
								onclick={() => setRate(r)}
							>
								{r}×
							</button>
						{/each}
					</div>
					<a
						href={active.audioUrl}
						download={`lexidrift-${active.dayKey ?? active.id}.mp3`}
						target="_blank"
						rel="noopener"
						class="btn ml-auto text-xs"
					>
						↓ MP3
					</a>
				</div>
			</div>
		</section>

		<!-- Lista słówek w aktywnym miksie (kliknięcie przewija) -->
		<section class="rounded-xl border border-line bg-panel p-4">
			<div class="mb-2 flex items-baseline justify-between">
				<p class="label-caps">Words in this mix ({active.timeline.length})</p>
				<span class="font-mono text-[11px] text-faint">tap any word to jump</span>
			</div>
			<ol class="divide-y divide-line-soft">
				{#each active.timeline as e (e.index)}
					{@const isCurrent = currentEntry?.index === e.index}
					<li>
						<button
							type="button"
							class="flex w-full cursor-pointer items-start gap-2.5 py-2 text-left transition-colors hover:text-accent-ink {isCurrent ? 'text-accent-ink' : ''}"
							onclick={() => seekTo(e.start, true)}
						>
							<span class="mt-0.5 w-10 shrink-0 font-mono text-[11px] text-faint">{fmt(e.start)}</span>
							<LangBadge lang={e.item.wordLang as Lang} label={false} />
							<div class="min-w-0 flex-1">
								<div class="flex flex-wrap items-baseline gap-x-2">
									<span class="text-sm font-medium">{e.item.word}</span>
									<span class="truncate text-xs text-muted">{e.item.translation}</span>
								</div>
								{#if e.item.sentence}
									<p class="truncate text-[11px] text-faint">{e.item.sentence}</p>
								{/if}
							</div>
							{#if e.item.lapses > 0 || e.item.timeSpentSec > 0}
								<span class="shrink-0 font-mono text-[10px] text-faint">
									{e.item.lapses > 0 ? `${e.item.lapses}×` : ''}{e.item.lapses > 0 && e.item.timeSpentSec > 0 ? ' · ' : ''}{e.item.timeSpentSec > 0 ? `${e.item.timeSpentSec}s` : ''}
								</span>
							{/if}
						</button>
					</li>
				{/each}
			</ol>
		</section>
	{:else if !hasPending}
		<div class="rounded-xl border border-dashed border-line p-8 text-center text-sm text-muted">
			<p class="font-medium text-ink">No saved mixes yet</p>
			<p class="mt-1">Finish a few cards in Learn — LexiDrift will automatically generate your daily audio drill in the background.</p>
			<a href="/" class="btn-primary mt-4 inline-block text-xs">Go to Learn →</a>
		</div>
	{/if}

	<!-- Zapisana biblioteka wszystkich miksów -->
	{#if tracks.length}
		<section class="space-y-2">
			<p class="label-caps">Saved mixes ({tracks.length})</p>
			<ul class="divide-y divide-line-soft rounded-xl border border-line bg-panel">
				{#each tracks as track (track.id)}
					{@const isSelected = track.id === activeId}
					<li class="flex flex-wrap items-center gap-3 px-3.5 py-3 {isSelected ? 'bg-accent-soft/35' : ''}">
						{#if track.status === 'ready'}
							<button
								type="button"
								class="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full border border-line bg-sunken text-xs hover:border-accent hover:text-accent-ink {isSelected && playing ? 'border-accent bg-accent text-white' : ''}"
								onclick={() => (isSelected ? togglePlay() : selectTrack(track, true))}
								title={isSelected && playing ? 'Pause' : 'Play'}
							>
								{isSelected && playing ? '⏸' : '▶'}
							</button>
						{:else if track.status === 'failed'}
							<span class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-bad-soft font-mono text-xs text-bad">!</span>
						{:else}
							<span class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent-soft">
								<span class="h-2.5 w-2.5 animate-pulse rounded-full bg-accent"></span>
							</span>
						{/if}

						<button
							type="button"
							class="min-w-0 flex-1 text-left {track.status === 'ready' ? 'cursor-pointer' : 'cursor-default'}"
							onclick={() => track.status === 'ready' && selectTrack(track, false)}
						>
							<div class="flex flex-wrap items-center gap-1.5">
								<span class="font-medium text-sm">{track.title}</span>
								{#each track.langs as lang (lang)}
									<LangBadge {lang} label={false} />
								{/each}
							</div>
							<p class="mt-0.5 font-mono text-[11px] text-faint">
								{#if track.status === 'ready'}
									{track.wordCount} words · {fmt(track.durationSec)} · {track.bpm} BPM · {fmtDate(track.createdAt)}
								{:else if track.status === 'failed'}
									<span class="text-bad">{track.error || 'Failed to render'}</span>
								{:else}
									Rendering in background…
								{/if}
							</p>
						</button>

						<div class="flex shrink-0 items-center gap-1.5">
							{#if track.status === 'ready' && track.audioUrl}
								<a
									href={track.audioUrl}
									download={`lexidrift-${track.dayKey ?? track.id}.mp3`}
									target="_blank"
									rel="noopener"
									class="btn h-7 px-2 font-mono text-[11px]"
								>
									MP3
								</a>
							{/if}
							<button
								type="button"
								class="px-1.5 py-1 text-xs text-faint hover:text-bad"
								onclick={() => removeTrack(track.id)}
								title="Delete mix"
							>
								×
							</button>
						</div>
					</li>
				{/each}
			</ul>
		</section>
	{/if}
</div>
