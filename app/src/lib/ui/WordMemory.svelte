<script lang="ts" module>
	export const NOTE_MAX = 500;
	// licznik znaków pokazujemy dopiero blisko limitu, żeby nie przeszkadzał w trakcie pisania
	export const NOTE_COUNT_FROM = NOTE_MAX - 100;
	// ile ostatnich pomyłek mieści się w karcie; resztę streszcza „N in total”
	export const MISTAKES_SHOWN = 5;

	export interface Mistake {
		answer: string;
		expected: string | null;
		mode: string;
		at: string; // ISO
	}

	export interface NoteView {
		text: string | null;
		status: 'saved' | 'waiting' | 'conflict' | 'failed';
		other?: string | null;
		error?: string;
	}

	// tekst notatki po przycięciu; pusty albo same spacje oznaczają usunięcie notatki (null)
	export function noteValue(raw: string | null | undefined): string | null {
		const t = (raw ?? '').trim();
		return t ? t.slice(0, NOTE_MAX) : null;
	}

	export function sameNote(a: string | null | undefined, b: string | null | undefined): boolean {
		return noteValue(a) === noteValue(b);
	}

	// czy szkic różni się od zapisanej notatki i co dokładnie trzeba zapisać
	export function pendingChange(draft: string, base: string | null): { changed: boolean; value: string | null } {
		const value = noteValue(draft);
		return { changed: value !== noteValue(base), value };
	}

	export function showsCount(length: number): boolean {
		return length >= NOTE_COUNT_FROM;
	}

	export function failedText(error: string | undefined): string {
		return error ? `Could not be saved: ${error}` : 'Could not be saved';
	}

	const timeOf = (at: string): number => {
		const t = Date.parse(at);
		return Number.isFinite(t) ? t : 0;
	};

	// od najnowszej pomyłki; zły zapis daty ląduje na końcu
	export function sortMistakes(list: readonly Mistake[]): Mistake[] {
		return [...list].sort((a, b) => timeOf(b.at) - timeOf(a.at));
	}

	// „→ expected” tylko wtedy, gdy oczekiwana forma różni się od wpisanej odpowiedzi
	export function showsExpected(m: Mistake): boolean {
		const exp = m.expected?.trim();
		if (!exp) return false;
		return exp.toLocaleLowerCase() !== m.answer.trim().toLocaleLowerCase();
	}

	export function modeLabel(mode: string): string {
		switch (mode) {
			case 'recognize':
				return 'meaning';
			case 'produce':
				return 'the word';
			case 'cloze':
				return 'gap';
			case 'chunk':
				return 'phrase';
			default:
				return mode;
		}
	}

	const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
	const dayStart = (ms: number) => {
		const d = new Date(ms);
		d.setHours(0, 0, 0, 0);
		return d.getTime();
	};

	// krótka data: today / yesterday / N days ago, dalej dzień i miesiąc (z rokiem, gdy inny)
	export function shortDate(at: string, now: number | Date = Date.now()): string {
		const t = Date.parse(at);
		if (!Number.isFinite(t)) return '';
		const n = typeof now === 'number' ? now : now.getTime();
		const days = Math.round((dayStart(n) - dayStart(t)) / 86_400_000);
		if (days <= 0) return 'today';
		if (days === 1) return 'yesterday';
		if (days < 7) return `${days} days ago`;
		const d = new Date(t);
		const year = d.getFullYear() === new Date(n).getFullYear() ? '' : ` ${d.getFullYear()}`;
		return `${d.getDate()} ${MONTHS[d.getMonth()]}${year}`;
	}

	// jeden wiersz metadanych pomyłki: tryb i data, bez pustych separatorów
	export function mistakeMeta(m: Mistake, now: number | Date = Date.now()): string {
		return [modeLabel(m.mode), shortDate(m.at, now)].filter(Boolean).join(' · ');
	}

	// liczba wszystkich pomyłek (serwer może podać więcej, niż przysłał)
	export function mistakesTotalCount(list: readonly Mistake[], total: number | undefined): number {
		return Math.max(total ?? 0, list.length);
	}
</script>

