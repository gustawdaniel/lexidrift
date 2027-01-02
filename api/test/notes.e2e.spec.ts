import {afterAll, beforeEach, describe, expect, it} from 'vitest';
import {ObjectId, type Db} from 'mongodb';
import {closeDb} from '../src/db';
import {LANG, resetDb, seedUser, seedWordsAndDefinitions, testApp} from './helpers';

let db: Db;
let defs: Map<string, ObjectId>;
let me: Awaited<ReturnType<typeof seedUser>>;
let other: Awaited<ReturnType<typeof seedUser>>;

beforeEach(async () => {
    db = await resetDb();
    defs = await seedWordsAndDefinitions(db);
    me = await seedUser(db);
    other = await seedUser(db, {email: 'other@example.com'});
});

afterAll(async () => {
    await (await testApp()).close();
    await closeDb();
});

type Method = 'GET' | 'PUT' | 'DELETE' | 'POST';
async function call(user: typeof me | null, method: Method, url: string, payload?: object) {
    return (await testApp()).inject({method, url, headers: user?.auth ?? {}, ...(payload ? {payload} : {})});
}
const path = (word: string, what = 'note') => `/v2/words/${defs.get(word)!.toHexString()}/${what}`;

describe('word note', () => {
    it('is written, read, changed and deleted; HTML stays plain text', async () => {
        expect((await call(me, 'GET', path('casa'))).json()).toEqual({note: null});
        const text = '<b>casa</b> & "caza"\nsecond line';
        expect((await call(me, 'PUT', path('casa'), {text: `  ${text}  `, rev: 'rev-0001', base: null})).json()).toEqual({note: {text, rev: 'rev-0001'}});
        expect((await call(me, 'GET', path('casa'))).json()).toEqual({note: {text, rev: 'rev-0001'}});
        expect((await call(me, 'PUT', path('casa'), {text: 'new', rev: 'rev-0002', base: 'rev-0001'})).statusCode).toBe(200);
        expect((await call(me, 'DELETE', `${path('casa')}?base=rev-0002`)).json()).toEqual({note: null});
        expect((await call(me, 'DELETE', `${path('casa')}?base=rev-0002`)).statusCode).toBe(200);
        expect(await db.collection('word_notes').countDocuments()).toBe(0);
    });

    it('belongs to one user: another one neither sees, changes nor deletes it', async () => {
        await call(me, 'PUT', path('casa'), {text: 'mine', rev: 'rev-mine', base: null});
        expect((await call(other, 'GET', path('casa'))).json()).toEqual({note: null});
        await call(other, 'DELETE', path('casa'));
        expect((await call(other, 'PUT', path('casa'), {text: 'theirs', rev: 'rev-their', base: null})).statusCode).toBe(200);
        expect((await call(me, 'GET', path('casa'))).json().note.text).toBe('mine');
        const items = (await call(other, 'GET', '/v2/session?limit=20')).json().items as {definition: {word: string}; note: unknown}[];
        expect(JSON.stringify(items)).not.toContain('mine');
        const sync = await call(other, 'POST', '/v2/session/sync', {ids: [defs.get('casa')!.toHexString()]});
        expect(sync.json().notes).toEqual({[defs.get('casa')!.toHexString()]: {text: 'theirs', rev: 'rev-their'}});
    });

    it('refuses empty, too long and malformed input, unknown words and no login', async () => {
        const put = async (body: object, url = path('casa')) => (await call(me, 'PUT', url, {rev: 'rev-0001', ...body})).statusCode;
        expect(await put({text: '   '})).toBe(400);
        expect(await put({text: 'x'.repeat(501)})).toBe(400);
        expect(await put({text: {$ne: 1}})).toBe(400);
        expect(await put({text: 'x'.repeat(500)})).toBe(200);
        expect(await put({text: 'x'}, '/v2/words/nope/note')).toBe(400);
        expect(await put({text: 'x'}, `/v2/words/${new ObjectId().toHexString()}/note`)).toBe(404);
        for (const method of ['GET', 'PUT', 'DELETE'] as const) expect((await call(null, method, path('casa'))).statusCode).toBe(401);
        expect((await call(null, 'GET', path('casa', 'mistakes'))).statusCode).toBe(401);
    });

    it('a retry changes nothing; an old edit does not overwrite a newer note', async () => {
        const first = {text: 'one', rev: 'rev-0001', base: null};
        const both = await Promise.all([call(me, 'PUT', path('casa'), first), call(me, 'PUT', path('casa'), first)]);
        expect(both.map((r) => r.statusCode)).toEqual([200, 200]);
        await call(me, 'PUT', path('casa'), {text: 'two', rev: 'rev-0002', base: 'rev-0001'});

        const late = await call(me, 'PUT', path('casa'), {text: 'offline', rev: 'rev-0003', base: 'rev-0001'});
        expect(late.statusCode).toBe(409);
        expect(late.json().note).toEqual({text: 'two', rev: 'rev-0002'});
        expect((await call(me, 'DELETE', `${path('casa')}?base=rev-0001`)).statusCode).toBe(409);
        expect((await call(me, 'GET', path('casa'))).json().note.text).toBe('two');
    });

    it('an edit of a note deleted elsewhere is kept', async () => {
        const res = await call(me, 'PUT', path('casa'), {text: 'edited', rev: 'rev-0002', base: 'rev-gone'});
        expect(res.json()).toEqual({note: {text: 'edited', rev: 'rev-0002'}});
    });

    it('travels with the session, the drill and the queue sync', async () => {
        for (const word of WORDS_IN_SESSION) await call(me, 'PUT', path(word), {text: `note ${word}`, rev: `rev-${word}-1`, base: null});
        const session = (await call(me, 'GET', '/v2/session?limit=20')).json().items as {definition: {word: string}; note: {text: string}}[];
        expect(session.length).toBeGreaterThan(0);
        for (const i of session) expect(i.note.text).toBe(`note ${i.definition.word}`);

        await call(me, 'POST', '/v2/review', {definitionId: defs.get('perro')!.toHexString(), mode: 'recognize', correct: false, answer: 'cat', commit: false});
        const drill = (await call(me, 'GET', '/v2/practice')).json().items;
        expect(drill).toMatchObject([{definition: {word: 'perro'}, note: {text: 'note perro'}}]);
        const id = defs.get('agua')!.toHexString();
        expect((await call(me, 'POST', '/v2/session/sync', {ids: [id]})).json().notes).toEqual({[id]: {text: 'note agua', rev: 'rev-agua-1'}});
    });

    it('the queue sync brings entries corrected lately, and only those', async () => {
        const [casa, agua, perro] = ['casa', 'agua', 'perro'].map((w) => defs.get(w)!);
        await db.collection('definition_revisions').insertMany([
            {definitionId: casa, status: 'fixed', at: new Date()}, {definitionId: agua, status: 'disputed', at: new Date()},
            {definitionId: perro, status: 'fixed', at: new Date(Date.now() - 5 * 86_400_000)},
        ]);
        const res = await call(me, 'POST', '/v2/session/sync', {ids: [casa, agua, perro].map((x) => x.toHexString()).concat('odd-id')});
        expect(res.json().definitions.map((d: {word: string}) => d.word)).toEqual(['casa']);
    });
});

