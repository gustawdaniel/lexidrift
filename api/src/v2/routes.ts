import {dictionary, lookup} from './dictionary';
import {saveChoice} from './contrastAnswers';
import {calibrationFor, dueFor, mergeTargets, planFor, realChance, requiredChance, reschedule, chancesOf, gainFor, type Plan, TARGET_MAX, TARGET_MIN, targetGroups, type Targets, useShares, withMemory} from './targets';
import type {EpisodeDoc} from './episodes';
import {dayOf, ensureStudyIndexes, needOf, planDay, reviewLimit, saveStudyTime, spentSince, type StudyPlan, studyPlanSchema, studyTimeSchema} from './studyPlan';
import {knownWords, BALANCE_DEFAULT, BALANCE_MAX, BALANCE_MIN, bestGain, type Coverage, coverage, type KnownWord, useWeight} from './knowledge';
import {COMMENT_MAX, ensureFeedbackIndexes, verdictKey} from './feedback';
// API v2 dla app.lexidrift.com: jedna sesja, w której nowe słowa i powtórki z kilku języków są przemieszane,
// planowanie FSRS (ts-fsrs) i ćwiczenia z AI. Własne kolekcje: srs_cards, srs_reviews, ai_exercises.
import {createHash, timingSafeEqual} from 'node:crypto';
import {FastifyInstance, FastifyReply, FastifyRequest, RouteShorthandOptions} from 'fastify';
import {ObjectId, type Db} from 'mongodb';
import {z} from 'zod';
import {getDb} from '../db';
import {config} from '../config';
import type {Grade} from 'ts-fsrs';
import {
    type CardDoc, DEFAULT_MEDIAN_LATENCY, isFunctionWord, modeFor, normalizedLatency, Rating, ratingFromScore,
    DEFAULT_ACTIVE_GOAL, type Goal, goalOf, RETENTION, retrievability, review, scoreAnswer, State, toFsrsCard,
} from './srs';
import {dualVersion, fitted, probability, question, productive, replayStep, step, type Observation, type Pair} from './dual';
import {detailedStats, statsLog} from './stats';
import {type PushSubscriptionDoc, type Reminder, parseTime, pushConfigured, sendToUser} from './reminders';
import {
    type QueueDoc, ensureQueueIndexes, markReadestMastered, readestConfigured, syncReadestForUser,
} from './readest';
import {
    type SongDoc, type UserSongDoc, type WhisperWord, alignLinesToWhisperWords, analyzeSongWithAi, attachWordRanks,
    detectLyricsLang, ensureSongIndexes, extractYoutubeId, fetchYoutubeMeta, parsePlainLyrics, searchLrclib,
} from './songs';
import {
    type ListenTrackDoc, ensureDailyTrack, ensureListenIndexes, formatTrackTitle, triggerListenDrain,
} from './listen';
import {episodeRoutes} from './episodes';
import {buildLearningDiagnostic, renderTutorPrompt} from './tutor';
import {type ApiTokenDoc, createApiToken, ensureApiTokenIndexes} from './mcp';
import {S3Adapter} from '../helpers/storage/s3';
import {LESSONS_PER_DAY, lessonsToday, pairKey, pairPlans} from './contrast';
import {lexifyDefine} from './define';
import {DEFAULT_MAX_REVIEWS, reviewLoad} from './load';
import {isProperName} from './names';
import {type CaseWord, isCaseDuplicate} from './case-duplicates';
import {ensureRelatedIndexes, relatedWords} from './related';
import {fullRanks, UNRANKED} from './fullList';
import {deleteNote, ensureNoteIndexes, getNote, mistakesQuery, noteBody, noteDeleteQuery, notesFor, putNote, withNotes, memoryHistory, wrongAnswers} from './notes';
import {informativeChecks, chooseWords, PROBE, pKnow, posterior, jointPosterior, useCurve, summarize, type Evidence, type Posterior} from './vocab';
import {type Chunk, type ContrastLesson, cutGap, generateContrast, validGap, generateChunks, generateCloze, assessWriting, judgeAnswer, verifyGapped, judgeMeaning, normalize, quickMatch, transcribe} from './ai';
import {reportApiError} from '../sentry';
import {skillsOf, vocabularyReport} from './skills';
import {tokens, usedCorrectly, type WritingDoc, WRITINGS_PER_DAY, writingTask} from './writing';
import {withAddress} from './address';
import {growSentences, type Kind, lastSeen, MAX_INTERESTS, orderSentences, saveOwnSentences, type Sentence, sentencePool, visibleTo} from './sentences';

const PROTECTED: RouteShorthandOptions = {config: {isProtected: true}};
const LANGS = ['en', 'de', 'es', 'pl', 'ru'] as const;

// Prosty limiter w pamięci procesu (okna przesuwne per użytkownik i akcja — ochrona przed nadużyciem kosztów AI/TTS).
const rateHits = new Map<string, number[]>();
function enforceRate(bucket: string, uid: ObjectId, limits: {max: number; windowMs: number}[], message = 'Too many requests, please try again later.') {
    if (config.NODE_ENV === 'test' || config.NODE_ENV === 'e2e') return;
    const now = Date.now();
    if (rateHits.size > 20_000) {
        for (const [k, ts] of rateHits) {
            if (!ts.length || now - ts[ts.length - 1] > 86_400_000) rateHits.delete(k);
        }
    }
    const maxWindow = Math.max(...limits.map((l) => l.windowMs));
    const key = `${bucket}:${uid.toHexString()}`;
    const recent = (rateHits.get(key) ?? []).filter((t) => now - t < maxWindow);
    for (const l of limits) {
        if (recent.filter((t) => now - t < l.windowMs).length >= l.max) {
            rateHits.set(key, recent);
            throw Object.assign(new Error(message), {statusCode: 429});
        }
    }
    recent.push(now);
    rateHits.set(key, recent);
}

// Dozwolone hosty Web Push (blokuje SSRF przez dowolne URL-e w push/subscribe)
const ALLOWED_PUSH_SUFFIXES = [
    '.push.services.mozilla.com',
    '.push.apple.com',
    '.notify.windows.com',
];
const ALLOWED_PUSH_EXACT = new Set([
    'fcm.googleapis.com',
    'android.googleapis.com',
    'updates.push.services.mozilla.com',
]);
function isAllowedPushEndpoint(raw: string): boolean {
    try {
        const u = new URL(raw);
        if (u.protocol !== 'https:' || (u.port && u.port !== '443')) return false;
        const h = u.hostname.toLowerCase();
        return ALLOWED_PUSH_EXACT.has(h) || ALLOWED_PUSH_SUFFIXES.some((s) => h.endsWith(s));
    } catch {
        return false;
    }
}
const langSchema = z.enum(LANGS);
type Lang = z.infer<typeof langSchema>;

const MAX_LEXIFY_CALLS_PER_SESSION = 3;

interface UserDoc {
    memoryModel?: string;
    _id: ObjectId;
    email: string;
    fullName: string;
    avatar: string;
    language: Lang;
    defaultLanguageToLearn: Lang;
    learningLanguages?: Lang[];
    explainVia?: Partial<Record<Lang, Lang>>;
    newPerDay?: number;
    newPerDayByLang?: Partial<Record<Lang, number>>;
    maxReviewsPerDay?: number;
    activeGoalByLang?: Partial<Record<Lang, number>>; // tyle najczęstszych słów chcę sam używać
    balanceByLang?: Partial<Record<Lang, number>>; // 0 = liczy się rozumienie, 1 = używanie; brak = środek
    targetByLang?: Targets; // cele pamiętania; brak = zwykły FSRS
    studyPlan?: StudyPlan | null; // plan dnia; brak = same słówka, bez planu
    interests?: string[]; // tematy, o których mogą być zdania
    tone?: string; // ton tych zdań, np. absurdalny humor
    reminder?: Reminder;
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
        await database.collection('srs_reviews').createIndex({userId: 1, definitionId: 1});
        // ta sama odpowiedź ponowiona po zaniku sieci nie może zapisać się drugi raz
        await database.collection('srs_reviews').createIndex({userId: 1, clientEventId: 1}, {unique: true, partialFilterExpression: {clientEventId: {$type: 'string'}}});
        await database.collection('ai_exercises').createIndex({userId:1, signature:1}, {partialFilterExpression:{kind:'writing-topic'}});
        await database.collection('ai_exercises').createIndex({definitionId: 1, nativeLang: 1, kind: 1});
        await database.collection('ai_exercises').createIndex({definitionId: 1, kind: 1, answer: 1});
        await database.collection('contrast_answers').createIndex({userId:1,runId:1,index:1},{unique:true});
        await database.collection('contrast_answers').createIndex({userId:1,answeredAt:-1});
        await database.collection('contrast_lessons').createIndex({userId: 1, at: -1});
        await database.collection('writings').createIndex({userId: 1, createdAt: -1});
        await database.collection('writings').createIndex({userId: 1, clientId: 1}, {unique: true});
        await ensureFeedbackIndexes(database);
        await ensureStudyIndexes(database);
        await ensureNoteIndexes(database);
        await ensureRelatedIndexes(database);
        await ensureQueueIndexes(database);
        await ensureSongIndexes(database);
        await ensureListenIndexes(database);
        await ensureApiTokenIndexes(database);
        await database.collection('push_subscriptions').createIndex({endpoint: 1}, {unique: true});
        await database.collection('push_subscriptions').createIndex({userId: 1});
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
    const fallbackNew = user.newPerDay ?? 10;
    return {
        nativeLanguage: user.language ?? 'en',
        // można uczyć się też języka objaśnień (np. angielskiego po angielsku)
        learningLanguages: learning,
        // przez jaki język objaśniamy każdy język nauki; ten sam język = jednojęzycznie
        explainVia: Object.fromEntries(learning.map((l) => [l, user.explainVia?.[l] ?? user.language ?? 'en'])) as Record<Lang, Lang>,
        newPerDay: fallbackNew,
        maxReviewsPerDay: user.maxReviewsPerDay ?? DEFAULT_MAX_REVIEWS,
        activeGoalByLang: Object.fromEntries(learning.map((l) => [l, user.activeGoalByLang?.[l] ?? DEFAULT_ACTIVE_GOAL])) as Record<Lang, number>,
        targetByLang: user.targetByLang ?? {},
        balanceByLang: user.balanceByLang ?? {},
        studyPlan: user.studyPlan ?? null,
        interests: user.interests ?? [],
        tone: user.tone ?? '',
        newPerDayByLang: Object.fromEntries(learning.map((l) => [l, user.newPerDayByLang?.[l] ?? fallbackNew])) as Record<Lang, number>,
    };
}

// Słowo dobrze utrwalone (S ≥ 21 dni) albo język na poziomie ~B1 → pytamy w języku nauki, tłumaczenie tylko jako podpowiedź.
const MONO_WORD_STABILITY = 21;
const MONO_LANGUAGE_MATURE = 1000;

function explainFor(lang: Lang, via: Lang, card: Pick<CardDoc, 'stability' | 'state'> | null, languageMature: number) {
    const always = via === lang;
    const mono = always || (card !== null && card.state === State.Review && card.stability >= MONO_WORD_STABILITY)
        || languageMature >= MONO_LANGUAGE_MATURE;
    return {via, mono};
}

async function maturePerLang(database: Db, uid: ObjectId): Promise<Record<string, number>> {
    const rows = await database.collection<CardDoc>('srs_cards').aggregate<{ _id: string; n: number }>([
        {$match: {userId: uid, stability: {$gte: MONO_WORD_STABILITY}}},
        {$group: {_id: '$lang', n: {$sum: 1}}},
    ]).toArray();
    return Object.fromEntries(rows.map((r) => [r._id, r.n]));
}

function publicDefinition(d: DefinitionDoc) {
    return {
        id: d._id.toHexString(), word: d.word, lang: d.lang, rank: d.rank,
        translation: d.translation, definition: d.definition, examples: d.examples,
        functionWord: isFunctionWord(d.examples),
    };
}

const DAY_MS = 86_400_000;

// strefa czasowa użytkownika: nagłówek X-TZ-Offset = Date.getTimezoneOffset() (CET zimą = -60)
function tzOf(req: FastifyRequest): number {
    const v = Number(req.headers['x-tz-offset']);
    return Number.isFinite(v) && Math.abs(v) <= 900 ? Math.round(v) : 0;
}

// północ w strefie użytkownika (jako chwila UTC)
function startOfDay(now: Date, tz = 0): Date {
    const local = now.getTime() - tz * 60_000;
    return new Date(Math.floor(local / DAY_MS) * DAY_MS + tz * 60_000);
}

// FSRS planuje w dniach (bez kroków krótkoterminowych), więc jak w Anki: karta z dzisiejszą datą jest do powtórki od rana
function endOfDay(now: Date, tz = 0): Date {
    return new Date(startOfDay(now, tz).getTime() + DAY_MS);
}

// Lista frekwencyjna języka w pamięci (50k słów) — odświeżana co 10 minut
const wordListCache = new Map<string, {at: number; words: {word: string; rank: number; count: number}[]}>();
export async function wordList(database: Db, lang: string) {
    const hit = wordListCache.get(lang);
    if (hit && Date.now() - hit.at < 600_000) return hit.words;
    const words = await database.collection<{word: string; rank: number; count: number}>('words')
        .find({lang, correctness: {$ne: false}}, {projection: {_id: 0, word: 1, rank: 1, count: 1}}).sort({rank: 1}).toArray();
    wordListCache.set(lang, {at: Date.now(), words});
    return words;
}

// Dowody o znajomości słów, których uczeń nie miał jeszcze w apce: szybkie sprawdzenia, pierwsze dla każdego słowa (z aktualnymi rangami)
export async function vocabEvidence(database: Db, uid: ObjectId, lang: string): Promise<(Evidence & {word: string})[]> {
    const rows = await database.collection('srs_reviews')
        .find({userId: uid, lang, probe: true, correct: {$in: [true, false]}}, {projection: {definitionId: 1, word: 1, correct: 1, hintLevel: 1, probeSkill: 1}})
        .sort({reviewedAt: 1}).toArray();
    if (!rows.length) return [];
    const rankOf = new Map((await wordList(database, lang)).map((w) => [w.word, w.rank]));
    const first = new Map<string, (typeof rows)[number]>();
    for (const r of rows) if (!first.has(String(r.definitionId))) first.set(String(r.definitionId), r);
    return [...first.values()].flatMap((r) => {
        const rank = rankOf.get(r.word);
        return rank ? [{rank, word: r.word as string, ok: r.correct === true && !(r.hintLevel > 0), ...PROBE, kind: 'probe' as const, ...(r.probeSkill === 'active' ? {skill: 'active' as const} : {})}] : [];
    });
}

// Ile odpowiedzi kosztuje nauka nowego słowa w tym języku (z historii; od pierwszej odpowiedzi do zapisania do FSRS).
// Porównywane z kosztem pytania (1): sprawdzenie przed nauką opłaca się, gdy P(znasz) · koszt > 1.
export async function learnCostFor(database: Db, uid: ObjectId, lang: string): Promise<number> {
    const rows = await database.collection('srs_reviews')
        .find({userId: uid, lang, stateBefore: 0, practice: {$ne: true}, probe: {$ne: true}, correct: {$in: [true, false]}}, {projection: {definitionId: 1}})
        .toArray();
    const words = new Set(rows.map((r) => String(r.definitionId))).size;
    return words >= 5 ? rows.length / words : 4;
}

type QueuedMeta = { id: string; source: 'readest' | 'song' | 'episode' | 'manual'; bookTitle?: string; contextSentence?: string };

// Nazwy własne wśród zdefiniowanych słów (emerson, york) — nie uczymy ich; odświeżane jak lista słów
const nameCache = new Map<string, {at: number; names: Set<string>}>();
async function properNames(database: Db, lang: string): Promise<Set<string>> {
    const hit = nameCache.get(lang);
    if (hit && Date.now() - hit.at < 600_000) return hit.names;
    const defs = await database.collection<DefinitionDoc>('definitions')
        .find({lang: lang as Lang, style: 'wordup'}, {projection: {word: 1, lang: 1, translation: 1, examples: 1}}).toArray();
    const names = new Set(defs.filter(isProperName).map((d) => d.word));
    nameCache.set(lang, {at: Date.now(), names});
    return names;
}

// Formy listy frekwencyjnej różniące się tylko wielkością liter (es/Es/ES); liczone raz na wczytaną listę
const spellingCache = new WeakMap<object, Map<string, string[]>>();
function spellings(list: {word: string}[]): Map<string, string[]> {
    let forms = spellingCache.get(list);
    if (!forms) {
        forms = new Map();
        for (const {word} of list) {
            const key = word.toLowerCase();
            const group = forms.get(key);
            if (group) group.push(word); else forms.set(key, [word]);
        }
        spellingCache.set(list, forms);
    }
    return forms;
}

// Części mowy słów, które mają więcej niż jedną pisownię (na liście albo wśród extra) — jednym zapytaniem.
// Słowa bez definicji nie ma w wyniku: nie da się go jeszcze ocenić.
async function spellingVariants(database: Db, lang: Lang, list: {word: string}[], extra: string[]): Promise<Map<string, CaseWord>> {
    const forms = spellings(list);
    const added = new Map<string, Set<string>>();
    for (const word of extra) {
        const key = word.toLowerCase();
        if (!added.has(key)) added.set(key, new Set(forms.get(key)));
        added.get(key)!.add(word);
    }
    const words = [
        ...[...forms].filter(([key, group]) => group.length > 1 && !added.has(key)).flatMap(([, group]) => group),
        ...[...added.values()].filter((group) => group.size > 1).flatMap((group) => [...group]),
    ];
    if (!words.length) return new Map();
    const defs = await database.collection<DefinitionDoc>('definitions')
        .find({lang, style: 'wordup', word: {$in: words}}, {projection: {_id: 0, word: 1, 'examples.part_of_speech': 1}}).toArray();
    return new Map(defs.map((d) => [d.word, {word: d.word, examples: d.examples ?? []}]));
}

// Codzienne sprawdzenia: pytania o słowa, które najwięcej powiedzą modelowi, ile znasz, po jednym naraz, bo każda odpowiedź zmienia następny wybór.
// Pierwsze jest zawsze, kolejne tylko, gdy dużo wniosą: w symulacji wartość pytania spada poniżej MIN_INFO po 5–15 odpowiedziach w języku. Kolejka i mały limit nowych
// słów potrafiły przez tygodnie nie zostawić miejsca na żadne sprawdzenie (2027-01-02: zero sprawdzeń użycia we wszystkich językach).
// Wybór pamiętamy, dopóki nie ma odpowiedzi, więc ponowne pobranie sesji nie dokłada drugiego pytania.
const MAX_CHECKS = 5; // dziennie na język
const MIN_INFO = 0.05; // naty
interface DailyCheck {def: DefinitionDoc; skill?: 'active'}
const dailyChecks = new Map<string, DailyCheck>();
async function dailyCheck(database: Db, uid: ObjectId, lang: Lang, today: Date, budget: {lexifyCalls: number}, excluded: string[], done: Set<string>, asksUseAt: (rank: number) => boolean): Promise<DailyCheck | null> {
    const cards = database.collection<CardDoc>('srs_cards');
    const key = `${uid}:${lang}:${+today}`;
    const ready = dailyChecks.get(key);
    if (done.size >= MAX_CHECKS) return null;
    if (ready && !done.has(String(ready.def._id)) && !(await cards.findOne({userId: uid, definitionId: ready.def._id}, {projection: {_id: 1}}))) return ready;
    const [list, evidence, names, started, queued, onDevice] = await Promise.all([
        wordList(database, lang), vocabEvidence(database, uid, lang), properNames(database, lang),
        cards.find({userId: uid, lang}, {projection: {word: 1}}).toArray(),
        database.collection<QueueDoc>('user_queue').find({userId: uid, lang, status: 'pending'}, {projection: {word: 1}}).toArray(),
        database.collection<DefinitionDoc>('definitions').find({_id: {$in: excluded.filter((id) => ObjectId.isValid(id)).map((id) => new ObjectId(id))}, lang}, {projection: {word: 1}}).toArray(),
    ]);
    const taken = new Set([...started, ...queued, ...onDevice, ...evidence].map((x) => x.word.toLowerCase()));
    const free = list.filter((w) => !taken.has(w.word.toLowerCase()) && !names.has(w.word));
    if (!free.length) return null;
    // tylko rangi wolnych słów: najlepsze pytanie często wypada wśród słów już zaczętych i wtedy nie byłoby żadnego
    const ranks = [...new Set(Array.from({length: 60}, (_, k) => {
        const target = Math.exp((k / 59) * Math.log(free[free.length - 1].rank));
        return (free.find((w) => w.rank >= target) ?? free[free.length - 1]).rank;
    }))];
    let prepared = false;
    for (const pick of informativeChecks(jointPosterior(evidence), ranks, asksUseAt).slice(0, 12)) {
        if (done.size && pick.info < MIN_INFO) return null;
        // sąsiednie rangi mówią prawie to samo, więc bierzemy najbliższe słowo z gotową definicją
        const near = [...free].sort((a, b) => Math.abs(a.rank - pick.rank) - Math.abs(b.rank - pick.rank)).slice(0, 20).filter((w) => Math.abs(Math.log(w.rank / pick.rank)) < 0.3);
        const defs = new Map((await database.collection<DefinitionDoc>('definitions').find({lang, style: 'wordup', word: {$in: near.map((w) => w.word)}}).toArray()).map((d) => [d.word, d]));
        const word = near.find((w) => defs.has(w.word) && !isProperName(defs.get(w.word)!));
        if (word) {
            const check: DailyCheck = {def: defs.get(word.word)!, ...(pick.skill ? {skill: pick.skill} : {})};
            if (dailyChecks.size > 5000) dailyChecks.clear();
            dailyChecks.set(key, check);
            return check;
        }
        if (!prepared && near.length && budget.lexifyCalls > 0) { // najlepsze pytanie będzie gotowe na następny raz
            prepared = true;
            budget.lexifyCalls--;
            void lexifyDefine(near[0].word, lang);
        }
    }
    return null;
}

