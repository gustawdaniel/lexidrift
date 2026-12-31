import {describe, expect, it} from 'vitest';
import {ObjectId} from 'mongodb';
import {orderSentences, ownSentences, tooHard} from './sentences';
import {isTwin} from './ai';
import {ladder, type LadderRow, PROMPTS_SINCE} from './ladder';

const DAY = 86_400_000;

describe('which sentence comes next', () => {
    const s = (prompt: string, source: 'everyday' | 'interest' = 'everyday') => ({prompt, source});
    it('a new one first, then the one seen longest ago', () => {
        const pool = [s('a'), s('b'), s('c'), s('d')];
        const seen = new Map([['a', 300], ['b', 100], ['d', 200]]);
        expect(orderSentences(pool, seen).map((x) => x.prompt)).toEqual(['c', 'b', 'd', 'a']);
    });
    it('new sentences of both kinds get an equal chance, however many there are of each', () => {
        const pool = [s('i', 'interest'), ...'abcdefgh'.split('').map((x) => s(x))];
        const first = Array.from({length: 2000}, () => orderSentences(pool, new Map())[0].source);
        const share = first.filter((x) => x === 'interest').length / first.length;
        expect(share).toBeGreaterThan(0.44);
        expect(share).toBeLessThan(0.56);
    });
});

it('rare words around the gap make a sentence too hard; the target and the topic do not count', () => {
    const common = (w: string) => ['el', 'juega', 'con', 'su', 'amigo'].includes(w);
    expect(tooHard('El perro juega con su amigo.', ['perro'], common)).toBe(false);
    expect(tooHard('El perro juega ajedrez con su amigo.', ['perro', 'ajedrez'], common)).toBe(false);
    expect(tooHard('El perro juega con su zarpa.', ['perro'], common)).toBe(false); // jedno rzadkie słowo wolno
    expect(tooHard('El perro soslaya su zarpa.', ['perro'], common)).toBe(true);
});

it('own sentences: whole sentences around the corrected form, never one that gives the answer away', () => {
    const w = (word: string, form = word) => ({definitionId: new ObjectId(), word, form});
    const text = 'Sí, casa. Ayer mi casa era bonita. El perro come y el perro duerme mucho. Fui al mercado contigo.';
    expect(ownSentences(text, [w('casa'), w('perro'), w('ir', 'Fui'), w('gato')]).map((x) => x.gapped)).toEqual(['Ayer mi ___ era bonita.', '___ al mercado contigo.']);
});

describe('how far a word has come', () => {
    const t0 = PROMPTS_SINCE + DAY;
    const row = (day: number, mode: string, correct: boolean, extra: Partial<LadderRow> = {}): LadderRow => ({definitionId: 'w', lang: 'es', mode, correct, hintLevel: 0, reviewedAt: new Date(t0 + day * DAY), ...extra});
    const run = (rows: LadderRow[], later: string[] = [], texts: string[] = [], day = 20) => ladder(rows, new Set(later), new Set(texts), t0 + day * DAY);
    const level = (...a: Parameters<typeof run>) => run(...a).levels.get('w');
    const p = (prompt: string, extra: Partial<LadderRow> = {}) => ({prompt, ...extra});

    it('climbs step by step and only on later days', () => {
        const met = [row(0, 'recognize', true), row(0.01, 'produce', true), row(0.02, 'cloze', true, p('A ___'))];
        expect(level([row(0, 'recognize', false)])).toBe('met');
        expect(level(met)).toBe('understand');
        expect(level([...met, row(2, 'produce', true)])).toBe('asked');
        expect(level([...met, row(2, 'cloze', true, p('A ___'))])).toBe('asked'); // znane zdanie
        expect(level([...met, row(2, 'cloze', true, p('B ___'))])).toBe('newSentence');
        expect(level([...met, row(2, 'cloze', true, {...p('B ___'), hintLevel: 0.35})])).toBe('understand');
        expect(level(met, [], ['w'])).toBe('own');
        expect(level([...met, row(2, 'write', true, {hintLevel: 1})])).toBe('understand'); // słowo podejrzane
    });

    it('falls back when it can no longer be produced', () => {
        expect(level([row(0, 'recognize', true), row(2, 'cloze', true, p('B ___')), row(5, 'produce', false)])).toBe('understand');
    });

    it('never calls a sentence new when it may have been shown before we recorded questions', () => {
        const old = [row(-5, 'chunk', true), row(2, 'chunk', true, p('A ___'))];
        expect(run(old)).toMatchObject({novelty: []});
        expect(level(old)).toBe('asked');
        expect(run(old, ['w|A ___']).novelty).toEqual([{lang: 'es', fresh: {n: 1, ok: 1}, seen: {n: 0, ok: 0}}]);
        expect(run([...old, row(4, 'chunk', false, p('A ___'))]).novelty).toEqual([{lang: 'es', fresh: {n: 0, ok: 0}, seen: {n: 1, ok: 0}}]);
    });

    it('a kind of sentence is judged by the next day the word came up', () => {
        const rows = [
            row(0, 'recognize', true), row(1, 'cloze', false, p('A ___', {sentenceSource: 'interest'})), row(1.01, 'cloze', true, p('B ___', {sentenceSource: 'everyday'})),
            row(3, 'produce', true), row(5, 'cloze', true, p('C ___', {sentenceSource: 'everyday'})),
        ];
        expect(run(rows).sources).toEqual([
            {lang: 'es', source: 'interest', now: {n: 1, ok: 0}, later: {n: 1, ok: 1}},
            {lang: 'es', source: 'everyday', now: {n: 1, ok: 1}, later: {n: 0, ok: 0}},
        ]);
    });

    it('time to use: days until produced on a later day; unfinished words count up to now', () => {
        expect(run([row(0, 'recognize', true), row(0.1, 'produce', true), row(4, 'produce', true)]).toUse).toEqual([{lang: 'es', days: 4, done: true}]);
        expect(run([row(0, 'recognize', true)]).toUse).toEqual([{lang: 'es', days: 20, done: false}]);
        expect(run([row(0, 'recognize', false)]).toUse).toEqual([]);
    });
});

it('a Spanish word that differs only in the accent is another word', () => {
    expect(isTwin('es', 'Sí', 'si')).toBe(true);
    expect(isTwin('es', 'Si', 'si')).toBe(false);
    expect(isTwin('es', 'quién', 'quien')).toBe(false); // lista frekwencyjna bywa bez akcentów
    expect(isTwin('ru', 'всё', 'все')).toBe(false);
    expect(isTwin('de', 'Ihr', 'ihr', 'Frau Schneider, ___ Kaffee ist da.')).toBe(true);
    expect(isTwin('de', 'ihr', 'Ihr', 'Kinder, seid ___ müde?')).toBe(true);
    expect(isTwin('de', 'Ihr', 'ihr', '___ Bruder ist da.')).toBe(false);
    expect(isTwin('de', 'Ihr', 'ihr', 'Hallo! ___ seid spät.')).toBe(false);
});
