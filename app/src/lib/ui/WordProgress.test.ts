import { render } from 'svelte/server';
import { expect, it } from 'vitest';
import { LANG_NAME } from '../langs';
import type { ReviewPreview, WordMemoryHistory } from '../state/api';
import { pathDomain } from './viz/WordPath.svelte';
import WordProgress, { memorySteps, memoryTrend } from './WordProgress.svelte';

const p = (day: number, s: number) => ({ t: Date.UTC(2026, 11, day), s });

it('compares the memory now with two weeks earlier, or with the start of a younger word', () => {
	expect(memoryTrend([])).toBeNull();
	expect(memoryTrend([p(1, 2)])).toBeNull();
	expect(memoryTrend([p(1, 9), p(5, 2), p(12, 3), p(20, 8)])).toMatchObject({ trend: 'better', now: 8, before: 2 });
	expect(memoryTrend([p(18, 10), p(20, 3)])).toMatchObject({ trend: 'worse', before: 10 });
	expect(memoryTrend([p(18, 10), p(20, 11)])?.trend).toBe('same');
});

const history: WordMemoryHistory = {
	answers: 2, correct: 1,
	points: [
		{ at: '2026-12-10T10:00:00Z', ok: true, days: 8, skill: 'passive', memory: { passive: [8, 5], active: [1, 6] } },
		{ at: '2026-12-20T10:00:00Z', ok: false, days: 0.5, skill: 'active', memory: { passive: [8, 5], active: [0.5, 7] } }
	]
};
const preview: ReviewPreview = {
	committed: true, rating: 3, at: '2026-12-21T10:00:00Z', skill: 'active',
	before: { due: '2026-12-21T10:00:00Z', memory: { passive: [8, 5], active: [0.5, 7] } },
	after: { due: '2026-12-23T10:00:00Z', memory: { passive: [9, 5], active: [2, 6.9] } }
};

it('keeps understanding and using apart, and ends with the answer on screen', () => {
	const steps = memorySteps(history, preview);
	// błędne użycie nie ruszyło rozumienia, więc nie ma tam punktu
	expect(steps.passive.map((x) => [x.s, x.asked, !!x.now])).toEqual([[8, true, false], [9, false, true]]);
	expect(steps.active.map((x) => [x.s, x.asked, !!x.now])).toEqual([[1, false, false], [0.5, true, false], [2, true, true]]);
	expect(memorySteps(history, { ...preview, after: null }).active).toHaveLength(2);
	expect(memorySteps({ ...history, points: [{ at: '2026-12-10T10:00:00Z', ok: true, days: 3 }] }).shared).toHaveLength(1);
});

it('does not blow a tiny step up to the whole diagram', () => {
	const { s, d } = pathDomain([{ s: 1, d: 5, note: '' }, { s: 1.1, d: 5.1, note: '' }]);
	expect(s[1] - s[0]).toBeCloseTo(1);
	expect(d[1] - d[0]).toBeCloseTo(2);
});

it('shows the frequency rank and keeps the chart closed until asked', () => {
	const html = render(WordProgress, { props: { id: 'x', lang: 'de', rank: 85 } }).body;
	expect(html).toContain('#85');
	expect(html).toContain(`most common in ${LANG_NAME.de}`);
	expect(html).toContain('Show progress');
	expect(html).not.toContain('<svg');
	expect(render(WordProgress, { props: { id: 'x', lang: 'de', rank: null } }).body).not.toContain('most common');
});
