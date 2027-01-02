<script lang="ts">
	import { RU_KEYBOARD_MODES } from '#lib/russianKeyboard.js';
	import { session } from '#lib/state/session.svelte.js';
	import { prefs } from '#lib/state/prefs.svelte.js';
	import { theme, THEMES } from '#lib/state/theme.svelte.js';
	import ReminderSettings from '#lib/ui/ReminderSettings.svelte';

	const NAMES = { light: 'Light', dark: 'Dark', hacker: 'Terminal' };
</script>

<div class="card space-y-8 p-5 sm:p-7">
	<div>
		<p class="label-caps mb-2">Theme</p>
		<div class="flex flex-wrap gap-2">
			{#each THEMES as t (t)}
				<button class="btn {theme.value === t ? 'btn-on' : ''}" onclick={() => theme.set(t)}>{NAMES[t]}</button>
			{/each}
		</div>
	</div>

	{#if !session.me?.studyPlan}<div>
		<p class="label-caps mb-2">Daily time goal</p>
		<label class="flex items-center gap-2 text-sm">
			<input type="number" min="5" max="180" step="5" class="field w-24" value={prefs.dailyMinutes} onchange={(e) => prefs.setDailyMinutes(Math.max(5, Number(e.currentTarget.value) || 20))} /> minutes of answering per day
		</label>
	</div>{/if}

	<div>
		<p class="label-caps mb-2">Sound</p>
		<label class="flex items-center gap-2 text-sm">
			<input type="checkbox" checked={prefs.autoRead} onchange={(e) => prefs.setAutoRead(e.currentTarget.checked)} />
			Read words and sentences aloud automatically
		</label>
	</div>

	<div>
		<p class="label-caps mb-2">Russian keyboard</p>
		<div class="flex flex-wrap gap-2">
			{#each RU_KEYBOARD_MODES as m (m.id)}
				<button class="btn {prefs.ruKeyboard === m.id ? 'btn-on' : ''}" onclick={() => prefs.setRuKeyboard(m.id)} aria-pressed={prefs.ruKeyboard === m.id}>
					{m.label}
				</button>
			{/each}
		</div>
		<p class="mt-2 text-[13px] text-muted">
			{RU_KEYBOARD_MODES.find((m) => m.id === prefs.ruKeyboard)?.hint}
			Active only when answering in Russian.
		</p>
	</div>

	<ReminderSettings />
</div>
