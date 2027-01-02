// Ruch słów w ciągu jednego dnia: kolejność zdarzeń do animacji i średnia zmiana z przedziałem ufności
import type { Step } from './day';

export interface Mover {
	wi: number;
	word: string;
	lang: string;
	path: Step[];
}
export interface Timeline {
	times: number[]; // chwile kolejnych powtórek
	at: Map<number, number[]>; // słowo → numery jego zdarzeń, po jednym na każdy stan z tego dnia
}

// Oś animacji to kolejność powtórek, nie zegar: dwie godziny przerwy nie mają być dwiema godzinami bezruchu
export function timeline(words: Mover[]): Timeline {
	const events = words.flatMap((w) => w.path.flatMap((p) => (p.t === null ? [] : [{ wi: w.wi, t: p.t }]))).sort((a, b) => a.t - b.t);
	const at = new Map<number, number[]>();
	events.forEach((e, i) => at.set(e.wi, [...(at.get(e.wi) ?? []), i]));
	return { times: events.map((e) => e.t), at };
}

export const GLIDE = 3; // jedno przesunięcie trwa tyle, co trzy kolejne zdarzenia, więc ruchy na siebie zachodzą
const ease = (x: number) => (x < 0.5 ? 2 * x * x : 1 - (-2 * x + 2) ** 2 / 2);

export interface Position {
	s: number;
	d: number;
	step: number; // ostatni osiągnięty stan w path
	moving: boolean;
}
// Położenie słowa w chwili pos (w zdarzeniach); null = nowego słowa jeszcze nie ma. Stabilność interpolujemy logarytmicznie, jak oś.
export function positionAt(path: Step[], events: number[], pos: number): Position | null {
	const offset = path.length - events.length; // 1, gdy znamy stan sprzed dnia
	let here = offset ? { s: path[0].s, d: path[0].d, step: 0, moving: false } : null;
	for (let i = 0; i < events.length; i++) {
		const x = Math.min(1, Math.max(0, (pos - events[i]) / GLIDE));
		if (x <= 0) break;
		const to = path[i + offset];
		const k = here ? ease(x) : 1;
		here = {
			s: here ? Math.exp(Math.log(here.s) + k * (Math.log(to.s) - Math.log(here.s))) : to.s,
			d: here ? here.d + k * (to.d - here.d) : to.d,
			step: x === 1 || !here ? i + offset : here.step,
			moving: x < 1
		};
	}
	return here;
}

// Ile razy dłużej trzyma się typowe słowo: średnia geometryczna i 95% przedział z losowania słów (stałe ziarno, więc wynik nie skacze)
export function meanFactor(factors: number[]): { mean: number; lo: number; hi: number } | null {
	const logs = factors.filter((f) => f > 0 && Number.isFinite(f)).map(Math.log);
	if (logs.length < 5) return null;
	const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
	let seed = 11;
	const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
	const boot = Array.from({ length: 1000 }, () => avg(logs.map(() => logs[Math.floor(rnd() * logs.length)]))).sort((a, b) => a - b);
	return { mean: Math.exp(avg(logs)), lo: Math.exp(boot[25]), hi: Math.exp(boot[974]) };
}
