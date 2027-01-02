import { load, save } from './storage';
import { session } from './session.svelte';
import type { Lang } from '../langs';
import { isTransient, outbox, type ReviewBody } from './outbox.svelte';
import { notes } from './notes.svelte';
import type { NoteView } from '../ui/WordMemory.svelte';
import { api, ApiError, type Definition, type AnswerMode, type AnswerPayload, type Mode, type ReviewPreview, type ReviewResult, type SessionItem, type SessionResponse, type ContrastLesson, type MixedUp, type MixedUpResponse, type PairPlan, type SessionSync, type Stats, type WordNote, type Chunks, type Cloze } from './api';

// ---------------------------------------------------------------------------
// Sesja nauki: dwa poziomy planowania.
//  - FSRS (API) decyduje, KTÓREGO DNIA słowo wraca.
//  - Ta kolejka decyduje, KIEDY W TEJ SESJI słowo wraca: po ilu innych kartach.
//
// Odstęp w kartach rośnie zależnie od tego, jak poszła odpowiedź (ocena 0–1 z API:
// poprawność × podpowiedzi × czas względem Twojej mediany). Szybko i dobrze → ×3,
// dobrze → ×2, wolno → ×1.5, z podpowiedzią → bez zmian, błąd → wraca za 2 karty.
//
// Nowe słowo kończy sesję po 3 dobrych odpowiedziach z rzędu; słowo z poprzednich dni
// po 1 dobrej (albo 2 z rzędu po błędzie). Do FSRS idzie pierwsza próba dnia
// (powtórki) albo podsumowanie sesji (nowe słowa: 0 błędów = Good, 1 = Hard, więcej = Again).
// ---------------------------------------------------------------------------

const NEW_WORD_STREAK = 3;
const RELEARN_STREAK = 2;
const UNDERSTAND_STREAK = 2; // słowo tylko do rozumienia: dwa razy podane znaczenie wystarczy

// Ile dobrych odpowiedzi z rzędu, zanim słowo zejdzie z sesji. Im więcej błędów, tym więcej trzeba.
function neededFor(isNew: boolean, isPractice: boolean, errors: number, understandOnly = false): number {
	if (isPractice) return Math.max(RELEARN_STREAK, Math.min(4, errors + 1));
	if (isNew) return Math.max(understandOnly ? UNDERSTAND_STREAK : NEW_WORD_STREAK, Math.min(4, errors + 1));
	if (errors === 0) return 1;
	return errors === 1 ? RELEARN_STREAK : 3;
}
const FIRST_GAP = 2;
const WRONG_GAP = 2;
const AHEAD = 2; // tyle następnych kart ma gotowe ćwiczenie
const VARIANT = 'mult-3/2/1.5/1';

export function gapMultiplier(score: number): number {
	if (score >= 0.95) return 3;
	if (score >= 0.75) return 2;
	if (score >= 0.5) return 1.5;
	return 1;
}

export interface Entry {
	key: string;
	item: SessionItem;
	mode: Mode;
	isNew: boolean;
	isPractice: boolean; // dogrywka: bez wpływu na FSRS
	isProbe?: boolean; // nowe słowo jako pytanie przed nauką (dobrze bez podpowiedzi → znane, od razu do FSRS)
	committed: boolean; // FSRS już dziś zaktualizowany
	streak: number;
	attempts: number;
	errors: number;
	gap: number;
	shownAtIndex: number | null; // numer karty w sesji, gdy była ostatnio pokazana
	shownAt: number | null;
}

// Słowa łatwe do pomylenia nie powinny iść jedno po drugim (perro/pero, быть/бить)
function levenshtein(a: string, b: string): number {
	const dp = Array.from({ length: b.length + 1 }, (_, i) => i);
	for (let i = 1; i <= a.length; i++) {
		let prev = dp[0];
		dp[0] = i;
		for (let j = 1; j <= b.length; j++) {
			const tmp = dp[j];
			dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
			prev = tmp;
		}
	}
	return dp[b.length];
}

function base(word: string): string {
	return word.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}

export function confusable(a: string, b: string): boolean {
	const x = base(a);
	const y = base(b);
	if (x === y) return true;
	if (Math.min(x.length, y.length) < 3) return false;
	return levenshtein(x, y) <= (Math.max(x.length, y.length) >= 6 ? 2 : 1);
}

const understandOnly = (e: Entry) => e.item.dualRecall ? e.isNew || e.mode === 'recognize' : e.item.goal === 'understand' && !e.item.definition.functionWord;

// Kolejność trybów dla nowego słowa: rozpoznanie → przywołanie → zdanie z luką; rzadkie słowo tylko rozpoznajemy
function newWordMode(entry: Entry): AnswerMode {
	if (entry.item.dualRecall) return 'recognize';
	if (entry.item.definition.functionWord) return 'chunk';
	if (understandOnly(entry)) return 'recognize';
	return (['recognize', 'produce', 'cloze'] as const)[Math.min(entry.streak, 2)];
}

// właściciel zapisanej kolejki (id użytkownika z tokenu), żeby nie pomieszać kont w jednej przeglądarce
function ownerId(): string | null {
	return session.userId;
}

function dayKey(): string {
	return new Date().toLocaleDateString('sv'); // RRRR-MM-DD w lokalnej strefie
}

