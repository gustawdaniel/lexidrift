import {describe, expect, it} from 'vitest';
import {chooseWords, FIRST_REVIEW, posterior, summarize, type Probe} from './vocab';

// deterministyczny generator do testów
const seeded = (seed: number) => () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const range = (a: number, b: number) => Array.from({length: b - a + 1}, (_, i) => a + i);

describe('vocabulary model', () => {
    it('a beginner (all probes unknown) gets words in frequency order and almost no probes', () => {
        const probes: Probe[] = [5, 12, 30, 80, 200].map((rank) => ({rank, known: false}));
        const post = posterior(probes);
        const picks = chooseWords(post, range(41, 50_000), 8, {learnCost: 4}, seeded(1));
        expect(picks.map((p) => p.rank)).toEqual(range(41, 48));
        expect(picks.filter((p) => p.probe)).toHaveLength(0);
        expect(summarize(post, [100]).theta.median).toBeLessThan(15);
    });

    it('an advanced learner (known up to ~2000) is moved towards harder words and probed there', () => {
        const probes: Probe[] = [
            ...[50, 120, 300, 600, 900, 1500, 2000, 2500].map((rank) => ({rank, known: true})),
            ...[5000, 8000, 12_000].map((rank) => ({rank, known: false})),
        ];
        const post = posterior(probes);
        const s = summarize(post, [100, 3000, 20_000]);
        expect(s.theta.median).toBeGreaterThan(1500);
        expect(s.theta.median).toBeLessThan(8000);
        const picks = chooseWords(post, range(51, 50_000), 10, {learnCost: 4}, seeded(2));
        // pomiar idzie tam, gdzie model jest niepewny (okolice granicy), a łatwe słowa tylko jako szybkie sprawdzenie
        expect(picks.filter((p) => p.rank > 500).length).toBeGreaterThanOrEqual(5);
        for (const p of picks.filter((x) => x.rank < 200)) expect(p.probe).toBe(true);
        expect(s.curve[0].mean).toBeGreaterThan(0.9);
        expect(s.curve[2].mean).toBeLessThan(0.3);
    });

    it('weak first-review evidence separates a language you forget (45%) from one you retain (80%)', () => {
        const ev = (okRate: number) => Array.from({length: 30}, (_, i) => ({rank: i + 1, ok: i < okRate * 30, ...FIRST_REVIEW, kind: 'first-review' as const}));
        const weak = summarize(posterior(ev(0.45)), [20]).curve[0].mean;
        const strong = summarize(posterior(ev(0.8)), [20]).curve[0].mean;
        expect(weak).toBeLessThan(0.25);
        expect(strong).toBeGreaterThan(0.6);
    });

    const advanced = posterior([
        ...[50, 120, 300, 600, 900, 1500, 2000, 2500].map((rank) => ({rank, known: true})),
        ...[5000, 8000, 12_000].map((rank) => ({rank, known: false})),
    ]);

    it('a word with a failed check comes back to be taught before new checks, and is not asked again', () => {
        const failed = [700, 2203]; // 2203: poza siatką rang i poza 150 najczęstszymi
        const picks = chooseWords(advanced, range(51, 50_000), 6, {learnCost: 4, observed: new Map(failed.map((r) => [r, 0.05])), noProbe: new Set(failed)}, seeded(3));
        expect(picks.slice(0, 2).map((p) => [p.rank, p.probe])).toEqual([[700, false], [2203, false]]);
        expect(picks.slice(2).some((p) => p.probe)).toBe(true);
    });

    it('over many days an advanced learner fills gaps among common words instead of being taught rare ones', () => {
        // zna słowa do rangi 3000 z lukami (co piąte nieznane), dalej nic
        const knows = (r: number) => r <= 3000 && r % 5 !== 0;
        for (const seed of [1, 2, 3]) {
            const rnd = seeded(seed);
            const started = new Set<number>(), failed = new Set<number>(), probes: Probe[] = [], taught: number[] = [];
            for (let day = 0; day < 15; day++) {
                const picks = chooseWords(posterior(probes), range(1, 50_000).filter((r) => !started.has(r)), 10,
                    {learnCost: 4, observed: new Map([...failed].map((r) => [r, 0.05])), noProbe: failed}, rnd);
                for (const {rank, probe} of picks) {
                    if (probe) probes.push({rank, known: knows(rank)});
                    if (probe && !knows(rank)) failed.add(rank);
                    else started.add(rank);
                    if (!probe) taught.push(rank);
                }
            }
            const back = [...failed].filter((r) => started.has(r)).length;
            expect(failed.size).toBeGreaterThan(5);
            expect(back / failed.size).toBeGreaterThan(0.7);
            taught.sort((a, b) => a - b);
            expect(taught[Math.floor(taught.length / 2)]).toBeLessThan(5000);
        }
    });

    it('with no evidence the prior keeps uncertainty wide', () => {
        const s = summarize(posterior([]), [60]);
        expect(s.theta.lo).toBeLessThan(10);
        expect(s.theta.hi).toBeGreaterThan(500);
    });
});
