// Liczby zbiorcze liczone z tego samego logu co wykresy, więc filtr języka i okresu działa na nie tak samo.
import type { Lang } from '#lib/langs.js';
import { dayKey, groupBy, median, quantiles, type Answer, type CardRow } from './log';

const DAY = 86_400_000;
const CAP_MS = 120_000;
export interface Share {
	label: string;
	n: number;
	ok: number;
}
export const share = (label: string, rows: { ok: boolean }[]): Share => ({ label, n: rows.length, ok: rows.filter((r) => r.ok).length });
export const rate = (s: { n: number; ok: number }) => (s.n ? s.ok / s.n : null);
export const minutesOf = (rows: Answer[]) => rows.reduce((s, a) => s + Math.min(a.ms ?? 0, CAP_MS), 0) / 60_000;

const endOfDay = (t: number) => new Date(t).setHours(24, 0, 0, 0);
export const shiftDay = (t: number, n: number) => {
	const d = new Date(t);
	return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, 12).getTime(); // południe: odporne na zmianę czasu
};

export function streakOf(answers: { t: number }[], now = Date.now()): number {
	const active = new Set(answers.map((a) => dayKey(a.t)));
	let i = active.has(dayKey(now)) ? 0 : 1; // dzisiejszy dzień jeszcze trwa
	let n = 0;
	while (active.has(dayKey(shiftDay(now, -i)))) {
		n++;
		i++;
	}
	return n;
}

export function overview(answers: Answer[], cards: CardRow[], now = Date.now()) {
	const first = answers.filter((a) => a.committed);
	const minutes = minutesOf(answers);
	const activeDays = new Set(answers.map((a) => dayKey(a.t))).size;
	const learned = cards.filter((c) => c.R !== null);
	return {
		cards: cards.length,
		recalled: learned.reduce((s, c) => s + c.R!, 0),
		mature: cards.filter((c) => c.S >= 21).length,
		due: cards.filter((c) => c.due < endOfDay(now)).length,
		answers: answers.length,
		all: share('all', answers),
		first: share('first', first),
		hints: answers.length ? answers.filter((a) => a.hint > 0).length / answers.length : null,
		minutes,
		activeDays,
		lapses: cards.reduce((s, c) => s + c.lapses, 0)
	};
}

export function perLanguage(answers: Answer[], cards: CardRow[], langs: Lang[], now = Date.now()) {
	const byAnswer = groupBy(answers, (a) => a.lang);
	const byCard = groupBy(cards, (c) => c.lang);
	return langs.map((lang) => {
		const o = overview(byAnswer.get(lang) ?? [], byCard.get(lang) ?? [], now);
		return { lang, cards: o.cards, answers: o.answers, first: rate(o.first), firstN: o.first.n, firstOk: o.first.ok, recalled: o.recalled, stability: median((byCard.get(lang) ?? []).map((c) => c.S)), due: o.due };
	});
}

// dni od `from` do dziś, także puste (przerwa w nauce też jest informacją)
export function daily(answers: Answer[], cards: CardRow[], from: number, now = Date.now()) {
	const byDay = groupBy(answers, (a) => dayKey(a.t));
	const created = groupBy(cards, (c) => dayKey(c.created));
	const out: { day: string; answers: number; correct: number; newWords: number; minutes: number }[] = [];
	for (let t = shiftDay(from, 0); dayKey(t) <= dayKey(now); t = shiftDay(t, 1)) {
		const rows = byDay.get(dayKey(t)) ?? [];
		out.push({ day: dayKey(t), answers: rows.length, correct: rows.filter((r) => r.ok).length, newWords: created.get(dayKey(t))?.length ?? 0, minutes: Math.round(minutesOf(rows) * 10) / 10 });
	}
	return out;
}

// Zaplanowane powtórki po dniach kalendarzowych; z limitem nadwyżka przechodzi na następny dzień, tak jak w sesji
export function forecast(cards: CardRow[], days: number, limit: number, now = Date.now()) {
	const scheduled = Array.from({ length: days }, () => 0);
	const end = endOfDay(now);
	for (const c of cards) {
		const i = c.due < end ? 0 : Math.floor((c.due - end) / DAY) + 1;
		if (i < days) scheduled[i]++;
	}
	let carry = 0;
	return scheduled.map((due, i) => {
		const total = due + carry;
		const planned = Math.min(limit, total);
		carry = total - planned;
		return { day: dayKey(shiftDay(now, i)), due, planned, carry };
	});
}

export function bucket<T extends { ok: boolean }>(rows: T[], edges: number[], labels: string[], pick: (r: T) => number | null): Share[] {
	return labels.map((label, i) => share(label, rows.filter((r) => {
		const v = pick(r);
		return v !== null && v >= edges[i] && v < edges[i + 1];
	})));
}

export function byMode(answers: Answer[]) {
	return [...groupBy(answers, (a) => a.mode)].map(([mode, rows]) => {
		const [p25, p50, p75] = quantiles(rows.filter((r) => r.ok && r.ms).map((r) => r.ms!), [0.25, 0.5, 0.75]);
		return { mode, n: rows.length, ok: rows.filter((r) => r.ok).length, accuracy: rate(share(mode, rows)), hints: rows.filter((r) => r.hint > 0).length / rows.length, p25, p50, p75 };
	});
}

// Ile z N najczęstszych słów języka jest zaczętych i ile trwa co najmniej 21 dni
export const coverage = (cards: CardRow[], tiers: number[]) =>
	tiers.map((top) => {
		const inTier = cards.filter((c) => c.rank !== null && c.rank <= top);
		return { top, started: inTier.length, mature: inTier.filter((c) => c.S >= 21).length };
	});
