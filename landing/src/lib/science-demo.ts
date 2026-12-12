// Dane przykładowe do sekcji "nauka" na landingu — deterministyczne (stałe ziarno), kształty jak w prawdziwych logach.
// To nie są dane żadnego użytkownika; wzory są te same co w aplikacji (FSRS-6, logistyczny model słownictwa, Bayes per słowo).

function mulberry32(seed: number) {
	return () => {
		seed |= 0;
		seed = (seed + 0x6d2b79f5) | 0;
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}
const rnd = mulberry32(20261212);
const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());

// ---- ciągła skala viridis (jak w aplikacji) ----
const VIRIDIS = ['#440154', '#482878', '#3e4989', '#31688e', '#26828e', '#1f9e89', '#35b779', '#6ece58', '#b5de2b', '#fde725'];
const RGB = VIRIDIS.map((h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)));
export function viridis(t: number): string {
	const x = Math.min(1, Math.max(0, t)) * (RGB.length - 1);
	const i = Math.min(RGB.length - 2, Math.floor(x));
	const f = x - i;
	const c = RGB[i].map((v, k) => Math.round(v + (RGB[i + 1][k] - v) * f));
	return `rgb(${c[0]},${c[1]},${c[2]})`;
}
export const squash = (S: number) => Math.min(1, Math.log1p(Math.max(0, S) / 0.25) / Math.log1p(365 / 0.25));
export const gradientCss = `linear-gradient(to right, ${Array.from({ length: 21 }, (_, i) => viridis(i / 20)).join(', ')})`;
export const legendTicks = [
	{ S: 2 / 24, label: '2h' },
	{ S: 1, label: '1d' },
	{ S: 7, label: '1w' },
	{ S: 30, label: '1mo' },
	{ S: 365, label: '1y' }
].map((t) => ({ ...t, at: squash(t.S) }));

// ---- mapa słów: 1000 najczęstszych słów, kolor = stabilność ----
export const wordGrid: (number | null)[] = Array.from({ length: 1000 }, (_, i) => {
	const r = i + 1;
	const pStarted = 1 / (1 + (r / 380) ** 2.4);
	if (rnd() > pStarted) return null;
	const age = 1 / (1 + (r / 200) ** 1.3); // częstsze słowa zaczęte wcześniej → wyższa stabilność
	return Math.exp(Math.log(0.6) + 3.6 * age + 0.9 * gauss());
});

// ---- model słownictwa: P(znasz | ranga) = σ(β(ln θ − ln r)) z pasmem wiarygodności ----
const pKnow = (r: number, theta: number, beta: number) => 1 / (1 + Math.exp(beta * (Math.log(r) - Math.log(theta))));
const RANKS = Array.from({ length: 60 }, (_, i) => Math.exp((i / 59) * Math.log(50_000)));
export const vocabCurve = RANKS.map((r) => [r, pKnow(r, 1400, 1.25)] as [number, number]);
export const vocabBand = RANKS.map((r) => {
	const vals = [900, 1100, 1400, 1800, 2300].flatMap((t) => [1.0, 1.25, 1.55].map((b) => pKnow(r, t, b)));
	return [r, Math.min(...vals), Math.max(...vals)] as [number, number, number];
});
const probeRanks = [3, 7, 12, 25, 40, 80, 150, 260, 400, 650, 900, 1300, 1800, 2600, 3500, 5000, 7200, 11000, 16000, 24000, 35000];
const probes = probeRanks.map((r) => ({ r, ok: rnd() < 0.05 + 0.9 * pKnow(r, 1400, 1.25) }));
export const probesKnown = probes.filter((p) => p.ok).map((p) => [p.r, 1] as [number, number]);
export const probesNew = probes.filter((p) => !p.ok).map((p) => [p.r, 0] as [number, number]);

