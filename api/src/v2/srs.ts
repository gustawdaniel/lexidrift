// Planowanie powtórek dla v2: FSRS (ts-fsrs) decyduje, którego dnia słowo wraca.
// Powroty w obrębie jednej sesji (pozycja w kolejce) liczy frontend — tu tylko dni.
import type {ObjectId} from 'mongodb';
import {createEmptyCard, fsrs, generatorParameters, Rating, State, type Card, type Grade} from 'ts-fsrs';

export {Rating, State};

// Bez kroków krótkoterminowych: sesja ma własną kolejkę.
const schedulerFor = (retention: number) => fsrs(generatorParameters({
    request_retention: retention,
    maximum_interval: 365 * 3,
    enable_fuzz: true,
    enable_short_term: false,
}));

// Dwa cele. Częste słowa mam umieć użyć: pytamy o samo słowo i pilnujemy 90% szans przypomnienia.
// Rzadsze wystarczy rozumieć: pytamy o znaczenie przy 80%, więc wracają rzadziej i zostaje czas na więcej słów.
export type Goal = 'use' | 'understand';
export const RETENTION: Record<Goal, number> = {use: 0.9, understand: 0.8};
export const schedulers = {use: schedulerFor(RETENTION.use), understand: schedulerFor(RETENTION.understand)};
export const scheduler = schedulers.use;
export const DEFAULT_ACTIVE_GOAL = 2000; // tyle najczęstszych słów chcę sam używać
export const goalOf = (rank: number, activeGoal: number): Goal => (rank <= activeGoal ? 'use' : 'understand');

export interface CardDoc {
    dual?: import('./dual').Pair;
    userId: ObjectId;
    definitionId: ObjectId; // ten sam typ co definitions._id i srs_reviews.definitionId (migracja 2026-12-12)
    lang: string;
    word: string;
    rank: number;
    due: Date;
    stability: number;
    difficulty: number;
    scheduled_days: number;
    learning_steps: number;
    reps: number;
    lapses: number;
    state: State;
    last_review?: Date;
    fsrsDue?: {due: Date; scheduled_days: number}; // termin samego FSRS (z jego losowym rozrzutem), gdy `due` zależy od celu ucznia
    createdAt: Date;
    updatedAt: Date;
}

export function toFsrsCard(doc: CardDoc | null, now: Date): Card {
    if (!doc) return createEmptyCard(now);
    return {
        due: doc.due,
        stability: doc.stability,
        difficulty: doc.difficulty,
        scheduled_days: doc.scheduled_days,
        learning_steps: doc.learning_steps,
        reps: doc.reps,
        lapses: doc.lapses,
        state: doc.state,
        last_review: doc.last_review,
    };
}

export function review(doc: CardDoc | null, rating: Grade, now: Date, goal: Goal = 'use'): Card {
    return schedulers[goal].next(toFsrsCard(doc, now), now, rating).card;
}

// Szansa przypomnienia teraz. Uwaga: scheduler.retrievability() z ts-fsrs zaokrągla czas w dół do pełnych dób,
// więc w pierwszych 24 h zawsze daje 100% — liczymy krzywą zapominania z ułamkowych dni.
export function retrievability(doc: CardDoc, now: Date): number {
    if (doc.state === State.New || !doc.last_review) return 0;
    const elapsedDays = Math.max(0, (now.getTime() - doc.last_review.getTime()) / 86_400_000);
    return recallAfter(doc.stability, elapsedDays);
}

export function recallAfter(stability: number, days: number): number {
    return scheduler.model.forgettingCurve({stability, difficulty: 5}, Math.max(0, days)); // krzywa nie zależy od trudności
}

// Słowa funkcyjne (que, de, a, the, в…) nie mają jednego tłumaczenia — ćwiczymy je w zwrotach, nie jako fiszki.
const FUNCTION_POS = /(preposition|conjunction|article|pronoun|determiner|particle|auxiliary)/i;

export function isFunctionWord(examples: { part_of_speech?: string }[]): boolean {
    const pos = examples[0]?.part_of_speech ?? '';
    return FUNCTION_POS.test(pos);
}

// Rodzaj przywołania: im lepiej słowo siedzi, tym trudniejsze (desirable difficulty).
// recognize = widzisz słowo i podajesz znaczenie; produce = z tłumaczenia podajesz słowo; cloze = luka w zdaniu.
export type ReviewMode = 'recognize' | 'produce' | 'cloze' | 'chunk';

export function modeFor(doc: Pick<CardDoc, 'stability' | 'state'>, functionWord: boolean, goal: Goal = 'use'): ReviewMode {
    if (functionWord) return 'chunk';
    if (goal === 'understand' || doc.state !== State.Review || doc.stability < 2) return 'recognize';
    if (doc.stability < 10) return 'produce';
    return 'cloze';
}

// ---- Ocena odpowiedzi: poprawność × podpowiedzi × czas (jak w wersji Vue, z czasem względnym) ----

// Czas "na znak" — dłuższe słowo pisze się dłużej, więc normalizujemy.
export function normalizedLatency(timeTakenMs: number, answerLength: number): number {
    return timeTakenMs / (1 + 0.1 * Math.max(0, answerLength));
}

export const DEFAULT_MEDIAN_LATENCY = 5000; // ms, zanim zbierzemy dane użytkownika

/**
 * Ciągła ocena 0–1.
 * - zła odpowiedź = 0
 * - podpowiedź obniża (hintLevel 0–1)
 * - czas względem Twojej mediany: szybciej niż zwykle ≈ 1, typowo ≈ 0.9, 2.5× wolniej ≈ 0.5
 */
export function scoreAnswer(p: { correct: boolean; hintLevel: number; timeTakenMs: number; answerLength: number; medianLatency: number }): number {
    if (!p.correct) return 0;
    const ratio = normalizedLatency(p.timeTakenMs, p.answerLength) / Math.max(500, p.medianLatency);
    const timeFactor = Math.min(1, Math.max(0.45, 1.15 - 0.25 * ratio));
    const hintFactor = 1 - 0.7 * Math.min(1, Math.max(0, p.hintLevel));
    return Math.round(timeFactor * hintFactor * 1000) / 1000;
}

export function ratingFromScore(score: number): Grade {
    if (score <= 0) return Rating.Again;
    if (score < 0.55) return Rating.Hard;
    if (score < 0.95) return Rating.Good;
    return Rating.Easy;
}
