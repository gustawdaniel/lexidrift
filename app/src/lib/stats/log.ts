// Surowy log odpowiedzi (/v2/stats/log) + narzędzia statystyczne liczone w przeglądarce.
import type { TimingSnapshot } from '../timer';
import type { Lang } from '#lib/langs.js';

export type MemoryChange = [number | null, number | null, number | null, number | null];
type SkillChanges = Record<'active' | 'passive', MemoryChange>;
export interface Choice extends TimingSnapshot {
	runId: string;
	lang: Lang;
	words: [string, string];
	step: number;
	index: number;
	total: number;
	prompt: string;
	translation: string;
	ruleText: string;
	rule: 'initial' | 'hidden' | 'opened' | 'after-error';
	answer: string | null;
	expected: string;
	correct: boolean | null;
}
export interface LogResponse {
	choices?: Choice[];
	skillChanges?: Record<number, SkillChanges>;
	skillsSavedFrom?: number | null; // wcześniejsze zmiany obu pamięci są odtworzone z historii
	generatedAt: string;
	columns: string[];
	modes: string[];
	words: [string, string, number | null][];
	rows: (number | null)[][];
	truncated: boolean;
	cardColumns: string[];
	cards: (number | null)[][];
	errorClasses?: string[];
}

export type AnswerSource = 'new' | 'review' | 'relearn' | 'drill';

export interface Answer {
	t: number;
	wi: number;
	word: string;
	lang: Lang;
	rank: number | null;
	mode: string;
	ok: boolean;
	ms: number | null;
	med: number | null;
	hint: number;
	R: number | null;
	Rc: number | null; // ta sama prognoza po kalibracji na odpowiedziach ucznia (od 2027-01-02)
	committed: boolean;
	score: number | null;
	elapsed: number | null;
	S: number | null;
	Sa: number | null;
	D: number | null;
	Da?: number | null;
	skillChanges?: SkillChanges;
	stateBefore: number | null;
	rating: number | null;
	source: AnswerSource;
	attempt: number | null;
	gap: number | null;
	len: number | null;
	shownAt: number | null;
	answeredAt: number | null;
	wallMs: number | null;
	pausedMs: number | null;
	pauseCount: number | null;
	err: ErrorClass | null; // klasa błędu (tylko złe odpowiedzi)
	cw: number | null; // pomyłka z innym słowem: jego indeks w log.words
}

export type ErrorClass = 'blank' | 'typo' | 'form' | 'confusion' | 'other' | 'meaning';

export interface CardRow {
	wi: number;
	word: string;
	lang: Lang;
	rank: number | null;
	S: number;
	D: number;
	state: number;
	due: number;
	reps: number;
	lapses: number;
	R: number | null;
	created: number;
}

export interface Log {
	choices?: Choice[];
	skillsSavedFrom?: number | null;
	generatedAt: string;
	truncated: boolean;
	answers: Answer[];
	cards: CardRow[];
	modes: string[];
	words: { word: string; lang: Lang; rank: number | null }[];
}

const SOURCES: AnswerSource[] = ['new', 'review', 'relearn', 'drill'];

