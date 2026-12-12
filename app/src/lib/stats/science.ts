// Analizy "Memory science": osobiste prawo zapominania (MLE), anatomia błędów, sieć pomyłek, pochłaniacze czasu.
import { groupBy, type Answer } from './log.js';

// ---------- krzywa zapominania FSRS-6: R(t, S) = (1 + f·t/S)^(−d), f = 0.9^(−1/d) − 1 ----------

const factorOf = (d: number) => Math.pow(0.9, -1 / d) - 1;
export const fsrsR = (t: number, S: number, d: number) => Math.pow(1 + (factorOf(d) * t) / S, -d);

// Wykładnik d (decay) odczytany z przewidywań, które FSRS zapisał przy odpowiedziach (R, t, S) — bez zgadywania wersji.
export function estimateDecay(rows: { R: number; t: number; S: number }[]): number {
	const ds: number[] = [];
	for (const r of rows) {
		if (r.t <= 0 || r.S <= 0 || r.R <= 0.05 || r.R >= 0.995) continue;
		let lo = 0.01;
		let hi = 2;
		// R maleje z d przy stałym t/S > 1 i rośnie przy t/S < 1 — szukamy bisekcją |R(d) − R|
		const f = (d: number) => fsrsR(r.t, r.S, d) - r.R;
		const sign = Math.sign(f(lo));
		if (sign === Math.sign(f(hi))) continue;
		for (let i = 0; i < 40; i++) {
			const mid = (lo + hi) / 2;
			if (Math.sign(f(mid)) === sign) lo = mid;
			else hi = mid;
		}
		ds.push((lo + hi) / 2);
	}
	if (!ds.length) return 0.5;
	ds.sort((a, b) => a - b);
	return ds[Math.floor(ds.length / 2)];
}

export interface DecayRow {
	ok: boolean;
	t: number; // dni od poprzedniej powtórki
	S: number; // stabilność przed (dni)
}

export interface Fit {
	n: number;
	k: number | null; // mnożnik stabilności: 1 = jak FSRS, 0.5 = pamięć trwa o połowę krócej
	lo: number | null; // 95% przedział k (profil wiarygodności)
	hi: number | null;
	eps: number | null; // błędy niezależne od czasu (pomyłki, niejednoznaczne zadania): R_obs = (1 − ε)·R
	epsLo: number | null;
	epsHi: number | null;
	llGain: number | null; // poprawa log-likelihood względem FSRS (k=1, ε=0); > 3.0 ⇒ istotne przy 2 st. swobody
	brierFsrs: number | null;
	brierFit: number | null;
}

const K_GRID = Array.from({ length: 121 }, (_, i) => Math.exp(Math.log(0.05) + (i / 120) * (Math.log(8) - Math.log(0.05))));
const E_GRID = Array.from({ length: 51 }, (_, i) => i * 0.01);

function prob(r: DecayRow, k: number, eps: number, d: number): number {
	return Math.min(1 - 1e-6, Math.max(1e-6, (1 - eps) * fsrsR(r.t, k * r.S, d)));
}

function logLik(rows: DecayRow[], k: number, eps: number, d: number): number {
	let ll = 0;
	for (const r of rows) {
		const p = prob(r, k, eps, d);
		ll += r.ok ? Math.log(p) : Math.log(1 - p);
	}
	return ll;
}

function brier(rows: DecayRow[], k: number, eps: number, d: number): number {
	return rows.reduce((s, r) => s + (prob(r, k, eps, d) - (r.ok ? 1 : 0)) ** 2, 0) / rows.length;
}

