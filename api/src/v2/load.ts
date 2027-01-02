// Dzienny limit powtórek (wszystkie języki razem). Zaległości po przerwie rozkładają się na kolejne dni zamiast spaść naraz.
import type {Db, ObjectId} from 'mongodb';
import {State} from './srs';

export const DEFAULT_MAX_REVIEWS = 60;

export interface ReviewLoad {
    waiting: number;   // wszystkie zaległe w tych językach (z dzisiejszymi)
    left: number;      // ile z nich zostało na dziś w ramach limitu
    postponed: number; // reszta: przejdzie na kolejne dni
}

export async function reviewLoad(db: Db, uid: ObjectId, p: {langs: string[]; dayStart: Date; dayEnd: Date; max?: number; extra?: number}): Promise<ReviewLoad> {
    const [waiting, done] = await Promise.all([
        db.collection('srs_cards').countDocuments({userId: uid, lang: {$in: p.langs}, due: {$lt: p.dayEnd}}),
        // powtórka = zapisana odpowiedź na słowo znane już wcześniej; nowe słowa i własne teksty nie zużywają tego limitu
        db.collection('srs_reviews').distinct('definitionId', {userId: uid, reviewedAt: {$gte: p.dayStart}, committed: true, stateBefore: {$ne: State.New}, mode: {$ne: 'write'}}),
    ]);
    const left = Math.min(waiting, Math.max(0, (p.max ?? DEFAULT_MAX_REVIEWS) + (p.extra ?? 0) - done.length));
    return {waiting, left, postponed: waiting - left};
}
