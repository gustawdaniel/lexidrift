// Cele pamiętania ustawiane przez ucznia i kalibracja FSRS na jego odpowiedziach.
// FSRS liczy stabilność i trudność jak dotąd. Tu poprawiamy tylko jego prognozę ("80%" bywa naprawdę 50%)
// i z poprawionej prognozy wyznaczamy termin dla celu, który uczeń wybrał. Bez celu termin zostaje taki jak z FSRS.
import type {Db, ObjectId} from 'mongodb';
import type {Grade} from 'ts-fsrs';
import {shared, trials, type Trial} from './calibration';
import {dualVersion, fitted, probability, step, type Pair} from './dual';
import {type CardDoc, type Goal, goalOf, RETENTION, recallAfter} from './srs';

export type Skill = 'active' | 'passive';
export type Targets = Partial<Record<string, Partial<Record<Skill, number | null>>>>;
export const TARGET_MIN = 0.4;
export const TARGET_MAX = 0.95;
export const skillOf = (goal: Goal): Skill => (goal === 'use' ? 'active' : 'passive');

const DAY = 86_400_000;
const R_MIN = 0.02;
const R_MAX = 0.995;
const LOW_MIN = 0.5;
const LOW_MAX = 0.8;
const logit = (p: number) => Math.log(p / (1 - p));
const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));
const clampR = (r: number) => Math.min(R_MAX, Math.max(R_MIN, r));

// logit(prawdziwa szansa) = offset + offset języka + slope · logit(szansa wg FSRS)
// low = najniższa szansa wg FSRS, przy której mamy jeszcze odpowiedzi. Niżej model by zgadywał (przerwy na lata), więc cele tam nie sięgają.
export interface Curve {offset: number; slope: number; langs: Record<string, number>; n: number; low: number}
export type Calibration = Record<Skill, Curve>;
export const identity = (): Calibration => ({active: {offset: 0, slope: 1, langs: {}, n: 0, low: LOW_MIN}, passive: {offset: 0, slope: 1, langs: {}, n: 0, low: LOW_MIN}});

const offsetOf = (c: Curve, lang: string) => c.offset + (c.langs[lang] ?? 0);
export const realChance = (c: Curve, lang: string, r: number) => sigmoid(offsetOf(c, lang) + c.slope * logit(clampR(r)));
export const fsrsChance = (c: Curve, lang: string, target: number) => Math.max(c.low, clampR(sigmoid((logit(target) - offsetOf(c, lang)) / c.slope)));

export interface Sample {skill: Skill; lang: string; r: number; ok: boolean}

// Regresja logistyczna z karą: przy małej liczbie odpowiedzi zostajemy blisko zwykłego FSRS (offset 0, slope 1).
const PENALTY = {offset: 1, slope: 4, lang: 2};
const MIN_SLOPE = 0.1; // krzywa musi rosnąć, inaczej celu nie da się przeliczyć na termin
export function fitCurve(samples: Sample[]): Curve {
    const langs = [...new Set(samples.map((s) => s.lang))].sort();
    const size = 2 + langs.length;
    const penalty = [PENALTY.offset, PENALTY.slope, ...langs.map(() => PENALTY.lang)];
    const prior = [0, 1, ...langs.map(() => 0)];
    const beta = [...prior];
    const rows = samples.map((s) => ({x: [1, logit(clampR(s.r)), ...langs.map((l) => Number(l === s.lang))], y: Number(s.ok)}));
    for (let iteration = 0; iteration < 50; iteration++) {
        const gradient = beta.map((b, i) => penalty[i] * (b - prior[i]));
        const hessian = penalty.map((p, i) => penalty.map((_, j) => (i === j ? p : 0)));
        for (const {x, y} of rows) {
            const p = sigmoid(x.reduce((sum, v, i) => sum + v * beta[i], 0));
            for (let i = 0; i < size; i++) {
                gradient[i] += (p - y) * x[i];
                for (let j = 0; j < size; j++) hessian[i][j] += p * (1 - p) * x[i] * x[j];
            }
        }
        const move = solve(hessian, gradient);
        move.forEach((d, i) => (beta[i] -= Math.max(-2, Math.min(2, d))));
        if (Math.max(...move.map(Math.abs)) < 1e-7) break;
    }
    const seen = samples.map((s) => s.r).sort((a, b) => a - b);
    const low = Math.min(LOW_MAX, Math.max(LOW_MIN, seen[Math.floor(seen.length * 0.05)] ?? LOW_MIN));
    return {low, offset: beta[0], slope: Math.max(MIN_SLOPE, beta[1]), langs: Object.fromEntries(langs.map((l, i) => [l, beta[2 + i]])), n: samples.length};
}

