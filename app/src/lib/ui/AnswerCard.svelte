<script lang="ts">
	import { api, ApiError, errorMessage, type AnswerMode, type AnswerPayload, type Chunk, type Chunks, type Cloze, type Definition, type Verdict } from '../state/api';
	import * as Sentry from '@sentry/browser';
	import { LANG_FLAG, LANG_NAME, type Lang } from '../langs';
	import { session } from '../state/session.svelte';
	import LangBadge from './LangBadge.svelte';
	import Speak from './Speak.svelte';
	import WordImage from './WordImage.svelte';
	import Kbd from './Kbd.svelte';
	import Mic from './Mic.svelte';
	import RussianKeyboard from './RussianKeyboard.svelte';
	import ReportDialog, { type ReportAction } from './ReportDialog.svelte';
	import { applyInsertedText, convertAsciiBeforeCursor, deleteBeforeCursor, insertAtCursor } from '../russianKeyboard';
	import { cardReview } from '../cardReview';
	import { maskWord } from '../mask';
	import { detectScriptMismatch } from '../script';
	import { ActiveTimer, type TimingSnapshot } from '../timer';
	import { autoSpeak, stopSpeaking } from '../media';
	import { prefs } from '../state/prefs.svelte';
	import { learn, type Entry } from '../state/learn.svelte';
	import WordNotes from './WordNotes.svelte';

	let showBackup = $state(false);
	const backupLang = $derived.by(() => {
		const nl = session.me?.nativeLanguage;
		if (!nl || nl === via || nl === definition.lang) return null;
		return definition.translation[nl] ? nl : null;
	});
	$effect(() => {
		definition.id;
		showBackup = false;
	});

	// Każde pytanie wymaga odpowiedzi (wpisanej albo powiedzianej) — bez samooceny.
	// recognize: słowo → znaczenie; produce: znaczenie → słowo; cloze: luka w zdaniu; chunk: luka w typowym zwrocie.
	// via = język objaśnień; mono = pytamy w języku nauki (dobrze utrwalone słowo / zaawansowany język / angielski po angielsku),
	// tłumaczenie na via jest wtedy tylko drugą podpowiedzią.
	let {
		definition,
		via,
		mono,
		mode,
		streak,
		needed,
		attempt = 0,
		entry,
		onanswer,
		onvoid
	}: {
		definition: Definition;
		via: Lang;
		mono: boolean;
		mode: AnswerMode;
		streak: number;
		needed: number;
		attempt?: number;
		entry?: Entry; // karta z kolejki: jej notatka i pomyłki
		onanswer: (p: AnswerPayload) => Promise<unknown>;
		// zadanie okazało się błędne: nie liczymy odpowiedzi
		onvoid: () => void;
	} = $props();

	let cloze = $state<Cloze | null>(null);
	let chunk = $state<Chunk | null>(null);
	let chunkSource = $state<Chunks | null>(null);
	let loadError = $state<string | null>(null);
	let answer = $state('');
	let hints = $state(0);
	let checking = $state(false);
	let sending = $state(false);
	let verdict = $state<Verdict | null>(null);
	let checkError = $state<string | null>(null);
	let sendError = $state<string | null>(null);
	let input: HTMLInputElement | undefined = $state();
	let touch = $state(false);
	let timerPaused = $state(false);
	let timing: TimingSnapshot | null = null;

	const initialPause = () => {
		if (typeof document === 'undefined') return null;
		if (document.hidden) return 'hidden' as const;
		if (!document.hasFocus()) return 'blur' as const;
		return null;
	};

	const timer = new ActiveTimer({
		initiallyPaused: initialPause(),
		onStateChange: (paused) => (timerPaused = paused)
	});

	// stoper aktywnego czasu: pauza przy zmianie zakładki/okna, uśpieniu i po 30 s bezczynności
	$effect(() => {
		let lastMouseMove = 0;
		const onVis = () => (document.hidden ? timer.pause('hidden') : document.hasFocus() && timer.resume());
		const onBlur = () => timer.pause('blur');
		const onFocus = () => {
			if (!document.hidden) timer.resume();
		};
		const onActivity = () => timer.activity();
		const onMouseMove = () => {
			const now = Date.now();
			if (now - lastMouseMove < 1000) return;
			lastMouseMove = now;
			timer.activity();
		};
		const id = setInterval(() => timer.tick(), 1000);
		document.addEventListener('visibilitychange', onVis);
		window.addEventListener('blur', onBlur);
		window.addEventListener('focus', onFocus);
		window.addEventListener('keydown', onActivity, { passive: true });
		window.addEventListener('pointerdown', onActivity, { passive: true });
		window.addEventListener('touchstart', onActivity, { passive: true });
		window.addEventListener('mousemove', onMouseMove, { passive: true });
		return () => {
			clearInterval(id);
			document.removeEventListener('visibilitychange', onVis);
			window.removeEventListener('blur', onBlur);
			window.removeEventListener('focus', onFocus);
			window.removeEventListener('keydown', onActivity);
			window.removeEventListener('pointerdown', onActivity);
			window.removeEventListener('touchstart', onActivity);
			window.removeEventListener('mousemove', onMouseMove);
		};
	});

	// wykrycie ekranu dotykowego dla mobilnej klawiatury rosyjskiej (inputmode="none")
	$effect(() => {
		const mq = window.matchMedia('(pointer: coarse)');
		const update = () => (touch = mq.matches);
		update();
		mq.addEventListener('change', update);
		return () => mq.removeEventListener('change', update);
	});

	const example = $derived(definition.examples[0]);
	const bridge = $derived(via !== definition.lang); // czy jest tłumaczenie na inny język
	const native = $derived(via);
	const target = $derived(definition.definition[definition.lang] ?? '');
	// przywołanie: definicja jest pytaniem, więc bez samego słowa w treści (po odpowiedzi pokazujemy pełną)
	const question = $derived(maskWord(definition.definition[mono ? definition.lang : native] ?? '', definition.word, mono ? definition.lang : native, definition.lang));
	// samo „has” nie mówi, czy chodzi o tiene, czy ha; przetłumaczony przykład to pokazuje i nie zdradza słowa
	const context = $derived(!mono && bridge ? (example?.[native] ?? '') : '');
	const answerLang = $derived<Lang>(mode === 'recognize' && !mono ? via : definition.lang);
	// tłumaczenie widać od razu w trybie dwujęzycznym, w jednojęzycznym dopiero po 2. podpowiedzi
	const showTranslation = $derived(!mono || !bridge || hints >= 2);
	const ready = $derived(mode === 'cloze' ? Boolean(cloze) : mode === 'chunk' ? Boolean(chunk) : true);
	const ruActive = $derived(answerLang === 'ru' && !verdict && !loadError && ready);
	const ruMode = $derived(ruActive ? prefs.ruKeyboard : 'off');
	const useTouchRuKeyboard = $derived(ruActive && touch && (ruMode === 'phonetic' || ruMode === 'jcuken'));
	// lekki pasek znaków specjalnych dla hiszpańskiego i niemieckiego
	const ACCENT_CHARS: Partial<Record<Lang, readonly string[]>> = {
		es: ['á', 'é', 'í', 'ó', 'ú', 'ü', 'ñ', '¿', '¡'],
		de: ['ä', 'ö', 'ü', 'ß']
	};
	const accentChars = $derived(!verdict && !loadError && ready ? (ACCENT_CHARS[answerLang] ?? null) : null);
	const expected = $derived(
		mode === 'recognize'
			? mono
				? target
				: (definition.translation[native] ?? '')
			: mode === 'cloze'
				? (cloze?.answer ?? definition.word)
				: mode === 'chunk'
					? (chunk?.answer ?? definition.word)
					: definition.word
	);
	const promptText = $derived(
		mode === 'recognize'
			? definition.word
			: mode === 'cloze'
				? (cloze?.sentence ?? '')
				: mode === 'chunk'
					? (chunk?.gapped ?? '')
					: mono
						? question
						: `${definition.translation[native]} — ${question}${context ? ` (as in: ${context})` : ''}`
	);
	// Własna notatka przed odpowiedzią tylko na życzenie. Może zawierać całą odpowiedź, więc kosztuje tyle co obie podpowiedzi.
	const note = $derived(entry ? learn.noteOf(entry) : null);
	let noteShown = $state(false);
	const hintLevel = $derived(Math.min(1, (hints + (noteShown ? 2 : 0)) * 0.35));
	function showNote() {
		if (verdict || checking) return;
		noteShown = true;
		input?.focus();
	}
	// podpowiedź: najpierw obraz i kontekst, potem coraz więcej liter
	const letters = $derived(hints < 1 || (mode === 'recognize' && mono) ? '' : expected.slice(0, Math.max(1, Math.ceil(expected.length * (hints === 1 ? 0.2 : 0.5)))) + '…');
	const label = $derived(
		{ recognize: mono ? 'explain it (or a synonym)' : 'what does it mean?', produce: 'say it in', cloze: 'fill the gap', chunk: 'complete the phrase' }[mode]
	);

	$effect(() => {
		const id = definition.id;
		cloze = null;
		chunk = null;
		loadError = null;
		if (mode === 'cloze') {
			api<Cloze>('/v2/exercise/cloze', { method: 'POST', body: { definitionId: id } })
				.then((c) => {
					cloze = c;
					timing = null;
					timer.reset(initialPause());
				})
				.catch((e) => (loadError = errorMessage(e)));
		} else if (mode === 'chunk') {
			api<Chunks>('/v2/exercise/chunks', { method: 'POST', body: { definitionId: id } })
				.then((c) => {
					chunkSource = c;
					// kolejność ustala serwer: najpierw zwroty, których jeszcze nie widziałeś; bez niej (zwroty ze słownika) rotacja po próbach
					chunk = c.chunks.length ? c.chunks[c.ordered ? 0 : attempt % c.chunks.length] : null;
					if (!chunk) loadError = 'No phrases for this word';
					timing = null;
					timer.reset(initialPause());
				})
				.catch((e) => (loadError = errorMessage(e)));
		}
	});

	$effect(() => {
		if (input && ready && !verdict) input.focus();
	});

	// skąd zdanie: zapisujemy przy odpowiedzi, a po niej mówimy, dlaczego akurat takie
	let breakdown = $state<{literal: string; natural: string; explanation: string}>();
	let followUp = $state('');
	let replies = $state<{question: string; answer: string}[]>([]);
	let explaining = $state(false);
	let explainFailed = $state(false);
	async function explain(question?: string) {
		if (explaining) return;
		explaining = true;
		explainFailed = false;
		try {
			const result = await api<NonNullable<typeof breakdown>>('/v2/exercise/explain', { method: 'POST', body: { definitionId: definition.id, sentence: fullSentence, question }, timeoutMs: 60000 });
			if (question) {
				replies.push({ question, answer: result.explanation });
				followUp = '';
			} else breakdown = result;
		} catch {
			explainFailed = true;
		} finally {
			explaining = false;
		}
	}
	const shown = $derived(mode === 'chunk' ? chunk : mode === 'cloze' ? cloze : null);
	const sentenceSource = $derived(shown ? (chunkSource?.source === 'examples' ? 'examples' : shown.source) : undefined);
	const origin = $derived(sentenceSource === 'own' ? 'From a text you wrote' : null);

	// zdanie w języku nauki z uzupełnioną luką (do przeczytania po odpowiedzi)
	const fullSentence = $derived(
		mode === 'chunk' && chunk
			? chunk.text
			: mode === 'cloze' && cloze
				? cloze.sentence.replace('___', cloze.answer)
				: example?.[definition.lang]
	);

	// tłumaczenie tego zdania — czytane po nim, żeby było jasne, co słowo w nim robi (przy nauce jednojęzycznej byłoby
	// to drugi raz to samo zdanie, więc wtedy go nie czytamy)
	const sentenceTranslation = $derived(
		mode === 'chunk' && chunk ? chunk.translation : mode === 'cloze' && cloze ? cloze.translation : example?.[native]
	);

	// rozpoznanie: przeczytaj słowo od razu (słuchanie + czytanie); w innych trybach to zdradziłoby odpowiedź
	$effect(() => {
		if (mode !== 'recognize' || !prefs.autoRead) return;
		void autoSpeak([{ lang: definition.lang, text: definition.word }]);
		return () => stopSpeaking();
	});

	// po sprawdzeniu: poprawna forma, potem całe zdanie
	$effect(() => {
		if (!verdict || !prefs.autoRead) return;
		const word = answerLang === definition.lang ? verdict.correctForm : definition.word;
		void autoSpeak([
			{ lang: definition.lang, text: word },
			{ lang: definition.lang, text: fullSentence },
			{ lang: native, text: native === definition.lang ? undefined : sentenceTranslation }
		]);
	});

	// zły układ klawiatury: ostrzegamy przed oceną (nic nie wysyłamy, zegar chodzi dalej); znika po poprawieniu tekstu
	let blockedAnswer = $state<string | null>(null);
	const scriptMismatch = $derived(!verdict && blockedAnswer !== null && blockedAnswer === answer ? detectScriptMismatch(answer, answerLang, expected) : null);

	async function check() {
		if (checking || verdict || !ready) return;
		if (detectScriptMismatch(answer, answerLang, expected)) {
			blockedAnswer = answer;
			if (!useTouchRuKeyboard) input?.focus();
			return;
		}
		checking = true;
		checkError = null;
		timing ??= timer.freeze();
		try {
			const result = await api<Verdict>('/v2/check', {
				method: 'POST',
				body: { definitionId: definition.id, answer, expected, prompt: promptText, translation: shownTranslation(), direction: mode === 'recognize' ? 'meaning' : 'form', answerLang, exercise: shownExercise() }
			});
			if (result.alternative) tryAnother(result);
			else verdict = result;
		} catch (e) {
			checkError = errorMessage(e);
		} finally {
			checking = false;
		}
	}

	// Odpowiedź też tu pasuje, ale ćwiczymy inne słowo: nic nie zapisujemy, uczeń próbuje dalej z czasem od nowa
	const alternatives = $state<{ answer: string; feedback: string }[]>([]);
	const alternative = $derived(alternatives.at(-1));
	function tryAnother(result: Verdict) {
		alternatives.push({ answer, feedback: result.feedback });
		answer = '';
		timing = null;
		timer.reset(initialPause());
	}
	$effect(() => {
		if (alternative && !checking && !useTouchRuKeyboard) input?.focus();
	});

	// tłumaczenie zdania, które uczeń ma teraz na ekranie — sędzia ocenia odpowiedź względem niego
	let copied = $state(false);
	let manualCopy = $state('');
	async function copyCard() {
		if (!verdict) return;
		const text = cardReview({
			language: definition.lang, answerLanguage: answerLang, replyLanguage: session.me?.nativeLanguage ?? via,
			task: label, prompt: promptText, translation: shownTranslation(), answer, alternatives, verdict, expected, word: definition.word,
			hints: [
				...(hints && letters ? [`Hint — ${letters} (${expected.length} letters)`] : []),
				...(hints && mode === 'recognize' && example ? [`Example hint — ${example[definition.lang]}`] : []),
				...(mono && bridge && hints >= 2 && !shown ? [`Translation hint — ${definition.translation[native]}`] : []),
				...(noteShown ? ['Personal note used'] : [])
			],
			details: [
				bridge ? definition.translation[native] : undefined, definition.definition[native], target,
				backupLang && showBackup ? definition.translation[backupLang] : undefined,
				backupLang && showBackup ? definition.definition[backupLang] : undefined,
				fullSentence, sentenceTranslation,
				breakdown?.literal, breakdown?.natural, breakdown?.explanation,
				...replies.flatMap(r => [r.question, r.answer])
			]
		});
		try {
			await navigator.clipboard.writeText(text);
			manualCopy = '';
			copied = true;
			setTimeout(() => copied = false, 2000);
		} catch {
			copied = false;
			manualCopy = text;
		}
	}

	function shownTranslation(): string | undefined {
		if (!showTranslation) return undefined;
		return (mode === 'chunk' ? chunk?.translation : mode === 'cloze' ? cloze?.translation : undefined) || undefined;
	}

	// dlaczego ćwiczenie jest z przykładu słownikowego zamiast od AI
	function fallbackLabel(err: string | undefined): string {
		if (!err) return 'dictionary example';
		if (/invalid exercise|no usable/i.test(err)) return 'dictionary example (AI exercise failed quality checks)';
		if (/429|quota|insufficient|credit/i.test(err)) return 'dictionary example (AI credits exhausted)';
		return 'dictionary example (AI unavailable)';
	}

	// ćwiczenie z cache, które jest na ekranie (do usunięcia, gdy błędne)
	function shownExercise() {
		if (mode === 'chunk' && chunk) return { kind: 'chunk' as const, text: chunk.text };
		if (mode === 'cloze' && cloze) return { kind: 'cloze' as const, text: cloze.sentence };
		return undefined;
	}

	// zgłoszenie problemu: okno z kategorią, komentarzem i wyborem (tylko raport / nie licz / usuń ćwiczenie)
	let reportOpen = $state(false);
	function openReport() {
		stopSpeaking();
		timer.pause('blur'); // czas w oknie zgłoszenia nie jest czasem odpowiedzi
		reportOpen = true;
	}
	function closeReport() {
		reportOpen = false;
		if (!document.hidden && document.hasFocus()) timer.resume();
		if (!verdict) input?.focus();
	}
	function reported(action: ReportAction) {
		if (action !== 'report') onvoid();
	}
	const reportContext = $derived({
		definitionId: definition.id,
		mode,
		exercise: shownExercise(),
		shown: {
			word: definition.word,
			prompt: promptText,
			expected,
			sentence: fullSentence,
			translation: sentenceTranslation,
			imagePrompt: definition.functionWord ? undefined : example?.image_prompt,
			answer: answer || undefined,
			verdictCorrect: verdict ? verdict.correct : undefined,
			correctForm: verdict?.correctForm,
			feedback: verdict?.feedback || undefined,
			hints: String(hints),
			noteShown
		}
	});

	async function submit(correct: boolean) {
		if (sending) return;
		sending = true;
		sendError = null;
		try {
			stopSpeaking();
			const snap = timing ?? timer.freeze();
			await onanswer({
				correct,
				hintLevel,
				answer,
				expected,
				prompt: promptText.slice(0, 500),
				shownTranslation: shownTranslation()?.slice(0, 500),
				sentenceSource,
				judgement: verdict?.grammatical !== undefined && verdict.sameMeaning !== undefined && verdict.targetHit !== undefined
					? { grammatical: verdict.grammatical, sameMeaning: verdict.sameMeaning, targetHit: verdict.targetHit }
					: undefined,
				timeTakenMs: snap.timeTakenMs,
				shownAt: snap.shownAt,
				answeredAt: snap.answeredAt,
				wallTimeMs: snap.wallTimeMs,
				pausedMs: snap.pausedMs,
				pauseCount: snap.pauseCount
			});
		} catch (e) {
			sendError = errorMessage(e);
			// 400/5xx przy zapisie odpowiedzi to błąd kontraktu lub serwera — zgłaszamy do Bugsinka (bez błędów sieci/offline)
			if (e instanceof ApiError && (e.status === 400 || e.status >= 500)) {
				Sentry.captureException(e, { tags: { action: 'save_review', status: String(e.status), mode } });
			}
			sending = false;
		}
	}

	function useHint() {
		if (verdict || hints >= 2) return;
		hints += 1;
		input?.focus();
	}

	// gdy przełączamy się na wbudowaną klawiaturę dotykową, schowaj ewentualnie otwartą klawiaturę systemową
	$effect(() => {
		if (useTouchRuKeyboard && input && document.activeElement === input) {
			input.blur();
		}
	});

	function applyEdit(nextValue: string, nextCursor: number) {
		if (input) {
			input.value = nextValue;
			input.setSelectionRange(nextCursor, nextCursor);
		}
		answer = nextValue;
	}

	function onbeforeinput(e: InputEvent) {
		if (ruMode === 'off' || e.inputType !== 'insertText' || !e.data || !e.cancelable || !input) return;
		const start = input.selectionStart ?? input.value.length;
		const end = input.selectionEnd ?? input.value.length;
		const res = applyInsertedText(input.value, start, end, e.data, ruMode);
		if (!res.changed) return;
		e.preventDefault();
		applyEdit(res.value, res.cursor);
	}

	function convertImeFallback() {
		if (ruMode === 'off' || !input) return;
		const pos = input.selectionStart ?? input.value.length;
		const res = convertAsciiBeforeCursor(input.value, pos, ruMode);
		if (!res.changed) return;
		applyEdit(res.value, res.cursor);
	}

	function oninput(e: Event) {
		if (e instanceof InputEvent) {
			if (e.isComposing) return;
			if (e.inputType && (!e.inputType.startsWith('insert') || e.inputType === 'insertFromPaste')) return;
		}
		convertImeFallback();
	}

	function insertVirtual(ch: string) {
		if (!input || verdict || checking || !ready) return;
		const start = input.selectionStart ?? answer.length;
		const end = input.selectionEnd ?? answer.length;
		const res = insertAtCursor(answer, start, end, ch);
		applyEdit(res.value, res.cursor);
		input.focus({ preventScroll: true });
	}

	function backspaceVirtual() {
		if (!input || verdict || checking || !ready) return;
		const start = input.selectionStart ?? answer.length;
		const end = input.selectionEnd ?? answer.length;
		const res = deleteBeforeCursor(answer, start, end);
		applyEdit(res.value, res.cursor);
		input.focus({ preventScroll: true });
	}

	// ponowne odtworzenie audio skrótem Alt+R (przed odpowiedzią: tylko w recognize, po odpowiedzi: poprawna forma + zdanie)
	function replayAudio() {
		if (verdict) {
			const word = answerLang === definition.lang ? verdict.correctForm : definition.word;
			void autoSpeak([
				{ lang: definition.lang, text: word },
				{ lang: definition.lang, text: fullSentence }
			]);
		} else if (mode === 'recognize') {
			void autoSpeak([{ lang: definition.lang, text: definition.word }]);
		}
	}

	function onkeydown(e: KeyboardEvent) {
		if (e.altKey && e.code === 'KeyH') {
			e.preventDefault();
			useHint();
			return;
		}
		if (e.altKey && e.code === 'KeyR') {
			e.preventDefault();
			replayAudio();
			return;
		}
		if (e.key !== 'Enter') return;
		e.preventDefault();
		// bezpieczne dla IME (w tym Safari z bugiem kolejności compositionend/keydown)
		if (e.isComposing || e.keyCode === 229) return;
		if (!verdict) void check();
		else if (verdict.exerciseBroken) onvoid();
		else void submit(verdict.correct);
	}

	function spoken(text: string) {
		answer = text;
		void check();
	}
