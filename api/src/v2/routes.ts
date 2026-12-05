// API v2 dla svelte.lexidrift.com: jedna sesja, w której nowe słowa i powtórki z kilku języków są przemieszane,
// planowanie FSRS (ts-fsrs) i ćwiczenia z AI. Własne kolekcje: srs_cards, srs_reviews, ai_exercises.
import {FastifyInstance, FastifyReply, FastifyRequest, RouteShorthandOptions} from 'fastify';
import {ObjectId, type Db} from 'mongodb';
import {z} from 'zod';
import {getDb} from '../db';
import {config} from '../config';
import type {Grade} from 'ts-fsrs';
import {type CardDoc, gradeFromAnswer, modeFor, Rating, review, State} from './srs';
import {generateCloze, judgeAnswer, quickMatch} from './ai';

const PROTECTED: RouteShorthandOptions = {config: {isProtected: true}};
const LANGS = ['en', 'de', 'es', 'pl', 'ru'] as const;
const langSchema = z.enum(LANGS);
type Lang = z.infer<typeof langSchema>;

const MAX_LEXIFY_CALLS_PER_SESSION = 3;

interface UserDoc {
    _id: ObjectId;
    email: string;
    fullName: string;
    avatar: string;
    language: Lang;
    defaultLanguageToLearn: Lang;
    learningLanguages?: Lang[];
    newPerDay?: number;
}

interface DefinitionDoc {
    _id: ObjectId;
    word: string;
    lang: Lang;
    style: string;
    rank: number;
    translation: Record<Lang, string>;
    definition: Record<Lang, string>;
    examples: ({ part_of_speech: string; image_prompt: string } & Record<Lang, string>)[];
}

let indexesReady: Promise<void> | null = null;

async function db(): Promise<Db> {
    const database = await getDb();
    indexesReady ??= (async () => {
        await database.collection('srs_cards').createIndex({userId: 1, definitionId: 1}, {unique: true});
        await database.collection('srs_cards').createIndex({userId: 1, lang: 1, due: 1});
        await database.collection('srs_reviews').createIndex({userId: 1, reviewedAt: -1});
        await database.collection('ai_exercises').createIndex({definitionId: 1, nativeLang: 1, kind: 1});
    })();
    await indexesReady;
    return database;
}

function userId(req: FastifyRequest): ObjectId {
    if (!req.user) throw Object.assign(new Error('Unauthorized'), {statusCode: 401});
    return new ObjectId(req.user.id);
}

async function loadUser(database: Db, id: ObjectId): Promise<UserDoc> {
    const user = await database.collection<UserDoc>('users').findOne({_id: id});
    if (!user) throw Object.assign(new Error('User not found'), {statusCode: 404});
    return user;
}

function settingsOf(user: UserDoc) {
    const learning = user.learningLanguages?.length
        ? user.learningLanguages
        : [user.defaultLanguageToLearn ?? 'es'];
    return {
        nativeLanguage: user.language ?? 'en',
        learningLanguages: learning.filter((l) => l !== user.language),
        newPerDay: user.newPerDay ?? 10,
    };
}

function publicDefinition(d: DefinitionDoc) {
    return {
        id: d._id.toHexString(), word: d.word, lang: d.lang, rank: d.rank,
        translation: d.translation, definition: d.definition, examples: d.examples,
    };
}

function startOfDay(now: Date): Date {
    const d = new Date(now);
    d.setUTCHours(0, 0, 0, 0);
    return d;
}

async function lexifyDefine(word: string, lang: Lang): Promise<boolean> {
    try {
        const res = await fetch(`${config.LEXIFY_URL}/define`, {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({word, lang, style: 'wordup'}),
            signal: AbortSignal.timeout(40_000),
        });
        return res.ok;
    } catch {
        return false;
    }
}

