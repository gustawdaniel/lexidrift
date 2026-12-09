// Mapowanie klawiatury rosyjskiej: układ fonetyczny (jak russian.typeit.org),
// standardowy ЙЦУКЕН oraz transliteracja z dwuznakami (sh→ш, ch→ч, ya→я…).

export type RuKeyboardMode = 'phonetic' | 'jcuken' | 'translit' | 'off';

export const RU_KEYBOARD_MODES: readonly { id: RuKeyboardMode; label: string; short: string; hint: string }[] = [
	{ id: 'phonetic', label: 'Phonetic (TypeIt)', short: 'TypeIt', hint: 'QWERTY → Cyrillic 1:1 (d→д, w→ш, q→я). Built-in Russian keyboard on touchscreens.' },
	{ id: 'jcuken', label: 'ЙЦУКЕН', short: 'ЙЦУКЕН', hint: 'Standard Russian layout. Built-in Russian keyboard on touchscreens.' },
	{ id: 'translit', label: 'Translit', short: 'Translit', hint: 'Digraphs on your regular keyboard (sh→ш, ch→ч, zh→ж, ya→я, yu→ю, yo→ё, \'→ь).' },
	{ id: 'off', label: 'System (off)', short: 'Off', hint: 'Use your operating system keyboard without changes.' }
];

export interface KeyCap {
	lower: string;
	upper: string;
	// skrót na fizycznej klawiaturze QWERTY (pokazywany dyskretnie w rogu klawisza)
	key?: string;
}

// 33 litery rosyjskie w 3 rzędach (maks. 11 na rząd — wygodne też na ekranie telefonu) + 2 dodatkowe w dolnym pasku
export const PHONETIC_ROWS: readonly (readonly KeyCap[])[] = [
	[
		{ lower: 'я', upper: 'Я', key: 'q' },
		{ lower: 'ш', upper: 'Ш', key: 'w' },
		{ lower: 'е', upper: 'Е', key: 'e' },
		{ lower: 'р', upper: 'Р', key: 'r' },
		{ lower: 'т', upper: 'Т', key: 't' },
		{ lower: 'ы', upper: 'Ы', key: 'y' },
		{ lower: 'у', upper: 'У', key: 'u' },
		{ lower: 'и', upper: 'И', key: 'i' },
		{ lower: 'о', upper: 'О', key: 'o' },
		{ lower: 'п', upper: 'П', key: 'p' },
		{ lower: 'ю', upper: 'Ю', key: '[' }
	],
	[
		{ lower: 'а', upper: 'А', key: 'a' },
		{ lower: 'с', upper: 'С', key: 's' },
		{ lower: 'д', upper: 'Д', key: 'd' },
		{ lower: 'ф', upper: 'Ф', key: 'f' },
		{ lower: 'г', upper: 'Г', key: 'g' },
		{ lower: 'ч', upper: 'Ч', key: 'h' },
		{ lower: 'й', upper: 'Й', key: 'j' },
		{ lower: 'к', upper: 'К', key: 'k' },
		{ lower: 'л', upper: 'Л', key: 'l' },
		{ lower: 'ь', upper: 'Ь', key: ';' },
		{ lower: 'ж', upper: 'Ж', key: "'" }
	],
	[
		{ lower: 'з', upper: 'З', key: 'z' },
		{ lower: 'х', upper: 'Х', key: 'x' },
		{ lower: 'ц', upper: 'Ц', key: 'c' },
		{ lower: 'в', upper: 'В', key: 'v' },
		{ lower: 'б', upper: 'Б', key: 'b' },
		{ lower: 'н', upper: 'Н', key: 'n' },
		{ lower: 'м', upper: 'М', key: 'm' },
		{ lower: 'щ', upper: 'Щ', key: ']' },
		{ lower: 'э', upper: 'Э', key: '\\' }
	]
];

export const PHONETIC_EXTRAS: readonly KeyCap[] = [
	{ lower: 'ё', upper: 'Ё', key: '`' },
	{ lower: 'ъ', upper: 'Ъ', key: '=' }
];

