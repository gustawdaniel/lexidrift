import { expect, it } from 'vitest';
import { daily } from './day';
import { fakeLog } from './fixture';
import { dayKey, type Answer } from './log';
import { GLIDE, meanFactor, positionAt, timeline, difficultyScale } from './movement';

const now = new Date(2027, 0, 3, 10).getTime();
function report(rows: Partial<Answer>[]) {
	const log = fakeLog(6, now, ['de']);
	log.answers = rows.map((r, i) => ({ ...log.answers[0], wi: 0, word: 'wird', lang: 'de' as const, t: now + i, S: 8, Sa: 3, D: 7, Da: 8, stateBefore: 2, ok: true, err: null, committed: true, mode: 'produce', ...r }));
	return daily(log, dayKey(now), ['de']);
}

it('compares the memory that was asked about, so a correct answer is not a drop (reported: wird)', () => {
	const word = report([{ skillChanges: { active: [2, 3, 8.4, 8], passive: [8, 9, 7, 7] } }]).words[0];
	expect(word).toMatchObject({ skill: 'active', s: 2, sa: 3, ds: 1, status: 'Review' });
	expect(word.path.map((p) => [p.t === null, p.s])).toEqual([[true, 2], [false, 3]]);
	// bez obu pomiarów zostaje stara karta, z ostrzeżeniem
	expect(report([{}])).toMatchObject({ mixed: true });
});

it('plays reviews in order and ends exactly where the day ended', () => {
	const words = [
		{ wi: 1, word: 'a', lang: 'de', path: [{ t: null, s: 1, d: 5, ok: null }, { t: 100, s: 4, d: 4, ok: true }, { t: 900, s: 1, d: 6, ok: false }] },
		{ wi: 2, word: 'new', lang: 'de', path: [{ t: 500, s: 2, d: 2, ok: true }] }
	];
	const line = timeline(words);
	expect(line.times).toEqual([100, 500, 900]);
	expect(line.at.get(1)).toEqual([0, 2]);
	const at = (i: number, pos: number) => positionAt(words[i].path, line.at.get(words[i].wi)!, pos);
	expect(at(0, 0)).toMatchObject({ s: 1, d: 5, step: 0 });
	expect(at(0, GLIDE / 2)!.s).toBeCloseTo(2); // połowa drogi na osi logarytmicznej
	expect(at(1, 1)).toBeNull();
	expect(at(1, 2)).toMatchObject({ s: 2 });
	const end = line.times.length + GLIDE;
	expect(at(0, end)).toMatchObject({ d: 6, step: 2, moving: false });
	expect(at(0, end)!.s).toBeCloseTo(1);
});

it('gives a typical factor with an interval, and none for a handful of words', () => {
	expect(meanFactor([2, 2, 2])).toBeNull();
	const f = meanFactor([0.5, 2, 2, 4, 1, 3, 0.8, 2])!;
	expect(f.lo).toBeLessThan(f.mean);
	expect(f.hi).toBeGreaterThan(f.mean);
	expect(meanFactor([2, 2, 2, 2, 2])!.mean).toBeCloseTo(2);
});

it('spreads hard words apart on the difficulty axis, in order and up to 10', () => {
	const at = [1, 2.1, 5, 8, 9, 9.5, 9.8, 9.9, 9.98, 10].map(difficultyScale);
	expect(at).toEqual([...at].sort((a, b) => a - b));
	expect(at.every(Number.isFinite)).toBe(true);
	// 9.5–10 dostaje ponad jedną trzecią osi, na zwykłej skali miało 5%
	expect((difficultyScale(10) - difficultyScale(9.5)) / (difficultyScale(10) - difficultyScale(1))).toBeGreaterThan(1 / 3);
});
