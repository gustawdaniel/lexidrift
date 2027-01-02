// Wieczorne przypomnienie (Web Push): raz dziennie o wybranej godzinie, tylko gdy jest coś do zrobienia.
// Subskrypcje w `push_subscriptions`, ustawienia w `users.reminder`. Bez kluczy VAPID wszystko jest wyłączone.
import webpush from 'web-push';
import {ObjectId, type Db} from 'mongodb';
import {config} from '../config';
import {Sentry} from '../sentry';
import {DEFAULT_MAX_REVIEWS, reviewLoad} from './load';
import {reviewLimit, type StudyPlan} from './studyPlan';

export interface Reminder {
    enabled: boolean;
    time: string; // "HH:MM" czasu lokalnego
    tz: number; // jak Date.getTimezoneOffset() (CET zimą = -60)
    lastDay?: string; // lokalny dzień ostatniego wysłania (YYYY-MM-DD)
}

export interface PushSubscriptionDoc {
    userId: ObjectId;
    endpoint: string;
    keys: {p256dh: string; auth: string};
    createdAt: Date;
    updatedAt: Date;
}

// okno wysyłki: od wybranej godziny przez 2 h (gdy serwer akurat się restartował, przypomnienie i tak dojdzie)
const WINDOW_MIN = 120;
// szacunek czasu powtórki jednej karty
const SECONDS_PER_CARD = 8;

export const pushConfigured = () => Boolean(config.VAPID_PUBLIC_KEY && config.VAPID_PRIVATE_KEY);

export function localParts(now: Date, tz: number): {day: string; minutes: number} {
    const local = new Date(now.getTime() - tz * 60_000);
    return {day: local.toISOString().slice(0, 10), minutes: local.getUTCHours() * 60 + local.getUTCMinutes()};
}

export function parseTime(time: string): number | null {
    const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
    return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

export function shouldRemind(now: Date, reminder: Reminder): boolean {
    if (!reminder.enabled) return false;
    const at = parseTime(reminder.time);
    if (at === null) return false;
    const {day, minutes} = localParts(now, reminder.tz);
    if (reminder.lastDay === day) return false;
    return minutes >= at && minutes < at + WINDOW_MIN;
}

export function reminderMessage(p: {due: number; newLeft: number; answeredToday: number}): {title: string; body: string} | null {
    if (p.due > 0) {
        const minutes = Math.max(1, Math.ceil((p.due * SECONDS_PER_CARD) / 60));
        return {
            title: p.answeredToday ? 'A few reviews left today' : 'Reviews before bed',
            body: `${p.due} ${p.due === 1 ? 'word is' : 'words are'} due — about ${minutes} min. Reviewing before sleep helps them stick.`,
        };
    }
    if (p.newLeft > 0 && p.answeredToday === 0) {
        return {title: 'No session today yet', body: `${p.newLeft} new ${p.newLeft === 1 ? 'word is' : 'words are'} waiting. Five minutes keeps the streak.`};
    }
    return null; // wszystko zrobione — nie przeszkadzamy
}

interface UserForReminder {
    _id: ObjectId;
    reminder?: Reminder;
    learningLanguages?: string[];
    defaultLanguageToLearn?: string;
    newPerDay?: number;
    maxReviewsPerDay?: number;
    studyPlan?: StudyPlan | null;
}

function startOfLocalDay(now: Date, tz: number): Date {
    const DAY = 86_400_000;
    const local = now.getTime() - tz * 60_000;
    return new Date(Math.floor(local / DAY) * DAY + tz * 60_000);
}

export async function reminderCounts(db: Db, user: UserForReminder, now: Date, tz: number) {
    const langs = user.learningLanguages?.length ? user.learningLanguages : [user.defaultLanguageToLearn ?? 'es'];
    const dayStart = startOfLocalDay(now, tz);
    const dayEnd = new Date(dayStart.getTime() + 86_400_000);
    const cards = db.collection('srs_cards');
    const max = await reviewLimit(db, user, user.maxReviewsPerDay ?? DEFAULT_MAX_REVIEWS, dayStart);
    const [load, introduced, answeredToday] = await Promise.all([
        reviewLoad(db, user._id, {langs, dayStart, dayEnd, max}),
        cards.countDocuments({userId: user._id, lang: {$in: langs}, createdAt: {$gte: dayStart}}),
        db.collection('srs_reviews').countDocuments({userId: user._id, reviewedAt: {$gte: dayStart}, correct: {$in: [true, false]}}),
    ]);
    const newLeft = Math.max(0, (user.newPerDay ?? 10) * langs.length - introduced);
    return {due: load.left, newLeft, answeredToday};
}

// wysyłka do wszystkich urządzeń użytkownika; martwe subskrypcje (404/410) usuwamy
export async function sendToUser(db: Db, userId: ObjectId, payload: {title: string; body: string; url?: string; tag?: string}): Promise<number> {
    if (!pushConfigured()) return 0;
    webpush.setVapidDetails(config.VAPID_SUBJECT, config.VAPID_PUBLIC_KEY, config.VAPID_PRIVATE_KEY);
    const subs = db.collection<PushSubscriptionDoc>('push_subscriptions');
    let sent = 0;
    for (const sub of await subs.find({userId}).toArray()) {
        try {
            await webpush.sendNotification({endpoint: sub.endpoint, keys: sub.keys}, JSON.stringify({url: '/', ...payload}), {TTL: 4 * 3600});
            sent++;
        } catch (error) {
            const status = (error as {statusCode?: number}).statusCode;
            if (status === 404 || status === 410) await subs.deleteOne({_id: sub._id});
            else console.warn('push failed', status ?? (error as Error).message);
        }
    }
    return sent;
}

export async function runReminders(db: Db, now = new Date()): Promise<number> {
    const users = db.collection<UserForReminder>('users');
    let sent = 0;
    for (const user of await users.find({'reminder.enabled': true}).toArray()) {
        const reminder = user.reminder!;
        if (!shouldRemind(now, reminder)) continue;
        const {day} = localParts(now, reminder.tz);
        // najpierw zapis dnia: nawet przy błędzie wysyłki nie spamujemy co minutę
        await users.updateOne({_id: user._id}, {$set: {'reminder.lastDay': day}});
        const message = reminderMessage(await reminderCounts(db, user, now, reminder.tz));
        if (message) sent += await sendToUser(db, user._id, {...message, tag: 'ld-reminder'});
    }
    return sent;
}

export function startReminderLoop(getDb: () => Promise<Db>): void {
    if (!pushConfigured() || config.NODE_ENV === 'test') return;
    let running = false;
    setInterval(async () => {
        if (running) return;
        running = true;
        try {
            await runReminders(await getDb());
        } catch (error) {
            console.error('reminders', error);
            Sentry.captureException(error);
        } finally {
            running = false;
        }
    }, 60_000).unref();
}
