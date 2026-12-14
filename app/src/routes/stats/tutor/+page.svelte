<script lang="ts">
	import { onMount } from 'svelte';
	import {
		API_URL,
		api,
		errorMessage,
		type ApiTokenItem,
		type CreatedApiToken,
		type TutorPromptResponse
	} from '#lib/state/api.js';
	import { session } from '#lib/state/session.svelte.js';
	import { LANG_FLAG, LANG_NAME, type Lang } from '#lib/langs.js';

	// Wsad do zewnętrznego LLM (ChatGPT / Claude w przeglądarce) + konfiguracja serwera MCP (`POST /mcp`).
	let selectedLangs = $state<Lang[]>([]); // puste = wszystkie uczone języki
	let focus = $state<'grammar' | 'vocab' | 'full'>('grammar');
	let promptLang = $state<'pl' | 'en'>(session.me?.nativeLanguage === 'pl' ? 'pl' : 'en');
	let days = $state<14 | 30 | 90>(30);

	let loading = $state(true);
	let data = $state<TutorPromptResponse | null>(null);
	let error = $state<string | null>(null);
	let copied = $state(false);
	let copyTimer: ReturnType<typeof setTimeout> | null = null;

	// Osobiste tokeny MCP
	let tokens = $state<ApiTokenItem[]>([]);
	let tokenName = $state('Claude / ChatGPT MCP');
	let creatingToken = $state(false);
	let justCreated = $state<CreatedApiToken | null>(null);
	let copiedMcp = $state(false);

	const availableLangs = $derived<Lang[]>(
		data?.diagnostic.learningLanguages ?? session.me?.learningLanguages ?? ['de', 'en', 'ru', 'es']
	);

	const mcpEndpoint = `${API_URL.replace(/\/+$/, '')}/mcp`;

	const mcpConfigSnippet = $derived(
		JSON.stringify(
			{
				mcpServers: {
					lexidrift: {
						url: mcpEndpoint,
						headers: {
							Authorization: `Bearer ${justCreated?.token ?? '<YOUR_LEXIDRIFT_TOKEN>'}`
						}
					}
				}
			},
			null,
			2
		)
	);

	let promptLangInitialized = false;
	$effect(() => {
		if (!promptLangInitialized && session.me?.nativeLanguage) {
			promptLangInitialized = true;
			promptLang = session.me.nativeLanguage === 'pl' ? 'pl' : 'en';
		}
	});

	async function loadPrompt() {
		loading = true;
		error = null;
		try {
			const params = new URLSearchParams({
				focus,
				promptLang,
				days: String(days)
			});
			if (selectedLangs.length) params.set('langs', selectedLangs.join(','));
			data = await api<TutorPromptResponse>(`/v2/tutor/prompt?${params.toString()}`);
		} catch (e) {
			error = errorMessage(e);
		} finally {
			loading = false;
		}
	}

	async function loadTokens() {
		try {
			const res = await api<{ tokens: ApiTokenItem[] }>('/v2/tokens');
			tokens = res.tokens;
		} catch {
			// ignoruj chwilowy błąd
		}
	}

	function toggleLang(lang: Lang) {
		selectedLangs = selectedLangs.includes(lang)
			? selectedLangs.filter((l) => l !== lang)
			: [...selectedLangs, lang];
		void loadPrompt();
	}

	function selectAllLangs() {
		selectedLangs = [];
		void loadPrompt();
	}

	async function copyPrompt(): Promise<boolean> {
		if (!data?.prompt) return false;
		try {
			await navigator.clipboard.writeText(data.prompt);
			copied = true;
			if (copyTimer) clearTimeout(copyTimer);
			copyTimer = setTimeout(() => (copied = false), 2500);
			return true;
		} catch {
			return false;
		}
	}

	async function openIn(target: 'chatgpt' | 'claude') {
		if (!data?.prompt) return;
		await copyPrompt();
		// krótkie prompty przekazujemy też przez ?q= żeby od razu wpadły w pole tekstowe; dłuższe są już w schowku
		const q = data.prompt.length <= 3200 ? `?q=${encodeURIComponent(data.prompt)}` : '';
		const url = target === 'chatgpt' ? `https://chatgpt.com/${q}` : `https://claude.ai/new${q}`;
		window.open(url, '_blank', 'noopener');
	}

	async function createToken(e: SubmitEvent) {
		e.preventDefault();
		if (creatingToken) return;
		creatingToken = true;
		error = null;
		try {
			const created = await api<CreatedApiToken>('/v2/tokens', {
				method: 'POST',
				body: { name: tokenName.trim() || 'MCP client' }
			});
			justCreated = created;
			tokens = [
				{ id: created.id, name: created.name, prefix: created.prefix, createdAt: created.createdAt, lastUsedAt: null },
				...tokens
			];
		} catch (e) {
			error = errorMessage(e);
		} finally {
			creatingToken = false;
		}
	}

	async function revokeToken(id: string) {
		try {
			await api(`/v2/tokens/${id}`, { method: 'DELETE' });
			tokens = tokens.filter((t) => t.id !== id);
			if (justCreated?.id === id) justCreated = null;
		} catch (e) {
			error = errorMessage(e);
		}
	}

	async function copyMcpConfig() {
		try {
			await navigator.clipboard.writeText(mcpConfigSnippet);
			copiedMcp = true;
			setTimeout(() => (copiedMcp = false), 2000);
		} catch {
			// ignoruj
		}
	}

	onMount(() => {
		void loadPrompt();
		void loadTokens();
	});
