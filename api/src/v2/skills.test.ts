import {describe, expect, it} from 'vitest';
import {goalOf, modeFor, review, retrievability, Rating, State, type CardDoc} from './srs';
import {recallAt, replay, type SkillRow, useAt} from './skills';
import {pickTargets, usedCorrectly, type Candidate} from './writing';
import {checkAssessment} from './ai';

const DAY = 86_400_000;
const t0 = new Date('2026-12-01T10:00:00Z').getTime();
const row = (day: number, mode: string, correct: boolean, extra: Partial<SkillRow> = {}): SkillRow => ({definitionId: 'w', mode, correct, hintLevel: 0, reviewedAt: new Date(t0 + day * DAY), ...extra});
const now = (rows: SkillRow[], day: number) => {
    const s = replay(rows).get('w')!;
    return {passive: recallAt(s.passive, t0 + day * DAY), active: useAt(s, t0 + day * DAY)};
};

describe('two goals', () => {
    it('a frequent word is asked for from memory, a rare one only for its meaning', () => {
        expect([goalOf(2000, 2000), goalOf(2001, 2000)]).toEqual(['use', 'understand']);
        const at = (stability: number, goal: 'use' | 'understand') => modeFor({state: State.Review, stability}, false, goal);
        expect([1, 5, 30].map((s) => at(s, 'use'))).toEqual(['recognize', 'produce', 'cloze']);
        expect([1, 5, 30].map((s) => at(s, 'understand'))).toEqual(['recognize', 'recognize', 'recognize']);
        expect(modeFor({state: State.Review, stability: 30}, true, 'understand')).toBe('chunk');
    });

    it('comes back near 90% recall when it should be usable and near 80% when understanding is enough', () => {
        const card = {state: State.Review, stability: 40, difficulty: 5, reps: 5, lapses: 0, learning_steps: 0, scheduled_days: 40, due: new Date(t0), last_review: new Date(t0 - 40 * DAY)} as unknown as CardDoc;
        const at = (goal: 'use' | 'understand') => {
            const next = review(card, Rating.Good, new Date(t0), goal);
            return retrievability({...card, ...next} as CardDoc, next.due);
        };
        expect(at('use')).toBeCloseTo(0.9, 1);
        expect(at('understand')).toBeCloseTo(0.8, 1);
    });
});

describe('two memories of one word', () => {
    it('recognising a word says nothing about using it', () => {
        const r = now([row(0, 'recognize', true), row(3, 'recognize', true)], 4);
        expect(r.passive).toBeGreaterThan(0.8);
        expect(r.active).toBeNull();
    });

    it('failing to produce a word lowers use, not understanding; producing it proves both', () => {
        const known = [row(0, 'recognize', true), row(0, 'produce', true)];
        const failed = now([...known, row(5, 'produce', false)], 8);
        const passed = now([...known, row(5, 'produce', true)], 8);
        expect(failed.passive).toBeCloseTo(now(known, 8).passive!, 5);
        expect(failed.active!).toBeLessThan(passed.active!);
        expect(passed.passive!).toBeGreaterThan(failed.passive!);
    });

    it('producing a word minutes after learning it proves nothing yet; a later day does', () => {
        const lesson = [row(0, 'recognize', true), row(0.01, 'produce', true), row(0.02, 'cloze', true)];
        expect(now(lesson, 1).active).toBeNull();
        expect(now([...lesson, row(1, 'produce', true)], 1.5).active).toBeGreaterThan(0.8);
        expect(useAt(replay([...lesson, row(1, 'produce', true)]).get('w')!, t0 + 0.5 * DAY)).toBeNull();
    });

    it('only the first answer of the day counts, in the time zone of the learner', () => {
        const met = row(-2, 'recognize', true);
        const late = [row(0, 'produce', false), row(0.01, 'produce', true), row(0.02, 'produce', true)];
        expect(now([met, ...late], 1).active).toBeCloseTo(now([met, late[0]], 1).active!, 5);
        const nightly = [row(0.55, 'produce', true), row(0.6, 'produce', false)]; // 23:12 i 00:24 UTC
        expect(replay(nightly).get('w')!.active).toHaveLength(2);
        expect(replay(nightly, -60).get('w')!.active).toHaveLength(1);
    });
});

describe('writing', () => {
    it('counts only words that survived the correction and were not help requests', () => {
        const isWord = (w: string) => ['yo', 'fui', 'fue', 'al', 'mercado', 'niño', 'dog'].includes(w);
        expect(usedCorrectly('Yo fue al mercado con un niño y un [dog]. Yo...', 'Yo fui al mercado con un niño y un perro. Yo...', isWord)).toEqual(['yo', 'al', 'mercado', 'niño']);
    });

    it('offers words you understand but do not use yet, never the rare, the unknown or the already active', () => {
        const c = (definitionId: string, rank: number, passive: number | null, active: number | null): Candidate => ({definitionId, word: definitionId, rank, passive, active});
        const all = [c('gap', 100, 0.95, 0.2), c('untested', 900, 0.9, null), c('rare', 4000, 0.95, 0.1), c('unknown', 50, 0.3, null), c('new', 60, null, null), c('active', 20, 0.95, 0.93)];
        for (const random of [() => 0, () => 0.5, () => 0.999999]) expect(pickTargets(all, 2000, 5, random).map((x) => x.word).sort()).toEqual(['gap', 'untested']);
        expect(pickTargets(all, 2000, 1, () => 0)[0].word).toBe('gap');
    });

    it('drops claims of the model that the text does not support', () => {
        const text = 'Yo fue al mercado y compré un [pies].';
        const raw = {
            corrected: 'Yo fui al mercado y compré un perro.',
            errors: [
                {quote: 'fue', fix: 'fui', kind: 'form', why: 'yo → fui'},
                {quote: 'compro', fix: 'compré', kind: 'form', why: 'zmyślone'},
                {quote: 'mercado', fix: 'supermercado', kind: 'word', why: 'nie ma tego w poprawce'},
                {quote: '[pies]', fix: 'perro', kind: 'word', why: 'to brakujące słowo, nie błąd'},
            ],
            targets: [{word: 'mercado', used: 'mercado', problem: null}, {word: 'casa', used: 'casa', problem: null}, {word: 'pies', used: 'pies', problem: null}],
            missing: [{said: 'pies', word: 'perro'}, {said: 'kot', word: 'gato'}],
        };
        const a = checkAssessment(raw, text, ['mercado', 'casa', 'pies'])!;
        expect(a.errors.map((e) => e.quote)).toEqual(['fue']);
        expect(a.targets.map((t) => t.used)).toEqual(['mercado', null, null]);
        expect(a.missing).toEqual([{said: 'pies', word: 'perro'}]);
        expect(checkAssessment({language: false}, text, [])).toBeNull();
        expect(() => checkAssessment({corrected: ''}, text, [])).toThrow();
    });
});
