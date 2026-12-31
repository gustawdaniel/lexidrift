import {expect, it} from 'vitest';
import {cleanRelated} from './related';

const similar = (word: string, over = {}) => ({word, meaning: 'm', difference: 'd', example: `Er ist ${word}.`, form: word, translation: 't', ...over});

it('keeps only other words that have an explanation and really stand in their example', () => {
    const out = cleanRelated({similar: [similar('reich'), similar('Vermögend'), similar('vermögend'), similar('wohlhabend', {difference: ''}), similar('begütert', {example: 'Er hat Geld.'}), similar('betucht', {example: 'Er ist reich.', form: 'reich'})], opposite: [{word: 'arm', meaning: 'poor'}, {word: 'reich', meaning: 'rich'}, {word: 'mittellos'}]}, 'reich');
    expect(out.similar.map((s) => s.word)).toEqual(['Vermögend']);
    expect(out.opposite).toEqual([{word: 'arm', meaning: 'poor'}]);
});

it('accepts an inflected form and an answer with nothing in it', () => {
    expect(cleanRelated({similar: [similar('ходить', {example: 'Я хожу в школу.', form: 'хожу'})]}, 'идти').similar).toHaveLength(1);
    expect(cleanRelated({}, 'el')).toEqual({similar: [], opposite: []});
});
