import { expect, it } from 'vitest';
import { calibratedDrift } from './drift';
import type { Answer } from './log';

const answer = (over: Partial<Answer>) => ({ t: 1, lang: 'de', ok: true, hint: 0, committed: true, Rc: 0.5, ...over }) as Answer;

it('adds up results against the calibrated forecast, a hint counts as not recalled', () => {
	const [de, es] = calibratedDrift([
		answer({ t: 1 }), answer({ t: 2, hint: 1 }), answer({ t: 3, ok: false }), answer({ t: 4, lang: 'es', Rc: 0.8 }),
		answer({ t: 5, Rc: null }), answer({ t: 6, committed: false })
	]);
	expect(de.points.map((p) => p.y)).toEqual([0.5, 0, -0.5]);
	expect(es.points).toHaveLength(1);
	expect(es.points[0].y).toBeCloseTo(0.2, 6);
	expect(calibratedDrift([])).toEqual([]);
});