// Eliminacja Gaussa; macierz jest dodatnio określona dzięki karze
function solve(a: number[][], b: number[]): number[] {
    const m = a.map((row, i) => [...row, b[i]]);
    for (let i = 0; i < m.length; i++) {
        for (let k = i + 1; k < m.length; k++) {
            const f = m[k][i] / m[i][i];
            for (let j = i; j <= m.length; j++) m[k][j] -= f * m[i][j];
        }
    }
    const x = Array<number>(m.length).fill(0);
    for (let i = m.length - 1; i >= 0; i--) x[i] = (m[i][m.length] - m[i].slice(i + 1, m.length).reduce((s, v, j) => s + v * x[i + 1 + j], 0)) / m[i][i];
    return x;
}

export const fitCalibration = (samples: Sample[]): Calibration => ({
    active: fitCurve(samples.filter((s) => s.skill === 'active')), passive: fitCurve(samples.filter((s) => s.skill === 'passive')),
});

// Historia odtworzona od początku: co FSRS przewidywał przed każdą uczciwą próbą i co się stało
export function samplesOf(rows: Trial[], dual: boolean): (Sample & {at: Date})[] {
    const pairs = new Map<string, Pair>();
    return trials(rows).flatMap(({r, id, test, skill, success}) => {
        const pair = pairs.get(id) ?? {};
        const p = test ? probability(pair[skill], r.reviewedAt) : null;
        if (r.committed && r.rating) pairs.set(id, step(pair, r.mode, r.rating as Grade, r.reviewedAt, 'use', dual ? fitted : shared));
        return p === null ? [] : [{skill, lang: r.lang, r: p, ok: Boolean(success), at: r.reviewedAt}];
    });
}

// Uczciwe porównanie: obie prognozy zapisane przed odpowiedzią. Średni błąd logarytmiczny, mniej = lepiej.
export interface Check {n: number; fsrs: number; calibrated: number}
export function compare(rows: (Trial & {calibrated?: Partial<Record<Skill, number | null>>; retrievabilityBefore?: number | null})[]): Check {
    const loss = (p: number, ok: boolean) => -Math.log(Math.max(1e-4, ok ? p : 1 - p));
    const out = {n: 0, fsrs: 0, calibrated: 0};
    for (const {r, test, skill, success} of trials(rows)) {
        const ours = (r as (typeof rows)[number]).calibrated?.[skill];
        const fsrs = (r as (typeof rows)[number]).retrievabilityBefore;
        if (!test || ours == null || fsrs == null) continue;
        out.n++;
        out.fsrs += loss(fsrs, Boolean(success));
        out.calibrated += loss(ours, Boolean(success));
    }
    return out.n ? {n: out.n, fsrs: out.fsrs / out.n, calibrated: out.calibrated / out.n} : out;
}

const VERSION = 'logit-lang-v1';
interface CalibrationDoc {_id: ObjectId; version: string; dual: boolean; calibration: Calibration; check: Check; updatedAt: Date}

async function refresh(db: Db, userId: ObjectId, dual: boolean) {
    const rows = await db.collection<Trial>('srs_reviews').find({userId, event: {$in: ['answer', null]}} as object, {projection: {
        definitionId: 1, lang: 1, mode: 1, reviewedAt: 1, correct: 1, rating: 1, committed: 1, hintLevel: 1, practice: 1, clientEventId: 1, calibrated: 1, retrievabilityBefore: 1,
    }}).sort({reviewedAt: 1, _id: 1}).toArray();
    const doc = {version: VERSION, dual, calibration: fitCalibration(samplesOf(rows, dual)), check: compare(rows), updatedAt: new Date()};
    await db.collection<CalibrationDoc>('srs_calibration').updateOne({_id: userId}, {$set: doc}, {upsert: true});
    return doc;
}

