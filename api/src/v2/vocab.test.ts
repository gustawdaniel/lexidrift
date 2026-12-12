import {describe, expect, it} from 'vitest';
import {chooseRanks, posterior, summarize, type Probe} from './vocab';

// deterministyczny generator do testów
const seeded = (seed: number) => () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const range = (a: number, b: number) => Array.from({length: b - a + 1}, (_, i) => a + i);

describe('vocabulary model', () => {
    it('a beginner (all probes unknown) gets words in frequency order and almost no probes', () => {
        const probes: Probe[] = [5, 12, 30, 80, 200].map((rank) => ({rank, known: false}));
        const post = posterior(probes);
        const picks = chooseRanks(post, range(41, 50_000), 8, seeded(1));
        expect(Math.max(...picks.map((p) => p.rank))).toBeLessThan(80);
        expect(picks.filter((p) => p.probe).length).toBeLessThanOrEqual(1);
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
        const picks = chooseRanks(post, range(51, 50_000), 10, seeded(2));
        // część miejsc idzie na granicę wiedzy, a łatwe słowa trafiają tylko jako szybkie próby (nie nauka)
        expect(picks.filter((p) => p.rank > 500).length).toBeGreaterThanOrEqual(4);
        for (const p of picks.filter((x) => x.rank < 200)) expect(p.pKnow).toBeGreaterThan(0.5);
        expect(s.curve[0].mean).toBeGreaterThan(0.9);
        expect(s.curve[2].mean).toBeLessThan(0.3);
    });

    it('with no evidence the prior keeps uncertainty wide', () => {
        const s = summarize(posterior([]), [60]);
        expect(s.theta.lo).toBeLessThan(10);
        expect(s.theta.hi).toBeGreaterThan(500);
    });
});
