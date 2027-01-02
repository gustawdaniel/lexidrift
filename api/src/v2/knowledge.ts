// Ile języka umiesz = Σ częstość słowa × szansa, że je znasz, osobno dla rozumienia i używania.
// Stąd bierze się wybór: o co pytać przy słowie, które słowo najpierw i które nowe słowo sprawdzić.
import {fitted} from './dual';
import {type Posterior, pKnow} from './vocab';

// Suwak ucznia: 0 = liczy się tylko rozumienie, 1 = tylko używanie
export const BALANCE_DEFAULT = 0.5;
export const BALANCE_MIN = 0.05;
export const BALANCE_MAX = 0.95;
// Waga używania na środku suwaka: przy niej pytania dzieliły się 2.01.2027 tak jak przy dawnym progu 80% (55% o znaczenie, wszystkie języki razem)
export const CENTER = 0.35;
export const useWeight = (balance = BALANCE_DEFAULT) => CENTER * balance / (1 - balance);

export interface Gain {meaning: number; use: number}

// Zysk z pytania o znaczenie i z pytania o użycie. Rozumienie nigdy nie jest mniejsze niż używanie.
// Użycia da się uczyć tylko w takim stopniu, w jakim słowo jest rozumiane; takie pytanie ćwiczy też znaczenie (macierz `fitted`).
export function gainOf(passive: number, active: number, weight: number): Gain {
    const understood = Math.max(passive, active);
    const carried = active * fitted.produce + (1 - active) * fitted.missProduction;
    const missing = 1 - understood;
    return {meaning: missing, use: weight > 0 ? weight * understood * (1 - active) + carried * missing : 0};
}
export const asksUse = (g: Gain) => g.use > g.meaning;
export const bestGain = (g: Gain) => Math.max(g.meaning, g.use);

// ---- jaką część zwykłego tekstu znasz ----

export interface Share {mean: number; lo: number; hi: number}
export interface Coverage {passive: Share; active: Share}
export interface KnownWord {passive?: number; active?: number} // pominięte = nie wiadomo, mówi o tym krzywa

// Słowa sprawdzone liczymy z ich pamięci, resztę z krzywej. Rangi spoza nauki łączymy w wąskie kubełki, bo krzywa jest gładka.
export function coverage(post: Posterior, list: {word: string; rank: number; count: number}[], known: Map<string, KnownWord>): Coverage {
    const total = list.reduce((s, w) => s + (w.count || 0), 0) || 1;
    const base = {passive: 0, active: 0};
    const bins = new Map<string, {rank: number; passive: number; active: number; n: number; cap: number}>();
    for (const w of list) {
        const share = (w.count || 0) / total;
        const k = known.get(w.word);
        if (k?.passive !== undefined) base.passive += share * Math.max(k.passive, k.active ?? 0);
        if (k?.active !== undefined) base.active += share * k.active;
        if (k?.passive !== undefined && k.active !== undefined) continue;
        const cap = k?.passive ?? 1; // używanie nie większe niż rozumienie tego słowa
        const key = cap < 1 ? w.word : String(Math.round(Math.log(w.rank) * 12));
        const bin = bins.get(key) ?? {rank: 0, passive: 0, active: 0, n: 0, cap};
        bin.rank += Math.log(w.rank);
        bin.n++;
        if (k?.passive === undefined) bin.passive += share;
        if (k?.active === undefined) bin.active += share;
        bins.set(key, bin);
    }
    const rows = [...bins.values()].map((b) => ({...b, rank: Math.exp(b.rank / b.n)}));
    const cells = post.cells.filter((c) => c.w > 1e-6).map((c) => {
        let passive = base.passive, active = base.active;
        for (const b of rows) {
            if (b.passive) passive += b.passive * pKnow(b.rank, c.lnTheta, c.beta);
            if (b.active) active += b.active * Math.min(b.cap, pKnow(b.rank, c.lnTheta - (c.gap ?? 0), c.beta));
        }
        return {passive, active: Math.min(active, passive), w: c.w};
    });
    const weight = cells.reduce((s, c) => s + c.w, 0);
    const share = (skill: 'passive' | 'active'): Share => {
        const sorted = [...cells].sort((a, b) => a[skill] - b[skill]);
        const q = (x: number) => {
            let acc = 0;
            for (const c of sorted) if ((acc += c.w / weight) >= x) return c[skill];
            return sorted[sorted.length - 1][skill];
        };
        return {mean: cells.reduce((s, c) => s + c[skill] * c.w, 0) / weight, lo: q(0.05), hi: q(0.95)};
    };
    return {passive: share('passive'), active: share('active')};
}

// ---- ile słów znasz i które ----

const KNOWN_BANDS = [[1, 500], [501, 1000], [1001, 2000], [2001, 5000], [5001, 10_000], [10_001, 50_000]];
const KNOWN_TOP = 5000; // tyle słów pokazuje mapa

// Liczba słów (form z listy frekwencyjnej) = Σ szans, razem i w pasmach. tested = słowa z własnym dowodem, sure = ile z sumy pochodzi od nich; reszta to krzywa.
export function knownWords(post: Posterior, list: {word: string; rank: number}[], known: Map<string, KnownWord>) {
    const count = (words: typeof list) => {
        const c = coverage(post, words.map((w) => ({...w, count: 1})), known);
        const scale = (s: Share): Share => ({mean: s.mean * words.length, lo: s.lo * words.length, hi: s.hi * words.length});
        return {passive: scale(c.passive), active: scale(c.active)};
    };
    const bands = KNOWN_BANDS.map(([from, to]) => {
        const words = list.filter((w) => w.rank >= from && w.rank <= to);
        const seen = words.map((w) => known.get(w.word));
        const sure = {passive: seen.reduce((s, k) => s + (k?.passive === undefined ? 0 : Math.max(k.passive, k.active ?? 0)), 0), active: seen.reduce((s, k) => s + (k?.active ?? 0), 0)};
        return {from, to, total: words.length, ...count(words), sure, tested: {meaning: seen.filter((k) => k?.passive !== undefined).length, use: seen.filter((k) => k?.active !== undefined).length}};
    }).filter((b) => b.total);
    const cells = post.cells.filter((c) => c.w > 1e-6);
    const weight = cells.reduce((s, c) => s + c.w, 0);
    const curve = new Map<number, [number, number]>();
    const at = (rank: number) => {
        const key = Math.round(Math.log(rank) * 12);
        if (!curve.has(key)) {
            let p = 0, a = 0;
            for (const c of cells) {
                p += c.w * pKnow(Math.exp(key / 12), c.lnTheta, c.beta);
                a += c.w * pKnow(Math.exp(key / 12), c.lnTheta - (c.gap ?? 0), c.beta);
            }
            curve.set(key, [p / weight, a / weight]);
        }
        return curve.get(key)!;
    };
    const round = (x: number) => Math.round(x * 100) / 100;
    // [ranga, rozumiesz, użyjesz, sprawdzone: 0 nic, 1 znaczenie, 2 także użycie]
    const words = list.filter((w) => w.rank <= KNOWN_TOP).map((w): [number, number, number, number] => {
        const k = known.get(w.word);
        const [p, a] = at(w.rank);
        const passive = Math.max(k?.passive ?? p, k?.active ?? 0);
        return [w.rank, round(passive), round(k?.active ?? Math.min(passive, a)), k?.active !== undefined ? 2 : k?.passive !== undefined ? 1 : 0];
    });
    return {total: list.length, ...count(list), bands, words};
}