// Dwa parametry (największa wiarygodność na siatce): k — tempo zapominania względem FSRS,
// ε — stały odsetek błędów niezależny od czasu (interferencja, niejednoznaczne zadania, nieuwaga).
// Bez ε model tłumaczyłby każdy taki błąd "szybszym zapominaniem". Przedziały: profil wiarygodności, 2·ΔLL ≤ 3.84.
export function fitDecay(rows: DecayRow[], d: number): Fit {
	const n = rows.length;
	const none = { n, k: null, lo: null, hi: null, eps: null, epsLo: null, epsHi: null, llGain: null, brierFsrs: null, brierFit: null };
	if (n < 15) return none;
	const ll = K_GRID.map((k) => E_GRID.map((e) => logLik(rows, k, e, d)));
	let bi = 0;
	let bj = 0;
	for (let i = 0; i < K_GRID.length; i++) for (let j = 0; j < E_GRID.length; j++) if (ll[i][j] > ll[bi][bj]) [bi, bj] = [i, j];
	const best = ll[bi][bj];
	const kIn = K_GRID.filter((_, i) => best - Math.max(...ll[i]) <= 1.92);
	const eIn = E_GRID.filter((_, j) => best - Math.max(...ll.map((row) => row[j])) <= 1.92);
	const k = K_GRID[bi];
	const eps = E_GRID[bj];
	return {
		n,
		k,
		lo: kIn[0],
		hi: kIn[kIn.length - 1],
		eps,
		epsLo: eIn[0],
		epsHi: eIn[eIn.length - 1],
		llGain: best - logLik(rows, 1, 0, d),
		brierFsrs: brier(rows, 1, 0, d),
		brierFit: brier(rows, k, eps, d)
	};
}

export const fitR = (f: Fit, t: number, S: number, d: number) => (1 - (f.eps ?? 0)) * fsrsR(t, (f.k ?? 1) * S, d);

export function decayRows(answers: Answer[]): DecayRow[] {
	return answers
		.filter((a) => a.committed && a.R !== null && a.S !== null && a.S > 0 && a.elapsed !== null && a.elapsed >= 0)
		.map((a) => ({ ok: a.ok, t: a.elapsed!, S: a.S! }));
}

// ---------- sieć pomyłek ----------

export interface Edge {
	a: number;
	b: number;
	n: number;
}

// Pary słów mylonych ze sobą (kierunek pomijamy: por→para i para→por to jedna krawędź).
export function confusionEdges(answers: Answer[]): Edge[] {
	const m = new Map<string, Edge>();
	for (const x of answers) {
		if (x.err !== 'confusion' || x.cw === null) continue;
		const [a, b] = x.wi < x.cw ? [x.wi, x.cw] : [x.cw, x.wi];
		const key = `${a}:${b}`;
		const e = m.get(key) ?? { a, b, n: 0 };
		e.n++;
		m.set(key, e);
	}
	return [...m.values()].sort((x, y) => y.n - x.n);
}

export interface NodePos {
	id: number;
	x: number;
	y: number;
	deg: number;
}

