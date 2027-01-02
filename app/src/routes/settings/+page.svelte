<script lang="ts">
	import { goto } from '$app/navigation';
	import { api, errorMessage, type Me, type StudyMix, type Targets } from '#lib/state/api.js';
	import { session } from '#lib/state/session.svelte.js';
	import { vocabulary } from '#lib/stats/vocabulary.svelte.js';
	import { learn } from '#lib/state/learn.svelte.js';
	import { DEFAULT_GOAL } from '#lib/stats/vocabulary.js';
	import { prefs } from '#lib/state/prefs.svelte.js';
	import { dayPlan } from '#lib/state/plan.svelte.js';
	import StudyMixPicker from '#lib/ui/StudyMix.svelte';
	import RecallTargets from '#lib/ui/RecallTargets.svelte';
	import TopicPicker from '#lib/ui/TopicPicker.svelte';
	import { LANG_FLAG, LANG_NAME, LANGS, type Lang } from '#lib/langs.js';

	let native = $state<Lang>('pl');
	let learning = $state<Lang[]>([]);
	let newPerDay = $state(10);
	let newPerDayByLang = $state<Partial<Record<Lang, number>>>({});
	let maxReviews = $state(60);
	let activeGoal = $state<Partial<Record<Lang, number>>>({});
	let targets = $state<Targets>({});
	let balance = $state<Partial<Record<Lang, number>>>({});
	let mix = $state<StudyMix | null>(null);
	let targetsKey = $state(0); // po zapisie suwaki liczą się od nowa
	let interests = $state<string[]>([]);
	let tone = $state('');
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
		activeGoal = { ...me.activeGoalByLang };
		targets = { ...me.targetByLang };
		balance = { ...me.balanceByLang };
		mix = me.studyPlan ? { minutes: me.studyPlan.minutes, words: me.studyPlan.words, write: me.studyPlan.write, listen: me.studyPlan.listen } : null;
		interests = [...(me.interests ?? [])];
		tone = me.tone ?? '';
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
					activeGoalByLang: Object.fromEntries(learning.map((l) => [l, Math.max(0, Math.min(20_000, Math.round(activeGoal[l] ?? DEFAULT_GOAL)))])),
					targetByLang: $state.snapshot(targets),
					balanceByLang: $state.snapshot(balance),
					studyPlan: $state.snapshot(mix),
					interests: $state.snapshot(interests),
					tone: tone.trim(),
					explainVia: Object.fromEntries(learning.map((l) => [l, explainVia[l] ?? native]))
				}
			});
			learn.reset();
			targetsKey++;
			void dayPlan.load();
			vocabulary.data = null; // cele się zmieniły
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
					<tr><th class="pb-2 font-normal">Language</th><th class="pb-2 font-normal">Explained in</th><th class="w-20 pb-2 font-normal sm:w-24">New a day</th><th class="w-24 pb-2 pl-3 font-normal sm:w-36">Use the first</th></tr>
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
							<td class="py-1 pl-3">
								<input
									type="number"
									min="0"
									max="20000"
									step="500"
									class="field"
									aria-label="How many of the most frequent {LANG_NAME[l]} words you want to use yourself"
									value={activeGoal[l] ?? DEFAULT_GOAL}
									onchange={(e) => (activeGoal = { ...activeGoal, [l]: Math.max(0, Math.min(20_000, Number(e.currentTarget.value) || 0)) })}
								/>
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
			<p class="mt-2 text-[13px] text-muted">
				“Use the first” is how many of the most frequent words you want to say and write yourself. You are asked to produce those. Rarer words are asked only for their meaning, so they return less often.
			</p>
			<p class="mt-2 text-[13px] text-muted">
				{#if session.me?.memoryModel}When more reviews wait than your daily limit below, you get fewer new words: twice the limit means half of them.{:else}New words slow down when more than 50 reviews wait and stop above 100.{/if} Words you know for three weeks are asked in the language itself, with the translation as a hint.
			</p>
		</div>
	{/if}

	<StudyMixPicker bind:mix usual={prefs.dailyMinutes} />

	<div>
		<label class="label-caps mb-2 block" for="max-reviews">Reviews per day, all languages together</label>
		<input id="max-reviews" type="number" min="10" max="1000" step="5" class="field w-24" bind:value={maxReviews} />
		<p class="mt-2 text-[13px] text-muted">{#if mix}Never more than this, even when your plan has room.{' '}{/if}{session.me?.memoryModel ? 'Words you gain the most from come first' : 'Words closest to being forgotten come first'}; the rest moves to the next days. You can always ask for more after a session.</p>
	</div>

	{#key targetsKey}<RecallTargets bind:targets bind:balance limit={maxReviews} />{/key}

	<TopicPicker bind:topics={interests} bind:tone />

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
