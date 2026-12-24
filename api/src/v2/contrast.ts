// Mylone pary (por/para, меня/мне): po dwóch pomyłkach między tymi samymi słowami pokazujemy oba obok siebie,
// a potem sprawdzamy parę po 1, 3, 7 i 21 dniach na nowych zdaniach, aż przestanie się mylić.
// Dane z 2026-12: 30 słów dawało 42% błędów pierwszej próby, prawie zawsze przez inne prawdziwe słowo w luce.
import type {Db, ObjectId} from 'mongodb';
import {normalize} from './ai';

const DAY = 86_400_000;
const WINDOW_DAYS = 90;
const MIN_MISTAKES = 2;
const TREND_DAYS = 14;
export const STEPS = [1, 3, 7, 21]; // dni do kolejnego testu po 1., 2., 3. i 4. bezbłędnym
export const LESSONS_PER_DAY = 3; // tyle lekcji może wejść między karty; więcej tylko na życzenie
const MAX_RANK = 3000; // literówka ("esaoy") i słowo z innego języka to nie para do nauki

export interface Rate {wrong: number; answers: number}
export interface PairPlan {
    lang: string;
    words: [string, string];
    mistakes: number;       // w oknie 90 dni
    sinceLast: number;      // od ostatniej lekcji
    recent: Rate;           // ostatnie 14 dni: pomyłki w tej parze / wszystkie odpowiedzi na te dwa słowa
    previous: Rate;         // 14 dni wcześniej
    step: number;           // bezbłędne testy z rzędu, 0–4
    lessons: number;
    lastAt: string | null;
    nextAt: string | null;  // null = teraz albo nigdy (zależnie od statusu)
    status: 'due' | 'training' | 'separated';
}

export const pairKey = (a: string, b: string) => [normalize(a), normalize(b)].sort().join('|');

export type Mistake = {lang: string; word: string; expected?: string | null; answer?: string | null; reviewedAt: Date};
export type Lesson = {lang: string; pair: string; at: Date; correct: number; total: number};
export type WordAnswers = {lang: string; word: string; recent: number; previous: number};

// Postęp pary: liczą się tylko bezbłędne testy w odstępie (dwa tego samego dnia to jeden). Pomyłka w teście cofa na początek.
function progress(lessons: Lesson[]): {step: number; nextAt: number | null} {
    let step = 0;
    let countedAt = 0;
    let nextAt: number | null = null;
    for (const l of [...lessons].sort((a, b) => a.at.getTime() - b.at.getTime())) {
        const at = l.at.getTime();
        if (!l.total) { // pominięta: nie zmienia postępu, wraca za 3 dni
            nextAt = at + 3 * DAY;
            continue;
        }
        if (l.correct < l.total) {
            step = 0;
            countedAt = at;
            nextAt = at + DAY;
        } else if (step === 0 || at - countedAt >= DAY * 0.75) {
            nextAt = at + STEPS[Math.min(step, STEPS.length - 1)] * DAY;
            step = Math.min(STEPS.length, step + 1);
            countedAt = at;
        }
    }
    return {step, nextAt};
}

// Kierunek nie ma znaczenia: por→para i para→por to ten sam problem.
export function planPairs(p: {mistakes: Mistake[]; lessons: Lesson[]; answers?: WordAnswers[]; now?: Date; spelling: (lang: string, word: string) => string | null}): PairPlan[] {
    const now = (p.now ?? new Date()).getTime();
    const lessons = new Map<string, Lesson[]>();
    for (const l of p.lessons) lessons.set(`${l.lang}:${l.pair}`, [...(lessons.get(`${l.lang}:${l.pair}`) ?? []), l]);
    const answered = new Map((p.answers ?? []).map((a) => [`${a.lang}:${normalize(a.word)}`, a]));
    const found = new Map<string, {lang: string; words: [string, string]; at: number[]}>();
    for (const m of p.mistakes) {
        const a = p.spelling(m.lang, m.expected || m.word);
        const b = p.spelling(m.lang, m.answer ?? '');
        if (!a || !b || normalize(a) === normalize(b)) continue;
        const key = `${m.lang}:${pairKey(a, b)}`;
        const pair = found.get(key) ?? {lang: m.lang, words: [a, b].sort((x, y) => normalize(x).localeCompare(normalize(y))) as [string, string], at: []};
        pair.at.push(m.reviewedAt.getTime());
        found.set(key, pair);
    }
    const plans = [...found].filter(([, c]) => c.at.length >= MIN_MISTAKES).map(([key, c]): PairPlan => {
        const done = lessons.get(key) ?? [];
        const lastAt = done.length ? Math.max(...done.map((l) => l.at.getTime())) : null;
        const {step, nextAt} = progress(done);
        const sinceLast = c.at.filter((t) => t > (lastAt ?? 0)).length;
        const relapsed = lastAt !== null && sinceLast >= MIN_MISTAKES;
        const separated = step >= STEPS.length && !relapsed;
        const due = !separated && (lastAt === null || relapsed || (nextAt ?? 0) <= now);
        const rate = (from: number, to: number, field: 'recent' | 'previous'): Rate => ({
            wrong: c.at.filter((t) => t >= now - from * DAY && t < now - to * DAY + 1).length,
            answers: c.words.reduce((n, w) => n + (answered.get(`${c.lang}:${normalize(w)}`)?.[field] ?? 0), 0),
        });
        return {
            lang: c.lang, words: c.words, mistakes: c.at.length, sinceLast,
            recent: rate(TREND_DAYS, 0, 'recent'), previous: rate(2 * TREND_DAYS, TREND_DAYS, 'previous'),
            step: relapsed ? 0 : step, lessons: done.length,
            lastAt: lastAt === null ? null : new Date(lastAt).toISOString(),
            nextAt: due || separated || nextAt === null ? null : new Date(nextAt).toISOString(),
            status: separated ? 'separated' : due ? 'due' : 'training',
        };
    });
    const order = {due: 0, training: 1, separated: 2};
    // najpierw to, co psuje najwięcej odpowiedzi teraz, potem ogółem
    return plans.sort((x, y) => order[x.status] - order[y.status] || y.recent.wrong - x.recent.wrong || y.mistakes - x.mistakes);
}

