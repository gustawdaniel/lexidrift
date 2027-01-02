import {expect, it} from 'vitest';
import {asksUse, coverage, gainOf, useWeight} from './knowledge';
import {chooseWords, jointPosterior, pKnow, PROBE, posterior, probeEvidence, summarize, useCurve, type Evidence} from './vocab';

const use = (rank: number, ok: boolean): Evidence => ({rank, ok, ...PROBE, kind: 'probe', skill: 'active'});
// angielski z mapy słów: rozumie prawie wszystko do ok. 20 tys.
const english = [50, 300, 900, 2000, 5000, 9000, 15_000].map((rank) => probeEvidence({rank, known: true}))
    .concat([25_000, 30_000, 40_000].map((rank) => probeEvidence({rank, known: false})));
const mean = (post: ReturnType<typeof posterior>, rank: number) => summarize(post, [rank]).curve[0].mean;
const list = Array.from({length: 50_000}, (_, i) => ({word: `w${i + 1}`, rank: i + 1, count: 1e6 / (i + 1)}));

it('using a word is never more likely than understanding it, whatever the evidence', () => {
    for (const evidence of [english, [...english, ...[100, 5000, 20_000].map((r) => use(r, true))], [use(10, false), use(20, false)]]) {
        const joint = jointPosterior(evidence);
        for (const rank of [1, 100, 3000, 40_000]) expect(mean(useCurve(joint), rank)).toBeLessThanOrEqual(mean(posterior(evidence), rank) + 1e-9);
        const c = coverage(joint, list, new Map([['w1', {passive: 0.5, active: 0.9}]]));
        expect(c.active.mean).toBeLessThanOrEqual(c.passive.mean);
    }
});

it('checks of use never change the understanding estimate, they only narrow the gap', () => {
    const fails = [...english, ...[500, 1500, 3000, 6000].map((r) => use(r, false))];
    const passes = [...english, ...[500, 1500, 3000, 6000].map((r) => use(r, true))];
    expect(mean(useCurve(jointPosterior(fails)), 2000)).toBeLessThan(0.4);
    expect(mean(useCurve(jointPosterior(passes)), 2000)).toBeGreaterThan(0.75);
    for (const evidence of [english, fails, passes]) {
        expect(mean(posterior(evidence), 3000)).toBe(mean(posterior(english), 3000));
        const marginal = jointPosterior(evidence).cells.reduce((s, c) => s + c.w * pKnow(3000, c.lnTheta, c.beta), 0);
        expect(marginal).toBeCloseTo(mean(posterior(english), 3000), 2);
    }
    const width = (e: Evidence[]) => { const {active} = coverage(jointPosterior(e), list, new Map()); return active.hi - active.lo; };
    expect(width(passes)).toBeLessThan(width(english) * 0.7); // sprawdzenia naprawdę zawężają niewiadomą
});

it('the slider decides: understanding keeps the old order, using adds checks of words you probably understand', () => {
    const post = jointPosterior(english);
    const ranks = Array.from({length: 49_900}, (_, i) => i + 101);
    const random = () => 0.3;
    const only = chooseWords(post, ranks, 6, {learnCost: 4, useWeight: () => 0}, random);
    expect(only.every((p) => p.skill === undefined)).toBe(true);
    const using = chooseWords(post, ranks, 6, {learnCost: 4, useWeight: () => useWeight(0.8)}, random);
    expect(using.filter((p) => p.skill === 'active').length).toBeGreaterThan(3);
    // oblane sprawdzenie użycia: słowo wraca do nauki, bez ponownego sprawdzania
    const failed = chooseWords(post, ranks, 1, {learnCost: 4, useWeight: () => useWeight(0.8), observedUse: new Map([[101, 0.05]]), noProbe: new Set([101])}, random);
    expect(failed[0]).toMatchObject({rank: 101, probe: false});
});

it('asks for the meaning when it is weak and for the use when it is not, without a fixed threshold', () => {
    const w = useWeight();
    expect(asksUse(gainOf(0.5, 0.4, w))).toBe(false);
    expect(asksUse(gainOf(0.95, 0.4, w))).toBe(true);
    const asked = [0.1, 0.3, 0.5, 0.7, 0.9].map((b) => asksUse(gainOf(0.8, 0.5, useWeight(b))));
    expect(asked).toEqual([...asked].sort()); // im dalej suwak w stronę używania, tym częściej pytanie o użycie
    expect(asked[0]).toBe(false);
    expect(asked[4]).toBe(true);
});