const DECK_KEY = 'ld.deck';

interface SavedDeck {
	owner: string;
	day: string;
	queue: Entry[];
	shownCount: number;
	seq: number;
	sessionId: string;
	lastShown: { word: string; lang: string } | null;
	practiceScope?: 'today' | 'leeches' | null;
	practiceTotal?: number;
	practiceDone?: number;
	extra?: number;
}

const LESSON_EVERY = 12; // co tyle odpowiedzi może wejść test mylonej pary
const pairId = (p: MixedUp) => `${p.lang}:${p.words.join('|')}`;

class LearnState {
	queue = $state<Entry[]>([]);
	loading = $state(false);
	error = $state<string | null>(null);
	done = $state(false);
	reviewedThisSession = $state(0);
	correctThisSession = $state(0);
	finishedThisSession = $state(0);
	dueTotal = $state(0);
	// liczniki całego dnia z bazy + to, co doszło od ostatniego pobrania
	today = $state({ answers: 0, correct: 0, newWords: 0, finished: 0, minutes: 0 });
	newLeft = $state(0);
	// zaległe odłożone na kolejne dni przez dzienny limit; extra = ile uczeń dobrał dziś ponad limit
	postponed = $state(0);
	newPaused = $state(false);
	private extra = 0;

	async reviewMore(count = 20) {
		if (this.loading) return;
		this.extra += count;
		await this.fetchMore();
	}

	// ---- mylone pary: lekcja przygotowuje się w tle i wchodzi dopiero między kartami (nie przerywa pisania) ----
	lesson = $state<ContrastLesson | null>(null);
	mixedUp = $state<PairPlan[]>([]);
	pairsLoaded = $state(false);
	wrongTyped = $state(0); // wszystkie złe odpowiedzi pisane, 90 dni
	typed = $state({ recent: 0, previous: 0 });
	lessonLoading = $state<string | null>(null);
	lessonError = $state<string | null>(null);
	lessonRun = $state<{ done: number; total: number } | null>(null); // trening kilku par z rzędu
	private lessonQueue: MixedUp[] = [];
	private readyLesson: ContrastLesson | null = null;
	private prefetched = new Map<string, Promise<ContrastLesson>>();
	private autoLessons = 0; // ile testów może jeszcze dziś wejść między karty
	private sinceLesson = LESSON_EVERY / 2; // pierwszy po kilku odpowiedziach, nie od razu

	get duePairs(): PairPlan[] {
		return this.mixedUp.filter((p) => p.status === 'due');
	}

	private fetchLesson(pair: MixedUp): Promise<ContrastLesson> {
		const key = pairId(pair);
		const waiting = this.prefetched.get(key) ?? api<ContrastLesson>('/v2/exercise/contrast', { method: 'POST', body: { lang: pair.lang, words: pair.words } });
		this.prefetched.delete(key);
		return waiting;
	}

	private prefetchLesson(pair: MixedUp | undefined) {
		if (!pair || this.prefetched.has(pairId(pair))) return;
		const request = this.fetchLesson(pair);
		request.catch(() => undefined); // błąd pokaże się przy otwarciu lekcji
		this.prefetched.set(pairId(pair), request);
	}

	private async prepareLesson(pair: MixedUp) {
		if (this.lesson || this.readyLesson) return;
		this.sinceLesson = 0;
		const left = this.leaving();
		try {
			const ready = await this.fetchLesson(pair);
			if (left()) return;
			this.readyLesson = ready;
			if (!this.current) this.showReadyLesson();
		} catch (e) {
			console.warn('contrast lesson failed', e); // para zostaje na liście w Words › Mix-ups
		}
	}

	// co kilkanaście kart jeden test najgorszej pary, której termin minął
	private maybeLesson() {
		this.sinceLesson++;
		if (this.sinceLesson < LESSON_EVERY || this.autoLessons <= 0) return;
		const pair = this.duePairs.find((p) => !this.focusLang || p.lang === this.focusLang);
		if (!pair) return;
		this.autoLessons--;
		void this.prepareLesson(pair);
	}

	private showReadyLesson() {
		if (!this.readyLesson || this.lesson) return;
		this.lesson = this.readyLesson;
		this.readyLesson = null;
	}

	async runLessons(pairs: MixedUp[]) {
		if (this.lessonLoading || !pairs.length) return;
		this.lessonQueue = pairs.slice(1);
		this.lessonRun = pairs.length > 1 ? { done: 0, total: pairs.length } : null;
		await this.openLesson(pairs[0]);
	}

	private async openLesson(pair: MixedUp) {
		this.lessonLoading = pair.words.join('/');
		this.lessonError = null;
		this.prefetchLesson(this.lessonQueue[0]);
		const owner = ownerId();
		try {
			const lesson = await this.fetchLesson(pair);
			if (ownerId() !== owner) return;
			this.lesson = lesson;
		} catch (e) {
			if (ownerId() !== owner) return;
			this.lessonQueue = [];
			this.lessonRun = null;
			this.lessonError = `Could not prepare ${pair.words.join(' / ')}: ${e instanceof Error ? e.message : String(e)}`;
		} finally {
			if (ownerId() === owner) this.lessonLoading = null;
		}
	}

