import { load, save } from './storage';
import { session } from './session.svelte';
import { api, type AnswerMode, type AnswerPayload, type Mode, type ReviewResult, type SessionItem, type SessionResponse, type Stats } from './api';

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

// Ile dobrych odpowiedzi z rzędu, zanim słowo zejdzie z sesji. Im więcej błędów, tym więcej trzeba.
function neededFor(isNew: boolean, isPractice: boolean, errors: number): number {
	if (isPractice) return Math.max(RELEARN_STREAK, Math.min(4, errors + 1));
	if (isNew) return Math.max(NEW_WORD_STREAK, Math.min(4, errors + 1));
	if (errors === 0) return 1;
	return errors === 1 ? RELEARN_STREAK : 3;
}
const FIRST_GAP = 2;
const WRONG_GAP = 2;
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

// Kolejność trybów dla nowego słowa: rozpoznanie → przywołanie → zdanie z luką
function newWordMode(entry: Entry): AnswerMode {
	if (entry.item.definition.functionWord) return 'chunk';
	return (['recognize', 'produce', 'cloze'] as const)[Math.min(entry.streak, 2)];
}

// właściciel zapisanej kolejki (id użytkownika z tokenu), żeby nie pomieszać kont w jednej przeglądarce
function ownerId(): string | null {
	try {
		const payload = session.token?.split('.')[1];
		return payload ? (JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))) as { sub: string }).sub : null;
	} catch {
		return null;
	}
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
}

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

	// Postęp dnia w słowach: zrobione / (zrobione + zaległe + nowe do wprowadzenia + to, co jeszcze w kolejce).
	// Słowo z kolejki, które już poszło do FSRS, ale jeszcze je doćwiczasz, liczy się jako niezrobione.
	get progress(): { done: number; total: number; ratio: number } {
		const inQueueCommitted = this.queue.filter((e) => e.committed && !e.isPractice).length;
		const done = Math.max(0, this.today.finished - inQueueCommitted);
		const remaining = this.dueTotal + this.newLeft + this.queue.filter((e) => !e.isPractice).length;
		const total = done + remaining;
		return { done, total, ratio: total ? done / total : 1 };
	}
	private lastShown = $state<{ word: string; lang: string } | null>(null);
	private shownCount = 0;
	private seq = 0;
	private sessionId: string = crypto.randomUUID();

	// pierwsza z kilku najbliższych kart, która nie myli się z poprzednią i (jeśli się da) jest w innym języku
	get current(): Entry | null {
		const head = this.queue.slice(0, 4);
		if (!head.length) return null;
		const last = this.lastShown;
		if (!last) return head[0];
		const ok = (e: Entry) => !confusable(e.item.definition.word, last.word);
		return head.find((e) => ok(e) && e.item.lang !== last.lang) ?? head.find(ok) ?? head[0];
	}

	needed(entry: Entry): number {
		return neededFor(entry.isNew, entry.isPractice, entry.errors);
	}

	// Dogrywka: słowa, które dziś poszły słabo; ćwiczymy do skutku, FSRS bez zmian
	practiceMode = $state(false);

	async practice() {
		if (this.loading) return;
		this.loading = true;
		this.error = null;
		this.practiceMode = true;
		try {
			const exclude = this.queue.map((e) => e.item.definition.id).join(',');
			const res = await api<SessionResponse>(`/v2/practice?limit=20&exclude=${encodeURIComponent(exclude)}`);
			const fresh = res.items.map((i) => this.wrap(i));
			this.queue = [...this.queue, ...fresh];
			this.done = this.queue.length === 0;
			this.persist();
			void this.prefetch(fresh);
		} catch (e) {
			this.error = e instanceof Error ? e.message : String(e);
		} finally {
			this.loading = false;
		}
	}

	start() {
		if (!this.queue.length) this.restore();
		void this.fetchMore();
	}

	// kolejka sesji przetrwa odświeżenie strony (ten sam użytkownik, ten sam dzień)
	private restore() {
		const saved = load<SavedDeck | null>(DECK_KEY, null);
		if (!saved || saved.owner !== ownerId() || saved.day !== dayKey()) return;
		this.queue = saved.queue;
		this.shownCount = saved.shownCount;
		this.seq = saved.seq;
		this.sessionId = saved.sessionId;
		this.lastShown = saved.lastShown;
	}

	private persist() {
		const owner = ownerId();
		if (!owner) return;
		const deck: SavedDeck = {
			owner,
			day: dayKey(),
			queue: $state.snapshot(this.queue) as Entry[],
			shownCount: this.shownCount,
			seq: this.seq,
			sessionId: this.sessionId,
			lastShown: $state.snapshot(this.lastShown)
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

	async fetchMore() {
		if (this.loading) return;
		this.loading = true;
		this.error = null;
		try {
			const exclude = this.queue.map((e) => e.item.definition.id).join(',');
			const pendingByLang = new Map<string, number>();
			for (const e of this.queue) if (e.isNew && !e.committed) pendingByLang.set(e.item.lang, (pendingByLang.get(e.item.lang) ?? 0) + 1);
			const pending = [...pendingByLang].map(([l, n]) => `${l}:${n}`).join(',');
			const res = await api<SessionResponse>(`/v2/session?limit=20&exclude=${encodeURIComponent(exclude)}&pending=${encodeURIComponent(pending)}`);
			this.dueTotal = res.stats.dueTotal;
			this.today = res.today;
			this.newLeft = Object.values(res.stats.newLeft).reduce((x, y) => x + y, 0);
			const have = new Set(this.queue.map((e) => e.item.definition.id));
			const fresh = res.items.filter((i) => !have.has(i.definition.id)).map((i) => this.wrap(i));
			this.queue = [...this.queue, ...fresh];
			this.done = this.queue.length === 0;
			this.persist();
			void this.prefetch([...this.queue]);
		} catch (e) {
			this.error = e instanceof Error ? e.message : String(e);
		} finally {
			this.loading = false;
		}
	}

	// zwroty dla słów funkcyjnych generuje AI (kilka sekund) — robimy to zawczasu, API trzyma je w cache
	private async prefetch(entries: Entry[]) {
		for (const e of entries) {
			if (!e.item.definition.functionWord) continue;
			await api('/v2/exercise/chunks', { method: 'POST', body: { definitionId: e.item.definition.id } }).catch(() => undefined);
		}
	}

	private wrap(item: SessionItem): Entry {
		return {
			key: `${item.definition.id}:${this.seq++}`,
			item,
			mode: item.mode,
			isNew: item.kind === 'new',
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
		const at = Math.min(position, rest.length);
		entry.shownAtIndex = this.shownCount;
		entry.shownAt = Date.now();
		this.queue = [...rest.slice(0, at), entry, ...rest.slice(at)];
	}

	private afterChange() {
		this.persist();
		if (this.queue.length < 6 && !this.practiceMode) void this.fetchMore();
		if (this.queue.length === 0 && this.practiceMode) {
			this.practiceMode = false;
			this.done = true;
		}
	}

	// Karta "nowe słowo": "Got it" = zaczynamy ćwiczyć, "Already know it" = od razu do FSRS jako Easy
	async learned(entry: Entry, alreadyKnown: boolean): Promise<void> {
		if (alreadyKnown) {
			await api<ReviewResult>('/v2/review', {
				method: 'POST',
				body: { definitionId: entry.item.definition.id, mode: 'learn', commit: true, rating: 4, sessionId: this.sessionId, attempt: 0 }
			});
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

	async answer(entry: Entry, p: AnswerPayload): Promise<ReviewResult> {
		const attempts = entry.attempts + 1;
		const streak = p.correct ? entry.streak + 1 : 0;
		const errors = entry.errors + (p.correct ? 0 : 1);
		const graduates = p.correct && streak >= neededFor(entry.isNew, entry.isPractice, errors);

		// do FSRS: powtórka → pierwsza próba dnia; nowe słowo → przy zakończeniu, z oceną za całą sesję
		let commit = false;
		let rating: number | undefined;
		if (!entry.isNew && !entry.isPractice && !entry.committed) commit = true;
		if (entry.isNew && graduates) {
			commit = true;
			rating = errors === 0 ? 3 : errors === 1 ? 2 : 1;
		}

		const res = await api<ReviewResult>('/v2/review', {
			method: 'POST',
			body: {
				definitionId: entry.item.definition.id,
				mode: entry.mode,
				correct: p.correct,
				hintLevel: p.hintLevel,
				answer: p.answer,
				expected: p.expected,
				timeTakenMs: p.timeTakenMs,
				shownAt: p.shownAt,
				answeredAt: p.answeredAt,
				wallTimeMs: p.wallTimeMs,
				pausedMs: p.pausedMs,
				pauseCount: p.pauseCount,
				commit,
				rating,
				sessionId: this.sessionId,
				attempt: attempts,
				gapCards: entry.shownAtIndex === null ? undefined : this.shownCount - entry.shownAtIndex,
				gapMs: entry.shownAt === null ? undefined : Date.now() - entry.shownAt,
				variant: VARIANT
			}
		});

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
		}
		const rest = this.take(entry);

		if (graduates) {
			this.queue = rest;
			this.finishedThisSession++;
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
				mode: entry.item.definition.functionWord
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
		void api('/v2/review', {
			method: 'POST',
			body: { definitionId: entry.item.definition.id, mode: entry.mode, event: 'invalid', commit: false, sessionId: this.sessionId, attempt: entry.attempts }
		}).catch(() => undefined);
		const rest = this.take(entry);
		this.reinsert(rest, { ...entry, key: `${entry.item.definition.id}:${this.seq++}` }, FIRST_GAP);
		this.afterChange();
	}

	skip(entry: Entry) {
		this.log(entry, 'skip');
		const rest = this.queue.filter((e) => e.key !== entry.key);
		this.queue = [...rest, entry];
		this.persist();
	}

	reset() {
		this.queue = [];
		this.done = false;
		this.reviewedThisSession = 0;
		this.correctThisSession = 0;
		this.finishedThisSession = 0;
		this.lastShown = null;
		this.sessionId = crypto.randomUUID();
		save(DECK_KEY, null);
		this.practiceMode = false;
	}
}

export const learn = new LearnState();

export async function loadStats(): Promise<Stats> {
	return api<Stats>('/v2/stats');
}