</script>

<svelte:head><title>AI Tutor & MCP · lexidrift</title></svelte:head>

<div class="space-y-6">
	<!-- Sekcja 1: Wsad do ChatGPT / Claude z przeglądarki -->
	<section class="space-y-4 rounded-xl border border-line bg-panel p-4 sm:p-5">
		<div>
			<h1 class="text-lg font-semibold">AI Tutor Prompt</h1>
			<p class="mt-0.5 text-sm text-muted">
				Export your real mistakes, confused word pairs, and hardest vocabulary as a ready-to-paste coaching brief for ChatGPT or Claude — so the LLM teaches the exact grammar rules you're missing.
			</p>
		</div>

		<!-- Filtry wsadu -->
		<div class="flex flex-wrap items-center gap-3 border-y border-line-soft py-3 text-xs">
			<div class="flex flex-wrap items-center gap-1.5">
				<span class="font-mono text-[11px] text-faint">Languages:</span>
				<button
					type="button"
					class="btn h-7 px-2.5 text-xs {selectedLangs.length === 0 ? 'border-accent bg-accent-soft text-accent-ink' : ''}"
					onclick={selectAllLangs}
				>
					All ({availableLangs.length})
				</button>
				{#each availableLangs as lang (lang)}
					{@const on = selectedLangs.includes(lang)}
					<button
						type="button"
						class="btn h-7 px-2.5 text-xs {on ? 'border-accent bg-accent-soft text-accent-ink' : ''}"
						onclick={() => toggleLang(lang)}
					>
						{LANG_FLAG[lang]} {LANG_NAME[lang]}
					</button>
				{/each}
			</div>

			<div class="flex flex-wrap items-center gap-1.5">
				<span class="font-mono text-[11px] text-faint">Focus:</span>
				{#each [
					['grammar', 'Grammar & confusions'],
					['vocab', 'Hardest words'],
					['full', 'Full review']
				] as const as [val, label] (val)}
					<button
						type="button"
						class="btn h-7 px-2.5 text-xs {focus === val ? 'border-accent bg-accent-soft text-accent-ink' : ''}"
						onclick={() => { focus = val; void loadPrompt(); }}
					>
						{label}
					</button>
				{/each}
			</div>

			<div class="flex items-center gap-1.5">
				<span class="font-mono text-[11px] text-faint">Prompt:</span>
				<button
					type="button"
					class="btn h-7 px-2 font-mono text-xs {promptLang === 'pl' ? 'border-accent bg-accent-soft text-accent-ink' : ''}"
					onclick={() => { promptLang = 'pl'; void loadPrompt(); }}
				>
					🇵🇱 PL
				</button>
				<button
					type="button"
					class="btn h-7 px-2 font-mono text-xs {promptLang === 'en' ? 'border-accent bg-accent-soft text-accent-ink' : ''}"
					onclick={() => { promptLang = 'en'; void loadPrompt(); }}
				>
					🇬🇧 EN
				</button>
				<select
					class="field h-7 w-auto py-0 font-mono text-xs"
					bind:value={days}
					onchange={() => void loadPrompt()}
					aria-label="Lookback window"
				>
					<option value={14}>14d</option>
					<option value={30}>30d</option>
					<option value={90}>90d</option>
				</select>
			</div>
		</div>

		{#if error}
			<p class="rounded-md border border-bad/40 bg-bad-soft px-3 py-2 text-sm text-bad">{error}</p>
		{/if}

		{#if loading && !data}
			<div class="h-64 animate-pulse rounded-lg bg-sunken"></div>
		{:else if data}
			<!-- Podgląd wykrytych pomyłek -->
			<div class="space-y-2">
				<p class="font-mono text-xs text-muted">
					{data.diagnostic.problemWords.length} problem words · {data.diagnostic.confusionPairs.length} confusion pairs · {data.diagnostic.totals.answers} answers ({data.diagnostic.totals.accuracyPct ?? '—'}%) in last {data.diagnostic.days}d
				</p>
				{#if data.diagnostic.confusionPairs.length}
					<div class="flex flex-wrap gap-1.5">
						{#each data.diagnostic.confusionPairs.slice(0, 10) as cp (`${cp.lang}:${cp.expected}:${cp.typed}`)}
							<span class="rounded-md border border-line bg-sunken px-2 py-0.5 font-mono text-[11px]">
								<span class="text-faint">{cp.lang}</span> <span class="font-medium text-ink">{cp.expected}</span> → <span class="text-bad">{cp.typed}</span> <span class="text-faint">({cp.count}×)</span>
							</span>
						{/each}
					</div>
				{/if}
			</div>

			<!-- Przyciski akcji -->
			<div class="flex flex-wrap items-center gap-2">
				<button type="button" class="btn-primary text-xs" onclick={copyPrompt}>
					{copied ? '✓ Copied to clipboard' : 'Copy prompt'}
				</button>
				<button type="button" class="btn text-xs" onclick={() => openIn('chatgpt')}>
					Copy & open ChatGPT ↗
				</button>
				<button type="button" class="btn text-xs" onclick={() => openIn('claude')}>
					Copy & open Claude ↗
				</button>
				{#if loading}<span class="font-mono text-[11px] text-faint">updating…</span>{/if}
			</div>

			<textarea
				readonly
				rows="16"
				class="field w-full font-mono text-xs leading-relaxed"
				value={data.prompt}
				onclick={(e) => e.currentTarget.select()}
			></textarea>
		{/if}
	</section>

	<!-- Sekcja 2: Serwer MCP (bezpośrednie podpięcie pod Claude / Cursor / ChatGPT / Antigravity) -->
	<section class="space-y-4 rounded-xl border border-line bg-panel p-4 sm:p-5">
		<div>
			<h2 class="text-lg font-semibold">MCP Server <span class="font-mono text-xs font-normal text-faint">Streamable HTTP</span></h2>
			<p class="mt-0.5 text-sm text-muted">
				Connect LexiDrift directly to Claude Desktop, Cursor, ChatGPT, or any MCP-compatible assistant so it can inspect your mistakes live and push new words straight back to your FSRS queue.
			</p>
		</div>

		<div class="rounded-lg border border-line-soft bg-sunken p-3 font-mono text-xs">
			<p><span class="text-faint">Endpoint:</span> <span class="text-ink select-all">{mcpEndpoint}</span></p>
			<p class="mt-1 text-[11px] text-muted">
				Tools: <code>get_learning_summary</code>, <code>get_problem_words</code>, <code>get_recent_mistakes</code>, <code>get_tutor_prompt</code>, <code>get_queue_and_songs</code>, <code>add_word_to_queue</code> · Prompt: <code>lexidrift_tutor_session</code>
			</p>
		</div>

		<form class="flex flex-wrap items-center gap-2" onsubmit={createToken}>
			<input
				type="text"
				class="field min-w-0 flex-1 text-sm sm:max-w-xs"
				placeholder="Token label (e.g. Claude Desktop)"
				bind:value={tokenName}
				disabled={creatingToken}
			/>
			<button type="submit" class="btn-primary text-xs" disabled={creatingToken}>
				{creatingToken ? 'Creating…' : '+ Create MCP token'}
			</button>
		</form>

		{#if justCreated}
			<div class="space-y-2 rounded-lg border border-ok/40 bg-ok-soft p-3 text-xs">
				<p class="font-medium text-ok">Token created — copy it now (it won't be shown in full again):</p>
				<p class="break-all rounded bg-panel px-2.5 py-1.5 font-mono text-ink select-all">{justCreated.token}</p>
			</div>
		{/if}

		{#if tokens.length}
			<ul class="divide-y divide-line-soft rounded-lg border border-line">
				{#each tokens as t (t.id)}
					<li class="flex items-center justify-between gap-2 px-3 py-2 text-xs">
						<div class="min-w-0">
							<span class="font-medium">{t.name}</span>
							<span class="ml-2 font-mono text-faint">{t.prefix}…</span>
							{#if t.lastUsedAt}
								<span class="ml-2 font-mono text-[11px] text-faint">last used {new Date(t.lastUsedAt).toLocaleDateString()}</span>
							{/if}
						</div>
						<button type="button" class="text-faint hover:text-bad" onclick={() => revokeToken(t.id)}>Revoke</button>
					</li>
				{/each}
			</ul>
		{/if}

		<div class="space-y-1.5">
			<div class="flex items-center justify-between">
				<span class="label-caps">MCP client config</span>
				<button type="button" class="btn h-6 px-2 text-[11px]" onclick={copyMcpConfig}>
					{copiedMcp ? '✓ Copied' : 'Copy JSON'}
				</button>
			</div>
			<pre class="overflow-x-auto rounded-lg border border-line-soft bg-sunken p-3 font-mono text-[11px] leading-relaxed">{mcpConfigSnippet}</pre>
		</div>
	</section>
</div>