	// total = 0 oznacza pominięcie: para wraca za 3 dni bez zmiany postępu
	async finishLesson(correct: number, total: number) {
		const done = this.lesson;
		if (!done) return;
		const owner = ownerId();
		this.lesson = null;
		this.sinceLesson = 0;
		const next = this.lessonQueue.shift();
		if (this.lessonRun) this.lessonRun = next ? { ...this.lessonRun, done: this.lessonRun.done + 1 } : null;
		const saving = api('/v2/exercise/contrast/done', { method: 'POST', body: { lang: done.lang, words: done.words, correct, total } });
		const opening = next ? this.openLesson(next) : Promise.resolve();
		try {
			await saving;
			await opening;
			if (!next && ownerId() === owner) await this.loadMixedUp();
		} catch (e) {
			await opening;
			if (ownerId() !== owner) return;
			this.lessonError = `Could not save the result: ${e instanceof Error ? e.message : String(e)}`;
		}
	}

	async loadMixedUp() {
		const owner = ownerId();
		try {
			const res = await api<MixedUpResponse>('/v2/contrasts');
			if (ownerId() !== owner) return;
			this.mixedUp = res.pairs;
			this.wrongTyped = res.wrong;
			this.typed = res.typed;
			this.autoLessons = res.autoLeft;
			this.pairsLoaded = true;
		} catch (e) {
			if (ownerId() !== owner) return;
			this.lessonError = `Could not load your mix-ups: ${e instanceof Error ? e.message : String(e)}`;
		}
	}


	// Postęp dnia w słowach: zrobione / (zrobione + zaległe + nowe do wprowadzenia + doćwiczane).
	// Nie-committed powtórki w kolejce są już policzone w dueTotal (nie dublujemy ich),
	// natomiast nie-committed nowe słowa zostały odjęte od newLeft przez parametr pending.
	get progress(): { done: number; total: number; ratio: number } {
		const inQueueCommitted = this.queue.filter((e) => e.committed && !e.isPractice).length;
		const inQueuePendingNew = this.queue.filter((e) => e.isNew && !e.committed && !e.isPractice).length;
		const done = Math.max(0, this.today.finished - inQueueCommitted);
		const remaining = this.dueTotal + this.newLeft + inQueuePendingNew + inQueueCommitted;
		const total = done + remaining;
		return { done, total, ratio: total ? done / total : 1 };
	}

	get practiceCount(): number {
		return this.queue.filter((e) => e.isPractice).length;
	}

	get practiceProgress(): { done: number; total: number; left: number; ratio: number } {
		const left = this.practiceCount;
		const total = Math.max(this.practiceTotal, this.practiceDone + left);
		const done = Math.max(0, total - left);
		return { done, total, left, ratio: total ? done / total : 1 };
	}
	// ---- własne notatki do słów ----
	private owner: string | null = null; // ostatnie zalogowane konto: szkic zapisuje się też, gdy sesja właśnie wygasła

	// Czy w trakcie czekania na serwer kolejka przestała być tą samą (inne konto, nowy dzień)? Wtedy wynik do niej nie wraca.
	private leaving(): () => boolean {
		const owner = ownerId();
		const deck = this.sessionId;
		return () => this.sessionId !== deck || (ownerId() !== null && ownerId() !== owner);
	}

	private noteOwner(): string | null {
		return ownerId() ?? this.owner;
	}

	constructor() {
		this.owner = ownerId();
		session.onlogin = () => this.adoptAccount();
		notes.onsettled = (owner, id, note) => {
			if (owner === this.owner) this.setNote(id, note);
		};
	}

	private setNote(id: string, note: WordNote | null) {
		const stale = this.queue.filter((e) => e.item.definition.id === id && (e.item.note?.rev ?? null) !== (note?.rev ?? null));
		for (const e of stale) e.item.note = note;
		if (stale.length) this.persist();
	}

	noteOf(entry: Entry): NoteView | null {
		return notes.view(this.noteOwner(), entry.item.definition.id, entry.item.note ?? null);
	}

	saveNote(entry: Entry, text: string | null) {
		const owner = this.noteOwner();
		if (owner) void notes.save(owner, entry.item.definition.id, text, entry.item.note ?? null);
	}

	resolveNote(entry: Entry, keep: 'mine' | 'other') {
		const owner = this.noteOwner();
		if (owner) void notes.resolve(owner, entry.item.definition.id, keep);
	}

	get notesWaiting(): number {
		return notes.waiting(ownerId());
	}

	// odrzucone przez serwer; te z kart w kolejce pokazuje sama karta (tu zdradziłyby odpowiedź)
	get notesFailed() {
		const queued = new Set(this.queue.map((e) => e.item.definition.id));
		return notes.failed(ownerId()).filter((n) => !queued.has(n.id));
	}

	retryNotes() {
		void notes.retry(ownerId());
	}

	discardNote(id: string) {
		notes.discard(ownerId(), id);
	}

	private lastShown = $state<{ word: string; lang: string } | null>(null);
	private shownCount = 0;
	private seq = 0;
	private day: string = dayKey();
	private sessionId: string = crypto.randomUUID();

	// opcjonalne skupienie sesji na jednym języku (kliknięcie flagi w nagłówku)
	focusLang = $state<Lang | null>(null);

