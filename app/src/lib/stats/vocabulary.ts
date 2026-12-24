// Luka między słownictwem biernym (rozumiem) i czynnym (sam użyję). Wszystkie liczby to suma szans przypomnienia,
// więc dodają się: użyję + tylko rozumiem + niesprawdzone = rozumiem.
import type { Lang } from '#lib/langs.js';
import { groupBy } from './log';

export interface VocabWord {
	id: string;
	word: string;
	lang: Lang;
	rank: number;
	passive: number | null;
	active: number | null; // null = nikt jeszcze nie sprawdził, czy umiesz go użyć
}
export interface TextRow {
	t: number;
	lang: Lang;
	words: number;
	ms: number;
	errors: number;
	used: [string, number][];
}
export interface Vocabulary {
	words: VocabWord[];
	history: { t: number; lang: Lang; passive: number; active: number }[];
	goals: Partial<Record<Lang, number>>;
	texts: TextRow[];
}

export const DEFAULT_GOAL = 2000;
export const BANDS: [number, number, string][] = [[1, 500, '1–500'], [501, 1000, '501–1000'], [1001, 2000, '1001–2000'], [2001, 5000, '2001–5000'], [5001, Infinity, 'over 5000']];

export interface Split {
	started: number;
	use: number;
	onlyUnderstand: number;
	untested: number;
	understand: number;
}

export function split(words: VocabWord[]): Split {
	const s: Split = { started: words.length, use: 0, onlyUnderstand: 0, untested: 0, understand: 0 };
	for (const w of words) {
		const passive = w.passive ?? 0;
		if (w.active === null) s.untested += passive;
		else {
			s.use += w.active;
			s.onlyUnderstand += Math.max(0, passive - w.active);
		}
	}
	s.understand = s.use + s.onlyUnderstand + s.untested;
	return s;
}

export const goalFor = (v: Pick<Vocabulary, 'goals'>, lang: Lang) => v.goals[lang] ?? DEFAULT_GOAL;
export const inGoal = (v: Pick<Vocabulary, 'goals'>, words: VocabWord[]) => words.filter((w) => w.rank <= goalFor(v, w.lang));
export const byBand = (words: VocabWord[]) => BANDS.map(([lo, hi, label]) => ({ label, ...split(words.filter((w) => w.rank >= lo && w.rank <= hi)) }));

// Najczęstsze słowa, które rozumiesz, a których użycie zawodzi albo nie było sprawdzane
export const toActivate = (v: Pick<Vocabulary, 'goals'>, words: VocabWord[], n: number) =>
	inGoal(v, words)
		.filter((w) => (w.passive ?? 0) >= 0.6 && (w.active ?? 0) < 0.6)
		.sort((a, b) => a.rank - b.rank)
		.slice(0, n);

export function writingSummary(texts: TextRow[]) {
	const words = texts.reduce((s, t) => s + t.words, 0);
	const errors = texts.reduce((s, t) => s + t.errors, 0);
	const minutes = texts.reduce((s, t) => s + t.ms, 0) / 60_000;
	const used = new Map(texts.flatMap((t) => t.used.map(([w, rank]) => [`${t.lang}:${w}`, rank] as const)));
	return {
		texts: texts.length,
		words,
		errorsPer100: words ? (errors / words) * 100 : null,
		perMinute: minutes >= 0.5 ? words / minutes : null,
		different: used.size,
		bands: BANDS.map(([lo, hi, label]) => ({ label, n: [...used.values()].filter((r) => r >= lo && r <= hi).length }))
	};
}

export function historyOf(rows: Vocabulary['history'], langs: Lang[]) {
	return [...groupBy(rows.filter((r) => langs.includes(r.lang)), (r) => r.t)]
		.map(([t, day]) => ({ t, understand: day.reduce((s, d) => s + d.passive, 0), use: day.reduce((s, d) => s + d.active, 0) }))
		.sort((a, b) => a.t - b.t);
}