<script lang="ts">
	import { onDestroy, tick } from 'svelte';
	import type { Lang } from '../langs';

	// Notatka użytkownika i dawne pomyłki pod szczegółami słowa (po sprawdzeniu odpowiedzi).
	// Wszystko przychodzi przez propsy — komponent sam nic nie zapisuje ani nie pobiera.
	let {
		note,
		mistakes,
		mistakesTotal,
		mistakesLoading = false,
		mistakesError = null,
		lang,
		onsave,
		onresolve,
		onshowmistakes
	}: {
		note: NoteView | null;
		mistakes: Mistake[] | null;
		mistakesTotal?: number;
		mistakesLoading?: boolean;
		mistakesError?: string | null;
		lang: Lang;
		onsave: (text: string | null) => void;
		onresolve: (keep: 'mine' | 'other') => void;
		onshowmistakes: () => void;
	} = $props();

	const noteText = $derived(note?.text ?? null);
	const hasNote = $derived(Boolean(noteText));
	const conflict = $derived(note?.status === 'conflict');

	const shown = $derived(mistakes ? sortMistakes(mistakes).slice(0, MISTAKES_SHOWN) : []);
	const total = $derived(mistakes ? mistakesTotalCount(mistakes, mistakesTotal) : 0);

	let editing = $state(false);
	let draft = $state('');
	// notatka, którą usunęliśmy — dopóki karta jest na ekranie, można ją przywrócić
	let undoText = $state<string | null>(null);
	// tekst notatki, od którego zaczęliśmy edycję (albo ostatnio zapisany szkic) — żeby nie zapisywać dwa razy tego samego
	let base: string | null = null;
	let opened: string | null = null; // treść z chwili otwarcia: do niej wraca Cancel

	let ta = $state<HTMLTextAreaElement>();
	let editBtn = $state<HTMLButtonElement>();
	let addBtn = $state<HTMLButtonElement>();
	let undoBtn = $state<HTMLButtonElement>();

	// zapis szkicu tylko wtedy, gdy naprawdę się zmienił; zwraca true, gdy coś poszło do rodzica
	function flushDraft(): boolean {
		if (!editing) return false;
		const next = pendingChange(draft, base);
		if (!next.changed) return false;
		base = next.value;
		onsave(next.value);
		return true;
	}

	function openEditor() {
		base = opened = noteText;
		draft = noteText ?? '';
		undoText = null;
		editing = true;
	}

	// po zamknięciu edytora fokus wraca na przycisk, z którego się przyszło (albo na jego odpowiednik)
	async function focusAfterClose(preferEdit: boolean) {
		await tick();
		if (preferEdit && !editBtn) {
			// rodzic mógł dopisać nową notatkę dopiero po zapisie — wtedy przycisk Edit pojawia się później
			await tick();
		}
		const order = preferEdit ? [editBtn, addBtn, undoBtn] : [addBtn, editBtn, undoBtn];
		order.find(Boolean)?.focus();
	}

	function saveEditor() {
		const next = noteValue(draft);
		flushDraft();
		editing = false;
		draft = '';
		if (next !== null) undoText = null;
		void focusAfterClose(next !== null);
	}

	function cancelEditor() {
		if (base !== opened) onsave((base = opened)); // szkic zapisał się przy schowaniu karty, a użytkownik go odrzuca
		editing = false;
		draft = '';
		void focusAfterClose(base !== null || noteText !== null);
	}

	function deleteNote() {
		const old = noteText;
		if (old === null) return;
		undoText = old;
		onsave(null);
		void tick().then(() => undoBtn?.focus());
	}

	function undoDelete() {
		const text = undoText;
		if (text === null) return;
		undoText = null;
		onsave(text);
		void tick().then(() => (editBtn ?? addBtn)?.focus());
	}

	function editorKey(e: KeyboardEvent) {
		if (e.key === 'Escape') {
			e.preventDefault();
			cancelEditor();
			return;
		}
		if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
			e.preventDefault();
			saveEditor();
		}
	}

	// notatka wróciła (np. usuwaliśmy starą wersję, a na innym urządzeniu jest nowsza): Undo nadpisałoby ją starą
	$effect(() => {
		if (hasNote) undoText = null;
	});

	// fokus w polu notatki od razu po otwarciu edytora
	$effect(() => {
		if (editing && ta) ta.focus();
	});

	// szkic nie może zginąć: zapisujemy go, gdy użytkownik chowa kartę przeglądarki (bez zamykania edytora)
	$effect(() => {
		const onVisibility = () => {
			if (document.hidden) flushDraft();
		};
		document.addEventListener('visibilitychange', onVisibility);
		return () => document.removeEventListener('visibilitychange', onVisibility);
	});
	// i gdy komponent znika (zmiana karty, przejście na inny ekran)
	onDestroy(flushDraft);
</script>