// Układ siłowy Fruchtermana–Reingolda dla jednej spójnej składowej, wynik w [0,1]².
function layoutComponent(nodes: number[], edges: Edge[], iterations: number): NodePos[] {
	const N = nodes.length;
	const idx = new Map(nodes.map((id, i) => [id, i]));
	const pos = nodes.map((id, i) => {
		const a = (2 * Math.PI * i) / N;
		return { id, x: 0.5 + 0.4 * Math.cos(a), y: 0.5 + 0.4 * Math.sin(a), deg: 0 };
	});
	for (const e of edges) {
		pos[idx.get(e.a)!].deg += e.n;
		pos[idx.get(e.b)!].deg += e.n;
	}
	if (N <= 2) {
		pos.forEach((p, i) => ((p.x = N === 1 ? 0.5 : i === 0 ? 0.15 : 0.85), (p.y = 0.5)));
		return pos;
	}
	const k = 1.4 * Math.sqrt(1 / N);
	let temp = 0.1;
	for (let it = 0; it < iterations; it++) {
		const disp = pos.map(() => ({ x: 0, y: 0 }));
		for (let i = 0; i < N; i++)
			for (let j = i + 1; j < N; j++) {
				const dx = pos[i].x - pos[j].x || 1e-4;
				const dy = pos[i].y - pos[j].y || 1e-4;
				const dist = Math.max(1e-3, Math.hypot(dx, dy));
				const f = (k * k) / dist;
				disp[i].x += (dx / dist) * f;
				disp[i].y += (dy / dist) * f;
				disp[j].x -= (dx / dist) * f;
				disp[j].y -= (dy / dist) * f;
			}
		for (const e of edges) {
			const i = idx.get(e.a)!;
			const j = idx.get(e.b)!;
			const dx = pos[i].x - pos[j].x;
			const dy = pos[i].y - pos[j].y;
			const dist = Math.max(1e-3, Math.hypot(dx, dy));
			const f = (dist * dist) / k;
			disp[i].x -= (dx / dist) * f;
			disp[i].y -= (dy / dist) * f;
			disp[j].x += (dx / dist) * f;
			disp[j].y += (dy / dist) * f;
		}
		for (let i = 0; i < N; i++) {
			const len = Math.max(1e-6, Math.hypot(disp[i].x, disp[i].y));
			pos[i].x += (disp[i].x / len) * Math.min(len, temp);
			pos[i].y += (disp[i].y / len) * Math.min(len, temp);
		}
		temp = Math.max(0.002, temp * 0.98);
	}
	const xs = pos.map((p) => p.x);
	const ys = pos.map((p) => p.y);
	const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
	// każda oś osobno: składowa wypełnia całą komórkę (wydłużone łańcuchy nie zostają płaskim paskiem)
	for (const p of pos) {
		p.x = x1 > x0 ? (p.x - x0) / (x1 - x0) : 0.5;
		p.y = y1 > y0 ? (p.y - y0) / (y1 - y0) : 0.5;
	}
	return pos;
}

// Graf pomyłek: każda spójna składowa układana osobno (inaczej odpychają się i zapadają w kłębki),
// potem składowe pakowane w rzędy, komórka proporcjonalna do √(liczby węzłów). Wynik w [0,1]² dla płótna o proporcjach `aspect`.
export function forceLayout(nodes: number[], edges: Edge[], aspect = 1.6, iterations = 300): NodePos[] {
	if (!nodes.length) return [];
	const parent = new Map(nodes.map((n) => [n, n]));
	const find = (x: number): number => (parent.get(x) === x ? x : (parent.set(x, find(parent.get(x)!)), parent.get(x)!));
	for (const e of edges) parent.set(find(e.a), find(e.b));
	const comps = [...groupBy(nodes, find).values()].sort((a, b) => b.length - a.length);
	const sizes = comps.map((c) => Math.pow(c.length, 0.6));
	const rowMax = aspect * Math.sqrt(sizes.reduce((s, x) => s + x * x, 0)) * 1.1;
	const placed: { comp: number[]; x: number; y: number; s: number }[] = [];
	let x = 0;
	let y = 0;
	let rowH = 0;
	comps.forEach((comp, i) => {
		const s = sizes[i];
		if (x > 0 && x + s > rowMax) {
			x = 0;
			y += rowH;
			rowH = 0;
		}
		placed.push({ comp, x, y, s });
		x += s;
		rowH = Math.max(rowH, s);
	});
	const totalW = Math.max(...placed.map((p) => p.x + p.s));
	const totalH = y + rowH;
	// każda oś skalowana osobno: graf wypełnia całe płótno (bez pustych pasów nad i pod)
	const sx = 1 / totalW;
	const sy = 1 / totalH;
	const out: NodePos[] = [];
	for (const p of placed) {
		const sub = layoutComponent(p.comp, edges.filter((e) => p.comp.includes(e.a)), iterations);
		const pad = p.comp.length > 2 ? 0.1 : 0.22;
		for (const n of sub) {
			out.push({
				...n,
				x: 0.03 + 0.94 * (p.x + p.s * (pad + (1 - 2 * pad) * n.x)) * sx,
				y: 0.06 + 0.9 * (p.y + p.s * (pad + (1 - 2 * pad) * n.y)) * sy
			});
		}
	}
	return out;
}