// pisownia częstych słów: najpierw dokładna (мой ≠ мои), potem bez akcentów (fur → für); lista prawie się nie zmienia
const formsCache = new Map<string, Promise<Map<string, string>>>();
function commonForms(db: Db, lang: string): Promise<Map<string, string>> {
    const load = async () => {
        const list = await db.collection<{word: string}>('words').find({lang, rank: {$lte: MAX_RANK}, correctness: {$ne: false}}, {projection: {_id: 0, word: 1}}).sort({rank: 1}).toArray();
        const forms = new Map<string, string>();
        for (const form of [(w: string) => w.toLowerCase(), normalize]) for (const {word} of list) if (!forms.has(form(word))) forms.set(form(word), word);
        return forms;
    };
    const cached = formsCache.get(lang) ?? load().catch((error) => {
        formsCache.delete(lang);
        throw error;
    });
    formsCache.set(lang, cached);
    return cached;
}

export const lessonsToday = (db: Db, uid: ObjectId) =>
    db.collection('contrast_lessons').countDocuments({userId: uid, at: {$gte: new Date(Date.now() - 86_400_000)}});

export async function pairPlans(db: Db, uid: ObjectId, langs: string[]): Promise<{pairs: PairPlan[]; wrong: number; typed: {recent: number; previous: number}}> {
    const now = new Date();
    const since = new Date(now.getTime() - WINDOW_DAYS * DAY);
    const recent = new Date(now.getTime() - TREND_DAYS * DAY);
    const typed = {userId: uid, lang: {$in: langs}, mode: {$in: ['chunk', 'cloze', 'produce']}};
    const [mistakes, lessons, answers] = await Promise.all([
        db.collection<Mistake>('srs_reviews').find({...typed, correct: false, reviewedAt: {$gte: since}}, {projection: {_id: 0, lang: 1, word: 1, expected: 1, answer: 1, reviewedAt: 1}}).toArray(),
        db.collection<Lesson>('contrast_lessons').find({userId: uid, at: {$gte: since}}).toArray(),
        db.collection('srs_reviews').aggregate<WordAnswers>([
            {$match: {...typed, correct: {$in: [true, false]}, reviewedAt: {$gte: new Date(now.getTime() - 2 * TREND_DAYS * DAY)}}},
            {$group: {_id: {lang: '$lang', word: '$word'}, recent: {$sum: {$cond: [{$gte: ['$reviewedAt', recent]}, 1, 0]}}, previous: {$sum: {$cond: [{$gte: ['$reviewedAt', recent]}, 0, 1]}}}},
            {$project: {_id: 0, lang: '$_id.lang', word: '$_id.word', recent: 1, previous: 1}},
        ]).toArray(),
    ]);
    const used = [...new Set(mistakes.map((m) => m.lang))];
    const forms = new Map(await Promise.all(used.map(async (lang) => [lang, await commonForms(db, lang)] as const)));
    const spelling = (lang: string, word: string) => forms.get(lang)?.get(word.trim().toLowerCase()) ?? forms.get(lang)?.get(normalize(word)) ?? null;
    return {pairs: planPairs({mistakes, lessons, answers, now, spelling}), wrong: mistakes.length, typed: {recent: answers.reduce((n, a) => n + a.recent, 0), previous: answers.reduce((n, a) => n + a.previous, 0)}};
}