	private visibleQueue(): Entry[] {
		return this.focusLang ? this.queue.filter((e) => e.item.lang === this.focusLang) : this.queue;
	}

	setFocusLang(lang: Lang | null) {
		this.focusLang = this.focusLang === lang ? null : lang;
		if (!this.practiceMode && this.visibleQueue().length < 4) {
			void this.fetchMore();
		}
	}

	// pierwsza z kilku najbliższych kart, która nie myli się z poprzednią i (jeśli się da) jest w innym języku
	get current(): Entry | null {
		return this.pick(this.visibleQueue(), this.lastShown);
	}

	private pick(queue: Entry[], last: { word: string; lang: string } | null): Entry | null {
		const head = queue.slice(0, 4);
		if (!head.length) return null;
		if (!last) return head[0];
		const ok = (e: Entry) => !confusable(e.item.definition.word, last.word);
		return head.find((e) => ok(e) && e.item.lang !== last.lang) ?? head.find(ok) ?? head[0];
	}

	// Ćwiczenia z luką dla karty na ekranie i AHEAD następnych: zdanie jest gotowe, zanim karta się pokaże.
	// Tylko tyle, bo kolejka zmienia się po każdej odpowiedzi, a świeże zdanie wybiera serwer.
	private exercises = new Map<string, Promise<Cloze | Chunks>>();

	private exerciseKey(e: Entry): string {
		return [ownerId(), this.sessionId, e.key, e.mode, e.attempts].join('|');
	}

	exercise(e: Entry): Promise<Cloze | Chunks> {
		const key = this.exerciseKey(e);
		const ready = this.exercises.get(key);
		if (ready) return ready;
		const request = api<Cloze | Chunks>(`/v2/exercise/${e.mode === 'chunk' ? 'chunks' : 'cloze'}`, { method: 'POST', body: { definitionId: e.item.definition.id } });
		this.exercises.set(key, request);
		// po błędzie karta spróbuje sama, gdy się pokaże
		request.catch(() => this.exercises.get(key) === request && this.exercises.delete(key));
		return request;
	}

	// karta na ekranie i kilka następnych, w kolejności, w jakiej pokaże je `current`
	private upcoming(): Entry[] {
		const out: Entry[] = [];
		let rest = this.visibleQueue();
		let last = this.lastShown;
		while (out.length <= AHEAD) {
			const e = this.pick(rest, last);
			if (!e) break;
			out.push(e);
			rest = rest.filter((x) => x.key !== e.key);
			last = { word: e.item.definition.word, lang: e.item.lang };
		}
		return out;
	}

	prepareNext() {
		const cards = this.upcoming();
		const keep = new Set(cards.map((e) => this.exerciseKey(e)));
		for (const key of this.exercises.keys()) if (!keep.has(key)) this.exercises.delete(key);
		for (const e of cards.slice(1)) if (e.mode === 'cloze' || e.mode === 'chunk') void this.exercise(e).catch(() => undefined);
	}

	needed(entry: Entry): number {
		return neededFor(entry.isNew, entry.isPractice, entry.errors, understandOnly(entry));
	}

	// Dogrywka: dzisiejsze słabe słowa ('today') albo aktywne pijawki ('leeches'); FSRS bez zmian
	practiceMode = $state(false);
	practiceScope = $state<'today' | 'leeches' | null>(null);
	practiceEmpty = $state<string | null>(null);
	practiceTotal = $state(0);
	practiceDone = $state(0);

	async practice(scope: 'today' | 'leeches' = 'today') {
		if (this.loading) return;
		this.loading = true;
		this.error = null;
		this.practiceEmpty = null;
		const owner = ownerId();
		try {
			const exclude = this.queue.map((e) => e.item.definition.id).join(',');
			const langParam = this.focusLang ? `&lang=${this.focusLang}` : '';
			const mark = notes.mark();
			const res = await api<SessionResponse>(`/v2/practice?limit=20&scope=${scope}&exclude=${encodeURIComponent(exclude)}${langParam}`);
			if (ownerId() !== owner) return;
			const fresh = res.items.map((i) => this.wrap(i, mark));
			if (!fresh.length) {
				this.practiceEmpty = scope === 'leeches' ? 'No active leeches right now.' : "No weak words from today's session.";
				return;
			}
			const hadPractice = this.practiceCount > 0;
			this.practiceMode = true;
			this.practiceScope = scope;
			if (!hadPractice) {
				this.practiceDone = 0;
				this.practiceTotal = fresh.length;
			} else {
				this.practiceTotal = Math.max(this.practiceTotal, this.practiceDone + this.practiceCount) + fresh.length;
			}
			this.queue = [...fresh, ...this.queue];
			this.done = false;
			this.persist();
		} catch (e) {
			if (ownerId() !== owner) return;
			this.error = e instanceof Error ? e.message : String(e);
		} finally {
			this.loaded(owner);
		}
	}

	// Wyjście z dogrywki (leeches / drill): usuwa tylko karty dogrywki i wraca do zwykłej kolejki dnia
	exitPractice() {
		this.queue = this.queue.filter((e) => !e.isPractice);
		this.practiceMode = false;
		this.practiceScope = null;
		this.practiceEmpty = null;
		this.practiceTotal = 0;
		this.practiceDone = 0;
		this.afterChange();
	}

