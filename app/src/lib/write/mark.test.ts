import { expect, it } from 'vitest';
import type { WritingError } from '#lib/state/api.js';
import { countWords, markErrors } from './mark';

const e = (quote: string): WritingError => ({ quote, fix: 'x', kind: 'form', why: '' });
const marked = (text: string, quotes: string[]) => markErrors(text, quotes.map(e)).map((p) => (p.error ? `<${p.text}>` : p.text)).join('');

it('marks each mistake once, as a whole word, in the order of the text', () => {
	expect(marked('Ella ve el casa y el perro.', ['el', 'ella'])).toBe('Ella ve <el> casa y el perro.');
	expect(marked('el sol, el luz', ['el', 'el'])).toBe('<el> sol, <el> luz');
	expect(marked('Я видел мои брата', ['мои брата', 'брата', 'nie ma'])).toBe('Я видел <мои брата>');
	expect(marked('bez błędów', [])).toBe('bez błędów');
	expect(countWords("L'été, 3 książki i co-op!")).toBe(4);
});
