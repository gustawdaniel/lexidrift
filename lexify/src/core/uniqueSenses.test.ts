import {expect, it} from 'vitest';
import {definitionValidator} from './lexify';

it('keeps one of two identical translations, and words that differ by capitals or accents', () => {
    const texts = {en: 'x', de: 'x', es: 'x', pl: 'x', ru: 'x'};
    const {translation} = definitionValidator.parse({
        word: 'hab', rank: 90, definition: texts, examples: [],
        translation: {en: 'have, have', de: 'Ihr, ihr', es: 'cómo, como, como', pl: 'mieć, miej', ru: 'мой'},
    });
    expect(translation).toEqual({en: 'have', de: 'Ihr, ihr', es: 'cómo, como', pl: 'mieć, miej', ru: 'мой'});
});