// Następne nowe słowa: najpierw kolejka użytkownika (np. z Readest — bez quick-checka),
// potem model znajomości słownictwa (vocab.ts). Uczeń nie czeka na AI: bierzemy słowa z gotową definicją, a brakujące
// powstają w tle na następne pobranie (do 2026-12-24 sesja czekała na nie do 14 s). Czekamy tylko, gdy nie ma żadnego gotowego.
async function nextNewDefinitions(database: Db, uid: ObjectId, lang: Lang, count: number, budget: { lexifyCalls: number }, excludedIds: string[] = [], useWeightOf?: (rank: number) => number): Promise<{def: DefinitionDoc; probe: boolean; probeSkill?: 'active'; queued?: QueuedMeta}[]> {
    if (count <= 0) return [];
    const list = await wordList(database, lang);
    const cardDocs = await database.collection<CardDoc>('srs_cards').find({userId: uid, lang}, {projection: {word: 1}}).toArray();
    const started = new Set(cardDocs.map((c) => c.word));
    const startedLower = new Set(cardDocs.map((c) => c.word.toLowerCase()));
    if (excludedIds.length) {
        const ids = excludedIds.filter((id) => ObjectId.isValid(id)).map((id) => new ObjectId(id));
        for (const d of await database.collection<DefinitionDoc>('definitions').find({_id: {$in: ids}}, {projection: {word: 1, lang: 1}}).toArray()) {
            if (lang === 'de' && d.lang !== 'de') continue; // kolejka na urządzeniu miesza języki: hiszpańskie "es" to nie niemieckie
            started.add(d.word);
            startedLower.add(d.word.toLowerCase());
        }
    }

    const result: {def: DefinitionDoc; probe: boolean; probeSkill?: 'active'; queued?: QueuedMeta}[] = [];
    const findDefinition = (word: string) => database.collection<DefinitionDoc>('definitions').findOne({lang, style: 'wordup', word});
    const prepare = (word: string) => {
        if (budget.lexifyCalls <= 0) return;
        budget.lexifyCalls--;
        void lexifyDefine(word, lang); // błędy zgłasza define.ts
    };

    // 1. Słowa z kolejki czytania / dodane ręcznie (FIFO) — wchodzą przed doborem z modelu, bez quick-checka
    const queuedRows = await database.collection<QueueDoc>('user_queue')
        .find({userId: uid, lang, status: 'pending'})
        .sort({addedAt: 1})
        .limit(count * 3)
        .toArray();

    // Niemiecki: "Es" po "es" to ta sama karta, ale "Essen" po "essen" już nie — rozstrzyga część mowy (case-duplicates.ts)
    const german = lang === 'de';
    const variants = german ? await spellingVariants(database, lang, list, [...started, ...queuedRows.map((q) => q.word)]) : new Map<string, CaseWord>();
    const taken = new Map<string, CaseWord[]>(); // pisownia małymi literami → formy zaczęte albo wybrane w tym wywołaniu
    const take = (w: CaseWord) => {
        const key = w.word.toLowerCase();
        taken.set(key, [...(taken.get(key) ?? []), w]);
    };
    const isTaken = (w: CaseWord) => german && (taken.get(w.word.toLowerCase()) ?? []).some((t) => isCaseDuplicate(lang, t, w));
    for (const word of started) {
        const known = variants.get(word);
        if (known) take(known);
    }

    for (const q of queuedRows) {
        if (result.length >= count) break;
        if (started.has(q.word) || (!german && startedLower.has(q.word.toLowerCase()))) continue;
        const def = await findDefinition(q.word);
        if (!def) {
            prepare(q.word);
            continue;
        }
        if (isTaken(def)) continue;
        started.add(def.word);
        startedLower.add(def.word.toLowerCase());
        take(def);
        result.push({
            def,
            probe: false,
            queued: {
                id: q._id!.toHexString(),
                source: q.source,
                ...(q.bookTitle ? {bookTitle: q.bookTitle} : {}),
                ...(q.contextSentence ? {contextSentence: q.contextSentence} : {}),
            },
        });
    }
    if (result.length >= count) return result;

    // 2. Resztę slotów dopełnia model (vocab.ts) z listy frekwencyjnej 50k
    const wordAt = new Map(list.map((w) => [w.rank, w.word]));
    const names = await properNames(database, lang);
    // druga pisownia tego samego słowa odpada przed losowaniem, żeby nie zajmowała slotu; z listy zostaje częstsza
    const listed = new Map<string, CaseWord[]>();
    const isSecondSpelling = (word: string) => {
        const w = variants.get(word);
        if (!w) return false;
        const key = word.toLowerCase();
        const before = listed.get(key) ?? [];
        if (isTaken(w) || before.some((b) => isCaseDuplicate(lang, b, w))) return true;
        listed.set(key, [...before, w]);
        return false;
    };
    const candidates = list.filter((w) => !started.has(w.word) && !names.has(w.word) && !isSecondSpelling(w.word)).map((w) => w.rank);
    const evidence = await vocabEvidence(database, uid, lang);
    const post = useWeightOf ? jointPosterior(evidence) : posterior(evidence);
    // oblane sprawdzenie = obserwacja "nie znasz" dla tego słowa (P ≈ b), zostaje w puli i czeka na swoją kolej
    const rankOfWord = new Map(list.map((w) => [w.word, w.rank]));
    const probes = evidence.filter((e) => e.kind === 'probe');
    const observedUse = new Map(probes.filter((e) => !e.ok && e.skill === 'active').map((e) => [e.rank, PROBE.b]));
    const observed = new Map(probes.filter((e) => !e.ok && e.skill !== 'active').map((e) => [e.rank, PROBE.b]));
    const noProbe = new Set(probes.map((e) => rankOfWord.get(e.word) ?? e.rank));
    const learnCost = await learnCostFor(database, uid, lang);
    const remaining = count - result.length;
    // z zapasem: część słów może nie mieć jeszcze definicji
    const missing: {word: string; probe: boolean; probeSkill?: 'active'}[] = [];
    for (const pick of chooseWords(post, candidates, remaining * 2, {learnCost, observed, noProbe, useWeight: useWeightOf, observedUse})) {
        // mamy komplet: idziemy dalej tylko po to, żeby przygotować definicje na następny raz
        const word = wordAt.get(pick.rank)!;
        const def = await findDefinition(word);
        if (!def) {
            missing.push({word, probe: pick.probe, probeSkill: pick.skill});
        } else if (isProperName(def)) { // definicja świeższa niż lista nazw
            names.add(def.word);
        } else if (result.length < count && !isTaken(def)) { // ponownie: definicja mogła powstać po zapytaniu o pisownie
            take(def);
            result.push({def, probe: pick.probe, ...(pick.skill ? {probeSkill: pick.skill} : {})});
        }
    }
    // pierwszy raz w tym języku: nie ma nic gotowego, więc czekamy na jedno słowo
    while (!result.length && missing.length && budget.lexifyCalls > 0) {
        const {word, probe, probeSkill} = missing.shift()!;
        budget.lexifyCalls--;
        const def = (await lexifyDefine(word, lang)) ? await findDefinition(word) : null;
        if (def && isProperName(def)) names.add(def.word);
        else if (def && !isTaken(def)) {
            take(def);
            result.push({def, probe, ...(probeSkill ? {probeSkill} : {})});
        }
    }
    for (const {word} of missing) prepare(word);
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
        memoryModel: user.memoryModel ?? null,
        reminder: {enabled: Boolean(user.reminder?.enabled), time: user.reminder?.time ?? DEFAULT_REMINDER_TIME, available: pushConfigured()},
    };
}

// ---- wieczorne przypomnienie (Web Push) ----
const DEFAULT_REMINDER_TIME = '21:30';
const timeSchema = z.string().refine((t) => parseTime(t) !== null, 'HH:MM');
const tzSchema = z.number().int().min(-900).max(900);

const subscribeBody = z.object({
    subscription: z.object({endpoint: z.url({protocol: /^https$/}).max(1000), keys: z.object({p256dh: z.string().max(200), auth: z.string().max(100)})}),
    time: timeSchema.default(DEFAULT_REMINDER_TIME),
    tz: tzSchema,
});

async function postPushSubscribe(req: FastifyRequest) {
    if (!pushConfigured()) throw Object.assign(new Error('Push is not configured'), {statusCode: 503});
    const body = subscribeBody.parse(req.body);
    if (!isAllowedPushEndpoint(body.subscription.endpoint)) {
        throw Object.assign(new Error('Unsupported push endpoint host'), {statusCode: 400});
    }
    const database = await db();
    const uid = userId(req);
    const now = new Date();
    const subs = database.collection<PushSubscriptionDoc>('push_subscriptions');
    const existing = await subs.findOne({endpoint: body.subscription.endpoint});
    if (existing && !existing.userId.equals(uid)) {
        throw Object.assign(new Error('Push endpoint already registered'), {statusCode: 409});
    }
    if (!existing && (await subs.countDocuments({userId: uid})) >= 10) {
        throw Object.assign(new Error('Maximum number of push devices reached (10)'), {statusCode: 429});
    }
    await subs.updateOne(
        {endpoint: body.subscription.endpoint, userId: uid},
        {$set: {keys: body.subscription.keys, updatedAt: now}, $setOnInsert: {endpoint: body.subscription.endpoint, userId: uid, createdAt: now}},
        {upsert: true},
    );
    await database.collection('users').updateOne({_id: uid}, {$set: {'reminder.enabled': true, 'reminder.time': body.time, 'reminder.tz': body.tz}});
    return getMe(req);
}

const unsubscribeBody = z.object({endpoint: z.string().max(1000).optional()});

async function postPushUnsubscribe(req: FastifyRequest) {
    const body = unsubscribeBody.parse(req.body ?? {});
    const database = await db();
    const uid = userId(req);
    const subs = database.collection('push_subscriptions');
    if (body.endpoint) await subs.deleteOne({userId: uid, endpoint: body.endpoint});
    // bez urządzeń albo wyłączone świadomie → przypomnienie wyłączone
    await database.collection('users').updateOne({_id: uid}, {$set: {'reminder.enabled': false}});
    return getMe(req);
}

const reminderBody = z.object({time: timeSchema, tz: tzSchema});

async function putReminder(req: FastifyRequest) {
    const body = reminderBody.parse(req.body);
    const database = await db();
    await database.collection('users').updateOne({_id: userId(req)}, {$set: {'reminder.time': body.time, 'reminder.tz': body.tz}, $unset: {'reminder.lastDay': ''}});
    return getMe(req);
}

async function postPushTest(req: FastifyRequest) {
    const uid = userId(req);
    enforceRate('push_test', uid, [{max: 5, windowMs: 3_600_000}], 'Too many test notifications, please try again later.');
    const sent = await sendToUser(await db(), uid, {title: 'lexidrift', body: 'Notifications work. See you this evening.', tag: 'ld-test'});
    return {sent};
}