// ---------- regresja logistyczna (IRLS z łagodnym ridge) ----------
// Wszystkie czynniki naraz: efekt każdego jest oczyszczony z pozostałych (pora dnia ≠ zmęczenie ≠ typ ćwiczenia).

export interface Coef {
	name: string;
	beta: number;
	se: number;
	or: number;
	lo: number;
	hi: number;
	p: number;
}

export interface LogitFit {
	n: number;
	coefs: Coef[];
	ll: number;
	ll0: number;
	mcfadden: number;
	auc: number;
	cov: number[][];
}

function solve(A: number[][], b: number[]): number[] {
	const n = b.length;
	const M = A.map((row, i) => [...row, b[i]]);
	for (let c = 0; c < n; c++) {
		let piv = c;
		for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
		[M[c], M[piv]] = [M[piv], M[c]];
		const d = M[c][c] || 1e-12;
		for (let r = 0; r < n; r++) {
			if (r === c) continue;
			const f = M[r][c] / d;
			for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
		}
	}
	return M.map((row, i) => row[n] / (row[i] || 1e-12));
}

function invert(A: number[][]): number[][] {
	const n = A.length;
	const cols = Array.from({ length: n }, (_, j) => solve(A, Array.from({ length: n }, (_, i) => (i === j ? 1 : 0))));
	return Array.from({ length: n }, (_, i) => cols.map((col) => col[i]));
}

// rozkład normalny: dwustronne p z |z|
function pValue(z: number): number {
	const t = 1 / (1 + 0.2316419 * Math.abs(z));
	const d = 0.3989423 * Math.exp((-z * z) / 2);
	const tail = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
	return Math.min(1, 2 * tail);
}

export function logistic(X: number[][], y: number[], names: string[], ridge = 0.5): LogitFit {
	const n = X.length;
	const p = names.length;
	let beta = new Array(p).fill(0);
	let H: number[][] = [];
	for (let it = 0; it < 30; it++) {
		const g = new Array(p).fill(0);
		H = Array.from({ length: p }, () => new Array(p).fill(0));
		for (let i = 0; i < n; i++) {
			const eta = X[i].reduce((s, x, j) => s + x * beta[j], 0);
			const mu = 1 / (1 + Math.exp(-eta));
			const w = Math.max(1e-6, mu * (1 - mu));
			for (let j = 0; j < p; j++) {
				g[j] += X[i][j] * (y[i] - mu);
				for (let k = j; k < p; k++) H[j][k] += w * X[i][j] * X[i][k];
			}
		}
		for (let j = 0; j < p; j++) for (let k = 0; k < j; k++) H[j][k] = H[k][j];
		// ridge bez wyrazu wolnego (kolumna 0)
		for (let j = 1; j < p; j++) {
			H[j][j] += ridge;
			g[j] -= ridge * beta[j];
		}
		const step = solve(H, g);
		beta = beta.map((b, j) => b + step[j]);
		if (Math.max(...step.map(Math.abs)) < 1e-7) break;
	}
	const cov = invert(H);
	let ll = 0;
	const scores: { s: number; y: number }[] = [];
	for (let i = 0; i < n; i++) {
		const eta = X[i].reduce((s, x, j) => s + x * beta[j], 0);
		const mu = Math.min(1 - 1e-9, Math.max(1e-9, 1 / (1 + Math.exp(-eta))));
		ll += y[i] ? Math.log(mu) : Math.log(1 - mu);
		scores.push({ s: eta, y: y[i] });
	}
	const base = y.reduce((a, b) => a + b, 0) / n;
	const ll0 = y.reduce((s, v) => s + (v ? Math.log(base) : Math.log(1 - base)), 0);
	// AUC (Mann–Whitney)
	scores.sort((a, b) => a.s - b.s);
	let rankSum = 0;
	let pos = 0;
	scores.forEach((x, i) => {
		if (x.y) {
			rankSum += i + 1;
			pos++;
		}
	});
	const neg = n - pos;
	const auc = pos && neg ? (rankSum - (pos * (pos + 1)) / 2) / (pos * neg) : 0.5;
	const coefs = names.map((name, j) => {
		const se = Math.sqrt(Math.max(0, cov[j][j]));
		return { name, beta: beta[j], se, or: Math.exp(beta[j]), lo: Math.exp(beta[j] - 1.96 * se), hi: Math.exp(beta[j] + 1.96 * se), p: pValue(beta[j] / (se || 1e-12)) };
	});
	return { n, coefs, ll, ll0, mcfadden: 1 - ll / ll0, auc, cov };
}