// ---- IDS: udział pytań-sprawdzeń w kolejnych sesjach, gdy rozkład a posteriori się zawęża ----
export const idsAdvanced = Array.from({ length: 20 }, (_, i) => [i + 1, 0.06 + 0.5 * Math.exp(-i / 4.5) + 0.02 * gauss()] as [number, number]);
export const idsBeginner = Array.from({ length: 20 }, (_, i) => [i + 1, Math.max(0, 0.03 + 0.08 * Math.exp(-i / 2) + 0.01 * gauss())] as [number, number]);

// ---- krzywa pamięci jednego słowa (FSRS-6, d = 0.154) ----
const D = 0.154;
const F = Math.pow(0.9, -1 / D) - 1;
export const fsrsR = (t: number, S: number) => Math.pow(1 + (F * t) / S, -D);
const reviews = [
	{ t: 0, S: 1.1, ok: true },
	{ t: 1.3, S: 3.4, ok: true },
	{ t: 5.2, S: 0.45, ok: false },
	{ t: 6.0, S: 1.6, ok: true },
	{ t: 8.1, S: 5.2, ok: true },
	{ t: 14.5, S: 15, ok: true },
	{ t: 31, S: 41, ok: true }
];
const END = 60;
const KW = 0.6;
const EPS = 0.06;
function saw(k: number, eps: number): [number, number][] {
	const out: [number, number][] = [];
	reviews.forEach((e, i) => {
		const until = i + 1 < reviews.length ? reviews[i + 1].t : END;
		out.push([e.t, 1 - eps]);
		for (let j = 1; j <= 30; j++) {
			const dt = (until - e.t) * (j / 30) ** 2;
			out.push([e.t + dt, (1 - eps) * fsrsR(dt, k * e.S)]);
		}
	});
	return out;
}
export const trajectoryFsrs = saw(1, 0);
export const trajectoryWord = saw(KW, EPS);
// odpowiedź na wysokości przewidywanego R tuż przed nią (pierwsza nauka: 1)
const rBefore = (i: number) => (i === 0 ? 1 : fsrsR(reviews[i].t - reviews[i - 1].t, reviews[i - 1].S));
export const trajectoryOk = reviews.map((r, i) => [r.t, rBefore(i)] as [number, number]).filter((_, i) => reviews[i].ok);
export const trajectoryFail = reviews.map((r, i) => [r.t, rBefore(i)] as [number, number]).filter((_, i) => !reviews[i].ok);

// rozkład a posteriori mnożnika stabilności słowa k_w (log-normalny)
export const kPosterior = Array.from({ length: 80 }, (_, i) => {
	const k = Math.exp(Math.log(0.05) + (i / 79) * (Math.log(8) - Math.log(0.05)));
	const z = (Math.log(k) - Math.log(KW)) / 0.42;
	return [k, Math.exp(-z * z / 2) / (0.42 * Math.sqrt(2 * Math.PI))] as [number, number];
});

// ---- prawo zapominania: obserwacje (z przedziałami) vs FSRS vs dopasowane (k, ε) ----
const ratio = [0.25, 0.5, 1, 1.5, 2, 3, 4.5];
export const forgetObs = ratio.map((x) => {
	const p = (1 - EPS) * Math.pow(1 + (F * x) / 0.7, -D) + 0.015 * gauss();
	const n = 40 + Math.round(rnd() * 60);
	const h = 1.96 * Math.sqrt((p * (1 - p)) / n);
	return { x, p, lo: p - h, hi: p + h };
});
export const forgetFsrs = Array.from({ length: 40 }, (_, i) => {
	const x = 0.2 + (i / 39) * 4.5;
	return [x, Math.pow(1 + F * x, -D)] as [number, number];
});
export const forgetFit = forgetFsrs.map(([x]) => [x, (1 - EPS) * Math.pow(1 + (F * x) / 0.7, -D)] as [number, number]);