const targetSchema = z.number().min(TARGET_MIN).max(TARGET_MAX).nullish(); // null = bez własnego celu
const settingsBody = z.object({
    nativeLanguage: langSchema.optional(),
    learningLanguages: z.array(langSchema).min(1).max(5).optional(),
    // zod 4: record z kluczem-enumem wymaga wszystkich kluczy — tu podaje się tylko uczone języki
    explainVia: z.partialRecord(langSchema, langSchema).optional(),
    newPerDay: z.number().int().min(0).max(100).optional(),
    newPerDayByLang: z.partialRecord(langSchema, z.number().int().min(0).max(100)).optional(),
    maxReviewsPerDay: z.number().int().min(10).max(1000).optional(),
    activeGoalByLang: z.partialRecord(langSchema, z.number().int().min(0).max(20_000)).optional(),
    balanceByLang: z.partialRecord(langSchema, z.number().min(BALANCE_MIN).max(BALANCE_MAX)).optional(),
    targetByLang: z.partialRecord(langSchema, z.object({active: targetSchema, passive: targetSchema})).optional(),
    studyPlan: studyPlanSchema.nullable().optional(), // null = wyłączony
    interests: z.array(z.string().trim().min(2).max(40)).max(MAX_INTERESTS).optional(),
    tone: z.string().trim().max(120).optional(),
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
    if (body.newPerDayByLang) set.newPerDayByLang = body.newPerDayByLang;
    if (body.maxReviewsPerDay !== undefined) set.maxReviewsPerDay = body.maxReviewsPerDay;
    if (body.activeGoalByLang) set.activeGoalByLang = body.activeGoalByLang;
    for (const [lang, balance] of Object.entries(body.balanceByLang ?? {})) set[`balanceByLang.${lang}`] = balance;
    if (body.studyPlan !== undefined) {
        // dni sprzed planu nie są zaległością
        const since = (await loadUser(database, uid)).studyPlan?.since ?? dayOf(new Date(), tzOf(req));
        set.studyPlan = body.studyPlan && {...body.studyPlan, since};
    }
    if (body.explainVia) set.explainVia = body.explainVia;
    if (body.tone !== undefined) set.tone = body.tone;
    if (body.interests) set.interests = body.interests.filter((t, i, all) => all.findIndex((x) => normalize(x) === normalize(t)) === i);
    const old = body.targetByLang || body.balanceByLang ? await loadUser(database, uid) : null;
    const before = old?.targetByLang ?? {};
    const moved = Object.entries(body.balanceByLang ?? {}).filter(([lang, b]) => b !== (old?.balanceByLang?.[lang as Lang] ?? BALANCE_DEFAULT)).map(([lang]) => lang);
    if (body.targetByLang) set.targetByLang = mergeTargets(before, body.targetByLang);
    await database.collection('users').updateOne({_id: uid}, {$set: set});
    if (old) {
        const user = await loadUser(database, uid);
        const {activeGoalByLang} = settingsOf(user);
        await reschedule(database, uid, before, await planFor(database, user), (lang) => activeGoalByLang[lang as Lang] ?? DEFAULT_ACTIVE_GOAL, user.memoryModel === dualVersion, moved);
    }
    return getMe(req);
}

// Jaką część zwykłego tekstu rozumiesz i ile z tego umiesz użyć: słowa z nauki według pamięci, reszta z krzywej słownictwa
async function knowledgeOf(database: Db, uid: ObjectId, lang: Lang, cards: CardDoc[], plan: Plan, now: Date): Promise<{coverage: Coverage; useChecks: {n: number; ok: number}}> {
    const {evidence, known, post, list} = await knownOf(database, uid, lang, cards, plan, now);
    const use = evidence.filter((e) => e.skill === 'active');
    return {coverage: coverage(post, list, known), useChecks: {n: use.length, ok: use.filter((e) => e.ok).length}};
}

// Co wiadomo o poszczególnych słowach (pamięć i oblane sprawdzenia) i krzywa dla całej reszty
async function knownOf(database: Db, uid: ObjectId, lang: Lang, cards: CardDoc[], plan: Plan, now: Date) {
    const evidence = await vocabEvidence(database, uid, lang);
    const known = new Map<string, KnownWord>();
    for (const e of evidence) if (e.kind === 'probe' && !e.ok) known.set(e.word, e.skill === 'active' ? {active: PROBE.b} : {passive: PROBE.b, active: PROBE.b});
    for (const c of cards) {
        if (!c.last_review) continue;
        const r = retrievability(c, now);
        const {passive, active} = c.dual ? chancesOf(plan, lang, c.dual, now) : {passive: r, active: null};
        known.set(c.word, {...(passive === null ? {} : {passive}), ...(active === null ? {} : {active})});
    }
    return {evidence, known, post: jointPosterior(evidence), list: await wordList(database, lang)};
}

// Mapa słów: ile i których słów rozumiesz i umiesz użyć, w każdym języku
async function getKnownWords(req: FastifyRequest) {
    const database = await db();
    const uid = userId(req);
    const user = await loadUser(database, uid);
    const {learningLanguages, activeGoalByLang} = settingsOf(user);
    const now = new Date();
    const cards = await database.collection<CardDoc>('srs_cards').find({userId: uid, lang: {$in: learningLanguages}}).toArray();
    const remembered = user.memoryModel === dualVersion ? await withMemory(database, uid, cards, (c) => goalOf(c.rank, activeGoalByLang[c.lang as Lang] ?? DEFAULT_ACTIVE_GOAL)) : cards;
    const plan = await planFor(database, user);
    return {langs: await Promise.all(learningLanguages.map(async (lang) => {
        const {known, post, list, evidence} = await knownOf(database, uid, lang, remembered.filter((c) => c.lang === lang), plan, now);
        const checks = evidence.filter((e) => e.kind === 'probe');
        const use = checks.filter((e) => e.skill === 'active').length;
        // słowa z nauki z ich własną szansą, na wykres obok krzywej
        const rankOf = new Map(list.map((w) => [w.word, w.rank]));
        const learned = remembered.filter((c) => c.lang === lang).flatMap((c): [string, number, number | null, number | null][] => {
            const rank = rankOf.get(c.word), k = known.get(c.word);
            return rank && k ? [[c.word, rank, k.passive ?? null, k.active ?? null]] : [];
        });
        return {lang, checks: {meaning: checks.length - use, use}, ...knownWords(post, list, known), learned};
    }))};
}

// Potrzeby języków liczymy raz dziennie: wymagają odtworzenia pamięci wszystkich słów
const needs = new Map<string, Record<'write' | 'listen', Record<string, number>>>();
export async function languageNeeds(database: Db, uid: ObjectId, day: string) {
    const user = await loadUser(database, uid);
    const {learningLanguages, activeGoalByLang} = settingsOf(user);
    const key = JSON.stringify([String(uid), day, learningLanguages, user.balanceByLang ?? {}]);
    const ready = needs.get(key);
    if (ready) return ready;
    const now = new Date();
    const cards = await database.collection<CardDoc>('srs_cards').find({userId: uid, lang: {$in: learningLanguages}}).toArray();
    const goal = (c: CardDoc) => goalOf(c.rank, activeGoalByLang[c.lang as Lang] ?? DEFAULT_ACTIVE_GOAL);
    const remembered = user.memoryModel === dualVersion ? await withMemory(database, uid, cards, goal) : cards;
    const plan = await planFor(database, user);
    const out: Record<'write' | 'listen', Record<string, number>> = {write: {}, listen: {}};
    for (const lang of learningLanguages) {
        const {coverage: known} = await knowledgeOf(database, uid, lang, remembered.filter((c) => c.lang === lang), plan, now);
        for (const kind of ['write', 'listen'] as const) out[kind][lang] = needOf(kind, known, user.balanceByLang?.[lang]);
    }
    if (needs.size > 1000) needs.clear();
    needs.set(key, out);
    return out;
}

export async function dayPlan(database: Db, uid: ObjectId, studyPlan: StudyPlan, tz: number, now = new Date()) {
    const today = dayOf(now, tz);
    const since = new Date(now.getTime() - 14 * DAY_MS);
    const [spent, need, finished, texts] = await Promise.all([
        spentSince(database, uid, dayOf(since, tz)), languageNeeds(database, uid, today),
        database.collection<EpisodeDoc>('episodes').find({userId: uid, 'result.finishedAt': {$gte: since}}, {projection: {'result.finishedAt': 1}}).toArray(),
        database.collection<WritingDoc>('writings').find({userId: uid, createdAt: {$gte: since}}, {projection: {lang: 1, createdAt: 1}}).toArray(),
    ]);
    return planDay(studyPlan, spent, today, need, finished.map((e) => dayOf(e.result!.finishedAt, tz)), texts.map((t) => ({day: dayOf(t.createdAt, tz), lang: t.lang})));
}

async function getPlan(req: FastifyRequest) {
    const database = await db();
    const user = await loadUser(database, userId(req));
    if (!user.studyPlan) return {plan: null};
    const tz = tzOf(req);
    const now = new Date();
    const day = await dayPlan(database, user._id, user.studyPlan, tz, now);
    // odcinek, który już czeka: najpierw w języku z planu, potem tam, gdzie słuchanie da najwięcej. Nowy tylko wtedy, gdy nie ma żadnego.
    const need = (await languageNeeds(database, user._id, dayOf(now, tz))).listen;
    const wanted = (lang: string) => (lang === day.listen.lang ? Infinity : need[lang]);
    const waiting = (await database.collection<EpisodeDoc>('episodes').find({userId: user._id, lang: {$in: settingsOf(user).learningLanguages}, status: 'ready', result: null}, {projection: {title: 1, lang: 1}}).sort({createdAt: -1}).toArray())
        .reduce<{_id?: ObjectId; title: string; lang: string} | null>((best, e) => (!best || wanted(e.lang) > wanted(best.lang) ? e : best), null);
    return {plan: {
        ...day, listen: {...day.listen, lang: waiting?.lang ?? day.listen.lang, episode: waiting ? {id: String(waiting._id), title: waiting.title} : null},
        reviews: await reviewLimit(database, user, settingsOf(user).maxReviewsPerDay, startOfDay(now, tz)),
    }};
}

async function postStudyTime(req: FastifyRequest) {
    await saveStudyTime(await db(), userId(req), studyTimeSchema.parse(req.body), dayOf(new Date(), tzOf(req)));
    return {ok: true};
}

// Suwaki celów: ile powtórek dziennie oznacza każdy cel i jak trafne są prognozy
async function getTargets(req: FastifyRequest) {
    const database = await db();
    const user = await loadUser(database, userId(req));
    const {learningLanguages, activeGoalByLang} = settingsOf(user);
    const now = new Date();
    const tz = tzOf(req);
    const [{calibration, check}, cards, recent] = await Promise.all([
        calibrationFor(database, user._id, user.memoryModel),
        database.collection<CardDoc>('srs_cards').find({userId: user._id, lang: {$in: learningLanguages}}).toArray(),
        database.collection('srs_reviews').find({userId: user._id, committed: true, stateBefore: {$ne: State.New}, reviewedAt: {$gte: new Date(now.getTime() - 14 * DAY_MS)}},
            {projection: {reviewedAt: 1}}).toArray(),
    ]);
    const byDay = new Map<number, number>();
    for (const r of recent) {
        const day = startOfDay(r.reviewedAt, tz).getTime();
        byDay.set(day, (byDay.get(day) ?? 0) + 1);
    }
    const days = [...byDay.values()].sort((a, b) => a - b);
    const goal = (c: CardDoc) => goalOf(c.rank, activeGoalByLang[c.lang as Lang] ?? DEFAULT_ACTIVE_GOAL);
    const remembered = user.memoryModel === dualVersion ? await withMemory(database, user._id, cards, goal) : cards;
    const plan: Plan = {targets: user.targetByLang ?? {}, calibration, balance: user.balanceByLang};
    return {
        groups: targetGroups(remembered, plan, goal, endOfDay(now, tz)),
        knowledge: await Promise.all(learningLanguages.map(async (lang) => ({
            lang, balance: user.balanceByLang?.[lang] ?? BALANCE_DEFAULT,
            ...await knowledgeOf(database, user._id, lang, remembered.filter((c) => c.lang === lang), plan, now),
            shares: useShares(remembered.filter((c) => c.lang === lang && goal(c) === 'use'), plan, now),
        }))),
        usualPerDay: days[Math.floor(days.length / 2)] ?? null, check,
    };
}

const sessionQuery = z.object({
    limit: z.coerce.number().int().min(1).max(60).default(20),
    // karty, które frontend już ma w kolejce (nie wysyłamy ich drugi raz)
    exclude: z.string().max(4000).default(''),
    // nowe słowa w kolejce, jeszcze niezapisane (np. "es:2,ru:1") — liczą się do dziennego limitu
    pending: z.string().max(200).default(''),
    // opcjonalne skupienie na jednym języku bez zmiany ustawień konta
    lang: langSchema.optional(),
    // powtórki ponad dzienny limit, o które uczeń poprosił dzisiaj
    extra: z.coerce.number().int().min(0).max(1000).default(0),
});

type SessionItem = {
    dualRecall?: boolean;
    kind: 'review' | 'new' | 'practice'; lang: string; mode: string; goal: Goal; dueAt?: string;
    card?: { state: number; stability: number; reps: number; lapses: number; retrievability: number };
    explain: { via: Lang; mono: boolean };
    definition: ReturnType<typeof publicDefinition>;
    probe?: boolean;
    probeSkill?: 'active'; // sprawdzenie, czy umiesz użyć słowa
    queued?: QueuedMeta;
};

function parsePending(text: string): Record<string, number> {
    const out: Record<string, number> = {};
    for (const part of text.split(',')) {
        const [lang, n] = part.split(':');
        if (lang && Number(n) > 0) out[lang] = Number(n);
    }
    return out;
}

// Karty z lokalnej kolejki klienta, które są już zrobione na dziś (np. na telefonie): mają kartę FSRS z terminem po dzisiejszym dniu.
async function staleCardIds(database: Db, uid: ObjectId, ids: string[], dueBy: Date): Promise<string[]> {
    const oids = ids.filter((id) => ObjectId.isValid(id)).map((id) => new ObjectId(id));
    if (!oids.length) return [];
    const rows = await database.collection<CardDoc>('srs_cards')
        .find({userId: uid, definitionId: {$in: oids}, due: {$gte: dueBy}}, {projection: {definitionId: 1}}).toArray();
    return rows.map((r) => r.definitionId.toHexString());
}

const sessionSyncBody = z.object({ids: z.array(z.string().max(64)).max(500), lang: langSchema.optional(), extra: z.number().int().min(0).max(1000).default(0)});

// Kolejka na urządzeniu żyje cały dzień: wpisy poprawione w tym czasie muszą do niej dotrzeć ("hast" = "has" wracało po poprawce)
async function correctedDefinitions(database: Db, ids: string[], now: Date) {
    const changed = await database.collection('definition_revisions').distinct('definitionId', {definitionId: {$in: ids.filter((id) => ObjectId.isValid(id)).map((id) => new ObjectId(id))}, status: 'fixed', at: {$gte: new Date(now.getTime() - 2 * DAY_MS)}});
    return changed.length ? (await database.collection<DefinitionDoc>('definitions').find({_id: {$in: changed}}).toArray()).map(publicDefinition) : [];
}

// Lekkie uzgodnienie kolejki po powrocie do aplikacji: bez dobierania nowych kart i bez wywołań AI/lexify
async function postSessionSync(req: FastifyRequest) {
    const {ids, lang: focusLang, extra} = sessionSyncBody.parse(req.body);
    const database = await db();
    const uid = userId(req);
    const user = await loadUser(database, uid);
    const {learningLanguages} = settingsOf(user);
    const activeLangs = focusLang && learningLanguages.includes(focusLang) ? [focusLang] : learningLanguages;
    const now = new Date();
    const tz = tzOf(req);
    const dueBy = endOfDay(now, tz);
    const maxReviewsPerDay = await reviewLimit(database, user, settingsOf(user).maxReviewsPerDay, startOfDay(now, tz));
    const [staleIds, load, today, notes, definitions] = await Promise.all([
        staleCardIds(database, uid, ids, dueBy),
        reviewLoad(database, uid, {langs: activeLangs, dayStart: startOfDay(now, tz), dayEnd: dueBy, max: maxReviewsPerDay, extra}),
        todayCounters(database, uid, startOfDay(now, tz)),
        notesFor(database, uid, ids),
        correctedDefinitions(database, ids, now),
    ]);
    return {staleIds, stats: {dueTotal: load.left, postponed: load.postponed}, today, notes, definitions};
}

async function getSession(req: FastifyRequest) {
    const {limit, exclude, pending, lang: focusLang, extra} = sessionQuery.parse(req.query);
    const excluded = exclude.split(',').filter(Boolean);
    const pendingNew = parsePending(pending);
    const database = await db();
    const uid = userId(req);
    const user = await loadUser(database, uid);
    // cicha synchronizacja z Readest (max raz na 60 s, nie blokuje sesji w razie błędu)
    if (readestConfigured()) {
        // wolny Readest nie wstrzymuje nauki: po sekundzie idziemy dalej, słowa dojdą przy następnym pobraniu
        const sync = syncReadestForUser(database, uid, user.email).catch((e) => req.log.warn({err: e}, 'readest sync failed'));
        await Promise.race([sync, new Promise((resolve) => setTimeout(resolve, 1000))]);
    }
    const {learningLanguages, nativeLanguage, newPerDay, newPerDayByLang, explainVia, activeGoalByLang} = settingsOf(user);
    const goal = (c: {lang: string; rank: number}) => goalOf(c.rank, activeGoalByLang[c.lang as Lang] ?? DEFAULT_ACTIVE_GOAL);
    const activeLangs = focusLang && learningLanguages.includes(focusLang) ? [focusLang] : learningLanguages;
    const mature = await maturePerLang(database, uid);
    const now = new Date();
    const tz = tzOf(req);
    const dueBy = endOfDay(now, tz);
    const cards = database.collection<CardDoc>('srs_cards');

    // zaległe (wszystko z dzisiejszą datą); najpierw te najbliższe zapomnienia (najniższe R wg FSRS)
    const today = startOfDay(now, tz);
    const maxReviewsPerDay = await reviewLimit(database, user, settingsOf(user).maxReviewsPerDay, today);
    const load = await reviewLoad(database, uid, {langs: activeLangs, dayStart: today, dayEnd: dueBy, max: maxReviewsPerDay, extra});
    const excludedIds = new Set(excluded);
    const allDue = await cards.find({userId: uid, lang: {$in: activeLangs}, due: {$lt: dueBy}}).toArray();
    const dueCandidates = allDue.filter((c) => !excludedIds.has(c.definitionId.toHexString()));
    // powtórki czekające już w kolejce na urządzeniu też mieszczą się w limicie
    const reviewSlots = Math.max(0, load.left - (allDue.length - dueCandidates.length));
    const dualSession = user.memoryModel === dualVersion;
    const remembered = dualSession ? await withMemory(database, uid, dueCandidates, goal) : dueCandidates;
    const plan = dualSession || Object.keys(user.targetByLang ?? {}).length ? await planFor(database, user) : null;
    const dueCards = remembered
        .map(c => {
            const q = dualSession && c.dual ? question(c.dual, now, goal(c), false, gainFor(plan!, c.lang)) : undefined;
            // najpierw słowa, na których zyskasz najwięcej: częstość (prawo Zipfa) × brakująca znajomość
            const value = dualSession && c.dual ? bestGain(goal(c) === 'use' ? gainFor(plan!, c.lang)(c.dual, now)
                : {meaning: 1 - (chancesOf(plan!, c.lang, c.dual, now).passive ?? 0), use: 0}) / c.rank : 0;
            return {c, value, r:q?.r ?? retrievability(c, now), target:q?.mode === 'recognize' ? RETENTION.understand : requiredChance(plan, c.lang, goal(c))};
        })
        .sort((a,b) => b.value - a.value || a.r / a.target - b.r / b.target || a.c.rank - b.c.rank)
        .slice(0, Math.min(limit, reviewSlots));

    // W eksperymencie zaległość mierzymy w dniach powtórek przy limicie użytkownika.
    const throttle = dualSession ? maxReviewsPerDay / Math.max(1, maxReviewsPerDay + load.postponed)
        : load.waiting > 100 ? 0 : load.waiting > 50 ? 0.5 : 1;
    const budget = {lexifyCalls: MAX_LEXIFY_CALLS_PER_SESSION};
    const newLeft: Record<string, number> = {};
    const freshDefs: {def: DefinitionDoc; probe: boolean; probeSkill?: 'active'; queued?: QueuedMeta}[] = [];
    const freeSlots = Math.max(0, limit - dueCards.length);
    const perLangSlots = Math.max(1, Math.ceil(Math.max(freeSlots, Math.ceil(limit * 0.3)) / activeLangs.length));
    for (const lang of activeLangs) {
        const introducedToday = await cards.countDocuments({userId: uid, lang, createdAt: {$gte: today}})
            + await database.collection('srs_reviews').countDocuments({userId: uid, lang, probe: true, correct: false, reviewedAt: {$gte: today}});
        const langLimit = newPerDayByLang[lang] ?? newPerDay;
        const useWeightAt = (rank: number) => (goal({lang, rank}) === 'use' ? useWeight(user.balanceByLang?.[lang]) : 0);
        const checked = new Set(dualSession ? (await database.collection('srs_reviews').distinct('definitionId', {userId: uid, lang, probe: true, reviewedAt: {$gte: today}})).map(String) : []);
        const check = dualSession ? await dailyCheck(database, uid, lang, today, budget, excluded, checked, (rank) => useWeightAt(rank) > 0) : null;
        const checkWaits = check !== null && excluded.includes(check.def._id.toHexString()); // już w kolejce na urządzeniu
        if (check && !checkWaits) freshDefs.push({def: check.def, probe: true, ...(check.skill ? {probeSkill: check.skill} : {})});
        // sprawdzenia nie zabierają miejsca nowym słowom
        const pending = Math.max(0, introducedToday + (pendingNew[lang] ?? 0) - Math.min(MAX_CHECKS, checked.size) - (checkWaits ? 1 : 0));
        const allowance = dualSession ? Math.max(0, Math.round(langLimit * throttle) - pending)
            : Math.floor(Math.max(0, langLimit - pending) * throttle);
        newLeft[lang] = allowance;
        const defs = await nextNewDefinitions(database, uid, lang, Math.min(allowance, perLangSlots), budget, check ? [...excluded, check.def._id.toHexString()] : excluded,
            dualSession ? useWeightAt : undefined);
        freshDefs.push(...defs.filter((d) => !excluded.includes(d.def._id.toHexString())).slice(0, Math.min(allowance, perLangSlots)));
    }

    const defIds = dueCards.map(({c}) => c.definitionId);
    const dueDefs = new Map((await database.collection<DefinitionDoc>('definitions').find({_id: {$in: defIds}}).toArray())
        .map((d) => [d._id.toHexString(), d]));

    const reviewItems = dueCards.flatMap(({c, r}) => {
        const def = dueDefs.get(c.definitionId.toHexString());
        if (!def) return [];
        return [{
            kind: 'review' as const, dualRecall: dualSession, lang: c.lang, mode: dualSession && c.dual
                ? question(c.dual, now, goal(c), isFunctionWord(def.examples), gainFor(plan!, c.lang)).mode
                : modeFor(c, isFunctionWord(def.examples), goal(c)), goal: goal(c), dueAt: c.due.toISOString(),
            card: {state: c.state, stability: c.stability, reps: c.reps, lapses: c.lapses, retrievability: r},
            explain: explainFor(c.lang as Lang, explainVia[c.lang as Lang], c, mature[c.lang] ?? 0),
            definition: publicDefinition(def),
        }];
    });
    const newItems = freshDefs.map(({def: d, probe, probeSkill, queued}) => ({
        kind: 'new' as const, dualRecall: dualSession, lang: d.lang, mode: 'learn' as const, goal: goal(d), probe, ...(probeSkill ? {probeSkill} : {}),
        ...(queued ? {queued} : {}),
        explain: explainFor(d.lang, explainVia[d.lang], null, mature[d.lang] ?? 0),
        definition: publicDefinition(d),
    }));

    return {
        nativeLanguage, learningLanguages, explainVia,
        items: await withNotes(database, uid, interleave<SessionItem>(reviewItems, newItems).slice(0, limit)),
        stats: {dueTotal: load.left, postponed: load.postponed, newPaused: throttle === 0, newLeft},
        staleIds: await staleCardIds(database, uid, excluded, dueBy),
        today: await todayCounters(database, uid, today),
        latency: await medianLatencies(database, uid),
    };
}

// Dogrywka: dzisiejsze słabe słowa (scope=today) albo aktywne "pijawki" (scope=leeches). Bez wpływu na FSRS.
// Pijawki wychodzą z listy automatycznie: albo gdy FSRS podbije stabilność do ≥ 14 dni,
// albo gdy ostatnie 3 zapisane powtórki (committed) były bezbłędne — historyczne lapses nie skazują karty na zawsze.
const LEECH_GRADUATION_STABILITY = 14;
const LEECH_CLEAN_STREAK = 3;

const practiceQuery = z.object({
    limit: z.coerce.number().int().min(1).max(60).default(20),
    exclude: z.string().max(4000).default(''),
    scope: z.enum(['today', 'leeches']).default('today'),
    lang: langSchema.optional(),
});

async function getPractice(req: FastifyRequest) {
    const {limit, exclude, scope, lang: focusLang} = practiceQuery.parse(req.query);
    const excluded = new Set(exclude.split(',').filter(Boolean));
    const database = await db();
    const uid = userId(req);
    const user = await loadUser(database, uid);
    const {learningLanguages, nativeLanguage, explainVia, activeGoalByLang} = settingsOf(user);
    const activeLangs = focusLang && learningLanguages.includes(focusLang) ? [focusLang] : learningLanguages;
    const mature = await maturePerLang(database, uid);
    const allCards = await database.collection<CardDoc>('srs_cards').find({userId: uid, lang: {$in: activeLangs}}).toArray();
    const cardsById = new Map(allCards.map((c) => [c.definitionId.toHexString(), c]));

    let pickedIds: ObjectId[] = [];
    let weakTotal = 0;

    if (scope === 'leeches') {
        const candidates = allCards.filter(
            (c) => c.state !== State.New && c.reps >= 2 && c.stability < LEECH_GRADUATION_STABILITY && (c.lapses >= 2 || c.difficulty >= 8),
        );
        const recent = candidates.length
            ? await database.collection<{ definitionId: ObjectId; correct: boolean }>('srs_reviews')
                .find(
                    {
                        userId: uid,
                        definitionId: {$in: candidates.map((c) => c.definitionId)},
                        committed: true,
                        correct: {$in: [true, false]},
                    },
                    {projection: {definitionId: 1, correct: 1}},
                )
                .sort({reviewedAt: -1})
                .toArray()
            : [];
        const streakByDef = new Map<string, boolean[]>();
        for (const r of recent) {
            const k = r.definitionId.toHexString();
            const arr = streakByDef.get(k);
            if (!arr) streakByDef.set(k, [r.correct]);
            else if (arr.length < LEECH_CLEAN_STREAK) arr.push(r.correct);
        }
        const liveLeeches = candidates
            .filter((c) => {
                const last = streakByDef.get(c.definitionId.toHexString());
                return !(last && last.length >= LEECH_CLEAN_STREAK && last.every(Boolean));
            })
            .sort((a, b) => a.stability - b.stability || b.difficulty - a.difficulty);
        weakTotal = liveLeeches.length;
        pickedIds = liveLeeches
            .filter((c) => !excluded.has(c.definitionId.toHexString()))
            .slice(0, limit)
            .map((c) => c.definitionId);
    } else {
        const today = startOfDay(new Date(), tzOf(req));
        const rows = await database.collection('srs_reviews').aggregate<{ _id: ObjectId; answers: number; wrong: number; avgScore: number; hinted: number }>([
            {$match: {userId: uid, reviewedAt: {$gte: today}, correct: {$in: [true, false]}, lang: {$in: activeLangs}}},
            {$group: {
                _id: '$definitionId', answers: {$sum: 1},
                wrong: {$sum: {$cond: ['$correct', 0, 1]}},
                hinted: {$sum: {$cond: [{$gt: ['$hintLevel', 0]}, 1, 0]}},
                avgScore: {$avg: '$score'},
            }},
            {$match: {$or: [{wrong: {$gt: 0}}, {hinted: {$gt: 0}}, {avgScore: {$lt: 0.75}}]}},
            {$sort: {wrong: -1, avgScore: 1}},
        ]).toArray();
        weakTotal = rows.length;
        pickedIds = rows.filter((r) => !excluded.has(r._id.toHexString())).slice(0, limit).map((r) => r._id);
    }

    const defs = new Map((await database.collection<DefinitionDoc>('definitions').find({_id: {$in: pickedIds}}).toArray())
        .map((d) => [d._id.toHexString(), d]));
    const items = pickedIds.flatMap((id) => {
        const def = defs.get(id.toHexString());
        if (!def) return [];
        const card = cardsById.get(id.toHexString()) ?? null;
        const goal = goalOf(def.rank, activeGoalByLang[def.lang] ?? DEFAULT_ACTIVE_GOAL);
        const functionWord = isFunctionWord(def.examples);
        return [{
            kind: 'practice' as const, lang: def.lang, goal, mode: card ? modeFor(card, functionWord, goal) : functionWord ? 'chunk' : 'recognize',
            card: card ? {state: card.state, stability: card.stability, reps: card.reps, lapses: card.lapses, retrievability: retrievability(card, new Date())} : undefined,
            explain: explainFor(def.lang, explainVia[def.lang], card, mature[def.lang] ?? 0),
            definition: publicDefinition(def),
        }];
    });
    return {nativeLanguage, learningLanguages, explainVia, items: await withNotes(database, uid, interleave<SessionItem>(items, [])), weakTotal, scope};
}

// Liczniki dnia z bazy (przetrwają odświeżenie i zmianę urządzenia)
async function todayCounters(database: Db, uid: ObjectId, today: Date) {
    const reviews = database.collection('srs_reviews');
    const [answers, correct, newWords, finished, minutes, writing] = await Promise.all([
        reviews.countDocuments({userId: uid, reviewedAt: {$gte: today}, correct: {$in: [true, false]}}),
        reviews.countDocuments({userId: uid, reviewedAt: {$gte: today}, correct: true}),
        database.collection('srs_cards').countDocuments({userId: uid, createdAt: {$gte: today}}),
        reviews.distinct('definitionId', {userId: uid, reviewedAt: {$gte: today}, committed: true, mode: {$ne: 'write'}}).then((ids) => ids.length),
        reviews.aggregate<{ ms: number }>([
            {$match: {userId: uid, reviewedAt: {$gte: today}, correct: {$in: [true, false]}, mode: {$ne: 'write'}}},
            {$group: {_id: null, ms: {$sum: {$min: ['$timeTakenMs', 120_000]}}}},
        ]).toArray().then((r) => (r[0]?.ms ?? 0) / 60_000),
        database.collection<WritingDoc>('writings').find({userId: uid, createdAt: {$gte: today}}, {projection: {activeMs: 1}}).toArray()
            .then((r) => r.reduce((s, w) => s + w.activeMs, 0) / 60_000),
    ]);
    return {answers, correct, newWords, finished, minutes: Math.round((minutes + writing) * 10) / 10};
}

// Mediana Twojego czasu odpowiedzi (na znak) per język+tryb (np. ru:chunk) z fallbackiem na sam tryb.
// Dzięki temu rosyjski (cyrylica) ma własny punkt odniesienia i nie jest karany względem języków łacińskich.
async function medianLatencies(database: Db, uid: ObjectId): Promise<Record<string, number>> {
    const rows = await database.collection<{ lang?: string; mode: string; latencyNorm?: number }>('srs_reviews')
        .find({userId: uid, correct: true, hintLevel: 0, latencyNorm: {$gt: 0}}, {projection: {lang: 1, mode: 1, latencyNorm: 1}})
        .sort({reviewedAt: -1}).limit(600).toArray();
    const byKey = new Map<string, number[]>();
    const add = (key: string, val: number) => {
        const list = byKey.get(key);
        if (list) list.push(val);
        else byKey.set(key, [val]);
    };
    for (const r of rows) {
        add(r.mode, r.latencyNorm!);
        if (r.lang) add(`${r.lang}:${r.mode}`, r.latencyNorm!);
    }
    const out: Record<string, number> = {};
    for (const [key, values] of byKey) {
        if (values.length < 8) continue;
        const sorted = [...values].sort((a, b) => a - b);
        out[key] = sorted[Math.floor(sorted.length / 2)];
    }
    return out;
}

const isoDate = z.string().refine((s) => !Number.isNaN(Date.parse(s)), 'Invalid ISO timestamp');

const reviewBody = z.object({
    definitionId: z.string(),
    mode: z.enum(['learn', 'recognize', 'produce', 'cloze', 'chunk', 'write']),
    // event: zwykła odpowiedź albo zdarzenie bez oceny (obejrzenie nowego słowa, pominięcie karty)
    event: z.enum(['answer', 'seen', 'skip', 'invalid']).default('answer'),
    correct: z.boolean().optional(),
    hintLevel: z.number().min(0).max(1).default(0),
    answer: z.string().max(300).optional(),
    expected: z.string().max(300).optional(),
    // Czas odpowiedzi i telemetria: przycinamy zbyt duże wartości zamiast odrzucać 400,
    // żeby karta pozostawiona otwarta przez dobę nie blokowała zapisu odpowiedzi.
    timeTakenMs: z.number().min(0).default(0).transform((v) => Math.min(v, 3_600_000)),
    // pełna telemetria czasu na karcie (opcjonalna dla kompatybilności ze starszą PWA):
    // shownAt = pokazanie gotowej karty, answeredAt = kliknięcie Check, wallTimeMs = czas zegarowy,
    // pausedMs / pauseCount = przerwy wykryte przez stoper (zakładka/blur/uśpienie/bezczynność)
    shownAt: isoDate.optional(),
    answeredAt: isoDate.optional(),
    wallTimeMs: z.number().min(0).optional().transform((v) => (v === undefined ? undefined : Math.min(v, 86_400_000))),
    pausedMs: z.number().min(0).optional().transform((v) => (v === undefined ? undefined : Math.min(v, 86_400_000))),
    pauseCount: z.number().int().min(0).optional().transform((v) => (v === undefined ? undefined : Math.min(v, 10_000))),
    // true = ta odpowiedź idzie do FSRS (pierwsza próba dnia albo zakończenie nauki nowego słowa)
    commit: z.boolean().default(true),
    // true = dogrywka (leeches / drill), bez wpływu na harmonogram FSRS
    practice: z.boolean().optional(),
    // ocena narzucona przez sesję (np. nowe słowo: liczba błędów w sesji), inaczej liczona z odpowiedzi
    rating: z.number().int().min(1).max(4).optional(),
    // dane do późniejszej optymalizacji odstępów w sesji
    sessionId: z.string().max(64).optional(),
    attempt: z.number().int().min(0).max(1000).optional(),
    gapCards: z.number().int().min(0).max(10_000).optional(),
    // po >24 h to już nie jest odstęp w ramach jednej sesji — zapisujemy null zamiast 400
    gapMs: z.number().min(0).optional().transform((v) => (v === undefined || v > 86_400_000 ? null : v)),
    variant: z.string().max(32).optional(),
    // co dokładnie było na ekranie: bez tego nie da się później sprawdzić, czy "błąd" był błędem
    prompt: z.string().max(500).optional(),
    shownTranslation: z.string().max(500).optional(),
    judgement: z.object({grammatical:z.boolean(), sameMeaning:z.boolean(), targetHit:z.boolean()}).optional(),
    // skąd było zdanie: potrzebne do porównania, które lepiej uczą
    sentenceSource: z.enum(['everyday', 'interest', 'own', 'examples']).optional(),
    // pierwsze zetknięcie z nowym słowem jako pytanie (bez nauki) — dowód dla modelu znajomości słownictwa
    probe: z.boolean().optional(),
    probeSkill: z.literal('active').optional(), // próba użycia; brak = próba rozumienia (też `chunk` na starym modelu pamięci)
    // identyfikator odpowiedzi nadany przez aplikację: ponowienie z tym samym id zwraca zapisany wynik
    clientEventId: z.string().min(8).max(64).optional(),
    // odpowiedź czekała na telefonie/komputerze na powrót sieci: liczy się chwila odpowiedzi (answeredAt), nie wysłania
    delayed: z.boolean().optional(),
});

// ponowienie może przyjść, gdy pierwsze żądanie jeszcze trwa (timeout po stronie klienta) — czekamy na jego wynik
const reviewsInFlight = new Map<string, ReturnType<typeof saveReview>>();

export function recordObservation(uid: ObjectId, o: {
    definitionId:string; mode:string; answer:string; expected?:string; correct:boolean; assisted:boolean;
    grammar:boolean; commit:boolean; clientEventId:string;
}) {
    return recordReview(uid, reviewBody.parse({...o, practice: !o.commit,
        hintLevel: o.assisted ? 1 : 0, variant: o.grammar ? 'grammar' : o.correct ? 'correct' : 'lexical',
        rating: !o.correct ? Rating.Again : o.grammar || o.assisted ? Rating.Hard : Rating.Good}));
}

async function postReview(req: FastifyRequest) {
    const body = reviewBody.parse(req.body);
    return recordReview(userId(req), body);
}

function recordReview(uid: ObjectId, body: z.infer<typeof reviewBody>) {
    if (!body.clientEventId) return saveReview(uid, body);
    const key = `${uid.toHexString()}:${body.clientEventId}`;
    const running = reviewsInFlight.get(key);
    if (running) return running;
    const saving = saveReview(uid, body).finally(() => reviewsInFlight.delete(key));
    reviewsInFlight.set(key, saving);
    return saving;
}

const MAX_REVIEW_DELAY_MS = 7 * 86_400_000;

// Chwila odpowiedzi dla FSRS. Zegar klienta ograniczamy: nie w przyszłości, nie dawniej niż tydzień, nie przed poprzednią powtórką.
function reviewTime(body: {delayed?: boolean; answeredAt?: string}, lastReview: Date | undefined): Date {
    const now = Date.now();
    if (!body.delayed || !body.answeredAt) return new Date(now);
    const earliest = Math.max(now - MAX_REVIEW_DELAY_MS, lastReview?.getTime() ?? 0);
    return new Date(Math.min(now, Math.max(earliest, new Date(body.answeredAt).getTime())));
}

function reviewResult(score: number | null, rating: number, committed: boolean, card: CardDoc | null) {
    return {
        score, rating, committed,
        card: card ? {state: card.state, stability: card.stability, due: card.due.toISOString(), reps: card.reps, lapses: card.lapses} : null,
    };
}

// Co odpowiedź zmieni w karcie: ocena, nowa pamięć i termin. Niczego nie zapisuje, więc liczy z tego i zapis, i podgląd przed "Next".
async function planReview(database: Db, uid: ObjectId, body: z.infer<typeof reviewBody>, definition: DefinitionDoc) {
    const answerLength = (body.expected ?? body.answer ?? definition.word).length;
    const medians = await medianLatencies(database, uid);
    const medianLatency = medians[`${definition.lang}:${body.mode}`] ?? medians[body.mode] ?? DEFAULT_MEDIAN_LATENCY;
    const score = body.correct === undefined ? null : scoreAnswer({
        correct: body.correct, hintLevel: body.hintLevel, timeTakenMs: body.timeTakenMs, answerLength, medianLatency,
    });
    const rating = (body.rating ?? (score === null ? Rating.Good : ratingFromScore(score))) as Grade;

    const cards = database.collection<CardDoc>('srs_cards');
    const definitionOid = definition._id;
    const existing = await cards.findOne({userId: uid, definitionId: definitionOid});
    const now = reviewTime(body, existing?.last_review);
    const user = await loadUser(database, uid);
    const dual = user.memoryModel === dualVersion;
    const {activeGoalByLang} = settingsOf(user);
    const goal = goalOf(definition.rank, activeGoalByLang[definition.lang] ?? DEFAULT_ACTIVE_GOAL);
    let memory: Pair = existing?.dual ?? {};
    // Pierwsza odpowiedź po włączeniu modelu odtwarza historię bez masowej migracji.
    if (dual && existing && !existing.dual) {
        const rows = await database.collection<Observation>('srs_reviews').find(
            {userId: uid, definitionId: definitionOid, committed: true} as object,
            {projection: {mode:1, reviewedAt:1, rating:1, committed:1}},
        ).sort({reviewedAt:1, _id:1}).toArray();
        for (const row of rows) memory = replayStep(memory, row, goal);
        if (!memory.active && !memory.passive) memory = {passive: toFsrsCard(existing, now), active: toFsrsCard(existing, now)};
    }
    const forecast = dual ? {model: dualVersion, passive: probability(memory.passive, now), active: probability(memory.active, now)} : undefined;
    const plan = await planFor(database, user);
    // Skalibrowana prognoza sprzed odpowiedzi: do porównania z FSRS na tych samych pytaniach
    const calibrated = forecast && Object.fromEntries((['passive', 'active'] as const).map((k) =>
        [k, forecast[k] === null ? null : realChance(plan.calibration[k], definition.lang, forecast[k])]));
    let doc: Omit<CardDoc, 'createdAt'> | null = null;
    if (body.commit && body.event === 'answer') {
        // Jeden termin na słowo, wyznaczony przez faktycznie ćwiczoną kompetencję.
        const updated = dual ? step(memory, body.mode, rating, now, goal, fitted) : undefined;
        const next = updated ? updated[productive(body.mode) ? 'active' : 'passive']! : review(existing, rating, now, goal);
        doc = {
            ...(updated ? {dual: updated} : {}),
            userId: uid, definitionId: definitionOid, lang: definition.lang, word: definition.word, rank: definition.rank,
            due: next.due, stability: next.stability, difficulty: next.difficulty, scheduled_days: next.scheduled_days,
            learning_steps: next.learning_steps,
            reps: dual ? (existing?.reps ?? 0) + 1 : next.reps,
            lapses: dual ? (existing?.lapses ?? 0) + Number(!!existing && rating === Rating.Again) : next.lapses,
            state: next.state, last_review: next.last_review, updatedAt: now,
        };
        Object.assign(doc, dueFor(doc, goal, plan), {fsrsDue: {due: next.due, scheduled_days: next.scheduled_days}}); // własny cel zmienia tylko termin
    }
    return {answerLength, medianLatency, score, rating, existing, now, dual, memory, forecast, calibrated, doc};
}

type Levels = Partial<Record<'passive' | 'active' | 'shared', [number, number]>>; // [stabilność w dniach, trudność 1-10]
function levelsOf(card: Pick<CardDoc, 'stability' | 'difficulty'> | null, pair: Pair | null): Levels {
    if (!pair) return card ? {shared: [card.stability, card.difficulty]} : {};
    return Object.fromEntries((['passive', 'active'] as const).flatMap((k) => pair[k] ? [[k, [pair[k]!.stability, pair[k]!.difficulty]]] : []));
}

// Skutek odpowiedzi widoczny na karcie, zanim uczeń kliknie "Next". Termin ma losowy rozrzut FSRS, więc po zapisie może się różnić o dzień lub kilka.
async function postReviewPreview(req: FastifyRequest) {
    const body = reviewBody.parse(req.body);
    const database = await db();
    const definition = await database.collection<DefinitionDoc>('definitions').findOne({_id: new ObjectId(body.definitionId)});
    if (!definition) throw Object.assign(new Error('Definition not found'), {statusCode: 404});
    const {score, rating, existing, now, dual, memory, doc} = await planReview(database, userId(req), body, definition);
    return {
        committed: doc !== null, score, rating, at: now.toISOString(), skill: productive(body.mode) ? 'active' : 'passive',
        before: {due: existing?.due.toISOString() ?? null, memory: levelsOf(existing, dual ? memory : null)},
        after: doc ? {due: doc.due.toISOString(), memory: levelsOf(doc, dual ? doc.dual ?? {} : null)} : null,
    };
}

async function saveReview(uid: ObjectId, body: z.infer<typeof reviewBody>) {
    const database = await db();
    if (body.clientEventId) {
        const done = await database.collection('srs_reviews').findOne({userId: uid, clientEventId: body.clientEventId});
        if (done) {
            const card = await database.collection<CardDoc>('srs_cards').findOne({userId: uid, definitionId: done.definitionId});
            return reviewResult(done.score, done.rating ?? Rating.Good, done.committed, card);
        }
    }
    const definition = await database.collection<DefinitionDoc>('definitions').findOne({_id: new ObjectId(body.definitionId)});
    if (!definition) throw Object.assign(new Error('Definition not found'), {statusCode: 404});

    const {answerLength, medianLatency, score, rating, existing, now, dual, memory, forecast, calibrated, doc} = await planReview(database, uid, body, definition);
    const cards = database.collection<CardDoc>('srs_cards');
    const definitionOid = definition._id;
    let card: CardDoc | null = existing;
    if (doc) {
        await cards.updateOne({userId: uid, definitionId: definitionOid}, {$set: doc, $setOnInsert: {createdAt: now}}, {upsert: true});
        card = {...doc, createdAt: existing?.createdAt ?? now};
        // oznacz słowo z kolejki (np. z Readest) jako rozpoczęte
        await database.collection<QueueDoc>('user_queue').updateMany(
            {userId: uid, lang: definition.lang, word: definition.word, status: 'pending'},
            {$set: {status: 'started', startedAt: now, updatedAt: now}},
        );
        // po dojrzeniu słowa (stabilność ≥ 21 dni) oznacz je jako mastered w Readest (w tle)
        if (card.stability >= 21 && readestConfigured()) {
            void loadUser(database, uid)
                .then((u) => markReadestMastered(database, uid, u.email, definition.lang, definition.word))
                .catch(() => {});
        }
    }
    await database.collection('srs_reviews').insertOne({
        userId: uid, definitionId: new ObjectId(body.definitionId), lang: definition.lang, word: definition.word,
        ...(forecast ? {forecast, calibrated} : {}),
        ...(body.judgement ? {judgement:body.judgement} : {}),
        mode: body.mode, event: body.event, correct: body.correct ?? null, hintLevel: body.hintLevel, answer: body.answer ?? null, expected: body.expected ?? null,
        timeTakenMs: body.timeTakenMs, answerLength, latencyNorm: body.correct ? normalizedLatency(body.timeTakenMs, answerLength) : null,
        shownAt: body.shownAt ? new Date(body.shownAt) : null,
        answeredAt: body.answeredAt ? new Date(body.answeredAt) : null,
        wallTimeMs: body.wallTimeMs ?? null,
        pausedMs: body.pausedMs ?? null,
        pauseCount: body.pauseCount ?? null,
        score, rating: body.event === 'answer' ? rating : null, committed: body.commit && body.event === 'answer',
        practice: body.practice ?? false, medianLatency,
        sessionId: body.sessionId ?? null, attempt: body.attempt ?? null, gapCards: body.gapCards ?? null,
        gapMs: body.gapMs ?? null, variant: body.variant ?? null, prompt: body.prompt ?? null, shownTranslation: body.shownTranslation ?? null, sentenceSource: body.sentenceSource ?? null, probe: body.probe ?? false,
        ...(body.probe && body.probeSkill ? {probeSkill: body.probeSkill} : {}), // sprawdzone użycie: osobna krzywa
        stateBefore: existing?.state ?? State.New, stateAfter: card?.state ?? State.New,
        // przewidywana przez FSRS szansa przypomnienia w chwili pytania (do wykresu kalibracji)
        retrievabilityBefore: forecast ? (productive(body.mode) ? forecast.active : forecast.passive)
            : existing && existing.state !== State.New ? retrievability(existing, now) : null,
        elapsedDaysBefore: existing?.last_review ? (now.getTime() - existing.last_review.getTime()) / 86_400_000 : null,
        stabilityBefore: existing?.stability ?? null, difficultyBefore: existing?.difficulty ?? null,
        difficultyAfter: card?.difficulty ?? null,
        ...(dual && body.commit && body.event === 'answer' && card?.dual ? {
            skillChanges: Object.fromEntries((['active', 'passive'] as const).map(skill => {
                const before = memory[skill], after = card.dual?.[skill];
                return [skill, [before?.stability ?? null, after?.stability ?? null, before?.difficulty ?? null, after?.difficulty ?? null]];
            })),
        } : {}),
        stabilityAfter: card?.stability ?? null, dueAfter: card?.due ?? null, reviewedAt: now,
        ...(body.clientEventId ? {clientEventId: body.clientEventId, delayed: body.delayed ?? false} : {}),
    });

    const result = reviewResult(score, rating, body.commit && body.event === 'answer', card);
    if (body.event !== 'answer' || body.correct !== false || !body.answer || !['chunk', 'cloze', 'produce'].includes(body.mode)) return result;
    if ((await lessonsToday(database, uid)) >= LESSONS_PER_DAY) return result;
    // ta odpowiedź mogła domknąć myloną parę: aplikacja pokaże wtedy oba słowa obok siebie
    const pair = pairKey(body.expected || definition.word, body.answer);
    const contrast = (await pairPlans(database, uid, [definition.lang])).pairs.find((c) => c.status === 'due' && pairKey(...c.words) === pair);
    return contrast ? {...result, contrast} : result;
}

function clozeFromExamples(definition: DefinitionDoc, nativeLang: Lang) {
    for (const example of definition.examples) {
        const sentence = example[definition.lang];
        if (!sentence) continue;
        const gap = cutGap(sentence, [definition.word]);
        if (!gap) continue;
        return {
            sentence: gap.gapped,
            answer: gap.answer,
            translation: example[nativeLang] ?? '',
            hint: definition.translation[nativeLang] ?? '',
        };
    }
    return null;
}

// Słowo z listy frekwencyjnej języka (angielska lista ma 333k pozycji, ogon to śmieci — bierzemy 30k najczęstszych)
export function knownWord(database: Db) {
    return async (lang: string, w: string) => Boolean(await database.collection('words').findOne(
        // niemieckie rzeczowniki stoją na liście wielką literą: bez tego "Job" i "Willen" wyglądały na nieprzetłumaczone
        {lang, word: lang === 'de' ? {$in: [w, w.charAt(0).toUpperCase() + w.slice(1)]} : w, ...(lang === 'en' ? {rank: {$lte: 30_000}} : {})}, {projection: {_id: 1}},
    ));
}

// true/false = wynik kontroli gramatyki jednego ćwiczenia; null = AI niedostępne (nie ruszamy cache)
async function verifyCached(lang: string, items: {gapped: string; answer: string; translation: string}[], playful = false): Promise<boolean | null> {
    try {
        const [ok] = await verifyGapped(lang, items, playful);
        return ok;
    } catch {
        return null;
    }
}

const clozeBody = z.object({definitionId: z.string()});

// Następne zdanie dla ucznia: niewidziane albo najdawniej widziane; stare wpisy (sprzed kontroli gramatyki) sprawdzamy przy pierwszym użyciu.
// Gdy kończą się nowe, kolejne powstaje w tle na następny raz — uczeń nie czeka.
async function nextSentences(req: FastifyRequest, definition: DefinitionDoc, kind: Kind, user: UserDoc): Promise<Sentence[]> {
    const database = await db();
    const settings = settingsOf(user);
    const nativeLang = settings.explainVia[definition.lang] ?? settings.nativeLanguage;
    const where = {definitionId: definition._id, nativeLang, kind, uid: user._id};
    const cache = database.collection('ai_exercises');
    const [pool, seen] = await Promise.all([sentencePool(database, where), lastSeen(database, user._id, definition._id)]);
    // po usunięciu tematu z ustawień jego zdania przestają się pokazywać
    let ordered = orderSentences(pool.filter((s) => s.source !== 'interest' || settings.interests.includes(s.topic ?? '')), seen);
    while (ordered.length && !ordered[0].verified) {
        const {docId} = ordered[0];
        const group = ordered.filter((s) => s.docId.equals(docId));
        const flags = await verifyGapped(definition.lang, group.map((s) => ({gapped: s.prompt, answer: s.answer, translation: s.translation}))).catch((err) => {
            req.log.warn({err, word: definition.word}, 'sentence verification failed');
            return null;
        });
        if (!flags) break; // AI niedostępne: zostawiamy jak jest
        const good = group.filter((_, i) => flags[i]).map((s) => ({...s, verified: true}));
        if (good.length < group.length) await cache.deleteMany({definitionId: definition._id, kind: 'verdict'});
        if (!good.length) await cache.deleteOne({_id: docId});
        else await cache.updateOne({_id: docId}, {$set: {verified: true, ...(kind === 'chunks' ? {'exercise.chunks': good.map((s) => ({text: s.text, gapped: s.prompt, answer: s.answer, translation: s.translation}))} : {})}});
        ordered = ordered.flatMap((s) => (s.docId.equals(docId) ? good.filter((g) => g.prompt === s.prompt) : [s]));
    }
    if (ordered.length && ordered.filter((s) => !seen.has(s.prompt)).length <= 1) {
        const words = await wordList(database, definition.lang);
        void growSentences(database, {
            ...where, word: definition.word, lang: definition.lang, meaning: definition.translation[nativeLang] ?? definition.definition.en,
            interests: settings.interests, tone: settings.tone, known: knownWord(database), words, log: req.log,
        }).catch((err) => reportApiError(req, err));
    }
    return ordered;
}

async function postCloze(req: FastifyRequest) {
    const {definitionId} = clozeBody.parse(req.body);
    const database = await db();
    const user = await loadUser(database, userId(req));
    const definition = await database.collection<DefinitionDoc>('definitions').findOne({_id: new ObjectId(definitionId)});
    if (!definition) throw Object.assign(new Error('Definition not found'), {statusCode: 404});
    const nativeLanguage = settingsOf(user).explainVia[definition.lang] ?? settingsOf(user).nativeLanguage;
    const [next] = await nextSentences(req, definition, 'cloze', user);
    if (next) return {sentence: next.prompt, answer: next.answer, translation: withAddress(definition.lang, nativeLanguage, {...next, sentence: next.prompt}), hint: next.hint, source: next.source, topic: next.topic};
    try {
        const exercise = await generateCloze(definition.word, definition.lang, nativeLanguage, definition.translation[nativeLanguage] ?? definition.definition.en, knownWord(database));
        await database.collection('ai_exercises').insertOne({definitionId: definition._id, nativeLang: nativeLanguage, kind: 'cloze', exercise, source: 'everyday', verified: true, model: config.STORY_MODEL, createdAt: new Date()});
        return {...exercise, translation: withAddress(definition.lang, nativeLanguage, exercise), source: 'everyday', topic: null};
    } catch (error) {
        // AI niedostępne: zdanie z przykładów definicji, z luką w miejscu słowa
        req.log.warn({err: error, word: definition.word, lang: definition.lang}, 'cloze generation failed, trying fallback');
        const fallback = clozeFromExamples(definition, nativeLanguage);
        if (fallback) return {...fallback, translation: withAddress(definition.lang, nativeLanguage, fallback), source: 'examples', aiError: (error as Error).message};
        throw Object.assign(error instanceof Error ? error : new Error(String(error)), {extras: {word: definition.word, lang: definition.lang}});
    }
}

const chunksBody = z.object({definitionId: z.string()});

// Słowo funkcyjne: typowe zwroty (cache w ai_exercises), z przykładów gdy AI niedostępne. Pierwszy na liście jest do pokazania teraz.
async function postChunks(req: FastifyRequest) {
    const {definitionId} = chunksBody.parse(req.body);
    const database = await db();
    const user = await loadUser(database, userId(req));
    const definition = await database.collection<DefinitionDoc>('definitions').findOne({_id: new ObjectId(definitionId)});
    if (!definition) throw Object.assign(new Error('Definition not found'), {statusCode: 404});
    const nativeLanguage = settingsOf(user).explainVia[definition.lang] ?? settingsOf(user).nativeLanguage;
    const ready = await nextSentences(req, definition, 'chunks', user);
    if (ready.length) return {chunks: ready.map((s) => ({text: s.text, gapped: s.prompt, answer: s.answer, translation: withAddress(definition.lang, nativeLanguage, {...s, sentence: s.prompt}), source: s.source, topic: s.topic})), source: 'ai', ordered: true};
    try {
        const chunks = await generateChunks(definition.word, definition.lang, nativeLanguage, knownWord(database));
        if (!chunks.length) throw new Error(`AI returned no usable chunks for "${definition.word}" (${definition.lang})`);
        await database.collection('ai_exercises').insertOne({definitionId: definition._id, nativeLang: nativeLanguage, kind: 'chunks', exercise: {chunks}, source: 'everyday', verified: true, model: config.STORY_MODEL, createdAt: new Date()});
        return {chunks: chunks.map((c) => ({...c, translation: withAddress(definition.lang, nativeLanguage, {...c, sentence: c.gapped}), source: 'everyday', topic: null})), source: 'ai', ordered: true};
    } catch (error) {
        req.log.warn({err: error, word: definition.word, lang: definition.lang}, 'chunks generation failed, trying fallback');
        const chunks = definition.examples.flatMap((example) => {
            const cloze = clozeFromExamples({...definition, examples: [example]}, nativeLanguage);
            return cloze ? [{text: example[definition.lang], gapped: cloze.sentence, answer: cloze.answer, translation: withAddress(definition.lang, nativeLanguage, cloze)}] : [];
        });
        if (!chunks.length) {
            throw Object.assign(error instanceof Error ? error : new Error(String(error)), {extras: {word: definition.word, lang: definition.lang}});
        }
        return {chunks, source: 'examples', aiError: (error as Error).message};
    }
}

const checkBody = z.object({
    definitionId: z.string(),
    answer: z.string().max(300),
    expected: z.string().max(300),
    prompt: z.string().max(500),
    // tłumaczenie zdania widoczne w chwili odpowiedzi (jednojęzycznie zwykle go nie ma) — od niego zależy, które słowa też pasują
    translation: z.string().max(500).optional(),
    // form = odpowiedź w języku nauki (produce/cloze/chunk); meaning = znaczenie w języku ojczystym (recognize)
    direction: z.enum(['form', 'meaning']).default('form'),
    // w jakim języku uczeń podał znaczenie (jednojęzycznie = język nauki)
    answerLang: langSchema.optional(),
    // które ćwiczenie z cache było pokazane (żeby usunąć je, gdy okaże się błędne)
    exercise: z.object({kind: z.enum(['chunk', 'cloze']), text: z.string().max(500)}).optional(),
});

// Odpowiedź całym zdaniem (częste przy mówieniu): "Ты пойдёшь на вечеринку" na "___ пойдёшь на вечеринку?".
// Jeśli poza oczekiwanym słowem są tylko słowa ze zdania, liczymy to jako poprawne.
function answeredInContext(answer: string, expected: string, gapped: string): boolean {
    const words = normalize(answer).split(' ').filter(Boolean);
    const exp = normalize(expected);
    if (words.length < 2 || !exp || !words.includes(exp)) return false;
    // reszta odpowiedzi musi być kawałkiem zdania; spacje ignorujemy (dyktowanie: "не важно" → "неважно")
    const rest = [...words];
    rest.splice(rest.indexOf(exp), 1);
    const context = normalize(gapped.replace('___', ' ')).replace(/ /g, '');
    return context.includes(rest.join(''));
}

// Sędzia uznał zadanie za zepsute — sprawdzamy to osobną kontrolą gramatyki, zanim cokolwiek usuniemy.
// Do 2026-12-23 sędzia usunął tak 9 zadań i wszystkie wyglądały na poprawne ("by the time", "Письмо для вас").
async function confirmBroken(database: Db, uid: ObjectId, definition: DefinitionDoc, exercise: {kind: 'chunk' | 'cloze'; text: string}): Promise<boolean> {
    const docs = await database.collection('ai_exercises').find({definitionId: definition._id, kind: exercise.kind === 'chunk' ? 'chunks' : 'cloze', ...visibleTo(uid)}).toArray();
    const found = docs.flatMap((d): {gapped: string; answer: string; translation: string; playful?: boolean}[] => (exercise.kind === 'chunk'
        ? (d.exercise.chunks as Chunk[]).filter((c) => c.text === exercise.text)
        : d.exercise.sentence === exercise.text ? [{gapped: d.exercise.sentence, answer: d.exercise.answer, translation: d.exercise.translation}] : []).map((x) => ({...x, playful: d.source === 'interest'})))[0];
    if (!found) return true; // zdanie spoza cache (przykład ze słownika): nie ma czego usuwać, odpowiedzi nie liczymy
    return (await verifyCached(definition.lang, [found], found.playful)) === false;
}

async function postCheck(req: FastifyRequest) {
    const body = checkBody.parse(req.body);
    if (body.direction === 'form' && body.prompt.includes('___') && answeredInContext(body.answer, body.expected, body.prompt)) {
        return {correct: true, feedback: '', correctForm: body.expected, by: 'exact'};
    }
    if (quickMatch(body.answer, body.expected)) {
        return {correct: true, feedback: '', correctForm: body.expected, by: 'exact'};
    }
    if (!body.answer.trim()) {
        return {correct: false, feedback: '', correctForm: body.expected, by: 'empty'};
    }
    const database = await db();
    const user = await loadUser(database, userId(req));
    const definition = await database.collection<DefinitionDoc>('definitions').findOne({_id: new ObjectId(body.definitionId)});
    if (!definition) throw Object.assign(new Error('Definition not found'), {statusCode: 404});
    // język wyjaśnień: przy znaczeniu podanym w języku nauki (jednojęzycznie) — ten język, inaczej język objaśnień
    const via = settingsOf(user).explainVia[definition.lang] ?? settingsOf(user).nativeLanguage;
    const nativeLanguage = body.direction === 'meaning' && body.answerLang ? body.answerLang : via;
    // ta sama odpowiedź na to samo pytanie = ta sama ocena; AI pytamy tylko raz
    const cache = database.collection('ai_exercises');
    const cacheKey = verdictKey({...body, definitionId: definition._id, nativeLang: nativeLanguage});
    const cached = await cache.findOne(cacheKey);
    if (cached) return {...cached.exercise, by: 'ai', cached: true};
    enforceRate('check_ai', user._id, [{max: 60, windowMs: 60_000}, {max: 500, windowMs: 86_400_000}]);
    try {
        const task = {lang: definition.lang, nativeLang: nativeLanguage, expected: body.expected, answer: body.answer, prompt: body.prompt, translation: body.translation};
        let verdict = body.direction === 'meaning'
            ? await judgeMeaning({
                lang: definition.lang, nativeLang: nativeLanguage, word: definition.word, expected: body.expected,
                definition: definition.definition[nativeLanguage] ?? '', answer: body.answer,
            })
            : await judgeAnswer(task);
        if (verdict.exerciseBroken && body.exercise && !(await confirmBroken(database, user._id, definition, body.exercise))) {
            // zadanie jest dobre, a tamta ocena dotyczyła rzekomego błędu: pytamy jeszcze raz, tylko o odpowiedź
            // ("Я тебе говорил" przy oczekiwanym "же" kończyło się inaczej zawsze jako błąd)
            verdict = {...await judgeAnswer({...task, checked: true}), correctForm: body.expected};
        }
        if (verdict.exerciseBroken && body.exercise) {
            // zepsute zadanie (potwierdzone przez AI): nie liczymy, usuwamy z cache, zapisujemy do przeglądu
            await removeExercise(database, user._id, definition._id, body.exercise.kind, body.exercise.text, true);
            await database.collection('exercise_reports').insertOne({
                definitionId: definition._id, word: definition.word, lang: definition.lang, kind: body.exercise.kind,
                text: body.exercise.text, expected: body.expected, answer: body.answer, by: 'ai', createdAt: new Date(),
            });
            return {...verdict, by: 'ai'};
        }
        await cache.insertOne({...cacheKey, exercise: verdict, model: config.AI_MODEL, createdAt: new Date()});
        return {...verdict, by: 'ai'};
    } catch (error) {
        req.log.warn(error);
        return {correct: false, feedback: '', correctForm: body.expected, by: 'fallback', aiError: (error as Error).message};
    }
}

// ---- mylone pary słów ----
const CONTRAST_ROUNDS = 6;
const contrastBody = z.object({lang: langSchema, words: z.tuple([z.string().min(1).max(40), z.string().min(1).max(40)])});

// Wszystkie mylone pary z planem treningu; `wrong` = wszystkie złe odpowiedzi pisane w tym samym okresie
async function getContrasts(req: FastifyRequest) {
    const database = await db();
    const uid = userId(req);
    const {learningLanguages} = settingsOf(await loadUser(database, uid));
    const [{pairs, wrong, typed}, done] = await Promise.all([pairPlans(database, uid, learningLanguages), lessonsToday(database, uid)]);
    return {pairs, wrong, typed, autoLeft: Math.max(0, LESSONS_PER_DAY - done)};
}

async function postContrast(req: FastifyRequest) {
    const {lang, words} = contrastBody.parse(req.body);
    const database = await db();
    const uid = userId(req);
    const {explainVia, nativeLanguage} = settingsOf(await loadUser(database, uid));
    // tylko pary z własnych pomyłek: dowolne słowa byłyby darmowym dostępem do modelu
    const own = (await pairPlans(database, uid, [lang])).pairs.find((c) => pairKey(...c.words) === pairKey(...words));
    if (!own) throw Object.assign(new Error('No such mixed-up pair'), {statusCode: 404});
    const key = {kind: 'contrast', lang, nativeLang: explainVia[lang] ?? nativeLanguage, pair: pairKey(...words)};
    const cache = database.collection('ai_exercises');
    // każdy kolejny test ma nowe zdania: inaczej uczyłbyś się zdań na pamięć, a nie różnicy
    const round = own.lessons % CONTRAST_ROUNDS;
    const earlier = await cache.find(key).toArray();
    const labelled = (l: ContrastLesson): ContrastLesson => ({...l, items: l.items.map((i) => ({...i, translation: withAddress(lang, key.nativeLang, {...i, sentence: i.gapped})}))});
    const cached = earlier.find((e) => (e.round ?? 0) === round);
    if (cached) return {exerciseId:String(cached._id), lang, words, step: own.step, ...labelled(cached.exercise as ContrastLesson)};
    const exercise = await generateContrast(own.words, lang, key.nativeLang, earlier.flatMap((e) => (e.exercise as ContrastLesson).items.map((i) => i.gapped)));
    const {insertedId} = await cache.insertOne({...key, round, exercise, model: config.CHECK_MODEL, createdAt: new Date()});
    return {exerciseId:String(insertedId), lang, words, step: own.step, ...labelled(exercise)};
}

const contrastDoneBody = contrastBody.extend({correct: z.number().int().min(0).max(20), total: z.number().int().min(0).max(20)});

// Lekcja skończona (total = wszystkie zdania) albo pominięta (total = 0)
async function postContrastDone(req: FastifyRequest) {
    const {lang, words, correct, total} = contrastDoneBody.parse(req.body);
    await (await db()).collection('contrast_lessons').insertOne({userId: userId(req), lang, pair: pairKey(...words), correct, total, at: new Date()});
    return {ok: true};
}

// ---- własne teksty ----
const writingQuery = z.object({lang: langSchema, count: z.coerce.number().int().min(1).max(5).default(3)});

async function getWritingTask(req: FastifyRequest) {
    const {lang, count} = writingQuery.parse(req.query);
    const database = await db();
    const uid = userId(req);
    const {explainVia, nativeLanguage, activeGoalByLang, interests} = settingsOf(await loadUser(database, uid));
    return writingTask(database, uid, {lang, count, interests,
        beforeGenerate: () => enforceRate('writing_topic', uid, [{max: WRITINGS_PER_DAY, windowMs: 86400000}]), tz: tzOf(req), via: explainVia[lang] ?? nativeLanguage, goal: activeGoalByLang[lang] ?? DEFAULT_ACTIVE_GOAL});
}

const writingBody = z.object({
    lang: langSchema,
    topic: z.string().trim().min(3).max(200),
    text: z.string().trim().min(1).max(3000),
    targets: z.array(z.object({definitionId: z.string().regex(/^[0-9a-f]{24}$/), revealed: z.boolean()})).max(5),
    activeMs: z.number().min(0).max(7_200_000),
    clientId: z.string().min(8).max(50), // ponowienie po zerwanej sieci zwraca gotową ocenę
});

const publicWriting = (w: WritingDoc) => ({
    id: w._id.toHexString(), lang: w.lang, topic: w.topic, text: w.text, createdAt: w.createdAt.toISOString(), activeMs: w.activeMs, words: w.words, assessment: w.assessment,
});

async function postWriting(req: FastifyRequest) {
    const body = writingBody.parse(req.body);
    const database = await db();
    const uid = userId(req);
    const col = database.collection<WritingDoc>('writings');
    const done = await col.findOne({userId: uid, clientId: body.clientId});
    if (done) return publicWriting(done);
    const today = startOfDay(new Date(), tzOf(req));
    if ((await col.countDocuments({userId: uid, createdAt: {$gte: today}})) >= WRITINGS_PER_DAY) {
        throw Object.assign(new Error(`That was ${WRITINGS_PER_DAY} texts today. Come back tomorrow.`), {statusCode: 429});
    }
    // Liczymy również nieudane próby (np. 422), żeby nie dało się omijać dziennego limitu AI
    enforceRate('writing_ai', uid, [{max: WRITINGS_PER_DAY + 5, windowMs: 86_400_000}], `That was ${WRITINGS_PER_DAY} texts today. Come back tomorrow.`);
    const {explainVia, nativeLanguage} = settingsOf(await loadUser(database, uid));
    const ids = body.targets.map((t) => new ObjectId(t.definitionId));
    const defs = new Map((await database.collection<DefinitionDoc>('definitions').find({_id: {$in: ids}, lang: body.lang}).toArray()).map((d) => [d._id.toHexString(), d]));
    const targets = body.targets.flatMap((t) => (defs.has(t.definitionId) ? [{...t, word: defs.get(t.definitionId)!.word}] : []));
    const assessment = await assessWriting({text: body.text, lang: body.lang, nativeLang: explainVia[body.lang] ?? nativeLanguage, targets: targets.map((t) => t.word)});
    if (!assessment) throw Object.assign(new Error('This text does not look like the language you chose. Nothing was saved.'), {statusCode: 422});

    const listed = new Set((await wordList(database, body.lang)).map((w) => w.word.toLowerCase()));
    const words = tokens(body.text).length;
    const doc: Omit<WritingDoc, '_id'> = {
        userId: uid, clientId: body.clientId, lang: body.lang, topic: body.topic, text: body.text, createdAt: new Date(), activeMs: body.activeMs,
        targets, assessment, words, used: usedCorrectly(body.text, assessment.corrected, (w) => listed.has(w)),
    };
    // słowo użyte we własnym zdaniu to najmocniejszy dowód czynnej znajomości, więc wzmacnia pamięć także przed terminem powtórki.
    // Nie dotyczy słów ćwiczonych już dzisiaj: to byłaby pamięć sprzed kilku minut.
    // Pominięcie słowa nic nie znaczy, a błąd nie skraca odstępu (ocenia model, więc nie karzemy na jego słowo).
    const dueBy = endOfDay(new Date(), tzOf(req));
    const fresh = new Set((await database.collection<CardDoc>('srs_cards').find({userId: uid, definitionId: {$in: ids}, $or: [{due: {$lt: dueBy}}, {last_review: {$lt: today}}]}).toArray()).map((c) => c.definitionId.toHexString()));
    for (const [i, t] of targets.entries()) {
        const found = assessment.targets.find((a) => a.word === t.word);
        if (!found?.used) continue;
        const correct = found.problem !== 'meaning';
        const commit = correct && !found.problem && !t.revealed && fresh.has(t.definitionId);
        await saveReview(uid, reviewBody.parse({
            definitionId: t.definitionId, mode: 'write', correct, hintLevel: t.revealed ? 1 : found.problem === 'form' ? 0.5 : 0,
            answer: found.used.slice(0, 300), expected: t.word, prompt: body.topic, timeTakenMs: Math.round(body.activeMs / Math.max(1, words)),
            commit, practice: !commit, rating: !correct ? Rating.Again : found.problem === 'form' ? Rating.Hard : Rating.Good, clientEventId: `${body.clientId}:${i}`,
        }));
    }
    // Wyrazy spoza celów, które przetrwały korektę. Tylko zaległe lub dzisiejsze zamykają powtórkę. Cele liczymy wyłącznie powyżej.
    const correctedForms = new Set(assessment.corrected.normalize('NFC').match(/\p{L}+/gu) ?? []);
    const exact = new Set(body.text.normalize('NFC').replace(/\[[^\]]*\]/g, ' ').match(/\p{L}+/gu) ?? []);
    const extra = await database.collection<CardDoc>('srs_cards').find({userId: uid, lang: body.lang, definitionId: {$nin: ids},
        word: {$in: doc.used.flatMap(w => [w, w.charAt(0).toUpperCase() + w.slice(1)])}}).sort({rank:1}).toArray();
    for (const c of extra) {
        if (body.lang === 'de' && (!exact.has(c.word) || !correctedForms.has(c.word))) continue;
        await recordObservation(uid, {definitionId: String(c.definitionId), mode:'write', answer:c.word, expected:c.word,
            correct:true, assisted:false, grammar:false, commit:c.due < dueBy,
            clientEventId:'text:' + createHash('sha256').update(body.clientId + ':' + c.definitionId).digest('hex').slice(0,40)});
    }
    // tekst zapisujemy na końcu: gdyby coś padło wcześniej, ponowienie dokończy (odpowiedzi mają własne identyfikatory)
    const saved = await col.updateOne({userId: uid, clientId: body.clientId}, {$setOnInsert: doc}, {upsert: true});
    if (saved.upsertedCount) {
        const words = targets.flatMap((t) => {
            const a = assessment.targets.find((x) => x.word === t.word);
            if (!a?.used || a.problem === 'meaning' || isFunctionWord(defs.get(t.definitionId)!.examples)) return [];
            // w poprawionym tekście stoi już dobra forma
            return [{definitionId: new ObjectId(t.definitionId), word: t.word, form: assessment.errors.find((e) => e.quote === a.used)?.fix || a.used}];
        });
        void saveOwnSentences(database, {uid, lang: body.lang, nativeLang: explainVia[body.lang] ?? nativeLanguage, corrected: assessment.corrected, words})
            .catch((err) => req.log.warn({err}, 'own sentences were not added to practice'));
    }
    return publicWriting((await col.findOne({userId: uid, clientId: body.clientId}))!);
}

