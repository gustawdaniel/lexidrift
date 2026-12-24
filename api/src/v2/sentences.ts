// Zdania i zwroty do ćwiczeń: zapas rośnie, żeby słowo wracało w nowym zdaniu, a nie w tym samym.
// Badanie: Butowska-Buczyńska i in., PNAS 2024 — przywoływanie w zmiennych zdaniach uczy lepiej niż w stałych (d = 0,33–0,81).
// Źródła: codzienne (wspólne dla wszystkich), z tematów ucznia i z jego własnych tekstów (te dwa widzi tylko on).
import type {Db, ObjectId, WithId, Document} from 'mongodb';
import type {FastifyBaseLogger} from 'fastify';
import {config} from '../config';
import {type Chunk, type ClozeExercise, cutGap, generateChunks, generateCloze, type KnownWord, normalize, translateSentences, validGap, verifyGapped} from './ai';

export type SentenceSource = 'everyday' | 'interest' | 'own';
export interface Sentence {
    docId: ObjectId;
    prompt: string; // to, co widzi uczeń (z luką) — po tym poznajemy, że już je widział
    text: string;
    answer: string;
    translation: string;
    hint: string;
    source: SentenceSource;
    topic: string | null;
    verified: boolean;
}
export type Kind = 'cloze' | 'chunks';

export const MAX_INTERESTS = 8;
export const MAX_SENTENCES = 12;        // na słowo; dalej wracają najdawniej widziane
export const EXPANSIONS_PER_DAY = 80;   // na ucznia: każde nowe zdanie to dwa płatne wywołania modelu
const RETRY_MS = 3_600_000;             // po nieudanej próbie nie pytamy o to samo słowo od razu
const COMMON_RANK = 10_000;             // słowa wokół luki mają być zwykłe: badania ostrzegają, że zdania od AI bywają za trudne

// Zdania prywatne widzi tylko ich właściciel; wspólne nie mają userId
export const visibleTo = (uid: ObjectId) => ({userId: {$in: [null, uid]}});

function fromDoc(d: WithId<Document>): Sentence[] {
    const common = {docId: d._id, source: (d.source ?? 'everyday') as SentenceSource, topic: (d.topic ?? null) as string | null, verified: d.verified === true};
    if (d.kind === 'chunks') {
        return (d.exercise.chunks as Chunk[])
            .filter((c) => validGap(c.text, c.gapped, c.answer, c.answer))
            .map((c) => ({...common, prompt: c.gapped, text: c.text, answer: c.answer, translation: c.translation, hint: ''}));
    }
    const e = d.exercise as ClozeExercise;
    return [{...common, prompt: e.sentence, text: e.sentence.replace('___', e.answer), answer: e.answer, translation: e.translation, hint: e.hint ?? ''}];
}

export async function sentencePool(database: Db, p: {definitionId: ObjectId; nativeLang: string; kind: Kind; uid: ObjectId}): Promise<Sentence[]> {
    const docs = await database.collection('ai_exercises').find({definitionId: p.definitionId, nativeLang: p.nativeLang, kind: p.kind, ...visibleTo(p.uid)}).toArray();
    const seen = new Set<string>();
    return docs.flatMap(fromDoc).filter((s) => {
        const key = normalize(s.text);
        return !seen.has(key) && Boolean(seen.add(key));
    });
}

// Kiedy uczeń ostatnio widział każde zdanie tego słowa
export async function lastSeen(database: Db, uid: ObjectId, definitionId: ObjectId): Promise<Map<string, number>> {
    const rows = await database.collection('srs_reviews').aggregate<{_id: string; at: Date}>([
        {$match: {userId: uid, definitionId, prompt: {$type: 'string'}}},
        {$group: {_id: '$prompt', at: {$max: '$reviewedAt'}}},
    ]).toArray();
    return new Map(rows.map((r) => [r._id, r.at.getTime()]));
}

// Najpierw zdania niewidziane, w losowej kolejności źródeł (losowanie pozwala potem uczciwie porównać źródła),
// potem od najdawniej widzianego.
export function orderSentences<T extends {prompt: string; source: SentenceSource}>(pool: T[], seen: Map<string, number>, random = Math.random): T[] {
    const fresh = pool.filter((s) => !seen.has(s.prompt));
    const sources = [...new Set(fresh.map((s) => s.source))];
    const first = sources[Math.floor(random() * sources.length)];
    const shuffled = fresh.map((s) => ({s, k: (s.source === first ? 0 : 1) + random()})).sort((a, b) => a.k - b.k).map((x) => x.s);
    return [...shuffled, ...pool.filter((s) => seen.has(s.prompt)).sort((a, b) => seen.get(a.prompt)! - seen.get(b.prompt)!)];
}

