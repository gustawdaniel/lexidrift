<script lang="ts">
	import { api, errorMessage, type Me } from '#lib/state/api.js';
	import { session } from '#lib/state/session.svelte.js';
	import { learn } from '#lib/state/learn.svelte.js';
	import { theme, THEMES } from '#lib/state/theme.svelte.js';
	import { prefs } from '#lib/state/prefs.svelte.js';
	import { LANG_FLAG, LANG_NAME, LANGS, type Lang } from '#lib/langs.js';

	let native = $state<Lang>('pl');
	let learning = $state<Lang[]>([]);
	let newPerDay = $state(10);
	let saving = $state(false);
	let message = $state<{ ok: boolean; text: string } | null>(null);

	$effect(() => {
		const me = session.me;
		if (!me) return;
		native = me.nativeLanguage;
		learning = [...me.learningLanguages];
		newPerDay = me.newPerDay;
	});

	function toggle(l: Lang) {
		learning = learning.includes(l) ? learning.filter((x) => x !== l) : [...learning, l];
	}

	async function save() {
		saving = true;
		message = null;
		try {
			session.me = await api<Me>('/v2/settings', { method: 'PUT', body: { nativeLanguage: native, learningLanguages: learning, newPerDay } });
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

<h1 class="mb-6 text-xl font-semibold">Settings</h1>

<section class="space-y-6">
	<div>
		<p class="label-caps mb-2">I speak</p>
		<select class="field max-w-xs" bind:value={native}>
			{#each LANGS as l (l)}<option value={l}>{LANG_FLAG[l]} {LANG_NAME[l]}</option>{/each}
		</select>
	</div>

	<div>
		<p class="label-caps mb-2">I learn (mixed in one session)</p>
		<div class="flex flex-wrap gap-2">
			{#each LANGS.filter((l) => l !== native) as l (l)}
				<button class="btn {learning.includes(l) ? 'border-accent bg-accent-soft' : ''}" onclick={() => toggle(l)} aria-pressed={learning.includes(l)}>
					{LANG_FLAG[l]} {LANG_NAME[l]}
				</button>
			{/each}
		</div>
		<p class="mt-2 text-xs text-faint">Similar languages (e.g. Russian next to Polish) interfere more — each language has its own colour to keep them apart.</p>
	</div>

	<div>
		<p class="label-caps mb-2">New words per language per day</p>
		<input type="number" min="0" max="100" class="field max-w-[8rem]" bind:value={newPerDay} />
		<p class="mt-2 text-xs text-faint">Fewer new words are introduced automatically when reviews pile up.</p>
	</div>

	<div>
		<p class="label-caps mb-2">Theme</p>
		<div class="flex gap-2">
			{#each THEMES as t (t)}
				<button class="btn {theme.value === t ? 'border-accent bg-accent-soft' : ''}" onclick={() => theme.set(t)}>{t === 'hacker' ? 'terminal' : t}</button>
			{/each}
		</div>
	</div>

	<div>
		<p class="label-caps mb-2">Auto-read</p>
		<label class="flex items-center gap-2 text-sm">
			<input type="checkbox" checked={prefs.autoRead} onchange={(e) => prefs.setAutoRead(e.currentTarget.checked)} />
			Read words and sentences aloud automatically (saved in this browser)
		</label>
	</div>

	<div class="flex items-center gap-3">
		<button class="btn-primary" onclick={save} disabled={saving || learning.filter((l) => l !== native).length === 0}>{saving ? 'Saving…' : 'Save'}</button>
		{#if message}<span class="text-sm {message.ok ? 'text-ok' : 'text-bad'}">{message.text}</span>{/if}
	</div>
</section>
