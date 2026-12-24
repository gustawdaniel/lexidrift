import { describe, expect, it } from 'vitest';
import { fakeLog } from './fixture';
import type { CardRow } from './log';
import { daily, forecast, overview, perLanguage, streakOf } from './summary';

const DAY = 86_400_000;
const now = new Date(2026, 11, 24, 15, 0).getTime();
const card = (due: number) => ({ due }) as CardRow;

describe('forecast', () => {
	it('moves reviews over the daily limit to the next days', () => {
		const cards = [...Array(150)].map(() => card(now - DAY)).concat([card(now + DAY), card(now + DAY)]);
		expect(forecast(cards, 4, 60, now).map((d) => [d.due, d.planned, d.carry])).toEqual([[150, 60, 90], [2, 60, 32], [0, 32, 0], [0, 0, 0]]);
	});

	it('counts by calendar day: late tonight is today, just after midnight is tomorrow', () => {
		const cards = [card(new Date(2026, 11, 24, 23, 59).getTime()), card(new Date(2026, 11, 25, 0, 1).getTime())];
		expect(forecast(cards, 2, 60, now).map((d) => [d.day, d.due])).toEqual([['2026-12-24', 1], ['2026-12-25', 1]]);
	});
});

it('streak survives until the end of today and breaks after an empty day', () => {
	const on = (...ago: number[]) => ago.map((d) => ({ t: now - d * DAY }));
	expect(streakOf(on(0, 1, 2, 4), now)).toBe(3);
	expect(streakOf(on(1, 2), now)).toBe(2);
	expect(streakOf(on(2, 3), now)).toBe(0);
	expect(streakOf([], now)).toBe(0);
});

it('days, languages and the total add up to the same numbers', () => {
	const log = fakeLog(500, now);
	const total = overview(log.answers, log.cards, now);
	const days = daily(log.answers, log.cards, now - 20 * DAY, now);
	const langs = perLanguage(log.answers, log.cards, ['en', 'es', 'ru', 'de'], now);
	const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
	expect(sum(days.map((d) => d.answers))).toBe(500);
	expect(sum(langs.map((l) => l.answers))).toBe(500);
	expect(sum(days.map((d) => d.newWords))).toBe(log.cards.length);
	expect(sum(langs.map((l) => l.recalled))).toBeCloseTo(total.recalled);
	expect(sum(forecast(log.cards, 30, 1000, now).map((d) => d.due))).toBe(log.cards.length);
	expect(forecast(log.cards, 30, 1000, now)[0].due).toBe(total.due);
});
