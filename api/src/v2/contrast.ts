// Mylone pary (por/para, меня/мне): po dwóch pomyłkach między tymi samymi słowami pokazujemy oba obok siebie.
// Dane z 2026-12: 30 słów dawało 42% błędów pierwszej próby, prawie zawsze przez inne prawdziwe słowo w luce.
import type {Db, ObjectId} from 'mongodb';
import {normalize} from './ai';

const WINDOW_DAYS = 60;
const MIN_MISTAKES = 2;
export const LESSONS_PER_DAY = 3; // tyle lekcji może wejść między karty; reszta par czeka na ekranie końcowym
const MAX_RANK = 3000; // literówka ("esaoy") i słowo z innego języka to nie para do nauki

export interface Confusion {lang: string; words: [string, string]; mistakes: number}

export const pairKey = (a: string, b: string) => [normalize(a), normalize(b)].sort().join('|');

type Mistake = {lang: string; word: string; expected?: string | null; answer?: string | null; reviewedAt: Date};

// Pomyłki od ostatniej lekcji danej pary. Kierunek nie ma znaczenia: por→para i para→por to ten sam problem.
export function findConfusions(mistakes: Mistake[], lessons: {lang: string; pair: string; at: Date}[], spelling: (lang: string, word: string) => string | null): Confusion[] {
    const lastLesson = new Map<string, number>();
    for (const l of lessons) lastLesson.set(`${l.lang}:${l.pair}`, Math.max(lastLesson.get(`${l.lang}:${l.pair}`) ?? 0, l.at.getTime()));
    const found = new Map<string, Confusion>();
    for (const m of mistakes) {
        const a = spelling(m.lang, m.expected || m.word);
        const b = spelling(m.lang, m.answer ?? '');
        if (!a || !b || normalize(a) === normalize(b)) continue;
        const key = `${m.lang}:${pairKey(a, b)}`;
        if (m.reviewedAt.getTime() <= (lastLesson.get(key) ?? 0)) continue;
        const pair = found.get(key) ?? {lang: m.lang, words: [a, b].sort((x, y) => normalize(x).localeCompare(normalize(y))) as [string, string], mistakes: 0};
        pair.mistakes++;
        found.set(key, pair);
    }
    return [...found.values()].filter((c) => c.mistakes >= MIN_MISTAKES).sort((x, y) => y.mistakes - x.mistakes);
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

export async function confusionsOf(db: Db, uid: ObjectId, langs: string[]): Promise<Confusion[]> {
    const since = new Date(Date.now() - WINDOW_DAYS * 86_400_000);
    const [mistakes, lessons] = await Promise.all([
        db.collection<Mistake>('srs_reviews').find(
            {userId: uid, lang: {$in: langs}, correct: false, mode: {$in: ['chunk', 'cloze', 'produce']}, reviewedAt: {$gte: since}},
            {projection: {_id: 0, lang: 1, word: 1, expected: 1, answer: 1, reviewedAt: 1}},
        ).toArray(),
        db.collection<{lang: string; pair: string; at: Date}>('contrast_lessons').find({userId: uid, at: {$gte: since}}).toArray(),
    ]);
    const used = [...new Set(mistakes.map((m) => m.lang))];
    const forms = new Map(await Promise.all(used.map(async (lang) => [lang, await commonForms(db, lang)] as const)));
    return findConfusions(mistakes, lessons, (lang, word) => forms.get(lang)?.get(word.trim().toLowerCase()) ?? forms.get(lang)?.get(normalize(word)) ?? null);
}
