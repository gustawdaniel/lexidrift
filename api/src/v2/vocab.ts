// Model znajomości słownictwa jednego języka: P(znasz słowo o randze r) = 1 / (1 + exp(β · (ln r − ln θ))).
// θ = ranga, przy której znasz słowo z prawdopodobieństwem 50% (estymowany zasób słownictwa), β = stromość krzywej.
// Rozkład a posteriori liczony na siatce z prób (nowe słowo pokazane od razu jako pytanie, bez nauki).
// Wybór nowych słów (chooseWords): największa oczekiwana wartość nauki, bez sztywnych progów i proporcji — początkujący
// dostaje kolejność frekwencyjną, zaawansowany słowa sprzed granicy wiedzy, sprawdzane jednym pytaniem zamiast nauki.

import {asksUse, bestGain, gainOf} from './knowledge';

// Dowód o znajomości słowa z jawnym modelem pomiaru: P(ok | znał) = a, P(ok | nie znał) = b.
// - quick check (nowe słowo jako pytanie przed nauką): a = 0.95, b = 0.05 — mocny dowód,
// - pierwsza zaplanowana powtórka (≥ 1 dzień po nauce): a = 0.88 (szum ćwiczeń, ε z Memory science), b = 0.5
//   (typowa retencja świeżo nauczonego słowa) — słaby dowód, ale z Twojej prawdziwej historii.
export interface Evidence {
    rank: number;
    ok: boolean;
    a: number;
    b: number;
    kind: 'probe' | 'first-review';
    skill?: 'active'; // sprawdzono użycie, nie samo znaczenie
}
export const PROBE = {a: 0.95, b: 0.05};
export const FIRST_REVIEW = {a: 0.88, b: 0.5};

// zgodność wsteczna: próba jako dowód
export interface Probe {
    rank: number;
    known: boolean;
}
export const probeEvidence = (p: Probe): Evidence => ({rank: p.rank, ok: p.known, ...PROBE, kind: 'probe'});

const LOG_THETA = Array.from({length: 61}, (_, i) => Math.log(1) + (i / 60) * Math.log(50_000)); // ln θ: 0 … ln 50k
const BETAS = [0.4, 0.6, 0.8, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, 3.5, 4, 5];
// prior: ln θ ~ N(ln 60, 1.8²) — szeroki (95%: ~2 … ~2000), β ~ logN(ln 1.5, 0.5²)
const PRIOR_MU = Math.log(60);
const PRIOR_SD = 1.8;

export const pKnow = (rank: number, lnTheta: number, beta: number) => 1 / (1 + Math.exp(beta * (Math.log(rank) - lnTheta)));

export interface Posterior {
    cells: {lnTheta: number; beta: number; w: number; gap?: number}[]; // znormalizowane wagi; gap = o ile (w ln rangi) używanie jest za rozumieniem
    n: number;
}

// Używanie to ta sama krzywa przesunięta w stronę częstszych słów: θ używania = θ rozumienia · exp(−gap), gap ≥ 0,
// więc nigdy nie wychodzi ponad rozumienie. Prior szeroki: wykładniczy, średnio 4 razy mniejszy zasób.
const GAPS = Array.from({length: 15}, (_, i) => i * 0.4);
const PRIOR_GAP = Math.log(4);

// Rozumienie i używanie razem. Krzywa rozumienia pochodzi wyłącznie z jej własnych dowodów: oblane użycie nie mówi, że słowa
// nie rozumiesz, więc sprawdzenia użycia uczą tylko luki. Komórki o znikomej wadze odpadają, bo liczymy to przy każdej sesji.
export function jointPosterior(evidence: Evidence[]): Posterior {
    const use = evidence.filter((e) => e.skill === 'active');
    const cells = posterior(evidence).cells.filter((c) => c.w > 1e-4).flatMap((c) => {
        const weights = GAPS.map((gap) => use.reduce((ll, e) => {
            const q = pKnow(e.rank, c.lnTheta - gap, c.beta);
            const pOk = q * e.a + (1 - q) * e.b;
            return ll + Math.log(e.ok ? pOk : 1 - pOk);
        }, -gap / PRIOR_GAP));
        const max = Math.max(...weights);
        const sum = weights.reduce((t, w) => t + Math.exp(w - max), 0);
        return GAPS.map((gap, k) => ({lnTheta: c.lnTheta, beta: c.beta, gap, w: c.w * Math.exp(weights[k] - max) / sum}));
    });
    const sum = cells.reduce((t, c) => t + c.w, 0);
    return {cells: cells.map((c) => ({...c, w: c.w / sum})), n: evidence.length};
}

