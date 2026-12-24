<script lang="ts">
	import { goto } from '$app/navigation';
	import { api, errorMessage, type Me } from '#lib/state/api.js';
	import { session } from '#lib/state/session.svelte.js';
	import { learn } from '#lib/state/learn.svelte.js';
	import { LANG_FLAG, LANG_NAME, LANGS, type Lang } from '#lib/langs.js';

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

<div class="space-y-6">
	<section class="card space-y-8 p-5 sm:p-7">
	<div>
		<p class="label-caps mb-2">Languages I learn</p>
		<div class="flex flex-wrap gap-2">
			{#each LANGS as l (l)}
				<button class="btn {learning.includes(l) ? 'btn-on' : ''}" onclick={() => toggle(l)} aria-pressed={learning.includes(l)}>
					{LANG_FLAG[l]} {LANG_NAME[l]}
				</button>
			{/each}
		</div>
		<p class="mt-2 text-[13px] text-muted">All of them mix in one session. Similar languages interfere more, so each has its own colour.</p>
	</div>

	{#if learning.length}
		<div>
			<h2 class="label-caps mb-2">For each language</h2>
			<table class="w-full text-sm">
				<thead class="text-left text-[13px] text-muted">
					<tr><th class="pb-2 font-normal">Language</th><th class="pb-2 font-normal">Explained in</th><th class="w-24 pb-2 font-normal">New a day</th></tr>
				</thead>
				<tbody>
					{#each learning as l (l)}
						<tr>
							<td class="py-1 pr-3">{LANG_NAME[l]}</td>
							<td class="py-1 pr-3">
								<select class="field" aria-label="{LANG_NAME[l]} explained in" value={explainVia[l] ?? native} onchange={(e) => (explainVia = { ...explainVia, [l]: e.currentTarget.value as Lang })}>
									{#each LANGS as v (v)}<option value={v}>{LANG_NAME[v]}{v === l ? ' only' : ''}</option>{/each}
								</select>
							</td>
							<td class="py-1">
								<input
									type="number"
									min="0"
									max="100"
									class="field"
									aria-label="New {LANG_NAME[l]} words a day"
									value={newPerDayByLang[l] ?? newPerDay}
									onchange={(e) => (newPerDayByLang = { ...newPerDayByLang, [l]: Math.max(0, Math.min(100, Number(e.currentTarget.value) || 0)) })}
								/>
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
			<p class="mt-2 text-[13px] text-muted">
				New words slow down when more than 50 reviews wait and stop above 100. Words you know for three weeks are asked in the language itself, with the translation as a hint.
			</p>
		</div>
	{/if}

	<div>
		<label class="label-caps mb-2 block" for="max-reviews">Reviews per day, all languages together</label>
		<input id="max-reviews" type="number" min="10" max="1000" step="5" class="field w-24" bind:value={maxReviews} />
		<p class="mt-2 text-[13px] text-muted">Words closest to being forgotten come first; the rest moves to the next days. You can always ask for more after a session.</p>
	</div>

	<div>
		<p class="label-caps mb-2">My language</p>
		<select class="field max-w-xs" bind:value={native}>
			{#each LANGS as l (l)}<option value={l}>{LANG_FLAG[l]} {LANG_NAME[l]}</option>{/each}
		</select>
		<p class="mt-2 text-[13px] text-muted">You can always reveal a translation in it, even when a language is explained through another one.</p>
	</div>

	<div class="flex items-center gap-3 border-t border-line pt-5">
		<button class="btn-primary h-11 px-6" onclick={save} disabled={saving || learning.filter((l) => l !== native).length === 0}>{saving ? 'Saving…' : 'Save changes'}</button>
		{#if message}<span class="text-sm {message.ok ? 'text-ok' : 'text-bad'}">{message.text}</span>{/if}
	</div>
	</section>

	<div class="flex items-center justify-between gap-3 px-1">
		<p class="min-w-0 truncate text-sm text-muted">{session.me?.email ?? ''}</p>
		<button class="btn-danger shrink-0" onclick={logout}>Log out</button>
	</div>
</div>
