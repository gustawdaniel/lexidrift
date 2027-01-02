import {describe, expect, it} from 'vitest';
import {Rating, State} from 'ts-fsrs';
import {ObjectId} from 'mongodb';
import {type CardDoc, isFunctionWord, modeFor, ratingFromScore, retrievability, review, scoreAnswer} from './srs';
import {cutGap, isFormOf, normalize, quickMatch, validGap} from './ai';

const HOUR = 3_600_000;

function card(overrides: Partial<CardDoc>): CardDoc {
    const now = new Date();
    return {
        userId: {} as CardDoc['userId'], definitionId: new ObjectId(), lang: 'es', word: 'casa', rank: 1, due: now, stability: 1, difficulty: 5,
        scheduled_days: 1, learning_steps: 0, reps: 2, lapses: 0, state: State.Review, last_review: now, createdAt: now, updatedAt: now,
        ...overrides,
    };
}

describe('scoring', () => {
    const base = {correct: true, hintLevel: 0, timeTakenMs: 3000, answerLength: 4, medianLatency: 5000};

    it('wrong = 0 → Again; fast, no hints → Easy', () => {
        expect(scoreAnswer({...base, correct: false})).toBe(0);
        expect(ratingFromScore(0)).toBe(Rating.Again);
        expect(ratingFromScore(scoreAnswer({...base, timeTakenMs: 1000}))).toBe(Rating.Easy);
    });

    it('hints and slowness lower the score monotonically', () => {
        const plain = scoreAnswer(base);
        expect(scoreAnswer({...base, hintLevel: 0.5})).toBeLessThan(plain);
        expect(scoreAnswer({...base, timeTakenMs: 20_000})).toBeLessThan(plain);
        expect(scoreAnswer({...base, timeTakenMs: 600_000})).toBeGreaterThanOrEqual(0.45 * 1); // podłoga czasu
    });

    it('longer answers are allowed more time', () => {
        expect(scoreAnswer({...base, timeTakenMs: 9000, answerLength: 30})).toBeGreaterThan(scoreAnswer({...base, timeTakenMs: 9000, answerLength: 3}));
    });
});

describe('retrievability', () => {
    it('uses fractional days (ts-fsrs floors to whole days → 100% for the first 24 h)', () => {
        const now = new Date();
        const r12h = retrievability(card({stability: 0.5, last_review: new Date(now.getTime() - 12 * HOUR)}), now);
        expect(r12h).toBeLessThan(0.95);
        expect(r12h).toBeGreaterThan(0.5);
        const r1h = retrievability(card({stability: 0.5, last_review: new Date(now.getTime() - HOUR)}), now);
        expect(r1h).toBeGreaterThan(r12h);
    });

    it('is 0 for new cards', () => {
        expect(retrievability(card({state: State.New}), new Date())).toBe(0);
    });
});

describe('scheduling', () => {
    it('first answer schedules at least a day ahead (no short-term steps)', () => {
        const now = new Date();
        const next = review(null, Rating.Good, now);
        expect(next.due.getTime() - now.getTime()).toBeGreaterThanOrEqual(20 * HOUR);
    });

    it('question type gets harder as stability grows; function words use chunks', () => {
        expect(modeFor({state: State.Learning, stability: 1}, false)).toBe('recognize');
        expect(modeFor({state: State.Review, stability: 5}, false)).toBe('produce');
        expect(modeFor({state: State.Review, stability: 30}, false)).toBe('cloze');
        expect(modeFor({state: State.Review, stability: 30}, true)).toBe('chunk');
        expect(isFunctionWord([{part_of_speech: 'conjunction'}])).toBe(true);
        expect(isFunctionWord([{part_of_speech: 'noun'}])).toBe(false);
    });
});