const WORDS_IN_SESSION = ['que', 'casa', 'perro', 'agua', 'libro'];

describe('past mistakes', () => {
    it('lists only my wrong typed answers to this word, newest first, with a total', async () => {
        const row = (user: ObjectId, word: string, answer: string | null, minutes: number, extra = {}) => ({
            userId: user, definitionId: defs.get(word)!, lang: LANG, word, mode: 'produce', event: 'answer', correct: false, answer, expected: word,
            reviewedAt: new Date(Date.UTC(2026, 11, 1, 12, minutes)), ...extra,
        });
        await db.collection('srs_reviews').insertMany([
            ...[1, 2, 3, 4, 5, 6].map((n) => row(me.id, 'casa', `caza${n}`, n)),
            row(me.id, 'casa', 'casa', 10, {correct: true}),
            row(me.id, 'casa', '', 11), row(me.id, 'casa', null, 12), row(me.id, 'casa', '  ', 13),
            row(me.id, 'casa', 'broken', 14, {event: 'invalid'}),
            row(me.id, 'perro', 'pero', 15), row(other.id, 'casa', 'secret', 16),
        ]);
        const res = (await call(me, 'GET', path('casa', 'mistakes'))).json();
        expect(res.total).toBe(6);
        expect(res.mistakes.map((m: {answer: string}) => m.answer)).toEqual(['caza6', 'caza5', 'caza4', 'caza3', 'caza2']);
        expect(res.mistakes[0]).toEqual({answer: 'caza6', expected: 'casa', mode: 'produce', at: '2026-12-01T12:06:00.000Z'});
        expect((await call(me, 'GET', `${path('casa', 'mistakes')}?limit=2`)).json().mistakes).toHaveLength(2);
        expect((await call(me, 'GET', `${path('casa', 'mistakes')}?limit=999`)).statusCode).toBe(400);
        expect((await call(other, 'GET', path('casa', 'mistakes'))).json()).toMatchObject({total: 1, mistakes: [{answer: 'secret'}]});
    });

    it('an answer sent to /v2/review shows up as typed', async () => {
        await call(me, 'POST', '/v2/review', {definitionId: defs.get('casa')!.toHexString(), mode: 'produce', correct: false, answer: 'Caza ', expected: 'casa'});
        expect((await call(me, 'GET', path('casa', 'mistakes'))).json()).toMatchObject({total: 1, mistakes: [{answer: 'Caza ', expected: 'casa'}]});
    });
});

