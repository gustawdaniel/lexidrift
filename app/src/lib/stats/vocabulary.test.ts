import { expect, it } from 'vitest';
import { byBand, historyOf, inGoal, split, toActivate, writingSummary, type VocabWord } from './vocabulary';

const w = (word: string, rank: number, passive: number | null, active: number | null, lang: VocabWord['lang'] = 'es'): VocabWord => ({ id: word, word, lang, rank, passive, active });
const words = [w('ser', 10, 0.9, 0.8), w('casa', 400, 0.9, 0.3), w('puente', 1500, 0.8, null), w('raro', 9000, 0.9, 0.1), w('nuevo', 700, null, null), w('brücke', 1500, 0.9, null, 'de')];

it('the parts add up to what you understand, in total and across bands', () => {
	const all = split(words);
	expect(all.use + all.onlyUnderstand + all.untested).toBeCloseTo(all.understand);
	expect(all).toMatchObject({ started: 6 });
	expect(all.use).toBeCloseTo(1.2);
	expect(all.untested).toBeCloseTo(1.7);
	const bands = byBand(words);
	expect(bands.map((b) => b.started)).toEqual([2, 1, 2, 0, 1]);
	expect(bands.reduce((s, b) => s + b.understand, 0)).toBeCloseTo(all.understand);
});

it('suggests frequent words within the goal of their language, the most common first', () => {
	expect(toActivate({ goals: { es: 2000, de: 1000 } }, words, 10).map((x) => x.word)).toEqual(['casa', 'puente']);
	expect(inGoal({ goals: {} }, words)).toHaveLength(5); // domyślnie 2000
});

it('writing: rates per text length, a word counted once per language', () => {
	const t = (lang: 'es' | 'de', used: [string, number][], errors: number) => ({ t: 1, lang, words: 50, ms: 300_000, errors, used });
	const s = writingSummary([t('es', [['casa', 400], ['ser', 10]], 4), t('es', [['casa', 400]], 1), t('de', [['casa', 6000]], 0)]);
	expect(s).toMatchObject({ texts: 3, words: 150, perMinute: 10, different: 3 });
	expect(s.errorsPer100).toBeCloseTo(3.33, 1);
	expect(s.bands.map((b) => b.n)).toEqual([2, 0, 0, 0, 1]);
	expect(writingSummary([])).toMatchObject({ errorsPer100: null, perMinute: null });
});

it('history sums only the selected languages', () => {
	const rows = [{ t: 2, lang: 'es' as const, passive: 5, active: 2 }, { t: 1, lang: 'es' as const, passive: 4, active: 1 }, { t: 2, lang: 'de' as const, passive: 9, active: 9 }];
	expect(historyOf(rows, ['es'])).toEqual([{ t: 1, understand: 4, use: 1 }, { t: 2, understand: 5, use: 2 }]);
});
