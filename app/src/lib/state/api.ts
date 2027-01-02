import { session } from './session.svelte';
import type { Lang } from '../langs';

export const API_URL: string = import.meta.env.VITE_API_URL ?? 'https://api.lexidrift.com';

export class ApiError extends Error {
	constructor(
		message: string,
		public status: number,
		public data?: unknown
	) {
		super(message);
	}
}

// komunikat błędu do pokazania użytkownikowi: status + treść z body
export function errorMessage(error: unknown): string {
	if (error instanceof ApiError) return `${error.status}: ${error.message}`;
	if (error instanceof Error) return error.message;
	return String(error);
}

export async function api<T>(path: string, init: { method?: string; body?: unknown; auth?: boolean; timeoutMs?: number } = {}): Promise<T> {
	const headers: Record<string, string> = {};
	if (init.body !== undefined) headers['Content-Type'] = 'application/json';
	const token = init.auth === false ? null : session.token;
	if (token) headers.Authorization = `Bearer ${token}`;
	// "dziś" liczy serwer w Twojej strefie czasowej (limit nowych słów, karty na dziś)
	headers['X-TZ-Offset'] = String(new Date().getTimezoneOffset());
	let res: Response;
	try {
		res = await fetch(`${API_URL}${path}`, {
			method: init.method ?? 'GET',
			headers,
			body: init.body === undefined ? undefined : JSON.stringify(init.body),
			signal: init.timeoutMs ? AbortSignal.timeout(init.timeoutMs) : undefined
		});
	} catch (e) {
		throw new ApiError(`Network error: ${errorMessage(e)}`, 0);
	}
	const text = await res.text();
	const data = text ? safeJson(text) : null;
	if (!res.ok) {
		// spóźniona odmowa dla poprzedniego konta nie wylogowuje obecnego
		if (res.status === 401 && token === session.token) session.logout();
		const msg = (data && typeof data === 'object' && ('error' in data ? data.error : 'message' in data ? data.message : null)) || text || res.statusText;
		throw new ApiError(String(msg), res.status, data);
	}
	return data as T;
}

function safeJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return text;
	}
}

// ---- typy v2 ----
export interface Definition {
	id: string;
	word: string;
	lang: Lang;
	rank: number;
	translation: Record<Lang, string>;
	definition: Record<Lang, string>;
	examples: ({ part_of_speech: string; image_prompt: string } & Record<Lang, string>)[];
	functionWord: boolean;
}

export type Mode = 'learn' | 'recognize' | 'produce' | 'cloze' | 'chunk';
export type AnswerMode = Exclude<Mode, 'learn'>;

export interface QueuedMeta {
	id: string;
	source: 'readest' | 'song' | 'episode' | 'manual';
	bookTitle?: string;
	contextSentence?: string;
}

export interface QueueItem {
	id: string;
	lang: Lang;
	word: string;
	source: 'readest' | 'song' | 'episode' | 'manual';
	bookTitle: string | null;
	contextSentence: string | null;
	status: 'pending' | 'started' | 'dismissed';
	addedAt: string;
	startedAt: string | null;
}

export interface SongLine {
	index: number;
	timeSec: number | null;
	endSec?: number | null;
	text: string;
	translation: string;
	note?: string;
}

export interface SongBackup {
	lang: Lang;
	lines: { index: number; translation: string; note?: string }[];
	vocab: Record<string, string>;
}

export interface SongVocabItem {
	word: string;
	surface: string;
	translation: string;
	lineIndex: number;
	rank: number | null;
	pKnow?: number | null;
	note?: string;
	status: 'card' | 'queued' | 'known' | 'new';
}

export interface SongStats {
	totalVocab: number;
	knownCount: number;
	queuedCount: number;
	newCount: number;
	coveragePct: number;
}

export interface SongSummary {
	id: string;
	youtubeId: string;
	lang: Lang;
	title: string;
	artist: string;
	thumbnailUrl: string;
	lyricsSource: 'lrclib' | 'manual';
	syncStatus?: 'pending' | 'aligned' | 'failed';
	addedAt: string;
	stats: SongStats;
}

export interface SongDetail extends SongSummary {
	translationLang?: Lang;
	backupLang?: Lang | null;
	lines: SongLine[];
	vocab: SongVocabItem[];
}

