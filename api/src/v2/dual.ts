import {createEmptyCard, Rating, type Card, type Grade} from 'ts-fsrs';
import {type Goal, type ReviewMode, RETENTION, recallAfter, schedulers} from './srs';
import type {Gain} from './knowledge';

export type Pair = {passive?: Card; active?: Card};
export type Matrix = {recognize: number; missRecognition: number; produce: number; missProduction: number};
export const productive = (mode: string) => mode !== 'recognize' && mode !== 'learn';

export function probability(card: Card | undefined, now: Date) {
    return card?.last_review ? recallAfter(card.stability, (+now - +card.last_review) / 86400000) : null;
}

// Pełny transfer to zwykły krok FSRS w obu pamięciach. Zero zachowuje także datę.
// Przy częściowym transferze interpolujemy stabilność i trudność oraz czas ostatniej ekspozycji.
export function step(pair: Pair, mode: string, grade: Grade, now: Date, goal: Goal, matrix: Matrix, model = schedulers[goal]): Pair {
    const active = productive(mode);
    const miss = grade === Rating.Again;
    const weight = active ? (miss ? matrix.missProduction : matrix.produce)
        : (miss ? matrix.missRecognition : matrix.recognize);
    function update(old: Card | undefined, w: number) {
        if (!w) return old;
        const next = model.next(old ?? createEmptyCard(now), now, grade).card;
        if (w === 1) return next;
        const mix = (a: number, b: number) => a + w * (b - a);
        return {...next, stability: mix(old?.stability ?? 0, next.stability),
            difficulty: mix(old?.difficulty ?? next.difficulty, next.difficulty),
            last_review: new Date(mix(+(old?.last_review ?? now), +now))};
    }
    return {passive: update(pair.passive, active ? weight : 1), active: update(pair.active, active ? 1 : weight)};
}

// Dopasowanie z 2.01.2027. Wersję zapisujemy przy prognozach przed odpowiedzią.
export const dualVersion = 'dual-v1';
export const fitted: Matrix = {recognize: 0, missRecognition: 1, produce: .25, missProduction: .75};

export interface Observation {
    reviewedAt: Date; mode: string; rating?: number | null; committed?: boolean;
}

export function replayStep(pair: Pair, r: Observation, goal: Goal = 'use'): Pair {
    if (!r.committed || !r.rating) return pair;
    return step(pair, r.mode, r.rating as Grade, r.reviewedAt, goal, fitted);
}

export type SkillChanges = Partial<Record<'passive' | 'active', (number | null)[]>>; // [S przed, S po, D przed, D po]

// Krok odtwarzania historii. Zapisany wynik ma pierwszeństwo przed policzonym, bo historia mogła być poprawiana.
export function replaySaved(pair: Pair, r: Observation & {skillChanges?: SkillChanges}): Pair {
    let next = replayStep(pair, r);
    for (const k of ['passive', 'active'] as const) {
        const [, stability, , difficulty] = r.skillChanges?.[k] ?? [];
        if (next[k] && stability && difficulty) next = {...next, [k]: {...next[k], stability, difficulty}};
    }
    return next;
}

// Pytamy o to, co da więcej: znaczenie albo użycie (knowledge.ts), według prawdziwych szans i suwaka ucznia.
export function question(pair: Pair, now: Date, goal: Goal, functional: boolean, gain: (pair: Pair, now: Date) => Gain): {mode: ReviewMode; r: number} {
    const passive = probability(pair.passive, now) ?? 0;
    const g = goal === 'understand' ? null : gain(pair, now);
    if (!g || g.use <= g.meaning) return {mode:'recognize', r:passive};
    const active = probability(pair.active, now) ?? 0;
    return {mode: functional ? 'chunk' : active < RETENTION.use ? 'produce' : 'cloze', r:active};
}
