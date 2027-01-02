// Plan dnia: minuty na słówka i słuchanie, jeden własny tekst, i w jakim języku. Uczeń ustawia tylko czas i udział słuchania,
// resztę wyliczamy z tego, ile języka umie (knowledge.ts) i co robił w ostatnich dniach.
import type {Db, ObjectId} from 'mongodb';
import {z} from 'zod';
import {type Coverage, useWeight} from './knowledge';
import {State} from './srs';

const DAY = 86_400_000;
export const KINDS = ['write', 'listen', 'songs'] as const;
export type Kind = (typeof KINDS)[number];
type Planned = 'write' | 'listen'; // piosenki wliczają się do słuchania

// listen = udział słuchania, reszta czasu to słówka; write > 0 = jeden tekst dziennie, bez minut (stare plany mają tu udział); since = pierwszy dzień planu
export interface StudyPlan {minutes: number; write: number; listen: number; since: string}
export const wordMinutes = (p: Pick<StudyPlan, 'minutes' | 'listen'>) => p.minutes * (1 - p.listen);
export const studyPlanSchema = z.object({
    minutes: z.number().int().min(5).max(240),
    write: z.number().min(0).max(1), listen: z.number().min(0).max(1),
});

// ---- zmierzony czas ----

// Jedna strona apki = jedna sesja z licznikiem, który tylko rośnie: ponowione wysłanie niczego nie liczy podwójnie
export interface StudyTime {userId: ObjectId; session: string; day: string; kind: Kind; lang: string; ms: number; updatedAt: Date}
export const studyTimeSchema = z.object({
    session: z.uuid(), day: z.iso.date(), kind: z.enum(KINDS), lang: z.string().regex(/^[a-z]{2}$/), ms: z.number().int().min(0).max(6 * 3_600_000),
});

export async function ensureStudyIndexes(db: Db) {
    await db.collection<StudyTime>('study_time').createIndex({userId: 1, session: 1, day: 1, kind: 1, lang: 1}, {unique: true});
    await db.collection<StudyTime>('study_time').createIndex({userId: 1, day: 1});
}

export const dayOf = (at: Date, tz: number) => new Date(at.getTime() - tz * 60_000).toISOString().slice(0, 10);
const shift = (day: string, days: number) => new Date(Date.parse(day) + days * DAY).toISOString().slice(0, 10);

export async function saveStudyTime(db: Db, userId: ObjectId, t: z.infer<typeof studyTimeSchema>, today: string) {
    if (t.day < shift(today, -1) || t.day > shift(today, 1)) throw Object.assign(new Error('This day is not open any more'), {statusCode: 400});
    const {ms, ...key} = t;
    await db.collection<StudyTime>('study_time').updateOne({userId, ...key}, {$max: {ms}, $set: {updatedAt: new Date()}}, {upsert: true});
}

export type Spent = {day: string; kind: Kind; lang: string; minutes: number}[];
export async function spentSince(db: Db, userId: ObjectId, day: string): Promise<Spent> {
    const rows = await db.collection<StudyTime>('study_time').aggregate<{_id: {day: string; kind: Kind; lang: string}; ms: number}>([
        {$match: {userId, day: {$gte: day}}}, {$group: {_id: {day: '$day', kind: '$kind', lang: '$lang'}, ms: {$sum: '$ms'}}},
    ]).toArray();
    return rows.map((r) => ({...r._id, minutes: r.ms / 60_000}));
}

// ---- ile dziś ----

const WEEK = 6; // dni przed dzisiejszym; z dzisiejszym tydzień

// Zaległość (albo nadwyżka) z ostatniego tygodnia rozkłada się po równo na kolejne dni, więc dzień przerwy dokłada trochę, a nie wszystko naraz
export function minutesToday(daily: number, before: number[]): number {
    const debt = before.reduce((s, m) => s + daily - m, 0);
    return Math.min(2 * daily, Math.max(0, daily + debt / WEEK));
}

// ---- w jakim języku ----

// Pisanie: gdzie najwięcej rozumiesz, ale nie używasz (z wagą z suwaka). Słuchanie: gdzie najwięcej nie rozumiesz.
export function needOf(kind: Planned, c: Coverage, balance?: number): number {
    return kind === 'write' ? Math.max(0, c.passive.mean - c.active.mean) * useWeight(balance) : 1 - c.passive.mean;
}

