import { expect, it } from 'vitest';
import { groupChecks, knowledgeOf, partsOf } from './known';

it('colours a word by what you can do with it, paler when it was never tested', () => {
	expect(knowledgeOf([1, 0.95, 0.8, 2])).toEqual({ color: 'var(--stage-mature)', text: 'understand 95%, use 80%' });
	expect(knowledgeOf([2, 0.95, 0.2, 1]).color).toBe('var(--stage-young)');
	expect(knowledgeOf([3, 0.95, 0.8, 0]).color).toContain('color-mix');
	expect(knowledgeOf([4, 0.2, 0.1, 0])).toEqual({ color: 'var(--viz-mid)', text: 'understand 20%, use 10% (estimated)' });
});

it('splits a bar into tested and estimated parts that add up to the understood words', () => {
	const c = (mean: number) => ({ mean, lo: mean, hi: mean });
	const band = { from: 1, to: 500, total: 500, passive: c(74), active: c(51), sure: { passive: 60, active: 45 }, tested: { meaning: 99, use: 90 } };
	expect(partsOf(band).map((p) => p.words)).toEqual([45, 6, 15, 8]);
	expect(partsOf({ ...band, sure: { passive: 80, active: 60 } }).every((p) => p.words >= 0)).toBe(true);
});

it('shows checks as the share right among words of similar frequency', () => {
	const checks = Array.from({ length: 16 }, (_, i) => ({ rank: 2 ** i, ok: i < 10 }));
	const groups = groupChecks(checks);
	expect(groups.map((g) => [g.y, g.note])).toEqual([[1, '8 of 8 right'], [0.25, '2 of 8 right']]);
	expect(groups[1].lo).toBeLessThan(0.25);
	expect(groupChecks([])).toEqual([]);
	expect(groupChecks(checks.slice(0, 1))).toHaveLength(1);
});
