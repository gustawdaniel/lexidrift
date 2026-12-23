import {describe, expect, it} from 'vitest';
import {isProperName} from './names';

const def = (word: string, example: string, tr: [string, string, string], pos = 'noun') => ({
    word, lang: 'en', translation: {en: word, de: tr[0], es: tr[1], pl: tr[2]}, examples: [{part_of_speech: pos, en: example} as {part_of_speech: string} & Record<string, string>],
});

describe('isProperName', () => {
    it('recognises surnames and places from the frequency list (reported: emerson)', () => {
        expect(isProperName(def('emerson', 'Ralph Waldo Emerson was a pivotal figure.', ['Emerson', 'Emerson', 'Emerson']))).toBe(true);
        expect(isProperName(def('york', 'She moved to York last year.', ['York', 'York', 'York']))).toBe(true);
    });

    it('keeps capitalised words worth learning and ordinary cognates', () => {
        expect(isProperName(def('december', 'We met in December.', ['Dezember', 'diciembre', 'grudzień']))).toBe(false);
        expect(isProperName(def('server', 'The server is down.', ['Server', 'servidor', 'serwer']))).toBe(false);
        expect(isProperName(def('hotel', 'The hotel is full.', ['Hotel', 'hotel', 'hotel']))).toBe(false);
        expect(isProperName(def('american', 'She is American.', ['amerikanisch', 'americano', 'amerykański'], 'adjective'))).toBe(false);
    });
});