// Następne nowe słowa wg częstotliwości, których użytkownik jeszcze nie ma; brakujące definicje dorabia lexify
async function nextNewDefinitions(database: Db, uid: ObjectId, lang: Lang, count: number, budget: { lexifyCalls: number }): Promise<DefinitionDoc[]> {
    if (count <= 0) return [];
    const known = new Set(
        (await database.collection<CardDoc>('srs_cards').find({userId: uid, lang}, {projection: {word: 1}}).toArray())
            .map((c) => c.word),
    );
    const result: DefinitionDoc[] = [];
    let fromRank = 0;
    for (let page = 0; page < 10 && result.length < count; page++) {
        const words = await database.collection<{ word: string; rank: number; correctness?: boolean }>('words')
            .find({lang, rank: {$gt: fromRank}, correctness: {$ne: false}}, {projection: {word: 1, rank: 1}})
            .sort({rank: 1}).limit(60).toArray();
        if (!words.length) break;
        fromRank = words[words.length - 1].rank;
        const candidates = words.filter((w) => !known.has(w.word));
        if (!candidates.length) continue;
        const defs = await database.collection<DefinitionDoc>('definitions')
            .find({lang, style: 'wordup', word: {$in: candidates.map((w) => w.word)}}).toArray();
        const byWord = new Map(defs.map((d) => [d.word, d]));
        for (const w of candidates) {
            if (result.length >= count) break;
            let def = byWord.get(w.word);
            if (!def) {
                if (budget.lexifyCalls <= 0) return result; // nie przeskakujemy częstych słów — reszta w następnej sesji
                budget.lexifyCalls--;
                if (!(await lexifyDefine(w.word, lang))) continue;
                def = await database.collection<DefinitionDoc>('definitions').findOne({lang, style: 'wordup', word: w.word}) ?? undefined;
                if (!def) continue;
            }
            result.push(def);
        }
    }
    return result;
}

// Przeplatanie: języki na zmianę, nowe słowo co kilka powtórek
function interleave<T extends { lang: string }>(reviews: T[], fresh: T[], everyNth = 3): T[] {
    const byLang = new Map<string, T[]>();
    for (const r of reviews) byLang.set(r.lang, [...(byLang.get(r.lang) ?? []), r]);
    const roundRobin: T[] = [];
    while ([...byLang.values()].some((q) => q.length)) {
        for (const q of byLang.values()) {
            const item = q.shift();
            if (item) roundRobin.push(item);
        }
    }
    const out: T[] = [];
    const newQueue = [...fresh];
    roundRobin.forEach((item, i) => {
        out.push(item);
        if ((i + 1) % everyNth === 0 && newQueue.length) out.push(newQueue.shift()!);
    });
    // nowe słowa też naprzemiennie wg języka
    const restByLang = new Map<string, T[]>();
    for (const n of newQueue) restByLang.set(n.lang, [...(restByLang.get(n.lang) ?? []), n]);
    while ([...restByLang.values()].some((q) => q.length)) {
        for (const q of restByLang.values()) {
            const item = q.shift();
            if (item) out.push(item);
        }
    }
    return out;
}

async function getMe(req: FastifyRequest) {
    const database = await db();
    const user = await loadUser(database, userId(req));
    return {
        id: user._id.toHexString(), email: user.email, fullName: user.fullName, avatar: user.avatar,
        ...settingsOf(user),
    };
}

const settingsBody = z.object({
    nativeLanguage: langSchema.optional(),
    learningLanguages: z.array(langSchema).min(1).max(5).optional(),
    newPerDay: z.number().int().min(0).max(100).optional(),
});

async function putSettings(req: FastifyRequest) {
    const body = settingsBody.parse(req.body);
    const database = await db();
    const uid = userId(req);
    const set: Record<string, unknown> = {updatedAt: new Date()};
    if (body.nativeLanguage) set.language = body.nativeLanguage;
    if (body.learningLanguages) {
        set.learningLanguages = [...new Set(body.learningLanguages)];
        set.defaultLanguageToLearn = body.learningLanguages[0]; // stara aplikacja dalej działa
    }
    if (body.newPerDay !== undefined) set.newPerDay = body.newPerDay;
    await database.collection('users').updateOne({_id: uid}, {$set: set});
    return getMe(req);
}