// Samo używanie jako zwykła krzywa, np. do wykresu
export const useCurve = (joint: Posterior): Posterior => ({n: joint.n, cells: joint.cells.map((c) => ({lnTheta: Math.max(0, c.lnTheta - (c.gap ?? 0)), beta: c.beta, w: c.w}))});

export function posterior(input: (Evidence | Probe)[]): Posterior {
    const evidence = input.map((e) => ('a' in e ? e : probeEvidence(e))).filter((e) => e.skill !== 'active');
    const cells: Posterior['cells'] = [];
    let max = -Infinity;
    for (const lnTheta of LOG_THETA) {
        for (const beta of BETAS) {
            let ll = -((lnTheta - PRIOR_MU) ** 2) / (2 * PRIOR_SD ** 2) - (Math.log(beta / 1.5) ** 2) / (2 * 0.5 ** 2);
            for (const e of evidence) {
                const q = pKnow(e.rank, lnTheta, beta);
                const pOk = q * e.a + (1 - q) * e.b;
                ll += Math.log(Math.min(1 - 1e-9, Math.max(1e-9, e.ok ? pOk : 1 - pOk)));
            }
            cells.push({lnTheta, beta, w: ll});
            if (ll > max) max = ll;
        }
    }
    let sum = 0;
    for (const c of cells) {
        c.w = Math.exp(c.w - max);
        sum += c.w;
    }
    for (const c of cells) c.w /= sum;
    return {cells, n: evidence.length};
}

export function sample(post: Posterior, rnd: () => number = Math.random): {lnTheta: number; beta: number} {
    let u = rnd();
    for (const c of post.cells) {
        u -= c.w;
        if (u <= 0) return c;
    }
    return post.cells[post.cells.length - 1];
}

// ---- wybór słów: największa oczekiwana wartość nauki ----
// Wartość słowa o randze r: zysk / r, gdzie zysk z samego rozumienia to 1 − P(znasz) (zysk z używania: knowledge.ts) — szansa, że go nie znasz × jego częstość (prawo Zipfa).
// Bierzemy słowa o największej wartości. Gdy spora szansa, że słowo znasz, najpierw pytamy (quick check); oblane
// sprawdzenie podnosi wartość słowa (P(znasz) ≈ 0.05), więc wraca do nauki przed kolejnymi, mniej pewnymi.
// Osobnej premii za "informację" nie ma: sprawdzenia i tak wypadają tam, gdzie model jest niepewny, a premia
// (Information-Directed Sampling, do 2026-12-23) ciągnęła do rang 10–40 tys. i prawie nigdy nie wracała do oblanych słów.

export interface Pick {
    rank: number;
    probe: boolean;
    skill?: 'active'; // sprawdzamy, czy umiesz użyć słowa, które pewnie rozumiesz
    pKnow: number; // średnia a posteriori
}

