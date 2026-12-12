// Analizy "Memory science": osobiste prawo zapominania (MLE), anatomia błędów, sieć pomyłek, pochłaniacze czasu.
import type { Answer } from './log.js';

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
	lo: number | null; // 95% przedział (test ilorazu wiarygodności)
	hi: number | null;
	llGain: number | null; // poprawa log-likelihood względem k=1 (>1.92 ⇒ istotnie różne od FSRS)
	brierFsrs: number | null;
	brierFit: number | null;
}

const K_GRID = Array.from({ length: 241 }, (_, i) => Math.exp(Math.log(0.05) + (i / 240) * (Math.log(8) - Math.log(0.05))));

function logLik(rows: DecayRow[], k: number, d: number): number {
	let ll = 0;
	for (const r of rows) {
		const p = Math.min(1 - 1e-6, Math.max(1e-6, fsrsR(r.t, k * r.S, d)));
		ll += r.ok ? Math.log(p) : Math.log(1 - p);
	}
	return ll;
}

function brier(rows: DecayRow[], k: number, d: number): number {
	return rows.reduce((s, r) => s + (fsrsR(r.t, k * r.S, d) - (r.ok ? 1 : 0)) ** 2, 0) / rows.length;
}

// Największa wiarygodność po k na siatce logarytmicznej; przedział = k, dla których 2·ΔLL ≤ 3.84 (χ², 1 st. swobody).
export function fitDecay(rows: DecayRow[], d: number): Fit {
	const n = rows.length;
	if (n < 15) return { n, k: null, lo: null, hi: null, llGain: null, brierFsrs: null, brierFit: null };
	const lls = K_GRID.map((k) => logLik(rows, k, d));
	let best = 0;
	for (let i = 1; i < lls.length; i++) if (lls[i] > lls[best]) best = i;
	const inside = K_GRID.filter((_, i) => lls[best] - lls[i] <= 1.92);
	const k = K_GRID[best];
	return {
		n,
		k,
		lo: inside[0],
		hi: inside[inside.length - 1],
		llGain: lls[best] - logLik(rows, 1, d),
		brierFsrs: brier(rows, 1, d),
		brierFit: brier(rows, k, d)
	};
}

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

// Prosty, deterministyczny układ siłowy (Fruchterman–Reingold) w kwadracie [0,1]².
export function forceLayout(nodes: number[], edges: Edge[], iterations = 300): NodePos[] {
	const N = nodes.length;
	if (!N) return [];
	const idx = new Map(nodes.map((id, i) => [id, i]));
	const pos = nodes.map((id, i) => {
		const a = (2 * Math.PI * i) / N;
		return { id, x: 0.5 + 0.35 * Math.cos(a), y: 0.5 + 0.35 * Math.sin(a), deg: 0 };
	});
	for (const e of edges) {
		pos[idx.get(e.a)!].deg += e.n;
		pos[idx.get(e.b)!].deg += e.n;
	}
	const k = Math.sqrt(1 / N) * 0.8;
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
			const f = ((dist * dist) / k) * Math.min(3, 1 + Math.log(e.n));
			disp[i].x -= (dx / dist) * f;
			disp[i].y -= (dy / dist) * f;
			disp[j].x += (dx / dist) * f;
			disp[j].y += (dy / dist) * f;
		}
		for (let i = 0; i < N; i++) {
			// lekkie przyciąganie do środka, żeby osobne składowe nie odpływały
			disp[i].x += (0.5 - pos[i].x) * 0.05;
			disp[i].y += (0.5 - pos[i].y) * 0.05;
			const len = Math.max(1e-6, Math.hypot(disp[i].x, disp[i].y));
			pos[i].x = Math.min(0.95, Math.max(0.05, pos[i].x + (disp[i].x / len) * Math.min(len, temp)));
			pos[i].y = Math.min(0.92, Math.max(0.08, pos[i].y + (disp[i].y / len) * Math.min(len, temp)));
		}
		temp = Math.max(0.002, temp * 0.98);
	}
	return pos;
}
