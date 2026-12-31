// Synchronizacja słówek oznaczonych jako "learning" w self-hosted Readest → kolejka `user_queue` w MongoDB.
// Łączy użytkowników po zweryfikowanym e-mailu (GoTrue /auth/v1/admin/users + PostgREST /rest/v1/vocabulary).
// Bez READEST_URL / READEST_SERVICE_ROLE_KEY wszystkie funkcje są bezpiecznym no-op.
import {ObjectId, type Db} from 'mongodb';
import {config} from '../config';
import {Sentry} from '../sentry';

export const QUEUE_LANGS = new Set(['en', 'de', 'es', 'pl', 'ru'] as const);
export type QueueLang = 'en' | 'de' | 'es' | 'pl' | 'ru';

export interface QueueDoc {
    _id?: ObjectId;
    userId: ObjectId;
    lang: QueueLang;
    word: string;
    source: 'readest' | 'song' | 'episode' | 'manual';
    sourceId?: string;
    bookTitle?: string;
    contextSentence?: string;
    status: 'pending' | 'started' | 'dismissed';
    addedAt: Date;
    startedAt?: Date;
    dismissedAt?: Date;
    updatedAt: Date;
}

export interface ReadestOccurrence {
    sentence?: string;
    bookTitle?: string;
    bookAuthor?: string;
    at?: number;
}

export interface ReadestVocabRow {
    id: string;
    user_id?: string;
    lang: string;
    word: string;
    word_key: string;
    state: 'none' | 'learning' | 'mastered';
    occurrences?: ReadestOccurrence[];
    created_at?: number;
    modified_at?: number;
    deleted_at?: number | null;
    updated_at?: string;
}

export interface SyncResult {
    connected: boolean;
    added: number;
    dismissed: number;
    totalPending: number;
}

const SYNC_THROTTLE_MS = 60_000;
const USERS_CACHE_MS = 5 * 60_000;
const CONTEXT_MATCH_WINDOW_MS = 10 * 60_000;
const FETCH_TIMEOUT_MS = 5_000;

let indexesReady = false;
let emailToReadestId: {at: number; map: Map<string, string>} | null = null;
const lastUserSync = new Map<string, number>();

export const readestConfigured = () => Boolean(config.READEST_URL && config.READEST_SERVICE_ROLE_KEY);

export async function ensureQueueIndexes(db: Db) {
    if (indexesReady) return;
    const col = db.collection<QueueDoc>('user_queue');
    await col.createIndex({userId: 1, lang: 1, word: 1}, {unique: true});
    await col.createIndex({userId: 1, lang: 1, status: 1, addedAt: 1});
    indexesReady = true;
}

// Dopasowanie zdania kontekstowego z książki:
// Gdy użytkownik kliknie w tekście odmienioną formę ("sauntered", state=none, occurrences=[...]),
// a w słowniku zaznaczy "uczę się" na lemacie ("saunter", state=learning, occurrences=[]),
// łączymy je po wspólnym rdzeniu w oknie ±10 minut.
export function extractContextForWord(row: ReadestVocabRow, allRows: ReadestVocabRow[]): {bookTitle?: string; contextSentence?: string} {
    const direct = row.occurrences?.find((o) => o?.sentence?.trim());
    if (direct?.sentence) {
        return {
            contextSentence: direct.sentence.trim(),
            ...(direct.bookTitle?.trim() ? {bookTitle: direct.bookTitle.trim()} : {}),
        };
    }
    const key = (row.word_key || row.word).toLowerCase().trim();
    if (key.length < 3) return {};
    // rdzeń bez końcowego 'e' (np. rumple → rumpl pasuje do rumpled)
    const stem = key.length >= 4 && key.endsWith('e') ? key.slice(0, -1) : key;
    const rowTime = row.created_at ?? row.modified_at ?? 0;

    let best: {dist: number; occ: ReadestOccurrence} | null = null;
    for (const other of allRows) {
        if (other.id === row.id || other.lang !== row.lang || !other.occurrences?.length) continue;
        const otherKey = (other.word_key || other.word).toLowerCase().trim();
        const matchesStem = otherKey === key || otherKey.startsWith(stem) || (otherKey.length >= 4 && key.startsWith(otherKey));
        if (!matchesStem) continue;
        for (const occ of other.occurrences) {
            if (!occ?.sentence?.trim()) continue;
            const dist = rowTime && occ.at ? Math.abs(rowTime - occ.at) : 0;
            if (rowTime && occ.at && dist > CONTEXT_MATCH_WINDOW_MS) continue;
            if (!best || dist < best.dist) best = {dist, occ};
        }
    }
    if (!best?.occ.sentence) return {};
    return {
        contextSentence: best.occ.sentence.trim(),
        ...(best.occ.bookTitle?.trim() ? {bookTitle: best.occ.bookTitle.trim()} : {}),
    };
}

