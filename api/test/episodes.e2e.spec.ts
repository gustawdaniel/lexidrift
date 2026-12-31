import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {ObjectId, type Db} from 'mongodb';
import {config} from '../src/config';
import {EPISODES_PER_DAY, scheduleDailyEpisodes, type EpisodeDoc} from '../src/v2/episodes';
import {resetDb, seedUser, testApp} from './helpers';

vi.mock('google-auth-library', () => ({OAuth2Client: class {}}));

let db: Db;
beforeEach(async () => {
    db = await resetDb();
    config.OPENAI_API_KEY = 'test';
});
afterEach(() => vi.unstubAllGlobals());

const ready = (userId: ObjectId, extra: Partial<EpisodeDoc> = {}): EpisodeDoc => ({
    userId, lang: 'es', nativeLang: 'en', status: 'ready', step: '', error: null, attempts: 1, title: 'La casa', source: {name: 'S', title: 'T', url: 'https://a.example'}, level: 1500,
    sentences: [{text: 'La casa es vieja.', translation: 'The house is old.'}], words: ['La', 'casa', 'es', 'vieja.'].map((text, i) => ({text, start: i, end: i + 1, sentence: 0})),
    questions: [{question: '¿Cómo es la casa?', expected: 'SECRETO vieja'}, {question: '¿Por qué?', expected: 'SECRETO tiempo'}],
    lookups: {}, durationSec: 4, audioUrl: 'https://s3/x.mp3', s3Key: null, result: null, createdAt: new Date(), updatedAt: new Date(), ...extra,
});
const insert = async (doc: EpisodeDoc) => (await db.collection<EpisodeDoc>('episodes').insertOne(doc)).insertedId.toHexString();
const ai = (reply: object) => {
    const calls = vi.fn(async () => new Response(JSON.stringify({choices: [{message: {content: JSON.stringify(reply)}}]})));
    vi.stubGlobal('fetch', calls);
    return calls;
};

it('one episode per language at a time, only for languages being learned, with a daily limit', async () => {
    const app = await testApp();
    const {id, auth} = await seedUser(db);
    const post = (lang: string) => app.inject({method: 'POST', url: '/v2/episodes', headers: auth, payload: {lang}});
    const first = await post('es');
    expect(first.json()).toMatchObject({lang: 'es', status: 'pending'});
    expect((await post('es')).json().id).toBe(first.json().id);
    expect((await post('de')).statusCode).toBe(422);
    await db.collection('episodes').deleteMany({});
    for (let i = 0; i < EPISODES_PER_DAY; i++) await insert(ready(id));
    expect((await post('es')).statusCode).toBe(429);
});

it('expected answers stay hidden until the learner answers, and the first attempt counts', async () => {
    const app = await testApp();
    const {id, auth} = await seedUser(db);
    const url = `/v2/episodes/${await insert(ready(id))}`;
    expect((await app.inject({url, headers: auth})).body).not.toContain('SECRETO');
    const calls = ai({grades: [{points: 2, feedback: 'Yes'}, {points: 2, feedback: 'model was too kind'}]});
    const send = (answers: string[]) => app.inject({method: 'POST', url: `${url}/answers`, headers: auth, payload: {answers}});
    expect((await send(['one'])).statusCode).toBe(400);
    const res = (await send(['It is old', ''])).json();
    expect(res.result.score).toBe(50); // pusta odpowiedź nie dostaje punktów, cokolwiek powie model
    expect(res.result.answers[1]).toMatchObject({points: 0, expected: 'SECRETO tiempo'});
    expect((await send(['x', 'y'])).json().result.score).toBe(50);
    expect(calls).toHaveBeenCalledTimes(1);
    expect((await app.inject({url: '/v2/episodes', headers: auth})).json().episodes[0].score).toBe(50);
});

it('a broken grade is an error, not a score', async () => {
    const app = await testApp();
    const {id, auth} = await seedUser(db);
    const url = `/v2/episodes/${await insert(ready(id))}`;
    ai({grades: [{points: 7}]});
    expect((await app.inject({method: 'POST', url: `${url}/answers`, headers: auth, payload: {answers: ['a', 'b']}})).statusCode).toBe(502);
    expect((await app.inject({url, headers: auth})).json().result).toBeNull();
});

it('a tapped word is translated once and can be added to learning', async () => {
    const app = await testApp();
    const {id, auth} = await seedUser(db);
    const url = `/v2/episodes/${await insert(ready(id))}/word`;
    const calls = ai({lemma: 'viejo', translation: 'old'});
    const tap = (payload: object) => app.inject({method: 'POST', url, headers: auth, payload});
    expect((await tap({index: 3})).json()).toEqual({lemma: 'viejo', translation: 'old'});
    expect(await db.collection('user_queue').countDocuments({})).toBe(0);
    expect((await tap({index: 3, learn: true})).json().queued).toBe(true);
    expect(calls).toHaveBeenCalledTimes(1);
    expect(await db.collection('user_queue').findOne({})).toMatchObject({word: 'viejo', lang: 'es', source: 'episode', contextSentence: 'La casa es vieja.', status: 'pending'});
    expect((await tap({index: 99})).statusCode).toBe(404);
});

it('nobody reads, answers or deletes another account\'s episode', async () => {
    const app = await testApp();
    const {auth} = await seedUser(db);
    const url = `/v2/episodes/${await insert(ready(new ObjectId()))}`;
    expect((await app.inject({url, headers: auth})).statusCode).toBe(404);
    expect((await app.inject({method: 'DELETE', url, headers: auth})).statusCode).toBe(404);
    expect((await app.inject({method: 'POST', url: `${url}/answers`, headers: auth, payload: {answers: ['a', 'b']}})).statusCode).toBe(404);
    expect((await app.inject({url})).statusCode).toBe(401);
});

it('the daily episode takes the language that waited longest and never piles up', async () => {
    const now = new Date('2026-12-31T12:00:00Z');
    const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000);
    const {id} = await seedUser(db, {learningLanguages: ['es', 'de']});
    expect(await scheduleDailyEpisodes(db, now)).toBe(0); // nie używa odcinków
    const done = {score: 80, answers: [], finishedAt: daysAgo(1)};
    await insert(ready(id, {lang: 'es', createdAt: daysAgo(1), result: done}));
    await insert(ready(id, {lang: 'de', createdAt: daysAgo(2), result: done}));
    expect(await scheduleDailyEpisodes(db, now)).toBe(1);
    expect(await db.collection('episodes').findOne({status: 'pending'})).toMatchObject({lang: 'de'});
    expect(await scheduleDailyEpisodes(db, now)).toBe(0);
});