async function getWritings(req: FastifyRequest) {
    const database = await db();
    const docs = await database.collection<WritingDoc>('writings').find({userId: userId(req)}).sort({createdAt: -1}).limit(50).toArray();
    return {items: docs.map(publicWriting)};
}

// Ile słów rozumiesz, a ilu umiesz użyć: karty z dwiema odtworzonymi pamięciami + słowa z własnych tekstów
async function getVocabulary(req: FastifyRequest) {
    const database = await db();
    const uid = userId(req);
    const [known, user, docs] = await Promise.all([
        skillsOf(database, uid, tzOf(req)),
        loadUser(database, uid),
        database.collection<WritingDoc>('writings').find({userId: uid}, {projection: {lang: 1, createdAt: 1, words: 1, activeMs: 1, used: 1, targets: 1, 'assessment.errors': 1}}).sort({createdAt: 1}).toArray(),
    ]);
    const ranks = new Map<string, Map<string, number>>();
    for (const lang of new Set(docs.map((d) => d.lang))) ranks.set(lang, new Map((await wordList(database, lang)).map((w) => [w.word.toLowerCase(), w.rank])));
    const usedInTexts = new Set(docs.flatMap((d) => {
        const peeked = new Set((d.targets ?? []).filter((t) => t.revealed).map((t) => t.word.toLowerCase()));
        return d.used.filter((w) => !peeked.has(w)).map((w) => `${d.lang}:${w}`);
    }));
    const report = await vocabularyReport(database, uid, tzOf(req), known, (c) => usedInTexts.has(`${c.lang}:${c.word.toLowerCase()}`));
    return {
        ...report, memoryModel: user.memoryModel, goals: settingsOf(user).activeGoalByLang,
        texts: docs.map((d) => ({
            t: d.createdAt.getTime(), lang: d.lang, words: d.words, ms: d.activeMs, errors: d.assessment.errors.length,
            used: d.used.flatMap((w): [string, number][] => { const rank = ranks.get(d.lang)?.get(w); return rank ? [[w, rank]] : []; }),
        })),
    };
}

