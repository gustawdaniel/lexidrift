import {describe, expect, it} from 'vitest';
import {type CaseWord, isCaseDuplicate} from './case-duplicates';

const w = (word: string, ...pos: string[]): CaseWord => ({word, examples: pos.map((part_of_speech) => ({part_of_speech}))});
// w obie strony: funkcja ma być symetryczna
const dup = (a: CaseWord, b: CaseWord, lang = 'de') => {
    const result = isCaseDuplicate(lang, a, b);
    expect(isCaseDuplicate(lang, b, a)).toBe(result);
    return result;
};

describe('isCaseDuplicate', () => {
    it.each([
        ['ich', ['pronoun']], ['es', ['pronoun']], ['das', ['article', 'pronoun']], ['die', ['definite article', 'relative pronoun']],
        ['wir', ['pronoun']], ['du', ['pronoun']], ['er', ['pronoun']], ['was', ['pronoun']], ['und', ['conjunction']],
        ['wie', ['adverb', 'conjunction']], ['aber', ['conjunction', 'adverb']],
    ])('%s at the start of a sentence is the same word', (word, pos) => {
        const capital = word[0].toUpperCase() + word.slice(1);
        expect(dup(w(word, ...pos), w(capital, ...pos))).toBe(true);
        expect(dup(w(word, ...pos), w(word.toUpperCase(), ...pos))).toBe(true);
    });

    it('a pronoun, article or conjunction stays the same word even when the capitalised form was defined as a noun', () => {
        expect(dup(w('ich', 'pronoun'), w('Ich', 'noun'))).toBe(true);
        expect(dup(w('es', 'personal pronoun', 'pronoun / article'), w('Es', 'noun'))).toBe(true);
        // nawias z przecinkiem to nadal jedna część mowy
        expect(dup(w('es', 'pronoun (third person singular, neuter)'), w('Es', 'noun'))).toBe(true);
        // wystarczy jedno inne znaczenie i wyjątek nie działa
        expect(dup(w('aber', 'conjunction', 'adverb'), w('Aber', 'noun'))).toBe(false);
        expect(dup(w('ihr', 'pronoun, determiner'), w('Ihr', 'noun'))).toBe(false);
    });

    it('gender and number after a comma are not a second part of speech', () => {
        expect(dup(w('haus', 'noun, neuter'), w('Haus', 'noun, neuter'))).toBe(true);
        expect(dup(w('es', 'pronoun, neuter singular'), w('Es', 'noun'))).toBe(true);
        expect(dup(w('essen', 'verb, plural'), w('Essen', 'noun, neuter'))).toBe(false);
    });

    it('real nouns next to a lowercase pronoun or conjunction stay apart', () => {
        expect(dup(w('ehe', 'conjunction'), w('Ehe', 'noun'))).toBe(false);
        expect(dup(w('paar', 'indefinite pronoun'), w('Paar', 'noun'))).toBe(false);
        expect(dup(w('all', 'pronoun'), w('All', 'noun'))).toBe(false);
        expect(dup(w('nichts', 'pronoun'), w('Nichts', 'noun'))).toBe(false);
    });

    it('a noun next to another part of speech is a different word', () => {
        expect(dup(w('essen', 'verb'), w('Essen', 'noun'))).toBe(false);
        expect(dup(w('essen', 'verb/noun'), w('Essen', 'noun'))).toBe(false);
        expect(dup(w('leben', 'verb'), w('Leben', 'nominalized verb'))).toBe(false);
        expect(dup(w('dank', 'preposition'), w('Dank', 'noun'))).toBe(false);
        expect(dup(w('paar', 'determiner'), w('Paar', 'noun'))).toBe(false);
        expect(dup(w('sein', 'verb', 'pronoun'), w('Sein', 'noun'))).toBe(false);
        expect(dup(w('Morgen', 'noun', 'adverb'), w('morgen', 'adverb', 'noun'))).toBe(false);
    });

    it('two nouns or two non-nouns are one word', () => {
        expect(dup(w('haus', 'noun'), w('Haus', 'noun'))).toBe(true);
        expect(dup(w('Tokyo', 'proper noun'), w('TOKYO', 'noun'))).toBe(true);
        expect(dup(w('gehen', 'verb'), w('Gehen', 'verb'))).toBe(true);
        // "pronoun" to nie "noun"
        expect(dup(w('mein', 'determiner'), w('Mein', 'pronoun'))).toBe(true);
    });

    it('sie and Sie are always different', () => {
        expect(dup(w('sie', 'pronoun'), w('Sie', 'pronoun'))).toBe(false);
        expect(dup(w('Sie', 'pronoun'), w('SIE', 'pronoun'))).toBe(false);
    });

    it('other spelling, the same spelling, other languages and missing parts of speech are not duplicates', () => {
        expect(dup(w('es', 'pronoun'), w('er', 'pronoun'))).toBe(false);
        expect(dup(w('es', 'pronoun'), w('es', 'pronoun'))).toBe(false);
        expect(dup(w('que', 'conjunction'), w('Que', 'conjunction'), 'es')).toBe(false);
        expect(dup(w('essen'), w('Essen', 'noun'))).toBe(false);
    });
});
