import {describe, it, expect, beforeAll, afterAll, beforeEach} from 'vitest';
import {MongoMemoryServer} from 'mongodb-memory-server';
import {MongoClient, ObjectId, type Db} from 'mongodb';
import {
    extractContextForWord,
    markReadestMastered,
    resetReadestCacheForTests,
    syncReadestForUser,
    type QueueDoc,
    type ReadestVocabRow,
} from './readest';

describe('extractContextForWord', () => {
    it('returns direct occurrence when present on the learning row', () => {
        const row: ReadestVocabRow = {
            id: 'en:saunter', lang: 'en', word: 'saunter', word_key: 'saunter', state: 'learning',
            occurrences: [{sentence: 'She began to saunter down the hall.', bookTitle: 'Bad Blood', at: 1_000_000}],
        };
        expect(extractContextForWord(row, [row])).toEqual({
            contextSentence: 'She began to saunter down the hall.',
            bookTitle: 'Bad Blood',
        });
    });

    it('matches context from a nearby inflected lookup when dictionary lemma has no occurrences', () => {
        const base = 1_700_000_000_000;
        const rows: ReadestVocabRow[] = [
            {
                id: 'en:sauntered', lang: 'en', word: 'sauntered', word_key: 'sauntered', state: 'none',
                occurrences: [{sentence: 'She sauntered around with a smile.', bookTitle: 'Bad Blood', at: base}],
            },
            {
                id: 'en:saunter', lang: 'en', word: 'saunter', word_key: 'saunter', state: 'learning',
                occurrences: [], created_at: base + 12_000,
            },
            {
                id: 'en:rumpled', lang: 'en', word: 'rumpled', word_key: 'rumpled', state: 'none',
                occurrences: [{sentence: 'A rumpled dresser with piercing green eyes.', bookTitle: 'Bad Blood', at: base + 5_000}],
            },
            {
                id: 'en:rumple', lang: 'en', word: 'rumple', word_key: 'rumple', state: 'learning',
                occurrences: [], created_at: base + 20_000,
            },
            {
                id: 'en:stroll', lang: 'en', word: 'stroll', word_key: 'stroll', state: 'learning',
                occurrences: [], created_at: base + 25_000,
            },
        ];

        expect(extractContextForWord(rows[1], rows)).toEqual({
            contextSentence: 'She sauntered around with a smile.',
            bookTitle: 'Bad Blood',
        });
        expect(extractContextForWord(rows[3], rows)).toEqual({
            contextSentence: 'A rumpled dresser with piercing green eyes.',
            bookTitle: 'Bad Blood',
        });
        // niepasujące słowo ("stroll") nie kradnie zdania od "sauntered"
        expect(extractContextForWord(rows[4], rows)).toEqual({});
    });
});

describe('syncReadestForUser', () => {
    let mongod: MongoMemoryServer;
    let client: MongoClient;
    let db: Db;

    beforeAll(async () => {
        mongod = await MongoMemoryServer.create();
        client = await MongoClient.connect(mongod.getUri());
        db = client.db('readest_test');
    }, 60_000);

    afterAll(async () => {
        await client?.close();
        await mongod?.stop();
    });

    beforeEach(async () => {
        await db.dropDatabase();
        resetReadestCacheForTests();
    });

    const mockFetch = (vocabRows: ReadestVocabRow[], patched: {url: string; body: unknown}[] = []): typeof fetch => {
        return (async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input);
            if (init?.method === 'PATCH') {
                patched.push({url, body: JSON.parse(String(init.body))});
                return new Response(null, {status: 204});
            }
            if (url.includes('/auth/v1/admin/users')) {
                return new Response(JSON.stringify({
                    users: [{id: 'readest-uid-1', email: 'reader@example.com', email_confirmed_at: '2026-12-14T00:00:00Z'}],
                }), {status: 200});
            }
            if (url.includes('/rest/v1/vocabulary')) {
                return new Response(JSON.stringify(vocabRows), {status: 200});
            }
            return new Response('not found', {status: 404});
        }) as typeof fetch;
    };

    it('imports learning words with context, skips existing cards, and dismisses unmarked words', async () => {
        const uid = new ObjectId();
        await db.collection('words').insertMany([
            {lang: 'en', word: 'stroll', rank: 8238},
            {lang: 'de', word: 'Haus', rank: 120},
        ]);
        await db.collection('srs_cards').insertOne({userId: uid, lang: 'en', word: 'stroll', definitionId: new ObjectId()});

        const base = 1_700_000_000_000;
        const rows: ReadestVocabRow[] = [
            {id: 'en:stroll', lang: 'en', word: 'stroll', word_key: 'stroll', state: 'learning', occurrences: [], created_at: base},
            {id: 'en:sauntered', lang: 'en', word: 'sauntered', word_key: 'sauntered', state: 'none', occurrences: [{sentence: 'She sauntered around.', bookTitle: 'Bad Blood', at: base}]},
            {id: 'en:saunter', lang: 'en', word: 'saunter', word_key: 'saunter', state: 'learning', occurrences: [], created_at: base + 10_000},
            {id: 'de:haus', lang: 'de', word: 'haus', word_key: 'haus', state: 'learning', occurrences: [], created_at: base + 15_000},
            {id: 'fr:maison', lang: 'fr', word: 'maison', word_key: 'maison', state: 'learning', occurrences: [], created_at: base + 20_000},
        ];

        const r1 = await syncReadestForUser(db, uid, 'reader@example.com', {
            force: true, baseUrl: 'https://readest.test', serviceKey: 'secret', fetchImpl: mockFetch(rows),
        });
        expect(r1).toEqual({connected: true, added: 2, dismissed: 0, totalPending: 2});

        const queued = await db.collection<QueueDoc>('user_queue').find({userId: uid, status: 'pending'}).sort({word: 1}).toArray();
        expect(queued.map((q) => `${q.lang}:${q.word}`)).toEqual(['de:Haus', 'en:saunter']);
        expect(queued.find((q) => q.word === 'saunter')).toMatchObject({
            bookTitle: 'Bad Blood',
            contextSentence: 'She sauntered around.',
            source: 'readest',
            sourceId: 'en:saunter',
        });

        // odznaczenie "Haus" w Readest usuwa go z oczekującej kolejki
        const r2 = await syncReadestForUser(db, uid, 'reader@example.com', {
            force: true, baseUrl: 'https://readest.test', serviceKey: 'secret',
            fetchImpl: mockFetch(rows.filter((x) => x.id !== 'de:haus')),
        });
        expect(r2).toEqual({connected: true, added: 0, dismissed: 1, totalPending: 1});

        // markReadestMastered wysyła PATCH na właściwe źródło
        const patched: {url: string; body: unknown}[] = [];
        const ok = await markReadestMastered(db, uid, 'reader@example.com', 'en', 'saunter', {
            baseUrl: 'https://readest.test', serviceKey: 'secret', fetchImpl: mockFetch([], patched),
        });
        expect(ok).toBe(true);
        expect(patched).toHaveLength(1);
        expect(patched[0].url).toContain('id=eq.en%3Asaunter');
        expect(patched[0].body).toMatchObject({state: 'mastered'});
    });
});
