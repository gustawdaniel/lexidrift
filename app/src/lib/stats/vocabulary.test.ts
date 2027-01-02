import { expect, it } from 'vitest';
import { wilson } from './log';
import { byBand, countLevels, difference, historyOf, inGoal, split, timeToUse, toActivate, writingSummary, type VocabWord } from './vocabulary';

const w = (word: string, rank: number, passive: number | null, active: number | null, lang: VocabWord['lang'] = 'es'): VocabWord => ({ id: word, word, lang, rank, passive, active, level: active === null ? 'understand' : 'asked' });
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

it('every word stands on exactly one step', () => {
	expect(countLevels(words)).toEqual({ met: 0, understand: 3, asked: 3, newSentence: 0, own: 0 });
});

it('compares two rates only with enough answers, and says when the difference may be chance', () => {
	expect(difference({ n: 19, ok: 19 }, { n: 100, ok: 10 }, wilson)).toBeNull();
	expect(difference({ n: 40, ok: 36 }, { n: 40, ok: 16 }, wilson)).toMatchObject({ sure: true });
	const close = difference({ n: 30, ok: 20 }, { n: 30, ok: 18 }, wilson)!;
	expect(close.sure).toBe(false);
	expect(close.lo).toBeLessThan(0);
	expect(close.hi).toBeGreaterThan(0);
});

it('time to use follows Kaplan–Meier: waiting words count until today', () => {
	const done = (days: number) => ({ days, done: true });
	const waiting = (days: number) => ({ days, done: false });
	// 10 słów: 5 udanych po 2 dniach → 50%; potem z 5 pozostałych 1 po 4 dniach → 60%
	const r = timeToUse([...Array.from({ length: 5 }, () => done(2)), done(4), waiting(4), waiting(6), waiting(6), waiting(6)]);
	expect(r.curve.map((p) => [p.x, Math.round(p.y * 100)])).toEqual([[0, 0], [2, 50], [4, 60]]);
	expect(r.median).toBe(2);
	expect(timeToUse([waiting(3), waiting(5)])).toMatchObject({ median: null });
	expect(timeToUse([]).curve).toHaveLength(1);
});

it('keeps passive independent when active recall is stronger and separates untested words', async () => {
    const {gapsOf} = await import('./vocabulary');
    expect(split([w('uno',1,.4,.9)])).toMatchObject({understand:.4, use:.9, onlyUnderstand:0});
    const day = {t:1, passive:4, active:2, gap:1, untested:1};
    expect(gapsOf([{...day,lang:'es'},{...day,lang:'de'}],['es'])).toEqual([{t:1,gap:1,untested:1}]);
});
