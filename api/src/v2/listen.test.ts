import {describe, it, expect} from 'vitest';
import {
    computePainScore, interleaveByLang, planTrack, shortDefinition, spokenAnswerFor, synthesizePcm,
    type ListenTrackItem,
} from './listen';

describe('shortDefinition', () => {
    it('extracts a clean single-sentence gloss without dangling prepositions or parens', () => {
        expect(shortDefinition('A small wild animal (often nocturnal) that lives in the forest. Second sentence.')).toBe(
            'A small wild animal that lives in the forest',
        );
        expect(shortDefinition('To move slowly in a relaxed way without any particular direction of the day', 12)).toBe(
            'To move slowly in a relaxed way without any particular direction',
        );
    });
});

describe('computePainScore', () => {
    it('ranks time-consuming, error-prone, low-stability words above easy mastered words', () => {
        const nightmare = computePainScore({
            lapses: 4, difficulty: 9, stability: 2, retrievability: 0.35,
            totalTimeSec: 180, wrong: 6, recentWrong: 2, hinted: 3, attempts: 10, inLastTrack: false,
        });
        const mastered = computePainScore({
            lapses: 0, difficulty: 3, stability: 45, retrievability: 0.96,
            totalTimeSec: 8, wrong: 0, recentWrong: 0, hinted: 0, attempts: 5, inLastTrack: false,
        });
        expect(nightmare).toBeGreaterThan(mastered + 15);
    });

    it('gives a small rotation penalty to words used in the previous mix', () => {
        const base = {lapses: 2, difficulty: 7, stability: 4, retrievability: 0.6, totalTimeSec: 60, wrong: 2, recentWrong: 1, hinted: 1, attempts: 5};
        expect(computePainScore({...base, inLastTrack: false})).toBeGreaterThan(computePainScore({...base, inLastTrack: true}));
    });
});

describe('interleaveByLang', () => {
    it('round-robins across all learning languages up to the requested limit', () => {
        const items = [
            {wordLang: 'de', word: 'd1'},
            {wordLang: 'de', word: 'd2'},
            {wordLang: 'en', word: 'e1'},
            {wordLang: 'en', word: 'e2'},
            {wordLang: 'ru', word: 'r1'},
        ];
        expect(interleaveByLang(items, 4).map((x) => x.word)).toEqual(['d1', 'e1', 'r1', 'd2']);
    });
});

describe('planTrack & synthesizePcm', () => {
    const items: ListenTrackItem[] = [
        {
            word: 'vorbestraft',
            wordLang: 'de',
            translation: 'karany sądownie',
            translationLang: 'pl',
            definition: 'mający wyrok w rejestrze karnym',
            sentence: 'Er ist mehrfach vorbestraft.',
            sentenceTranslation: 'On był wielokrotnie karany.',
            mono: false,
            lapses: 3,
            wrongCount: 4,
            timeSpentSec: 95,
        },
        {
            word: 'saunter',
            wordLang: 'en',
            translation: 'walk in a slow relaxed manner',
            translationLang: 'en',
            definition: 'walk in a slow relaxed manner',
            sentence: 'They sauntered down the quiet street.',
            mono: true,
            lapses: 2,
            wrongCount: 2,
            timeSpentSec: 45,
        },
    ];

    it('builds bilingual translation+definition and monolingual definition answers', () => {
        expect(spokenAnswerFor(items[0])).toBe('karany sądownie. mający wyrok w rejestrze karnym');
        expect(spokenAnswerFor(items[1])).toBe('walk in a slow relaxed manner');
    });

    it('plans non-overlapping bars and synthesizes bounded stereo PCM', () => {
        const durations = new Map<string, number>([
            ['de:vorbestraft', 0.9],
            [`pl:${spokenAnswerFor(items[0])}`, 2.4],
            ['de:Er ist mehrfach vorbestraft.', 2.1],
            ['pl:On był wielokrotnie karany.', 1.9],
            ['en:saunter', 0.8],
            ['en:walk in a slow relaxed manner', 1.8],
            ['en:They sauntered down the quiet street.', 2.2],
        ]);
        const barSec = (60 / 128) * 4;
        const plan = planTrack(items, durations, barSec);
        expect(plan.timeline).toHaveLength(2);
        expect(plan.timeline[0].endBar).toBe(plan.timeline[1].startBar);
        expect(plan.timeline[0].revealBar - plan.timeline[0].recallBar).toBe(2);

        const clips = new Map<string, Float32Array>(
            [...durations.entries()].map(([k, sec]) => [k, new Float32Array(Math.floor(sec * 8000)).fill(0.2)]),
        );
        const {left, right, durationSec} = synthesizePcm(plan, clips, 128, 8000);
        expect(durationSec).toBeGreaterThan(20);
        expect(left.length).toBe(right.length);
        // zero przesterów / NaN
        let peak = 0;
        for (let i = 0; i < left.length; i += 37) {
            expect(Number.isFinite(left[i])).toBe(true);
            peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
        }
        expect(peak).toBeGreaterThan(0.2);
        expect(peak).toBeLessThanOrEqual(1.0);
    });
});
