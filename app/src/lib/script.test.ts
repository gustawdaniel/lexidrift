import { describe, expect, it } from 'vitest';
import { detectScriptMismatch } from './script';

describe('detectScriptMismatch', () => {
	it('accepts answers in the right alphabet, with digits, punctuation and accents', () => {
		expect(detectScriptMismatch('его, ёлка 2!', 'ru')).toBeNull();
		expect(detectScriptMismatch('¿Qué añadió?', 'es')).toBeNull();
		expect(detectScriptMismatch('Straße', 'de')).toBeNull();
		expect(detectScriptMismatch('zażółć', 'pl')).toBeNull();
		expect(detectScriptMismatch('', 'ru')).toBeNull();
	});

	it('flags a wrong keyboard layout in both directions', () => {
		expect(detectScriptMismatch('ego', 'ru')).toEqual({ wanted: 'cyrillic', chars: ['e', 'g', 'o'] });
		for (const lang of ['en', 'es', 'de', 'pl'] as const) expect(detectScriptMismatch('дом', lang)?.wanted).toBe('latin');
	});

	it('names a single homoglyph inside a Russian word', () => {
		expect(detectScriptMismatch('м\u0061ма', 'ru')).toEqual({ wanted: 'cyrillic', chars: ['a'] });
	});

	it('does not block when the expected answer itself uses the other alphabet', () => {
		expect(detectScriptMismatch('USB', 'ru', 'USB')).toBeNull();
	});
});