function authHeaders(serviceKey: string) {
    return {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
    };
}

async function loadReadestUsers(baseUrl: string, serviceKey: string, fetchImpl: typeof fetch, force = false): Promise<Map<string, string>> {
    if (!force && emailToReadestId && Date.now() - emailToReadestId.at < USERS_CACHE_MS) {
        return emailToReadestId.map;
    }
    const map = new Map<string, string>();
    // stronicowanie po 200 użytkowników (wystarczy dla tysięcy kont)
    for (let page = 1; page <= 20; page++) {
        const res = await fetchImpl(`${baseUrl}/auth/v1/admin/users?page=${page}&per_page=200`, {
            headers: authHeaders(serviceKey),
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
        if (!res.ok) throw new Error(`Readest users API ${res.status}`);
        const body = (await res.json()) as {users?: {id: string; email?: string; email_confirmed_at?: string | null}[]};
        const users = body.users ?? [];
        for (const u of users) {
            if (u.email && u.email_confirmed_at) map.set(u.email.toLowerCase(), u.id);
        }
        if (users.length < 200) break;
    }
    emailToReadestId = {at: Date.now(), map};
    return map;
}

// Dopasowanie pisowni słowa z Readest do kolekcji `words` (np. niemieckie rzeczowniki wielką literą, angielskie "I")
async function canonicalizeWord(db: Db, lang: QueueLang, raw: string): Promise<string> {
    const trimmed = raw.trim();
    if (!trimmed) return '';
    if (lang === 'en' && trimmed.toLowerCase() === 'i') return 'I';
    const exact = await db.collection('words').findOne({lang, word: trimmed}, {projection: {_id: 0, word: 1}});
    if (exact?.word) return String(exact.word);
    if (lang === 'de') {
        const cap = trimmed[0].toUpperCase() + trimmed.slice(1).toLowerCase();
        const foundCap = await db.collection('words').findOne({lang, word: cap}, {projection: {_id: 0, word: 1}});
        if (foundCap?.word) return String(foundCap.word);
    }
    return trimmed.toLowerCase();
}

export async function syncReadestForUser(
    db: Db,
    uid: ObjectId,
    email: string | undefined,
    opts: {
        force?: boolean;
        baseUrl?: string;
        serviceKey?: string;
        fetchImpl?: typeof fetch;
        now?: Date;
    } = {},
): Promise<SyncResult> {
    const baseUrl = (opts.baseUrl ?? config.READEST_URL).replace(/\/+$/, '');
    const serviceKey = opts.serviceKey ?? config.READEST_SERVICE_ROLE_KEY;
    const fetchImpl = opts.fetchImpl ?? fetch;
    const col = db.collection<QueueDoc>('user_queue');

    if (!baseUrl || !serviceKey || !email) {
        const totalPending = await col.countDocuments({userId: uid, status: 'pending'});
        return {connected: false, added: 0, dismissed: 0, totalPending};
    }

    const cacheKey = uid.toHexString();
    const nowMs = (opts.now ?? new Date()).getTime();
    if (!opts.force) {
        const prev = lastUserSync.get(cacheKey);
        if (prev && nowMs - prev < SYNC_THROTTLE_MS) {
            const totalPending = await col.countDocuments({userId: uid, status: 'pending'});
            return {connected: true, added: 0, dismissed: 0, totalPending};
        }
    }

    await ensureQueueIndexes(db);
    let usersMap = await loadReadestUsers(baseUrl, serviceKey, fetchImpl, false);
    let readestUid = usersMap.get(email.toLowerCase());
    if (!readestUid && opts.force) {
        // świeżo założone konto w Readest — odśwież cache
        usersMap = await loadReadestUsers(baseUrl, serviceKey, fetchImpl, true);
        readestUid = usersMap.get(email.toLowerCase());
    }
    if (!readestUid) {
        lastUserSync.set(cacheKey, nowMs);
        const totalPending = await col.countDocuments({userId: uid, status: 'pending'});
        return {connected: false, added: 0, dismissed: 0, totalPending};
    }

    const url = `${baseUrl}/rest/v1/vocabulary?user_id=eq.${encodeURIComponent(readestUid)}&deleted_at=is.null&select=id,lang,word,word_key,state,occurrences,created_at,modified_at,updated_at`;
    const res = await fetchImpl(url, {
        headers: authHeaders(serviceKey),
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`Readest vocabulary API ${res.status}`);
    const rows = (await res.json()) as ReadestVocabRow[];

    const cards = new Set(
        (await db.collection('srs_cards').find({userId: uid}, {projection: {lang: 1, word: 1}}).toArray())
            .map((c) => `${c.lang}:${String(c.word).toLowerCase()}`),
    );
    const existingBySource = new Map(
        (await col.find({userId: uid, source: 'readest'}).toArray())
            .filter((d) => d.sourceId)
            .map((d) => [d.sourceId!, d]),
    );

    const activeLearningIds = new Set<string>();
    const now = opts.now ?? new Date();
    let added = 0;

    for (const row of rows) {
        if (row.state !== 'learning') continue;
        const lang = row.lang.toLowerCase() as QueueLang;
        if (!QUEUE_LANGS.has(lang)) continue;

        const word = await canonicalizeWord(db, lang, row.word || row.word_key);
        if (!word) continue;
        activeLearningIds.add(row.id);

        const ctx = extractContextForWord(row, rows);
        const alreadyCard = cards.has(`${lang}:${word.toLowerCase()}`);
        const prev = existingBySource.get(row.id);

        if (alreadyCard) {
            // użytkownik już uczy się tego słowa w FSRS
            if (prev && prev.status === 'pending') {
                await col.updateOne({_id: prev._id}, {$set: {status: 'started', startedAt: now, updatedAt: now}});
            }
            continue;
        }

        // nie przywracamy słowa ręcznie odrzuconego w LexiDrift, chyba że w Readest było zmienione później
        if (prev?.status === 'dismissed') {
            const readestMod = row.modified_at ?? 0;
            const dismissedAt = prev.dismissedAt?.getTime() ?? 0;
            if (!readestMod || readestMod <= dismissedAt) continue;
            await col.updateOne(
                {_id: prev._id},
                {$set: {status: 'pending', updatedAt: now, ...ctx}, $unset: {dismissedAt: ''}},
            );
            added++;
            continue;
        }

        const addedAt = row.created_at ? new Date(row.created_at) : now;
        const up = await col.updateOne(
            {userId: uid, lang, word},
            {
                $setOnInsert: {
                    userId: uid,
                    lang,
                    word,
                    source: 'readest',
                    status: 'pending',
                    addedAt,
                },
                $set: {
                    sourceId: row.id,
                    updatedAt: now,
                    ...(ctx.bookTitle ? {bookTitle: ctx.bookTitle} : {}),
                    ...(ctx.contextSentence ? {contextSentence: ctx.contextSentence} : {}),
                },
            },
            {upsert: true},
        );
        if (up.upsertedCount > 0) added++;
    }

    // Słowa odznaczone lub usunięte w Readest wycofujemy z oczekującej kolejki
    let dismissed = 0;
    for (const [sourceId, doc] of existingBySource) {
        if (doc.status === 'pending' && !activeLearningIds.has(sourceId)) {
            await col.updateOne({_id: doc._id}, {$set: {status: 'dismissed', dismissedAt: now, updatedAt: now}});
            dismissed++;
        }
    }

    lastUserSync.set(cacheKey, nowMs);
    const totalPending = await col.countDocuments({userId: uid, status: 'pending'});
    return {connected: true, added, dismissed, totalPending};
}

// Po opanowaniu słowa w LexiDrift (stabilność ≥ 21 dni) oznaczamy je jako `mastered` w Readest (best-effort)
export async function markReadestMastered(
    db: Db,
    uid: ObjectId,
    email: string | undefined,
    lang: QueueLang,
    word: string,
    opts: {baseUrl?: string; serviceKey?: string; fetchImpl?: typeof fetch} = {},
): Promise<boolean> {
    const baseUrl = (opts.baseUrl ?? config.READEST_URL).replace(/\/+$/, '');
    const serviceKey = opts.serviceKey ?? config.READEST_SERVICE_ROLE_KEY;
    const fetchImpl = opts.fetchImpl ?? fetch;
    if (!baseUrl || !serviceKey || !email) return false;

    const item = await db.collection<QueueDoc>('user_queue').findOne({userId: uid, lang, word, source: 'readest'});
    if (!item?.sourceId) return false;

    const usersMap = await loadReadestUsers(baseUrl, serviceKey, fetchImpl, false);
    const readestUid = usersMap.get(email.toLowerCase());
    if (!readestUid) return false;

    const nowMs = Date.now();
    const url = `${baseUrl}/rest/v1/vocabulary?user_id=eq.${encodeURIComponent(readestUid)}&id=eq.${encodeURIComponent(item.sourceId)}`;
    const res = await fetchImpl(url, {
        method: 'PATCH',
        headers: {...authHeaders(serviceKey), 'Content-Type': 'application/json', Prefer: 'return=minimal'},
        body: JSON.stringify({state: 'mastered', modified_at: nowMs, updated_at: new Date(nowMs).toISOString()}),
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    return res.ok;
}

// Pętla w tle: co 5 minut synchronizuje słówka z Readest dla pasujących kont i wstępnie dogenerowuje definicje w lexify
export function startReadestLoop(
    getDb: () => Promise<Db>,
    defineWord: (word: string, lang: QueueLang) => Promise<boolean>,
) {
    if (!readestConfigured()) return;
    let running = false;

    const tick = async () => {
        if (running) return;
        running = true;
        try {
            const db = await getDb();
            const baseUrl = config.READEST_URL.replace(/\/+$/, '');
            const usersMap = await loadReadestUsers(baseUrl, config.READEST_SERVICE_ROLE_KEY, fetch, true);
            if (!usersMap.size) return;

            const emails = [...usersMap.keys()];
            const lexUsers = await db.collection<{_id: ObjectId; email?: string}>('users')
                .find({email: {$in: emails}}, {projection: {_id: 1, email: 1}})
                .toArray();

            for (const u of lexUsers) {
                if (!u.email) continue;
                await syncReadestForUser(db, u._id, u.email, {force: true}).catch((e) => Sentry.captureException(e));
            }

            // Wstępne wygenerowanie brakujących definicji (max 5 na cykl), żeby karty czekały gotowe przy otwarciu aplikacji
            const pending = await db.collection<QueueDoc>('user_queue')
                .find({status: 'pending'})
                .sort({addedAt: 1})
                .limit(20)
                .toArray();
            let defined = 0;
            for (const item of pending) {
                if (defined >= 5) break;
                const exists = await db.collection('definitions').findOne(
                    {lang: item.lang, style: 'wordup', word: item.word},
                    {projection: {_id: 1}},
                );
                if (exists) continue;
                if (await defineWord(item.word, item.lang)) defined++;
            }
        } catch (e) {
            Sentry.captureException(e);
        } finally {
            running = false;
        }
    };

    const first = setTimeout(() => void tick(), 15_000);
    first.unref();
    const timer = setInterval(() => void tick(), 5 * 60_000);
    timer.unref();
}

export function resetReadestCacheForTests() {
    emailToReadestId = null;
    lastUserSync.clear();
    indexesReady = false;
}
