import type { Lang } from './langs';

// Definicja pokazywana jako pytanie nie może zdradzać odpowiedzi: "A censer is a container…" → "A ___ is a container…".
// Działa przy wyświetlaniu, więc obejmuje też definicje, które dopiero powstaną.

const TOKEN = /[\p{L}\p{M}]+(?:['’-][\p{L}\p{M}]+)*/gu;
const QUOTES = '\'"‘’“”„«»`';

export function maskWord(text: string, word: string, textLang: Lang, wordLang: Lang): string {
	const w = word.toLocaleLowerCase();
	return text.replace(TOKEN, (token, offset: number) => {
		const t = token.toLocaleLowerCase();
		const exact = t === w;
		// krótkie słowa bywają zwykłymi słowami innego języka (hiszp. "pan"), więc tam maskujemy je tylko w cudzysłowie
		const quoted = QUOTES.includes(text[offset - 1] ?? ' ') && QUOTES.includes(text[offset + token.length] ?? ' ');
		// odmiana przez dodanie końcówki: server → servers; krótkie słowo tylko w cudzysłowie: hab → 'habe', 'haben'
		const inflected = (w.length >= 4 || (w.length === 3 && quoted)) && t.startsWith(w) && t.length - w.length <= 2;
		// "Año is a unit of time…": definicja zaczyna się od definiowanego słowa
		const leading = text.slice(0, offset).trim() === '';
		if (exact && (textLang === wordLang || quoted || leading || w.length >= 4)) return '___';
		return inflected ? '___' : token;
	});
}