	// jeśli zakładka wisiała otwarta przez północ, czyścimy wczorajszą kolejkę i zaczynamy nowy dzień
	rolloverIfNeeded(): boolean {
		const today = dayKey();
		if (this.day === today) return false;
		this.reset();
		void this.fetchMore();
		return true;
	}

	// inne konto w tej samej karcie przeglądarki: nic z poprzedniego nie może zostać na ekranie
	private adoptAccount() {
		const owner = ownerId();
		if (this.owner !== null && this.owner !== owner) {
			this.reset();
			this.forgetPairs();
			this.forgetStats();
			this.focusLang = null;
			this.error = null;
		}
		this.owner = owner;
	}

	start() {
		this.adoptAccount();
		if (this.day !== dayKey()) this.reset();
		this.retryNotes();
		if (!this.queue.length) this.restore();
		void this.fetchMore();
	}

	// kolejka sesji przetrwa odświeżenie strony (ten sam użytkownik, ten sam dzień)
	private restore() {
		const saved = load<SavedDeck | null>(DECK_KEY, null);
		if (!saved || saved.owner !== ownerId() || saved.day !== dayKey()) {
			if (saved && saved.owner === ownerId() && saved.day !== dayKey()) save(DECK_KEY, null);
			return;
		}
		this.day = saved.day;
		this.queue = saved.queue;
		this.shownCount = saved.shownCount;
		this.seq = saved.seq;
		this.sessionId = saved.sessionId;
		this.lastShown = saved.lastShown;
		this.extra = saved.extra ?? 0;
		const left = saved.queue.filter((e) => e.isPractice).length;
		this.practiceMode = left > 0;
		this.practiceScope = left > 0 ? (saved.practiceScope ?? null) : null;
		this.practiceDone = left > 0 ? (saved.practiceDone ?? 0) : 0;
		this.practiceTotal = left > 0 ? Math.max(saved.practiceTotal ?? left, this.practiceDone + left) : 0;
	}

	private persist() {
		const owner = ownerId();
		// zalogowało się inne konto, a start() jeszcze nie wyczyścił kolejki poprzedniego
		if (!owner || (this.owner !== null && this.owner !== owner)) return;
		const deck: SavedDeck = {
			owner,
			day: this.day,
			queue: $state.snapshot(this.queue) as Entry[],
			shownCount: this.shownCount,
			seq: this.seq,
			sessionId: this.sessionId,
			lastShown: $state.snapshot(this.lastShown),
			practiceScope: this.practiceScope,
			practiceTotal: this.practiceTotal,
			practiceDone: this.practiceDone,
			extra: this.extra
		};
		save(DECK_KEY, deck);
	}

	// zdarzenie bez oceny (obejrzenie nowego słowa, pominięcie) — tylko do historii, błąd nie blokuje nauki
	private log(entry: Entry, event: 'seen' | 'skip') {
		void api('/v2/review', {
			method: 'POST',
			body: { definitionId: entry.item.definition.id, mode: entry.mode, event, commit: false, sessionId: this.sessionId, attempt: entry.attempts }
		}).catch(() => undefined);
	}

	stop() {}

	// odpowiedzi czekające na sieć
	get waitingToSync(): number {
		return outbox.count(ownerId());
	}

	// wróciła sieć / wracamy do aplikacji: najpierw zaległe odpowiedzi, potem uzgodnienie kolejki
	async reconnect(): Promise<void> {
		void notes.flush(ownerId()); // niezależnie od odpowiedzi: jedno nie wstrzymuje drugiego
		if (!(await outbox.flush(ownerId()))) return;
		if (this.queue.length) await this.syncQueue();
		else if (this.error) await this.fetchMore();
	}

	async fetchMore() {
		if (this.loading) return;
		this.loading = true;
		this.error = null;
		const owner = ownerId();
		try {
			// zaległe odpowiedzi najpierw, żeby serwer nie podał znów kart, które już zrobiliśmy; te wciąż niewysłane wykluczamy
			await outbox.flush(owner);
			if (ownerId() !== owner) return;
			const exclude = [...new Set([...this.queue.map((e) => e.item.definition.id), ...outbox.definitionIds(owner)])].join(',');
			const pendingByLang = new Map<string, number>();
			for (const e of this.queue) if (e.isNew && !e.committed) pendingByLang.set(e.item.lang, (pendingByLang.get(e.item.lang) ?? 0) + 1);
			const pending = [...pendingByLang].map(([l, n]) => `${l}:${n}`).join(',');
			const langParam = this.focusLang ? `&lang=${this.focusLang}` : '';
			const mark = notes.mark();
			const res = await api<SessionResponse>(`/v2/session?limit=20&exclude=${encodeURIComponent(exclude)}&pending=${encodeURIComponent(pending)}&extra=${this.extra}${langParam}`);
			if (ownerId() !== owner) return;
			this.dueTotal = res.stats.dueTotal;
			this.today = res.today;
			this.postponed = res.stats.postponed ?? 0;
			this.newPaused = res.stats.newPaused ?? false;
			this.newLeft = Object.values(res.stats.newLeft).reduce((x, y) => x + y, 0);
			this.dropStale(res.staleIds ?? []);
			const have = new Set([...this.queue.map((e) => e.item.definition.id), ...outbox.definitionIds(owner)]);
			const fresh = res.items.filter((i) => !have.has(i.definition.id)).map((i) => this.wrap(i, mark));
			this.queue = [...this.queue, ...fresh];
			this.done = this.visibleQueue().length === 0;
			this.persist();
		} catch (e) {
			if (ownerId() !== owner) return;
			// bez sieci uczymy się dalej z tego, co jest w kolejce; błąd pokazujemy dopiero, gdy nie ma czego pokazać
			if (isTransient(e) && this.visibleQueue().length) console.warn('session refill failed', e);
			else this.error = e instanceof Error ? e.message : String(e);
		} finally {
			this.loaded(owner);
		}
	}

