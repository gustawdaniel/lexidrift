import type { WritingError } from '#lib/state/api.js';

// Tekst ucznia pocięty tak, żeby zaznaczyć błędne fragmenty na miejscu
export function markErrors(text: string, errors: WritingError[]): { text: string; error?: WritingError }[] {
	const isLetter = (c: string | undefined) => c !== undefined && /\p{L}/u.test(c);
	const taken: { from: number; to: number; error: WritingError }[] = [];
	for (const error of errors) {
		for (let from = text.indexOf(error.quote); from >= 0; from = text.indexOf(error.quote, from + 1)) {
			const to = from + error.quote.length;
			// "el" to nie początek "ella", a ten sam fragment może być błędem dwa razy
			const cutsWord = (isLetter(text[from - 1]) && isLetter(text[from])) || (isLetter(text[to]) && isLetter(text[to - 1]));
			if (cutsWord || taken.some((t) => from < t.to && to > t.from)) continue;
			taken.push({ from, to, error });
			break;
		}
	}
	const out: { text: string; error?: WritingError }[] = [];
	let at = 0;
	for (const t of taken.sort((a, b) => a.from - b.from)) {
		if (t.from > at) out.push({ text: text.slice(at, t.from) });
		out.push({ text: text.slice(t.from, t.to), error: t.error });
		at = t.to;
	}
	if (at < text.length) out.push({ text: text.slice(at) });
	return out;
}

export const countWords = (text: string) => text.match(/\p{L}[\p{L}\p{M}'’-]*/gu)?.length ?? 0;
