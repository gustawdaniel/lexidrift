import {describe, it, expect} from 'vitest';
import {extractConfusionPairs, normalizeLangFilter, renderTutorPrompt, type LearningDiagnostic} from './tutor';

describe('extractConfusionPairs', () => {
    it('aggregates expected vs typed pairs, ignores case duplicates and long definition prose', () => {
        const pairs = extractConfusionPairs([
            {lang: 'es', word: 'al', mode: 'chunk', expected: 'al', answer: 'a'},
            {lang: 'es', word: 'al', mode: 'chunk', expected: 'al', answer: 'a'},
            {lang: 'es', word: 'al', mode: 'produce', expected: 'Al', answer: 'A'},
            {lang: 'de', word: 'den', mode: 'chunk', expected: 'den', answer: 'ein'},
            {lang: 'en', word: 'shale', mode: 'recognize', expected: 'A very long dictionary definition exceeding thirty five characters easily', answer: 'rock'},
            {lang: 'de', word: 'es', mode: 'chunk', expected: 'es', answer: 'es'},
        ]);
        expect(pairs).toEqual([
            {lang: 'es', expected: 'al', typed: 'a', count: 3, modes: ['chunk', 'produce']},
            {lang: 'de', expected: 'den', typed: 'ein', count: 1, modes: ['chunk']},
        ]);
    });
});

describe('normalizeLangFilter', () => {
    it('falls back to user learning languages when filter is empty or invalid', () => {
        expect(normalizeLangFilter(undefined, ['de', 'es'])).toEqual(['de', 'es']);
        expect(normalizeLangFilter(['DE', 'invalid', 'de'], ['de', 'es'])).toEqual(['de']);
        expect(normalizeLangFilter(['xx'], ['de', 'es'])).toEqual(['de', 'es']);
    });
});

describe('renderTutorPrompt', () => {
    it('renders Polish and English coaching prompts containing confusions and problem words', () => {
        const diag: LearningDiagnostic = {
            generatedAt: '2026-12-14T12:00:00Z',
            nativeLanguage: 'pl',
            selectedLangs: ['de', 'es'],
            learningLanguages: ['de', 'es', 'en', 'ru'],
            days: 30,
            totals: {cards: 120, answers: 800, accuracyPct: 81, studyMinutes: 280, activeDays: 10, chunkTimePct: 74},
            perLang: [
                {lang: 'de', explainVia: 'en', cards: 60, mature: 3, leeches: 6, dueNow: 0, avgRetentionPct: 94, estimatedVocab: 1200, answers: 400, accuracyPct: 82, studyMinutes: 140},
                {lang: 'es', explainVia: 'en', cards: 60, mature: 1, leeches: 11, dueNow: 0, avgRetentionPct: 94, estimatedVocab: null, answers: 400, accuracyPct: 80, studyMinutes: 140},
            ],
            confusionPairs: [{lang: 'es', expected: 'al', typed: 'a', count: 5, modes: ['chunk']}],
            problemWords: [{
                lang: 'de', word: 'es', translation: 'it', functionWord: true, lapses: 4, wrong: 28, attempts: 95,
                accuracyPct: 71, minutesSpent: 18.8, stabilityDays: 3.1, retrievabilityPct: 90,
                topWrongAnswers: [{typed: 'das', count: 9}],
            }],
            recentMistakes: [{reviewId: 'a'.repeat(24), prompt: null, shownTranslation: null, lang: 'es', word: 'al', mode: 'chunk', expected: 'al', answer: 'a', reviewedAt: '2026-12-14T11:00:00Z'}],
        };

        const pl = renderTutorPrompt(diag, {focus: 'grammar', promptLang: 'pl'});
        expect(pl).toContain('Jesteś moim prywatnym tutorem językowym');
        expect(pl).toContain('**al** → `a` (5×');
        expect(pl).toContain('**es** (it) [funkcyjne]');
        expect(pl).toContain('`das` (9×)');

        const en = renderTutorPrompt(diag, {focus: 'vocab', promptLang: 'en'});
        expect(en).toContain('You are my personal language tutor');
        expect(en).toContain('SESSION GOAL (hardest words & nuances)');
    });
});