	// Koniec pobierania. Gdy w trakcie zalogowało się inne konto, jego start() nic nie pobrał (loading): pobieramy teraz.
	private loaded(owner: string | null) {
		this.loading = false;
		const now = ownerId();
		if (now && now !== owner) void this.fetchMore();
	}

	// Usuwa karty zrobione na innym urządzeniu. Zostają: dogrywka (nie zależy od terminu) i karty zapisane
	// już tutaj (committed) — one mają termin w przyszłości, ale w tej sesji wciąż je utrwalamy.
	private dropStale(ids: string[]): boolean {
		const stale = new Set(ids);
		const left = this.queue.filter((e) => e.isPractice || e.committed || !stale.has(e.item.definition.id));
		if (left.length === this.queue.length) return false;
		this.queue = left;
		return true;
	}

	// Poprawiony wpis słownika podmienia stary w zapisanej kolejce; karta na ekranie zmieni się, gdy wróci następnym razem
	private correct(definitions: Definition[]) {
		const shown = this.current?.item.definition.id;
		const byId = new Map(definitions.filter((d) => d.id !== shown).map((d) => [d.id, d]));
		const old = this.queue.filter((e) => {
			const d = byId.get(e.item.definition.id);
			return d && JSON.stringify(d) !== JSON.stringify(e.item.definition);
		});
		for (const e of old) e.item.definition = byId.get(e.item.definition.id)!;
		if (old.length) this.persist();
	}

	private syncing = false;

	// Powrót do aplikacji (telefon ↔ komputer): uzgodnij kolejkę z tym, co zrobiono gdzie indziej.
	// Błąd sieci nie przeszkadza w nauce — kolejka uzgodni się przy następnym powrocie albo pobraniu kart.
	async syncQueue(): Promise<void> {
		if (this.syncing || this.loading || !this.queue.length || this.waitingToSync) return;
		this.syncing = true;
		try {
			const owner = ownerId();
			// wszystkie karty: dropStale i tak pomija dogrywkę oraz zapisane tutaj, a notatki dotyczą każdej
			const ids = [...new Set(this.queue.map((e) => e.item.definition.id))].slice(0, 500);
			const mark = notes.mark();
			const res = await api<SessionSync>('/v2/session/sync', { method: 'POST', body: { ids, lang: this.focusLang ?? undefined, extra: this.extra } });
			if (ownerId() !== owner) return;
			this.dueTotal = res.stats.dueTotal;
			this.postponed = res.stats.postponed ?? 0;
			this.today = res.today;
			if (res.notes) {
				// karta na ekranie zostaje przy swojej wersji: ktoś może ją właśnie edytować, a nowszą wykryje zapis
				const shown = this.current?.item.definition.id;
				for (const id of ids) if (id !== shown) this.setNote(id, notes.fresh(owner, id, res.notes[id] ?? null, mark));
			}
			this.correct(res.definitions ?? []);
			if (this.dropStale(res.staleIds)) this.afterChange();
		} catch (e) {
			console.warn('queue sync failed', e);
		} finally {
			this.syncing = false;
		}
	}

	private wrap(raw: SessionItem, mark: number): Entry {
		const item = { ...raw, note: notes.fresh(ownerId(), raw.definition.id, raw.note ?? null, mark) };
		return {
			key: `${item.definition.id}:${this.seq++}`,
			item,
			mode: item.kind === 'new' && item.probe ? item.probeSkill === 'active' ? (item.definition.functionWord ? 'chunk' : 'cloze') : (!item.dualRecall && item.definition.functionWord ? 'chunk' : 'recognize') : item.mode,
			isNew: item.kind === 'new',
			isProbe: item.kind === 'new' && Boolean(item.probe),
			isPractice: item.kind === 'practice',
			committed: false,
			streak: 0,
			attempts: 0,
			errors: 0,
			gap: FIRST_GAP,
			shownAtIndex: null,
			shownAt: null
		};
	}

	private take(entry: Entry): Entry[] {
		this.shownCount++;
		this.lastShown = { word: entry.item.definition.word, lang: entry.item.lang };
		return this.queue.filter((e) => e.key !== entry.key);
	}

	private reinsert(rest: Entry[], entry: Entry, position: number) {
		// przy filtrze języka licz odstęp względem widocznych kart tego języka
		let at = Math.min(position, rest.length);
		if (this.focusLang) {
			let seen = 0;
			at = rest.length;
			for (let i = 0; i < rest.length; i++) {
				if (rest[i].item.lang === this.focusLang) {
					if (seen >= position) {
						at = i;
						break;
					}
					seen++;
				}
			}
		}
		entry.shownAtIndex = this.shownCount;
		entry.shownAt = Date.now();
		this.queue = [...rest.slice(0, at), entry, ...rest.slice(at)];
	}