// Usuwa jedno zepsute ćwiczenie z cache: użytkownik może usuwać wyłącznie własne prywatne rekordy (nie wspólny cache globalny)
async function removeExercise(database: Db, uid: ObjectId, definitionId: ObjectId, kind: 'chunk' | 'cloze', text: string, allowShared = false) {
    const cache = database.collection('ai_exercises');
    const scope = allowShared ? visibleTo(uid) : {userId: uid};
    if (kind === 'chunk') {
        const docs = await cache.find({definitionId, kind: 'chunks', ...scope}).toArray();
        for (const doc of docs) {
            const chunks = doc.exercise.chunks as {text: string; gapped: string}[];
            const left = chunks.filter((c) => c.text !== text && c.gapped !== text);
            if (left.length === chunks.length) continue;
            if (!left.length || (docs.length === 1 && left.length < 2)) await cache.deleteOne({_id: doc._id}); // za mało — przy następnym razie wygenerujemy nowe
            else await cache.updateOne({_id: doc._id}, {$set: {'exercise.chunks': left}});
        }
    } else {
        await cache.deleteMany({definitionId, kind: 'cloze', 'exercise.sentence': text, ...scope});
    }
    // oceny odpowiedzi do tego zadania czyścimy tylko przy potwierdzonym usunięciu przez AI
    if (allowShared) {
        await cache.deleteMany({definitionId, kind: 'verdict'});
    }
}