<!-- keydown nie wychodzi z komponentu: rodzic ma Enter = następna karta, a 1/2/space = akcje -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div class="space-y-3 border-t border-line pt-3" role="group" aria-label="Word memory" onkeydown={(e) => e.stopPropagation()}>
	<div class="space-y-2">
		{#if editing}
			<div class="space-y-2">
				<textarea
					bind:this={ta}
					bind:value={draft}
					class="field min-h-24 resize-y py-2 text-base leading-relaxed sm:text-sm"
					rows="3"
					maxlength={NOTE_MAX}
					placeholder="Your own note about this word…"
					aria-label="Your note"
					onkeydown={editorKey}
				></textarea>
				<div class="flex flex-wrap items-center gap-2">
					<button type="button" class="btn-primary h-9 px-4" onclick={saveEditor}>Save</button>
					<button type="button" class="btn h-9" onclick={cancelEditor}>Cancel</button>
					{#if showsCount(draft.length)}
						<span class="ml-auto text-xs text-faint tabular-nums">{draft.length}/{NOTE_MAX}</span>
					{/if}
				</div>
			</div>
		{:else if conflict && note}
			<div class="space-y-2 rounded-xl border border-line bg-sunken p-3 text-[13px]">
				<p class="font-medium">This note was changed on another device.</p>
				<div class="space-y-1.5">
					<div>
						<p class="text-xs text-faint">This device</p>
						{#if note.text}
							<p class="whitespace-pre-wrap text-ink [overflow-wrap:anywhere]">{note.text}</p>
						{:else}
							<p class="text-muted italic">no note</p>
						{/if}
					</div>
					<div>
						<p class="text-xs text-faint">Other device</p>
						{#if note.other}
							<p class="whitespace-pre-wrap text-ink [overflow-wrap:anywhere]">{note.other}</p>
						{:else}
							<p class="text-muted italic">deleted there</p>
						{/if}
					</div>
				</div>
				<div class="flex flex-wrap gap-2">
					<button type="button" class="btn h-9" onclick={() => onresolve('mine')}>Keep mine</button>
					<button type="button" class="btn h-9" onclick={() => onresolve('other')}>Use the other</button>
				</div>
			</div>
		{:else}
			{#if hasNote}
				<div class="space-y-1.5">
					<p class="whitespace-pre-wrap text-ink [overflow-wrap:anywhere]">{noteText}</p>
					<div class="flex flex-wrap items-center gap-1">
						<button bind:this={editBtn} type="button" class="btn-quiet h-9" onclick={openEditor}>Edit</button>
						<button type="button" class="btn-quiet h-9 hover:text-bad" onclick={deleteNote}>Delete</button>
					</div>
				</div>
			{:else}
				<div>
					<button bind:this={addBtn} type="button" class="btn-quiet h-9" onclick={openEditor}>Add a note</button>
				</div>
			{/if}
			{#if undoText !== null}
				<div class="flex flex-wrap items-center gap-x-1 text-xs text-muted" role="status">
					<span>Note deleted.</span>
					<button bind:this={undoBtn} type="button" class="btn-quiet h-9 text-xs" onclick={undoDelete}>Undo</button>
				</div>
			{/if}
		{/if}

		{#if note && note.status === 'waiting'}
			<p class="text-xs text-muted" role="status">Saved on this device, waiting to sync</p>
		{:else if note && note.status === 'failed'}
			<p class="text-xs text-bad [overflow-wrap:anywhere]" role="alert">{failedText(note.error)}</p>
		{/if}
	</div>

	{#if mistakesError}
		<div class="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl bg-bad-soft px-3 py-2 text-[13px] text-bad" role="alert">
			<span class="min-w-0 [overflow-wrap:anywhere]">Could not load past mistakes: {mistakesError}</span>
			<button type="button" class="btn-quiet h-9 text-bad hover:bg-bad-soft hover:text-bad" onclick={onshowmistakes}>Try again</button>
		</div>
	{:else if mistakes === null}
		{#if mistakesLoading}
			<div class="flex min-h-9 items-center gap-2 text-xs text-faint" aria-busy="true">
				<span class="h-3 w-3 animate-pulse rounded-full bg-line"></span>
				Loading past mistakes…
			</div>
		{:else}
			<div>
				<button type="button" class="btn-quiet h-9" onclick={onshowmistakes}>Past mistakes</button>
			</div>
		{/if}
	{:else if mistakes.length === 0}
		<p class="flex min-h-9 items-center text-xs text-faint">No earlier mistakes</p>
	{:else}
		<div class="space-y-1.5">
			<div class="flex items-baseline justify-between gap-2">
				<span class="label-caps">Past mistakes</span>
				{#if total > shown.length}
					<span class="text-xs text-faint">{total} in total</span>
				{/if}
			</div>
			<ul class="space-y-1">
				{#each shown as m, i (i)}
					<li class="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 rounded-lg bg-sunken px-2.5 py-1.5 text-[13px]">
						<span class="min-w-0 font-medium text-bad [overflow-wrap:anywhere]" lang={m.mode === 'recognize' ? undefined : lang}>{m.answer}</span>
						{#if showsExpected(m)}
							<span class="min-w-0 text-muted [overflow-wrap:anywhere]">→ <span class="font-medium text-ink" lang={m.mode === 'recognize' ? undefined : lang}>{m.expected?.trim()}</span></span>
						{/if}
						<span class="ml-auto shrink-0 text-xs text-faint">{mistakeMeta(m)}</span>
					</li>
				{/each}
			</ul>
		</div>
	{/if}
</div>