	private afterChange() {
		this.showReadyLesson();
		this.persist();
		const visible = this.visibleQueue();
		if (visible.length < 6 && !this.practiceMode) void this.fetchMore();
		if (!this.queue.some((e) => e.isPractice) && this.practiceMode) {
			this.practiceMode = false;
			this.practiceScope = null;
			this.practiceTotal = 0;
			this.practiceDone = 0;
			this.done = visible.length === 0;
		}
	}

	// Karta "nowe słowo": "Got it" = zaczynamy ćwiczyć, "Already know it" = od razu do FSRS jako Easy
	// Zapis odpowiedzi. 404 = definicji już nie ma (np. scalony duplikat "Das" → "das") — karta z zapisanej kolejki
	// znika zamiast blokować sesję; kanoniczna karta przyjdzie z serwera przy następnym pobraniu.
	// Bez sieci odpowiedź czeka w outboxie, a sesja idzie dalej z ostrożną oceną (dobrze → ×2, źle → wraca szybko).
	// null = wywołujący nic już nie zmienia: karta zniknęła albo kolejka należy do kogoś innego.
	private async reviewOrDrop(entry: Entry, body: ReviewBody): Promise<ReviewResult | null> {
		const left = this.leaving();
		try {
			const res = await outbox.send(ownerId(), body);
			if (left()) return null;
			return res ?? { score: body.correct ? 0.75 : 0, rating: Number(body.rating ?? (body.correct ? 3 : 1)), committed: Boolean(body.commit), card: null };
		} catch (e) {
			if (!(e instanceof ApiError && e.status === 404)) throw e;
			if (left()) return null;
			this.queue = this.take(entry);
			this.afterChange();
			return null;
		}
	}

	async learned(entry: Entry, alreadyKnown: boolean): Promise<void> {
		if (alreadyKnown) {
			if (!(await this.reviewOrDrop(entry, { definitionId: entry.item.definition.id, mode: 'learn', commit: true, rating: 4, sessionId: this.sessionId, attempt: 0 }))) return;
			this.queue = this.take(entry);
			this.finishedThisSession++;
			this.today.finished++;
			this.today.newWords++;
		} else {
			this.log(entry, 'seen');
			const rest = this.take(entry);
			const next: Entry = { ...entry, mode: newWordMode(entry), gap: FIRST_GAP };
			this.reinsert(rest, next, FIRST_GAP);
		}
		this.afterChange();
	}

	// Co odpowiedź znaczy dla karty i co wyślemy. Bez zmian stanu: używa tego zapis i podgląd skutku.
	private plan(entry: Entry, p: AnswerPayload) {
		const attempts = entry.attempts + 1;
		const streak = p.correct ? entry.streak + 1 : 0;
		const errors = entry.errors + (p.correct ? 0 : 1);
		const graduates = p.correct && streak >= neededFor(entry.isNew, entry.isPractice, errors, understandOnly(entry));

		// do FSRS: powtórka → pierwsza próba dnia; nowe słowo → przy zakończeniu, z oceną za całą sesję
		let commit = false;
		let rating: number | undefined;
		if (!entry.isNew && !entry.isPractice && !entry.committed) commit = true;
		if (entry.isNew && graduates) {
			commit = true;
			rating = errors === 0 ? 3 : errors === 1 ? 2 : 1;
		}
		// próba: znasz słowo (dobrze, bez podpowiedzi) → od razu do FSRS jako Easy; nie → zwykła nauka
		const knownOnProbe = Boolean(entry.isProbe) && p.correct && p.hintLevel === 0;
		if (entry.isProbe) {
			commit = knownOnProbe;
			rating = knownOnProbe ? 4 : undefined;
		}

		const MAX_GAP_MS = 86_400_000;
		const rawGapMs = entry.shownAt === null ? undefined : Date.now() - entry.shownAt;
		const gapMs = rawGapMs !== undefined && rawGapMs >= 0 && rawGapMs <= MAX_GAP_MS ? rawGapMs : undefined;

		const body: ReviewBody = {
				definitionId: entry.item.definition.id,
				mode: entry.mode,
				correct: p.correct,
				hintLevel: p.hintLevel,
				answer: p.answer,
				expected: p.expected,
				prompt: p.prompt,
				shownTranslation: p.shownTranslation,
				judgement: p.judgement,
				sentenceSource: p.sentenceSource,
				timeTakenMs: Math.min(Math.max(0, p.timeTakenMs), 3_600_000),
				shownAt: p.shownAt,
				answeredAt: p.answeredAt,
				wallTimeMs: p.wallTimeMs === undefined ? undefined : Math.min(Math.max(0, p.wallTimeMs), MAX_GAP_MS),
				pausedMs: p.pausedMs === undefined ? undefined : Math.min(Math.max(0, p.pausedMs), MAX_GAP_MS),
				pauseCount: p.pauseCount,
				commit,
				practice: entry.isPractice,
				rating,
				sessionId: this.sessionId,
				attempt: attempts,
				gapCards: entry.shownAtIndex === null ? undefined : this.shownCount - entry.shownAtIndex,
				gapMs,
				variant: VARIANT,
				probe: entry.isProbe || undefined,
				probeSkill: entry.isProbe ? entry.item.probeSkill : undefined
		};
		return { attempts, streak, errors, graduates, commit, knownOnProbe, body };
	}

