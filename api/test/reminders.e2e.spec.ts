import {afterAll, beforeEach, describe, expect, it, vi} from 'vitest';
import type {Db} from 'mongodb';

// wysyłka push bez sieci: zapamiętujemy, co poszło; endpoint "…/gone" udaje wygasłą subskrypcję
const sent: {endpoint: string; payload: {title: string; body: string}}[] = [];
vi.mock('web-push', () => ({
    default: {
        setVapidDetails: () => undefined,
        sendNotification: async (sub: {endpoint: string}, payload: string) => {
            if (sub.endpoint.endsWith('/gone')) throw Object.assign(new Error('gone'), {statusCode: 410});
            sent.push({endpoint: sub.endpoint, payload: JSON.parse(payload)});
            return {statusCode: 201};
        },
    },
}));

import {closeDb} from '../src/db';
import {localParts, reminderMessage, runReminders, shouldRemind} from '../src/v2/reminders';
import {LANG, resetDb, seedUser, seedWordsAndDefinitions, testApp} from './helpers';

let db: Db;
const sub = (endpoint: string) => ({endpoint, keys: {p256dh: 'BPk', auth: 'auth'}});

beforeEach(async () => {
    db = await resetDb();
    await db.collection('push_subscriptions').deleteMany({});
    sent.length = 0;
});

afterAll(async () => {
    await (await testApp()).close();
    await closeDb();
});

describe('reminder rules', () => {
    // 2026-12-06 20:30 UTC = 21:30 w CET (tz -60)
    const at = new Date('2026-12-06T20:30:00Z');

    it('fires once per local day, inside a 2-hour window after the chosen time', () => {
        const r = {enabled: true, time: '21:30', tz: -60};
        expect(localParts(at, -60)).toEqual({day: '2026-12-06', minutes: 21 * 60 + 30});
        expect(shouldRemind(at, r)).toBe(true);
        expect(shouldRemind(new Date('2026-12-06T20:29:00Z'), r)).toBe(false);
        expect(shouldRemind(new Date('2026-12-06T22:31:00Z'), r)).toBe(false);
        expect(shouldRemind(at, {...r, lastDay: '2026-12-06'})).toBe(false);
        expect(shouldRemind(at, {...r, enabled: false})).toBe(false);
        expect(shouldRemind(at, {...r, time: '25:00'})).toBe(false);
    });

    it('says how much is due, and stays silent when the day is done', () => {
        expect(reminderMessage({due: 12, newLeft: 0, answeredToday: 0})!.body).toMatch(/12 words are due — about 2 min/);
        expect(reminderMessage({due: 0, newLeft: 5, answeredToday: 0})!.body).toMatch(/5 new words/);
        expect(reminderMessage({due: 0, newLeft: 5, answeredToday: 30})).toBeNull();
        expect(reminderMessage({due: 0, newLeft: 0, answeredToday: 0})).toBeNull();
    });
});

describe('push endpoints and the reminder run', () => {
    it('subscribe enables the reminder, unsubscribe disables it', async () => {
        const app = await testApp();
        const {auth} = await seedUser(db);
        expect((await app.inject({method: 'GET', url: '/v2/push/key', headers: auth})).json().publicKey).toMatch(/^B/);

        const ep = 'https://fcm.googleapis.com/fcm/send/test-a';
        const on = await app.inject({method: 'POST', url: '/v2/push/subscribe', headers: auth, payload: {subscription: sub(ep), time: '21:00', tz: -60}});
        expect(on.statusCode).toBe(200);
        expect(on.json().reminder).toMatchObject({enabled: true, time: '21:00', available: true});
        expect(await db.collection('push_subscriptions').countDocuments()).toBe(1);

        // SSRF protection: arbitrary non-Web-Push host is rejected
        expect((await app.inject({method: 'POST', url: '/v2/push/subscribe', headers: auth, payload: {subscription: sub('https://push.example/a'), time: '21:00', tz: -60}})).statusCode).toBe(400);
        expect((await app.inject({method: 'POST', url: '/v2/push/subscribe', headers: auth, payload: {subscription: sub(ep), time: '7pm', tz: -60}})).statusCode).toBe(400);

        const off = await app.inject({method: 'POST', url: '/v2/push/unsubscribe', headers: auth, payload: {endpoint: ep}});
        expect(off.json().reminder.enabled).toBe(false);
        expect(await db.collection('push_subscriptions').countDocuments()).toBe(0);
    });

    it('sends once to every device when words are due, and drops expired subscriptions', async () => {
        const defs = await seedWordsAndDefinitions(db);
        const {id} = await seedUser(db, {reminder: {enabled: true, time: '21:30', tz: -60}});
        const now = new Date('2026-12-06T20:40:00Z');
        await db.collection('srs_cards').insertOne({
            userId: id, definitionId: defs.get('casa')!, lang: LANG, word: 'casa', rank: 2, due: new Date('2026-12-06T22:00:00Z'),
            stability: 2, difficulty: 5, scheduled_days: 1, learning_steps: 0, reps: 2, lapses: 0, state: 2,
            last_review: new Date('2026-12-05T20:00:00Z'), createdAt: new Date('2026-12-01T10:00:00Z'), updatedAt: now,
        });
        await db.collection('push_subscriptions').insertMany([
            {userId: id, ...sub('https://push.example/phone'), createdAt: now, updatedAt: now},
            {userId: id, ...sub('https://push.example/gone'), createdAt: now, updatedAt: now},
        ]);

        expect(await runReminders(db, now)).toBe(1);
        expect(sent).toHaveLength(1);
        expect(sent[0].payload.body).toMatch(/1 word is due/);
        expect(await db.collection('push_subscriptions').countDocuments({userId: id})).toBe(1);

        // ta sama noc — już nie
        expect(await runReminders(db, new Date('2026-12-06T20:55:00Z'))).toBe(0);
    });

    it('does not notify someone who has nothing left today', async () => {
        await seedWordsAndDefinitions(db);
        const {id} = await seedUser(db, {newPerDay: 0, reminder: {enabled: true, time: '21:30', tz: -60}});
        const now = new Date('2026-12-06T20:40:00Z');
        await db.collection('push_subscriptions').insertOne({userId: id, ...sub('https://push.example/phone'), createdAt: now, updatedAt: now});
        expect(await runReminders(db, now)).toBe(0);
        expect(sent).toHaveLength(0);
    });
});
