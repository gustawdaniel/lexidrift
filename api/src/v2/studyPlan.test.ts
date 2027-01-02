import {expect, it} from 'vitest';
import {minutesToday, needOf, pickLang, planDay, studyPlanSchema, type Spent} from './studyPlan';

const share = (mean: number) => ({mean, lo: mean, hi: mean});
const plan = {minutes: 50, write: 1, listen: 0.2, since: '2027-01-01'};
const need = {write: {en: 0.04, de: 0.05}, listen: {en: 0.08, de: 0.6}};

it('spreads a missed day over the next days and never more than doubles a day', () => {
    expect(minutesToday(10, [])).toBe(10);
    expect(minutesToday(10, [10, 10, 10])).toBe(10);
    expect(minutesToday(10, [0])).toBeCloseTo(11.67);
    expect(minutesToday(10, [0, 0, 0, 0, 0, 0])).toBe(20);
    expect(minutesToday(10, [60, 0, 0, 0, 0, 0])).toBe(10); // jeden długi dzień spłaca resztę tygodnia
    expect(minutesToday(10, [200])).toBe(0);
    expect(minutesToday(0, [0, 5])).toBe(0);
});

it('does not treat days before the plan as missed, and counts songs as listening', () => {
    const first = planDay(plan, [], '2027-01-01', need);
    expect(first).toMatchObject({words: 40, write: {wanted: true, done: 0, finished: false}, listen: {minutes: 10, done: 0}, songs: 0});
    const spent: Spent = [{day: '2027-01-02', kind: 'songs', lang: 'de', minutes: 9}, {day: '2027-01-02', kind: 'listen', lang: 'de', minutes: 4}];
    expect(planDay(plan, spent, '2027-01-02', need)).toMatchObject({listen: {minutes: 12, done: 13, finished: false}, songs: 9});
});

it('one finished episode is enough listening for its day (reported: 2 min left after an episode)', () => {
    const spent: Spent = [{day: '2027-01-02', kind: 'listen', lang: 'de', minutes: 3}, {day: '2027-01-03', kind: 'listen', lang: 'de', minutes: 3}];
    expect(planDay(plan, spent, '2027-01-03', need, ['2027-01-03']).listen).toMatchObject({finished: true, done: 3});
    const owed = (finished: string[]) => planDay({...plan, since: '2027-01-02'}, spent, '2027-01-03', need, finished).listen.minutes;
    expect(owed(['2027-01-02'])).toBe(10); // bez zaległości
    expect(owed([])).toBe(11);
});

it('gives each language time in proportion to what it needs, and keeps the choice during the day', () => {
    const minutes = {en: 0, de: 0};
    for (let day = 0; day < 60; day++) minutes[pickLang({en: 1, de: 3}, minutes, 10)] += 10;
    expect(minutes.de / minutes.en).toBeCloseTo(3, 0);
    const before = planDay(plan, [], '2027-01-05', need).listen.lang;
    expect(planDay(plan, [{day: '2027-01-05', kind: 'listen', lang: before, minutes: 60}], '2027-01-05', need).listen.lang).toBe(before);
    expect(pickLang({es: 0}, {}, 0)).toBe('es');
});

it('sends writing where words are understood but not used, more so with the slider towards using', () => {
    const known = {passive: share(0.92), active: share(0.86)};
    expect(needOf('write', known, 0.8)).toBeGreaterThan(needOf('write', known, 0.5));
    expect(needOf('listen', known)).toBeCloseTo(0.08);
    expect(needOf('write', {passive: share(0.5), active: share(0.5)})).toBe(0);
});

it('one checked text closes writing for the day, and a missed day leaves no debt', () => {
    const texts = [{day: '2027-01-02', lang: 'de'}];
    expect(planDay(plan, [], '2027-01-02', need, [], texts).write).toMatchObject({done: 1, finished: true});
    expect(planDay(plan, [], '2027-01-09', need, [], texts).write).toMatchObject({done: 0, finished: false, lang: 'en'}); // de było ostatnio
    expect(planDay({...plan, write: 0}, [], '2027-01-09', need).write.wanted).toBe(false);
});

it('reads plans saved with shares for writing: its time goes to words', () => {
    const old = studyPlanSchema.parse({minutes: 50, words: 0.6, write: 0.2, listen: 0.2});
    expect(planDay({...old, since: '2027-01-01'}, [], '2027-01-01', need)).toMatchObject({words: 40, write: {wanted: true}, listen: {minutes: 10}});
    expect(studyPlanSchema.safeParse({minutes: 50, write: 1, listen: 1.2}).success).toBe(false);
});
