import {describe, expect, it} from 'vitest';
import {createEmptyCard, Rating} from 'ts-fsrs';
import {scheduler} from './srs';
import {step, fitted, probability, type Pair} from './dual';
import {gainOf} from './knowledge';

describe('dual FSRS', () => {
    it('reproduces the shared FSRS for full transfer including lapses', () => {
        let pair: Pair = {};
        let shared = createEmptyCard(new Date(0));
        const full = {recognize:1, missRecognition:1, produce:1, missProduction:1};
        for (const [i, grade] of [Rating.Good, Rating.Easy, Rating.Again, Rating.Hard, Rating.Good].entries()) {
            const now = new Date(i*86400000);
            shared = scheduler.next(shared, now, grade as 1|2|3|4).card;
            pair = step(pair, i%2 ? 'chunk' : 'recognize', grade as 1|2|3|4, now, 'use', full);
            expect(pair.passive).toEqual(shared);
            expect(pair.active).toEqual(shared);
        }
    });
    it('keeps the active clock unchanged after successful recognition', () => {
        const first = step({}, 'produce', Rating.Good, new Date(0), 'use', fitted);
        expect(first.passive!.stability).toBeLessThan(first.active!.stability);
        const next = step(first, 'recognize', Rating.Good, new Date(86400000), 'use', fitted);
        expect(next.active).toEqual(first.active);
        expect(next.passive!.reps).toBe(2);
    });
});

it('changes the actual exercise with each memory and the vocabulary goal', async () => {
    const {question} = await import('./dual');
    const now = new Date(86400000);
    const strong = {...createEmptyCard(new Date(0)), stability:50, last_review:new Date(0)};
    const weak = {...strong, stability:.1};
    const ask = (pair: Pair, goal: 'use' | 'understand', functional: boolean, weight = .35) => question(pair,now,goal,functional,
        (p,at) => gainOf(probability(p.passive,at) ?? 0, probability(p.active,at) ?? 0, weight)).mode;
    expect(ask({passive:weak,active:weak},'use',true)).toBe('recognize');
    expect(ask({passive:strong,active:weak},'use',false)).toBe('produce');
    expect(ask({passive:strong,active:strong},'use',false,1)).toBe('cloze');
    expect(ask({passive:strong,active:weak},'use',true)).toBe('chunk');
    expect(ask({passive:strong,active:weak},'understand',true)).toBe('recognize');
    // suwak na rozumieniu: nawet słowo, którego nie umiesz użyć, wraca z pytaniem o znaczenie
    expect(ask({passive:strong,active:weak},'use',false,0)).toBe('recognize');
});
