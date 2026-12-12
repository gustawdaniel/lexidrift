// Ciągła skala koloru dla stabilności pamięci (S, dni) — zamiast 5 arbitralnych kategorii.
// Mapa viridis (matplotlib): jasność rośnie monotonicznie i równomiernie, czytelna przy daltonizmie.
// Funkcja ściskająca: t(S) = ln(1 + S/S0) / ln(1 + Smax/S0) — logarytm, który przy małych S przechodzi w liniowy,
// bez twardego obcinania; S0 = 6 h, Smax = rok (powyżej t = 1).

const VIRIDIS = ['#440154', '#482878', '#3e4989', '#31688e', '#26828e', '#1f9e89', '#35b779', '#6ece58', '#b5de2b', '#fde725'];
const RGB = VIRIDIS.map((h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)));

export const S0 = 0.25;
export const SMAX = 365;

export function squash(S: number): number {
	return Math.min(1, Math.log1p(Math.max(0, S) / S0) / Math.log1p(SMAX / S0));
}

export function viridis(t: number): string {
	const x = Math.min(1, Math.max(0, t)) * (RGB.length - 1);
	const i = Math.min(RGB.length - 2, Math.floor(x));
	const f = x - i;
	const c = RGB[i].map((v, k) => Math.round(v + (RGB[i + 1][k] - v) * f));
	return `rgb(${c[0]},${c[1]},${c[2]})`;
}

export const stabilityColor = (S: number) => viridis(squash(S));

// podziałka legendy: S w dniach → pozycja 0–1 na pasku gradientu
export const LEGEND_TICKS = [
	{ S: 2 / 24, label: '2h' },
	{ S: 1, label: '1d' },
	{ S: 7, label: '1w' },
	{ S: 30, label: '1mo' },
	{ S: 365, label: '1y' }
].map((t) => ({ ...t, at: squash(t.S) }));

export const GRADIENT_CSS = `linear-gradient(to right, ${Array.from({ length: 21 }, (_, i) => viridis(i / 20)).join(', ')})`;
