import { expect, it } from 'vitest';
import { scoreTrend, wordAt } from './episodes';

it('finds the word being spoken, also in the pause after it', () => {
	const words = [{ start: 0.2 }, { start: 0.8 }, { start: 2 }];
	expect([0, 0.2, 0.79, 0.8, 1.9, 99].map((t) => wordAt(words, t))).toEqual([-1, 0, 0, 1, 1, 2]);
	expect(wordAt([], 1)).toBe(-1);
});

it('compares the last five scores with the five before', () => {
	expect(scoreTrend([])).toBeNull();
	expect(scoreTrend([50, 60])).toEqual({ recent: 55, before: null });
	expect(scoreTrend([20, 30, 40, 70, 70, 80, 80, 80])).toEqual({ recent: 76, before: 30 });
});

it('separates finished episodes from the ones still waiting', async () => {
	const { splitEpisodes } = await import('./episodes');
	const e = (id: string, status: string, finishedAt: string | null = null) => ({ id, status, finishedAt });
	const out = splitEpisodes([e('new', 'ready'), e('old', 'ready', '2027-01-01'), e('making', 'rendering'), e('last', 'ready', '2027-01-02')]);
	expect([out.open.map((x) => x.id), out.finished.map((x) => x.id), out.ready]).toEqual([['new', 'making'], ['last', 'old'], 1]);
});
