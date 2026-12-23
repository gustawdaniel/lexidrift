import type { Lang } from './langs';

// Wykrywa odpowiedź wpisaną złym alfabetem (łacińskie "a" zamiast cyrylicznego "а", zły układ klawiatury).
// To pomyłka układu, nie pamięci, więc nie powinna trafić do oceny.

export interface ScriptMismatch {
	wanted: 'cyrillic' | 'latin';
	chars: string[]; // znaki z obcego alfabetu, bez powtórzeń
}

const LATIN = /\p{Script=Latin}/gu;
const CYRILLIC = /\p{Script=Cyrillic}/gu;

export function detectScriptMismatch(input: string, lang: Lang, expected = ''): ScriptMismatch | null {
	const foreign = lang === 'ru' ? LATIN : CYRILLIC;
	// oczekiwana odpowiedź sama zawiera obcy alfabet (np. "USB" po rosyjsku) — nie ma czego pilnować
	if (expected.match(foreign)) return null;
	const chars = [...new Set(input.match(foreign) ?? [])];
	return chars.length ? { wanted: lang === 'ru' ? 'cyrillic' : 'latin', chars } : null;
}