const sessionQuery = z.object({limit: z.coerce.number().int().min(1).max(60).default(20)});

type SessionItem = {
    kind: 'review' | 'new'; lang: string; mode: string; dueAt?: string;
    card?: { state: number; stability: number; reps: number; lapses: number };
    definition: ReturnType<typeof publicDefinition>;
};

async function getSession(req: FastifyRequest) {
    const {limit} = sessionQuery.parse(req.query);
    const database = await db();
    const uid = userId(req);
    const user = await loadUser(database, uid);
    const {learningLanguages, nativeLanguage, newPerDay} = settingsOf(user);
    const now = new Date();
    const cards = database.collection<CardDoc>('srs_cards');

    // zaległe + te z krokami nauki, które dojrzeją w ciągu kilku minut (wrócą jeszcze w tej sesji)
    const soon = new Date(now.getTime() + 10 * 60_000);
    const dueCards = await cards.find({userId: uid, lang: {$in: learningLanguages}, due: {$lte: soon}})
        .sort({due: 1}).limit(limit).toArray();
    const dueTotal = await cards.countDocuments({userId: uid, lang: {$in: learningLanguages}, due: {$lte: now}});

    // nowych mniej, gdy zaległości rosną
    const throttle = dueTotal > 100 ? 0 : dueTotal > 50 ? 0.5 : 1;
    const today = startOfDay(now);
    const budget = {lexifyCalls: MAX_LEXIFY_CALLS_PER_SESSION};
    const newLeft: Record<string, number> = {};
    const freshDefs: DefinitionDoc[] = [];
    const freeSlots = Math.max(0, limit - dueCards.length);
    const perLangSlots = Math.max(1, Math.ceil(Math.max(freeSlots, Math.ceil(limit * 0.3)) / learningLanguages.length));
    for (const lang of learningLanguages) {
        const introducedToday = await cards.countDocuments({userId: uid, lang, createdAt: {$gte: today}});
        const allowance = Math.floor(Math.max(0, newPerDay - introducedToday) * throttle);
        newLeft[lang] = allowance;
        freshDefs.push(...await nextNewDefinitions(database, uid, lang, Math.min(allowance, perLangSlots), budget));
    }

    const defIds = dueCards.map((c) => new ObjectId(c.definitionId));
    const dueDefs = new Map((await database.collection<DefinitionDoc>('definitions').find({_id: {$in: defIds}}).toArray())
        .map((d) => [d._id.toHexString(), d]));

    const reviewItems = dueCards.flatMap((c) => {
        const def = dueDefs.get(String(c.definitionId));
        if (!def) return [];
        return [{
            kind: 'review' as const, lang: c.lang, mode: modeFor(c), dueAt: c.due.toISOString(),
            card: {state: c.state, stability: c.stability, reps: c.reps, lapses: c.lapses},
            definition: publicDefinition(def),
        }];
    });
    const newItems = freshDefs.map((d) => ({kind: 'new' as const, lang: d.lang, mode: 'learn' as const, definition: publicDefinition(d)}));

    return {
        nativeLanguage, learningLanguages,
        items: interleave<SessionItem>(reviewItems, newItems).slice(0, limit),
        stats: {dueTotal, newLeft},
    };
}

const reviewBody = z.object({
    definitionId: z.string(),
    mode: z.enum(['learn', 'recognize', 'produce', 'cloze']),
    rating: z.number().int().min(1).max(4).optional(),
    correct: z.boolean().optional(),
    hinted: z.boolean().default(false),
    answer: z.string().max(200).optional(),
    timeTakenMs: z.number().min(0).max(3_600_000).default(0),
});