// ---------- historia ΣR: ile słów oczekiwanie pamiętasz w danej chwili ----------
// Dla każdego słowa: zapisane do FSRS powtórki (chwila, S po powtórce). R(T) = krzywa zapominania od ostatniej powtórki przed T.
export function recallHistory(answers: Answer[], days: number[], decay: number, horizonDays = 0): Map<string, number[]> {
	const byWord = new Map<number, { t: number; S: number; lang: string }[]>();
	for (const a of answers) {
		if (!a.committed || a.Sa === null || a.Sa <= 0) continue;
		if (!byWord.has(a.wi)) byWord.set(a.wi, []);
		byWord.get(a.wi)!.push({ t: a.t, S: a.Sa, lang: a.lang });
	}
	const out = new Map<string, number[]>();
	for (const events of byWord.values()) {
		events.sort((a, b) => a.t - b.t);
		const lang = events[0].lang;
		if (!out.has(lang)) out.set(lang, new Array(days.length).fill(0));
		const series = out.get(lang)!;
		let k = -1;
		days.forEach((T, di) => {
			while (k + 1 < events.length && events[k + 1].t <= T) k++;
			if (k < 0) return;
			const e = events[k];
			const elapsed = (T - e.t) / 86_400_000 + horizonDays;
			series[di] += fsrsR(Math.max(0, elapsed), e.S, decay);
		});
	}
	return out;
}

// ---------- mnożnik stabilności jednego słowa (Bayes ze ściąganiem do FSRS) ----------
// R_obs = (1 − ε)·R(t, k_w·S). Prior ln k_w ~ N(0, σ²): przy kilku powtórkach słowo zostaje blisko FSRS,
// dopiero powtarzalne odstępstwa przesuwają k_w (partial pooling — bez tego 1 pomyłka = "słowo 10× trudniejsze").
export interface WordK {
	n: number;
	median: number;
	lo: number; // 90% przedział wiarygodności
	hi: number;
	pBelow: number; // P(k_w < 1): szansa, że pamiętasz to słowo krócej, niż zakłada FSRS
	grid: { k: number; w: number }[];
}
export function wordStability(rows: DecayRow[], d: number, eps = 0, priorSd = 0.8): WordK {
	const logW = K_GRID.map((k) => {
		let ll = -(Math.log(k) ** 2) / (2 * priorSd ** 2);
		for (const r of rows) {
			const p = prob(r, k, eps, d);
			ll += r.ok ? Math.log(p) : Math.log(1 - p);
		}
		return ll;
	});
	const max = Math.max(...logW);
	const w = logW.map((l) => Math.exp(l - max));
	const sum = w.reduce((s, x) => s + x, 0);
	const grid = K_GRID.map((k, i) => ({ k, w: w[i] / sum }));
	const q = (x: number) => {
		let acc = 0;
		for (const g of grid) {
			acc += g.w;
			if (acc >= x) return g.k;
		}
		return grid[grid.length - 1].k;
	};
	return { n: rows.length, median: q(0.5), lo: q(0.05), hi: q(0.95), pBelow: grid.filter((g) => g.k < 1).reduce((s, g) => s + g.w, 0), grid };
}
