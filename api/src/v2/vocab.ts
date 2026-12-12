// Model znajomości słownictwa jednego języka: P(znasz słowo o randze r) = 1 / (1 + exp(β · (ln r − ln θ))).
// θ = ranga, przy której znasz słowo z prawdopodobieństwem 50% (estymowany zasób słownictwa), β = stromość krzywej.
// Rozkład a posteriori liczony na siatce z prób (nowe słowo pokazane od razu jako pytanie, bez nauki).
// Wybór nowych słów: losowanie Thompsona (θ*, β*) z rozkładu a posteriori i maksymalizacja
// u(r) = r^−1 · [(1 − p) + p·(1 − p)] — zysk z nauki nieznanego słowa (ważony częstością, prawo Zipfa)
// plus wartość informacji (opłaca się sprawdzić słowa, co do których model jest niepewny).
// Brak sztywnych progów i proporcji: zachowanie wynika z rozkładu (początkujący → kolejność frekwencyjna,
// zaawansowany → słowa w okolicy granicy wiedzy, z okazjonalnym sprawdzeniem łatwiejszych).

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

// Następne rangi do nauki: osobne losowanie parametrów na każde miejsce (różnorodność), wśród rang jeszcze nierozpoczętych.
// `probe` = czy pokazać słowo najpierw jako pytanie — z prawdopodobieństwem P(znasz) przy wylosowanych parametrach.
export function chooseRanks(post: Posterior, candidates: number[], count: number, rnd: () => number = Math.random): {rank: number; probe: boolean; pKnow: number}[] {
    const free = new Set(candidates);
    const out: {rank: number; probe: boolean; pKnow: number}[] = [];
    for (let k = 0; k < count && free.size; k++) {
        const s = sample(post, rnd);
        let best = -1;
        let bestU = -Infinity;
        for (const r of free) {
            const u = utility(r, pKnow(r, s.lnTheta, s.beta));
            if (u > bestU) {
                bestU = u;
                best = r;
            }
        }
        free.delete(best);
        const p = pKnow(best, s.lnTheta, s.beta);
        out.push({rank: best, probe: rnd() < p, pKnow: p});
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