	// Skutek odpowiedzi z ekranu dla pamięci i terminu; nic nie zapisuje
	preview(entry: Entry, p: AnswerPayload): Promise<ReviewPreview> {
		return api<ReviewPreview>('/v2/review/preview', { method: 'POST', body: this.plan(entry, p).body, timeoutMs: 15_000 });
	}

	async answer(entry: Entry, p: AnswerPayload): Promise<ReviewResult> {
		const { attempts, streak, errors, graduates, commit, knownOnProbe, body } = this.plan(entry, p);
		const res = await this.reviewOrDrop(entry, body);
		if (!res) return { score: null, rating: 0, committed: false, card: null };
		void notes.flush(ownerId());
		if (res.contrast) void this.prepareLesson(res.contrast);
		else this.maybeLesson();

		this.reviewedThisSession++;
		this.today.answers++;
		this.today.minutes += Math.min(p.timeTakenMs, 120_000) / 60_000;
		if (p.correct) {
			this.correctThisSession++;
			this.today.correct++;
		}
		if (commit && !entry.committed) {
			this.today.finished++;
			if (entry.isNew) this.today.newWords++;
			else this.dueTotal = Math.max(0, this.dueTotal - 1);
		}
		const rest = this.take(entry);

		if (entry.isProbe) {
			// znane → już w FSRS (Easy); nieznane → tylko dowód dla modelu: słowo wraca do puli i zostanie nauczone,
			// gdy przyjdzie jego kolej wg wartości (nie wypycha łatwiejszych nieznanych słów)
			this.queue = rest;
			if (knownOnProbe) this.finishedThisSession++;
			this.afterChange();
			return res;
		}

		if (graduates) {
			this.queue = rest;
			this.finishedThisSession++;
			if (entry.isPractice) this.practiceDone++;
		} else {
			const score = res.score ?? 0;
			const gap = p.correct ? Math.max(FIRST_GAP, Math.round(entry.gap * gapMultiplier(score))) : WRONG_GAP;
			const next: Entry = {
				...entry,
				attempts,
				streak,
				errors,
				gap,
				committed: entry.committed || commit,
				// po błędzie łatwiejsze pytanie; nowe słowo idzie dalej ścieżką rozpoznanie → przywołanie → luka
				mode: entry.item.dualRecall
					? 'recognize'
					: entry.item.definition.functionWord
						? 'chunk'
						: !p.correct
							? 'recognize'
							: entry.isNew
								? newWordMode({ ...entry, streak })
								: entry.item.mode
			};
			this.reinsert(rest, next, gap);
		}
		this.afterChange();
		return res;
	}

	// zadanie było błędne: bez kary, słowo wraca za chwilę z innym ćwiczeniem
	voidAnswer(entry: Entry) {
		if (!this.queue.some((e) => e.key === entry.key)) return;
		void api('/v2/review', {
			method: 'POST',
			body: { definitionId: entry.item.definition.id, mode: entry.mode, event: 'invalid', commit: false, sessionId: this.sessionId, attempt: entry.attempts }
		}).catch(() => undefined);
		const rest = this.take(entry);
		this.reinsert(rest, { ...entry, key: `${entry.item.definition.id}:${this.seq++}` }, FIRST_GAP);
		this.afterChange();
	}

	skip(entry: Entry) {
		if (!this.queue.some((e) => e.key === entry.key)) return;
		this.log(entry, 'skip');
		const rest = this.queue.filter((e) => e.key !== entry.key);
		this.queue = [...rest, entry];
		this.persist();
	}

	// pary, lekcje i ich kolejka należą do konta: wynik cudzej lekcji poszedłby z tokenem nowego
	private forgetPairs() {
		this.mixedUp = [];
		this.pairsLoaded = false;
		this.wrongTyped = 0;
		this.typed = { recent: 0, previous: 0 };
		this.lessonLoading = null;
		this.lessonError = null;
		this.lessonRun = null;
		this.lessonQueue = [];
		this.prefetched.clear();
		this.autoLessons = 0;
	}

	// liczniki i dzienny limit poprzedniego konta: bez sieci zostałyby na ekranie nowego
	private forgetStats() {
		this.dueTotal = 0;
		this.newLeft = 0;
		this.postponed = 0;
		this.newPaused = false;
		this.today = { answers: 0, correct: 0, newWords: 0, finished: 0, minutes: 0 };
	}

	reset() {
		this.queue = [];
		this.done = false;
		this.reviewedThisSession = 0;
		this.correctThisSession = 0;
		this.finishedThisSession = 0;
		this.lastShown = null;
		this.shownCount = 0;
		this.extra = 0;
		this.lesson = null;
		this.readyLesson = null;
		this.day = dayKey();
		this.sessionId = crypto.randomUUID();
		save(DECK_KEY, null);
		this.practiceMode = false;
		this.practiceScope = null;
		this.practiceEmpty = null;
		this.practiceTotal = 0;
		this.practiceDone = 0;
	}
}

export const learn = new LearnState();

export async function loadStats(): Promise<Stats> {
	return api<Stats>('/v2/stats');
}
