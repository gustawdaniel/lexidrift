<script lang="ts">
	import { goto } from '$app/navigation';
	import { api, errorMessage, type Me } from '#lib/state/api.js';
	import { session } from '#lib/state/session.svelte.js';
	import { learn } from '#lib/state/learn.svelte.js';
	import { theme, THEMES } from '#lib/state/theme.svelte.js';
	import { prefs } from '#lib/state/prefs.svelte.js';
	import ReminderSettings from '#lib/ui/ReminderSettings.svelte';
	import ReadingQueue from '#lib/ui/ReadingQueue.svelte';
	import { LANG_FLAG, LANG_NAME, LANGS, type Lang } from '#lib/langs.js';
	import { RU_KEYBOARD_MODES } from '#lib/russianKeyboard.js';

	let native = $state<Lang>('pl');
	let learning = $state<Lang[]>([]);
	let newPerDay = $state(10);
	let newPerDayByLang = $state<Partial<Record<Lang, number>>>({});
	let maxReviews = $state(60);
	let explainVia = $state<Partial<Record<Lang, Lang>>>({});
	let saving = $state(false);
	let message = $state<{ ok: boolean; text: string } | null>(null);

	$effect(() => {
		const me = session.me;
		if (!me) return;
		native = me.nativeLanguage;
		learning = [...me.learningLanguages];
		newPerDay = me.newPerDay;
		newPerDayByLang = { ...me.newPerDayByLang };
		maxReviews = me.maxReviewsPerDay ?? 60;
		explainVia = { ...me.explainVia };
	});

	function toggle(l: Lang) {
		learning = learning.includes(l) ? learning.filter((x) => x !== l) : [...learning, l];
	}

	function logout() {
		session.logout();
		void goto('/login');
	}

	async function save() {
		saving = true;
		message = null;
		try {
			const perLang = Object.fromEntries(learning.map((l) => [l, Math.max(0, Math.min(100, Math.round(newPerDayByLang[l] ?? newPerDay)))]));
			session.me = await api<Me>('/v2/settings', {
				method: 'PUT',
				body: {
					nativeLanguage: native,
					learningLanguages: learning,
					newPerDay,
					newPerDayByLang: perLang,
					maxReviewsPerDay: Math.max(10, Math.min(1000, Math.round(maxReviews) || 60)),
					explainVia: Object.fromEntries(learning.map((l) => [l, explainVia[l] ?? native]))
				}
			});
			learn.reset();
			message = { ok: true, text: 'Saved.' };
		} catch (e) {
			message = { ok: false, text: errorMessage(e) };
		} finally {
			saving = false;
		}
	}
</script>

<svelte:head><title>Settings · lexidrift</title></svelte:head>

<h1 class="mb-6 text-2xl font-semibold tracking-tight">Settings</h1>