const reportBody = z.object({
    definitionId: z.string().regex(/^[0-9a-f]{24}$/i, 'Invalid definitionId'),
    // report = tylko zapis do przeglądu; void = nie licz tej odpowiedzi; remove = usuń ćwiczenie z cache (i nie licz)
    action: z.enum(['report', 'void', 'remove']).optional(),
    mode: z.string().max(20).optional(),
    categories: z.array(z.enum(['sentence', 'answer', 'translation', 'definition', 'image', 'audio', 'grading', 'other'])).max(8).default([]),
    comment: z.string().max(COMMENT_MAX).optional(),
    exercise: z.object({kind: z.enum(['chunk', 'cloze']), text: z.string().max(500)}).optional(),
    // co uczeń widział na ekranie (do późniejszego przeglądu)
    shown: z.record(z.string(), z.union([z.string().max(2000), z.boolean()]).optional()).optional(),
    // stary klient: {kind, text, reason} = zgłoszenie z usunięciem
    kind: z.enum(['chunk', 'cloze']).optional(),
    text: z.string().max(500).optional(),
    reason: z.string().max(300).optional(),
});

// Zgłoszenie problemu z kartą. Domyślnie nic nie zmieniamy — raport czeka (status "open") na wspólny przegląd.
async function postReport(req: FastifyRequest) {
    const body = reportBody.parse(req.body);
    const exercise = body.exercise ?? (body.kind && body.text ? {kind: body.kind, text: body.text} : undefined);
    const action = body.action ?? (body.kind ? 'remove' : 'report');
    if (action === 'remove' && !exercise) throw Object.assign(new Error('Nothing to remove: no exercise given'), {statusCode: 400});
    const database = await db();
    const uid = userId(req);
    const definition = await database.collection<DefinitionDoc>('definitions').findOne({_id: new ObjectId(body.definitionId)});
    if (!definition) throw Object.assign(new Error('Definition not found'), {statusCode: 404});
    if (action === 'remove') await removeExercise(database, uid, definition._id, exercise!.kind, exercise!.text);
    await database.collection('exercise_reports').insertOne({
        definitionId: definition._id, word: definition.word, lang: definition.lang,
        mode: body.mode ?? exercise?.kind ?? null, kind: exercise?.kind ?? null, text: exercise?.text ?? null,
        action, categories: body.categories, comment: body.comment ?? body.reason ?? null, shown: body.shown ?? null,
        status: 'open', by: 'user', userId: uid, createdAt: new Date(),
    });
    return {ok: true, action};
}

// Lista frekwencyjna języka (słowa w kolejności rang) — do mapy słownictwa: także słowa jeszcze nierozpoczęte
const wordlistQuery = z.object({lang: langSchema, limit: z.coerce.number().int().min(10).max(10_000).default(2000)});

async function getWordlist(req: FastifyRequest) {
    const {lang, limit} = wordlistQuery.parse(req.query);
    userId(req);
    const rows = await (await db()).collection<{word: string; rank: number}>('words')
        .find({lang, rank: {$lte: limit}}, {projection: {_id: 0, word: 1, rank: 1}}).sort({rank: 1}).toArray();
    return {lang, words: rows.map((r) => r.word)};
}

// Rozkład a posteriori modelu znajomości słownictwa (do wykresu na mapie słów)
const vocabModelQuery = z.object({lang: langSchema});
const CURVE_RANKS = [1, 2, 3, 5, 7, 10, 15, 20, 30, 50, 70, 100, 150, 200, 300, 500, 700, 1000, 1500, 2000, 3000, 5000, 7000, 10_000, 15_000, 20_000, 30_000, 50_000];

async function getVocabModel(req: FastifyRequest) {
    const {lang} = vocabModelQuery.parse(req.query);
    const database = await db();
    const uid = userId(req);
    const evidence = await vocabEvidence(database, uid, lang);
    // część obserwowana: słowa w nauce i ich aktualna szansa przypomnienia wg FSRS
    const rankOf = new Map((await wordList(database, lang)).map((w) => [w.word, w.rank]));
    const cards = await database.collection<CardDoc>('srs_cards').find({userId: uid, lang}).toArray();
    const now = new Date();
    const started = new Set(cards.map((c) => rankOf.get(c.word)).filter((r): r is number => Boolean(r)));
    const recalledNow = cards.reduce((s, c) => s + (c.state === State.New ? 0 : retrievability(c, now)), 0);
    const count = (kind: string) => {
        const e = evidence.filter((x) => x.kind === kind && x.skill !== 'active');
        return {n: e.length, ok: e.filter((x) => x.ok).length, maxRank: e.reduce((m, x) => Math.max(m, x.rank), 0)};
    };
    return {
        lang,
        ...summarize(posterior(evidence), CURVE_RANKS, started),
        observed: {started: cards.length, recalledNow},
        evidenceSummary: {probe: count('probe')},
        evidence: evidence.map(({rank, ok, kind, skill}) => ({rank, ok, kind, ...(skill ? {skill} : {})})),
        use: {
            curve: summarize(useCurve(jointPosterior(evidence)), CURVE_RANKS, started).curve,
            n: evidence.filter((e) => e.skill === 'active').length, ok: evidence.filter((e) => e.skill === 'active' && e.ok).length,
        },
    };
}

const transcribeBody = z.object({
    audio: z.string().max(15_000_000), // base64
    mime: z.string().max(100).default('audio/webm'),
    lang: langSchema,
});

async function postTranscribe(req: FastifyRequest) {
    const body = transcribeBody.parse(req.body);
    const uid = userId(req);
    enforceRate('transcribe', uid, [{max: 30, windowMs: 60_000}, {max: 200, windowMs: 86_400_000}]);
    const text = await transcribe(Buffer.from(body.audio, 'base64'), body.mime, body.lang);
    return {text};
}

async function getStats(req: FastifyRequest) {
    const database = await db();
    const uid = userId(req);
    const now = new Date();
    const today = startOfDay(now, tzOf(req));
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
    const correctToday = await database.collection('srs_reviews').countDocuments({userId: uid, reviewedAt: {$gte: today}, correct: true});
    return {languages: perLang.map(({_id, ...rest}) => ({lang: _id, ...rest})), reviewsToday, correctToday};
}

const detailQuery = z.object({tz: z.coerce.number().int().min(-900).max(900).default(0)});

async function getStatsDetail(req: FastifyRequest) {
    const {tz} = detailQuery.parse(req.query);
    const database = await db();
    const uid = userId(req);
    const user = await loadUser(database, uid);
    const {learningLanguages} = settingsOf(user);
    return detailedStats(database, uid, learningLanguages, tz);
}

// ---- notatka i wcześniejsze pomyłki na karcie słowa ----
function definitionIdOf(req: FastifyRequest): ObjectId {
    const {definitionId} = req.params as {definitionId: string};
    if (!/^[0-9a-f]{24}$/i.test(definitionId)) throw Object.assign(new Error('Invalid definition id'), {statusCode: 400});
    return new ObjectId(definitionId);
}

async function getWordNote(req: FastifyRequest) {
    const id = definitionIdOf(req);
    return {note: await getNote(await db(), userId(req), id)};
}

async function putWordNote(req: FastifyRequest, reply: FastifyReply) {
    const id = definitionIdOf(req);
    const body = noteBody.parse(req.body);
    const database = await db();
    if (!await database.collection('definitions').findOne({_id: id}, {projection: {_id: 1}})) throw Object.assign(new Error('Definition not found'), {statusCode: 404});
    return noteReply(reply, await putNote(database, userId(req), id, body));
}

async function deleteWordNote(req: FastifyRequest, reply: FastifyReply) {
    const id = definitionIdOf(req);
    const {base} = noteDeleteQuery.parse(req.query);
    return noteReply(reply, await deleteNote(await db(), userId(req), id, base));
}

function noteReply(reply: FastifyReply, saved: Awaited<ReturnType<typeof putNote>>) {
    if (saved.ok) return {note: saved.note};
    reply.code(409);
    return {error: 'The note was changed on another device', note: saved.note};
}

// Słowa bliskie i przeciwne; `learning` = uczeń ma już to słowo w kartach
async function getRelated(req: FastifyRequest) {
    const id = definitionIdOf(req);
    const database = await db();
    const uid = userId(req);
    const [user, def] = await Promise.all([loadUser(database, uid), database.collection<DefinitionDoc>('definitions').findOne({_id: id})]);
    if (!def) throw Object.assign(new Error('Definition not found'), {statusCode: 404});
    const {explainVia, nativeLanguage} = settingsOf(user);
    const nativeLang = explainVia[def.lang] ?? nativeLanguage;
    const meaning = [def.translation?.[nativeLang], def.definition?.[nativeLang]].filter(Boolean).join('; ') || def.word;
    const {similar, opposite} = await relatedWords(database, {definitionId: id, word: def.word, lang: def.lang, nativeLang, meaning});
    // "der Reichtum" w opisie to karta "Reichtum"
    const bare = (w: string) => (def.lang === 'de' ? w.replace(/^(der|die|das) /, '') : w);
    const mine = new Set(await database.collection('srs_cards').distinct('word', {userId: uid, lang: def.lang, word: {$in: [...similar, ...opposite].map((w) => bare(w.word))}}));
    const matches = await database.collection<{word: string; rank: number}>('words')
        .find({lang: def.lang, correctness: {$ne: false}, word: {$in: [...similar, ...opposite].map(w => bare(w.word))}}).toArray();
    const ranks = new Map(matches.map(w => [w.word, w.rank]));
    const rare = await fullRanks(database, def.lang, [...similar, ...opposite].map((w) => bare(w.word)).filter((w) => !ranks.has(w)));
    for (const [word, rank] of rare) ranks.set(word, rank);
    const mark = <T extends {word: string}>(w: T) => ({...w, rank: ranks.get(bare(w.word)), learning: mine.has(bare(w.word))});
    return {similar: similar.map(mark), opposite: opposite.map(mark)};
}

