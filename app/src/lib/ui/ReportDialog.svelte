<script lang="ts" module>
	export type ReportAction = 'report' | 'void' | 'remove';
	export interface ReportContext {
		definitionId: string;
		mode: string;
		// ćwiczenie z cache (chunk/cloze) — tylko wtedy da się je usunąć
		exercise?: { kind: 'chunk' | 'cloze'; text: string };
		// co było na ekranie: do późniejszego przeglądu raportów
		shown?: Record<string, string | boolean | undefined>;
	}
</script>

<script lang="ts">
	import { api, errorMessage } from '../state/api';

	// Zgłoszenie problemu z kartą. Domyślnie tylko zapis do przeglądu (status "open") — nic nie jest zmieniane.
	// Opcjonalnie: nie licz tej odpowiedzi albo usuń ćwiczenie z cache (wtedy też nie liczymy).
	let {
		context,
		canVoid = false,
		onclose,
		ondone
	}: {
		context: ReportContext;
		canVoid?: boolean;
		onclose: () => void;
		ondone: (action: ReportAction) => void;
	} = $props();

	const CATEGORIES = [
		['sentence', 'Sentence / grammar'],
		['answer', 'Expected answer'],
		['translation', 'Translation'],
		['definition', 'Definition'],
		['image', 'Image'],
		['audio', 'Audio'],
		['grading', 'Grading'],
		['other', 'Other']
	] as const;

	const COMMENT_MAX = 10_000; // ten sam limit w api/src/v2/feedback.ts

	let dialog: HTMLDialogElement | undefined = $state();
	let categories = $state<string[]>([]);
	let comment = $state('');
	const tooLong = $derived(comment.trim().length - COMMENT_MAX);
	let action = $state<ReportAction>('report');
	let sending = $state(false);
	let error = $state<string | null>(null);

	$effect(() => {
		dialog?.showModal();
	});

	function toggle(c: string) {
		categories = categories.includes(c) ? categories.filter((x) => x !== c) : [...categories, c];
	}

	async function send() {
		if (sending || tooLong > 0) return;
		sending = true;
		error = null;
		try {
			await api('/v2/exercise/report', {
				method: 'POST',
				body: {
					definitionId: context.definitionId,
					mode: context.mode,
					action,
					categories,
					comment: comment.trim() || undefined,
					exercise: context.exercise,
					shown: context.shown
				}
			});
			dialog?.close();
			ondone(action);
		} catch (e) {
			error = errorMessage(e);
			sending = false;
		}
	}
</script>

<!-- skróty karty (Enter = dalej, 1/2, Alt+R) nie mogą działać pod oknem -->
<dialog
	bind:this={dialog}
	class="m-auto w-[min(32rem,calc(100vw-2rem))] rounded-2xl border border-line bg-panel p-0 text-ink shadow-xl backdrop:bg-black/40"
	onkeydown={(e) => {
		e.stopPropagation();
		if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void send();
	}}
	onclose={onclose}
>
	<form
		method="dialog"
		class="space-y-4 p-4 sm:p-5"
		onsubmit={(e) => {
			e.preventDefault();
			void send();
		}}
	>
		<div class="flex items-center justify-between">
			<h2 class="text-base font-semibold">Report a problem</h2>
			<button type="button" class="text-faint hover:text-ink" aria-label="Close" onclick={() => dialog?.close()}>✕</button>
		</div>

		<div class="space-y-1.5">
			<p class="label-caps">What is off?</p>
			<div class="flex flex-wrap gap-1.5">
				{#each CATEGORIES as [key, label] (key)}
					<button
						type="button"
						class="btn h-8 {categories.includes(key) ? 'border-accent bg-accent-soft text-accent-ink' : 'border-line text-muted hover:border-accent/60'}"
						aria-pressed={categories.includes(key)}
						onclick={() => toggle(key)}>{label}</button
					>
				{/each}
			</div>
		</div>

		<label class="block space-y-1.5">
			<span class="label-caps">Comment</span>
			<textarea
				bind:value={comment}
				rows="5"
				aria-invalid={tooLong > 0}
				class="field text-sm"
				placeholder="e.g. translation should be “…”, image colors are off, sentence is unnatural…"
			></textarea>
			<!-- bez maxlength: przeglądarka po cichu ucinałaby wklejony tekst -->
			{#if tooLong > 0}<span class="block text-sm text-bad" role="alert">Too long by {tooLong} characters (limit {COMMENT_MAX}).</span>{/if}
		</label>

		<fieldset class="space-y-1.5">
			<legend class="label-caps mb-1.5">Then</legend>
			<label class="flex cursor-pointer items-start gap-2 text-sm">
				<input type="radio" bind:group={action} value="report" class="mt-1" />
				<span><strong>Just report</strong> <span class="text-muted">— keep everything, review later</span></span>
			</label>
			{#if canVoid}
				<label class="flex cursor-pointer items-start gap-2 text-sm">
					<input type="radio" bind:group={action} value="void" class="mt-1" />
					<span><strong>Report & don't count this answer</strong> <span class="text-muted">— exercise stays</span></span>
				</label>
			{/if}
			{#if canVoid && context.exercise}
				<label class="flex cursor-pointer items-start gap-2 text-sm">
					<input type="radio" bind:group={action} value="remove" class="mt-1" />
					<span><strong>Report & remove this exercise</strong> <span class="text-muted">— a new one will be generated, answer doesn't count</span></span>
				</label>
			{/if}
		</fieldset>

		{#if error}<p class="notice-bad">Could not send: {error}</p>{/if}

		<div class="flex justify-end gap-2">
			<button type="button" class="btn" onclick={() => dialog?.close()}>Cancel</button>
			<button type="submit" class="btn-primary" disabled={sending || tooLong > 0}>{sending ? 'Sending…' : 'Send'}</button>
		</div>
	</form>
</dialog>
