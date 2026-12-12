// Model znajomości słownictwa jednego języka: P(znasz słowo o randze r) = 1 / (1 + exp(β · (ln r − ln θ))).
// θ = ranga, przy której znasz słowo z prawdopodobieństwem 50% (estymowany zasób słownictwa), β = stromość krzywej.
// Rozkład a posteriori liczony na siatce z prób (nowe słowo pokazane od razu jako pytanie, bez nauki).
// Wybór nowych słów: Information-Directed Sampling (chooseIDS) — jeden strumień, który jednocześnie uczy
// i mierzy; bez sztywnych progów i proporcji (początkujący → kolejność frekwencyjna, zaawansowany → pomiar
// i nauka w okolicy granicy wiedzy, łatwe słowa sprawdzane jednym pytaniem zamiast pełnej nauki).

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
    cells: {lnTheta: number; beta: number; w: number}[]; // znormalizowane wagi
    n: number;
}

export function posterior(input: (Evidence | Probe)[]): Posterior {
    const evidence = input.map((e) => ('a' in e ? e : probeEvidence(e)));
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

export const utility = (rank: number, p: number) => ((1 - p) + p * (1 - p)) / rank;

// ---- wybór słów: Information-Directed Sampling (Russo i Van Roy) ----
// Akcja = pokazanie słowa o randze r. Wartość nauki przy parametrach θ: v_θ(r) = (1 − p_θ(r)) / r
// (szansa, że słowa nie znasz × jego częstość — prawo Zipfa). Oczekiwana strata wyboru r:
// Δ(r) = E_θ[max_r' v_θ(r') − v_θ(r)] — dodatnia nawet dla "najlepszego" słowa, dopóki model jest niepewny.
// Zysk informacji g(r) = I(Y_r; θ) — ile odpowiedź na pytanie o r zmniejszy niepewność (entropia na siatce).
// Wybór: argmin Δ(r)² / g(r). Niepewny model → więcej pomiaru; pewny → prawie sama nauka.
// Słowa z obserwacją (oblane sprawdzenie) mają P(znasz) z tej obserwacji, nie z krzywej.

const H2 = (x: number) => (x <= 0 || x >= 1 ? 0 : -x * Math.log(x) - (1 - x) * Math.log(1 - x));

export interface Pick {
    rank: number;
    probe: boolean;
    pKnow: number; // średnia a posteriori
    regret: number;
    info: number;
}

export function chooseIDS(post: Posterior, candidates: number[], count: number, opts: {
    learnCost?: number; // ile odpowiedzi kosztuje nauka nowego słowa (z historii); pytanie kosztuje 1
    observed?: Map<number, number>; // ranga → P(znasz) z obserwacji (np. oblane sprawdzenie ≈ 0.05)
    noProbe?: Set<number>; // rangi już sprawdzone — drugi raz nic nowego nie powiedzą
} = {}, rnd: () => number = Math.random): Pick[] {
    const learnCost = opts.learnCost ?? 4;
    const free = [...new Set(candidates)].sort((a, b) => a - b);
    if (!free.length) return [];
    // kandydaci: najczęstsze nierozpoczęte (tam jest wartość) + rangi rozłożone logarytmicznie (tam jest informacja)
    const pool = new Set(free.slice(0, 150));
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
    const cells = post.cells.filter((c) => c.w > 1e-7);
    // P[c][i] = P(znasz r_i | θ_c); v = wartość nauki; best[c] = najlepsza wartość przy θ_c (nie zależy od wag)
    const P = cells.map((c) => ranks.map((r) => opts.observed?.get(r) ?? pKnow(r, c.lnTheta, c.beta)));
    const V = P.map((row) => row.map((q, i) => (1 - q) / ranks[i]));
    const best = V.map((row) => Math.max(...row));
    const blocked = ranks.map((r) => Boolean(opts.observed?.has(r) || opts.noProbe?.has(r)));
    const w = cells.map((c) => c.w);
    const out: Pick[] = [];
    const taken = new Set<number>();
    for (let k = 0; k < count && taken.size < ranks.length; k++) {
        let bi = -1, bestScore = Infinity, bRegret = 0, bInfo = 0, bP = 0;
        for (let i = 0; i < ranks.length; i++) {
            if (taken.has(i)) continue;
            let regret = 0, pMean = 0, p1 = 0, condH = 0;
            for (let c = 0; c < cells.length; c++) {
                const q = P[c][i];
                regret += w[c] * (best[c] - V[c][i]);
                pMean += w[c] * q;
                const py = q * PROBE.a + (1 - q) * PROBE.b;
                p1 += w[c] * py;
                condH += w[c] * H2(py);
            }
            const info = blocked[i] ? 0 : Math.max(0, H2(p1) - condH);
            // bez informacji (g≈0) zostaje czysta eksploatacja: najmniejsza strata
            const score = info > 1e-9 ? (regret * regret) / info : regret * 1e9;
            if (score < bestScore) [bestScore, bi, bRegret, bInfo, bP] = [score, i, regret, info, pMean];
        }
        if (bi < 0) break;
        taken.add(bi);
        // pytanie przed nauką opłaca się, gdy oczekiwana oszczędność nauki przewyższa koszt pytania
        const probe = !blocked[bi] && bP * learnCost > 1;
        out.push({rank: ranks[bi], probe, pKnow: bP, regret: bRegret, info: bInfo});
        // "fantasy update": wynik losowany z rozkładu predykcyjnego, żeby kolejne wybory w tej porcji nie mierzyły tego samego
        if (probe) {
            const pyOf = (c: number) => P[c][bi] * PROBE.a + (1 - P[c][bi]) * PROBE.b;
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