<div class="space-y-5">
	<section class="card space-y-6 p-5 sm:p-6">
		<div>
			<h2 class="text-base font-semibold">Languages and daily plan</h2>
			<p class="text-sm text-muted">Synced to your account. Press Save to apply.</p>
		</div>
	<div>
		<p class="label-caps mb-2">I learn (mixed in one session)</p>
		<div class="flex flex-wrap gap-2">
			{#each LANGS as l (l)}
				<button class="btn {learning.includes(l) ? 'border-accent bg-accent-soft' : ''}" onclick={() => toggle(l)} aria-pressed={learning.includes(l)}>
					{LANG_FLAG[l]} {LANG_NAME[l]}
				</button>
			{/each}
		</div>
		<p class="mt-2 text-xs text-faint">Similar languages (e.g. Russian next to Polish) interfere more — each language has its own colour to keep them apart.</p>
	</div>

	<div>
		<p class="label-caps mb-2">Native language (default explanations + optional backup translations)</p>
		<select class="field max-w-xs" bind:value={native}>
			{#each LANGS as l (l)}<option value={l}>{LANG_FLAG[l]} {LANG_NAME[l]}</option>{/each}
		</select>
		<p class="mt-1.5 text-xs text-faint">When you study a language through another one (e.g. German via English), you can reveal a backup translation in your native language with one tap on hard words or song lines.</p>
	</div>

	{#if learning.length}
		<div>
			<p class="label-caps mb-2">Explained via</p>
			<div class="space-y-2">
				{#each learning as l (l)}
					<label class="flex items-center gap-3 text-sm">
						<span class="w-24 shrink-0 sm:w-28">{LANG_FLAG[l]} {LANG_NAME[l]}</span>
						<select class="field min-w-0 flex-1 sm:max-w-xs" value={explainVia[l] ?? native} onchange={(e) => (explainVia = { ...explainVia, [l]: e.currentTarget.value as Lang })}>
							{#each LANGS as v (v)}<option value={v}>{v === l ? `${LANG_FLAG[v]} ${LANG_NAME[v]} only (monolingual)` : `${LANG_FLAG[v]} ${LANG_NAME[v]}`}</option>{/each}
						</select>
					</label>
				{/each}
			</div>
			<p class="mt-2 text-xs text-faint">
				Beginners learn faster with translations. Words you know well (stable for 21+ days) are then asked in the language itself — explain them or give a synonym — and translations become a hint.
				Once ~1000 words of a language are mature, new words are introduced in that language too.
			</p>
		</div>
	{/if}
	<div>
		<label class="label-caps mb-2 block" for="max-reviews">Reviews per day (all languages together)</label>
		<input id="max-reviews" type="number" min="10" max="1000" step="5" class="field w-24" bind:value={maxReviews} />
		<p class="mt-2 text-xs text-faint">Words closest to being forgotten come first; the rest moves to the next days. You can always ask for more after a session.</p>
	</div>

	<div>
		<p class="label-caps mb-2">New words per day (per language)</p>
		{#if learning.length}
			<div class="space-y-2">
				{#each learning as l (l)}
					<label class="flex items-center gap-3 text-sm">
						<span class="w-24 shrink-0 sm:w-28">{LANG_FLAG[l]} {LANG_NAME[l]}</span>
						<input
							type="number"
							min="0"
							max="100"
							class="field w-24"
							value={newPerDayByLang[l] ?? newPerDay}
							onchange={(e) => (newPerDayByLang = { ...newPerDayByLang, [l]: Math.max(0, Math.min(100, Number(e.currentTarget.value) || 0)) })}
						/>
					</label>
				{/each}
			</div>
		{:else}
			<input type="number" min="0" max="100" class="field max-w-[8rem]" bind:value={newPerDay} />
		{/if}
		<p class="mt-2 text-xs text-faint">Fewer new words are introduced automatically when reviews pile up.</p>
	</div>

	<div class="flex items-center gap-3 border-t border-line pt-5">
		<button class="btn-primary" onclick={save} disabled={saving || learning.filter((l) => l !== native).length === 0}>{saving ? 'Saving…' : 'Save'}</button>
		{#if message}<span class="text-sm {message.ok ? 'text-ok' : 'text-bad'}">{message.text}</span>{/if}
	</div>
	</section>

	<section class="card space-y-6 p-5 sm:p-6">
		<div>
			<h2 class="text-base font-semibold">This device</h2>
			<p class="text-sm text-muted">Applied immediately and kept in this browser.</p>
		</div>
	<div>
		<p class="label-caps mb-2">Theme</p>
		<div class="flex flex-wrap gap-2">
			{#each THEMES as t (t)}
				<button class="btn {theme.value === t ? 'border-accent bg-accent-soft' : ''}" onclick={() => theme.set(t)}>{t === 'hacker' ? 'terminal' : t}</button>
			{/each}
		</div>
	</div>

	<div>
		<p class="label-caps mb-2">Daily time goal</p>
		<label class="flex items-center gap-2 text-sm">
			<input type="number" min="5" max="180" step="5" class="field w-24" value={prefs.dailyMinutes} onchange={(e) => prefs.setDailyMinutes(Math.max(5, Number(e.currentTarget.value) || 20))} /> minutes of answering per day
		</label>
	</div>

	<div>
		<p class="label-caps mb-2">Auto-read</p>
		<label class="flex items-center gap-2 text-sm">
			<input type="checkbox" checked={prefs.autoRead} onchange={(e) => prefs.setAutoRead(e.currentTarget.checked)} />
			Read words and sentences aloud automatically
		</label>
	</div>

	<div>
		<p class="label-caps mb-2">Russian keyboard</p>
		<div class="flex flex-wrap gap-2">
			{#each RU_KEYBOARD_MODES as m (m.id)}
				<button class="btn {prefs.ruKeyboard === m.id ? 'border-accent bg-accent-soft' : ''}" onclick={() => prefs.setRuKeyboard(m.id)} aria-pressed={prefs.ruKeyboard === m.id}>
					{m.label}
				</button>
			{/each}
		</div>
		<p class="mt-2 text-xs text-faint">
			{RU_KEYBOARD_MODES.find((m) => m.id === prefs.ruKeyboard)?.hint}
			Active only when answering in Russian.
		</p>
	</div>
	</section>

	<section class="card p-5 sm:p-6"><ReminderSettings /></section>

	<section class="card p-5 sm:p-6"><ReadingQueue /></section>

	<div class="flex items-center justify-between gap-3 card p-5 sm:p-6">
		<div>
			<p class="text-sm font-medium">AI Tutor prompt & MCP server</p>
			<p class="mt-0.5 text-xs text-muted">Export your mistakes for ChatGPT / Claude or create a personal MCP token for <code>api.lexidrift.com/mcp</code>.</p>
		</div>
		<a href="/stats/tutor" class="btn shrink-0 text-xs">Open</a>
	</div>

	<div class="flex items-center justify-between gap-3 px-1">
		<p class="min-w-0 truncate text-sm text-muted">{session.me?.email ?? ''}</p>
		<button class="btn-danger shrink-0" onclick={logout}>Log out</button>
	</div>
</div>