// ---- model wielowymiarowy: ilorazy szans z 95% CI (kształt jak w logu autora) ----
export const forest: { name: string; group: string; or: number; lo: number; hi: number }[] = [
	{ group: 'memory', name: 'FSRS prediction (per logit)', or: 3.56, lo: 3.03, hi: 4.22 },
	{ group: 'format', name: 'chunk vs recognise', or: 0.34, lo: 0.18, hi: 0.64 },
	{ group: 'format', name: 'fill-the-gap vs recognise', or: 0.62, lo: 0.37, hi: 1.04 },
	{ group: 'language', name: 'Spanish vs English', or: 0.45, lo: 0.28, hi: 0.72 },
	{ group: 'language', name: 'Russian vs English', or: 0.49, lo: 0.29, hi: 0.83 },
	{ group: 'language', name: 'German vs English', or: 0.37, lo: 0.21, hi: 0.66 },
	{ group: 'session', name: 'attempt in session ×2', or: 1.33, lo: 1.11, hi: 1.6 },
	{ group: 'session', name: 'fatigue: cards in block ×2', or: 1.02, lo: 0.9, hi: 1.16 },
	{ group: 'session', name: 'hint shown', or: 0.86, lo: 0.5, hi: 1.48 },
	{ group: 'time', name: 'gap since last seen ×2', or: 1.04, lo: 0.92, hi: 1.18 }
];

// ---- ΣR (oczekiwana liczba pamiętanych słów) vs "zaczęte słowa" ----
export const growthStarted: [number, number][] = [];
export const growthRecall: [number, number][] = [];
export const growthRecall30: [number, number][] = [];
{
	let started = 0;
	const words: { t: number; S: number }[] = [];
	for (let day = 0; day <= 60; day++) {
		const skip = day === 22 || day === 23 || day === 24 || day === 41;
		if (!skip) {
			const add = 6 + Math.round(rnd() * 4);
			for (let k = 0; k < add; k++) words.push({ t: day, S: 0.15 + rnd() * 0.5 });
			started += add;
			// powtórki: słowa z niskim R wracają i rosną
			// ograniczony czas: tylko część zaległych powtórek każdego dnia
			for (const w of words) if (fsrsR(day - w.t, w.S) < 0.9 && rnd() < 0.3) {
				w.S *= rnd() < 0.85 ? 1.8 + rnd() : 0.35;
				w.t = day;
			}
		}
		const sum = (h: number) => words.reduce((s, w) => s + fsrsR(day - w.t + h, w.S), 0);
		growthStarted.push([day, started]);
		growthRecall.push([day, sum(0)]);
		growthRecall30.push([day, sum(30)]);
	}
}

// ---- sieć pomyłek (ręcznie ułożona, przykładowe pary) ----
export const network = {
	nodes: [
		{ id: 'lo', lang: 'es', x: 0.12, y: 0.3 },
		{ id: 'le', lang: 'es', x: 0.26, y: 0.14 },
		{ id: 'la', lang: 'es', x: 0.27, y: 0.48 },
		{ id: 'les', lang: 'es', x: 0.1, y: 0.68 },
		{ id: 'por', lang: 'es', x: 0.45, y: 0.75 },
		{ id: 'para', lang: 'es', x: 0.6, y: 0.62 },
		{ id: 'den', lang: 'de', x: 0.55, y: 0.18 },
		{ id: 'dein', lang: 'de', x: 0.72, y: 0.12 },
		{ id: 'dem', lang: 'de', x: 0.66, y: 0.36 },
		{ id: 'этот', lang: 'ru', x: 0.86, y: 0.55 },
		{ id: 'это', lang: 'ru', x: 0.9, y: 0.8 },
		{ id: 'тот', lang: 'ru', x: 0.76, y: 0.86 }
	],
	edges: [
		['lo', 'le', 5],
		['lo', 'la', 3],
		['le', 'la', 2],
		['les', 'lo', 2],
		['les', 'la', 1],
		['por', 'para', 6],
		['den', 'dein', 3],
		['den', 'dem', 4],
		['dein', 'dem', 1],
		['этот', 'это', 4],
		['это', 'тот', 2],
		['этот', 'тот', 1]
	] as [string, string, number][]
};
