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
	// skala zachowująca proporcje płótna
	const scale = Math.min(1 / totalW, aspect / totalH);
	const offX = (1 - totalW * scale) / 2;
	const offY = (1 - (totalH * scale) / aspect) / 2;
	const out: NodePos[] = [];
	for (const p of placed) {
		const sub = layoutComponent(p.comp, edges.filter((e) => p.comp.includes(e.a)), iterations);
		const pad = p.comp.length > 2 ? 0.1 : 0.22;
		for (const n of sub) {
			out.push({
				...n,
				x: offX + (p.x + p.s * (pad + (1 - 2 * pad) * n.x)) * scale,
				y: offY + ((p.y + p.s * (pad + (1 - 2 * pad) * n.y)) * scale) / aspect
			});
		}
	}
	return out;
}