// Zdanie jest za trudne, gdy poza ćwiczonym słowem i tematem ma więcej niż jedno rzadkie słowo
export function tooHard(text: string, allowed: string[], isCommon: (w: string) => boolean): boolean {
    const free = new Set(allowed.flatMap((a) => normalize(a).split(' ')));
    const words = text.toLowerCase().match(/\p{L}[\p{L}\p{M}'’]*/gu) ?? [];
    return new Set(words.filter((w) => !free.has(normalize(w)) && !isCommon(w))).size > 1;
}

export interface GrowParams {
    definitionId: ObjectId; word: string; lang: string; nativeLang: string; meaning: string; kind: Kind; uid: ObjectId;
    interests: string[]; tone: string; known: KnownWord; words: {word: string; rank: number}[]; log: Pick<FastifyBaseLogger, 'warn'>;
}
const busy = new Set<string>();
const failedAt = new Map<string, number>();

// Dokłada jedno zdanie (albo zestaw zwrotów). Losowo z tematu ucznia albo codzienne;
// gdy temat nie pasuje do słowa lub zdanie nie przejdzie kontroli, powstaje codzienne, jak dotąd.
export async function growSentences(database: Db, p: GrowParams, random = Math.random): Promise<number> {
    const cache = database.collection('ai_exercises');
    const key = `${p.definitionId.toHexString()}:${p.nativeLang}:${p.kind}:${p.uid.toHexString()}`;
    if (busy.has(key) || Date.now() - (failedAt.get(key) ?? 0) < RETRY_MS) return 0;
    busy.add(key);
    try {
        const pool = await sentencePool(database, p);
        if (pool.length >= MAX_SENTENCES) return 0;
        const today = await cache.countDocuments({requestedBy: p.uid, createdAt: {$gt: new Date(Date.now() - 86_400_000)}});
        if (today >= EXPANSIONS_PER_DAY) return 0;
        const avoid = pool.map((s) => s.text);
        const common = new Set(p.words.filter((w) => w.rank <= COMMON_RANK).map((w) => normalize(w.word)));
        const known = new Set(avoid.map(normalize));
        const rated = common.size > COMMON_RANK / 4; // bez pełnej listy frekwencyjnej nie da się ocenić trudności
        const make = async (topic?: string): Promise<{exercise: object; count: number} | null> => {
            const fine = (text: string, answer: string) => !known.has(normalize(text)) && !(rated && tooHard(text, [p.word, answer, topic ?? ''], (w) => common.has(normalize(w))));
            if (p.kind === 'cloze') {
                const ex = await generateCloze(p.word, p.lang, p.nativeLang, p.meaning, p.known, {topic, tone: p.tone, avoid});
                return fine(ex.sentence.replace('___', ex.answer), ex.answer) ? {exercise: ex, count: 1} : null;
            }
            const chunks = (await generateChunks(p.word, p.lang, p.nativeLang, p.known, {topic, tone: p.tone, avoid})).filter((c) => fine(c.text, c.answer)).slice(0, MAX_SENTENCES - pool.length);
            return chunks.length ? {exercise: {chunks}, count: chunks.length} : null;
        };
        const topic = p.interests.length && random() < 0.5 ? p.interests[Math.floor(random() * p.interests.length)] : undefined;
        const personal = topic ? await make(topic).catch((err) => {
            p.log.warn({err, word: p.word, lang: p.lang}, 'no good sentence for the topic, making an everyday one');
            return null;
        }) : null;
        const made = personal ?? await make();
        if (!made) throw new Error(`AI gave only known or too hard sentences for "${p.word}"`);
        await cache.insertOne({
            definitionId: p.definitionId, nativeLang: p.nativeLang, kind: p.kind, exercise: made.exercise, verified: true, model: config.AI_MODEL,
            source: personal ? 'interest' : 'everyday', ...(personal ? {userId: p.uid, topic} : {}), requestedBy: p.uid, createdAt: new Date(),
        });
        return made.count;
    } catch (err) {
        failedAt.set(key, Date.now());
        p.log.warn({err, word: p.word, lang: p.lang}, 'could not add a new sentence, the old ones stay');
        return 0;
    } finally {
        busy.delete(key);
    }
}

// Zdania z poprawionego tekstu ucznia, w których stoi ćwiczone słowo. Własne zdanie o sobie zapamiętuje się lepiej
// niż tłumaczenie albo definicję (Psychonomic Bulletin & Review 2025: po tygodniu 17% i 10%, 22% i 18%).
export function ownSentences(corrected: string, words: {definitionId: ObjectId; word: string; form: string}[]): {definitionId: ObjectId; gapped: string; answer: string; text: string}[] {
    const sentences = corrected.split(/(?<=[.!?…])\s+|\n+/).map((s) => s.trim()).filter((s) => {
        const n = s.split(/\s+/).length;
        return n >= 4 && n <= 20 && s.length <= 200;
    });
    return words.flatMap((w) => {
        for (const text of sentences) {
            const gap = cutGap(text, [w.form]);
            // luka z tym samym słowem obok zdradza odpowiedź
            if (gap && !cutGap(gap.gapped, [w.form])) return [{definitionId: w.definitionId, text, ...gap}];
        }
        return [];
    });
}

export async function saveOwnSentences(database: Db, p: {uid: ObjectId; lang: string; nativeLang: string; corrected: string; words: {definitionId: ObjectId; word: string; form: string}[]}): Promise<number> {
    const found = ownSentences(p.corrected, p.words);
    if (!found.length) return 0;
    const translations = await translateSentences(found.map((f) => f.text), p.lang, p.nativeLang);
    const items = found.map((f, i) => ({...f, translation: translations[i]})).filter((f) => f.translation);
    const ok = await verifyGapped(p.lang, items);
    const good = items.filter((_, i) => ok[i]);
    for (const s of good) {
        // ponowione wysłanie tego samego tekstu nie dokłada zdania drugi raz
        await database.collection('ai_exercises').updateOne(
            {definitionId: s.definitionId, nativeLang: p.nativeLang, kind: 'cloze', userId: p.uid, 'exercise.sentence': s.gapped},
            {$setOnInsert: {'exercise.answer': s.answer, 'exercise.translation': s.translation, 'exercise.hint': '', source: 'own', verified: true, model: config.CHECK_MODEL, createdAt: new Date()}},
            {upsert: true},
        );
    }
    return good.length;
}