</script>

<svelte:window
	onkeydown={(e) => {
		if (e.altKey && e.code === 'KeyR') {
			e.preventDefault();
			replayAudio();
			return;
		}
		if (verdict && e.key === 'Enter' && !(e.target instanceof HTMLElement && e.target.closest('input, textarea, button, a, summary'))) {
			if (verdict.exerciseBroken) onvoid();
			else void submit(verdict.correct);
		}
	}}
/>

<article class="space-y-4 sm:space-y-5">
	<div class="flex items-center justify-between gap-2">
		<span class="label-caps">
			{label}{#if mode === 'produce'}<span class="ml-1.5"><LangBadge lang={definition.lang} /></span>{/if}
			{#if timerPaused && !verdict}<span class="ml-1.5 rounded-full bg-warn-soft px-2 py-0.5 text-[11px] text-warn" title="Timer paused while away — starts again when you interact">paused</span>{/if}
		</span>
		<span class="flex items-center gap-2">
			<span class="flex gap-1" title="Correct in a row: {streak}/{needed}">
				{#each Array(needed) as _, i (i)}<span class="h-1.5 w-4 rounded-full {i < streak ? 'bg-ok' : 'bg-line'}"></span>{/each}
			</span>
			<LangBadge lang={definition.lang} big />
		</span>
	</div>

	{#if verdict}
		<div class="relative float-right ml-2 -mt-2">
			<span role="status" class="absolute right-0 top-full text-xs text-ok">{copied ? 'Copied' : ''}</span>
			<button type="button" class="btn-quiet h-10 w-10 !p-0" aria-label="Copy card and answers for ChatGPT" title="Copy card and answers for ChatGPT" onclick={copyCard}>
				<svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round">
					<rect x="8" y="8" width="13" height="13" rx="2" />
					<path d="M5 16a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2" />
				</svg>
			</button>
		</div>
		{#if manualCopy}
			<label class="block clear-both text-sm">Clipboard unavailable. Select and copy the text below.
				<textarea class="field w-full" rows="5" readonly value={manualCopy} onfocus={(e) => e.currentTarget.select()}></textarea>
			</label>
		{/if}
	{/if}

	{#if !ready && !loadError}
		<div class="h-16 animate-pulse rounded-xl bg-sunken"></div>
	{:else if loadError}
		<p class="notice-bad">Could not build the exercise: {loadError}</p>
	{:else if mode === 'recognize'}
		<div class="flex items-center gap-2">
			<h2 class="text-4xl font-semibold tracking-tight sm:text-5xl">{definition.word}</h2>
			<Speak lang={definition.lang} text={definition.word} />
		</div>
		{#if hints >= 1 && example}<p class="text-muted">{example[definition.lang]}</p>{/if}
	{:else if mode === 'produce'}
		{#if mono}
			<p class="text-xl leading-snug font-medium sm:text-2xl">{question}</p>
			{#if bridge && hints >= 2}<p class="text-muted">≈ {definition.translation[native]}</p>{/if}
		{:else}
			<p class="text-2xl leading-snug font-semibold tracking-tight sm:text-3xl">{definition.translation[native]}</p>
			<p class="text-muted">{question}</p>
			{#if context}<p class="text-[15px] text-ink">“{context}”</p>{/if}
		{/if}
	{:else if mode === 'cloze' && cloze}
		<p class="text-2xl leading-snug font-medium">{cloze.sentence}</p>
		{#if showTranslation}<p class="text-[15px] text-muted">{cloze.translation}</p>{/if}
		{#if cloze.source === 'examples'}<p class="text-xs text-faint" title={cloze.aiError}>{fallbackLabel(cloze.aiError)}</p>{/if}
	{:else if mode === 'chunk' && chunk}
		<p class="text-2xl leading-snug font-medium">{chunk.gapped}</p>
		{#if showTranslation}<p class="text-[15px] text-muted">{chunk.translation}</p>{/if}
		{#if chunkSource?.source === 'examples'}<p class="text-xs text-faint" title={chunkSource.aiError}>{fallbackLabel(chunkSource.aiError)}</p>{/if}
	{/if}

	{#if hints >= 1 && !verdict}
		{#if !definition.functionWord}<WordImage prompt={example?.image_prompt} />{/if}
		<div class="space-y-1 rounded-xl bg-accent-soft px-4 py-3 text-sm">
			{#if mode === 'cloze' && cloze?.hint}<p>{cloze.hint}</p>{/if}
			{#if mode === 'recognize' && mono}
				{#if example}<p>{example[definition.lang]}</p>{/if}
				{#if hints >= 2 && bridge}<p class="font-mono">≈ <span class="font-semibold text-accent-ink">{definition.translation[native]}</span></p>{/if}
				{#if hints < 2 && bridge}<p class="text-faint">one more hint shows the translation</p>{/if}
			{:else}
				<p class="font-mono">
					hint: <span class="font-semibold text-accent-ink">{letters}</span>
					<span class="text-faint">({expected.length} letters{hints < 2 ? ' · one more hint shows half' : ''})</span>
				</p>
			{/if}
		</div>
	{/if}

	{#if !loadError}
		<!-- jedno pole: odpowiedź i przyciski we wspólnej ramce -->
		<div class="composer">
			<input
				bind:this={input}
				bind:value={answer}
				{onkeydown}
				{onbeforeinput}
				{oninput}
				oncompositionend={convertImeFallback}
				disabled={Boolean(verdict) || checking || !ready}
				class="h-12 min-w-0 flex-1 basis-full bg-transparent px-3 text-lg outline-none placeholder:text-faint sm:basis-0"
				placeholder={mode === 'recognize' ? (mono ? `explain in ${LANG_FLAG[definition.lang]} or give a synonym…` : `meaning in ${LANG_FLAG[native]}…`) : `type in ${LANG_FLAG[definition.lang]}…`}
				autocomplete="off"
				autocorrect="off"
				autocapitalize="off"
				spellcheck="false"
				inputmode={useTouchRuKeyboard ? 'none' : undefined}
				lang={answerLang}
			/>
			{#if !verdict}
				<Mic lang={answerLang} onresult={spoken} onlistening={(active) => timer.setRecording(active)} disabled={checking || !ready} />
				<button class="btn h-12 shrink-0 rounded-xl" onclick={useHint} disabled={hints >= 2} title="Hint (Alt+H) — lowers the score">Hint{hints ? ` ${hints}/2` : ''}</button>
				<button class="btn-primary h-12 flex-1 rounded-xl px-6 text-sm sm:flex-none" onclick={check} disabled={checking || !ready}>{checking ? '…' : 'Check'}<Kbd k="⏎" /></button>
			{/if}
		</div>
		{#if ruActive}
			<RussianKeyboard {touch} disabled={checking} onchar={insertVirtual} onbackspace={backspaceVirtual} onsubmit={() => void check()} />
		{:else if accentChars}
			<div class="flex flex-wrap gap-1">
				{#each accentChars as ch (ch)}
					<button
						type="button"
						tabindex="-1"
						disabled={checking}
						class="flex h-9 min-w-9 cursor-pointer items-center justify-center rounded-lg bg-sunken px-2 text-[15px] text-ink transition-colors select-none hover:bg-line active:scale-95 active:bg-accent active:text-on-accent disabled:opacity-50"
						style="touch-action: manipulation"
						onpointerdown={(e) => {
							e.preventDefault();
							insertVirtual(ch);
						}}
					>
						{ch}
					</button>
				{/each}
			</div>
		{/if}
	{/if}

	{#if note?.text && !verdict && !loadError && ready}
		{#if noteShown}
			<p class="rounded-xl bg-accent-soft px-4 py-3 text-sm break-words whitespace-pre-wrap">{note.text}</p>
		{:else}
			<button type="button" class="btn-quiet" onclick={showNote} disabled={checking} title="Counts as two hints — lowers the score">Show my note (counts as a hint)</button>
		{/if}
	{/if}

	{#if scriptMismatch}
		<p role="alert" class="rounded-xl bg-warn-soft px-4 py-3 text-sm text-warn">
			Wrong alphabet / keyboard layout — switch to {scriptMismatch.wanted === 'cyrillic' ? 'Cyrillic (RU)' : 'Latin'} and try again. Not counted.
			<span class="font-mono">{scriptMismatch.chars.join(' ')}</span>
		</p>
	{/if}

	{#if alternative && !verdict}
		<p role="status" class="rounded-xl bg-accent-soft px-4 py-3 text-sm">
			<span class="font-semibold text-accent-ink">“{alternative.answer}” fits too</span> — but we are practising another word. Try again, not counted.
			{#if alternative.feedback}<span class="mt-1 block text-muted">{alternative.feedback}</span>{/if}
		</p>
	{/if}

	{#if checkError}
		<p class="notice-bad">Check failed: {checkError}</p>
		<div class="flex gap-2">
			<button class="btn flex-1" onclick={() => submit(false)}>I was wrong</button>
			<button class="btn flex-1" onclick={() => submit(true)}>I was right</button>
		</div>
	{/if}

	{#if verdict?.exerciseBroken}
		<div class="space-y-2 rounded-xl bg-warn-soft p-4 text-sm">
			<p class="font-semibold text-warn">This exercise was broken</p>
			<p>The expected answer “{expected}” does not really fit. It has been removed and this answer does not count.</p>
			{#if verdict.feedback}<p class="text-muted">{verdict.feedback}</p>{/if}
		</div>
		<button class="btn-primary h-12 w-full rounded-xl text-sm" onclick={() => { stopSpeaking(); onvoid(); }}>Next<Kbd k="⏎" /></button>
	{:else if verdict}
		<div class="space-y-2 rounded-xl p-4 {verdict.correct ? 'bg-ok-soft' : 'bg-bad-soft'}">
			<div class="flex flex-wrap items-center gap-2">
				<span class="font-semibold {verdict.correct ? 'text-ok' : 'text-bad'}">{verdict.correct ? 'Correct' : 'Not quite'}</span>
				<span class="text-lg font-medium">{verdict.correctForm}</span>
				{#if answerLang === definition.lang}<Speak lang={definition.lang} text={verdict.correctForm} />{/if}
			</div>

			{#if verdict.grammatical !== undefined && verdict.sameMeaning !== undefined && verdict.targetHit !== undefined}
				<div class="flex flex-wrap gap-3 text-sm">
					<span>Grammar {verdict.grammatical ? '✓' : '✗'}</span>
					<span>Meaning {verdict.sameMeaning ? '✓' : '✗'}</span>
					<span>Target word {verdict.targetHit ? '✓' : '✗'}</span>
				</div>
			{/if}
			{#if verdict.feedback}<p class="text-sm">{verdict.feedback}</p>{/if}
			{#if verdict.by === 'fallback'}<p class="text-xs text-faint" title={verdict.aiError}>checked without AI (AI unavailable)</p>{/if}
		</div>
		<!-- po odpowiedzi: obraz i pełny obraz słowa, żeby utrwalić połączenie -->
		<!-- jeden obraz na słowo (z cache), nie na zdanie; słowa funkcyjne nie mają sensownego obrazu -->
		{#if !definition.functionWord}<WordImage prompt={example?.image_prompt} />{/if}
		<div class="space-y-1.5 rounded-xl bg-sunken p-4 text-sm">
			<div class="flex flex-wrap items-center gap-2">
				<span class="text-base font-semibold">{definition.word}</span>
				<Speak lang={definition.lang} text={definition.word} />
				{#if bridge}<span class="text-accent-ink">{definition.translation[native]}</span>{/if}
				{#if backupLang && !showBackup}
					<button
						type="button"
						class="btn-quiet ml-auto h-8 text-xs"
						aria-label="Show the translation in {LANG_NAME[backupLang]}"
						title="Show the translation in {LANG_NAME[backupLang]}"
						onclick={() => (showBackup = true)}
					>
						{LANG_FLAG[backupLang]}
					</button>
				{/if}
			</div>
			{#if backupLang && showBackup}
				<p class="text-xs text-muted">
					<span class="mr-1">{LANG_FLAG[backupLang]}</span><span class="font-medium text-ink">{definition.translation[backupLang]}</span>{#if definition.definition[backupLang]} — {definition.definition[backupLang]}{/if}
				</p>
			{/if}
			{#if mono || !bridge}<p class="text-muted">{target}</p>{/if}
			{#if mode === 'chunk' && chunk}
				<div class="flex items-center gap-2"><span>{chunk.text}</span><Speak lang={definition.lang} text={chunk.text} label="Play phrase" /></div>
			{:else if mode === 'cloze' && cloze && fullSentence}
				<div class="flex items-center gap-2"><span>{fullSentence}</span><Speak lang={definition.lang} text={fullSentence} label="Play sentence" /></div>
				<p class="text-muted">{cloze.translation}</p>
			{:else if example}
				<div class="flex items-center gap-2"><span>{example[definition.lang]}</span><Speak lang={definition.lang} text={example[definition.lang]} label="Play example" /></div>
				{#if bridge}<p class="text-muted">{example[native]}</p>{/if}
			{/if}
			<a href="/grammar" target="_blank" rel="noopener" class="text-sm text-accent-ink">Grammar reference ↗</a>
			{#if breakdown}
				<div class="space-y-1 rounded-xl bg-sunken p-3 text-sm">
					<p><strong>Word by word</strong> · {breakdown.literal}</p>
					<p><strong>Natural meaning</strong> · {breakdown.natural}</p>
					<p>{breakdown.explanation}</p>
					{#each replies as reply}
						<p class="pt-2 font-semibold">{reply.question}</p>
						<p>{reply.answer}</p>
					{/each}
					<form class="flex gap-2 pt-2" onsubmit={(e) => { e.preventDefault(); if (followUp.trim()) void explain(followUp.trim()); }}>
						<input class="field min-w-0 flex-1" aria-label="Ask about this sentence" placeholder="Why this form?" maxlength="300" bind:value={followUp} disabled={explaining} />
						<button class="btn" type="submit" disabled={explaining || !followUp.trim()}>{explaining ? 'Asking…' : 'Ask'}</button>
					</form>
					{#if explainFailed}<p role="alert">Could not answer. Try again.</p>{/if}
				</div>
			{:else if fullSentence}
				<button class="btn-quiet" type="button" disabled={explaining} onclick={() => explain()}>{explaining ? 'Explaining…' : explainFailed ? 'Explanation unavailable. Retry' : 'Explain this sentence'}</button>
			{/if}
			{#if origin}<p class="text-[13px] text-faint">{origin}</p>{/if}
		</div>
		{#if entry}<WordNotes {entry} wrong={!verdict.correct} />{/if}
		{#if sendError}<p class="notice-bad">Could not save the answer: {sendError}</p>{/if}
		<div class="actions-bar">
			{#if !verdict.correct}
				<button class="btn h-12 rounded-xl" onclick={() => submit(true)} disabled={sending} title="Count it as correct">I was right</button>
			{/if}
			<button class="btn-primary h-12 flex-1 rounded-xl text-sm" onclick={() => submit(verdict!.correct)} disabled={sending}>Next<Kbd k="⏎" /></button>
		</div>
	{/if}

	{#if !verdict?.exerciseBroken}
		<div class="flex justify-end">
			<button class="btn-quiet h-8 text-xs" onclick={openReport} title="Report a problem with this card (grammar, translation, image…)">Report a problem</button>
		</div>
	{/if}
	{#if reportOpen}
		<ReportDialog context={reportContext} canVoid onclose={closeReport} ondone={reported} />
	{/if}
</article>