export function chooseWords(post: Posterior, candidates: number[], count: number, opts: {
    learnCost?: number; // ile odpowiedzi kosztuje nauka nowego słowa (z historii); pytanie kosztuje 1
    observed?: Map<number, number>; // ranga → P(znasz) z obserwacji (np. oblane sprawdzenie ≈ 0.05)
    noProbe?: Set<number>; // rangi już sprawdzone — drugi raz nic nowego nie powiedzą
    useWeight?: (rank: number) => number; // ile warte jest używanie wobec rozumienia (knowledge.ts); brak = liczy się samo rozumienie
    observedUse?: Map<number, number>; // ranga → P(umiesz użyć) z oblanego sprawdzenia użycia
} = {}, rnd: () => number = Math.random): Pick[] {
    const learnCost = opts.learnCost ?? 4;
    const free = [...new Set(candidates)].sort((a, b) => a - b);
    if (!free.length) return [];
    // kandydaci: najczęstsze nierozpoczęte + rangi rozłożone logarytmicznie + wszystkie oblane sprawdzenia
    const pool = new Set(free.slice(0, 150));
    for (const r of free) if (opts.observed?.has(r) || opts.observedUse?.has(r)) pool.add(r);
    for (let k = 0; k < 90; k++) {
        const target = Math.exp((k / 89) * Math.log(50_000));
        let lo = 0, hi = free.length - 1;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (free[mid] < target) lo = mid + 1; else hi = mid;
        }
        pool.add(free[lo]);
    }
    const ranks = [...pool];
    const cells = post.cells.filter((c) => c.w > (post.cells[0]?.gap === undefined ? 1e-7 : 1e-4));
    const w = cells.map((c) => c.w);
    const P = cells.map((c) => ranks.map((r) => opts.observed?.get(r) ?? pKnow(r, c.lnTheta, c.beta)));
    const weight = ranks.map((r) => opts.useWeight?.(r) ?? 0);
    const U = weight.some(Boolean) ? cells.map((c, i) => ranks.map((r, j) => Math.min(P[i][j], opts.observedUse?.get(r) ?? pKnow(r, c.lnTheta - (c.gap ?? 0), c.beta)))) : P;
    const out: Pick[] = [];
    const taken = new Set<number>();
    while (out.length < count && taken.size < ranks.length) {
        let bi = -1, bestValue = -Infinity, bP = 0, bU = 0;
        for (let i = 0; i < ranks.length; i++) {
            if (taken.has(i)) continue;
            let p = 0, use = 0;
            for (let c = 0; c < cells.length; c++) {
                p += w[c] * P[c][i];
                use += w[c] * U[c][i];
            }
            const value = bestGain(gainOf(p, use, weight[i])) / ranks[i];
            if (value > bestValue) [bestValue, bi, bP, bU] = [value, i, p, use];
        }
        if (bi < 0) break;
        taken.add(bi);
        // pytanie przed nauką opłaca się, gdy oczekiwana oszczędność nauki przewyższa koszt pytania
        const blocked = opts.observed?.has(ranks[bi]) || opts.noProbe?.has(ranks[bi]);
        const active = asksUse(gainOf(bP, bU, weight[bi]));
        const probe = !blocked && (active ? bU : bP) * learnCost > 1;
        out.push({rank: ranks[bi], probe, pKnow: active ? bU : bP, ...(probe && active ? {skill: 'active' as const} : {})});
        // "fantasy update": wynik losowany z rozkładu predykcyjnego, żeby kolejne wybory w tej porcji nie mierzyły tego samego
        if (probe) {
            const Q = active ? U : P;
            const pyOf = (c: number) => Q[c][bi] * PROBE.a + (1 - Q[c][bi]) * PROBE.b;
            const y = rnd() < w.reduce((sum, wc, c) => sum + wc * pyOf(c), 0);
            let total = 0;
            for (let c = 0; c < cells.length; c++) {
                w[c] *= y ? pyOf(c) : 1 - pyOf(c);
                total += w[c];
            }
            for (let c = 0; c < cells.length; c++) w[c] /= total;
        }
    }
    return out;
}

// ---- które sprawdzenie najwięcej powie o tym, ile znasz ----

const entropy = (p: number) => (p <= 0 || p >= 1 ? 0 : -p * Math.log(p) - (1 - p) * Math.log(1 - p));

