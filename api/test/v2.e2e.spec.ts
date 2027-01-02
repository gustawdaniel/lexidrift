import {afterAll, afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import jwt from 'jsonwebtoken';
import {ObjectId, type Db} from 'mongodb';
import {config} from '../src/config';
import {closeDb} from '../src/db';
import {planPairs} from '../src/v2/contrast';
import {reminderCounts} from '../src/v2/reminders';
import {lexifyDefine, resetDefineForTests} from '../src/v2/define';
import {attachWordRanks} from '../src/v2/songs';
import {fullRanks, parseList, rankDefinition, saveFullList} from '../src/v2/fullList';
import {mergeCaseDuplicateCards} from '../scripts/merge-case-duplicate-cards';
import {applyPlan} from '../scripts/merge-case-duplicates';
import {ensureNoteIndexes} from '../src/v2/notes';
import {approveFeedback, rejectFeedback} from '../src/v2/feedback';
import {LANG, WORDS, noonOffset, resetDb, seedUser, seedWordsAndDefinitions, testApp} from './helpers';

// Weryfikacja tokenu Google bez sieci: "good:<email>" = poprawny token tego użytkownika
vi.mock('google-auth-library', () => ({
    OAuth2Client: class {
        async verifyIdToken({idToken}: {idToken: string}) {
            if (!idToken.startsWith('good:')) throw new Error('bad token');
            const email = idToken.slice(5);
            return {getPayload: () => ({email, email_verified: true, name: 'Google User', picture: `https://img.example/${idToken.length}.png`})};
        }
    },
}));

let db: Db;
let defs: Map<string, ObjectId>;

beforeEach(async () => {
    db = await resetDb();
    defs = await seedWordsAndDefinitions(db);
});

afterAll(async () => {
    await (await testApp()).close();
    await closeDb();
});

describe('auth', () => {
    it('rejects /v2 without a token and accepts our JWT', async () => {
        const app = await testApp();
        expect((await app.inject({method: 'GET', url: '/v2/me'})).statusCode).toBe(401);
        const {auth} = await seedUser(db);
        const me = await app.inject({method: 'GET', url: '/v2/me', headers: auth});
        expect(me.statusCode).toBe(200);
        expect(me.json().learningLanguages).toEqual([LANG]);
    });

    it('google-verify: bad input → 4xx, first login creates the user, next login reuses it', async () => {
        const app = await testApp();
        expect((await app.inject({method: 'POST', url: '/google-verify', payload: {}})).statusCode).toBe(400);
        expect((await app.inject({method: 'POST', url: '/google-verify', payload: {credential: 'forged'}})).statusCode).toBe(401);

        const first = await app.inject({method: 'POST', url: '/google-verify', payload: {credential: 'good:new@example.com'}});
        expect(first.statusCode).toBe(200);
        const body = first.json();
        expect(body.user).toMatchObject({email: 'new@example.com', fullName: 'Google User', roles: [], language: 'en', defaultLanguageToLearn: 'es'});
        const claims = jwt.verify(body.token, 'test') as jwt.JwtPayload;
        expect(claims).toMatchObject({sub: body.user.id, email: 'new@example.com', iss: 'api.lexidrift.com'});

        // token działa w /v2
        const me = await app.inject({method: 'GET', url: '/v2/me', headers: {authorization: `Bearer ${body.token}`}});
        expect(me.statusCode).toBe(200);

        const second = await app.inject({method: 'POST', url: '/google-verify', payload: {credential: 'good:new@example.com'}});
        expect(second.json().user.id).toBe(body.user.id);
        expect(await db.collection('users').countDocuments({email: 'new@example.com'})).toBe(1);
    });
});

describe('settings', () => {
    it('allows PUT in CORS preflight for /v2/settings and /v2/reminder', async () => {
        const app = await testApp();
        for (const url of ['/v2/settings', '/v2/reminder']) {
            const res = await app.inject({
                method: 'OPTIONS',
                url,
                headers: {
                    origin: 'https://app.lexidrift.com',
                    'access-control-request-method': 'PUT',
                    'access-control-request-headers': 'authorization,content-type,x-tz-offset',
                },
            });
            expect(res.statusCode).toBe(204);
            expect(String(res.headers['access-control-allow-methods'] ?? '')).toContain('PUT');
            expect(res.headers['access-control-allow-origin']).toBeTruthy();
        }
    });

    it('saves explanation language for only the languages being learned', async () => {
        const app = await testApp();
        const {auth} = await seedUser(db);
        const res = await app.inject({method: 'PUT', url: '/v2/settings', headers: auth, payload: {learningLanguages: ['es', 'ru'], explainVia: {es: 'en', ru: 'en'}, newPerDay: 5}});
        expect(res.statusCode).toBe(200);
        expect(res.json()).toMatchObject({learningLanguages: ['es', 'ru'], explainVia: {es: 'en', ru: 'en'}, newPerDay: 5});
        const bad = await app.inject({method: 'PUT', url: '/v2/settings', headers: auth, payload: {newPerDay: 1000}});
        expect(bad.statusCode).toBe(400);
    });
});

describe('session queue', () => {
    it('limits new words by newPerDay', async () => {
        const app = await testApp();
        const {auth} = await seedUser(db, {newPerDay: 3});
        const res = await app.inject({method: 'GET', url: '/v2/session?limit=20', headers: auth});
        expect(res.statusCode).toBe(200);
        const items = res.json().items;
        expect(items).toHaveLength(3);
        expect(new Set(items.map((i: {definition: {word: string}}) => i.definition.word)).size).toBe(3);
        expect(items.every((i: {kind: string; mode: string; probe: boolean}) => i.kind === 'new' && i.mode === 'learn' && typeof i.probe === 'boolean')).toBe(true);
    });

    it('serves a beginner (failed probes) new words in frequency order, without probing', async () => {
        const app = await testApp();
        const {id, auth} = await seedUser(db, {newPerDay: 3});
        // nieudane próby na rzadszych słowach = dowód, że to początkujący
        await db.collection('srs_reviews').insertMany(['casa', 'perro', 'agua', 'libro'].map((word) => ({
            userId: id, definitionId: defs.get(word)!, lang: LANG, word, mode: 'recognize', event: 'answer', correct: false, hintLevel: 0, probe: true, reviewedAt: new Date(Date.now() - 86_400_000),
        })));
        const res = await app.inject({method: 'GET', url: '/v2/session?limit=20', headers: auth});
        const items = res.json().items;
        // model jest losowy (Thompson sampling): kolejność w obrębie najczęstszych może się zmieniać, zbiór nie
        expect(items.map((i: {definition: {word: string}}) => i.definition.word).sort()).toEqual(['casa', 'perro', 'que']);
        // oblane sprawdzenie = obserwacja "nie znasz": słowo uczone w kolejności wartości, bez ponownego sprawdzania
        expect(items.filter((i: {probe: boolean; definition: {word: string}}) => i.probe && i.definition.word !== 'que')).toHaveLength(0);
        const model = await app.inject({method: 'GET', url: `/v2/stats/vocab-model?lang=${LANG}`, headers: auth});
        expect(model.json()).toMatchObject({lang: LANG, n: 4, evidenceSummary: {probe: {n: 4, ok: 0}}});
        expect(model.json().theta.median).toBeLessThan(5);
    });

    it('failed quick checks today count against the daily new-word budget', async () => {
        const app = await testApp();
        const {id, auth} = await seedUser(db, {newPerDay: 3});
        await db.collection('srs_reviews').insertMany(['agua', 'libro'].map((word) => ({
            userId: id, definitionId: defs.get(word)!, lang: LANG, word, mode: 'recognize', event: 'answer', correct: false, hintLevel: 0, probe: true, reviewedAt: new Date(),
        })));
        const items = (await app.inject({method: 'GET', url: '/v2/session?limit=20', headers: auth})).json().items;
        expect(items).toHaveLength(1);
    });

    it('a word known in a quick check uses a full daily slot, so new cards (and later reviews) never exceed the limit', async () => {
        const app = await testApp();
        const {id, auth} = await seedUser(db, {newPerDay: 3});
        const newLeft = async () => (await app.inject({method: 'GET', url: '/v2/session?limit=20', headers: auth})).json().stats.newLeft[LANG];
        for (const [i, word] of ['casa', 'perro', 'agua'].entries()) {
            const res = await app.inject({method: 'POST', url: '/v2/review', headers: auth,
                payload: {definitionId: defs.get(word)!.toHexString(), mode: 'recognize', correct: true, commit: true, rating: 4, probe: true, timeTakenMs: 2000}});
            expect(res.statusCode).toBe(200);
            expect(await newLeft()).toBe(2 - i);
        }
        // znane słowo wraca w zwykłych powtórkach
        const card = await db.collection('srs_cards').findOne({userId: id, word: 'casa'});
        expect(card!.due.getTime()).toBeGreaterThan(Date.now() + 86_400_000);
    });

    it('counts words introduced today and pending ones against the daily limit', async () => {
        const app = await testApp();
        const {auth} = await seedUser(db, {newPerDay: 3});
        const pending = await app.inject({method: 'GET', url: '/v2/session?limit=20&pending=es:2', headers: auth});
        expect(pending.json().items).toHaveLength(1);

        for (const word of ['que', 'casa', 'perro']) {
            await app.inject({method: 'POST', url: '/v2/review', headers: auth, payload: {definitionId: defs.get(word)!.toHexString(), mode: 'learn', correct: true, timeTakenMs: 3000}});
        }
        const after = await app.inject({method: 'GET', url: '/v2/session?limit=20', headers: auth});
        expect(after.json().items.filter((i: {kind: string}) => i.kind === 'new')).toHaveLength(0);
    });

    it('shows a card due later today (user timezone) but not one due tomorrow', async () => {
        const app = await testApp();
        const {id, auth} = await seedUser(db, {newPerDay: 0});
        const now = Date.now();
        const card = (word: string, dueInHours: number) => ({
            userId: id, definitionId: defs.get(word)!, lang: LANG, word, rank: 1,
            due: new Date(now + dueInHours * 3_600_000), stability: 2, difficulty: 5, scheduled_days: 1, learning_steps: 0,
            reps: 2, lapses: 0, state: 2, last_review: new Date(now - 20 * 3_600_000), createdAt: new Date(now - 86_400_000), updatedAt: new Date(),
        });
        await db.collection('srs_cards').insertMany([card('casa', 3), card('perro', 14)]);

        // lokalnie południe: +3 h = dziś, +14 h = jutro
        const res = await app.inject({method: 'GET', url: '/v2/session?limit=20', headers: {...auth, 'x-tz-offset': String(noonOffset())}});
        const words = res.json().items.map((i: {definition: {word: string}}) => i.definition.word);
        expect(words).toEqual(['casa']);
        expect(res.json().stats.dueTotal).toBe(1);
    });

    it('reports queued cards already finished on another device as stale (session and sync)', async () => {
        const app = await testApp();
        const {auth} = await seedUser(db, {newPerDay: 0});
        const headers = {...auth, 'x-tz-offset': String(noonOffset())};
        const id = (word: string) => defs.get(word)!.toHexString();
        const ids = [id('casa'), id('perro')];
        const sync = async (payload: object) => app.inject({method: 'POST', url: '/v2/session/sync', headers, payload});

        // nic jeszcze nie zrobione: nowe słowa w kolejce nie są przeterminowane
        expect((await sync({ids})).json()).toMatchObject({staleIds: [], stats: {dueTotal: 0}, today: {finished: 0}});

        // "telefon" kończy casa (Easy → termin za kilka dni)
        await app.inject({method: 'POST', url: '/v2/review', headers, payload: {definitionId: id('casa'), mode: 'recognize', correct: true, rating: 4, timeTakenMs: 2000}});
        expect((await sync({ids})).json()).toMatchObject({staleIds: [id('casa')], today: {finished: 1}});
        const session = await app.inject({method: 'GET', url: `/v2/session?limit=20&exclude=${ids.join(',')}`, headers});
        expect(session.json().staleIds).toEqual([id('casa')]);

        // cudza kolejka i śmieci w ids nie szkodzą
        expect((await sync({ids: ['not-an-id']})).json().staleIds).toEqual([]);
        const other = await db.collection('users').insertOne({email: 'other@example.com', learningLanguages: [LANG], createdAt: new Date()});
        await db.collection('srs_cards').updateMany({}, {$set: {userId: other.insertedId}});
        expect((await sync({ids})).json().staleIds).toEqual([]);
    });
});

describe('daily review limit', () => {
    const DAY = 86_400_000;
    async function backlog(extra: Record<string, unknown> = {}) {
        const app = await testApp();
        const {id, auth} = await seedUser(db, {newPerDay: 0, maxReviewsPerDay: 3, ...extra});
        await db.collection('srs_cards').insertMany([...defs].map(([word, definitionId], i) => ({
            userId: id, definitionId, lang: LANG, word, rank: i + 1, state: 2, stability: i + 1, difficulty: 5, reps: 2, lapses: 0, learning_steps: 0, scheduled_days: 1,
            due: new Date(Date.now() - DAY), last_review: new Date(Date.now() - 5 * DAY), createdAt: new Date(Date.now() - 9 * DAY), updatedAt: new Date(),
        })));
        const headers = {...auth, 'x-tz-offset': String(noonOffset())};
        const get = async (query = '') => (await app.inject({method: 'GET', url: `/v2/session?limit=20${query}`, headers})).json();
        const answer = (word: string) => app.inject({method: 'POST', url: '/v2/review', headers, payload: {definitionId: defs.get(word)!.toHexString(), mode: 'recognize', correct: true, timeTakenMs: 2000}});
        return {id, app, headers, get, answer};
    }

    it.each([[51, 0], [101, 0], [0, 96], [0, 120]])('keeps new words available with %i waiting and %i due tomorrow', async (waiting, tomorrow) => {
        const app = await testApp();
        const {id, auth} = await seedUser(db, {memoryModel: "dual-v1", newPerDay: 3, maxReviewsPerDay: 120});
        await db.collection('srs_cards').insertMany(Array.from({length: waiting + tomorrow}, (_, i) => ({
            userId: id, definitionId: new ObjectId(), lang: LANG, word: 'old' + i, rank: i + 10,
            due: new Date(Date.now() + (i < waiting ? -DAY : DAY)), createdAt: new Date(Date.now() - 9 * DAY),
            state: 2, stability: 3, difficulty: 5, reps: 2, last_review: new Date(Date.now() - 5 * DAY),
        })));
        const res = await app.inject({method: 'GET', url: '/v2/session?limit=20', headers: {...auth, 'x-tz-offset': String(noonOffset())}});
        expect(res.json().stats.newLeft[LANG]).toBe(3);
        const fresh = res.json().items.filter((item: {kind: string}) => item.kind === 'new');
        expect(fresh).toHaveLength(4); // trzy nowe i codzienne sprawdzenie ponad limit
        expect(fresh.some((item: {probe?: boolean}) => item.probe)).toBe(true);
});

    it('scales the opt-in daily allowance with postponed reviews relative to the user limit', async () => {
        const {get} = await backlog({memoryModel:'dual-v1', newPerDay:10, maxReviewsPerDay:3});
        expect((await get()).stats.newLeft[LANG]).toBe(6);
    });

    it('gives the words closest to being forgotten and postpones the rest', async () => {
        const {get} = await backlog();
        const res = await get();
        expect(res.items.map((i: {definition: {word: string}}) => i.definition.word).sort()).toEqual(['casa', 'perro', 'que']); // najniższa stabilność
        expect(res.stats).toMatchObject({dueTotal: 3, postponed: 2});
    });

    it('counts cards already in the queue and reviews done today, on every device', async () => {
        const {get, answer, app, headers} = await backlog();
        const queued = defs.get('que')!.toHexString();
        expect((await get(`&exclude=${queued}`)).items).toHaveLength(2);
        await answer('que');
        const res = await get();
        expect(res.items).toHaveLength(2);
        expect(res.stats).toMatchObject({dueTotal: 2, postponed: 2});
        await answer('casa');
        await answer('perro');
        expect((await get()).items).toHaveLength(0);
        const sync = await app.inject({method: 'POST', url: '/v2/session/sync', headers, payload: {ids: []}});
        expect(sync.json().stats).toEqual({dueTotal: 0, postponed: 2});
    });

    it('"review more" raises only today\'s limit; the evening reminder does not ask for postponed words', async () => {
        const {id, get, answer} = await backlog();
        for (const word of ['que', 'casa', 'perro']) await answer(word);
        expect((await get('&extra=1')).items).toHaveLength(1);
        const user = (await db.collection('users').findOne({_id: id})) as unknown as Parameters<typeof reminderCounts>[1];
        expect((await reminderCounts(db, user, new Date(), noonOffset())).due).toBe(0);
    });

    it('learning a new word does not use up a review', async () => {
        const {id, get, answer} = await backlog();
        await db.collection('srs_cards').deleteOne({userId: id, word: 'libro'});
        await answer('libro');
        expect((await get()).stats.dueTotal).toBe(3);
    });

    it('defaults to 60 and is saved in settings', async () => {
        const {app, headers} = await backlog({maxReviewsPerDay: undefined});
        expect((await app.inject({method: 'GET', url: '/v2/me', headers})).json().maxReviewsPerDay).toBe(60);
        const saved = await app.inject({method: 'PUT', url: '/v2/settings', headers, payload: {maxReviewsPerDay: 25}});
        expect(saved.json().maxReviewsPerDay).toBe(25);
        expect((await app.inject({method: 'PUT', url: '/v2/settings', headers, payload: {maxReviewsPerDay: 0}})).statusCode).toBe(400);
    });
});

describe('day plan', () => {
    it('is off until set, limits reviews to the time for words, and counts time once', async () => {
        const app = await testApp();
        const {id, auth} = await seedUser(db, {memoryModel: 'dual-v1', maxReviewsPerDay: 200});
        const tz = noonOffset();
        const headers = {...auth, 'x-tz-offset': String(tz)};
        const get = async (url: string) => (await app.inject({method: 'GET', url, headers})).json();
        const put = (studyPlan: object | null) => app.inject({method: 'PUT', url: '/v2/settings', headers, payload: {studyPlan}});
        expect(await get('/v2/plan')).toEqual({plan: null});

        // 60 powtórek wczoraj po 30 s
        const yesterday = new Date(Date.now() - 86_400_000);
        await db.collection('srs_reviews').insertMany(Array.from({length: 60}, () => ({userId: id, definitionId: new ObjectId(), lang: LANG, mode: 'cloze', correct: true, committed: true, stateBefore: 2, timeTakenMs: 30_000, reviewedAt: yesterday})));
        const mix = {write: 1, listen: 0.5};
        expect((await put({minutes: 2, ...mix})).statusCode).toBe(400);
        expect((await put({minutes: 20, ...mix})).json().studyPlan).toMatchObject({minutes: 20, listen: 0.5, write: 1});
        const {plan} = await get('/v2/plan');
        expect(plan).toMatchObject({words: 10, reviews: 20, songs: 0, write: {wanted: true, finished: false, done: 0, lang: LANG}, listen: {minutes: 10, done: 0, lang: LANG, episode: null}});

        // 30 zaległych słów: mieści się 20
        const due = Array.from({length: 30}, (_, i) => ({userId: id, definitionId: new ObjectId(), lang: LANG, word: `w${i}`, rank: i + 10, due: yesterday, state: 2, stability: 5, difficulty: 5, reps: 2, lapses: 0, scheduled_days: 5, learning_steps: 0, last_review: yesterday, createdAt: yesterday, updatedAt: yesterday}));
        await db.collection('srs_cards').insertMany(due);
        expect((await get('/v2/session?limit=5')).stats).toMatchObject({dueTotal: 20, postponed: 10});

        const day = new Date(Date.now() - tz * 60_000).toISOString().slice(0, 10);
        const body = {session: '7f7c1f0e-3c5b-4d52-9d7e-0c6a1f0b2a11', day, kind: 'write', lang: LANG, ms: 120_000};
        const send = (payload: object) => app.inject({method: 'POST', url: '/v2/study-time', headers, payload});
        for (const ms of [60_000, 120_000, 120_000, 90_000]) expect((await send({...body, ms})).statusCode).toBe(200);
        expect((await send({...body, day: '2020-01-01'})).statusCode).toBe(400);
        await send({...body, kind: 'songs', ms: 60_000});
        const other = await seedUser(db, {email: 'other@example.com', studyPlan: {minutes: 20, ...mix, since: day}});
        const theirs = (await app.inject({method: 'GET', url: '/v2/plan', headers: {...headers, ...other.auth}})).json();
        expect(theirs.plan.write.done).toBe(0);

        await db.collection('episodes').insertOne({userId: id, lang: LANG, status: 'ready', result: null, title: 'Un gato', createdAt: new Date()});
        const after = (await get('/v2/plan')).plan;
        expect(after).toMatchObject({songs: 1, write: {done: 0, finished: false}, listen: {done: 1, finished: false, episode: {title: 'Un gato'}}});
        await db.collection('episodes').updateOne({userId: id}, {$set: {result: {score: 80, answers: [], finishedAt: new Date()}}});
        expect((await get('/v2/plan')).plan.listen).toMatchObject({finished: true, episode: null});
        await db.collection('writings').insertOne({userId: id, clientId: 'w1', lang: LANG, createdAt: new Date()});
        expect((await get('/v2/plan')).plan.write).toMatchObject({done: 1, finished: true});
        expect((await put(null)).json().studyPlan).toBeNull();
        expect((await get('/v2/session?limit=5')).stats).toMatchObject({dueTotal: 30, postponed: 0});
    });
});

describe('recall targets', () => {
    const DAY = 86_400_000;
    async function setup() {
        const app = await testApp();
        const {id, auth} = await seedUser(db, {memoryModel: 'dual-v1', balanceByLang: {[LANG]: 0.9}});
        const headers = {...auth, 'x-tz-offset': String(noonOffset())};
        const definitionId = defs.get('casa')!;
        const reviewed = new Date(Date.now() - 2 * DAY);
        const memory = {stability: 20, difficulty: 5, reps: 3, lapses: 0, state: 2, learning_steps: 0, scheduled_days: 20, due: new Date(+reviewed + 20 * DAY), last_review: reviewed};
        const at = new Date();
        await db.collection('srs_cards').insertOne({...memory, userId: id, definitionId, lang: LANG, word: 'casa', rank: 1, dual: {active: memory, passive: {...memory, stability: 40}}, createdAt: reviewed, updatedAt: at});
        const card = () => db.collection('srs_cards').findOne({userId: id, definitionId});
        const put = (targetByLang: object) => app.inject({method: 'PUT', url: '/v2/settings', headers, payload: {targetByLang}});
        const answer = async (path = '') => (await app.inject({method: 'POST', url: `/v2/review${path}`, headers, payload: {definitionId: String(definitionId), mode: 'cloze', correct: true, rating: 3, answer: 'casa', expected: 'casa'}})).json();
        return {app, id, headers, definitionId, card, put, answer, reviewed};
    }

    it('moves only the due dates it governs, and gives FSRS dates back when removed', async () => {
        const {card, put, reviewed} = await setup();
        const before = await card();
        const saved = await put({[LANG]: {active: 0.7}});
        expect(saved.json().targetByLang).toEqual({[LANG]: {active: 0.7}});
        const low = await card();
        expect(+low!.due).toBeGreaterThan(+before!.due);
        expect(low).toMatchObject({stability: 20, difficulty: 5, reps: 3, last_review: reviewed});
        expect(low!.dual).toEqual(before!.dual);
        await put({[LANG]: {active: 0.95}});
        expect(+(await card())!.due).toBeLessThan(+before!.due);
        await put({[LANG]: {passive: 0.6}}); // to słowo jest do używania: cel bierny go nie dotyczy
        expect(+(await card())!.due).toBeLessThan(+before!.due);
        expect((await put({[LANG]: {active: null, passive: null}})).json().targetByLang).toEqual({});
        expect((await card())!.due).toEqual(before!.due); // dokładnie termin FSRS, razem z jego rozrzutem
        expect((await put({[LANG]: {active: 1}})).statusCode).toBe(400);
    });

    it('leaves a word alone when its meaning is weak, also when both memories must be replayed from history', async () => {
        const {id, card, put, definitionId, reviewed} = await setup();
        await db.collection('srs_cards').updateOne({userId: id}, {$set: {'dual.passive.stability': 0.5}});
        await db.collection('users').updateOne({_id: id}, {$unset: {balanceByLang: ''}});
        const before = await card();
        await put({[LANG]: {active: 0.95}});
        expect((await card())!.due).toEqual(before!.due);
        await put({[LANG]: {active: null}});
        await db.collection('srs_cards').updateOne({userId: id}, {$unset: {dual: ''}});
        await db.collection('srs_reviews').insertMany([['recognize', 1, 2.01], ['cloze', 3, 2]].map(([mode, rating, ago]) => (
            {userId: id, definitionId, lang: LANG, mode, rating, committed: true, correct: rating === 3, event: 'answer', reviewedAt: new Date(Date.now() - Number(ago) * DAY)})));
        await put({[LANG]: {active: 0.95}});
        const after = await card();
        expect(after!.due).toEqual(before!.due);
        expect(after!.dual).toBeUndefined(); // odtworzona pamięć służy tylko do decyzji
        expect(after!.last_review).toEqual(reviewed);
    });

    it('uses the target for the next answer, the same in the preview and after saving', async () => {
        const {card, put, answer} = await setup();
        await put({[LANG]: {active: 0.7}});
        const preview = await answer('/preview');
        await answer();
        const low = await card();
        expect(new Date(preview.after.due).toDateString()).toBe(low!.due.toDateString());
        expect(low!.scheduled_days).toBeGreaterThan(40); // FSRS przy 90% dałby tyle dni, ile wynosi stabilność
        expect(low!.scheduled_days).toBeGreaterThan(low!.stability * 1.5);
    });

    it('stores the calibrated forecast made before the answer without changing the date when no target is set', async () => {
        const {app, headers, id, card, answer} = await setup();
        await answer();
        const log = (await app.inject({url: '/v2/stats/log', headers})).json();
        const row = await db.collection('srs_reviews').findOne({userId: id});
        expect(log.rows[0][log.columns.indexOf('Rc')]).toBeCloseTo(row!.calibrated.active, 3);
        expect(row!.calibrated.active).toBeCloseTo(row!.forecast.active, 2); // bez historii kalibracja = FSRS
        const c = await card();
        expect(Math.abs(c!.scheduled_days - c!.stability)).toBeLessThan(c!.stability * 0.2);
    });

    it('the slider understanding–using changes what is asked and is kept per language', async () => {
        const {app, id, headers, card, put} = await setup();
        await db.collection('srs_cards').updateOne({userId: id}, {$set: {due: new Date(Date.now() - DAY), 'dual.active.stability': 1}});
        const asked = async () => (await app.inject({method: 'GET', url: '/v2/session?limit=20', headers})).json().items.find((i: {kind: string}) => i.kind === 'review').mode;
        const balance = (balanceByLang: object) => app.inject({method: 'PUT', url: '/v2/settings', headers, payload: {balanceByLang}});
        expect(['produce', 'chunk', 'cloze']).toContain(await asked());
        const due = (await card())!.due;
        expect((await balance({[LANG]: 0.05})).json().balanceByLang).toEqual({[LANG]: 0.05});
        expect(await asked()).toBe('recognize');
        expect((await card())!.due).toEqual(due);
        expect((await put({})).json().balanceByLang).toEqual({[LANG]: 0.05});
        expect((await balance({[LANG]: 1})).statusCode).toBe(400);
    });

    it('moving the slider moves the dates set by a target for using words, and back', async () => {
        const {app, headers, card, put} = await setup();
        const balance = (b: number) => app.inject({method: 'PUT', url: '/v2/settings', headers, payload: {balanceByLang: {[LANG]: b}}});
        const usual = (await card())!.due;
        await put({[LANG]: {active: 0.7}});
        const later = (await card())!.due;
        expect(+later).toBeGreaterThan(+usual);
        await balance(0.05); // padłoby pytanie o znaczenie: zostaje zwykły termin FSRS
        expect((await card())!.due).toEqual(usual);
        await balance(0.9);
        expect((await card())!.due).toEqual(later);
    });

    it('asks quick checks outside the limit of new words, one at a time, and stops after a few a day', async () => {
        const {app, id, headers} = await setup();
        await app.inject({method: 'PUT', url: '/v2/settings', headers, payload: {newPerDayByLang: {[LANG]: 0}}});
        type Item = {kind: string; probe?: boolean; probeSkill?: 'active'; definition: {id: string; word: string}};
        const fresh = async (exclude = '') => ((await app.inject({method: 'GET', url: `/v2/session?limit=10&exclude=${exclude}`, headers})).json().items as Item[]).filter((i) => i.kind === 'new');
        const [check, ...rest] = await fresh();
        expect(rest).toEqual([]);
        expect(check.probe).toBe(true);
        expect((await fresh()).map((i) => i.definition.id)).toEqual([check.definition.id]);
        expect(await fresh(check.definition.id)).toEqual([]); // już czeka na urządzeniu
        const known = async () => (await app.inject({method: 'GET', url: '/v2/stats/known', headers})).json().langs[0];
        const before = await known();
        const res = await app.inject({method: 'POST', url: '/v2/review', headers, payload: {definitionId: check.definition.id, mode: 'recognize', correct: false, commit: false, probe: true, probeSkill: check.probeSkill, answer: 'x', expected: check.definition.word}});
        expect(res.statusCode).toBe(200);
        expect(await db.collection('srs_reviews').countDocuments({userId: id, probe: true})).toBe(1);
        const after = await known();
        expect(after.checks.meaning + after.checks.use).toBe(before.checks.meaning + before.checks.use + 1);
        expect(after.active.mean).toBeLessThan(before.active.mean);
        expect(after.learned).toEqual([['casa', 2, expect.any(Number), expect.any(Number)]]); // nauczone słowo ma własną szansę
        const asked = [check.definition.id];
        for (let [next] = await fresh(); next; [next] = await fresh()) {
            expect(asked).not.toContain(next.definition.id);
            asked.push(next.definition.id);
            await app.inject({method: 'POST', url: '/v2/review', headers, payload: {definitionId: next.definition.id, mode: 'recognize', correct: false, commit: false, probe: true, probeSkill: next.probeSkill, answer: 'x', expected: next.definition.word}});
        }
        expect(asked.length).toBeGreaterThan(1);
        expect(asked.length).toBeLessThanOrEqual(5);
    });

    it('a quick check of use teaches the use curve and leaves the understanding estimate alone', async () => {
        const {app, id, headers} = await setup();
        const model = async () => (await app.inject({method: 'GET', url: `/v2/stats/vocab-model?lang=${LANG}`, headers})).json();
        const before = await model();
        const res = await app.inject({method: 'POST', url: '/v2/review', headers, payload: {definitionId: String(defs.get('perro')), mode: 'cloze', correct: false, commit: false, probe: true, probeSkill: 'active', answer: 'x', expected: 'perro'}});
        expect(res.statusCode).toBe(200);
        expect(await db.collection('srs_reviews').findOne({userId: id, probe: true})).toMatchObject({probeSkill: 'active'});
        const after = await model();
        expect(after.curve).toEqual(before.curve);
        expect(after.evidenceSummary).toEqual(before.evidenceSummary);
        expect(after.use).toMatchObject({n: 1, ok: 0});
        for (const [i, c] of after.use.curve.entries()) expect(c.mean).toBeLessThanOrEqual(before.use.curve[i].mean);
        const {knowledge} = (await app.inject({method: 'GET', url: '/v2/targets', headers})).json();
        expect(knowledge[0]).toMatchObject({lang: LANG, useChecks: {n: 1, ok: 0}});
        expect(knowledge[0].coverage.active.mean).toBeLessThanOrEqual(knowledge[0].coverage.passive.mean);
        const shares = knowledge[0].shares.map((s: {share: number}) => s.share);
        expect(shares).toEqual([...shares].sort());
    });

    it('tells how many reviews a day every target means, for its owner only', async () => {
        const {app, headers} = await setup();
        const {groups, check} = (await app.inject({method: 'GET', url: '/v2/targets', headers})).json();
        expect(groups).toHaveLength(1);
        expect(groups[0]).toMatchObject({lang: LANG, skill: 'active', words: 1});
        const perDay = groups[0].points.map((p: {perDay: number}) => p.perDay);
        expect(perDay).toEqual([...perDay].sort((a, b) => a - b));
        expect(check.n).toBe(0);
        const other = await seedUser(db, {email: 'other@example.com'});
        expect((await app.inject({method: 'GET', url: '/v2/targets', headers: other.auth})).json().groups).toEqual([]);
    });
});

describe('mixed-up pairs', () => {
    async function setup() {
        const app = await testApp();
        const {id, auth} = await seedUser(db);
        const wrong = async (answer: string, word = 'casa') => (await app.inject({method: 'POST', url: '/v2/review', headers: auth,
            payload: {definitionId: defs.get(word)!.toHexString(), mode: 'cloze', correct: false, commit: false, answer, expected: word}})).json();
        const pairs = async () => (await app.inject({method: 'GET', url: '/v2/contrasts', headers: auth})).json().pairs;
        const post = (path: string, payload: object) => app.inject({method: 'POST', url: `/v2/exercise/contrast${path}`, headers: auth, payload});
        return {id, auth, wrong, pairs, post};
    }

    it('the second mistake between the same two words, in either direction, asks for a lesson; typos never do', async () => {
        const {wrong, pairs} = await setup();
        expect((await wrong('perro')).contrast).toBeUndefined();
        expect((await wrong('casa', 'perro')).contrast).toMatchObject({lang: LANG, words: ['casa', 'perro'], mistakes: 2, status: 'due'});
        await wrong('caza');
        await wrong('caza');
        expect(await pairs()).toHaveLength(1);
    });

    it('after the lesson the pair comes back only after two new mistakes', async () => {
        const {wrong, pairs, post} = await setup();
        await wrong('perro');
        await wrong('perro');
        await post('/done', {lang: LANG, words: ['perro', 'casa'], correct: 3, total: 4});
        expect(await pairs()).toMatchObject([{status: 'training', step: 0, lessons: 1}]);
        expect((await wrong('perro')).contrast).toBeUndefined();
        expect((await wrong('perro')).contrast).toBeDefined();
    });

    it('interrupts at most 3 times a day; the pair still waits in the list', async () => {
        const {id, wrong, pairs} = await setup();
        await db.collection('contrast_lessons').insertMany(['a|b', 'c|d', 'e|f'].map((pair) => ({userId: id, lang: LANG, pair, at: new Date()})));
        await wrong('perro');
        expect((await wrong('perro')).contrast).toBeUndefined();
        expect(await pairs()).toHaveLength(1);
    });

    it('keeps the real spelling (für, not fur) and keeps мой apart from мои', () => {
        const forms: Record<string, string> = {fur: 'für', für: 'für', mit: 'mit', мой: 'мой', мои: 'мои'};
        const at = new Date();
        const find = (expected: string, answer: string) => planPairs({mistakes: [1, 2].map(() => ({lang: 'de', word: expected, expected, answer, reviewedAt: at})), lessons: [], spelling: (_l, w) => forms[w] ?? null}).map((c) => c.words);
        expect(find('für', 'mit')).toEqual([['für', 'mit']]);
        expect(find('fur', 'mit')).toEqual([['für', 'mit']]);
        expect(find('мой', 'мои')).toEqual([]);
    });

    describe('training plan', () => {
        const DAY = 86_400_000;
        const now = new Date('2026-12-24T12:00:00Z');
        const ago = (d: number) => new Date(now.getTime() - d * DAY);
        const plan = (lessons: [number, number, number][], mistakes = [40, 41]) => planPairs({
            now, spelling: (_l, w) => w,
            mistakes: mistakes.map((d) => ({lang: 'es', word: 'por', expected: 'por', answer: 'para', reviewedAt: ago(d)})),
            lessons: lessons.map(([d, correct, total]) => ({lang: 'es', pair: 'para|por', at: ago(d), correct, total})),
        })[0];

        it('tests come back after 1, 3, 7 and 21 days; four clean ones close the pair', () => {
            expect(plan([])).toMatchObject({status: 'due', step: 0});
            expect(plan([[0.5, 4, 4]])).toMatchObject({status: 'training', step: 1, nextAt: ago(-0.5).toISOString()});
            expect(plan([[1.5, 4, 4]])).toMatchObject({status: 'due', step: 1});
            expect(plan([[4, 4, 4], [2.9, 4, 4]])).toMatchObject({status: 'training', step: 2});
            expect(plan([[14, 4, 4], [13, 4, 4], [10, 4, 4], [3, 4, 4]])).toMatchObject({status: 'separated', step: 4});
        });

        it('cramming on one day counts once, a mistake starts over, skipping changes nothing', () => {
            expect(plan([[0.3, 4, 4], [0.2, 4, 4], [0.1, 4, 4]]).step).toBe(1);
            expect(plan([[5, 4, 4], [4, 4, 4], [0.5, 3, 4]])).toMatchObject({step: 0, status: 'training'});
            expect(plan([[5, 4, 4], [1, 0, 0]])).toMatchObject({step: 1, status: 'training'});
        });

        it('two new real mistakes reopen even a closed pair', () => {
            const clean: [number, number, number][] = [[14, 4, 4], [13, 4, 4], [10, 4, 4], [3, 4, 4]];
            expect(plan(clean, [40, 41, 1]).status).toBe('separated');
            expect(plan(clean, [40, 41, 1, 2])).toMatchObject({status: 'due', step: 0, sinceLast: 2, recent: {wrong: 2}, previous: {wrong: 0}});
        });
    });

    it('the lesson keeps only sentences where the other word is impossible, and is generated once', async () => {
        const {auth, wrong, post} = await setup();
        await wrong('perro');
        await wrong('perro');
        const sentences = [['Mi casa es azul.', 'casa'], ['El perro come.', 'perro'], ['La casa es vieja.', 'casa'], ['Veo un perro.', 'perro'], ['Me gusta mi casa.', 'casa']];
        let generated = 0;
        config.OPENAI_API_KEY = 'test';
        vi.stubGlobal('fetch', async (_url: string, init: {body: string}) => {
            const [system, user] = JSON.parse(init.body).messages.map((m: {content: string}) => m.content);
            let content: object;
            if (system.includes('proofreader')) {
                const lines = user.split('\n').filter((l: string) => /^\d+\. "/.test(l));
                // "gusta mi ___" pasuje z oboma słowami → zdanie odpada
                content = {results: lines.map((l: string, i: number) => ({i, ok: l.includes('gusta') || sentences.some(([s, w]) => l.includes(`"${s.replace(w, '___')}" — answer: "${w}"`))}))};
            } else {
                generated++;
                content = {rule: 'casa = house, perro = dog', items: sentences.map(([sentence, answer]) => ({sentence, answer, translation: 't'}))};
            }
            return new Response(JSON.stringify({choices: [{message: {content: JSON.stringify(content)}}]}));
        });
        try {
            const lesson = (await post('', {lang: LANG, words: ['casa', 'perro']})).json();
            expect(lesson.items.map((i: {answer: string}) => i.answer).sort()).toEqual(['casa', 'casa', 'perro', 'perro']); // kolejność jest losowa
            const index = lesson.items.findIndex((i: {answer: string}) => i.answer === 'casa');
            const choice = {exerciseId:lesson.exerciseId, runId:crypto.randomUUID(), words:lesson.words, index, step:0, picked:1,
                rule:'initial', shownAt:'2027-01-02T09:00:00Z', answeredAt:'2027-01-02T09:00:05Z',
                timeTakenMs:3500, wallTimeMs:5000, pausedMs:1500, pauseCount:1};
            expect((await post('/answer',choice)).statusCode).toBe(200);
            expect((await post('/answer',{...choice,picked:0})).statusCode).toBe(200);
            expect((await post('/answer',{...choice,index:(index + 1) % 4,wallTimeMs:1})).statusCode).toBe(400);
            const saved = await db.collection('contrast_answers').find({runId:choice.runId}).toArray();
            expect(saved).toHaveLength(1);
            expect(saved[0]).toMatchObject({answer:'perro',expected:'casa',correct:false,timeTakenMs:3500,prompt:lesson.items[index].gapped});
            const other = await seedUser(db,{email:'other@example.com'});
            const app = await testApp();
            const history = async (headers:typeof other.auth) => (await app.inject({url:'/v2/stats/log',headers})).json().choices;
            expect(await history(other.auth)).toEqual([]);
            expect(await history(auth)).toHaveLength(1);
            expect(JSON.stringify(lesson.items)).not.toContain('gusta');
            await post('', {lang: LANG, words: ['perro', 'casa']});
            expect(generated).toBe(1);
            // kolejny test tej pary nie powtarza zdań
            await post('/done', {lang: LANG, words: ['casa', 'perro'], correct: 4, total: 4});
            expect((await post('', {lang: LANG, words: ['casa', 'perro']})).statusCode).toBe(500);
            expect(generated).toBe(3);
            expect((await post('', {lang: LANG, words: ['agua', 'libro']})).statusCode).toBe(404); // nie jego para
        } finally {
            config.OPENAI_API_KEY = '';
            vi.unstubAllGlobals();
        }
    });
});

const aiReply = (content: object) => new Response(JSON.stringify({choices: [{message: {content: JSON.stringify(content)}}]}));

describe('sentences', () => {
    afterEach(() => {
        config.OPENAI_API_KEY = '';
        vi.unstubAllGlobals();
    });
    type Ex = {sentence: string; answer: string; translation: string; source: string; topic: string | null};
    const cached = (sentence: string, extra: object = {}) => ({definitionId: defs.get('casa')!, nativeLang: 'en', kind: 'cloze', verified: true, exercise: {sentence, answer: 'casa', translation: 'x', hint: ''}, createdAt: new Date(), ...extra});

    const checks: boolean[] = [];
    // model: zdanie zależy od tego, czy w poleceniu jest temat
    function model(onTopic: object, everyday: object) {
        const prompts: string[] = [];
        checks.length = 0;
        config.OPENAI_API_KEY = 'test';
        vi.stubGlobal('fetch', async (_url: string, init: {body: string}) => {
            const {messages} = JSON.parse(init.body);
            if (messages[0].content.includes('proofreader')) {
                checks.push(messages[1].content.includes('absurd or cheeky on purpose'));
                return aiReply({results: [{i: 0, ok: true}]});
            }
            prompts.push(messages[1].content);
            return aiReply(messages[1].content.includes('interested in this topic') ? onTopic : everyday);
        });
        return prompts;
    }
    async function learner(interests: string[] = []) {
        const app = await testApp();
        const user = await seedUser(db, {interests});
        const next = async () => (await app.inject({method: 'POST', url: '/v2/exercise/cloze', headers: user.auth, payload: {definitionId: defs.get('casa')!.toHexString()}})).json() as Ex;
        const answer = (e: Ex) => app.inject({method: 'POST', url: '/v2/review', headers: user.auth, payload: {definitionId: defs.get('casa')!.toHexString(), mode: 'cloze', correct: true, commit: false, answer: 'casa', expected: 'casa', prompt: e.sentence, sentenceSource: e.source}});
        return {...user, app, next, answer};
    }
    const stored = (source: string) => db.collection('ai_exercises').findOne({kind: 'cloze', source});

    it('a word comes back in a sentence not seen yet, then in the one seen longest ago', async () => {
        await db.collection('ai_exercises').insertMany(['Mi ___ es grande.', 'Tu ___ es nueva.', 'Su ___ es vieja.'].map((s) => cached(s)));
        const {next, answer} = await learner();
        const shown: string[] = [];
        for (let i = 0; i < 6; i++) {
            const e = await next();
            shown.push(e.sentence);
            expect((await answer(e)).statusCode).toBe(200);
            await new Promise((r) => setTimeout(r, 3));
        }
        expect(new Set(shown.slice(0, 3)).size).toBe(3);
        expect(shown.slice(3)).toEqual(shown.slice(0, 3));
        expect((await db.collection('srs_reviews').findOne({mode: 'cloze'}))!.sentenceSource).toBe('everyday');
    });

    it('of three proposals about a topic the first good one is taken', async () => {
        vi.spyOn(Math, 'random').mockReturnValue(0.1);
        await db.collection('ai_exercises').insertOne(cached('Mi ___ es grande.'));
        const option = (sentence: string) => ({sentence, answer: 'casa', translation: 'The dog plays at home.', hint: 'h', lemma: 'casa'});
        model({options: [option('Mi casa es grande.'), option('El perro juega en casa.'), option('El rey vive en casa.')]}, {});
        const a = await learner(['ajedrez']);
        await a.answer(await a.next());
        await vi.waitFor(async () => expect(await stored('interest')).toBeTruthy());
        vi.spyOn(Math, 'random').mockRestore();
        expect((await stored('interest'))!.exercise.sentence).toBe('El perro juega en ___.'); // pierwsze już zna
    });

    it('English "you" says who is spoken to', async () => {
        await db.collection('ai_exercises').insertOne({definitionId: defs.get('que')!, nativeLang: 'en', kind: 'chunks', verified: true, exercise: {chunks: [
            {text: 'Usted tiene razón.', gapped: '___ tiene razón.', answer: 'Usted', translation: 'You are right.'}, {text: 'Creo que sí.', gapped: 'Creo ___ sí.', answer: 'que', translation: 'I think so.'}]}});
        const {app, auth} = await learner();
        const {chunks} = (await app.inject({method: 'POST', url: '/v2/exercise/chunks', headers: auth, payload: {definitionId: defs.get('que')!.toHexString()}})).json() as {chunks: {translation: string}[]};
        expect(chunks.map((c) => c.translation).sort()).toEqual(['I think so.', 'You are right. (formal)']);
    });

    it('when new sentences run out, one about the learner\'s topic is made in the background, for that learner only', async () => {
        vi.spyOn(Math, 'random').mockReturnValue(0.1);
        await db.collection('ai_exercises').insertOne(cached('Mi ___ es grande.'));
        const prompts = model({sentence: 'El perro juega en casa.', answer: 'casa', translation: 'The dog plays at home.', hint: 'h', lemma: 'casa'}, {});
        const a = await learner(['ajedrez']);
        await a.app.inject({method: 'PUT', url: '/v2/settings', headers: a.auth, payload: {tone: ' absurd humour '}});
        await a.answer(await a.next());
        await vi.waitFor(async () => expect(await stored('interest')).toBeTruthy());
        vi.spyOn(Math, 'random').mockRestore();
        expect(prompts[0]).toContain('"ajedrez"');
        expect(prompts[0]).toContain('"absurd humour"');
        expect(checks).toEqual([true]); // kontrola ocenia język, nie prawdopodobieństwo treści
        expect(prompts[0]).toContain('Mi casa es grande.'); // znane zdania, żeby nie powstało podobne
        expect(await a.next()).toMatchObject({sentence: 'El perro juega en ___.', source: 'interest', topic: 'ajedrez'});

        config.OPENAI_API_KEY = '';
        await a.app.inject({method: 'PUT', url: '/v2/settings', headers: a.auth, payload: {interests: ['cocina']}});
        expect((await a.next()).sentence).toBe('Mi ___ es grande.'); // temat usunięty, więc jego zdania znikają
        const b = await learner();
        for (let i = 0; i < 4; i++) {
            const e = await b.next();
            expect(e.sentence).toBe('Mi ___ es grande.');
            await b.answer(e);
        }
        // obcy nie usunie prywatnego zdania
        await b.app.inject({method: 'POST', url: '/v2/exercise/report', headers: b.auth, payload: {definitionId: defs.get('casa')!.toHexString(), action: 'remove', exercise: {kind: 'cloze', text: 'El perro juega en ___.'}}});
        expect(await stored('interest')).toBeTruthy();
    });

    it('a topic that does not fit the word gives an everyday sentence instead', async () => {
        vi.spyOn(Math, 'random').mockReturnValue(0.1);
        await db.collection('ai_exercises').insertOne(cached('Mi ___ es grande.'));
        model({fits: false}, {sentence: 'El perro duerme en casa.', answer: 'casa', translation: 'The dog sleeps at home.', hint: 'h', lemma: 'casa'});
        const a = await learner(['ajedrez']);
        await a.next();
        await vi.waitFor(async () => expect(await db.collection('ai_exercises').countDocuments({kind: 'cloze'})).toBe(2));
        vi.spyOn(Math, 'random').mockRestore();
        const made = await db.collection('ai_exercises').findOne({'exercise.sentence': 'El perro duerme en ___.'});
        expect(checks).toEqual([false]);
        expect(made).toMatchObject({source: 'everyday'});
        expect(made).not.toHaveProperty('userId');
    });

    it('keeps serving known sentences when the model is down', async () => {
        await db.collection('ai_exercises').insertOne(cached('Mi ___ es grande.'));
        config.OPENAI_API_KEY = 'test';
        vi.stubGlobal('fetch', async () => new Response('down', {status: 503}));
        const a = await learner(['ajedrez']);
        await a.answer(await a.next());
        expect((await a.next()).sentence).toBe('Mi ___ es grande.');
        expect(await db.collection('ai_exercises').countDocuments({kind: 'cloze'})).toBe(1);
    });

    it('topics are saved without repeats; too many or too long are refused', async () => {
        const {app, auth} = await learner();
        const put = (interests: string[]) => app.inject({method: 'PUT', url: '/v2/settings', headers: auth, payload: {interests}});
        expect((await put([' chess ', 'Chess', 'running'])).json().interests).toEqual(['chess', 'running']);
        expect((await put(Array.from({length: 9}, (_, i) => `topic ${i}`))).statusCode).toBe(400);
        expect((await put(['x'.repeat(41)])).statusCode).toBe(400);
        expect((await put([])).json().interests).toEqual([]);
    });
});

describe('own texts', () => {
    const DAY = 86_400_000;
    const topic = 'What did you do yesterday, from morning to evening?';
    afterEach(() => {
        config.OPENAI_API_KEY = '';
        vi.unstubAllGlobals();
    });

    async function setup(reply: object | (() => Response)) {
        const app = await testApp();
        const user = await seedUser(db);
        const at = new Date(Date.now() - 2 * DAY);
        for (const [word, due] of [['casa', -1], ['perro', 5], ['agua', -1]] as const) {
            const definitionId = defs.get(word)!;
            await db.collection('srs_cards').insertOne({userId: user.id, definitionId, lang: LANG, word, rank: WORDS.find((w) => w.word === word)!.rank, state: 2, stability: 3, difficulty: 5, scheduled_days: 2, learning_steps: 0, reps: 2, lapses: 0, last_review: at, due: new Date(Date.now() + due * DAY), createdAt: at});
            await db.collection('srs_reviews').insertOne({userId: user.id, definitionId, lang: LANG, word, mode: 'recognize', event: 'answer', correct: true, hintLevel: 0, committed: true, stateBefore: 0, reviewedAt: at});
        }
        let calls = 0;
        config.OPENAI_API_KEY = 'test';
        vi.stubGlobal('fetch', async (_url: string, init: {body: string}) => {
            // zdania z tekstu trafiają do ćwiczeń w tle, osobnymi wywołaniami
            if (init.body.includes('You translate sentences')) return aiReply({translations: ['My house is pretty.', 'The dog drinks water.', 'The dog drinks water.']});
            if (init.body.includes('proofreader')) return aiReply({results: [0, 1, 2].map((i) => ({i, ok: true}))});
            calls++;
            return typeof reply === 'function' ? reply() : new Response(JSON.stringify({choices: [{message: {content: JSON.stringify(reply)}}]}));
        });
        const get = async (path: string) => (await app.inject({method: 'GET', url: path, headers: user.auth})).json();
        const send = (payload: object = {}) => app.inject({method: 'POST', url: '/v2/writing', headers: user.auth, payload: {
            lang: LANG, topic, text: 'Mi casa es bonito. El perro bebe agua.', activeMs: 60_000, clientId: 'text-0001',
            targets: ['casa', 'perro', 'agua'].map((w) => ({definitionId: defs.get(w)!.toHexString(), revealed: w === 'agua'})), ...payload,
        }});
        return {...user, get, send, calls: () => calls};
    }
    const good = {
        language: true, corrected: 'Mi casa es bonita. El perro bebe agua.', errors: [{quote: 'bonito', fix: 'bonita', kind: 'form', why: 'casa is feminine'}],
        targets: ['casa', 'perro', 'agua'].map((word) => ({word, used: word, problem: null})), missing: [],
    };

    it('the task asks, by meaning, for words that were only recognised so far', async () => {
        const {get} = await setup(good);
        const task = await get(`/v2/writing/task?lang=${LANG}&count=5`);
        expect(task.targets.map((t: {word: string}) => t.word).sort()).toEqual(['agua', 'casa', 'perro']);
        expect(task.targets.find((t: {word: string}) => t.word === 'casa').meaning).toBe('house');
        expect(task.topic.length).toBeGreaterThan(10);
    });

    it('keeps the worked example private and checks topic cache before generation', async () => {
        const {get,calls} = await setup({topic:'Write three labels.',example:'Casa, perro, agua.'});
        const random = vi.spyOn(Math,'random').mockReturnValue(.4);
        try {
            for (let i=0;i<2;i++) {
                const task = await get('/v2/writing/task?lang=es&count=5');
                expect(task.topic).toBe('Write three labels.');
                expect(task.example).toBeUndefined();
            }
            expect(calls()).toBe(1);
        } finally { random.mockRestore(); }
    });

    it('records spontaneous use once and skips bracketed and corrected-away words', async () => {
        const {id,send} = await setup({...good,targets:[],corrected:'Mi casa es bonita. El gato bebe agua.'});
        const payload = {targets:[],text:'Mi casa es bonita. El perro bebe [agua].'};
        for (let i=0;i<2;i++) expect((await send(payload)).statusCode).toBe(200);
        const rows = await db.collection('srs_reviews').find({userId:id, mode:'write'}).toArray();
        expect(rows.map(r=>[r.word,r.committed])).toEqual([['casa',true]]);
    });

    it('using a word strengthens its memory also before its review, unless it was revealed or practised today; a retry changes nothing', async () => {
        const {id, get, send, calls} = await setup(good);
        const before = (await get('/v2/vocabulary')).words;
        expect(before.every((w: {active: number | null; passive: number}) => w.active === null && w.passive > 0.5)).toBe(true);
        const first = await send();
        expect(first.statusCode).toBe(200);
        expect((await send()).json()).toEqual(first.json());
        expect(calls()).toBe(1);
        const reviews = await db.collection('srs_reviews').find({userId: id, mode: 'write'}).sort({_id: 1}).toArray();
        expect(reviews.map((r) => [r.word, r.correct, r.committed, r.hintLevel])).toEqual([['casa', true, true, 0], ['perro', true, true, 0], ['agua', true, false, 1]]);
        const after = await get('/v2/vocabulary');
        expect(after.words.every((w: {active: number | null}) => w.active! > 0.9)).toBe(true);
        expect(after.goals).toEqual({es: 2000});
        expect(after.texts).toMatchObject([{lang: LANG, words: 8, errors: 1, used: [['casa', 2], ['perro', 3], ['agua', 4]]}]);
        expect((await get('/v2/session?limit=20')).today.minutes).toBe(1);
        expect((await get('/v2/writing')).items).toHaveLength(1);
        expect(Object.fromEntries(after.words.map((w: {word: string; level: string}) => [w.word, w.level]))).toEqual({casa: 'own', perro: 'own', agua: 'understand'}); // agua podejrzana
        // poprawione własne zdania wracają jako ćwiczenia, tylko dla autora, raz mimo ponowienia
        await vi.waitFor(async () => expect(await db.collection('ai_exercises').countDocuments({source: 'own', userId: id})).toBe(3));
        expect((await db.collection('ai_exercises').findOne({definitionId: defs.get('casa')!, source: 'own'}))!.exercise).toMatchObject({sentence: 'Mi ___ es bonita.', answer: 'casa', translation: 'My house is pretty.'});
    });

    it('a word used with the wrong meaning is recorded but does not shorten its interval', async () => {
        const {id, send} = await setup({...good, targets: [{word: 'casa', used: 'casa', problem: 'meaning'}]});
        const card = () => db.collection('srs_cards').findOne({userId: id, word: 'casa'});
        const before = await card();
        await send();
        expect(await card()).toEqual(before);
        expect(await db.collection('srs_reviews').countDocuments({userId: id, mode: 'write', correct: false})).toBe(1);
    });

    it('saves nothing when the text is in another language or the model fails', async () => {
        const {id, send} = await setup({language: false});
        expect((await send()).statusCode).toBe(422);
        vi.stubGlobal('fetch', async () => new Response('down', {status: 503}));
        expect((await send()).statusCode).toBe(500);
        expect(await db.collection('writings').countDocuments({userId: id})).toBe(0);
        expect(await db.collection('srs_reviews').countDocuments({userId: id, mode: 'write'})).toBe(0);
    });

    it('stops after the daily number of paid assessments', async () => {
        const {id, send, calls} = await setup(good);
        await db.collection('writings').insertMany(Array.from({length: 30}, (_, i) => ({userId: id, clientId: `old-${i}`, createdAt: new Date(), activeMs: 0})));
        expect((await send()).statusCode).toBe(429);
        expect(calls()).toBe(0);
    });

    it('words outside the goal are asked for their meaning', async () => {
        const {id, auth, get} = await setup(good);
        await db.collection('srs_cards').updateMany({userId: id}, {$set: {stability: 30}});
        const app = await testApp();
        const modes = async () => Object.fromEntries((await get('/v2/session?limit=20')).items.filter((i: {kind: string}) => i.kind === 'review').map((i: {definition: {word: string}; mode: string}) => [i.definition.word, i.mode]));
        expect(await modes()).toEqual({casa: 'cloze', agua: 'cloze'});
        const saved = await app.inject({method: 'PUT', url: '/v2/settings', headers: auth, payload: {activeGoalByLang: {es: 3}}});
        expect(saved.json().activeGoalByLang).toEqual({es: 3});
        expect(await modes()).toEqual({casa: 'cloze', agua: 'recognize'});
    });
});

describe('definitions generated on demand (lexify mocked)', () => {
    let asked: string[];
    let answer: (word: string) => Promise<Response>;
    beforeEach(() => {
        resetDefineForTests();
        asked = [];
        vi.stubGlobal('fetch', (_url: string, init: {body: string}) => {
            const {word} = JSON.parse(init.body);
            asked.push(word);
            return answer(word);
        });
    });
    afterEach(() => vi.unstubAllGlobals());

    const session = async (auth: object) => (await (await testApp()).inject({method: 'GET', url: '/v2/session?limit=20', headers: auth as Record<string, string>}))
        .json().items.map((i: {definition: {word: string}}) => i.definition.word).sort();

    it('serves ready words at once and prepares missing ones in the background (reported by logs: 14 s session start)', async () => {
        const {auth} = await seedUser(db, {newPerDay: 3});
        await db.collection('definitions').deleteMany({word: {$nin: ['agua', 'libro']}});
        answer = () => new Promise(() => {}); // lexify nigdy nie odpowiada
        expect(await session(auth)).toEqual(['agua', 'libro']);
        expect(asked.length).toBeGreaterThan(0);
        expect(asked).not.toContain('agua');
    });

    it('waits for one definition when a language has none ready', async () => {
        const {auth} = await seedUser(db, {newPerDay: 3});
        const all = await db.collection('definitions').find().toArray();
        await db.collection('definitions').deleteMany({});
        answer = async (word) => {
            await db.collection('definitions').insertOne(all.find((d) => d.word === word)!);
            return new Response('{}');
        };
        expect((await session(auth)).length).toBe(1);
    });

    it('a word lexify rejects is not asked about again (reported by logs: "it is" 1253 times); a failure is', async () => {
        answer = async () => new Response('{"success":false,"error":"Word it is is incorrect in en."}', {status: 400});
        expect(await lexifyDefine('it is', 'en')).toBe(false);
        vi.useFakeTimers({toFake: ['Date'], now: Date.now() + 3_600_000});
        try {
            await lexifyDefine('it is', 'en');
            expect(asked).toEqual(['it is']);
            answer = async () => new Response('AI down', {status: 500});
            await lexifyDefine('casa', 'es');
            await lexifyDefine('casa', 'es');
            expect(asked).toEqual(['it is', 'casa']);
            vi.setSystemTime(Date.now() + 11 * 60_000);
            answer = async () => new Response('{}');
            expect(await lexifyDefine('casa', 'es')).toBe(true);
        } finally {
            vi.useRealTimers();
        }
    });

    it('parallel requests for one word share a single call', async () => {
        answer = async () => new Response('{}');
        expect(await Promise.all([lexifyDefine('sol', 'es'), lexifyDefine('sol', 'es')])).toEqual([true, true]);
        expect(asked).toEqual(['sol']);
    });
});

describe('review → FSRS', () => {
    it('a committed correct answer creates a card scheduled for a later day and logs the attempt', async () => {
        const app = await testApp();
        const {id, auth} = await seedUser(db);
        const definitionId = defs.get('casa')!.toHexString();
        const res = await app.inject({method: 'POST', url: '/v2/review', headers: auth, payload: {definitionId, mode: 'learn', correct: true, timeTakenMs: 2500, rating: 3, sessionId: 's1', attempt: 3, gapCards: 2}});
        expect(res.statusCode).toBe(200);
        const out = res.json();
        expect(out.committed).toBe(true);
        expect(out.rating).toBe(3);
        // FSRS bez kroków krótkoterminowych: najkrótszy odstęp to dzień
        expect(new Date(out.card.due).getTime() - Date.now()).toBeGreaterThan(20 * 3_600_000);

        const card = await db.collection('srs_cards').findOne({userId: id, definitionId: new ObjectId(definitionId)});
        expect(card).toMatchObject({word: 'casa', lang: LANG, reps: 1});
        const log = await db.collection('srs_reviews').findOne({userId: id});
        expect(log).toMatchObject({word: 'casa', mode: 'learn', committed: true, correct: true, sessionId: 's1', attempt: 3, gapCards: 2, retrievabilityBefore: null});
    });

    it('a retried answer (same clientEventId) is saved once, also when both requests overlap', async () => {
        const app = await testApp();
        const {id, auth} = await seedUser(db);
        const send = (clientEventId: string) => app.inject({method: 'POST', url: '/v2/review', headers: auth,
            payload: {definitionId: defs.get('casa')!.toHexString(), mode: 'recognize', correct: true, timeTakenMs: 2000, clientEventId}});
        const [a, b] = await Promise.all([send('event-0001'), send('event-0001')]);
        const later = await send('event-0001');
        expect([a.statusCode, b.statusCode, later.statusCode]).toEqual([200, 200, 200]);
        expect(b.json()).toEqual(a.json());
        expect(later.json()).toEqual(a.json());
        expect(await db.collection('srs_reviews').countDocuments({userId: id})).toBe(1);
        expect(await db.collection('srs_cards').findOne({userId: id})).toMatchObject({reps: 1});

        await send('event-0002');
        expect(await db.collection('srs_reviews').countDocuments({userId: id})).toBe(2);
    });

    it('an answer delayed by a lost connection counts from the moment it was given, within sane limits', async () => {
        const app = await testApp();
        const {id, auth} = await seedUser(db);
        const send = (word: string, answeredAt: Date, clientEventId: string) => app.inject({method: 'POST', url: '/v2/review', headers: auth,
            payload: {definitionId: defs.get(word)!.toHexString(), mode: 'recognize', correct: true, timeTakenMs: 2000, clientEventId, delayed: true, answeredAt: answeredAt.toISOString()}});
        const card = (word: string) => db.collection('srs_cards').findOne({userId: id, word});
        const hours = (n: number) => new Date(Date.now() + n * 3_600_000);

        const yesterday = hours(-20);
        expect((await send('casa', yesterday, 'late-0001')).statusCode).toBe(200);
        expect((await card('casa'))!.last_review).toEqual(yesterday);
        expect((await db.collection('srs_reviews').findOne({clientEventId: 'late-0001'}))!.reviewedAt).toEqual(yesterday);

        // zegar klienta w przyszłości albo sprzed poprzedniej powtórki nie psuje harmonogramu
        await send('perro', hours(48), 'late-0002');
        expect((await card('perro'))!.last_review.getTime()).toBeLessThanOrEqual(Date.now());
        await send('casa', hours(-60), 'late-0003');
        expect((await card('casa'))!.last_review).toEqual(yesterday);
    });

    it('an uncommitted in-session repeat is logged but does not touch the schedule', async () => {
        const app = await testApp();
        const {id, auth} = await seedUser(db);
        const definitionId = defs.get('agua')!.toHexString();
        await app.inject({method: 'POST', url: '/v2/review', headers: auth, payload: {definitionId, mode: 'recognize', correct: false, timeTakenMs: 9000, commit: false}});
        expect(await db.collection('srs_cards').countDocuments({userId: id})).toBe(0);
        const log = await db.collection('srs_reviews').findOne({userId: id});
        expect(log).toMatchObject({committed: false, correct: false, score: 0});
    });

    it('a wrong answer on a known card is rated Again and logs a fractional-day prediction', async () => {
        const app = await testApp();
        const {id, auth} = await seedUser(db);
        const definitionId = defs.get('libro')!.toHexString();
        const now = Date.now();
        await db.collection('srs_cards').insertOne({
            userId: id, definitionId: new ObjectId(definitionId), lang: LANG, word: 'libro', rank: 5, due: new Date(now), stability: 1, difficulty: 5,
            scheduled_days: 1, learning_steps: 0, reps: 3, lapses: 0, state: 2, last_review: new Date(now - 12 * 3_600_000),
            createdAt: new Date(now - 3 * 86_400_000), updatedAt: new Date(),
        });
        const res = await app.inject({method: 'POST', url: '/v2/review', headers: auth, payload: {definitionId, mode: 'produce', correct: false, timeTakenMs: 8000}});
        expect(res.json().rating).toBe(1);
        const log = await db.collection('srs_reviews').findOne({userId: id});
        // 12 h po powtórce przy S = 1 dzień: R wyraźnie poniżej 100% (regresja: ts-fsrs zaokrąglał do pełnych dób → 1.0)
        expect(log!.retrievabilityBefore).toBeGreaterThan(0.9);
        expect(log!.retrievabilityBefore).toBeLessThan(1);
        expect(log!.elapsedDaysBefore).toBeCloseTo(0.5, 1);
    });
});

describe('answer check (without AI)', () => {
    it('accepts exact, case/accent-insensitive and whole-sentence answers; rejects empty', async () => {
        const app = await testApp();
        const {auth} = await seedUser(db);
        const base = {definitionId: defs.get('que')!.toHexString(), expected: 'que', prompt: 'Espero ___ me entiendas.'};
        const check = async (answer: string) => (await app.inject({method: 'POST', url: '/v2/check', headers: auth, payload: {...base, answer}})).json();
        expect(await check('que')).toMatchObject({correct: true, by: 'exact'});
        expect(await check('Qué')).toMatchObject({correct: true, by: 'exact'});
        expect(await check('Espero que me entiendas')).toMatchObject({correct: true, by: 'exact'});
        expect(await check('   ')).toMatchObject({correct: false, by: 'empty'});
    });
});

describe('answer check (AI answers mocked)', () => {
    const sentence = {text: 'Espero que me entiendas.', gapped: 'Espero ___ me entiendas.', answer: 'que', translation: 'I hope you understand me.'};
    let replies: {judge: object; recheck?: object; verifierOk: boolean}; // recheck: drugie pytanie, po potwierdzeniu, że zadanie jest dobre
    let asked: {judge: number; verifier: number};
    let lastPrompt = '';

    beforeEach(() => {
        asked = {judge: 0, verifier: 0};
        config.OPENAI_API_KEY = 'test';
        vi.stubGlobal('fetch', async (_url: string, init: {body: string}) => {
            const verifier = JSON.parse(init.body).messages[0].content.includes('proofreader');
            asked[verifier ? 'verifier' : 'judge']++;
            lastPrompt = JSON.parse(init.body).messages[1].content;
            const content = JSON.stringify(verifier ? {results: [{i: 0, ok: replies.verifierOk}]} : lastPrompt.includes('already verified') ? replies.recheck ?? replies.judge : replies.judge);
            return new Response(JSON.stringify({choices: [{message: {content}}]}));
        });
    });
    afterEach(() => {
        config.OPENAI_API_KEY = '';
        vi.unstubAllGlobals();
    });

    async function setup() {
        const app = await testApp();
        const {auth} = await seedUser(db);
        await db.collection('ai_exercises').insertOne({definitionId: defs.get('que')!, nativeLang: 'en', kind: 'chunks', verified: true, exercise: {chunks: [sentence, {...sentence, text: 'Creo que sí.', gapped: 'Creo ___ sí.'}, {...sentence, text: 'Dice que no.', gapped: 'Dice ___ no.'}]}});
        const check = async (answer: string, s = sentence, translation?: string) => (await app.inject({method: 'POST', url: '/v2/check', headers: auth,
            payload: {definitionId: defs.get('que')!.toHexString(), answer, expected: 'que', prompt: s.gapped, translation, direction: 'form', exercise: {kind: 'chunk', text: s.text}}})).json();
        const chunks = async () => (await db.collection('ai_exercises').findOne({kind: 'chunks'}))!.exercise.chunks.length;
        return {check, chunks};
    }

    it('a judge calling a good exercise broken neither deletes it nor voids the answer (reported: "by the time")', async () => {
        const {check, chunks} = await setup();
        const signals = {grammatical: true, sameMeaning: true, targetHit: false};
        replies = {judge: {exerciseBroken: true, correct: false, feedback: 'made-up rule', correctForm: 'como'}, recheck: {...signals, exerciseBroken: false, result: 'alternative', feedback: 'both fit', correctForm: 'como'}, verifierOk: true};
        // poprawny zamiennik nie staje się błędem tylko dlatego, że sędzia najpierw czepiał się zadania (reported: Я тебе говорил)
        expect(await check('como')).toMatchObject({correct: false, alternative: true, exerciseBroken: false, correctForm: 'que', feedback: 'both fit'});
        expect(asked).toEqual({judge: 2, verifier: 1});
        replies.recheck = {...signals, grammatical: false, exerciseBroken: false, result: 'wrong', feedback: 'not a conjunction here', correctForm: 'que'};
        expect(await check('cual')).toMatchObject({correct: false, alternative: false, exerciseBroken: false, correctForm: 'que', feedback: 'not a conjunction here'});
        expect(await chunks()).toBe(3);
        expect(await db.collection('exercise_reports').countDocuments({})).toBe(0);
    });

    it('an exercise that also fails the grammar check is removed and reported', async () => {
        const {check, chunks} = await setup();
        replies = {judge: {exerciseBroken: true, correct: false, feedback: '', correctForm: 'como'}, verifierOk: false};
        expect(await check('como')).toMatchObject({exerciseBroken: true});
        expect(await chunks()).toBe(2);
        expect(await db.collection('exercise_reports').countDocuments({by: 'ai'})).toBe(1);
    });

    it('another word that also fits is neither right nor wrong, and depends on the translation shown (reported: den/einen)', async () => {
        const {check} = await setup();
        replies = {judge: {result: 'alternative', feedback: 'both fit', correctForm: 'como'}, verifierOk: true};
        expect(await check('como')).toMatchObject({alternative: true, correct: false, correctForm: 'que', feedback: 'both fit'});
        replies.judge = {result: 'wrong', feedback: 'means "how"', correctForm: 'que'};
        expect(await check('como', sentence, 'I hope you understand me.')).toMatchObject({alternative: false, correct: false, feedback: 'means "how"'});
        expect((await check('como')).alternative).toBe(true); // bez tłumaczenia: osobna zapamiętana ocena
    });

    it('the judge is told what the learner saw', async () => {
        const {check} = await setup();
        replies = {judge: {result: 'wrong', feedback: '', correctForm: 'que'}, verifierOk: true};
        await check('como');
        expect(lastPrompt).toContain('saw NO translation');
        await check('como', sentence, 'I hope you understand me.');
        expect(lastPrompt).toContain('"I hope you understand me."');
    });

    it('a verdict is reused for the same sentence only (reported: explanation of "mit" shown for "zu")', async () => {
        const {check} = await setup();
        replies = {judge: {correct: false, feedback: 'about the first sentence', correctForm: 'que'}, verifierOk: true};
        await check('como');
        const calls = asked.judge;
        expect((await check('como')).cached).toBe(true);
        expect(asked.judge).toBe(calls);
        replies.judge = {correct: false, feedback: 'about the second sentence', correctForm: 'que'};
        expect((await check('como', {...sentence, text: 'Creo que sí.', gapped: 'Creo ___ sí.'})).feedback).toBe('about the second sentence');
    });
});

describe('exercise reports', () => {
    const LONG = ' dłuższe wyjaśnienie'.repeat(100); // wklejona ocena z ChatGPT miała ponad 1000 znaków
    async function seedChunks(definitionId: ObjectId) {
        const chunks = ['a', 'b', 'c'].map((x) => ({text: `${x} uno`, gapped: `${x} ___`, answer: 'uno', translation: x}));
        await db.collection('ai_exercises').insertOne({definitionId, nativeLang: 'pl', kind: 'chunks', exercise: {chunks}, verified: true});
        await db.collection('ai_exercises').insertOne({definitionId, nativeLang: 'pl', kind: 'verdict', exercise: {correct: false}});
    }

    it('"report" only stores an open report with context and leaves the exercise alone', async () => {
        const app = await testApp();
        const {auth} = await seedUser(db);
        const definitionId = [...defs.values()][0];
        await seedChunks(definitionId);
        const res = await app.inject({
            method: 'POST', url: '/v2/exercise/report', headers: auth,
            payload: {
                definitionId: String(definitionId), mode: 'chunk', action: 'report', categories: ['translation', 'image'],
                comment: 'translation should be "x"' + LONG, exercise: {kind: 'chunk', text: 'a uno'}, shown: {prompt: 'a ___', verdictCorrect: false},
            },
        });
        expect(res.statusCode).toBe(200);
        const report = await db.collection('exercise_reports').findOne({definitionId});
        expect(report).toMatchObject({action: 'report', status: 'open', categories: ['translation', 'image'], comment: 'translation should be "x"' + LONG, shown: {prompt: 'a ___', verdictCorrect: false}});
        const doc = await db.collection('ai_exercises').findOne({definitionId, kind: 'chunks'});
        expect(doc?.exercise.chunks).toHaveLength(3);
        expect(await db.collection('ai_exercises').countDocuments({definitionId, kind: 'verdict'})).toBe(1);
    });

    it('"remove" drops user-owned chunks and leaves shared global cache untouched', async () => {
        const app = await testApp();
        const {id: uid, auth} = await seedUser(db);
        const definitionId = [...defs.values()][0];
        // wspólny rekord globalny (userId: null) — zwykły użytkownik nie może go skasować wszystkim
        await seedChunks(definitionId);
        // prywatny rekord tego użytkownika
        const chunks = ['a', 'b', 'c'].map((x) => ({text: `${x} uno`, gapped: `${x} ___`, answer: 'uno', translation: x}));
        await db.collection('ai_exercises').insertOne({definitionId, userId: uid, nativeLang: 'pl', kind: 'chunks', exercise: {chunks}, verified: true});

        const res = await app.inject({
            method: 'POST', url: '/v2/exercise/report', headers: auth,
            payload: {definitionId: String(definitionId), action: 'remove', exercise: {kind: 'chunk', text: 'a uno'}},
        });
        expect(res.statusCode).toBe(200);
        const ownDoc = await db.collection('ai_exercises').findOne({definitionId, userId: uid, kind: 'chunks'});
        expect(ownDoc?.exercise.chunks.map((c: {text: string}) => c.text)).toEqual(['b uno', 'c uno']);
        const sharedDoc = await db.collection('ai_exercises').findOne({definitionId, userId: {$exists: false}, kind: 'chunks'});
        expect(sharedDoc?.exercise.chunks).toHaveLength(3);
        expect(await db.collection('ai_exercises').countDocuments({definitionId, kind: 'verdict'})).toBe(1);

        const legacy = await app.inject({method: 'POST', url: '/v2/exercise/report', headers: auth, payload: {definitionId: String(definitionId), kind: 'chunk', text: 'b uno'}});
        expect(legacy.json()).toMatchObject({action: 'remove'});
        expect(await db.collection('ai_exercises').countDocuments({definitionId, userId: uid, kind: 'chunks'})).toBe(0); // zostałby 1 < 2 → cały prywatny zestaw
        expect(await db.collection('ai_exercises').countDocuments({definitionId, userId: {$exists: false}, kind: 'chunks'})).toBe(1); // wspólny nienaruszony
    });

    it('"remove" without an exercise is a 400', async () => {
        const app = await testApp();
        const {auth} = await seedUser(db);
        const res = await app.inject({method: 'POST', url: '/v2/exercise/report', headers: auth, payload: {definitionId: String([...defs.values()][0]), action: 'remove'}});
        expect(res.statusCode).toBe(400);
    });
});

describe('stats log', () => {
    it('returns every answer as a compact row with the word table', async () => {
        const app = await testApp();
        const {auth} = await seedUser(db);
        for (const [word, correct] of [['que', true], ['casa', false]] as const) {
            await app.inject({method: 'POST', url: '/v2/review', headers: auth, payload: {definitionId: defs.get(word)!.toHexString(), mode: 'learn', correct, timeTakenMs: 4000}});
        }
        const res = await app.inject({method: 'GET', url: '/v2/stats/log', headers: auth});
        expect(res.statusCode).toBe(200);
        const log = res.json();
        expect(log.rows).toHaveLength(2);
        expect(log.columns).toContain('R');
        expect(log.columns).toContain('shown');
        expect(log.columns).toContain('pms');
        const ok = log.columns.indexOf('ok');
        const w = log.columns.indexOf('w');
        expect(log.rows.map((r: number[]) => [log.words[r[w]][0], r[ok]])).toEqual([['que', 1], ['casa', 0]]);
        expect(log.cards).toHaveLength(2);
    });

    it('stores timing breakdown (shownAt, answeredAt, wallTimeMs, pausedMs, pauseCount) and uses per-language median latency', async () => {
        const app = await testApp();
        const {id, auth} = await seedUser(db);

        // dodaj rosyjskie słowo i 8 wolnych rosyjskich odpowiedzi vs 8 szybkich hiszpańskich
        const {insertedId: ruDefId} = await db.collection('definitions').insertOne({
            lang: 'ru', word: 'привет', rank: 10,
            translation: {en: 'hello', pl: 'cześć', es: 'hola', de: 'hallo', ru: 'привет'},
            definition: {en: 'greeting', pl: 'powitanie', es: 'saludo', de: 'Gruß', ru: 'приветствие'},
            examples: [{ru: 'Привет, друг!', en: 'Hello, friend!', part_of_speech: 'interjection', image_prompt: 'two friends waving'}],
        });
        const now = new Date();
        await db.collection('srs_reviews').insertMany([
            ...Array.from({length: 8}, () => ({
                userId: id, definitionId: defs.get('casa')!, lang: 'es', word: 'casa', mode: 'produce',
                event: 'answer', correct: true, hintLevel: 0, timeTakenMs: 3000, latencyNorm: 3000, reviewedAt: now,
            })),
            ...Array.from({length: 8}, () => ({
                userId: id, definitionId: ruDefId, lang: 'ru', word: 'привет', mode: 'produce',
                event: 'answer', correct: true, hintLevel: 0, timeTakenMs: 12000, latencyNorm: 12000, reviewedAt: now,
            })),
        ]);

        const shownAt = new Date(Date.now() - 45_000).toISOString();
        const answeredAt = new Date(Date.now() - 5_000).toISOString();
        const ruRes = await app.inject({
            method: 'POST', url: '/v2/review', headers: auth,
            payload: {
                definitionId: ruDefId.toHexString(), mode: 'produce', correct: true, expected: 'привет', answer: 'привет',
                timeTakenMs: 10_000, shownAt, answeredAt, wallTimeMs: 40_000, pausedMs: 30_000, pauseCount: 1,
            },
        });
        expect(ruRes.statusCode).toBe(200);
        const saved = await db.collection('srs_reviews').findOne({userId: id, pauseCount: 1});
        expect(saved).toMatchObject({timeTakenMs: 10_000, wallTimeMs: 40_000, pausedMs: 30_000, pauseCount: 1, medianLatency: 12_000});
        expect(saved!.shownAt).toBeInstanceOf(Date);
        expect(saved!.answeredAt).toBeInstanceOf(Date);

        // dla hiszpańskiego w tym samym trybie mediana jest osobna (3000 ms, nie 12000 ms)
        await app.inject({
            method: 'POST', url: '/v2/review', headers: auth,
            payload: {definitionId: defs.get('casa')!.toHexString(), mode: 'produce', correct: true, expected: 'casa', answer: 'casa', timeTakenMs: 3000, pauseCount: 0},
        });
        const esSaved = await db.collection('srs_reviews').findOne({userId: id, lang: 'es', pauseCount: 0});
        expect(esSaved!.medianLatency).toBe(3000);
    });

    it('supports per-language newPerDayByLang, session lang filter, and self-graduating leeches practice', async () => {
        const app = await testApp();
        const {id, auth} = await seedUser(db, {newPerDay: 10});

        // per-language limit: es=1 zamiast globalnego 10
        const setRes = await app.inject({method: 'PUT', url: '/v2/settings', headers: auth, payload: {newPerDayByLang: {es: 1}}});
        expect(setRes.statusCode).toBe(200);
        expect(setRes.json().newPerDayByLang).toMatchObject({es: 1});
        const sess = await app.inject({method: 'GET', url: '/v2/session?limit=20&lang=es', headers: auth});
        expect(sess.json().items).toHaveLength(1);

        // 3 karty z wysokim lapses=4:
        // 1) "que": S=0.5, brak 3 czystych powtórek → aktywna pijawka
        // 2) "casa": S=20 (≥14 dni!) → wyleczona przez stabilność FSRS mimo lapses=4
        // 3) "perro": S=3, ale ostatnie 3 committed były poprawne → wyleczona przez serię 3 czystych powtórek
        const now = Date.now();
        const mkCard = (word: string, stability: number) => ({
            userId: id, definitionId: defs.get(word)!, lang: LANG, word, rank: 1,
            due: new Date(now + 86_400_000), stability, difficulty: 9.2, scheduled_days: 1, learning_steps: 0,
            reps: 5, lapses: 4, state: 2, last_review: new Date(now - 86_400_000), createdAt: new Date(now - 5 * 86_400_000), updatedAt: new Date(),
        });
        await db.collection('srs_cards').insertMany([mkCard('que', 0.5), mkCard('casa', 20), mkCard('perro', 3)]);
        await db.collection('srs_reviews').insertMany([
            // 3 czyste committed dla "perro"
            ...[1, 2, 3].map((h) => ({
                userId: id, definitionId: defs.get('perro')!, lang: LANG, word: 'perro', mode: 'produce',
                event: 'answer', correct: true, committed: true, reviewedAt: new Date(now - h * 3_600_000),
            })),
            // dla "que" ostatnia committed była błędna
            {userId: id, definitionId: defs.get('que')!, lang: LANG, word: 'que', mode: 'chunk', event: 'answer', correct: false, committed: true, reviewedAt: new Date(now - 3_600_000)},
        ]);

        const leeches = await app.inject({method: 'GET', url: '/v2/practice?scope=leeches&lang=es', headers: auth});
        expect(leeches.statusCode).toBe(200);
        expect(leeches.json().items.map((i: {definition: {word: string}}) => i.definition.word)).toEqual(['que']);
    });

    it('accepts stale gapMs (>24h) as null and clamps extreme telemetry instead of returning 400', async () => {
        const app = await testApp();
        const {id, auth} = await seedUser(db);
        const defId = defs.get('casa')!.toHexString();
        const res = await app.inject({
            method: 'POST', url: '/v2/review', headers: auth,
            payload: {
                definitionId: defId, mode: 'recognize', correct: true, commit: false,
                timeTakenMs: 5_000_000, wallTimeMs: 90_000_000, pausedMs: 90_000_000, gapMs: 87_023_578,
            },
        });
        expect(res.statusCode).toBe(200);
        const saved = await db.collection('srs_reviews').findOne({userId: id, definitionId: defs.get('casa')!});
        expect(saved!.gapMs).toBeNull();
        expect(saved!.timeTakenMs).toBe(3_600_000);
        expect(saved!.wallTimeMs).toBe(86_400_000);
        expect(saved!.pausedMs).toBe(86_400_000);
    });

    it('exposes stabilityAfter, stateBefore, rating, and source breakdown (new/review/relearn/drill) in /v2/stats/log', async () => {
        const app = await testApp();
        const {auth} = await seedUser(db);
        const defId = defs.get('casa')!.toHexString();
        // 1) nowe słowo (commit=true, stateBefore=New → src=0)
        await app.inject({method: 'POST', url: '/v2/review', headers: auth, payload: {definitionId: defId, mode: 'recognize', correct: true, commit: true, sessionId: 's1'}});
        // 2) normalna powtórka (commit=true, stateBefore=Review → src=1)
        await app.inject({method: 'POST', url: '/v2/review', headers: auth, payload: {definitionId: defId, mode: 'produce', correct: false, commit: true, sessionId: 's2'}});
        // 3) doćwiczenie po błędzie w tej samej sesji (commit=false, sessionId='s2' → src=2)
        await app.inject({method: 'POST', url: '/v2/review', headers: auth, payload: {definitionId: defId, mode: 'recognize', correct: true, commit: false, sessionId: 's2'}});
        // 4) dogrywka (practice=true → src=3)
        await app.inject({method: 'POST', url: '/v2/review', headers: auth, payload: {definitionId: defId, mode: 'recognize', correct: true, commit: false, practice: true, sessionId: 's3'}});

        const res = await app.inject({method: 'GET', url: '/v2/stats/log', headers: auth});
        expect(res.statusCode).toBe(200);
        const body = res.json();
        const col = (k: string) => body.columns.indexOf(k);
        expect(col('Sa')).toBeGreaterThan(-1);
        expect(col('src')).toBeGreaterThan(-1);
        expect(body.rows.map((r: number[]) => r[col('src')])).toEqual([0, 1, 2, 3]);
        expect(body.rows[0][col('Sa')]).toBeGreaterThan(0);
    });

    it('prioritizes /v2/queue words ahead of model picks without quick-check and marks them started on review', async () => {
        const app = await testApp();
        const {auth} = await seedUser(db, {newPerDay: 2});

        // dodaj ręcznie "perro" (ranga 5) z kontekstem książki — powinno wejść PRZED "que" (ranga 1)
        const addRes = await app.inject({
            method: 'POST', url: '/v2/queue', headers: auth,
            payload: {lang: LANG, word: 'perro', bookTitle: 'Bad Blood', contextSentence: 'El perro corría rápido.'},
        });
        expect(addRes.statusCode).toBe(200);
        const queuedId = addRes.json().id;
        expect(addRes.json()).toMatchObject({lang: LANG, word: 'perro', status: 'pending', bookTitle: 'Bad Blood'});

        // drugie słowo do sprawdzenia usuwania
        const add2 = await app.inject({method: 'POST', url: '/v2/queue', headers: auth, payload: {lang: LANG, word: 'agua'}});
        expect(add2.statusCode).toBe(200);
        const delRes = await app.inject({method: 'DELETE', url: `/v2/queue/${add2.json().id}`, headers: auth});
        expect(delRes.statusCode).toBe(200);

        const qBefore = await app.inject({method: 'GET', url: '/v2/queue', headers: auth});
        expect(qBefore.statusCode).toBe(200);
        expect(qBefore.json().items.map((x: {word: string}) => x.word)).toEqual(['perro']);

        // sesja bierze najpierw "perro" z kolejki (probe: false + queued), a drugi slot z modelu
        const sess = await app.inject({method: 'GET', url: '/v2/session?limit=10&lang=es', headers: auth});
        expect(sess.statusCode).toBe(200);
        const items = sess.json().items;
        expect(items[0].definition.word).toBe('perro');
        expect(items[0].probe).toBe(false);
        expect(items[0].queued).toMatchObject({id: queuedId, source: 'manual', bookTitle: 'Bad Blood', contextSentence: 'El perro corría rápido.'});

        // zapisanie recenzji z commit=true przenosi słowo z pending → started
        const rev = await app.inject({
            method: 'POST', url: '/v2/review', headers: auth,
            payload: {definitionId: defs.get('perro')!.toHexString(), mode: 'recognize', correct: true, commit: true},
        });
        expect(rev.statusCode).toBe(200);

        const qAfter = await app.inject({method: 'GET', url: '/v2/queue', headers: auth});
        expect(qAfter.json().items).toHaveLength(0);
        expect(qAfter.json().recent.map((x: {word: string}) => x.word)).toEqual(['perro']);
    });

    it('serves cached songs, supports queueing/marking known words, and feeds song lines into /v2/session', async () => {
        const app = await testApp();
        const {id, auth} = await seedUser(db, {newPerDay: 2});
        const now = new Date();
        await db.collection('songs').insertOne({
            youtubeId: 'iax855jAlak',
            nativeLang: 'en',
            lang: LANG,
            title: 'BIKINI GRELL',
            artist: 'Ikkimel',
            thumbnailUrl: 'https://i.ytimg.com/vi/iax855jAlak/hqdefault.jpg',
            lyricsSource: 'lrclib',
            syncStatus: 'aligned',
            lines: [
                {index: 0, timeSec: 0.04, text: 'El perro corre por la casa', translation: 'Pies biegnie przez dom'},
                {index: 1, timeSec: 3.18, text: 'Quiero agua fría', translation: 'Chcę zimnej wody'},
            ],
            vocab: [
                {word: 'perro', surface: 'perro', translation: 'pies', lineIndex: 0, rank: 5},
                {word: 'agua', surface: 'agua', translation: 'woda', lineIndex: 1, rank: 4},
            ],
            createdAt: now,
            updatedAt: now,
        });

        const addRes = await app.inject({
            method: 'POST', url: '/v2/songs', headers: auth,
            payload: {url: 'https://www.youtube.com/watch?v=iax855jAlak'},
        });
        expect(addRes.statusCode).toBe(200);
        const songId = addRes.json().id;
        // procent mówi, ile słów piosenki pewnie rozumiesz: częste słowa mają szansę z krzywej, zanim trafią do nauki
        const first = addRes.json();
        expect(first.stats).toMatchObject({totalVocab: 2, knownCount: 0, queuedCount: 0, newCount: 2});
        expect(first.stats.coveragePct).toBe(Math.round((first.vocab[0].pKnow + first.vocab[1].pKnow) * 50));
        expect(first.vocab[0].pKnow).toBeGreaterThan(0);

        // backup w języku ojczystym użytkownika (tu en == nativeLang, więc zwraca od razu bez AI)
        const backupRes = await app.inject({method: 'GET', url: `/v2/songs/${songId}/backup`, headers: auth});
        expect(backupRes.statusCode).toBe(200);
        expect(backupRes.json()).toMatchObject({lang: 'en', vocab: {perro: 'pies', agua: 'woda'}});

        // kolejkowanie "perro" + oznaczenie "agua" jako znane
        const qWord = await app.inject({method: 'POST', url: `/v2/songs/${songId}/word`, headers: auth, payload: {word: 'perro', action: 'queue'}});
        expect(qWord.statusCode).toBe(200);
        const kWord = await app.inject({method: 'POST', url: `/v2/songs/${songId}/word`, headers: auth, payload: {word: 'agua', action: 'know'}});
        expect(kWord.statusCode).toBe(200);
        expect(kWord.json().stats).toMatchObject({totalVocab: 2, knownCount: 1, queuedCount: 1, newCount: 0});
        expect(kWord.json().vocab.find((v: {word: string}) => v.word === 'agua').pKnow).toBe(1);
        // sama karta w nauce nie znaczy, że słowo jest znane: liczy się jego pamięć
        const perro = await db.collection('definitions').findOne({word: 'perro'});
        const card = {userId: id, definitionId: perro!._id, lang: LANG, word: 'perro', rank: 5, difficulty: 5, due: now, scheduled_days: 1, learning_steps: 0, reps: 3, lapses: 2, state: 2, createdAt: now, updatedAt: now};
        await db.collection('srs_cards').insertOne({...card, stability: 0.1, last_review: new Date(+now - 30 * 86_400_000)});
        const weak = (await app.inject({method: 'GET', url: `/v2/songs/${songId}`, headers: auth})).json();
        expect(weak.vocab.find((v: {word: string}) => v.word === 'perro')).toMatchObject({status: 'card'});
        expect(weak.stats.coveragePct).toBeLessThan(75);
        await db.collection('srs_cards').deleteMany({userId: id});

        const list = await app.inject({method: 'GET', url: '/v2/songs', headers: auth});
        expect(list.json().songs).toHaveLength(1);
        expect(list.json().songs[0].stats.coveragePct).toBe(kWord.json().stats.coveragePct);

        // "perro" trafia na pierwszą pozycję w sesji ze źródłem "song" i wersem z piosenki
        const sess = await app.inject({method: 'GET', url: '/v2/session?limit=5&lang=es', headers: auth});
        expect(sess.json().items[0].definition.word).toBe('perro');
        expect(sess.json().items[0].queued).toMatchObject({
            source: 'song',
            bookTitle: 'Ikkimel — BIKINI GRELL',
            contextSentence: 'El perro corre por la casa',
        });

        const del = await app.inject({method: 'DELETE', url: `/v2/songs/${songId}`, headers: auth});
        expect(del.statusCode).toBe(200);
        expect((await app.inject({method: 'GET', url: '/v2/songs', headers: auth})).json().songs).toHaveLength(0);
    });

    it('aligns pending songs automatically via service-token worker endpoints', async () => {
        const app = await testApp();
        const now = new Date();
        await db.collection('songs').insertOne({
            youtubeId: 'abcDEF12345',
            nativeLang: 'pl',
            lang: 'es',
            title: 'Test Song',
            artist: 'Tester',
            thumbnailUrl: 'https://i.ytimg.com/vi/abcDEF12345/hqdefault.jpg',
            lyricsSource: 'lrclib',
            syncStatus: 'pending',
            lines: [
                {index: 0, timeSec: 1.0, text: 'El perro corre por la casa', translation: 'Pies biegnie przez dom'},
                {index: 1, timeSec: 5.0, text: 'Quiero agua fría hoy', translation: 'Chcę zimnej wody dziś'},
            ],
            vocab: [],
            createdAt: now,
            updatedAt: now,
        });

        // bez X-Service-Token → 401
        expect((await app.inject({method: 'GET', url: '/v2/songs/to-align'})).statusCode).toBe(401);

        const svcHeaders = {'x-service-token': 'service-test-token'};
        const claim = await app.inject({method: 'GET', url: '/v2/songs/to-align', headers: svcHeaders});
        expect(claim.statusCode).toBe(200);
        expect(claim.json().youtubeId).toBe('abcDEF12345');

        // drugie pobranie nie zwraca tej samej już pobranej piosenki
        expect((await app.inject({method: 'GET', url: '/v2/songs/to-align', headers: svcHeaders})).statusCode).toBe(404);

        const submit = await app.inject({
            method: 'POST',
            url: '/v2/songs/abcDEF12345/aligned',
            headers: svcHeaders,
            payload: {
                whisperWords: [
                    {word: 'El', start: 12.2, end: 12.4},
                    {word: 'perro', start: 12.4, end: 12.8},
                    {word: 'corre', start: 12.8, end: 13.1},
                    {word: 'por', start: 13.1, end: 13.3},
                    {word: 'la', start: 13.3, end: 13.5},
                    {word: 'casa', start: 13.5, end: 14.0},
                    {word: 'Quiero', start: 28.5, end: 28.9},
                    {word: 'agua', start: 28.9, end: 29.3},
                    {word: 'fría', start: 29.3, end: 29.7},
                    {word: 'hoy', start: 29.7, end: 30.1},
                ],
            },
        });
        expect(submit.statusCode).toBe(200);
        expect(submit.json()).toMatchObject({ok: true, syncStatus: 'aligned', times: [12.2, 28.5]});

        const updated = await db.collection('songs').findOne({youtubeId: 'abcDEF12345'});
        expect(updated!.syncStatus).toBe('aligned');
        expect(updated!.lines.map((l: {timeSec: number}) => l.timeSec)).toEqual([12.2, 28.5]);
        expect(updated!.lines[0].translation).toBe('Pies biegnie przez dom');
    });

    it('auto-schedules daily Listen track when user has cards, creates custom tracks, and deletes them', async () => {
        const app = await testApp();
        const {id: uid, auth} = await seedUser(db);

        // bez kart nie tworzy pustego dziennego miksu
        const empty = await app.inject({method: 'GET', url: '/v2/listen/tracks', headers: auth});
        expect(empty.statusCode).toBe(200);
        expect(empty.json().tracks).toEqual([]);

        // po nauce słowa automatycznie pojawia się dzienny miks w tle
        const now = new Date();
        await db.collection('srs_cards').insertOne({
            userId: uid, definitionId: defs.get('perro')!, word: 'perro', lang: LANG,
            state: 2, due: now, stability: 2, difficulty: 8, elapsed_days: 1, scheduled_days: 2,
            learning_steps: 0, reps: 3, lapses: 2, createdAt: now, updatedAt: now,
        });
        const withDaily = await app.inject({method: 'GET', url: '/v2/listen/tracks', headers: auth});
        expect(withDaily.statusCode).toBe(200);
        expect(withDaily.json().tracks).toHaveLength(1);
        expect(withDaily.json().tracks[0]).toMatchObject({kind: 'daily', status: 'pending', bpm: 128});

        // ręczny miks z własnym BPM i liczbą słów
        const custom = await app.inject({
            method: 'POST', url: '/v2/listen/tracks', headers: auth,
            payload: {count: 8, bpm: 134, title: 'Gym sprint'},
        });
        expect(custom.statusCode).toBe(200);
        expect(custom.json()).toMatchObject({kind: 'custom', status: 'pending', bpm: 134, title: 'Gym sprint'});

        const del = await app.inject({method: 'DELETE', url: `/v2/listen/tracks/${custom.json().id}`, headers: auth});
        expect(del.statusCode).toBe(200);
        const after = await app.inject({method: 'GET', url: '/v2/listen/tracks', headers: auth});
        expect(after.json().tracks).toHaveLength(1);
    });

    it('exports AI tutor prompt with confusion pairs and serves authenticated MCP tools/prompts at POST /mcp', async () => {
        const app = await testApp();
        const {id: uid, auth} = await seedUser(db, {language: 'pl'});
        const now = new Date();
        await db.collection('srs_cards').insertOne({
            userId: uid, definitionId: defs.get('perro')!, word: 'perro', lang: LANG,
            state: 2, due: now, stability: 2, difficulty: 8, elapsed_days: 1, scheduled_days: 2,
            learning_steps: 0, reps: 4, lapses: 3, createdAt: now, updatedAt: now,
        });
        await db.collection('srs_reviews').insertMany([
            {userId: uid, definitionId: defs.get('perro')!, word: 'perro', lang: LANG, mode: 'chunk', correct: false, expected: 'perro', answer: 'gato', timeTakenMs: 12_000, reviewedAt: now},
            {userId: uid, definitionId: defs.get('perro')!, word: 'perro', lang: LANG, mode: 'chunk', correct: false, expected: 'perro', answer: 'gato', timeTakenMs: 9_000, reviewedAt: now},
        ]);

        // 1. Prompt wsadowy dla przeglądarki
        const pRes = await app.inject({method: 'GET', url: '/v2/tutor/prompt?langs=es&focus=grammar&promptLang=pl', headers: auth});
        expect(pRes.statusCode).toBe(200);
        expect(pRes.json().prompt).toContain('**perro** → `gato` (2×');
        expect(pRes.json().diagnostic.confusionPairs).toHaveLength(1);

        // 2. Osobisty token MCP + wywołania JSON-RPC 2.0 na POST /mcp
        expect((await app.inject({method: 'POST', url: '/mcp', payload: {jsonrpc: '2.0', id: 1, method: 'initialize'}})).statusCode).toBe(401);

        const tokRes = await app.inject({method: 'POST', url: '/v2/tokens', headers: auth, payload: {name: 'Claude Desktop'}});
        expect(tokRes.statusCode).toBe(200);
        const mcpAuth = {authorization: `Bearer ${tokRes.json().token}`};

        const initRes = await app.inject({method: 'POST', url: '/mcp', headers: mcpAuth, payload: {jsonrpc: '2.0', id: 1, method: 'initialize', params: {protocolVersion: '2025-03-26'}}});
        expect(initRes.statusCode).toBe(200);
        expect(initRes.json().result.serverInfo.name).toBe('lexidrift');

        const toolsRes = await app.inject({method: 'POST', url: '/mcp', headers: mcpAuth, payload: {jsonrpc: '2.0', id: 2, method: 'tools/list'}});
        expect(toolsRes.json().result.tools.map((t: {name: string}) => t.name)).toContain('get_problem_words');

        const callRes = await app.inject({
            method: 'POST', url: '/mcp', headers: mcpAuth,
            payload: {jsonrpc: '2.0', id: 3, method: 'tools/call', params: {name: 'get_problem_words', arguments: {langs: ['es']}}},
        });
        expect(callRes.statusCode).toBe(200);
        const payloadText = callRes.json().result.content[0].text;
        expect(JSON.parse(payloadText).confusionPairs[0]).toMatchObject({expected: 'perro', typed: 'gato', count: 2});

        const invoke = async (name:string, args:object) => (await app.inject({
            method:'POST', url:'/mcp', headers:mcpAuth, payload:{jsonrpc:'2.0', id:6, method:'tools/call', params:{name, arguments:args}},
        })).json().result;
        const lesson = JSON.parse((await invoke('get_lesson_context', {lang:LANG})).content[0].text);
        expect(lesson.words[0].word).toBe('perro');
        const observation = {definitionId:String(defs.get('perro')), mode:'write', answer:'Mi perro', outcome:'correct', assisted:false};
        const batch = {lang:LANG, eventId:'lesson-01', observations:[observation]};
        const submit = (data:object) => invoke('submit_observations', data);
        expect((await submit({...batch, observations:[observation,{...observation, definitionId:String(defs.get('casa'))}]})).isError).toBe(true);
        expect((await submit({...batch, stability:40})).isError).toBe(true);
        for (const [i,change] of [{assisted:true},{outcome:'grammar'},{outcome:'lexical'},{answer:'[perro]'}].entries()) {
            const result = await submit({...batch, eventId:'lesson-x'+i, observations:[{...observation,...change}]});
            expect(JSON.parse(result.content[0].text)[0].committed).toBe(false);
        }
        for (let i=0; i<2; i++) expect(JSON.parse((await submit(batch)).content[0].text)[0].committed).toBe(true);
        expect(await db.collection('srs_reviews').countDocuments({userId:uid, mode:'write', committed:true})).toBe(1);
        expect((await db.collection('srs_cards').findOne({userId:uid}))?.reps).toBe(5);
        // dodawanie słowa do kolejki przez MCP
        const addQueue = await app.inject({
            method: 'POST', url: '/mcp', headers: mcpAuth,
            payload: {jsonrpc: '2.0', id: 4, method: 'tools/call', params: {name: 'add_word_to_queue', arguments: {lang: 'es', word: 'casa', contextSentence: 'Mi casa es tu casa.'}}},
        });
        expect(addQueue.statusCode).toBe(200);
        expect(await db.collection('user_queue').countDocuments({userId: uid, word: 'casa', status: 'pending'})).toBe(1);

        // unieważnienie tokenu natychmiast blokuje dostęp do /mcp
        const delTok = await app.inject({method: 'DELETE', url: `/v2/tokens/${tokRes.json().id}`, headers: auth});
        expect(delTok.statusCode).toBe(200);
        expect((await app.inject({method: 'POST', url: '/mcp', headers: mcpAuth, payload: {jsonrpc: '2.0', id: 5, method: 'ping'}})).statusCode).toBe(401);
    });
});

describe('tutor card feedback (MCP submit_card_feedback)', () => {
    const PROMPT = 'Я ___ говорил.';
    const DAY = 86_400_000;

    async function setup(memoryModel?: string) {
        const app = await testApp();
        const {id: uid, auth} = await seedUser(db, {learningLanguages: ['ru'], defaultLanguageToLearn: 'ru', ...(memoryModel ? {memoryModel} : {})});
        const {insertedId: definitionId} = await db.collection('definitions').insertOne({
            word: 'же', lang: 'ru', style: 'wordup', rank: 30, translation: {en: 'after all'}, definition: {en: 'emphatic particle'}, examples: [],
        });
        await db.collection('ai_exercises').insertOne({definitionId, nativeLang: 'en', kind: 'cloze', verified: true,
            exercise: {sentence: PROMPT, answer: 'же', translation: 'I told you.', hint: ''}});
        const answer = async (given: string, correct: boolean, daysAgo: number) => {
            const res = await app.inject({method: 'POST', url: '/v2/review', headers: auth, payload: {
                definitionId: String(definitionId), mode: 'cloze', correct, answer: given, expected: 'же', prompt: PROMPT, shownTranslation: 'I told you.',
                rating: correct ? 3 : 1, delayed: true, answeredAt: new Date(Date.now() - daysAgo * DAY).toISOString(),
            }});
            expect(res.statusCode).toBe(200);
        };
        const call = async (name: string, args: object, headers = auth) => {
            const {result} = (await app.inject({method: 'POST', url: '/mcp', headers, payload: {jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name, arguments: args}}})).json();
            return result.isError ? {error: result.content[0].text as string} : JSON.parse(result.content[0].text);
        };
        const mistake = async () => (await call('get_recent_mistakes', {langs: ['ru']})).mistakes[0];
        const card = () => db.collection('srs_cards').findOne({userId: uid, definitionId});
        const body = (reviewId: string) => ({
            reviewId, verdict: 'valid_alternative', grammarCorrect: true, meaningCorrect: true, targetWordUsed: false,
            explanation: 'Both fit. '.repeat(300).trim(), suggestedPrompt: 'But I told you already! (emphatic particle)', acceptedAlternatives: ['тебе', 'вам', 'же'],
        });
        return {app, uid, auth, definitionId, answer, call, mistake, card, body};
    }

    it('stores one report per review, for its owner only, and changes nothing else', async () => {
        const {app, answer, call, mistake, card, body} = await setup();
        await answer('тебе', false, 1);
        const m = await mistake();
        expect(m).toMatchObject({prompt: PROMPT, shownTranslation: 'I told you.', expected: 'же', answer: 'тебе'});
        const before = await card();
        const other = await seedUser(db, {email: 'other@example.com'});
        expect(await call('submit_card_feedback', body(m.reviewId), other.auth)).toEqual({error: 'Error: Review not found'});
        expect((await call('submit_card_feedback', {...body(m.reviewId), meaningCorrect: false})).error).toContain('valid alternative');

        const first = await call('submit_card_feedback', body(m.reviewId));
        expect(first).toMatchObject({status: 'open', duplicate: false, schedulingChanged: false, recorded: {grammarCorrect: true, meaningCorrect: true, targetWordUsed: false}});
        const again = await call('submit_card_feedback', {...body(m.reviewId), explanation: 'changed'});
        expect(again).toMatchObject({feedbackId: first.feedbackId, duplicate: true, recorded: {explanation: body('').explanation}});
        expect(await db.collection('exercise_reports').find({}).toArray()).toMatchObject([{by: 'tutor', source: 'mcp', client: 'app session', shown: {answer: 'тебе', expected: 'же'}}]);
        expect(await card()).toEqual(before);
        const tools = (await app.inject({method: 'POST', url: '/mcp', headers: other.auth, payload: {jsonrpc: '2.0', id: 1, method: 'tools/list'}})).json().result.tools;
        expect(tools.find((t: {name: string}) => t.name === 'submit_card_feedback').inputSchema.required).toContain('reviewId');
    });

    it.each([undefined, 'dual-v1'])('approval takes the wrong grade back without crediting the target word (%s)', async (model) => {
        const {app, auth, definitionId, answer, call, mistake, card, body} = await setup(model);
        await answer('же', true, 6);
        const good = (await card())!;
        await answer('тебе', false, 1);
        expect((await card())!.stability).toBeLessThan(good.stability);
        const {reviewId} = await mistake();
        const {feedbackId} = await call('submit_card_feedback', body(reviewId));
        expect(await approveFeedback(db, new ObjectId(feedbackId))).toEqual({gradingVoided: true, card: 'recalculated', alternatives: ['тебе', 'вам'], promptsChanged: 1});

        const fixed = (await card())!;
        expect(fixed.stability).toBeCloseTo(good.stability, 5);
        expect(fixed).toMatchObject({reps: 1, lapses: 0, last_review: good.last_review});
        expect(await db.collection('srs_reviews').findOne({_id: new ObjectId(reviewId)})).toMatchObject({event: 'invalid', correct: null, committed: false, correction: {original: {correct: false, committed: true}}});
        expect(await mistake()).toBeUndefined();
        const cached = await db.collection('ai_exercises').findOne({definitionId, kind: 'cloze'});
        expect(cached!.exercise.translation).toBe('But I told you already! (emphatic particle)');
        // to samo pytanie: odpowiedź "też pasuje", bez pytania AI
        const check = await app.inject({method: 'POST', url: '/v2/check', headers: auth, payload: {definitionId: String(definitionId), answer: 'Тебе', expected: 'же', prompt: PROMPT, translation: 'I told you.'}});
        expect(check.json()).toMatchObject({correct: false, alternative: true, cached: true, targetHit: false});
        await expect(approveFeedback(db, new ObjectId(feedbackId))).rejects.toThrow('already approved');
    });

    it('the only answer taken back leaves the word untested; a card its history cannot explain keeps its schedule', async () => {
        const {answer, call, mistake, card, body, uid} = await setup();
        await answer('тебе', false, 1);
        const one = await call('submit_card_feedback', body((await mistake()).reviewId));
        expect((await approveFeedback(db, new ObjectId(one.feedbackId))).card).toBe('recalculated');
        expect(await card()).toMatchObject({state: 0, reps: 0, stability: 0});

        await answer('тебе', false, 0);
        await db.collection('srs_cards').updateOne({userId: uid}, {$set: {stability: 50}});
        const two = await call('submit_card_feedback', body((await mistake()).reviewId));
        expect(await approveFeedback(db, new ObjectId(two.feedbackId))).toMatchObject({gradingVoided: true, card: 'diverged'});
        expect((await card())!.stability).toBe(50);
    });

    it('an ungrammatical answer to an ambiguous card stays wrong, and a rejected report changes nothing', async () => {
        const {answer, call, mistake, card, body} = await setup();
        await answer('тебя', false, 1);
        const before = await card();
        const {reviewId} = await mistake();
        const {feedbackId} = await call('submit_card_feedback', {...body(reviewId), verdict: 'ambiguous', grammarCorrect: false});
        expect(await approveFeedback(db, new ObjectId(feedbackId))).toMatchObject({gradingVoided: false, card: 'not-needed', alternatives: ['тебе', 'вам']});
        expect(await card()).toEqual(before);

        await answer('вам', false, 0);
        const next = await call('submit_card_feedback', body((await mistake()).reviewId));
        await rejectFeedback(db, new ObjectId(next.feedbackId));
        await expect(approveFeedback(db, new ObjectId(next.feedbackId))).rejects.toThrow('already rejected');
        expect((await mistake()).answer).toBe('вам');
    });
});

describe('video worker routes', () => {
    it('requires the worker key and answers 404 when the queue is empty', async () => {
        const app = await testApp();
        expect((await app.inject({method: 'GET', url: '/video/to-generate'})).statusCode).toBe(401);
        const res = await app.inject({method: 'GET', url: '/video/to-generate', headers: {authorization: 'Bearer video-test-key'}});
        expect(res.statusCode).toBe(404);
    });

    it('hands out a pending job once and marks it processing', async () => {
        const app = await testApp();
        const {insertedId} = await db.collection('generated_videos').insertOne({
            segments: [{audioUrl: 'a', imageUrl: 'i', text: 't'}], segmentsSha1: 'abc', url: '', status: 'pending', userId: new ObjectId(),
        });
        const res = await app.inject({method: 'GET', url: '/video/to-generate', headers: {authorization: 'Bearer video-test-key'}});
        expect(res.json()).toEqual({id: insertedId.toHexString(), segments: [{audioUrl: 'a', imageUrl: 'i', text: 't'}]});
        expect((await db.collection('generated_videos').findOne({_id: insertedId}))!.status).toBe('processing');
    });
});

it('removed v1 routes are gone', async () => {
    const app = await testApp();
    const {auth} = await seedUser(db);
    for (const url of ['/words', '/knowledge/es', '/course/es', '/sessions', '/videos']) {
        expect((await app.inject({method: 'GET', url, headers: auth})).statusCode).toBe(404);
    }
    expect(WORDS.length).toBe(5);
});


describe('case duplicates', () => {
    // Jedna niemiecka lista dla wszystkich testów (wordList trzyma ją 10 minut w pamięci).
    // "Es" opisane jako rzeczownik to typowy błąd gpt-4o — i tak jest tym samym słowem co "es".
    const DE = [
        {word: 'es', rank: 1, pos: ['personal pronoun']},
        {word: 'Es', rank: 2, pos: ['noun']},
        {word: 'sie', rank: 3, pos: ['pronoun']},
        {word: 'Sie', rank: 4, pos: ['pronoun']},
        {word: 'essen', rank: 5, pos: ['verb']},
        {word: 'Essen', rank: 6, pos: ['noun']},
        {word: 'und', rank: 7, pos: ['conjunction']},
    ];
    // polska lista: inne języki bez zmian (oba "tak" z listy, jak dotąd)
    const PL = [{word: 'tak', rank: 1, pos: ['particle']}, {word: 'Tak', rank: 2, pos: ['particle']}, {word: 'dom', rank: 3, pos: ['noun']}];

    let de: Map<string, ObjectId>;
    let pl: Map<string, ObjectId>;
    const seed = async (lang: string, words: typeof DE) => {
        await db.collection('words').insertMany(words.map((w) => ({word: w.word, lang, rank: w.rank})));
        const ids = new Map<string, ObjectId>();
        for (const w of words) {
            const {insertedId} = await db.collection('definitions').insertOne({
                word: w.word, lang, style: 'wordup', rank: w.rank, translation: {en: `${w.word} (en)`}, definition: {en: `meaning of ${w.word}`},
                examples: w.pos.map((part_of_speech) => ({part_of_speech, image_prompt: '', [lang]: `${w.word} hier.`, en: `${w.word} here.`})),
            });
            ids.set(w.word, insertedId);
        }
        return ids;
    };
    beforeEach(async () => {
        de = await seed('de', DE);
        pl = await seed('pl', PL);
    });

    const learner = (lang: string) => seedUser(db, {defaultLanguageToLearn: lang, learningLanguages: [lang], newPerDay: 20});
    const card = (userId: ObjectId, lang: string, ids: Map<string, ObjectId>, word: string, extra: Record<string, unknown> = {}) => ({
        userId, definitionId: ids.get(word)!, lang, word, rank: (lang === 'de' ? DE : PL).find((w) => w.word === word)?.rank ?? 0,
        state: 2, stability: 3, difficulty: 5, scheduled_days: 3, learning_steps: 0, reps: 2, lapses: 0,
        last_review: new Date(Date.now() - 86_400_000), due: new Date(Date.now() + 30 * 86_400_000), createdAt: new Date(Date.now() - 86_400_000), updatedAt: new Date(),
        ...extra,
    });
    const queue = (userId: ObjectId, lang: string, ...words: string[]) => db.collection('user_queue').insertMany(words.map((word, i) => ({
        userId, lang, word, source: 'manual', status: 'pending', addedAt: new Date(Date.now() - 60_000 + i),
    })));
    const session = async (auth: object, query = '') => {
        const res = await (await testApp()).inject({method: 'GET', url: `/v2/session?limit=20${query}`, headers: auth as Record<string, string>});
        expect(res.statusCode).toBe(200);
        return res.json().items.filter((i: {kind: string}) => i.kind === 'new').map((i: {definition: {word: string}}) => i.definition.word).sort() as string[];
    };
    const sorted = (...words: string[]) => [...words].sort();

    it('both spellings new in one session: only the more frequent one, sie/Sie and essen/Essen both', async () => {
        const {auth} = await learner('de');
        expect(await session(auth)).toEqual(sorted('es', 'sie', 'Sie', 'essen', 'Essen', 'und'));
    });

    it('es already a card: no Es', async () => {
        const {id, auth} = await learner('de');
        await db.collection('srs_cards').insertOne(card(id, 'de', de, 'es'));
        expect(await session(auth)).toEqual(sorted('sie', 'Sie', 'essen', 'Essen', 'und'));
    });

    it('es only in the queue on the device (exclude): no Es; excluded ids of other languages do not count', async () => {
        const {auth} = await learner('de');
        expect(await session(auth, `&exclude=${de.get('es')}`)).toEqual(sorted('sie', 'Sie', 'essen', 'Essen', 'und'));
        // polskie "tak" w kolejce nie blokuje niczego po niemiecku
        const {insertedId} = await db.collection('definitions').insertOne({word: 'Es', lang: 'pl', style: 'wordup', rank: 9, translation: {}, definition: {}, examples: [{part_of_speech: 'pronoun'}]});
        expect(await session(auth, `&exclude=${insertedId}`)).toEqual(sorted('es', 'sie', 'Sie', 'essen', 'Essen', 'und'));
    });

    it('from user_queue: Es is not served after es, Sie after sie and Essen after essen are', async () => {
        const {id, auth} = await learner('de');
        await db.collection('srs_cards').insertMany([card(id, 'de', de, 'es'), card(id, 'de', de, 'sie'), card(id, 'de', de, 'essen')]);
        await queue(id, 'de', 'Es', 'Sie', 'Essen');
        expect(await session(auth)).toEqual(sorted('Sie', 'Essen', 'und'));
    });

    it('a queued Es comes first and the model does not add es; queued essen does not block Essen', async () => {
        const {id, auth} = await learner('de');
        await queue(id, 'de', 'Es', 'essen');
        expect(await session(auth)).toEqual(sorted('Es', 'sie', 'Sie', 'essen', 'Essen', 'und'));
    });

    it('another language is unaffected', async () => {
        const fresh = await learner('pl');
        expect(await session(fresh.auth)).toEqual(sorted('tak', 'Tak', 'dom'));
        // jak dotąd: z kolejki nie wchodzi słowo, które małymi literami już jest kartą
        await resetDb();
        pl = await seed('pl', PL);
        const {id, auth} = await learner('pl');
        await db.collection('srs_cards').insertOne(card(id, 'pl', pl, 'dom'));
        await queue(id, 'pl', 'Dom');
        expect(await session(auth)).toEqual(sorted('tak', 'Tak'));
    });

    describe('merge-case-duplicate-cards script', () => {
        const review = (userId: ObjectId, ids: Map<string, ObjectId>, word: string, lang = 'de', extra: Record<string, unknown> = {}) => ({
            userId, definitionId: ids.get(word)!, lang, word, mode: 'recognize', event: 'answer', correct: true, hintLevel: 0, reviewedAt: new Date(), ...extra,
        });
        // uczeń z Es (lepsza karta) i es, plus pary, które mają zostać, plus inny uczeń i inny język
        const scenario = async () => {
            const a = new ObjectId(), b = new ObjectId();
            await db.collection('srs_cards').insertMany([
                card(a, 'de', de, 'Es', {stability: 20, reps: 6}),
                card(a, 'de', de, 'es', {state: 1, stability: 1, reps: 1}),
                card(a, 'de', de, 'sie'), card(a, 'de', de, 'Sie'),
                card(a, 'de', de, 'essen'), card(a, 'de', de, 'Essen'),
                card(b, 'de', de, 'sie'), card(b, 'de', de, 'und'),
                card(a, 'pl', pl, 'tak'), card(a, 'pl', pl, 'Tak'),
            ]);
            await db.collection('srs_reviews').insertMany([
                review(a, de, 'es'), review(a, de, 'es', 'de', {mergedFrom: {definitionId: de.get('ES') ?? new ObjectId(), word: 'ES'}}),
                review(a, de, 'Es'), review(a, de, 'sie'), review(a, pl, 'tak', 'pl'), review(b, de, 'sie'),
            ]);
            return {a, b};
        };
        const snapshot = async () => Promise.all(['srs_cards', 'srs_reviews', 'srs_cards_archive', 'definitions', 'words', 'user_queue', 'ai_exercises', 'word_notes']
            .map((c) => db.collection(c).find().sort({_id: 1}).toArray()));
        // przerwanie: wskazana operacja na wskazanej kolekcji rzuca wyjątek
        const interrupted = (collection: string, method: string): Db => new Proxy(db, {
            get: (target, prop) => prop !== 'collection' ? Reflect.get(target, prop) : (name: string) => {
                const coll = target.collection(name);
                return name !== collection ? coll : new Proxy(coll, {
                    get: (c, p) => p === method ? () => Promise.reject(new Error('interrupted')) : Reflect.get(c, p).bind?.(c) ?? Reflect.get(c, p),
                });
            },
        });
        const expectMerged = async (a: ObjectId) => {
            const de_ = await db.collection('srs_cards').find({userId: a, lang: 'de'}).toArray();
            expect(de_.map((c) => c.word).sort()).toEqual(sorted('Es', 'sie', 'Sie', 'essen', 'Essen'));
            // lepsza karta bez zmian, mimo że to forma wielką literą
            expect(de_.find((c) => c.word === 'Es')).toMatchObject({definitionId: de.get('Es'), stability: 20, reps: 6});
            const moved = await db.collection('srs_reviews').find({userId: a, definitionId: de.get('Es')}).toArray();
            expect(moved).toHaveLength(3);
            expect(moved.filter((r) => r.mergedFrom).map((r) => r.mergedFrom.word).sort()).toEqual(['ES', 'es']);
            expect(moved.every((r) => r.word === 'Es')).toBe(true);
            expect(await db.collection('srs_reviews').countDocuments({definitionId: de.get('es')})).toBe(0);
            const archived = await db.collection('srs_cards_archive').find().toArray();
            expect(archived).toHaveLength(1);
            expect(archived[0]).toMatchObject({word: 'es', userId: a, definitionId: de.get('es'), stability: 1, mergedIntoDefinitionId: de.get('Es')});
            expect(archived[0].mergedInto).toEqual(de_.find((c) => c.word === 'Es')!._id);
            expect(archived[0].archivedAt).toBeInstanceOf(Date);
        };

        it('dry run lists the merges and writes nothing', async () => {
            const {a} = await scenario();
            const before = await snapshot();
            const backup = vi.fn();
            const summary = await mergeCaseDuplicateCards(db, {apply: false, backup});
            expect(summary.merges).toEqual([expect.objectContaining({userId: String(a), keep: 'Es', merge: 'es'})]);
            expect(backup).not.toHaveBeenCalled();
            expect(await snapshot()).toEqual(before);
        });

        it('--apply keeps the better card, moves reviews, archives the original; a second run changes nothing', async () => {
            const {a, b} = await scenario();
            const otherBefore = await db.collection('srs_cards').find({$or: [{userId: b}, {lang: 'pl'}]}).sort({_id: 1}).toArray();
            const defsBefore = await db.collection('definitions').find().sort({_id: 1}).toArray();
            const backup = vi.fn();
            const summary = await mergeCaseDuplicateCards(db, {apply: true, backup});
            expect(summary).toMatchObject({archived: 1, movedReviews: 2, deleted: 1});
            expect(backup).toHaveBeenCalledTimes(1);
            const saved = backup.mock.calls[0][0];
            expect(saved.cards.map((c: {word: string}) => c.word).sort()).toEqual(['Es', 'es']);
            expect(saved.reviews).toHaveLength(2);
            await expectMerged(a);
            expect(await db.collection('srs_cards').find({$or: [{userId: b}, {lang: 'pl'}]}).sort({_id: 1}).toArray()).toEqual(otherBefore);
            expect(await db.collection('definitions').find().sort({_id: 1}).toArray()).toEqual(defsBefore);

            const after = await snapshot();
            const again = await mergeCaseDuplicateCards(db, {apply: true, backup});
            expect(again.merges).toEqual([]);
            expect(backup).toHaveBeenCalledTimes(1);
            expect(await snapshot()).toEqual(after);
        });

        it.each([
            ['after the backup, before archiving', 'srs_cards_archive', 'replaceOne'],
            ['after archiving, before moving reviews', 'srs_reviews', 'updateMany'],
            ['after moving reviews, before deleting the card', 'srs_cards', 'deleteOne'],
        ])('an interruption %s loses nothing and a rerun finishes the job', async (_when, collection, method) => {
            const {a} = await scenario();
            await expect(mergeCaseDuplicateCards(interrupted(collection, method), {apply: true, backup: () => {}})).rejects.toThrow('interrupted');
            expect(await db.collection('srs_cards').countDocuments({userId: a, word: 'es'})).toBe(1); // karta znika dopiero na końcu
            await mergeCaseDuplicateCards(db, {apply: true, backup: () => {}});
            await expectMerged(a);
        });

        it('keeps both cards for real noun pairs (ehe/Ehe, paar/Paar, all/All, nichts/Nichts), merges es/Es', async () => {
            const extra = await seed('de', [
                {word: 'ehe', rank: 100, pos: ['conjunction']}, {word: 'Ehe', rank: 101, pos: ['noun']},
                {word: 'paar', rank: 102, pos: ['indefinite pronoun']}, {word: 'Paar', rank: 103, pos: ['noun']},
                {word: 'all', rank: 104, pos: ['pronoun']}, {word: 'All', rank: 105, pos: ['noun']},
                {word: 'nichts', rank: 106, pos: ['pronoun']}, {word: 'Nichts', rank: 107, pos: ['noun']},
            ]);
            const ids = new Map([...de, ...extra]);
            const {id} = await learner('de');
            await db.collection('srs_cards').insertMany([
                card(id, 'de', ids, 'es'), card(id, 'de', ids, 'Es'),
                card(id, 'de', ids, 'ehe', {rank: 100}), card(id, 'de', ids, 'Ehe', {rank: 101}),
                card(id, 'de', ids, 'paar', {rank: 102}), card(id, 'de', ids, 'Paar', {rank: 103}),
                card(id, 'de', ids, 'all', {rank: 104}), card(id, 'de', ids, 'All', {rank: 105}),
                card(id, 'de', ids, 'nichts', {rank: 106}), card(id, 'de', ids, 'Nichts', {rank: 107}),
            ]);
            const summary = await mergeCaseDuplicateCards(db, {apply: true, backup: () => {}});
            expect(summary.merges.map((m) => [m.keep, m.merge])).toEqual([['es', 'Es']]);
            const words = (await db.collection('srs_cards').find({userId: id, lang: 'de'}).toArray()).map((c) => c.word).sort();
            expect(words).toEqual(sorted('es', 'ehe', 'Ehe', 'paar', 'Paar', 'all', 'All', 'nichts', 'Nichts'));
        });

        it('a review landing between moving reviews and deleting the card is moved by the repeat', async () => {
            const {a} = await scenario();
            const late = review(a, de, 'es');
            let injected = false;
            const racing: Db = new Proxy(db, {
                get: (target, prop) => prop !== 'collection' ? Reflect.get(target, prop) : (name: string) => {
                    const coll = target.collection(name);
                    if (name !== 'srs_cards') return coll;
                    return new Proxy(coll, {
                        get: (c, p) => {
                            if (p === 'deleteOne') return async (filter: Parameters<typeof coll.deleteOne>[0]) => {
                                if (!injected) {
                                    injected = true;
                                    await db.collection('srs_reviews').insertOne(late);
                                }
                                return coll.deleteOne(filter);
                            };
                            const v = Reflect.get(c, p);
                            return typeof v === 'function' ? v.bind(c) : v;
                        },
                    });
                },
            });
            const summary = await mergeCaseDuplicateCards(racing, {apply: true, backup: () => {}});
            expect(summary.movedReviews).toBe(3);
            expect(await db.collection('srs_reviews').countDocuments({userId: a, definitionId: de.get('es')})).toBe(0);
            expect(await db.collection('srs_reviews').countDocuments({userId: a, definitionId: de.get('Es')})).toBe(4);
        });

        it('a rerun moves a review stranded by a crash between deleting the card and repeating the move', async () => {
            const {a} = await scenario();
            const late = review(a, de, 'es');
            let injected = false, moves = 0;
            const crash: Db = new Proxy(db, {
                get: (target, prop) => prop !== 'collection' ? Reflect.get(target, prop) : (name: string) => {
                    const coll = target.collection(name);
                    if (name === 'srs_reviews') {
                        return new Proxy(coll, {
                            get: (c, p) => {
                                if (p === 'updateMany') return async (...args: Parameters<typeof coll.updateMany>) => {
                                    if (++moves > 1) throw new Error('interrupted');
                                    return coll.updateMany(...args);
                                };
                                const v = Reflect.get(c, p);
                                return typeof v === 'function' ? v.bind(c) : v;
                            },
                        });
                    }
                    if (name !== 'srs_cards') return coll;
                    return new Proxy(coll, {
                        get: (c, p) => {
                            if (p === 'deleteOne') return async (filter: Parameters<typeof coll.deleteOne>[0]) => {
                                if (!injected) {
                                    injected = true;
                                    await db.collection('srs_reviews').insertOne(late);
                                }
                                return coll.deleteOne(filter);
                            };
                            const v = Reflect.get(c, p);
                            return typeof v === 'function' ? v.bind(c) : v;
                        },
                    });
                },
            });
            await expect(mergeCaseDuplicateCards(crash, {apply: true, backup: () => {}})).rejects.toThrow('interrupted');
            expect(await db.collection('srs_cards').countDocuments({userId: a, word: 'es'})).toBe(0);
            expect(await db.collection('srs_reviews').countDocuments({userId: a, definitionId: de.get('es')})).toBe(1); // odpowiedź utknęła

            const summary = await mergeCaseDuplicateCards(db, {apply: true, backup: () => {}});
            expect(summary.movedReviews).toBe(1);
            expect(await db.collection('srs_reviews').countDocuments({userId: a, definitionId: de.get('es')})).toBe(0);
            expect(await db.collection('srs_reviews').countDocuments({userId: a, definitionId: de.get('Es'), word: 'Es'})).toBe(4);
        });

        it('leaves reviews alone when an archived card is live again', async () => {
            const {a} = await scenario();
            await mergeCaseDuplicateCards(db, {apply: true, backup: () => {}});
            const archived = await db.collection('srs_cards_archive').findOne({word: 'es'});
            // ta sama karta znów żyje (np. przywrócona), ale bez definicji — skrypt nie może jej tknąć
            await db.collection('srs_cards').insertOne({...card(a, 'de', de, 'es'), _id: archived!._id, definitionId: new ObjectId()});
            const orphan = review(a, de, 'es');
            await db.collection('srs_reviews').insertOne(orphan);
            await mergeCaseDuplicateCards(db, {apply: true, backup: () => {}});
            expect(await db.collection('srs_reviews').countDocuments({userId: a, definitionId: de.get('es')})).toBe(1);
        });

        it('does not sweep reviews of a new live card created for the archived definition', async () => {
            const {a} = await scenario();
            await mergeCaseDuplicateCards(db, {apply: true, backup: () => {}});
            const liveId = new ObjectId();
            await db.collection('srs_cards').insertOne({
                ...card(a, 'de', de, 'es'), _id: liveId, word: 'Es', stability: 5, reps: 2,
            });
            const liveReview = await db.collection('srs_reviews').insertOne(review(a, de, 'es', 'de', {word: 'Es'}));
            const backup = vi.fn();
            const summary = await mergeCaseDuplicateCards(db, {apply: true, backup});
            expect(summary.movedReviews).toBe(0);
            expect(backup).not.toHaveBeenCalled();
            expect(await db.collection('srs_cards').findOne({_id: liveId})).toMatchObject({word: 'Es', definitionId: de.get('es')});
            expect(await db.collection('srs_reviews').findOne({_id: liveReview.insertedId}))
                .toMatchObject({definitionId: de.get('es'), word: 'Es'});
        });

        it('follows a chain of merges to the live card and backs up the swept reviews', async () => {
            const {a} = await scenario();
            await mergeCaseDuplicateCards(db, {apply: true, backup: () => {}}); // es → Es
            const upper = await seed('de', [{word: 'ES', rank: 0, pos: ['noun']}]);
            await db.collection('srs_cards').insertOne({
                ...card(a, 'de', upper, 'ES'), state: 2, stability: 30, reps: 8, rank: 0,
            });
            await mergeCaseDuplicateCards(db, {apply: true, backup: () => {}}); // Es → ES
            const orphan = await db.collection('srs_reviews').insertOne(review(a, de, 'es'));

            const backup = vi.fn();
            const summary = await mergeCaseDuplicateCards(db, {apply: true, backup});
            expect(summary.movedReviews).toBe(1);
            expect(backup).toHaveBeenCalledTimes(1);
            const saved = backup.mock.calls[0][0];
            expect(saved.reviews.map((r: {_id: ObjectId}) => String(r._id))).toContain(String(orphan.insertedId));
            expect(await db.collection('srs_reviews').findOne({_id: orphan.insertedId})).toMatchObject({
                definitionId: upper.get('ES'), word: 'ES', mergedFrom: {definitionId: de.get('es'), word: 'es'},
            });
        });

        it('dry run does not sweep leftover reviews', async () => {
            const {a} = await scenario();
            await mergeCaseDuplicateCards(db, {apply: true, backup: () => {}});
            const orphan = await db.collection('srs_reviews').insertOne(review(a, de, 'es'));
            const before = await snapshot();
            const backup = vi.fn();
            const summary = await mergeCaseDuplicateCards(db, {apply: false, backup});
            expect(summary.movedReviews).toBe(0);
            expect(backup).not.toHaveBeenCalled();
            expect(await snapshot()).toEqual(before);
            expect(await db.collection('srs_reviews').findOne({_id: orphan.insertedId})).toMatchObject({definitionId: de.get('es')});
        });

        describe('notes', () => {
            beforeEach(() => ensureNoteIndexes(db));
            const addNote = async (userId: ObjectId, word: string, text: string) => {
                const at = new Date('2026-12-01');
                await db.collection('word_notes').insertOne({userId, definitionId: de.get(word)!, text, rev: `rev-${word}-0001`, createdAt: at, updatedAt: at});
            };
            const notesOf = async (userId: ObjectId) => Object.fromEntries((await db.collection('word_notes').find({userId}).toArray())
                .map((n) => [[...de].find(([, id]) => id.equals(n.definitionId))![0], n.text]));
            const run = (on: Db = db, backup = vi.fn()) => mergeCaseDuplicateCards(on, {apply: true, backup});

            it('moves the note of the removed card, backs it up first, leaves other notes alone', async () => {
                const {a, b} = await scenario();
                await addNote(a, 'es', 'it, neuter');
                await addNote(a, 'sie', 'she');
                await addNote(b, 'es', 'note of b');
                const backup = vi.fn(async () => expect(await notesOf(a)).toEqual({es: 'it, neuter', sie: 'she'}));
                const summary = await mergeCaseDuplicateCards(db, {apply: true, backup});
                expect(summary).toMatchObject({movedNotes: 1, notesTooLong: []});
                expect((backup.mock.calls as unknown as [{notes: {text: string}[]}][])[0][0].notes.map((n) => n.text)).toEqual(['it, neuter']);
                expect(await notesOf(a)).toEqual({Es: 'it, neuter', sie: 'she'});
                expect(await notesOf(b)).toEqual({es: 'note of b'});
            });

            it('joins two notes into one with a new version', async () => {
                const {a} = await scenario();
                await addNote(a, 'es', 'lower');
                await addNote(a, 'Es', 'upper');
                const backup = vi.fn();
                await run(db, backup);
                expect(backup.mock.calls[0][0].notes).toHaveLength(2);
                expect(await notesOf(a)).toEqual({Es: 'upper\nlower'});
                expect((await db.collection('word_notes').findOne({userId: a}))!.rev).not.toBe('rev-Es-0001');
                const after = await snapshot();
                await run();
                expect(await snapshot()).toEqual(after);
            });

            it('two notes with the same text become one', async () => {
                const {a} = await scenario();
                await addNote(a, 'es', 'same');
                await addNote(a, 'Es', 'same');
                await run();
                expect(await notesOf(a)).toEqual({Es: 'same'});
            });

            it('two notes too long together: nothing is cut, the pair stays and is reported, also in a dry run', async () => {
                const {a} = await scenario();
                await addNote(a, 'es', 'l'.repeat(250));
                await addNote(a, 'Es', 'u'.repeat(250)); // z nową linią 501
                const before = await snapshot();
                for (const apply of [false, true]) {
                    const backup = vi.fn();
                    const summary = await mergeCaseDuplicateCards(db, {apply, backup});
                    expect(summary.notesTooLong).toEqual([{userId: String(a), keep: 'Es', merge: 'es', mergeDefinitionId: String(de.get('es')), length: 501}]);
                    expect(summary.merges).toEqual([]);
                    expect(backup).not.toHaveBeenCalled();
                    expect(await snapshot()).toEqual(before);
                }
                // uczeń skrócił notatkę → następne uruchomienie kończy
                await db.collection('word_notes').updateOne({userId: a, definitionId: de.get('es')}, {$set: {text: 'l'.repeat(249), rev: 'rev-es-0002'}});
                await run();
                expect(await notesOf(a)).toEqual({Es: `${'u'.repeat(250)}\n${'l'.repeat(249)}`});
                await expectMerged(a);
            });

            it.each([
                ['before the first note is written', 'word_notes', 'updateOne'],
                ['after joining, before removing the old note', 'word_notes', 'deleteOne'],
                ['after the note, before archiving', 'srs_cards_archive', 'replaceOne'],
                ['before deleting the card', 'srs_cards', 'deleteOne'],
            ])('an interruption %s neither loses nor doubles a note', async (_when, collection, method) => {
                const {a} = await scenario();
                await addNote(a, 'es', 'lower');
                await addNote(a, 'Es', 'upper');
                await expect(run(interrupted(collection, method))).rejects.toThrow('interrupted');
                const texts = Object.values(await notesOf(a)).join('\n');
                expect(texts).toContain('lower');
                expect(texts).toContain('upper');
                await run();
                expect(await notesOf(a)).toEqual({Es: 'upper\nlower'});
                await expectMerged(a);
            });

            it('after an interruption the other card may become the better one: the note is still not doubled', async () => {
                const {a} = await scenario();
                await addNote(a, 'es', 'lower');
                await addNote(a, 'Es', 'upper');
                await expect(run(interrupted('word_notes', 'deleteOne'))).rejects.toThrow('interrupted');
                await db.collection('srs_cards').updateOne({userId: a, word: 'es'}, {$set: {state: 2, stability: 90, reps: 30}});
                await run();
                expect(await notesOf(a)).toEqual({es: 'upper\nlower'});
            });

            it('an edit made while the script joins the notes is kept', async () => {
                const {a} = await scenario();
                await addNote(a, 'es', 'lower');
                await addNote(a, 'Es', 'upper');
                let edited = false;
                const racing: Db = new Proxy(db, {
                    get: (target, prop) => prop !== 'collection' ? Reflect.get(target, prop) : (name: string) => {
                        const coll = target.collection(name);
                        return name !== 'word_notes' ? coll : new Proxy(coll, {
                            get: (c, p) => {
                                if (p === 'updateOne' && !edited) return async (...args: Parameters<typeof coll.updateOne>) => {
                                    edited = true;
                                    await coll.updateOne({userId: a, definitionId: de.get('Es')}, {$set: {text: 'upper, edited', rev: 'rev-Es-0002'}});
                                    return coll.updateOne(...args);
                                };
                                const v = Reflect.get(c, p);
                                return typeof v === 'function' ? v.bind(c) : v;
                            },
                        });
                    },
                });
                await run(racing);
                expect(await notesOf(a)).toEqual({Es: 'upper, edited\nlower'});
            });

            it('a note that arrives for the removed card later (written offline) is moved by the next run', async () => {
                const {a} = await scenario();
                await run();
                await addNote(a, 'es', 'from the train');
                const backup = vi.fn();
                expect(await run(db, backup)).toMatchObject({movedNotes: 1, merges: []});
                expect(backup.mock.calls[0][0].notes.map((n: {text: string}) => n.text)).toEqual(['from the train']);
                expect(await notesOf(a)).toEqual({Es: 'from the train'});
            });

            it('a late note too long to join stays where it is and is reported every time, without new backups', async () => {
                const {a} = await scenario();
                await addNote(a, 'Es', 'u'.repeat(400));
                await run();
                await addNote(a, 'es', 'l'.repeat(400));
                const backup = vi.fn();
                expect((await run(db, backup)).notesTooLong).toMatchObject([{merge: 'es', length: 801}]);
                expect(backup).not.toHaveBeenCalled();
                expect(await notesOf(a)).toEqual({Es: 'u'.repeat(400), es: 'l'.repeat(400)});
            });

            it('if the duplicate note is edited or deleted between joining and removing, the stale text is rolled back', async () => {
                const raceBeforeDelete = (change: () => Promise<void>): Db => {
                    let raced = false;
                    return new Proxy(db, {
                        get: (target, prop) => prop !== 'collection' ? Reflect.get(target, prop) : (name: string) => {
                            const coll = target.collection(name);
                            return name !== 'word_notes' ? coll : new Proxy(coll, {
                                get: (c, p) => {
                                    if (p === 'deleteOne' && !raced) return async (...args: Parameters<typeof coll.deleteOne>) => {
                                        raced = true;
                                        await change();
                                        return coll.deleteOne(...args);
                                    };
                                    const v = Reflect.get(c, p);
                                    return typeof v === 'function' ? v.bind(c) : v;
                                },
                            });
                        },
                    });
                };

                // edycja notatki duplikatu w trakcie scalania: zostaje nowa treść, nie stara + nowa
                const {a} = await scenario();
                await addNote(a, 'es', 'old lower');
                await addNote(a, 'Es', 'upper');
                await run(raceBeforeDelete(async () => {
                    await db.collection('word_notes').updateOne({userId: a, definitionId: de.get('es')}, {$set: {text: 'new lower', rev: 'rev-es-0002'}});
                }));
                expect(await notesOf(a)).toEqual({Es: 'upper\nnew lower'});

                // usunięcie notatki duplikatu w trakcie scalania: usunięty tekst nie zostaje w połączonej
                await resetDb();
                de = await seed('de', DE);
                pl = await seed('pl', PL);
                await ensureNoteIndexes(db);
                const {a: a2} = await scenario();
                await addNote(a2, 'es', 'deleted lower');
                await addNote(a2, 'Es', 'upper');
                await run(raceBeforeDelete(async () => {
                    await db.collection('word_notes').deleteOne({userId: a2, definitionId: de.get('es')});
                }));
                expect(await notesOf(a2)).toEqual({Es: 'upper'});
            });

            it('after a crash before removing the duplicate note, an edit to it replaces the stale copy on rerun', async () => {
                const {a} = await scenario();
                await addNote(a, 'es', 'lower v1');
                await addNote(a, 'Es', 'upper');
                await expect(run(interrupted('word_notes', 'deleteOne'))).rejects.toThrow('interrupted');
                await db.collection('word_notes').updateOne({userId: a, definitionId: de.get('es')}, {$set: {text: 'lower v2', rev: 'rev-es-0002'}});
                await run();
                expect(await notesOf(a)).toEqual({Es: 'upper\nlower v2'});
                await expectMerged(a);
            });
        });

        describe('merge-case-duplicates script (applyPlan)', () => {
            beforeEach(() => ensureNoteIndexes(db));
            const addNote = async (userId: ObjectId, word: string, text: string) => {
                const at = new Date('2026-12-01');
                await db.collection('word_notes').insertOne({userId, definitionId: de.get(word)!, text, rev: `rev-${word}-0001`, createdAt: at, updatedAt: at});
            };
            const plan = [{forms: [{word: 'es'}, {word: 'Es'}], merge: true, canonical: 'es'}];

            it('backs up before writing, joins notes, keeps ObjectId on cards, and is safe to rerun after interruption', async () => {
                const a = new ObjectId(), b = new ObjectId();
                await db.collection('srs_cards').insertOne(card(b, 'de', de, 'Es'));
                await addNote(a, 'es', 'lower');
                await addNote(a, 'Es', 'upper');
                await expect(applyPlan(interrupted('word_notes', 'deleteOne'), 'de', plan, () => {})).rejects.toThrow('interrupted');

                const backup = vi.fn(async () => expect(await db.collection('definitions').countDocuments({lang: 'de', word: 'Es'})).toBe(1));
                const done = await applyPlan(db, 'de', plan, backup);
                expect(done).toMatchObject({groups: 1, notesTooLong: []});
                expect(backup).toHaveBeenCalledTimes(1);
                const note = await db.collection('word_notes').findOne({userId: a});
                expect(note).toMatchObject({definitionId: de.get('es'), text: 'lower\nupper'});
                const movedCard = await db.collection('srs_cards').findOne({userId: b});
                expect(movedCard?.definitionId).toBeInstanceOf(ObjectId);
                expect(movedCard?.definitionId).toEqual(de.get('es'));
                expect(await db.collection('definitions').countDocuments({lang: 'de', word: 'Es'})).toBe(0);
            });

            it('leaves the whole group alone without backup when two notes would exceed the limit', async () => {
                const a = new ObjectId();
                await addNote(a, 'es', 'l'.repeat(300));
                await addNote(a, 'Es', 'u'.repeat(300));
                const before = await snapshot();
                const backup = vi.fn();
                const done = await applyPlan(db, 'de', plan, backup);
                expect(done).toMatchObject({groups: 0, notesTooLong: [{word: 'es', userId: String(a), length: 601}]});
                expect(backup).not.toHaveBeenCalled();
                expect(await snapshot()).toEqual(before);
            });
        });
    });
});

describe('full frequency list', () => {
    beforeEach(async () => { await db.collection('frequency_lists').deleteMany({}); });

    it('ranks single words beyond the 50k list, ignores case, and never ranks phrases or noise', async () => {
        const rows = parseList(['the 900', "don 800", 'x1 700', 'sportswear 131', 'warm-ups 126', 'haus 50', 'de 40', 'typo 2'].join('\n'));
        expect(await saveFullList(db, 'en', rows)).toMatchObject({words: 6});
        const ranks = await fullRanks(db, 'en', ['sportswear', 'Warm-ups', 'Haus', 'de él', 'typo', 'missing', "don’t"]);
        expect(Object.fromEntries(ranks)).toEqual({sportswear: 3, 'Warm-ups': 4, Haus: 5, "don’t": 2});
        expect((await fullRanks(db, 'de', ['Haus'])).size).toBe(0); // każdy język ma swoją listę
        await saveFullList(db, 'en', rows); // ponowny import niczego nie dubluje
        expect((await fullRanks(db, 'en', ['sportswear'])).get('sportswear')).toBe(3);
    });

    it('gives a new card its real rank instead of the placeholder, and keeps a rank that is already real', async () => {
        await saveFullList(db, 'en', parseList('the 900\nsportswear 131'));
        await db.collection('definitions').insertMany([{lang: 'en', style: 'wordup', word: 'sportswear', rank: 100_000}, {lang: 'en', style: 'wordup', word: 'the', rank: 7}]);
        await rankDefinition(db, 'en', 'sportswear');
        await rankDefinition(db, 'en', 'the');
        expect((await db.collection('definitions').findOne({word: 'sportswear'}))?.rank).toBe(2);
        expect((await db.collection('definitions').findOne({word: 'the'}))?.rank).toBe(7);
    });

    it('shows the rank in song vocabulary, and nothing for a word that is in no list', async () => {
        await saveFullList(db, 'en', parseList('the 900\nsportswear 131'));
        const item = {meaning: 'x', lineIndex: 0};
        const out = await attachWordRanks(db, 'en', [{...item, word: 'sportswear'}, {...item, word: 'zzyzx'}] as never);
        expect(out.map((v) => v.rank)).toEqual([2, null]);
    });
});

it('looks up global ranks for both related groups and leaves unlisted phrases unranked', async () => {
    const {auth} = await seedUser(db);
    const definitionId = defs.get('perro')!;
    await db.collection('word_related').insertOne({
        definitionId, nativeLang:'en', meaning:'dog; meaning of perro',
        similar:[{word:'agua'}, {word:'otra cosa'}, {word:'chucho'}], opposite:[{word:'casa'}],
    });
    await saveFullList(db, LANG, parseList('de 900\nla 800\nchucho 20'));
    const res = await (await testApp()).inject({method:'GET', url:'/v2/words/' + definitionId + '/related', headers:auth});
    expect(res.json().similar.map((w:{rank?:number}) => w.rank)).toEqual([4,undefined,3]); // zwrot bez rangi, rzadkie słowo z pełnej listy
    expect(res.json().opposite[0].rank).toBe(2);
});

it('replays old reviews on opt-in and records both predictions before the answer', async () => {
    const app = await testApp();
    const {id, auth} = await seedUser(db);
    const definitionId = defs.get('casa')!;
    const answer = (mode: string, commit = true) => app.inject({method:'POST', url:'/v2/review', headers:auth,
        payload:{definitionId:String(definitionId), mode, correct:true, rating:3, timeTakenMs:2000, commit}});
    expect((await answer('recognize')).statusCode).toBe(200);
    const cards = db.collection('srs_cards');
    expect((await cards.findOne({userId:id}))?.dual).toBeUndefined();
    await db.collection('users').updateOne({_id:id}, {$set:{memoryModel:'dual-v1'}});
    expect((await answer('produce')).statusCode).toBe(200);
    const card = await cards.findOne({userId:id});
    expect(card?.dual.passive.reps).toBe(2);
    expect(card?.dual.active.reps).toBe(1);
    expect(card?.due).toEqual(card?.dual.active.due);
    const saved = await db.collection('srs_reviews').findOne({userId:id, mode:'produce'});
    expect(saved?.forecast).toEqual({model:'dual-v1', passive:expect.any(Number), active:null});
    const log = (await app.inject({url:'/v2/stats/log', headers:auth})).json();
    expect(log.rows[1][log.columns.indexOf('Da')]).toBeCloseTo(card?.difficulty, 3);
    // powtórka sprzed włączenia modelu: obie pamięci odtworzone z historii, z zaznaczeniem, od kiedy są zapisane
    expect(log.skillChanges[0].passive[1]).toBeGreaterThan(0);
    expect(log.skillChanges[0].active[1]).toBeNull();
    expect(log.skillsSavedFrom).toBe(log.rows[1][0]);
    expect(log.skillChanges[1].active).toEqual([null,card?.dual.active.stability,null,card?.dual.active.difficulty]);
    expect(log.skillChanges[1].passive[0]).toBeGreaterThan(0);
    expect(log.skillChanges[1].passive[3]).toBe(card?.dual.passive.difficulty);
    expect((await answer('chunk',false)).statusCode).toBe(200);
    expect(await cards.findOne({userId:id})).toEqual(card);
    expect((await db.collection('srs_reviews').findOne({userId:id, mode:'chunk'}))?.forecast.active).toBeGreaterThan(0);
});

it('refreshes only the opted-in benchmark and never mutates the schedule', async () => {
    const {refreshBenchmarks} = await import('../src/v2/calibration');
    const {id} = await seedUser(db,{memoryModel:'dual-v1'});
    const definitionId = defs.get('perro')!;
    await db.collection('srs_reviews').insertMany(Array.from({length:11},(_,i)=>({
        userId:id,definitionId,lang:LANG,mode:i%2?'chunk':'recognize',event:'answer',
        committed:true,correct:true,rating:3,reviewedAt:new Date(i*86400000),
    })));
    await refreshBenchmarks(db);
    const first = await db.collection('srs_benchmarks').findOne({_id:id});
    expect(first?.report.current.n).toEqual([8,1,1]);
    await refreshBenchmarks(db);
    expect(await db.collection('srs_benchmarks').findOne({_id:id})).toEqual(first);
    expect(await db.collection('srs_cards').countDocuments({userId:id})).toBe(0);
});