async function postReview(req: FastifyRequest) {
    const body = reviewBody.parse(req.body);
    const database = await db();
    const uid = userId(req);
    const definition = await database.collection<DefinitionDoc>('definitions').findOne({_id: new ObjectId(body.definitionId)});
    if (!definition) throw Object.assign(new Error('Definition not found'), {statusCode: 404});

    const rating = body.rating ?? gradeFromAnswer(body.correct ?? false, body.hinted, body.timeTakenMs);
    const now = new Date();
    const cards = database.collection<CardDoc>('srs_cards');
    const existing = await cards.findOne({userId: uid, definitionId: body.definitionId});
    const next = review(existing, rating as Grade, now);

    const doc: Omit<CardDoc, 'createdAt'> = {
        userId: uid, definitionId: body.definitionId, lang: definition.lang, word: definition.word, rank: definition.rank,
        due: next.due, stability: next.stability, difficulty: next.difficulty, scheduled_days: next.scheduled_days, learning_steps: next.learning_steps, reps: next.reps, lapses: next.lapses,
        state: next.state, last_review: next.last_review, updatedAt: now,
    };
    await cards.updateOne({userId: uid, definitionId: body.definitionId}, {$set: doc, $setOnInsert: {createdAt: now}}, {upsert: true});
    await database.collection('srs_reviews').insertOne({
        userId: uid, definitionId: new ObjectId(body.definitionId), lang: definition.lang, word: definition.word,
        mode: body.mode, rating, correct: body.correct ?? null, hinted: body.hinted, answer: body.answer ?? null,
        timeTakenMs: body.timeTakenMs, stateBefore: existing?.state ?? State.New, stateAfter: next.state,
        stabilityAfter: next.stability, dueAfter: next.due, reviewedAt: now,
    });

    const inMs = next.due.getTime() - now.getTime();
    return {
        rating,
        card: {state: next.state, stability: next.stability, due: next.due.toISOString(), reps: next.reps, lapses: next.lapses},
        // krok nauki: słowo ma wrócić jeszcze w tej sesji
        againInSessionMs: inMs <= 15 * 60_000 ? Math.max(0, inMs) : null,
    };
}

