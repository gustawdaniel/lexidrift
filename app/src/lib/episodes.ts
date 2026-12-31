// Które słowo właśnie słychać: ostatnie, które się już zaczęło (w przerwie zostaje poprzednie)
export function wordAt(words: { start: number }[], time: number): number {
	let lo = 0;
	let hi = words.length;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (words[mid].start <= time) lo = mid + 1;
		else hi = mid;
	}
	return lo - 1;
}

// Średni wynik ostatnich odcinków i wcześniejszych, żeby było widać kierunek
export function scoreTrend(scores: number[]): { recent: number; before: number | null } | null {
	if (!scores.length) return null;
	const mean = (xs: number[]) => Math.round(xs.reduce((a, b) => a + b, 0) / xs.length);
	const before = scores.slice(-10, -5);
	return { recent: mean(scores.slice(-5)), before: before.length >= 3 ? mean(before) : null };
}
