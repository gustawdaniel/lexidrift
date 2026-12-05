// Planowanie powtórek dla v2: FSRS (ts-fsrs) na karcie per (użytkownik, definicja).
import type {ObjectId} from 'mongodb';
import {createEmptyCard, fsrs, generatorParameters, Rating, State, type Card, type Grade} from 'ts-fsrs';

export {Rating, State};

// 90% szans na przypomnienie w dniu powtórki; krótkie kroki nauki, żeby nowe słowo wróciło jeszcze w tej sesji
export const scheduler = fsrs(generatorParameters({
    request_retention: 0.9,
    maximum_interval: 365 * 3,
    enable_fuzz: true,
    enable_short_term: true,
    learning_steps: ['1m', '6m'],
    relearning_steps: ['6m'],
}));

export interface CardDoc {
    userId: ObjectId;
    definitionId: string;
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

export function review(doc: CardDoc | null, rating: Grade, now: Date): Card {
    return scheduler.next(toFsrsCard(doc, now), now, rating).card;
}

// Jaki rodzaj pytania: im lepiej słowo siedzi w pamięci, tym trudniejsze przywoływanie (desirable difficulty)
export type ReviewMode = 'recognize' | 'produce' | 'cloze';

export function modeFor(doc: CardDoc): ReviewMode {
    if (doc.state === State.Learning || doc.state === State.Relearning || doc.stability < 2) return 'recognize';
    if (doc.stability < 7) return 'produce';
    return 'cloze';
}

// Ocena z odpowiedzi wpisanej: poprawna i szybka = Good/Easy, z podpowiedzią = Hard, błędna = Again
export function gradeFromAnswer(correct: boolean, hinted: boolean, timeTakenMs: number): Grade {
    if (!correct) return Rating.Again;
    if (hinted) return Rating.Hard;
    return timeTakenMs < 4000 ? Rating.Easy : Rating.Good;
}
