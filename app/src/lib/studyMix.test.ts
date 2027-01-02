import { expect, it } from 'vitest';
import { shareOut } from './studyMix';

it('keeps the whole day at 100% and the other two in proportion', () => {
	const mix = { minutes: 50, words: 0.6, write: 0.3, listen: 0.1 };
	const less = shareOut(mix, 'words', 0.2);
	expect(less.write).toBeCloseTo(0.6);
	expect(less.listen).toBeCloseTo(0.2);
	const all = shareOut(mix, 'words', 1);
	expect([all.write, all.listen]).toEqual([0, 0]);
	expect(shareOut(all, 'words', 0.5)).toMatchObject({ write: 0.25, listen: 0.25 });
	for (let v = 0; v <= 1; v += 0.05) {
		const m = shareOut(mix, 'listen', v);
		expect(m.words + m.write + m.listen).toBeCloseTo(1);
		expect(Math.min(m.words, m.write, m.listen)).toBeGreaterThanOrEqual(0);
	}
});