async function getWordMemory(req: FastifyRequest) {
    return memoryHistory(await db(), userId(req), definitionIdOf(req));
}

async function getWordMistakes(req: FastifyRequest) {
    const id = definitionIdOf(req);
    const {limit} = mistakesQuery.parse(req.query);
    return wrongAnswers(await db(), userId(req), id, limit);
}

function wrap(handler: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>) {
    return async (req: FastifyRequest, reply: FastifyReply) => {
        try {
            return await handler(req, reply);
        } catch (error) {
            if (error instanceof z.ZodError) {
                const message = error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
                req.log.warn({status: 400, issues: error.issues}, `Validation error: ${message}`);
                return reply.code(400).send({error: message});
            }
            const e = error as Error & { statusCode?: number; extras?: Record<string, unknown> };
            const status = e.statusCode ?? 500;
            if (status >= 500) {
                req.log.error({err: e, status, ...(e.extras ?? {})}, e.message);
                reportApiError(req, e, e.extras);
            } else {
                req.log.warn({err: e, status}, e.message);
            }
            return reply.code(status).send({error: e.message});
        }
    };
}

// ---- kolejka słówek z czytania (Readest + dodawanie ręczne) ----
const addQueueBody = z.object({
    lang: langSchema,
    word: z.string().trim().min(1).max(80),
    bookTitle: z.string().trim().max(200).optional(),
    contextSentence: z.string().trim().max(500).optional(),
});

function publicQueueItem(d: QueueDoc) {
    return {
        id: d._id!.toHexString(),
        lang: d.lang,
        word: d.word,
        source: d.source,
        bookTitle: d.bookTitle ?? null,
        contextSentence: d.contextSentence ?? null,
        status: d.status,
        addedAt: d.addedAt.toISOString(),
        startedAt: d.startedAt ? d.startedAt.toISOString() : null,
    };
}

async function getQueue(req: FastifyRequest) {
    const database = await db();
    const uid = userId(req);
    const user = await loadUser(database, uid);
    let readestConnected = false;
    if (readestConfigured()) {
        const synced = await syncReadestForUser(database, uid, user.email).catch((e) => {
            req.log.warn({err: e}, 'readest sync failed');
            return {connected: false, added: 0, dismissed: 0, totalPending: 0};
        });
        readestConnected = synced.connected;
    }
    const col = database.collection<QueueDoc>('user_queue');
    const [pending, recent] = await Promise.all([
        col.find({userId: uid, status: 'pending'}).sort({addedAt: 1}).limit(200).toArray(),
        col.find({userId: uid, status: 'started'}).sort({startedAt: -1}).limit(30).toArray(),
    ]);
    return {
        readestConfigured: readestConfigured(),
        readestConnected,
        items: pending.map(publicQueueItem),
        recent: recent.map(publicQueueItem),
    };
}

async function postQueue(req: FastifyRequest) {
    const body = addQueueBody.parse(req.body);
    const database = await db();
    const uid = userId(req);
    const now = new Date();
    // dopasuj pisownię do `words` jeśli istnieje (np. niemieckie rzeczowniki)
    const exact = await database.collection('words').findOne({lang: body.lang, word: body.word}, {projection: {_id: 0, word: 1}});
    const word = exact?.word ? String(exact.word) : (body.lang === 'en' && body.word.toLowerCase() === 'i' ? 'I' : body.word.toLowerCase());
    const col = database.collection<QueueDoc>('user_queue');
    const existingCard = await database.collection<CardDoc>('srs_cards').findOne({userId: uid, lang: body.lang, word}, {projection: {_id: 1}});
    if (existingCard) {
        throw Object.assign(new Error('This word is already in your cards'), {statusCode: 409});
    }
    await col.updateOne(
        {userId: uid, lang: body.lang, word},
        {
            $setOnInsert: {userId: uid, lang: body.lang, word, source: 'manual', addedAt: now},
            $set: {
                status: 'pending',
                updatedAt: now,
                ...(body.bookTitle ? {bookTitle: body.bookTitle} : {}),
                ...(body.contextSentence ? {contextSentence: body.contextSentence} : {}),
            },
            $unset: {dismissedAt: ''},
        },
        {upsert: true},
    );
    const saved = await col.findOne({userId: uid, lang: body.lang, word});
    return publicQueueItem(saved!);
}

async function postQueueSync(req: FastifyRequest) {
    const database = await db();
    const uid = userId(req);
    enforceRate('queue_sync', uid, [{max: 1, windowMs: 15_000}], 'Please wait a moment before syncing again.');
    const user = await loadUser(database, uid);
    return syncReadestForUser(database, uid, user.email, {force: true});
}

async function deleteQueueItem(req: FastifyRequest) {
    const {id} = z.object({id: z.string()}).parse(req.params);
    if (!ObjectId.isValid(id)) throw Object.assign(new Error('Invalid queue id'), {statusCode: 400});
    const database = await db();
    const uid = userId(req);
    const now = new Date();
    const res = await database.collection<QueueDoc>('user_queue').updateOne(
        {_id: new ObjectId(id), userId: uid},
        {$set: {status: 'dismissed', dismissedAt: now, updatedAt: now}},
    );
    if (!res.matchedCount) throw Object.assign(new Error('Queue item not found'), {statusCode: 404});
    return {ok: true};
}

// ---- piosenki (YouTube + LRCLIB + AI analiza tekstu i słownictwa) ----
const addSongBody = z.object({
    url: z.string().trim().min(5).max(500),
    lyrics: z.string().trim().max(20_000).optional(),
    artist: z.string().trim().max(160).optional(),
    title: z.string().trim().max(200).optional(),
});

const songWordBody = z.object({
    word: z.string().trim().min(1).max(80),
    action: z.enum(['queue', 'know', 'unqueue']),
});

const songAlignedBody = z.object({
    whisperWords: z.array(z.object({
        word: z.string().max(100),
        start: z.number().min(0).max(36_000),
        end: z.number().min(0).max(36_000),
    })).max(20_000).optional(),
    failed: z.boolean().optional(),
});

function requireServiceToken(req: FastifyRequest) {
    const token = req.headers['x-service-token'];
    const secret = config.SERVICE_TOKEN;
    if (!secret || typeof token !== 'string') {
        throw Object.assign(new Error('Unauthorized'), {statusCode: 401});
    }
    const a = Buffer.from(token);
    const b = Buffer.from(secret);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
        throw Object.assign(new Error('Unauthorized'), {statusCode: 401});
    }
}

// Szansa, że rozumiesz słowo z piosenki, liczona jak na mapie słów: słowa z nauki z ich pamięci, reszta z krzywej.
// Słowo spoza nawet pełnej listy liczymy jak rangę UNRANKED.
async function userSongState(database: Db, uid: ObjectId, lang: Lang) {
    const user = await loadUser(database, uid);
    const {activeGoalByLang} = settingsOf(user);
    const now = new Date();
    const [cards, queueDocs, plan] = await Promise.all([
        database.collection<CardDoc>('srs_cards').find({userId: uid, lang}).toArray(),
        database.collection<QueueDoc>('user_queue').find({userId: uid, lang, status: 'pending'}, {projection: {word: 1}}).toArray(),
        planFor(database, user),
    ]);
    const remembered = user.memoryModel === dualVersion ? await withMemory(database, uid, cards, (c) => goalOf(c.rank, activeGoalByLang[lang] ?? DEFAULT_ACTIVE_GOAL)) : cards;
    const {known, post} = await knownOf(database, uid, lang, remembered, plan, now);
    return {
        cards: new Set(cards.map((c) => c.word.toLowerCase())),
        queued: new Set(queueDocs.map((q) => q.word.toLowerCase())),
        understood: (word: string, rank: number | null) => {
            const k = known.get(word);
            return k?.passive === undefined ? curveAt(post, rank ?? UNRANKED) : Math.max(k.passive, k.active ?? 0);
        },
    };
}

function curveAt(post: Posterior, rank: number): number {
    let sum = 0, weight = 0;
    for (const c of post.cells) {
        sum += c.w * pKnow(rank, c.lnTheta, c.beta);
        weight += c.w;
    }
    return sum / weight;
}

function buildSongDetail(
    userSong: UserSongDoc,
    song: SongDoc,
    state: Awaited<ReturnType<typeof userSongState>>,
    nativeLanguage?: Lang,
) {
    const knownSet = new Set((userSong.knownWords ?? []).map((w) => w.toLowerCase()));
    const vocab = song.vocab.map((v) => {
        const key = v.word.toLowerCase();
        const status: 'card' | 'queued' | 'known' | 'new' = state.cards.has(key)
            ? 'card'
            : state.queued.has(key)
                ? 'queued'
                : knownSet.has(key)
                    ? 'known'
                    : 'new';
        // „Know” kliknięte przy piosence to odpowiedź ucznia, nie prognoza
        return {...v, status, pKnow: status === 'known' ? 1 : Math.round(state.understood(v.word, v.rank) * 100) / 100};
    });
    const knownCount = vocab.filter((v) => v.status === 'card' || v.status === 'known').length;
    const queuedCount = vocab.filter((v) => v.status === 'queued').length;
    const coveragePct = vocab.length ? Math.round(vocab.reduce((s, v) => s + v.pKnow, 0) / vocab.length * 100) : 0; // ile różnych słów piosenki pewnie rozumiesz
    const backupLang = nativeLanguage && nativeLanguage !== song.nativeLang && nativeLanguage !== song.lang ? nativeLanguage : null;
    return {
        id: userSong._id!.toHexString(),
        youtubeId: song.youtubeId,
        lang: song.lang,
        translationLang: song.nativeLang,
        backupLang,
        title: song.title,
        artist: song.artist,
        thumbnailUrl: song.thumbnailUrl,
        lyricsSource: song.lyricsSource,
        syncStatus: song.syncStatus ?? 'aligned',
        addedAt: userSong.addedAt.toISOString(),
        lines: song.lines,
        vocab,
        stats: {totalVocab: vocab.length, knownCount, queuedCount, newCount: vocab.length - knownCount - queuedCount, coveragePct},
    };
}

// Bezpieczny insert wersji językowej piosenki — odporny na wyścig dwóch równoległych żądań (E11000)
async function getOrCreateSongTranslation(database: Db, base: SongDoc, targetLang: Lang): Promise<SongDoc & {_id: ObjectId}> {
    const songsCol = database.collection<SongDoc>('songs');
    const existing = await songsCol.findOne({youtubeId: base.youtubeId, nativeLang: targetLang});
    if (existing) return existing;

    const rawLines = base.lines.map((l) => ({timeSec: l.timeSec, text: l.text}));
    const ai = await analyzeSongWithAi(rawLines, targetLang, {artist: base.artist, title: base.title});
    const vocab = await attachWordRanks(database, ai.lang, ai.vocab);
    const now = new Date();
    const doc: SongDoc = {
        youtubeId: base.youtubeId,
        nativeLang: targetLang,
        lang: ai.lang,
        title: base.title,
        artist: base.artist,
        thumbnailUrl: base.thumbnailUrl,
        lyricsSource: base.lyricsSource,
        lrcDurationSec: base.lrcDurationSec ?? null,
        syncStatus: base.syncStatus ?? 'pending',
        alignedAt: base.alignedAt ?? null,
        lines: ai.lines,
        vocab,
        createdAt: now,
        updatedAt: now,
    };
    try {
        const ins = await songsCol.insertOne(doc);
        return {...doc, _id: ins.insertedId};
    } catch {
        const raced = await songsCol.findOne({youtubeId: base.youtubeId, nativeLang: targetLang});
        if (raced) return raced;
        throw new Error('Failed to save song translation');
    }
}

async function getSongs(req: FastifyRequest) {
    const database = await db();
    const uid = userId(req);
    const userSongs = await database.collection<UserSongDoc>('user_songs')
        .find({userId: uid})
        .sort({addedAt: -1})
        .limit(100)
        .toArray();
    if (!userSongs.length) return {songs: []};

    const songIds = userSongs.map((u) => u.songId);
    const songsById = new Map(
        (await database.collection<SongDoc>('songs').find({_id: {$in: songIds}}).toArray())
            .map((s) => [s._id!.toHexString(), s]),
    );
    const langs = [...new Set(userSongs.map((u) => u.lang))];
    const states = new Map(await Promise.all(langs.map(async (l) => [l, await userSongState(database, uid, l)] as const)));

    const list = userSongs.flatMap((us) => {
        const song = songsById.get(us.songId.toHexString());
        if (!song) return [];
        const detail = buildSongDetail(us, song, states.get(us.lang)!);
        return [{
            id: detail.id,
            youtubeId: detail.youtubeId,
            lang: detail.lang,
            title: detail.title,
            artist: detail.artist,
            thumbnailUrl: detail.thumbnailUrl,
            lyricsSource: detail.lyricsSource,
            syncStatus: detail.syncStatus,
            addedAt: detail.addedAt,
            stats: detail.stats,
        }];
    });
    return {songs: list};
}

async function getSongById(req: FastifyRequest) {
    const {id} = z.object({id: z.string()}).parse(req.params);
    if (!ObjectId.isValid(id)) throw Object.assign(new Error('Invalid song id'), {statusCode: 400});
    const database = await db();
    const uid = userId(req);
    const user = await loadUser(database, uid);
    const {nativeLanguage, explainVia} = settingsOf(user);
    const us = await database.collection<UserSongDoc>('user_songs').findOne({_id: new ObjectId(id), userId: uid});
    if (!us) throw Object.assign(new Error('Song not found'), {statusCode: 404});
    const songsCol = database.collection<SongDoc>('songs');
    let song = await songsCol.findOne({_id: us.songId});
    if (!song) throw Object.assign(new Error('Song data not found'), {statusCode: 404});

    // jeśli użytkownik zmienił `explainVia` dla tego języka (np. de → pl), przełączamy na wersję w wybranym języku objaśnień
    const targetLang: Lang = explainVia[song.lang] ?? nativeLanguage;
    if (song.nativeLang !== targetLang) {
        song = await getOrCreateSongTranslation(database, song, targetLang);
        await database.collection<UserSongDoc>('user_songs').updateOne({_id: us._id}, {$set: {songId: song._id!, updatedAt: new Date()}});
    }

    const state = await userSongState(database, uid, song.lang);
    return buildSongDetail(us, song, state, nativeLanguage);
}

// Opcjonalne zapasowe tłumaczenie piosenki w języku ojczystym użytkownika (`nativeLanguage`), gdy uczy się przez inny język (np. DE → EN, a backup PL)
async function getSongBackup(req: FastifyRequest) {
    const {id} = z.object({id: z.string()}).parse(req.params);
    if (!ObjectId.isValid(id)) throw Object.assign(new Error('Invalid song id'), {statusCode: 400});
    const database = await db();
    const uid = userId(req);
    const user = await loadUser(database, uid);
    const {nativeLanguage} = settingsOf(user);
    const us = await database.collection<UserSongDoc>('user_songs').findOne({_id: new ObjectId(id), userId: uid});
    if (!us) throw Object.assign(new Error('Song not found'), {statusCode: 404});
    const base = await database.collection<SongDoc>('songs').findOne({_id: us.songId});
    if (!base) throw Object.assign(new Error('Song data not found'), {statusCode: 404});

    const backup = base.nativeLang === nativeLanguage ? base : await getOrCreateSongTranslation(database, base, nativeLanguage);
    return {
        lang: backup.nativeLang,
        lines: backup.lines.map((l) => ({index: l.index, translation: l.translation, ...(l.note ? {note: l.note} : {})})),
        vocab: Object.fromEntries(backup.vocab.map((v) => [v.word.toLowerCase(), v.translation])),
    };
}

async function postSong(req: FastifyRequest, reply: FastifyReply) {
    const body = addSongBody.parse(req.body);
    const youtubeId = extractYoutubeId(body.url);
    if (!youtubeId) throw Object.assign(new Error('Please paste a valid YouTube video URL'), {statusCode: 400});

    const database = await db();
    const uid = userId(req);
    const user = await loadUser(database, uid);
    const {nativeLanguage, explainVia} = settingsOf(user);
    const now = new Date();

    const songsCol = database.collection<SongDoc>('songs');
    // najpierw sprawdzamy, czy znamy już ten utwór z dowolnej wersji (zna jego język → możemy od razu wybrać explainVia[lang])
    const anyExisting = await songsCol.findOne({youtubeId}, {projection: {lang: 1, title: 1, artist: 1, thumbnailUrl: 1, lyricsSource: 1, lrcDurationSec: 1, syncStatus: 1, alignedAt: 1, lines: 1}});
    const preferredTarget: Lang | null = anyExisting ? (explainVia[anyExisting.lang] ?? nativeLanguage) : null;
    let song = preferredTarget ? await songsCol.findOne({youtubeId, nativeLang: preferredTarget}) : null;

    if (!song) {
        let artist: string;
        let title: string;
        let thumbnailUrl: string;
        let rawLines: {timeSec: number | null; text: string}[];
        let lyricsSource: 'lrclib' | 'manual';
        let lrcDurationSec: number | null = null;
        let syncStatus: SongDoc['syncStatus'] = 'pending';
        let alignedAt: Date | null = null;

        if (anyExisting && !body.lyrics) {
            artist = anyExisting.artist;
            title = anyExisting.title;
            thumbnailUrl = anyExisting.thumbnailUrl;
            rawLines = anyExisting.lines.map((l) => ({timeSec: l.timeSec, text: l.text}));
            lyricsSource = anyExisting.lyricsSource;
            lrcDurationSec = anyExisting.lrcDurationSec ?? null;
            syncStatus = anyExisting.syncStatus ?? 'pending';
            alignedAt = anyExisting.alignedAt ?? null;
        } else {
            const ytMeta = await fetchYoutubeMeta(youtubeId);
            artist = body.artist?.trim() || ytMeta.artist;
            title = body.title?.trim() || ytMeta.title;
            thumbnailUrl = ytMeta.thumbnailUrl;
            if (body.lyrics) {
                rawLines = parsePlainLyrics(body.lyrics);
                if (!rawLines.length) throw Object.assign(new Error('Provided lyrics are empty'), {statusCode: 400});
                lyricsSource = 'manual';
            } else {
                const hit = await searchLrclib(artist, title);
                if (!hit) {
                    return reply.code(422).send({
                        code: 'LYRICS_NOT_FOUND',
                        error: `Lyrics not found in LRCLIB for "${artist} - ${title}". You can adjust the title/artist or paste the lyrics manually.`,
                        artist,
                        title,
                        youtubeId,
                    });
                }
                rawLines = hit.lines;
                lyricsSource = 'lrclib';
                lrcDurationSec = hit.durationSec;
            }
        }

        const detectedHint = anyExisting?.lang ?? detectLyricsLang(rawLines);
        const targetLang: Lang = (detectedHint ? explainVia[detectedHint] : undefined) ?? nativeLanguage;
        // sprawdź cache jeszcze raz po rozpoznaniu języka docelowego
        song = await songsCol.findOne({youtubeId, nativeLang: targetLang});
        if (!song) {
            enforceRate('song_ai', uid, [{max: 5, windowMs: 86_400_000}], 'Daily limit of new song analyses (5) reached. Come back tomorrow.');
            const ai = await analyzeSongWithAi(rawLines, targetLang, {artist, title});
            const vocab = await attachWordRanks(database, ai.lang, ai.vocab);
            const doc: SongDoc = {
                youtubeId,
                nativeLang: targetLang,
                lang: ai.lang,
                title,
                artist,
                thumbnailUrl,
                lyricsSource,
                lrcDurationSec,
                syncStatus,
                alignedAt,
                lines: ai.lines,
                vocab,
                createdAt: now,
                updatedAt: now,
            };
            try {
                const ins = await songsCol.insertOne(doc);
                song = {...doc, _id: ins.insertedId};
            } catch {
                song = (await songsCol.findOne({youtubeId, nativeLang: targetLang}))!;
            }
        }
    }

    const userSongsCol = database.collection<UserSongDoc>('user_songs');
    await userSongsCol.updateOne(
        {userId: uid, youtubeId},
        {
            $setOnInsert: {userId: uid, youtubeId, knownWords: [], addedAt: now},
            $set: {songId: song._id!, lang: song.lang, title: song.title, artist: song.artist, updatedAt: now},
        },
        {upsert: true},
    );
    const savedUs = (await userSongsCol.findOne({userId: uid, youtubeId}))!;
    const state = await userSongState(database, uid, song.lang);
    return buildSongDetail(savedUs, song, state, nativeLanguage);
}