// Język, który w ostatnich dwóch tygodniach dostał najmniej wobec tego, ile potrzebuje. Liczymy bez dzisiaj, żeby plan nie zmieniał się w trakcie dnia.
export function pickLang<L extends string>(need: Record<L, number>, minutes: Partial<Record<L, number>>, daily: number): L {
    const langs = Object.keys(need) as L[];
    const all = langs.reduce((s, l) => s + need[l], 0);
    const total = langs.reduce((s, l) => s + (minutes[l] ?? 0), 0) + Math.max(daily, 1);
    const owed = (l: L) => (all ? need[l] / all : 1 / langs.length) * total - (minutes[l] ?? 0);
    return langs.reduce((a, b) => (owed(b) > owed(a) ? b : a));
}

export function planDay<L extends string>(plan: StudyPlan, spent: Spent, today: string, need: Record<Planned, Record<L, number>>, finished: string[] = [], texts: {day: string; lang: string}[] = []) {
    // finished: dni z odcinkiem skończonym razem z pytaniami. Jeden taki odcinek wystarcza na cały dzień słuchania.
    const days = Array.from({length: WEEK}, (_, i) => shift(today, -i - 1)).filter((d) => d >= plan.since);
    const minutes = (kind: Kind, on: (day: string) => boolean, lang?: string) => spent.filter((s) => (s.kind === kind || (kind === 'listen' && s.kind === 'songs')) && on(s.day) && (!lang || s.lang === lang)).reduce((s, x) => s + x.minutes, 0);
    const daily = plan.minutes * plan.listen;
    const before = (kind: Planned, of: (lang: L) => number) => Object.fromEntries((Object.keys(need[kind]) as L[]).map((l) => [l, of(l)])) as Record<L, number>;
    const listen = {
        minutes: Math.round(minutesToday(daily, days.map((d) => Math.max(minutes('listen', (x) => x === d), finished.includes(d) ? daily : 0)))),
        done: minutes('listen', (d) => d === today),
        lang: pickLang(need.listen, before('listen', (l) => minutes('listen', (d) => d < today, l)), daily),
        finished: finished.includes(today),
    };
    // Pisanie liczymy w tekstach: jeden sprawdzony dziennie, w dowolnym języku. Opuszczony dzień nie robi zaległości.
    const written = texts.filter((t) => t.day === today).length;
    const write = {
        wanted: plan.write > 0, done: written, finished: written > 0,
        lang: pickLang(need.write, before('write', (l) => texts.filter((t) => t.day < today && t.lang === l).length), 1),
    };
    return {words: Math.round(wordMinutes(plan)), write, listen, songs: minutes('songs', (d) => d === today)};
}

// ---- ile powtórek mieści się w czasie na słówka ----

const MIN_REVIEWS = 50;
const paces = new Map<string, number | null>();

// Minuty na jedną powtórkę z ostatnich 4 tygodni, razem z czasem nowych słów i poprawek. Bez dzisiaj, więc limit nie pływa w ciągu dnia.
export async function paceOf(db: Db, userId: ObjectId, dayStart: Date): Promise<number | null> {
    const key = `${userId}:${+dayStart}`;
    if (paces.has(key)) return paces.get(key)!;
    const [r] = await db.collection('srs_reviews').aggregate<{ms: number; n: number}>([
        {$match: {userId, reviewedAt: {$gte: new Date(+dayStart - 28 * DAY), $lt: dayStart}, mode: {$ne: 'write'}, correct: {$in: [true, false]}}},
        {$group: {_id: null, ms: {$sum: {$min: ['$timeTakenMs', 120_000]}}, n: {$sum: {$cond: [{$and: ['$committed', {$ne: ['$stateBefore', State.New]}]}, 1, 0]}}}},
    ]).toArray();
    const pace = r && r.n >= MIN_REVIEWS && r.ms > 0 ? r.ms / 60_000 / r.n : null;
    if (paces.size > 1000) paces.clear();
    paces.set(key, pace);
    return pace;
}

export interface Planner {_id: ObjectId; studyPlan?: StudyPlan | null; maxReviewsPerDay?: number}
// Limit powtórek: ustawiony przez ucznia, a z planem nie więcej, niż mieści się w czasie na słówka
export async function reviewLimit(db: Db, user: Planner, max: number, dayStart: Date): Promise<number> {
    if (!user.studyPlan) return max;
    const pace = await paceOf(db, user._id, dayStart);
    return pace ? Math.min(max, Math.round(wordMinutes(user.studyPlan) / pace)) : max;
}
