// Dane przykładowe do ilustracji statystyk na landingu. Deterministyczne (stałe ziarno), kształty jak w prawdziwych danych:
// czasy odpowiedzi ~ log-normalne, zapominanie ~ krzywa potęgowa FSRS. To nie są dane żadnego użytkownika.

function mulberry32(seed: number) {
	return () => {
		seed |= 0;
		seed = (seed + 0x6d2b79f5) | 0;
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}
const rnd = mulberry32(20261206);
const noise = (a: number) => (rnd() * 2 - 1) * a;

export type Lang = 'en' | 'es' | 'ru' | 'de';
export const LANGS: Lang[] = ['en', 'es', 'ru', 'de']; // kolejność slotów palety
export const FLAG: Record<Lang, string> = { en: '🇬🇧', es: '🇪🇸', ru: '🇷🇺', de: '🇩🇪' };
export const color = (l: Lang) => `var(--viz-${l})`;

// log-normalne parametry czasu (s) per język: mediana i rozrzut
const LAT: Record<Lang, [number, number]> = { en: [3.2, 0.55], es: [4.1, 0.6], ru: [6.6, 0.5], de: [5.0, 0.6] };
const erf = (x: number) => {
	const t = 1 / (1 + 0.3275911 * Math.abs(x));
	const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
	return x >= 0 ? y : -y;
};
const cdf = (s: number, [m, sd]: [number, number]) => 0.5 * (1 + erf((Math.log(s) - Math.log(m)) / (sd * Math.SQRT2)));
const q = (p: number, [m, sd]: [number, number]) => {
	// odwrotność przez bisekcję (wystarczy do ilustracji)
	let lo = 0.05, hi = 300;
	for (let i = 0; i < 60; i++) {
		const mid = Math.sqrt(lo * hi);
		if (cdf(mid, [m, sd]) < p) lo = mid;
		else hi = mid;
	}
	return Math.sqrt(lo * hi);
};

export const kpis = [
	['words in FSRS', '1 284'],
	['expected known now', '1 131.6'],
	['first-try accuracy', '87%'],
	['mature (S ≥ 21 d)', '612'],
	['streak', '46 d'],
	['study time', '31 h']
];

// ---- czas odpowiedzi ----
export const ecdf = LANGS.map((l) => ({
	key: l,
	label: l,
	color: color(l),
	points: Array.from({ length: 61 }, (_, i) => {
		const s = 0.8 * Math.pow(50, i / 60);
		return [s, cdf(s, LAT[l])] as [number, number];
	})
}));

const BIN_EDGES = [0.7, 1, 1.4, 2, 2.8, 4, 5.6, 8, 11, 16, 23, 32, 45];
export const histograms = LANGS.map((l) => ({
	lang: l,
	items: BIN_EDGES.slice(0, -1).map((lo, i) => ({
		label: lo < 10 ? String(lo) : String(Math.round(lo)),
		a: Math.max(0, (cdf(BIN_EDGES[i + 1], LAT[l]) - cdf(lo, LAT[l])) * 100 + noise(0.6))
	}))
}));

const MODES: [string, number, number][] = [
	['recognize', 0.62, 0.9],
	['produce', 1.25, 1.0],
	['cloze', 1.05, 0.95]
];
export const strips = LANGS.flatMap((l) =>
	MODES.map(([m, k, w]) => ({
		label: `${FLAG[l]} ${l} · ${m}`,
		color: color(l),
		q: [0.1, 0.25, 0.5, 0.75, 0.9].map((p) => q(p, [LAT[l][0] * k, LAT[l][1] * w])) as [number, number, number, number, number]
	}))
);

const SA_X = [1.4, 2.5, 3.7, 5.4, 7.9, 11.5, 17, 28];
export const speedAccuracy = LANGS.map((l, li) => {
	const pts = SA_X.map((s) => [s, Math.min(0.99, Math.max(0.2, 0.98 - 0.13 * Math.log2(s / 1.8) - li * 0.015 + noise(0.02)))] as [number, number]);
	return { key: l, label: l, color: color(l), points: pts, errors: pts.map(([s, a], i) => [s, a - 0.03 - i * 0.012, Math.min(1, a + 0.03 + i * 0.012)] as [number, number, number]) };
});

export const latencyTrend = LANGS.map((l, li) => ({
	key: l,
	label: l,
	color: color(l),
	points: Array.from({ length: 30 }, (_, d) => [d, LAT[l][0] * (1.45 - 0.45 * (d / 29)) + noise(0.35) + li * 0.05] as [number, number])
}));

// ---- oczekiwania vs rzeczywistość ----
export const surplus = [
	{ label: `${FLAG.en} en`, value: 0.041, ci: 0.017 },
	{ label: `${FLAG.es} es`, value: 0.021, ci: 0.015 },
	{ label: `${FLAG.ru} ru`, value: -0.032, ci: 0.019 },
	{ label: `${FLAG.de} de`, value: 0.004, ci: 0.017 }
];

export const R_BINS = ['50–70', '70–80', '80–85', '85–90', '90–95', '95–100'];
export const matrix: [number, number][][] = [
	[[0.09, 18], [0.06, 41], [0.05, 66], [0.04, 120], [0.03, 210], [0.01, 160]],
	[[0.05, 22], [0.04, 48], [0.03, 71], [0.02, 133], [0.015, 230], [0.0, 170]],
	[[-0.11, 25], [-0.07, 52], [-0.05, 80], [-0.03, 140], [-0.02, 205], [-0.005, 150]],
	[[0.03, 15], [-0.01, 39], [0.02, 61], [0.0, 110], [0.01, 190], [0.0, 140]]
];

export const reliability = LANGS.map((l, li) => {
	const off = [0.04, 0.02, -0.035, 0.005][li];
	const xs = [0.6, 0.75, 0.83, 0.875, 0.925, 0.97];
	const pts = xs.map((x) => [x + li * 0.003, Math.min(0.995, x + off * (1.4 - x) * 1.6 + noise(0.01))] as [number, number]);
	return { key: l, label: l, color: color(l), points: pts, errors: pts.map(([x, y], i) => [x, y - (0.07 - i * 0.01), Math.min(1, y + (0.07 - i * 0.01))] as [number, number, number]) };
});

export const cumulative = (['en', 'ru'] as Lang[]).map((l) => {
	const drift = l === 'en' ? 0.04 : -0.032;
	let y = 0, v = 0;
	const points: [number, number][] = [];
	const band: [number, number, number][] = [];
	for (let i = 0; i <= 600; i += 10) {
		if (i) {
			y += drift * 10 + noise(1.1);
			v += 10 * 0.1;
		}
		points.push([i, y]);
		band.push([i, -1.96 * Math.sqrt(v), 1.96 * Math.sqrt(v)]);
	}
	return { key: l, label: l, color: color(l), points, band };
});

// ---- pamięć i postęp ----
export const activity = Array.from({ length: 60 }, (_, i) => {
	const weekend = i % 7 === 5 || i % 7 === 6;
	const a = Math.round((weekend ? 120 : 175) + 30 * Math.sin(i / 6) + noise(28));
	return { label: String(((i + 7) % 30) + 1), a, b: Math.round(a * (0.8 + i / 600 + noise(0.03))) };
});

export const forecast = Array.from({ length: 30 }, (_, i) => ({ label: String(i + 1), a: Math.max(8, Math.round(150 * Math.exp(-i / 14) + 35 + noise(14))) }));

export const stability = [
	{ label: '<1d', a: 96 },
	{ label: '1–3d', a: 158 },
	{ label: '3–7d', a: 197 },
	{ label: '1–3w', a: 221 },
	{ label: '3w–2m', a: 268 },
	{ label: '2–6m', a: 241 },
	{ label: '6m+', a: 103 }
];

// obserwowana trafność vs przewidziana krzywa FSRS (potęgowa), oś: dni od ostatniej powtórki
const fsrsCurve = (t: number, s: number) => Math.pow(1 + (19 / 81) * (t / s), -0.5);
export const forgetting = [
	{ key: 'pred', label: 'FSRS prediction', color: 'var(--ld-faint)', dashed: true, points: Array.from({ length: 41 }, (_, i) => [i * 1.5, fsrsCurve(i * 1.5, 9)] as [number, number]) },
	{
		key: 'obs',
		label: 'observed',
		color: 'var(--viz-en)',
		points: [1, 2, 3.5, 6, 11, 18, 26, 40, 55].map((t) => [t, Math.min(1, fsrsCurve(t, 9) + 0.015 + noise(0.02))] as [number, number])
	}
];

export const hours = LANGS.map((l, li) => ({
	key: l,
	label: l,
	color: color(l),
	points: [7, 8, 9, 12, 13, 18, 19, 20, 21, 22].map((h) => [h, LAT[l][0] * (1 + (h >= 21 ? 0.25 : h <= 8 ? 0.12 : 0)) + noise(0.3) + li * 0.02] as [number, number])
}));

export const words = [
	{ w: '🇷🇺 который', n: 14, acc: '64%', t: '7.9s', oe: '−1.42', S: '2.1d', D: '8.7', R: '71%', due: 'today' },
	{ w: '🇪🇸 aunque', n: 11, acc: '73%', t: '5.4s', oe: '−0.88', S: '4.6d', D: '7.9', R: '82%', due: '1d' },
	{ w: '🇩🇪 obwohl', n: 9, acc: '78%', t: '6.1s', oe: '−0.51', S: '6.0d', D: '7.2', R: '86%', due: '2d' },
	{ w: '🇬🇧 though', n: 8, acc: '88%', t: '3.0s', oe: '+0.12', S: '19d', D: '5.4', R: '93%', due: '9d' },
	{ w: '🇪🇸 todavía', n: 12, acc: '92%', t: '3.6s', oe: '+0.64', S: '33d', D: '4.8', R: '95%', due: '21d' },
	{ w: '🇷🇺 сейчас', n: 10, acc: '90%', t: '4.4s', oe: '+0.71', S: '41d', D: '4.1', R: '96%', due: '30d' }
];