export interface ListenTrackItem {
	word: string;
	wordLang: Lang;
	translation: string;
	translationLang: Lang;
	definition?: string;
	sentence?: string;
	sentenceTranslation?: string;
	mono: boolean;
	lapses: number;
	wrongCount: number;
	timeSpentSec: number;
}

export interface ListenTimelineEntry {
	index: number;
	start: number;
	end: number;
	recallFrom: number;
	revealAt: number;
	item: ListenTrackItem;
}

export interface ListenTrack {
	id: string;
	title: string;
	dayKey: string | null;
	kind: 'daily' | 'custom';
	status: 'pending' | 'rendering' | 'ready' | 'failed';
	error: string | null;
	bpm: number;
	targetCount: number;
	langs: Lang[];
	wordCount: number;
	durationSec: number;
	audioUrl: string | null;
	timeline: ListenTimelineEntry[];
	createdAt: string;
}

export interface EpisodeSummary {
	id: string;
	lang: Lang;
	status: 'pending' | 'rendering' | 'ready' | 'failed';
	step: string;
	error: string | null;
	title: string;
	durationSec: number;
	createdAt: string;
	score: number | null;
	finishedAt: string | null;
}

export interface EpisodeLookup {
	lemma: string;
	translation: string;
	queued?: boolean;
}

export interface Episode extends EpisodeSummary {
	nativeLang: Lang;
	source: { name: string; title: string; url: string } | null;
	audioUrl: string | null;
	sentences: { text: string; translation: string }[];
	words: { text: string; start: number; end: number; sentence: number }[];
	lookups: Record<string, EpisodeLookup>;
	newWords: { word: string; translation: string }[];
	questions: string[];
	result: { score: number; answers: { answer: string; points: 0 | 1 | 2; feedback: string; expected: string }[] } | null;
}

export interface TutorConfusionPair {
	lang: Lang;
	expected: string;
	typed: string;
	count: number;
	modes: string[];
}

export interface TutorPromptResponse {
	prompt: string;
	diagnostic: {
		generatedAt: string;
		nativeLanguage: Lang;
		selectedLangs: Lang[];
		learningLanguages: Lang[];
		days: number;
		totals: {
			cards: number;
			answers: number;
			accuracyPct: number | null;
			studyMinutes: number;
			activeDays: number;
			chunkTimePct: number;
		};
		confusionPairs: TutorConfusionPair[];
		problemWords: {
			lang: Lang;
			word: string;
			translation: string;
			functionWord: boolean;
			lapses: number;
			wrong: number;
			attempts: number;
			accuracyPct: number;
			minutesSpent: number;
		}[];
		recentMistakes: { lang: Lang; word: string; mode: string; expected: string; answer: string }[];
	};
}

export interface ApiTokenItem {
	id: string;
	name: string;
	prefix: string;
	createdAt: string;
	lastUsedAt: string | null;
}

export interface CreatedApiToken extends ApiTokenItem {
	token: string;
}

export interface QueueResponse {
	readestConfigured: boolean;
	readestConnected: boolean;
	items: QueueItem[];
	recent: QueueItem[];
}

// własna notatka do słowa; rev = wersja (rozpoznanie zmiany z innego urządzenia)
export interface WordNote {
	text: string;
	rev: string;
}

export interface WordMistakes {
	mistakes: { answer: string; expected: string | null; mode: string; at: string }[];
	total: number;
}

export interface RelatedWords {
	similar: { word: string; meaning: string; difference: string; example: string; translation: string; rank?: number; learning: boolean; source?: { id: string; author: string } }[]; // source = zdanie z Tatoeba; learning = jest już w kartach ucznia
	opposite: { word: string; meaning: string; rank?: number; learning: boolean }[];
}

// [stabilność w dniach, trudność 1–10]; shared = konta z jedną pamięcią na słowo
export type MemoryLevels = Partial<Record<'passive' | 'active' | 'shared', [number, number | null]>>;
// Co zmieni odpowiedź z ekranu, zanim się zapisze; after = null: nie zmienia harmonogramu
export interface ReviewPreview {
	committed: boolean;
	rating: number;
	at: string;
	skill: 'passive' | 'active';
	before: { due: string | null; memory: MemoryLevels };
	after: { due: string; memory: MemoryLevels } | null;
}

export interface WordMemoryHistory {
	// po każdej zaplanowanej powtórce, od najstarszej; skill = co sprawdzało pytanie
	points: { at: string; ok: boolean; days: number; skill?: 'passive' | 'active'; memory?: MemoryLevels }[];
	answers: number;
	correct: number;
}