export function decodeLog(res: LogResponse): Log {
	const col = (name: string) => res.columns.indexOf(name);
	const ix = Object.fromEntries(['t', 'w', 'm', 'ok', 'ms', 'med', 'h', 'R', 'c', 'sc', 'el', 'S', 'D', 'att', 'gap', 'len', 'shown', 'ans', 'wall', 'pms', 'pcnt', 'Sa', 'st', 'rat', 'src', 'err', 'cw', 'Da', 'Rc'].map((k) => [k, col(k)]));
	const answers = res.rows.map((r, i): Answer => {
		const wi = r[ix.w] as number;
		const [word, lang, rank] = res.words[wi];
		const rawSrc = ix.src >= 0 ? r[ix.src] : null;
		const committed = r[ix.c] === 1;
		const R = r[ix.R];
		const S = r[ix.S];
		// kompatybilność wsteczna ze starszym API bez kolumny src
		const fallbackSrc: AnswerSource = R === null && S === null ? 'new' : committed ? 'review' : 'relearn';
		return {
			t: r[ix.t] as number,
			wi,
			word,
			lang: lang as Lang,
			rank,
			mode: res.modes[r[ix.m] as number],
			ok: r[ix.ok] === 1,
			ms: r[ix.ms],
			med: r[ix.med],
			hint: (r[ix.h] as number) ?? 0,
			R,
			Rc: r[ix.Rc] ?? null,
			committed,
			score: r[ix.sc],
			elapsed: r[ix.el],
			S,
			Sa: ix.Sa >= 0 ? r[ix.Sa] : null,
			D: r[ix.D],
			Da: r[ix.Da] ?? null,
			skillChanges: res.skillChanges?.[i],
			stateBefore: ix.st >= 0 ? r[ix.st] : null,
			rating: ix.rat >= 0 ? r[ix.rat] : null,
			source: typeof rawSrc === 'number' && SOURCES[rawSrc] ? SOURCES[rawSrc] : fallbackSrc,
			attempt: r[ix.att],
			gap: r[ix.gap],
			len: ix.len >= 0 ? r[ix.len] : null,
			shownAt: ix.shown >= 0 ? r[ix.shown] : null,
			answeredAt: ix.ans >= 0 ? r[ix.ans] : null,
			wallMs: ix.wall >= 0 ? r[ix.wall] : null,
			pausedMs: ix.pms >= 0 ? r[ix.pms] : null,
			pauseCount: ix.pcnt >= 0 ? r[ix.pcnt] : null,
			err: ix.err >= 0 && r[ix.err] !== null ? ((res.errorClasses?.[r[ix.err] as number] as ErrorClass) ?? null) : null,
			cw: ix.cw >= 0 ? r[ix.cw] : null
		};
	});
	const cc = (name: string) => res.cardColumns.indexOf(name);
	const cards = res.cards.map((r): CardRow => {
		const wi = r[cc('w')] as number;
		const [word, lang, rank] = res.words[wi];
		return {
			wi,
			word,
			lang: lang as Lang,
			rank,
			S: r[cc('S')] as number,
			D: r[cc('D')] as number,
			state: r[cc('state')] as number,
			due: r[cc('due')] as number,
			reps: r[cc('reps')] as number,
			lapses: r[cc('lapses')] as number,
			R: r[cc('R')],
			created: r[cc('created')] as number
		};
	});
	const words = res.words.map(([word, lang, rank]) => ({ word, lang: lang as Lang, rank }));
	return { choices: res.choices ?? [], generatedAt: res.generatedAt, truncated: res.truncated, answers, cards, modes: res.modes, words, skillsSavedFrom: res.skillsSavedFrom ?? null };
}

// ---------- statystyka ----------