function escapeRegExp(text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function clozeFromExamples(definition: DefinitionDoc, nativeLang: Lang) {
    for (const example of definition.examples) {
        const sentence = example[definition.lang];
        if (!sentence) continue;
        const re = new RegExp(`(^|[^\\p{L}])(${escapeRegExp(definition.word)})(?=$|[^\\p{L}])`, 'iu');
        const match = sentence.match(re);
        if (!match) continue;
        return {
            sentence: sentence.replace(re, `$1___`),
            answer: match[2],
            translation: example[nativeLang] ?? '',
            hint: definition.translation[nativeLang] ?? '',
        };
    }
    return null;
}

const clozeBody = z.object({definitionId: z.string()});

async function postCloze(req: FastifyRequest) {
    const {definitionId} = clozeBody.parse(req.body);
    const database = await db();
    const user = await loadUser(database, userId(req));
    const {nativeLanguage} = settingsOf(user);
    const definition = await database.collection<DefinitionDoc>('definitions').findOne({_id: new ObjectId(definitionId)});
    if (!definition) throw Object.assign(new Error('Definition not found'), {statusCode: 404});

    const cache = database.collection('ai_exercises');
    const cached = await cache.find({definitionId: definition._id, nativeLang: nativeLanguage, kind: 'cloze'}).toArray();
    // do 3 wariantów na słowo, potem losujemy z cache
    if (cached.length >= 3) {
        const pick = cached[Math.floor(Math.random() * cached.length)];
        return pick.exercise;
    }
    let exercise;
    try {
        exercise = await generateCloze(definition.word, definition.lang, nativeLanguage, definition.translation[nativeLanguage] ?? definition.definition.en);
    } catch (error) {
        // AI niedostępne: zdanie z przykładów definicji, z luką w miejscu słowa
        req.log.warn(error);
        const fallback = clozeFromExamples(definition, nativeLanguage);
        if (cached.length) return cached[Math.floor(Math.random() * cached.length)].exercise;
        if (fallback) return {...fallback, source: 'examples', aiError: (error as Error).message};
        throw error;
    }
    await cache.insertOne({definitionId: definition._id, nativeLang: nativeLanguage, kind: 'cloze', exercise, model: config.AI_MODEL, createdAt: new Date()});
    return exercise;
}

const checkBody = z.object({
    definitionId: z.string(),
    answer: z.string().max(200),
    expected: z.string().max(200),
    prompt: z.string().max(500),
});

async function postCheck(req: FastifyRequest) {
    const body = checkBody.parse(req.body);
    if (quickMatch(body.answer, body.expected)) {
        return {correct: true, feedback: '', correctForm: body.expected, by: 'exact'};
    }
    if (!body.answer.trim()) {
        return {correct: false, feedback: '', correctForm: body.expected, by: 'empty'};
    }
    const database = await db();
    const user = await loadUser(database, userId(req));
    const {nativeLanguage} = settingsOf(user);
    const definition = await database.collection<DefinitionDoc>('definitions').findOne({_id: new ObjectId(body.definitionId)});
    if (!definition) throw Object.assign(new Error('Definition not found'), {statusCode: 404});
    try {
        const verdict = await judgeAnswer({lang: definition.lang, nativeLang: nativeLanguage, expected: body.expected, answer: body.answer, prompt: body.prompt});
        return {...verdict, by: 'ai'};
    } catch (error) {
        req.log.warn(error);
        return {correct: false, feedback: '', correctForm: body.expected, by: 'fallback', aiError: (error as Error).message};
    }
}

async function getStats(req: FastifyRequest) {
    const database = await db();
    const uid = userId(req);
    const now = new Date();
    const today = startOfDay(now);
    const perLang = await database.collection<CardDoc>('srs_cards').aggregate<{
        _id: string; total: number; due: number; learning: number; young: number; mature: number; newToday: number;
    }>([
        {$match: {userId: uid}},
        {$group: {
            _id: '$lang',
            total: {$sum: 1},
            due: {$sum: {$cond: [{$lte: ['$due', now]}, 1, 0]}},
            learning: {$sum: {$cond: [{$in: ['$state', [State.Learning, State.Relearning]]}, 1, 0]}},
            young: {$sum: {$cond: [{$and: [{$eq: ['$state', State.Review]}, {$lt: ['$stability', 21]}]}, 1, 0]}},
            mature: {$sum: {$cond: [{$and: [{$eq: ['$state', State.Review]}, {$gte: ['$stability', 21]}]}, 1, 0]}},
            newToday: {$sum: {$cond: [{$gte: ['$createdAt', today]}, 1, 0]}},
        }},
    ]).toArray();
    const reviewsToday = await database.collection('srs_reviews').countDocuments({userId: uid, reviewedAt: {$gte: today}});
    const correctToday = await database.collection('srs_reviews').countDocuments({userId: uid, reviewedAt: {$gte: today}, rating: {$gte: Rating.Hard}});
    return {languages: perLang.map(({_id, ...rest}) => ({lang: _id, ...rest})), reviewsToday, correctToday};
}

function wrap(handler: (req: FastifyRequest) => Promise<unknown>) {
    return async (req: FastifyRequest, reply: FastifyReply) => {
        try {
            return await handler(req);
        } catch (error) {
            if (error instanceof z.ZodError) return reply.code(400).send({error: error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')});
            const e = error as Error & { statusCode?: number };
            req.log.error(e);
            return reply.code(e.statusCode ?? 500).send({error: e.message});
        }
    };
}

export function registerV2(server: FastifyInstance) {
    server.get('/v2/me', PROTECTED, wrap(getMe));
    server.put('/v2/settings', PROTECTED, wrap(putSettings));
    server.get('/v2/session', PROTECTED, wrap(getSession));
    server.post('/v2/review', PROTECTED, wrap(postReview));
    server.post('/v2/exercise/cloze', PROTECTED, wrap(postCloze));
    server.post('/v2/check', PROTECTED, wrap(postCheck));
    server.get('/v2/stats', PROTECTED, wrap(getStats));
}