export interface SessionItem {
	dualRecall?: boolean;
	note?: WordNote | null; // nie pokazywać przed odpowiedzią (chyba że jako podpowiedź)
	kind: 'new' | 'review' | 'practice';
	lang: Lang;
	mode: Mode;
	goal?: 'use' | 'understand'; // rzadkie słowo wystarczy rozumieć
	dueAt?: string;
	card?: { state: number; stability: number; reps: number; lapses: number; retrievability: number };
	explain?: { via: Lang; mono: boolean };
	definition: Definition;
	// nowe słowo pokazane najpierw jako pytanie (sprawdzenie, czy już je znasz) — dowód dla modelu słownictwa
	probe?: boolean;
	probeSkill?: 'active'; // sprawdzamy, czy umiesz użyć słowa, a nie tylko je rozumiesz
	// słowo z kolejki czytania (np. Readest) — bez quick-checka, z opcjonalnym cytatem z książki
	queued?: QueuedMeta;
}

export interface SessionResponse {
	nativeLanguage: Lang;
	learningLanguages: Lang[];
	items: SessionItem[];
	// dueTotal = zostało na dziś w ramach dziennego limitu; postponed = zaległe odłożone na kolejne dni
	stats: { dueTotal: number; postponed?: number; newPaused?: boolean; newLeft: Record<string, number> };
	today: { answers: number; correct: number; newWords: number; finished: number; minutes: number };
	latency: Record<string, number>;
	// karty z naszej kolejki zrobione już na innym urządzeniu (starsze API ich nie zwraca)
	staleIds?: string[];
}

export interface SessionSync {
	definitions?: Definition[]; // wpisy słownika poprawione w ostatnich dwóch dniach
	notes?: Record<string, WordNote>; // notatki kart z kolejki; starsze API ich nie zwraca
	staleIds: string[];
	stats: { dueTotal: number; postponed?: number };
	today: SessionResponse['today'];
}

// cele pamiętania: jaki odsetek powtórek ma być dobry za pierwszym razem
export type Targets = Partial<Record<Lang, { active?: number | null; passive?: number | null }>>;
export interface TargetEffect {
	perDay: number;
	meaning?: number; // do tego powtórki dziennie, które pytają najpierw o znaczenie
	real: number; // spodziewany odsetek dobrych odpowiedzi
	due: number; // słowa na dziś
}
export interface TargetGroup {
	lang: Lang;
	skill: 'active' | 'passive';
	words: number;
	answers: number;
	current: TargetEffect;
	points: (TargetEffect & { target: number })[];
}
export interface Share {
	mean: number;
	lo: number;
	hi: number;
}
export interface Knowledge {
	lang: Lang;
	balance: number;
	coverage: { passive: Share; active: Share }; // jaką część zwykłego tekstu znasz
	useChecks: { n: number; ok: number };
	shares: { balance: number; share: number }[]; // część pytań o użycie przy każdym ustawieniu suwaka
}
export interface RecallTargets {
	knowledge?: Knowledge[];
	groups: TargetGroup[];
	usualPerDay: number | null;
	check: { n: number; fsrs: number; calibrated: number };
}

// udziały czasu sumują się do 1
export interface StudyMix {
	minutes: number;
	write: number; // > 0 = jeden tekst dziennie
	listen: number; // udział słuchania, reszta czasu to słówka
}
export interface PlanPart {
	minutes: number;
	done: number;
	lang: Lang;
}
export interface DayPlan {
	words: number;
	reviews: number; // tyle powtórek mieści się w czasie na słówka
	write: { wanted: boolean; done: number; finished: boolean; lang: Lang }; // w tekstach, nie minutach
	listen: PlanPart & { finished: boolean; episode: { id: string; title: string } | null };
	songs: number; // z tego piosenki; są już w listen.done
}