// Ile (w natach) odpowiedź na pytanie o słowo danej rangi zmniejszy niewiedzę modelu, od najlepszego pytania.
// Sprawdzenie użycia uczy tylko luki (jointPosterior), więc jego wartość liczymy przy ustalonej krzywej rozumienia.
export function informativeChecks(post: Posterior, ranks: number[], asksUseAt: (rank: number) => boolean): {rank: number; skill?: 'active'; info: number}[] {
    const groups = new Map<string, Posterior['cells']>();
    for (const c of post.cells) {
        if (c.w < 1e-6) continue;
        const key = `${c.lnTheta}:${c.beta}`;
        const group = groups.get(key);
        if (group) group.push(c); else groups.set(key, [c]);
    }
    const chance = (q: number) => q * PROBE.a + (1 - q) * PROBE.b;
    return ranks.flatMap((rank) => {
        let all = 0, mean = 0, noise = 0, use = 0;
        for (const group of groups.values()) {
            const w = group.reduce((s, c) => s + c.w, 0);
            const p = chance(pKnow(rank, group[0].lnTheta, group[0].beta));
            all += w; mean += w * p; noise += w * entropy(p);
            let useMean = 0, useNoise = 0;
            for (const c of group) {
                const u = chance(pKnow(rank, c.lnTheta - (c.gap ?? 0), c.beta));
                useMean += c.w * u; useNoise += c.w * entropy(u);
            }
            use += w * entropy(useMean / w) - useNoise;
        }
        const out: {rank: number; skill?: 'active'; info: number}[] = [{rank, info: entropy(mean / all) - noise / all}];
        if (asksUseAt(rank)) out.push({rank, skill: 'active', info: use / all});
        return out;
    }).sort((a, b) => b.info - a.info);
}

// Podsumowanie do wykresu: mediana i 90% przedział θ, krzywa P(znasz | r) z pasmem 10–90%.
export function summarize(post: Posterior, ranks: number[], started?: Set<number>) {
    const byTheta = new Map<number, number>();
    for (const c of post.cells) byTheta.set(c.lnTheta, (byTheta.get(c.lnTheta) ?? 0) + c.w);
    const thetaQ = (q: number) => {
        let acc = 0;
        for (const lt of LOG_THETA) {
            acc += byTheta.get(lt) ?? 0;
            if (acc >= q) return Math.exp(lt);
        }
        return Math.exp(LOG_THETA[LOG_THETA.length - 1]);
    };
    const curve = ranks.map((r) => {
        const pts = post.cells.map((c) => ({p: pKnow(r, c.lnTheta, c.beta), w: c.w})).sort((a, b) => a.p - b.p);
        const q = (x: number) => {
            let acc = 0;
            for (const pt of pts) {
                acc += pt.w;
                if (acc >= x) return pt.p;
            }
            return pts[pts.length - 1].p;
        };
        return {rank: r, mean: pts.reduce((s, pt) => s + pt.p * pt.w, 0), lo: q(0.1), hi: q(0.9)};
    });
    // słowa nierozpoczęte (bez obserwacji): oczekiwana liczba znanych = Σ P(znasz | r), z przedziałem 5–95%
    const isStarted = (r: number) => started?.has(r) ?? false;
    const perCell = post.cells.map((c) => {
        let k = 0;
        for (let r = 1; r <= 50_000; r += r < 1000 ? 1 : r < 10_000 ? 10 : 100) {
            const step = r < 1000 ? 1 : r < 10_000 ? 10 : 100;
            if (step === 1 && isStarted(r)) continue;
            k += pKnow(r, c.lnTheta, c.beta) * step;
        }
        return {k, w: c.w};
    }).sort((a, b) => a.k - b.k);
    const kq = (q: number) => {
        let acc = 0;
        for (const x of perCell) {
            acc += x.w;
            if (acc >= q) return x.k;
        }
        return perCell[perCell.length - 1].k;
    };
    const unseen = {mean: perCell.reduce((s, x) => s + x.k * x.w, 0), lo: kq(0.05), hi: kq(0.95)};
    return {theta: {median: thetaQ(0.5), lo: thetaQ(0.05), hi: thetaQ(0.95)}, curve, unseen, n: post.n};
}