describe('memory of a word over time', () => {
    it('gives my scheduled reviews oldest first and counts every answer', async () => {
        const row = (user: ObjectId, day: number, extra = {}) => ({
            userId: user, definitionId: defs.get('libro')!, lang: LANG, word: 'libro', mode: 'produce', event: 'answer', correct: true, committed: true,
            stabilityAfter: day, reviewedAt: new Date(Date.UTC(2026, 11, day)), ...extra,
        });
        await db.collection('srs_reviews').insertMany([
            row(me.id, 9), row(me.id, 3), row(me.id, 5, {correct: false}),
            row(me.id, 6, {committed: false}), row(me.id, 7, {event: 'invalid', correct: null}), row(other.id, 8),
        ]);
        expect((await call(me, 'GET', path('libro', 'memory'))).json()).toEqual({
            points: [[3, true], [5, false], [9, true]].map(([day, ok]) => ({at: `2026-12-0${day}T00:00:00.000Z`, ok, days: day, skill: 'active', memory: {shared: [day, null]}})),
            answers: 4, correct: 3,
        });
    });

    it('the preview shows what the save will do and saves nothing; understanding and using stay apart', async () => {
        await db.collection('users').updateOne({_id: me.id}, {$set: {memoryModel: 'dual-v1'}});
        const id = defs.get('libro')!;
        const answer = (mode: string, correct: boolean, commit = true) => ({definitionId: id.toHexString(), mode, correct, answer: 'x', expected: 'libro', timeTakenMs: 3000, commit});
        expect((await call(me, 'POST', '/v2/review', answer('produce', true))).statusCode).toBe(200);
        await db.collection('srs_cards').updateOne({userId: me.id, definitionId: id}, {$set: {due: new Date()}});
        const state = async () => JSON.stringify([await db.collection('srs_cards').find({userId: me.id}).toArray(), await db.collection('srs_reviews').countDocuments({})]);
        const untouched = await state();
        const preview = (await call(me, 'POST', '/v2/review/preview', answer('recognize', false))).json();
        expect(await state()).toBe(untouched);
        expect(preview).toMatchObject({committed: true, rating: 1, skill: 'passive'});
        expect(preview.before.memory.active).toHaveLength(2);

        await call(me, 'POST', '/v2/review', answer('recognize', false));
        const card = (await db.collection('srs_cards').findOne({userId: me.id, definitionId: id}))!;
        for (const skill of ['passive', 'active']) {
            expect(preview.after.memory[skill][0]).toBeCloseTo(card.dual[skill].stability, 2);
            expect(preview.after.memory[skill][1]).toBeCloseTo(card.dual[skill].difficulty, 2);
        }
        expect(Math.abs(Date.parse(preview.after.due) - card.due.getTime())).toBeLessThan(86_400_000);
        const last = (await call(me, 'GET', path('libro', 'memory'))).json().points.at(-1);
        expect(last).toMatchObject({ok: false, skill: 'passive'});
        expect(last.memory.passive[0]).toBeCloseTo(card.dual.passive.stability, 2);
        expect(last.memory.active[0]).toBeCloseTo(card.dual.active.stability, 2);

        const practice = (await call(me, 'POST', '/v2/review/preview', answer('recognize', true, false))).json();
        expect(practice).toMatchObject({committed: false, after: null});
    });
});