// Raz na dobę uczy się na nowych odpowiedziach. Nieświeżą wersję oddajemy od razu, a nowa powstaje w tle.
const refreshing = new Map<string, Promise<unknown>>();
export async function calibrationFor(db: Db, userId: ObjectId, memoryModel?: string): Promise<{calibration: Calibration; check: Check}> {
    const dual = memoryModel === dualVersion;
    const saved = await db.collection<CalibrationDoc>('srs_calibration').findOne({_id: userId});
    if (!saved || saved.version !== VERSION || saved.dual !== dual) return refresh(db, userId, dual);
    const key = String(userId);
    if (Date.now() - +saved.updatedAt > DAY && !refreshing.has(key)) {
        refreshing.set(key, refresh(db, userId, dual).catch((e) => console.error('SRS calibration failed', (e as Error).name)).finally(() => refreshing.delete(key)));
    }
    return saved;
}

// ---- termin dla celu ----

// Po ilu stabilnościach szansa wg FSRS spada do r (krzywa zależy tylko od ilorazu czas/stabilność)
const spans = new Map<number, number>();
function spanFor(r: number): number {
    const key = Math.round(r * 1e4) / 1e4;
    let span = spans.get(key);
    if (span === undefined) {
        let lo = Math.log(1e-6), hi = Math.log(1e9);
        for (let i = 0; i < 60; i++) {
            const mid = (lo + hi) / 2;
            if (recallAfter(1, Math.exp(mid)) > key) lo = mid;
            else hi = mid;
        }
        span = Math.exp(lo);
        spans.set(key, span);
    }
    return span;
}

const MAX_DAYS = 365 * 3;
const intervalDays = (stability: number, r: number) => Math.min(MAX_DAYS, Math.max(1, Math.round(stability * spanFor(r))));

// Stały rozrzut ±5% na słowo: karty z jednego dnia nie wracają całą grupą, a podgląd terminu zgadza się z zapisem
function spread(days: number, id: string): number {
    if (days < 3) return days;
    const seed = [...id].reduce((h, ch) => (Math.imul(h, 31) + ch.charCodeAt(0)) >>> 0, 7) / 2 ** 32;
    return Math.min(MAX_DAYS, Math.round(days * (0.95 + 0.1 * seed)));
}

export interface Plan {targets: Targets; calibration: Calibration}
export function requiredChance(plan: Plan | null, lang: string, goal: Goal): number {
    const skill = skillOf(goal);
    const target = plan?.targets[lang]?.[skill];
    return target ? fsrsChance(plan!.calibration[skill], lang, target) : RETENTION[goal];
}

type Scheduled = Pick<CardDoc, 'lang' | 'rank' | 'stability' | 'dual'> & {last_review?: Date; definitionId: ObjectId};

// Słowo "do używania" po ćwiczeniu samego znaczenia wraca jak dotąd: cel czynny dotyczy pamięci czynnej, a ta nie była sprawdzana
function governed(card: Scheduled, goal: Goal): boolean {
    if (!card.last_review || !card.stability) return false;
    if (goal === 'understand' || !card.dual) return true;
    const active = card.dual.active?.stability;
    return active !== undefined && Math.abs(active - card.stability) <= 1e-6 * Math.max(1, active);
}

// Termin karty przy danym celu; null = cel jej nie dotyczy i zostaje termin z FSRS
export function dueFor(card: Scheduled, goal: Goal, plan: Plan): {due: Date; scheduled_days: number} | null {
    if (!plan.targets[card.lang]?.[skillOf(goal)] || !governed(card, goal)) return null;
    return dueAt(card, requiredChance(plan, card.lang, goal));
}

function dueAt(card: Scheduled, r: number) {
    const days = spread(intervalDays(card.stability, r), String(card.definitionId));
    return {due: new Date(+card.last_review! + days * DAY), scheduled_days: days};
}

// Nowe cele z ustawień: null kasuje cel, pominięte języki zostają bez zmian
export function mergeTargets(old: Targets, change: Targets): Targets {
    return Object.fromEntries(Object.entries({...old, ...change}).flatMap(([lang, t]) => {
        const kept = Object.fromEntries(Object.entries({...old[lang], ...t}).filter(([, v]) => v));
        return Object.keys(kept).length ? [[lang, kept]] : [];
    }));
}

// Plan użytkownika. Gdy kalibracji nie da się policzyć, cel działa na zwykłej prognozie FSRS, a odpowiedź i tak się zapisuje.
export async function planFor(db: Db, user: {_id: ObjectId; memoryModel?: string; targetByLang?: Targets}): Promise<Plan> {
    const calibration = await calibrationFor(db, user._id, user.memoryModel).then((c) => c.calibration, (e) => {
        console.error('SRS calibration failed', (e as Error).name);
        return identity();
    });
    return {targets: user.targetByLang ?? {}, calibration};
}

