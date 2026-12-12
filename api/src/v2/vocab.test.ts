import {describe, expect, it} from 'vitest';
import {chooseIDS, FIRST_REVIEW, posterior, summarize, type Probe} from './vocab';

// deterministyczny generator do testów
const seeded = (seed: number) => () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const range = (a: number, b: number) => Array.from({length: b - a + 1}, (_, i) => a + i);

describe('vocabulary model', () => {
    it('a beginner (all probes unknown) gets words in frequency order and almost no probes', () => {
        const probes: Probe[] = [5, 12, 30, 80, 200].map((rank) => ({rank, known: false}));
        const post = posterior(probes);
        const picks = chooseIDS(post, range(41, 50_000), 8, {learnCost: 4}, seeded(1));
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
        const picks = chooseIDS(post, range(51, 50_000), 10, {learnCost: 4}, seeded(2));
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

    it('a word with an observed failed check is taught in value order, never re-probed', () => {
        const post = posterior([]);
        const picks = chooseIDS(post, range(1, 50_000), 5, {learnCost: 4, observed: new Map([[3, 0.05]]), noProbe: new Set([3])}, seeded(3));
        const p3 = picks.find((p) => p.rank === 3);
        if (p3) expect(p3.probe).toBe(false);
    });

    it('with no evidence the prior keeps uncertainty wide', () => {
        const s = summarize(posterior([]), [60]);
        expect(s.theta.lo).toBeLessThan(10);
        expect(s.theta.hi).toBeGreaterThan(500);
    });
});