export interface Me {
	id: string;
	email: string;
	fullName: string;
	avatar: string;
	nativeLanguage: Lang;
	learningLanguages: Lang[];
	explainVia: Partial<Record<Lang, Lang>>;
	newPerDay: number;
	newPerDayByLang?: Partial<Record<Lang, number>>;
	activeGoalByLang?: Partial<Record<Lang, number>>; // tyle najczęstszych słów chcę sam używać
	maxReviewsPerDay?: number; // wszystkie języki razem
	studyPlan?: StudyMix | null; // plan dnia; null = bez planu
	balanceByLang?: Partial<Record<Lang, number>>; // 0 = liczy się rozumienie, 1 = używanie
	targetByLang?: Targets; // brak = terminy zwykłego FSRS
	memoryModel?: string | null;
	interests?: string[]; // tematy, o których mogą być zdania
	tone?: string; // ton tych zdań, np. absurdalny humor
	// wieczorne przypomnienie (Web Push); available = serwer ma klucze VAPID
	reminder?: { enabled: boolean; time: string; available: boolean };
}

// mylona para słów i lekcja, która pokazuje je obok siebie
export interface MixedUp {
	lang: Lang;
	words: [string, string];
	mistakes: number;
}
// plan treningu pary: test po 1, 3, 7 i 21 dniach, cztery bezbłędne zamykają parę
export interface PairPlan extends MixedUp {
	sinceLast: number;
	recent: { wrong: number; answers: number };
	previous: { wrong: number; answers: number };
	step: number;
	lessons: number;
	lastAt: string | null;
	nextAt: string | null;
	status: 'due' | 'training' | 'separated';
}
export interface MixedUpResponse {
	pairs: PairPlan[];
	wrong: number;
	typed: { recent: number; previous: number };
	autoLeft: number;
}
export interface ContrastLesson {
	lang: Lang;
	words: [string, string];
	step: number;
	rule: string;
	items: { gapped: string; answer: string; translation: string }[];
}

// ---- własne teksty ----
export interface WritingTask {
	lang: Lang;
	topic: string;
	targets: { definitionId: string; word: string; meaning: string }[];
}
export interface WritingError {
	quote: string;
	fix: string;
	kind: 'word' | 'form' | 'order' | 'missing' | 'spelling';
	why: string;
}
export interface Writing {
	id: string;
	lang: Lang;
	topic: string;
	text: string;
	createdAt: string;
	activeMs: number;
	words: number;
	assessment: {
		corrected: string;
		errors: WritingError[];
		targets: { word: string; used: string | null; problem: 'form' | 'meaning' | null }[];
		missing: { said: string; word: string }[];
	};
}

export interface ReviewResult {
	contrast?: MixedUp; // ta odpowiedź to kolejna pomyłka w tej samej parze
	score: number | null;
	rating: number;
	committed: boolean;
	card: { state: number; stability: number; due: string; reps: number; lapses: number } | null;
}

// skąd jest zdanie: codzienne, z Twojego tematu, z Twojego tekstu albo ze słownika (gdy AI nie działa)
export type SentenceSource = 'everyday' | 'interest' | 'own' | 'examples';

export interface Chunk {
	text: string;
	gapped: string;
	answer: string;
	translation: string;
	source?: SentenceSource;
	topic?: string | null;
}

export interface Chunks {
	chunks: Chunk[];
	source: 'ai' | 'examples';
	ordered?: boolean; // pierwszy zwrot jest do pokazania teraz (niewidziany albo najdawniej widziany)
	aiError?: string;
}

// co karta z odpowiedzią przekazuje do kolejki
export interface AnswerPayload {
	judgement?: { grammatical: boolean; sameMeaning: boolean; targetHit: boolean };
	correct: boolean;
	hintLevel: number;
	answer: string;
	expected: string;
	timeTakenMs: number;
	prompt?: string; // zdanie lub pytanie, które uczeń widział
	shownTranslation?: string;
	sentenceSource?: SentenceSource;
	shownAt?: string;
	answeredAt?: string;
	wallTimeMs?: number;
	pausedMs?: number;
	pauseCount?: number;
}

export interface Cloze {
	sentence: string;
	answer: string;
	translation: string;
	hint: string;
	source?: SentenceSource;
	topic?: string | null;
	aiError?: string;
}

export interface Verdict {
	grammatical?: boolean;
	sameMeaning?: boolean;
	targetHit?: boolean;
	exerciseBroken?: boolean;
	alternative?: boolean; // też pasuje, ale ćwiczymy inne słowo — nie liczymy, uczeń próbuje dalej
	correct: boolean;
	feedback: string;
	correctForm: string;
	by: 'exact' | 'ai' | 'empty' | 'fallback';
	aiError?: string;
}

export interface Stats {
	languages: { lang: Lang; total: number; due: number; learning: number; young: number; mature: number; newToday: number }[];
	reviewsToday: number;
	correctToday: number;
}