export const JCUKEN_ROWS: readonly (readonly KeyCap[])[] = [
	[
		{ lower: 'й', upper: 'Й', key: 'q' },
		{ lower: 'ц', upper: 'Ц', key: 'w' },
		{ lower: 'у', upper: 'У', key: 'e' },
		{ lower: 'к', upper: 'К', key: 'r' },
		{ lower: 'е', upper: 'Е', key: 't' },
		{ lower: 'н', upper: 'Н', key: 'y' },
		{ lower: 'г', upper: 'Г', key: 'u' },
		{ lower: 'ш', upper: 'Ш', key: 'i' },
		{ lower: 'щ', upper: 'Щ', key: 'o' },
		{ lower: 'з', upper: 'З', key: 'p' },
		{ lower: 'х', upper: 'Х', key: '[' }
	],
	[
		{ lower: 'ф', upper: 'Ф', key: 'a' },
		{ lower: 'ы', upper: 'Ы', key: 's' },
		{ lower: 'в', upper: 'В', key: 'd' },
		{ lower: 'а', upper: 'А', key: 'f' },
		{ lower: 'п', upper: 'П', key: 'g' },
		{ lower: 'р', upper: 'Р', key: 'h' },
		{ lower: 'о', upper: 'О', key: 'j' },
		{ lower: 'л', upper: 'Л', key: 'k' },
		{ lower: 'д', upper: 'Д', key: 'l' },
		{ lower: 'ж', upper: 'Ж', key: ';' },
		{ lower: 'э', upper: 'Э', key: "'" }
	],
	[
		{ lower: 'я', upper: 'Я', key: 'z' },
		{ lower: 'ч', upper: 'Ч', key: 'x' },
		{ lower: 'с', upper: 'С', key: 'c' },
		{ lower: 'м', upper: 'М', key: 'v' },
		{ lower: 'и', upper: 'И', key: 'b' },
		{ lower: 'т', upper: 'Т', key: 'n' },
		{ lower: 'ь', upper: 'Ь', key: 'm' },
		{ lower: 'б', upper: 'Б', key: ',' },
		{ lower: 'ю', upper: 'Ю', key: '.' }
	]
];

export const JCUKEN_EXTRAS: readonly KeyCap[] = [
	{ lower: 'ё', upper: 'Ё', key: '`' },
	{ lower: 'ъ', upper: 'Ъ', key: ']' }
];

// Pasek szybkich liter dla trybu transliteracji
export const TRANSLIT_QUICK_KEYS: readonly { char: string; hint: string }[] = [
	{ char: 'ё', hint: 'yo' },
	{ char: 'ж', hint: 'zh' },
	{ char: 'ш', hint: 'sh' },
	{ char: 'щ', hint: 'shch' },
	{ char: 'ч', hint: 'ch' },
	{ char: 'ы', hint: 'y' },
	{ char: 'э', hint: 'je' },
	{ char: 'ю', hint: 'yu' },
	{ char: 'я', hint: 'ya' },
	{ char: 'ь', hint: "'" },
	{ char: 'ъ', hint: "''" }
];

// Mapowanie 1:1 znaków z fizycznej klawiatury (małe i wielkie wraz z Shift na znakach niealfabetycznych)
const PHONETIC_MAP: Record<string, string> = {
	q: 'я', Q: 'Я',
	w: 'ш', W: 'Ш',
	e: 'е', E: 'Е',
	r: 'р', R: 'Р',
	t: 'т', T: 'Т',
	y: 'ы', Y: 'Ы',
	u: 'у', U: 'У',
	i: 'и', I: 'И',
	o: 'о', O: 'О',
	p: 'п', P: 'П',
	'[': 'ю', '{': 'Ю',
	']': 'щ', '}': 'Щ',
	'\\': 'э', '|': 'Э',
	a: 'а', A: 'А',
	s: 'с', S: 'С',
	d: 'д', D: 'Д',
	f: 'ф', F: 'Ф',
	g: 'г', G: 'Г',
	h: 'ч', H: 'Ч',
	j: 'й', J: 'Й',
	k: 'к', K: 'К',
	l: 'л', L: 'Л',
	';': 'ь', ':': 'Ь',
	"'": 'ж', '"': 'Ж',
	z: 'з', Z: 'З',
	x: 'х', X: 'Х',
	c: 'ц', C: 'Ц',
	v: 'в', V: 'В',
	b: 'б', B: 'Б',
	n: 'н', N: 'Н',
	m: 'м', M: 'М',
	'`': 'ё', '~': 'Ё',
	'=': 'ъ', '+': 'Ъ'
};

