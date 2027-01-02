import {describe, expect, it} from 'vitest';
import {createEmptyCard, Rating} from 'ts-fsrs';
import {scheduler} from './srs';
import {step, fitted, type Pair} from './dual';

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
    expect(question({passive:weak,active:strong},now,'use',true).mode).toBe('recognize');
    expect(question({passive:strong,active:weak},now,'use',false).mode).toBe('produce');
    expect(question({passive:strong,active:strong},now,'use',false).mode).toBe('cloze');
    expect(question({passive:strong,active:weak},now,'use',true).mode).toBe('chunk');
    expect(question({passive:strong,active:weak},now,'understand',true).mode).toBe('recognize');
});
