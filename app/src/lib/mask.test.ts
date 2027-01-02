import { describe, expect, it } from 'vitest';
import { maskWord } from './mask';

describe('maskWord', () => {
	it('hides the answer inside a definition used as the question (reported: censer)', () => {
		expect(maskWord('A censer is a container, usually swinging from chains.', 'censer', 'en', 'en')).toBe('A ___ is a container, usually swinging from chains.');
		expect(maskWord('Los gatos son pequeños mamíferos.', 'gatos', 'es', 'es')).toBe('Los ___ son pequeños mamíferos.');
	});

	it('hides quoted, capitalised and inflected forms, also in a definition in another language', () => {
		expect(maskWord("The adverb 'ya' expresses that…", 'ya', 'en', 'es')).toBe("The adverb '___' expresses that…");
		expect(maskWord('Año is a unit of time.', 'año', 'en', 'es')).toBe('___ is a unit of time.');
		expect(maskWord('Server und Servers', 'server', 'de', 'en')).toBe('___ und ___');
		expect(maskWord('«Работа» — это деятельность.', 'работа', 'ru', 'ru')).toBe('«___» — это деятельность.');
	});

	it('hides longer forms of a short word when they are quoted (reported: hab)', () => {
		expect(maskWord("Shortened form of 'habe' used in informal speech. Imperative singular of 'haben'.", 'hab', 'en', 'de')).toBe("Shortened form of '___' used in informal speech. Imperative singular of '___'.");
		expect(maskWord('The artsy part of an article.', 'art', 'en', 'en')).toBe('The artsy part of an article.');
	});

	it('leaves other words alone', () => {
		expect(maskWord('A frying pan is a kitchen tool.', 'pan', 'en', 'es')).toBe('A frying pan is a kitchen tool.');
		expect(maskWord('Artificial light in an article.', 'art', 'en', 'en')).toBe('Artificial light in an article.');
		expect(maskWord('Informal conversation.', 'form', 'en', 'en')).toBe('Informal conversation.');
	});
});