async function postSongWord(req: FastifyRequest) {
    const {id} = z.object({id: z.string()}).parse(req.params);
    if (!ObjectId.isValid(id)) throw Object.assign(new Error('Invalid song id'), {statusCode: 400});
    const {word: rawWord, action} = songWordBody.parse(req.body);
    const database = await db();
    const uid = userId(req);
    const us = await database.collection<UserSongDoc>('user_songs').findOne({_id: new ObjectId(id), userId: uid});
    if (!us) throw Object.assign(new Error('Song not found'), {statusCode: 404});
    const song = await database.collection<SongDoc>('songs').findOne({_id: us.songId});
    if (!song) throw Object.assign(new Error('Song data not found'), {statusCode: 404});

    const match = song.vocab.find((v) => v.word.toLowerCase() === rawWord.toLowerCase());
    const word = match?.word ?? rawWord;
    const now = new Date();
    const userSongsCol = database.collection<UserSongDoc>('user_songs');
    const queueCol = database.collection<QueueDoc>('user_queue');

    if (action === 'queue') {
        const existingCard = await database.collection<CardDoc>('srs_cards').findOne({userId: uid, lang: song.lang, word}, {projection: {_id: 1}});
        if (!existingCard) {
            const line = match ? song.lines[match.lineIndex] : undefined;
            const songLabel = song.artist ? `${song.artist} — ${song.title}` : song.title;
            await queueCol.updateOne(
                {userId: uid, lang: song.lang, word},
                {
                    $setOnInsert: {userId: uid, lang: song.lang, word, addedAt: now},
                    $set: {
                        status: 'pending',
                        source: 'song',
                        sourceId: `yt:${song.youtubeId}`,
                        bookTitle: songLabel,
                        ...(line?.text ? {contextSentence: line.text} : {}),
                        updatedAt: now,
                    },
                    $unset: {dismissedAt: ''},
                },
                {upsert: true},
            );
            // w tle wstępnie wygeneruj definicję, żeby karta czekała gotowa na sesję
            void database.collection('definitions').findOne({lang: song.lang, style: 'wordup', word}, {projection: {_id: 1}})
                .then((exists) => (exists ? null : lexifyDefine(word, song.lang)))
                .catch(() => {});
        }
        await userSongsCol.updateOne({_id: us._id}, {$pull: {knownWords: word}, $set: {updatedAt: now}});
    } else if (action === 'know') {
        await userSongsCol.updateOne({_id: us._id}, {$addToSet: {knownWords: word}, $set: {updatedAt: now}});
        await queueCol.updateMany(
            {userId: uid, lang: song.lang, word, status: 'pending'},
            {$set: {status: 'dismissed', dismissedAt: now, updatedAt: now}},
        );
    } else {
        await userSongsCol.updateOne({_id: us._id}, {$pull: {knownWords: word}, $set: {updatedAt: now}});
        await queueCol.updateMany(
            {userId: uid, lang: song.lang, word, status: 'pending'},
            {$set: {status: 'dismissed', dismissedAt: now, updatedAt: now}},
        );
    }

    const updatedUs = (await userSongsCol.findOne({_id: us._id}))!;
    const user = await loadUser(database, uid);
    const state = await userSongState(database, uid, song.lang);
    return buildSongDetail(updatedUs, song, state, settingsOf(user).nativeLanguage);
}

// ---- automatyczna synchronizacja tekstu piosenki z audio YouTube (worker Whisper w tle) ----
async function getSongToAlign(req: FastifyRequest, reply: FastifyReply) {
    requireServiceToken(req);
    const database = await db();
    const now = new Date();
    const staleBefore = new Date(now.getTime() - 5 * 60_000);
    const songsCol = database.collection<SongDoc>('songs');
    const claimed = await songsCol.findOneAndUpdate(
        {
            syncStatus: 'pending',
            $or: [{alignClaimedAt: null}, {alignClaimedAt: {$exists: false}}, {alignClaimedAt: {$lt: staleBefore}}],
        },
        {$set: {alignClaimedAt: now}},
        {sort: {createdAt: 1}, returnDocument: 'after'},
    );
    if (!claimed) return reply.code(404).send({error: 'No songs pending alignment'});
    // oznacz też inne wersje językowe tego samego filmu, żeby worker nie pobierał go dwa razy
    await songsCol.updateMany({youtubeId: claimed.youtubeId}, {$set: {alignClaimedAt: now}});
    return {
        youtubeId: claimed.youtubeId,
        lang: claimed.lang,
        lines: claimed.lines.map((l) => ({index: l.index, timeSec: l.timeSec, text: l.text})),
    };
}

async function postSongAligned(req: FastifyRequest) {
    requireServiceToken(req);
    const {youtubeId} = z.object({youtubeId: z.string().regex(/^[a-zA-Z0-9_-]{11}$/)}).parse(req.params);
    const body = songAlignedBody.parse(req.body);
    const database = await db();
    const songsCol = database.collection<SongDoc>('songs');
    const docs = await songsCol.find({youtubeId}).toArray();
    if (!docs.length) throw Object.assign(new Error('Song not found'), {statusCode: 404});
    const now = new Date();

    if (body.failed || !body.whisperWords?.length) {
        await songsCol.updateMany(
            {youtubeId},
            {$set: {syncStatus: 'failed', updatedAt: now}, $unset: {alignClaimedAt: ''}},
        );
        return {ok: true, syncStatus: 'failed' as const, updated: docs.length};
    }

    const whisperWords: WhisperWord[] = body.whisperWords;
    let firstTimes: (number | null)[] = [];
    for (const doc of docs) {
        const times = alignLinesToWhisperWords(doc.lines, whisperWords);
        if (!firstTimes.length) firstTimes = times;
        const updatedLines = doc.lines.map((l, i) => ({...l, timeSec: times[i] ?? l.timeSec}));
        await songsCol.updateOne(
            {_id: doc._id},
            {$set: {lines: updatedLines, syncStatus: 'aligned', alignedAt: now, updatedAt: now}, $unset: {alignClaimedAt: ''}},
        );
    }
    return {ok: true, syncStatus: 'aligned' as const, updated: docs.length, times: firstTimes};
}

async function deleteSong(req: FastifyRequest) {
    const {id} = z.object({id: z.string()}).parse(req.params);
    if (!ObjectId.isValid(id)) throw Object.assign(new Error('Invalid song id'), {statusCode: 400});
    const database = await db();
    const uid = userId(req);
    const res = await database.collection<UserSongDoc>('user_songs').deleteOne({_id: new ObjectId(id), userId: uid});
    if (!res.deletedCount) throw Object.assign(new Error('Song not found'), {statusCode: 404});
    return {ok: true};
}

// ---- Listen (miks techno z najtrudniejszych słówek — render w tle do MP3 na S3) ----
const createListenBody = z.object({
    count: z.number().int().min(4).max(30).default(12),
    bpm: z.number().int().min(110).max(145).default(128),
    title: z.string().trim().max(120).optional(),
});

function publicListenTrack(t: ListenTrackDoc) {
    return {
        id: t._id!.toHexString(),
        title: t.title,
        dayKey: t.dayKey,
        kind: t.kind,
        status: t.status,
        error: t.error ?? null,
        bpm: t.bpm,
        targetCount: t.targetCount,
        langs: t.langs,
        wordCount: t.wordCount,
        durationSec: t.durationSec,
        audioUrl: t.audioUrl,
        timeline: t.timeline,
        createdAt: t.createdAt.toISOString(),
    };
}

async function getListenTracks(req: FastifyRequest) {
    const database = await db();
    const uid = userId(req);
    const user = await loadUser(database, uid);
    // automatycznie zapewnij gotowy dzienny miks w tle, jeśli użytkownik ma już jakieś karty
    await ensureDailyTrack(database, user, tzOf(req));
    const tracks = await database.collection<ListenTrackDoc>('listen_tracks')
        .find({userId: uid})
        .sort({createdAt: -1})
        .limit(40)
        .toArray();
    if (tracks.some((t) => t.status === 'pending')) triggerListenDrain(getDb);
    return {tracks: tracks.map(publicListenTrack)};
}

async function postListenTrack(req: FastifyRequest) {
    const body = createListenBody.parse(req.body ?? {});
    const database = await db();
    const uid = userId(req);
    enforceRate('listen_track', uid, [{max: 4, windowMs: 86_400_000}], 'Daily limit of custom mixes (4) reached. Come back tomorrow.');
    const active = await database.collection<ListenTrackDoc>('listen_tracks').countDocuments({userId: uid, status: {$in: ['pending', 'rendering']}});
    if (active >= 2) {
        throw Object.assign(new Error('A mix is already being rendered — please wait for it to finish.'), {statusCode: 429});
    }
    const user = await loadUser(database, uid);
    const {learningLanguages} = settingsOf(user);
    const cardCount = await database.collection('srs_cards').countDocuments({userId: uid, lang: {$in: learningLanguages}});
    if (cardCount < 1) {
        throw Object.assign(new Error('Learn a few words first so we can build a mix from your cards.'), {statusCode: 422});
    }
    const now = new Date();
    const doc: ListenTrackDoc = {
        userId: uid,
        title: body.title || formatTrackTitle('custom', null, body.bpm),
        dayKey: null,
        kind: 'custom',
        status: 'pending',
        error: null,
        bpm: body.bpm,
        targetCount: body.count,
        langs: learningLanguages,
        wordCount: 0,
        durationSec: 0,
        audioUrl: null,
        s3Key: null,
        timeline: [],
        createdAt: now,
        updatedAt: now,
    };
    const ins = await database.collection<ListenTrackDoc>('listen_tracks').insertOne(doc);
    triggerListenDrain(getDb);
    return publicListenTrack({...doc, _id: ins.insertedId});
}

async function deleteListenTrack(req: FastifyRequest) {
    const {id} = z.object({id: z.string()}).parse(req.params);
    if (!ObjectId.isValid(id)) throw Object.assign(new Error('Invalid track id'), {statusCode: 400});
    const database = await db();
    const uid = userId(req);
    const col = database.collection<ListenTrackDoc>('listen_tracks');
    const existing = await col.findOne({_id: new ObjectId(id), userId: uid});
    if (!existing) throw Object.assign(new Error('Track not found'), {statusCode: 404});
    await col.deleteOne({_id: existing._id});
    if (existing.s3Key && config.NODE_ENV !== 'test' && config.NODE_ENV !== 'e2e') {
        void new S3Adapter().delete(existing.s3Key).catch(() => {});
    }
    return {ok: true};
}

// ---- AI Tutor prompt export (wsad do ChatGPT / Claude z przeglądarki) + osobiste tokeny MCP ----
const tutorPromptQuery = z.object({
    langs: z.string().max(40).optional(),
    focus: z.enum(['grammar', 'vocab', 'full']).default('grammar'),
    promptLang: z.enum(['pl', 'en']).optional(),
    days: z.coerce.number().int().min(1).max(365).default(30),
    limit: z.coerce.number().int().min(5).max(40).default(18),
});

async function getTutorPrompt(req: FastifyRequest) {
    const q = tutorPromptQuery.parse(req.query);
    const database = await db();
    const uid = userId(req);
    const langs = q.langs ? q.langs.split(',').map((s) => s.trim()).filter(Boolean) : undefined;
    const diagnostic = await buildLearningDiagnostic(database, uid, {langs, days: q.days, limit: q.limit});
    const prompt = renderTutorPrompt(diagnostic, {focus: q.focus, promptLang: q.promptLang});
    return {prompt, diagnostic};
}

const createTokenBody = z.object({
    name: z.string().trim().min(1).max(60).default('MCP client'),
});

async function getApiTokens(req: FastifyRequest) {
    const database = await db();
    const uid = userId(req);
    const docs = await database.collection<ApiTokenDoc>('api_tokens')
        .find({userId: uid})
        .sort({createdAt: -1})
        .limit(20)
        .toArray();
    return {
        tokens: docs.map((d) => ({
            id: d._id!.toHexString(),
            name: d.name,
            prefix: d.prefix,
            createdAt: d.createdAt.toISOString(),
            lastUsedAt: d.lastUsedAt ? d.lastUsedAt.toISOString() : null,
        })),
    };
}

async function postApiToken(req: FastifyRequest) {
    const body = createTokenBody.parse(req.body ?? {});
    const database = await db();
    const uid = userId(req);
    if ((await database.collection<ApiTokenDoc>('api_tokens').countDocuments({userId: uid})) >= 20) {
        throw Object.assign(new Error('Maximum number of API tokens reached (20). Revoke an old token first.'), {statusCode: 400});
    }
    const {token, doc} = await createApiToken(database, uid, body.name);
    return {
        id: doc._id!.toHexString(),
        name: doc.name,
        prefix: doc.prefix,
        token,
        createdAt: doc.createdAt.toISOString(),
        lastUsedAt: null,
    };
}

async function deleteApiToken(req: FastifyRequest) {
    const {id} = z.object({id: z.string()}).parse(req.params);
    if (!ObjectId.isValid(id)) throw Object.assign(new Error('Invalid token id'), {statusCode: 400});
    const database = await db();
    const res = await database.collection<ApiTokenDoc>('api_tokens').deleteOne({_id: new ObjectId(id), userId: userId(req)});
    if (!res.deletedCount) throw Object.assign(new Error('Token not found'), {statusCode: 404});
    return {ok: true};
}

export function registerV2(server: FastifyInstance) {
    server.get('/v2/me', PROTECTED, wrap(getMe));
    server.get('/v2/push/key', PROTECTED, wrap(async () => ({publicKey: pushConfigured() ? config.VAPID_PUBLIC_KEY : null})));
    server.post('/v2/push/subscribe', PROTECTED, wrap(postPushSubscribe));
    server.post('/v2/push/unsubscribe', PROTECTED, wrap(postPushUnsubscribe));
    server.post('/v2/push/test', PROTECTED, wrap(postPushTest));
    server.put('/v2/reminder', PROTECTED, wrap(putReminder));
    server.put('/v2/settings', PROTECTED, wrap(putSettings));
    server.get('/v2/targets', PROTECTED, wrap(getTargets));
    server.get('/v2/plan', PROTECTED, wrap(getPlan));
    server.post('/v2/study-time', PROTECTED, wrap(postStudyTime));
    server.get('/v2/queue', PROTECTED, wrap(getQueue));
    server.post('/v2/queue', PROTECTED, wrap(postQueue));
    server.post('/v2/queue/sync', PROTECTED, wrap(postQueueSync));
    server.delete('/v2/queue/:id', PROTECTED, wrap(deleteQueueItem));
    server.get('/v2/songs', PROTECTED, wrap(getSongs));
    server.post('/v2/songs', PROTECTED, wrap(postSong));
    server.get('/v2/songs/to-align', wrap(getSongToAlign));
    server.post('/v2/songs/:youtubeId/aligned', wrap(postSongAligned));
    server.get('/v2/songs/:id', PROTECTED, wrap(getSongById));
    server.get('/v2/songs/:id/backup', PROTECTED, wrap(getSongBackup));
    server.post('/v2/songs/:id/word', PROTECTED, wrap(postSongWord));
    server.delete('/v2/songs/:id', PROTECTED, wrap(deleteSong));
    episodeRoutes(server, PROTECTED, wrap);
    server.get('/v2/listen/tracks', PROTECTED, wrap(getListenTracks));
    server.post('/v2/listen/tracks', PROTECTED, wrap(postListenTrack));
    server.delete('/v2/listen/tracks/:id', PROTECTED, wrap(deleteListenTrack));
    server.get('/v2/tutor/prompt', PROTECTED, wrap(getTutorPrompt));
    server.get('/v2/tokens', PROTECTED, wrap(getApiTokens));
    server.post('/v2/tokens', PROTECTED, wrap(postApiToken));
    server.delete('/v2/tokens/:id', PROTECTED, wrap(deleteApiToken));
    server.get('/v2/session', PROTECTED, wrap(getSession));
    server.post('/v2/session/sync', PROTECTED, wrap(postSessionSync));
    server.get('/v2/practice', PROTECTED, wrap(getPractice));
    server.get('/v2/dictionary', PROTECTED, wrap(async req => {
        const {q, langs, offset} = z.object({
            q: z.string().trim().min(1).max(100),
            langs: z.string().max(14).transform(s => s.split(',')).pipe(z.array(langSchema)),
            offset: z.coerce.number().int().nonnegative().default(0),
        }).parse(req.query);
        return (await dictionary(await db())).search(q, langs, offset);
    }));
    server.get('/v2/dictionary/entry', PROTECTED, wrap(async req => {
        const {lang, word} = z.object({lang: langSchema, word: z.string().trim().min(1).max(100)}).parse(req.query);
        return {entry: await lookup(await db(), userId(req), lang, word)};
    }));
    server.get('/v2/words/:definitionId/note', PROTECTED, wrap(getWordNote));
    server.put('/v2/words/:definitionId/note', PROTECTED, wrap(putWordNote));
    server.delete('/v2/words/:definitionId/note', PROTECTED, wrap(deleteWordNote));
    server.get('/v2/words/:definitionId/mistakes', PROTECTED, wrap(getWordMistakes));
    server.get('/v2/words/:definitionId/related', PROTECTED, wrap(getRelated));
    server.get('/v2/words/:definitionId/memory', PROTECTED, wrap(getWordMemory));
    server.post('/v2/review', PROTECTED, wrap(postReview));
    server.post('/v2/review/preview', PROTECTED, wrap(postReviewPreview));
    server.post('/v2/exercise/cloze', PROTECTED, wrap(postCloze));
    server.post('/v2/exercise/chunks', PROTECTED, wrap(postChunks));
    server.get('/v2/writing/task', PROTECTED, wrap(getWritingTask));
    server.get('/v2/writing', PROTECTED, wrap(getWritings));
    server.post('/v2/writing', PROTECTED, wrap(postWriting));
    server.get('/v2/vocabulary', PROTECTED, wrap(getVocabulary));
    server.get('/v2/contrasts', PROTECTED, wrap(getContrasts));
    server.post('/v2/exercise/contrast', PROTECTED, wrap(postContrast));
    server.post('/v2/exercise/contrast/answer', PROTECTED, wrap(async req => saveChoice(await db(), userId(req), req.body)));
    server.post('/v2/exercise/contrast/done', PROTECTED, wrap(postContrastDone));
    server.post('/v2/check', PROTECTED, wrap(postCheck));
    server.post('/v2/exercise/report', PROTECTED, wrap(postReport));
    server.post('/v2/transcribe', {...PROTECTED, bodyLimit: 16 * 1048576}, wrap(postTranscribe));
    server.get('/v2/stats', PROTECTED, wrap(getStats));
    server.get('/v2/stats/detail', PROTECTED, wrap(getStatsDetail));
    server.get('/v2/stats/log', PROTECTED, wrap(async (req: FastifyRequest) => statsLog(await db(), userId(req))));
    server.get('/v2/stats/wordlist', PROTECTED, wrap(getWordlist));
    server.get('/v2/stats/vocab-model', PROTECTED, wrap(getVocabModel));
    server.get('/v2/stats/known', PROTECTED, wrap(getKnownWords));
}