export function quantile(sorted: number[], q: number): number | null {
	if (!sorted.length) return null;
	const pos = (sorted.length - 1) * q;
	const lo = Math.floor(pos);
	const hi = Math.ceil(pos);
	return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

export function quantiles(values: number[], qs: number[]): (number | null)[] {
	const s = [...values].sort((a, b) => a - b);
	return qs.map((q) => quantile(s, q));
}

export const median = (values: number[]) => quantiles(values, [0.5])[0];

// 95% przedział Wilsona dla proporcji
export function wilson(ok: number, n: number, z = 1.96): [number, number] | null {
	if (!n) return null;
	const p = ok / n;
	const d = 1 + (z * z) / n;
	const c = (p + (z * z) / (2 * n)) / d;
	const h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
	return [Math.max(0, c - h), Math.min(1, c + h)];
}

export function groupBy<T, K>(rows: T[], key: (r: T) => K): Map<K, T[]> {
	const m = new Map<K, T[]>();
	for (const r of rows) {
		const k = key(r);
		const list = m.get(k);
		if (list) list.push(r);
		else m.set(k, [r]);
	}
	return m;
}

export interface Bin {
	lo: number;
	hi: number;
	label: string;
}

export function makeBins(edges: number[], label: (lo: number, hi: number, i: number) => string): Bin[] {
	return edges.slice(0, -1).map((lo, i) => ({ lo, hi: edges[i + 1], label: label(lo, edges[i + 1], i) }));
}

export function binOf(bins: Bin[], v: number): number {
	for (let i = 0; i < bins.length; i++) if (v >= bins[i].lo && v < bins[i].hi) return i;
	return -1;
}

// Kalibracja: O = trafione, E = Σp, nadwyżka O−E, z = (O−E)/√Σp(1−p), Brier, log-loss
export interface Calib {
	n: number;
	observed: number;
	expected: number;
	surplus: number; // O − E (w odpowiedziach)
	surplusRate: number | null; // (O − E)/n (w punktach procentowych /100)
	sd: number; // √Σp(1−p)
	z: number | null;
	brier: number | null;
	logLoss: number | null;
	meanP: number | null;
	rate: number | null;
	ci: [number, number] | null; // Wilson dla trafności
}

export function calib(rows: { ok: boolean; R: number | null }[]): Calib {
	let n = 0, o = 0, e = 0, v = 0, brier = 0, ll = 0;
	for (const r of rows) {
		if (r.R === null) continue;
		const p = Math.min(0.999, Math.max(0.001, r.R));
		const y = r.ok ? 1 : 0;
		n++;
		o += y;
		e += p;
		v += p * (1 - p);
		brier += (p - y) ** 2;
		ll -= y ? Math.log(p) : Math.log(1 - p);
	}
	const sd = Math.sqrt(v);
	return {
		n,
		observed: o,
		expected: e,
		surplus: o - e,
		surplusRate: n ? (o - e) / n : null,
		sd,
		z: n && sd > 0 ? (o - e) / sd : null,
		brier: n ? brier / n : null,
		logLoss: n ? ll / n : null,
		meanP: n ? e / n : null,
		rate: n ? o / n : null,
		ci: wilson(o, n)
	};
}

// ---------- formatowanie ----------

export const pc = (v: number | null | undefined, digits = 0) => (v === null || v === undefined || Number.isNaN(v) ? '—' : `${(v * 100).toFixed(digits)}%`);
export const pp = (v: number | null | undefined, digits = 1) =>
	v === null || v === undefined || Number.isNaN(v) ? '—' : `${v >= 0 ? '+' : '−'}${Math.abs(v * 100).toFixed(digits)} pp`;
export const num = (v: number | null | undefined, digits = 1) => (v === null || v === undefined || Number.isNaN(v) ? '—' : v.toFixed(digits));
export const signed = (v: number | null | undefined, digits = 1) => (v === null || v === undefined ? '—' : `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(digits)}`);
export const secs = (ms: number | null | undefined) => (ms === null || ms === undefined ? '—' : ms < 10_000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms / 1000)}s`);
export const days = (v: number | null | undefined) => (v === null || v === undefined ? '—' : v < 1 ? `${(v * 24).toFixed(1)}h` : v < 60 ? `${v.toFixed(1)}d` : `${(v / 30).toFixed(1)}mo`);
export const dayKey = (t: number) => {
	const d = new Date(t);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

// Uniwersalne sortowanie wierszy tabel statystyk (null/undefined zawsze na końcu)
export function sortRows<T>(rows: T[], pick: (row: T) => string | number | null | undefined, asc: boolean): T[] {
	return [...rows].sort((a, b) => {
		const x = pick(a);
		const y = pick(b);
		if (x === null || x === undefined) return y === null || y === undefined ? 0 : 1;
		if (y === null || y === undefined) return -1;
		const d = typeof x === 'string' ? x.localeCompare(String(y)) : x - (y as number);
		return asc ? d : -d;
	});
}