const JCUKEN_MAP: Record<string, string> = {
	q: 'й', Q: 'Й',
	w: 'ц', W: 'Ц',
	e: 'у', E: 'У',
	r: 'к', R: 'К',
	t: 'е', T: 'Е',
	y: 'н', Y: 'Н',
	u: 'г', U: 'Г',
	i: 'ш', I: 'Ш',
	o: 'щ', O: 'Щ',
	p: 'з', P: 'З',
	'[': 'х', '{': 'Х',
	']': 'ъ', '}': 'Ъ',
	a: 'ф', A: 'Ф',
	s: 'ы', S: 'Ы',
	d: 'в', D: 'В',
	f: 'а', F: 'А',
	g: 'п', G: 'П',
	h: 'р', H: 'Р',
	j: 'о', J: 'О',
	k: 'л', K: 'Л',
	l: 'д', L: 'Д',
	';': 'ж', ':': 'Ж',
	"'": 'э', '"': 'Э',
	z: 'я', Z: 'Я',
	x: 'ч', X: 'Ч',
	c: 'с', C: 'С',
	v: 'м', V: 'М',
	b: 'и', B: 'И',
	n: 'т', N: 'Т',
	m: 'ь', M: 'Ь',
	',': 'б', '<': 'Б',
	'.': 'ю', '>': 'Ю',
	'`': 'ё', '~': 'Ё'
};

const TRANSLIT_SINGLE: Record<string, string> = {
	a: 'а', A: 'А',
	b: 'б', B: 'Б',
	v: 'в', V: 'В',
	g: 'г', G: 'Г',
	d: 'д', D: 'Д',
	e: 'е', E: 'Е',
	z: 'з', Z: 'З',
	i: 'и', I: 'И',
	j: 'й', J: 'Й',
	k: 'к', K: 'К',
	l: 'л', L: 'Л',
	m: 'м', M: 'М',
	n: 'н', N: 'Н',
	o: 'о', O: 'О',
	p: 'п', P: 'П',
	r: 'р', R: 'Р',
	s: 'с', S: 'С',
	t: 'т', T: 'Т',
	u: 'у', U: 'У',
	f: 'ф', F: 'Ф',
	h: 'х', H: 'Х',
	x: 'х', X: 'Х',
	c: 'ц', C: 'Ц',
	y: 'ы', Y: 'Ы',
	w: 'щ', W: 'Щ',
	q: 'я', Q: 'Я',
	'\\': 'э', '|': 'Э',
	"'": 'ь',
	'"': 'ъ'
};

function isUpper(ch: string): boolean {
	return ch !== ch.toLowerCase() && ch === ch.toUpperCase();
}

function matchCase(targetLower: string, sourceChar: string): string {
	return isUpper(sourceChar) ? targetLower.toUpperCase() : targetLower;
}