describe('answer matching and gaps', () => {
    it('normalizes case, accents and punctuation; accepts any listed variant', () => {
        expect(normalize('¿Qué TAL?')).toBe('que tal');
        expect(quickMatch('house', 'house, home')).toBe(true);
        expect(quickMatch('home', 'house/home')).toBe(true);
        expect(quickMatch('', 'house')).toBe(false);
    });

    it('cuts a gap only around a whole word and validates it', () => {
        const cut = cutGap('Espero que me entiendas.', ['que']);
        expect(cut).toEqual({gapped: 'Espero ___ me entiendas.', answer: 'que'});
        expect(cutGap('Esquema raro.', ['que'])).toBeNull();
        expect(validGap('Espero que me entiendas.', 'Espero ___ me entiendas.', 'que', 'que')).toBe(true);
        expect(validGap('Espero que me entiendas.', '___ ___ me entiendas.', 'que', 'que')).toBe(false);
        expect(isFormOf('casas', 'casa')).toBe(true);
    });

    it('falls back to diacritic-insensitive matching (ё/е, Spanish accents) while still preferring exact matches', () => {
        expect(cutGap('У меня все хорошо.', ['всё'])).toEqual({gapped: 'У меня ___ хорошо.', answer: 'все'});
        expect(cutGap('Я думаю о неё каждый день.', ['нее'])).toEqual({gapped: 'Я думаю о ___ каждый день.', answer: 'неё'});
        expect(cutGap('¿Quién viene hoy?', ['quien'])).toEqual({gapped: '¿___ viene hoy?', answer: 'Quién'});
        expect(cutGap('¿Cuánto cuesta?', ['cuanto'])).toEqual({gapped: '¿___ cuesta?', answer: 'Cuánto'});
        // gdy w zdaniu są oba warianty, dokładne dopasowanie wygrywa (que ≠ qué)
        expect(cutGap('¿Qué quieres que haga?', ['que'])).toEqual({gapped: '¿Qué quieres ___ haga?', answer: 'que'});
        // odmieniona forma podana obok lematu (np. haber → He, мой → моя)
        expect(cutGap('He comido mucho.', ['haber', 'He'])).toEqual({gapped: '___ comido mucho.', answer: 'He'});
        expect(cutGap('Это моя книга.', ['мой', 'моя'])).toEqual({gapped: 'Это ___ книга.', answer: 'моя'});
    });
});

describe('resolveContradiction', () => {
    it('keeps the exercise when the judge calls it broken but confirms the expected answer', async () => {
        const {resolveContradiction} = await import('./ai');
        const v = resolveContradiction({exerciseBroken: true, correct: false, feedback: 'The correct form is Esto.', correctForm: 'Esto'}, 'Esto', 'lo');
        expect(v.exerciseBroken).toBe(false);
        expect(v.correct).toBe(false);
    });
    it('leaves a genuinely broken exercise alone', async () => {
        const {resolveContradiction} = await import('./ai');
        const v = resolveContradiction({exerciseBroken: true, correct: true, feedback: '', correctForm: 'der'}, 'den', 'der');
        expect(v.exerciseBroken).toBe(true);
    });
});

describe('German gaps', () => {
    it('a wrong answer never counts as "fits too", whatever the separate checks say (reported: Oma, ist dich kalt?)', async () => {
        const {readVerdict} = await import('./ai');
        const v = readVerdict({result: 'wrong', grammatical: true, sameMeaning: true, targetHit: false, correct: false, correctForm: 'dir', feedback: '"Dich" is accusative', learnerSentence: 'Oma, ist dich kalt?'});
        expect(v).toEqual({correct: false, alternative: false, correctForm: 'dir', feedback: '"Dich" is accusative'});
    });
    it.each([
        ['Ist mir egal.', 'sowieso', false, false],
        ['Es ist kalt.', 'Mir', false, false],
        ['Ruf mich bitte an.', 'mal', true, true],
    ] as const)('separates grammar, meaning and target for %s', async (learnerSentence, correctForm, sameMeaning, alternative) => {
        const {readVerdict} = await import('./ai');
        const result = readVerdict({learnerSentence, correctForm, result:'correct', grammatical:true, sameMeaning, targetHit:false, correct:true, feedback:''});
        expect(result).toMatchObject({correct:false, grammatical:true, alternative});
    });
});
