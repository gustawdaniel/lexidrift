import {describe, expect, it} from 'vitest';
import {classifyError, levenshtein} from './errors';

const known = new Map([['por', 1], ['para', 2], ['der', 3], ['den', 4]]);
const c = (answer: string, word: string, expected?: string, mode = 'produce', self = 99) =>
    classifyError({answer, expected, word, mode, known, self}).cls;

describe('classifyError', () => {
    it('levenshtein', () => {
        expect(levenshtein('kitten', 'sitting')).toBe(3);
        expect(levenshtein('', 'abc')).toBe(3);
    });
    it('blank and recognize', () => {
        expect(c('  ', 'casa')).toBe('blank');
        expect(c('dom', 'casa', undefined, 'recognize')).toBe('meaning');
    });
    it('accent-only difference and small typos', () => {
        expect(c('esta', 'está')).toBe('typo');
        expect(c('mñana', 'mañana')).toBe('typo');
        expect(c('Schwetser', 'Schwester')).toBe('typo');
    });
    it('confusion with another learned word, pointing at it', () => {
        expect(classifyError({answer: 'para', expected: 'por', word: 'por', mode: 'cloze', known, self: 1})).toEqual({cls: 'confusion', confusedWith: 2});
        expect(c('den', 'der', 'der', 'chunk', 3)).toBe('confusion');
    });
    it('wrong form / ending', () => {
        expect(c('dem', 'der')).toBe('form');
        expect(c('la', 'lo')).toBe('form');
        expect(c('москва', 'москве')).toBe('form');
        expect(c('estoy', 'estás')).toBe('form');
    });
    it('something else', () => {
        expect(c('perro', 'gato')).toBe('other');
        expect(c('en', 'a')).toBe('other');
    });
});
