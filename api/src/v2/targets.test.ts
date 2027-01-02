import {ObjectId} from 'mongodb';
import {expect, it} from 'vitest';
import {compare, fitCurve, identity, planDays, fsrsChance, mergeTargets, realChance, targetGroups, fitCalibration, type Sample} from './targets';
import type {CardDoc} from './srs';

// Powtarzalne "losowanie"
function random(seed = 1) {
    return () => (seed = (seed * 48271) % 2147483647) / 2147483647;
}
const logistic = (x: number) => 1 / (1 + Math.exp(-x));
const logit = (p: number) => Math.log(p / (1 - p));

function history(n: number): Sample[] {
    const next = random();
    return Array.from({length: n}, (_, i) => {
        const lang = i % 2 ? 'de' : 'en';
        const r = 0.55 + 0.43 * next();
        return {skill: 'active', lang, r, ok: next() < logistic((lang === 'de' ? -0.6 : 0.8) + 0.4 * logit(r))};
    });
}

it('finds how the real chance depends on the FSRS forecast, for each language', () => {
    const c = fitCurve(history(6000));
    expect(c.slope).toBeGreaterThan(0.25);
    expect(c.slope).toBeLessThan(0.55);
    expect(realChance(c, 'de', 0.9)).toBeCloseTo(logistic(-0.6 + 0.4 * logit(0.9)), 1);
    expect(realChance(c, 'en', 0.9)).toBeCloseTo(logistic(0.8 + 0.4 * logit(0.9)), 1);
});

it('stays at plain FSRS without data and barely moves after a few answers', () => {
    expect(realChance(fitCurve([]), 'de', 0.9)).toBeCloseTo(0.9, 6);
    expect(realChance(fitCurve([{skill: 'active', lang: 'de', r: 0.9, ok: false}]), 'de', 0.9)).toBeGreaterThan(0.6);
});

it('a target and the FSRS chance it needs are inverse, and never go below what the data covers', () => {
    const c = fitCurve(history(6000));
    expect(realChance(c, 'de', fsrsChance(c, 'de', 0.5))).toBeCloseTo(0.5, 6);
    expect(c.low).toBeGreaterThan(0.5);
    expect(fsrsChance(c, 'en', 0.4)).toBe(c.low);
});

it('a higher target never means fewer reviews and the offered range has no dead ends', () => {
    const cards = Array.from({length: 60}, (_, i) => ({
        definitionId: new ObjectId(), lang: 'de', rank: i, stability: 1 + i / 3, difficulty: 5, last_review: new Date(), due: new Date(Date.now() + 9e8),
    }) as unknown as CardDoc);
    const [group] = targetGroups(cards, {targets: {}, calibration: fitCalibration(history(6000))}, () => 'use', new Date());
    expect(group).toMatchObject({lang: 'de', skill: 'active', words: 60});
    const perDay = group.points.map((p) => p.perDay);
    expect(perDay).toEqual([...perDay].sort((a, b) => a - b));
    expect(group.points.length).toBeGreaterThan(5);
    expect(group.points.every((p) => p.perDay <= 60)).toBe(true);
    for (const p of group.points) expect(p.real).toBeLessThan(0.9); // 95% w tym języku jest nieosiągalne i tego nie obiecujemy
});

it('merges targets: null removes, other languages stay', () => {
    expect(mergeTargets({de: {active: 0.6, passive: 0.8}, es: {active: 0.7}}, {de: {active: null}})).toEqual({de: {passive: 0.8}, es: {active: 0.7}});
    expect(mergeTargets({de: {active: 0.6}}, {de: {active: null}})).toEqual({});
});

it('compares both forecasts on the same honest first tries', () => {
    const at = (day: number) => new Date(Date.UTC(2027, 0, day));
    const row = (day: number, correct: boolean, extra = {}) => ({definitionId: 'a', lang: 'de', mode: 'cloze', reviewedAt: at(day), correct, rating: 3, committed: true, ...extra});
    const check = compare([row(1, true), row(3, false, {calibrated: {active: 0.5}, retrievabilityBefore: 0.9}), row(5, true)]);
    expect(check.n).toBe(1);
    expect(check.calibrated).toBeCloseTo(Math.log(2), 6);
    expect(check.fsrs).toBeCloseTo(-Math.log(0.1), 6);
});

it('a target for using words moves only dates at which the use will be asked (reported: it pulled in 18 questions about meaning)', () => {
    const now = new Date();
    const plan = {targets: {}, calibration: identity(), balance: {de: 0.9}};
    const middle = {...plan, balance: {}};
    const memory = (stability: number) => ({stability, difficulty: 5, last_review: now, due: now, reps: 3, lapses: 0, state: 2, scheduled_days: 1, learning_steps: 0});
    const card = (active: number, passive: number) => ({definitionId: new ObjectId('65a000000000000000000001'), lang: 'de', rank: 1, stability: active, last_review: now, dual: {active: memory(active), passive: memory(passive)}}) as unknown as CardDoc;
    const usual = planDays(card(20, 200), 'use', 0.9, plan);
    expect(usual.asks).toBe('use');
    expect(planDays(card(20, 200), 'use', 0.97, plan).days).toBeLessThan(usual.days);
    expect(planDays(card(20, 200), 'use', 0.7, plan).days).toBeGreaterThan(usual.days);
    // znaczenie słabsze niż użycie: w zwykłym terminie i tak padnie pytanie o znaczenie
    const weak = planDays(card(20, 0.5), 'use', 0.9, middle);
    expect(weak.asks).toBe('meaning');
    expect(planDays(card(20, 0.5), 'use', 0.97, middle)).toEqual(weak);
    // niski cel nie odsuwa słowa poza dzień, w którym znaczenie byłoby już niepewne
    const low = planDays(card(20, 22), 'use', 0.6, {...plan, balance: {de: 0.7}});
    expect(low.asks).toBe('use');
    expect(low.days).toBeLessThan(planDays(card(20, 200), 'use', 0.6, plan).days);
    const days = [0.5, 0.6, 0.7, 0.8, 0.9, 0.95, 0.99].map((r) => planDays(card(20, 4), 'use', r, plan).days);
    expect(days).toEqual([...days].sort((a, b) => b - a));
});
