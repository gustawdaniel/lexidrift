<script lang="ts">
	import { onMount } from 'svelte';
	import { api, errorMessage, type QueueItem, type QueueResponse } from '#lib/state/api.js';
	import { session } from '#lib/state/session.svelte.js';
	import { learn } from '#lib/state/learn.svelte.js';
	import { LANG_FLAG, LANG_NAME, LANGS, type Lang } from '#lib/langs.js';
	import LangBadge from './LangBadge.svelte';

	// Kolejka słówek z czytania (Readest + dodawanie ręczne): wchodzą przed doborem z modelu w ramach dziennego limitu.
	let items = $state<QueueItem[]>([]);
	let readestConfigured = $state(false);
	let readestConnected = $state(false);
	let loading = $state(true);
	let busy = $state(false);
	let note = $state<{ ok: boolean; text: string } | null>(null);

	let word = $state('');
	let lang = $state<Lang>('en');

	$effect(() => {
		const langs = session.me?.learningLanguages;
		if (langs?.length && !langs.includes(lang)) lang = langs[0];
	});

	async function load() {
		loading = true;
		try {
			const res = await api<QueueResponse>('/v2/queue');
			items = res.items;
			readestConfigured = res.readestConfigured;
			readestConnected = res.readestConnected;
		} catch (e) {
			note = { ok: false, text: errorMessage(e) };
		} finally {
			loading = false;
		}
	}

	async function syncNow() {
		busy = true;
		note = null;
		try {
			const res = await api<{ connected: boolean; added: number; dismissed: number; totalPending: number }>('/v2/queue/sync', { method: 'POST' });
			readestConnected = res.connected;
			await load();
			if (res.added > 0 || res.dismissed > 0) learn.reset();
			note = res.connected
				? { ok: true, text: `Synced from Readest (${res.added} added, ${res.totalPending} waiting).` }
				: { ok: false, text: 'No matching account on readest.lexidrift.com for your email yet.' };
		} catch (e) {
			note = { ok: false, text: errorMessage(e) };
		} finally {
			busy = false;
		}
	}

	async function addWord(e: SubmitEvent) {
		e.preventDefault();
		const clean = word.trim();
		if (!clean || busy) return;
		busy = true;
		note = null;
		try {
			await api<QueueItem>('/v2/queue', { method: 'POST', body: { lang, word: clean } });
			word = '';
			await load();
			learn.reset();
			note = { ok: true, text: `Added "${clean}" to your learning queue.` };
		} catch (err) {
			note = { ok: false, text: errorMessage(err) };
		} finally {
			busy = false;
		}
	}

	async function remove(id: string) {
		if (busy) return;
		busy = true;
		note = null;
		try {
			await api(`/v2/queue/${id}`, { method: 'DELETE' });
			items = items.filter((i) => i.id !== id);
			learn.reset();
		} catch (e) {
			note = { ok: false, text: errorMessage(e) };
		} finally {
			busy = false;
		}
	}

	onMount(() => void load());
</script>

<div class="space-y-3">
	<div class="flex flex-wrap items-center justify-between gap-2">
		<div>
			<p class="label-caps">Reading queue{items.length ? ` · ${items.length} waiting` : ''}</p>
			<p class="mt-1 text-xs text-faint">
				Words marked <span class="font-medium text-muted">learning</span> on
				<a href="https://readest.lexidrift.com" target="_blank" rel="noreferrer" class="underline hover:text-ink">readest.lexidrift.com</a>
				(same email) enter your sessions first, within your daily new-word limit.
			</p>
		</div>
		{#if readestConfigured}
			<button type="button" class="btn text-xs" onclick={syncNow} disabled={busy || loading}>
				{busy ? 'Syncing…' : 'Sync from Readest'}
			</button>
		{/if}
	</div>

	<form class="flex flex-wrap gap-2" onsubmit={addWord}>
		<select class="field w-28 text-sm" bind:value={lang} aria-label="Language">
			{#each session.me?.learningLanguages?.length ? session.me.learningLanguages : LANGS as l (l)}
				<option value={l}>{LANG_FLAG[l]} {LANG_NAME[l]}</option>
			{/each}
		</select>
		<input type="text" class="field min-w-0 flex-1 text-sm" placeholder="Add a word manually…" bind:value={word} disabled={busy} />
		<button type="submit" class="btn text-sm" disabled={busy || !word.trim()}>Add</button>
	</form>

	{#if note}
		<p class="text-xs {note.ok ? 'text-ok' : 'text-bad'}">{note.text}</p>
	{/if}

	{#if loading}
		<div class="h-12 animate-pulse rounded-md bg-sunken"></div>
	{:else if items.length}
		<ul class="divide-y divide-line-soft rounded-lg border border-line bg-panel">
			{#each items as item (item.id)}
				<li class="flex items-start gap-2.5 px-3 py-2 text-sm">
					<LangBadge lang={item.lang} label={false} />
					<div class="min-w-0 flex-1">
						<div class="flex flex-wrap items-baseline gap-2">
							<span class="font-medium">{item.word}</span>
							{#if item.bookTitle}
								<span class="font-mono text-[11px] text-faint">{item.bookTitle}</span>
							{:else if item.source === 'readest'}
								<span class="font-mono text-[11px] text-faint">Readest</span>
							{/if}
						</div>
						{#if item.contextSentence}
							<p class="mt-0.5 line-clamp-2 text-xs text-muted">{item.contextSentence}</p>
						{/if}
					</div>
					<button
						type="button"
						class="shrink-0 cursor-pointer px-1.5 py-0.5 text-xs text-faint hover:text-bad"
						title="Remove from queue"
						onclick={() => remove(item.id)}
						disabled={busy}
					>
						×
					</button>
				</li>
			{/each}
		</ul>
	{:else}
		<p class="text-xs text-faint">
			{#if readestConfigured && readestConnected}
				Connected to Readest — no words waiting right now.
			{:else}
				Queue is empty.
			{/if}
		</p>
	{/if}
</div>