// Po zmianie celu przeliczamy od razu terminy słów, których dotyczy. Pamięć (stabilność, trudność) zostaje nietknięta.
export async function reschedule(db: Db, userId: ObjectId, before: Targets, plan: Plan, activeGoal: (lang: string) => number): Promise<number> {
    const langs = [...new Set([...Object.keys(before), ...Object.keys(plan.targets)])];
    const changed = (lang: string, skill: Skill) => (before[lang]?.[skill] ?? null) !== (plan.targets[lang]?.[skill] ?? null);
    const touched = langs.filter((l) => changed(l, 'active') || changed(l, 'passive'));
    if (!touched.length) return 0;
    const cards = db.collection<CardDoc>('srs_cards');
    const updates = (await cards.find({userId, lang: {$in: touched}}).toArray()).flatMap((c) => {
        const goal = goalOf(c.rank, activeGoal(c.lang));
        if (!changed(c.lang, skillOf(goal)) || !governed(c, goal)) return [];
        // updatedAt w filtrze: odpowiedź zapisana w tej samej chwili ma już termin z nowego celu
        return [{updateOne: {filter: {_id: c._id, updatedAt: c.updatedAt}, update: {$set: dueAt(c, requiredChance(plan, c.lang, goal))}}}];
    });
    if (updates.length) await cards.bulkWrite(updates, {ordered: false});
    return updates.length;
}

// ---- podgląd w ustawieniach ----

export interface TargetPoint {target: number; perDay: number; real: number; due: number}
export interface TargetGroup {lang: string; skill: Skill; words: number; answers: number; current: Omit<TargetPoint, 'target'>; points: TargetPoint[]}

// Ile powtórek dziennie oznacza każdy cel przy obecnej stabilności słów, ile to naprawdę da i ile słów czekałoby już dziś
export function targetGroups(cards: CardDoc[], calibration: Calibration, goal: (c: CardDoc) => Goal, dueBy: Date): TargetGroup[] {
    const groups = new Map<string, {lang: string; goal: Goal; cards: CardDoc[]}>();
    for (const c of cards) {
        if (!c.last_review || !c.stability) continue;
        const g = goal(c);
        const key = `${c.lang}:${g}`;
        if (!groups.has(key)) groups.set(key, {lang: c.lang, goal: g, cards: []});
        groups.get(key)!.cards.push(c);
    }
    return [...groups.values()].map(({lang, goal: g, cards: list}) => {
        const skill = skillOf(g);
        const curve = calibration[skill];
        const at = (r: number, dueOf: (c: CardDoc) => Date) => {
            let perDay = 0, real = 0, due = 0;
            for (const c of list) {
                const stability = (g === 'use' ? c.dual?.active?.stability : undefined) ?? c.stability;
                const days = intervalDays(stability, r);
                perDay += 1 / days;
                real += realChance(curve, lang, recallAfter(stability, days)) / days;
                due += Number(dueOf(c) < dueBy);
            }
            return {perDay: Math.round(perDay * 10) / 10, real: Math.round(real / perDay * 1000) / 1000, due};
        };
        const steps = Math.round((TARGET_MAX - TARGET_MIN) * 100);
        const all = Array.from({length: steps + 1}, (_, i) => {
            const target = Math.round((TARGET_MIN + i / 100) * 100) / 100;
            const r = fsrsChance(curve, lang, target);
            return {r, point: {target, ...at(r, (c) => (governed(c, g) ? dueAt(c, r).due : c.due))}};
        });
        // tylko cele, które coś zmieniają: od najniższego potwierdzonego danymi do pierwszego z największą możliwą liczbą powtórek
        const first = Math.max(0, all.filter(({r}) => r <= curve.low).length - 1);
        const top = all.findIndex(({point}) => point.perDay === all[all.length - 1].point.perDay);
        return {
            lang, skill, words: list.length, answers: curve.n, current: at(RETENTION[g], (c) => c.due),
            points: all.slice(first, Math.max(top, first) + 1).map(({point}) => point),
        };
    }).sort((a, b) => a.lang.localeCompare(b.lang) || a.skill.localeCompare(b.skill));
}
