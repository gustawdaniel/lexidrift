import { render } from 'svelte/server';
import { expect, it } from 'vitest';
import { LANG_NAME } from '../langs';
import WordProgress, { memoryTrend } from './WordProgress.svelte';

const p = (day: number, days: number) => ({ at: new Date(Date.UTC(2026, 11, day)).toISOString(), ok: true, days });

it('compares the memory now with two weeks earlier, or with the start of a younger word', () => {
	expect(memoryTrend([])).toBeNull();
	expect(memoryTrend([p(1, 2)])).toBeNull();
	expect(memoryTrend([p(1, 9), p(5, 2), p(12, 3), p(20, 8)])).toMatchObject({ trend: 'better', now: 8, before: 2 });
	expect(memoryTrend([p(18, 10), p(20, 3)])).toMatchObject({ trend: 'worse', before: 10 });
	expect(memoryTrend([p(18, 10), p(20, 11)])?.trend).toBe('same');
});

it('shows the frequency rank and keeps the chart closed until asked', () => {
	const html = render(WordProgress, { props: { id: 'x', lang: 'de', rank: 85 } }).body;
	expect(html).toContain('#85');
	expect(html).toContain(`most common in ${LANG_NAME.de}`);
	expect(html).toContain('Show progress');
	expect(html).not.toContain('<svg');
	expect(render(WordProgress, { props: { id: 'x', lang: 'de', rank: null } }).body).not.toContain('most common');
});
