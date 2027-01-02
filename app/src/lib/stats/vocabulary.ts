// Luka między słownictwem biernym (rozumiem) i czynnym (sam użyję). Wszystkie liczby to suma szans przypomnienia,
// Część wspólna to mniejsza z dwóch prognoz. Czynna może przewyższać bierną.
import type { Lang } from '#lib/langs.js';
import { groupBy } from './log';

export interface VocabWord {
	id: string;
	word: string;
	lang: Lang;
	rank: number;
	passive: number | null;
	active: number | null; // null = nikt jeszcze nie sprawdził, czy umiesz go użyć
	level: Level;
}
// najwyższy stopień, na którym słowo się trzyma (api/src/v2/ladder.ts)
export type Level = 'met' | 'understand' | 'asked' | 'newSentence' | 'own';
export interface Rate {
	n: number;
	ok: number;
}
export interface TextRow {
	t: number;
	lang: Lang;
	words: number;
	ms: number;
	errors: number;
	used: [string, number][];
}
type Transfer = { recognize: number; missRecognition: number; produce: number; missProduction: number };
type Benchmark = { matrix: Transfer; scale: number; active: number | null; passive: number | null; n: number[] };
export interface Monitor {
	matrix: Transfer;
	groups: { lang: Lang; skill: string; n: number; expected: number; actual: number; ms: number }[];
	report?: { current: Benchmark; candidate: Benchmark; independent: Benchmark; shared: Benchmark };
	updatedAt?: string;
}
export interface Vocabulary {
	monitor?: Monitor;
	memoryModel?: string;
	words: VocabWord[];
	history: { t: number; lang: Lang; passive: number; active: number; gap?: number; untested?: number }[];
	goals: Partial<Record<Lang, number>>;
	texts: TextRow[];
	novelty: { lang: Lang; fresh: Rate; seen: Rate }[];
	sources: { lang: Lang; source: 'everyday' | 'interest' | 'own'; now: Rate; later: Rate }[];
	toUse: { lang: Lang; days: number; done: boolean }[];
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
		s.understand += passive;
		if (w.active === null) s.untested += passive;
		else {
			s.use += w.active;
			s.onlyUnderstand += Math.max(0, passive - w.active);
		}
	}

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

export function gapsOf(rows: Vocabulary['history'], langs: Lang[]) {
	return [...groupBy(rows.filter(r => langs.includes(r.lang) && r.gap != null && r.untested != null), r => r.t)]
		.map(([t, day]) => ({ t, gap: day.reduce((s,d) => s + d.gap!, 0), untested: day.reduce((s,d) => s + d.untested!, 0) }))
		.sort((a,b) => a.t - b.t);
}

export function historyOf(rows: Vocabulary['history'], langs: Lang[]) {
	return [...groupBy(rows.filter((r) => langs.includes(r.lang)), (r) => r.t)]
		.map(([t, day]) => ({ t, understand: day.reduce((s, d) => s + d.passive, 0), use: day.reduce((s, d) => s + d.active, 0) }))
		.sort((a, b) => a.t - b.t);
}

export const LEVELS: { key: Level; label: string; color: string }[] = [
	{ key: 'own', label: 'Used in my own text', color: 'var(--stage-mature)' },
	{ key: 'newSentence', label: 'Produced in a new sentence', color: 'var(--stage-strong)' },
	{ key: 'asked', label: 'Produced when asked', color: 'var(--stage-growing)' },
	{ key: 'understand', label: 'Only understood', color: 'var(--stage-young)' },
	{ key: 'met', label: 'Not sure yet', color: 'var(--viz-axis)' }
];

export const countLevels = (words: VocabWord[]): Record<Level, number> => {
	const n: Record<Level, number> = { met: 0, understand: 0, asked: 0, newSentence: 0, own: 0 };
	for (const w of words) n[w.level]++;
	return n;
};

export const sumRates = (rates: Rate[]): Rate => rates.reduce((s, r) => ({ n: s.n + r.n, ok: s.ok + r.ok }), { n: 0, ok: 0 });

// Różnica dwóch odsetków z 95% przedziałem (Newcombe, z przedziałów Wilsona); null, gdy za mało danych
export const MIN_COMPARE = 20;
export function difference(a: Rate, b: Rate, wilson: (ok: number, n: number) => [number, number] | null) {
	const [wa, wb] = [wilson(a.ok, a.n), wilson(b.ok, b.n)];
	if (!wa || !wb || a.n < MIN_COMPARE || b.n < MIN_COMPARE) return null;
	const [pa, pb] = [a.ok / a.n, b.ok / b.n];
	const d = pa - pb;
	const lo = d - Math.hypot(pa - wa[0], wb[1] - pb);
	const hi = d + Math.hypot(wa[1] - pa, pb - wb[0]);
	return { d, lo, hi, sure: lo > 0 || hi < 0 };
}

// Ile słów umiesz już sam podać po tylu dniach od zrozumienia. Kaplan–Meier: słowa, które jeszcze czekają,
// liczą się do dnia dzisiejszego zamiast zaniżać albo zawyżać wynik.
export function timeToUse(rows: { days: number; done: boolean }[]): { curve: { x: number; y: number; n: number }[]; median: number | null } {
	const curve = [{ x: 0, y: 0, n: rows.length }];
	let waiting = 1;
	let median: number | null = null;
	for (const x of [...new Set(rows.filter((r) => r.done).map((r) => r.days))].sort((a, b) => a - b)) {
		const atRisk = rows.filter((r) => r.days >= x).length;
		if (atRisk < 5) break; // koniec krzywej z kilku słów to przypadek, nie wynik
		waiting *= 1 - rows.filter((r) => r.done && r.days === x).length / atRisk;
		curve.push({ x, y: 1 - waiting, n: atRisk });
		if (median === null && waiting <= 0.5) median = x;
	}
	return { curve, median };
}