// Dokłada jeden wpisany znak w trybie transliteracji, łącząc dwuznaki (sh→ш, shch→щ, ch→ч, zh→ж, ya/ja→я, yu/ju→ю, yo/jo→ё, je→э, ''→ъ)
function appendTranslitChar(before: string, ch: string): { before: string; changed: boolean } {
	const low = ch.toLowerCase();
	const prev = before.slice(-1);
	const prevLow = prev.toLowerCase();
	const prev2 = before.slice(-2);
	const prev2Low = prev2.toLowerCase();

	// shch: с → ш → шц + h → щ (nie psuje сч, np. счастье)
	if (low === 'h' && prev2Low === 'шц') {
		return { before: before.slice(0, -2) + matchCase('щ', prev2[0]), changed: true };
	}

	if (low === 'h') {
		if (prevLow === 'с') return { before: before.slice(0, -1) + matchCase('ш', prev), changed: true };
		if (prevLow === 'з') return { before: before.slice(0, -1) + matchCase('ж', prev), changed: true };
		if (prevLow === 'ц') return { before: before.slice(0, -1) + matchCase('ч', prev), changed: true };
	}

	if (prevLow === 'ы') {
		if (low === 'a') return { before: before.slice(0, -1) + matchCase('я', prev), changed: true };
		if (low === 'u') return { before: before.slice(0, -1) + matchCase('ю', prev), changed: true };
		if (low === 'o') return { before: before.slice(0, -1) + matchCase('ё', prev), changed: true };
	}

	if (prevLow === 'й') {
		if (low === 'a') return { before: before.slice(0, -1) + matchCase('я', prev), changed: true };
		if (low === 'u') return { before: before.slice(0, -1) + matchCase('ю', prev), changed: true };
		if (low === 'o') return { before: before.slice(0, -1) + matchCase('ё', prev), changed: true };
		if (low === 'e') return { before: before.slice(0, -1) + matchCase('э', prev), changed: true };
	}

	if (ch === "'" && prevLow === 'ь') {
		return { before: before.slice(0, -1) + matchCase('ъ', prev), changed: true };
	}

	const mapped = TRANSLIT_SINGLE[ch];
	if (mapped) return { before: before + mapped, changed: true };
	return { before: before + ch, changed: false };
}

export interface EditResult {
	value: string;
	cursor: number;
	changed: boolean;
}

// Zastosuj wpisany tekst w miejscu zaznaczenia [start, end] — działa dla beforeinput (desktop, iOS, Android bez kompozycji)
export function applyInsertedText(value: string, start: number, end: number, inserted: string, mode: RuKeyboardMode): EditResult {
	if (mode === 'off' || !inserted) {
		return { value, cursor: end, changed: false };
	}

	let before = value.slice(0, start);
	const after = value.slice(end);
	let changed = false;

	if (mode === 'phonetic' || mode === 'jcuken') {
		const map = mode === 'phonetic' ? PHONETIC_MAP : JCUKEN_MAP;
		for (const ch of inserted) {
			const mapped = map[ch];
			if (mapped) {
				before += mapped;
				changed = true;
			} else {
				before += ch;
			}
		}
	} else {
		for (const ch of inserted) {
			const next = appendTranslitChar(before, ch);
			before = next.before;
			if (next.changed) changed = true;
		}
	}

	return { value: before + after, cursor: before.length, changed };
}

// Fallback dla klawiatur mobilnych (IME / Gboard), które potrafią ominąć beforeinput:
// zamienia znaki łacińskie znajdujące się bezpośrednio przed kursorem w już zaktualizowanej wartości pola.
export function convertAsciiBeforeCursor(value: string, cursor: number, mode: RuKeyboardMode): EditResult {
	if (mode === 'off' || cursor <= 0) {
		return { value, cursor, changed: false };
	}

	const map = mode === 'phonetic' ? PHONETIC_MAP : mode === 'jcuken' ? JCUKEN_MAP : TRANSLIT_SINGLE;
	let runStart = cursor;
	while (runStart > 0 && map[value[runStart - 1]] !== undefined) {
		runStart -= 1;
	}
	if (runStart === cursor) {
		return { value, cursor, changed: false };
	}

	const asciiRun = value.slice(runStart, cursor);
	return applyInsertedText(value, runStart, cursor, asciiRun, mode);
}

// Wstawia dowolny znak z wirtualnej klawiatury albo paska podpowiedzi w miejscu kursora
export function insertAtCursor(value: string, start: number, end: number, text: string): { value: string; cursor: number } {
	const next = value.slice(0, start) + text + value.slice(end);
	return { value: next, cursor: start + text.length };
}

// Usuwa znak przed kursorem (lub zaznaczenie) dla przycisku Backspace w klawiaturze ekranowej
export function deleteBeforeCursor(value: string, start: number, end: number): { value: string; cursor: number } {
	if (start !== end) {
		return { value: value.slice(0, start) + value.slice(end), cursor: start };
	}
	if (start <= 0) return { value, cursor: 0 };
	return { value: value.slice(0, start - 1) + value.slice(end), cursor: start - 1 };
}
