import {ObjectId, type Db} from 'mongodb';
import {z} from 'zod';
import {withAddress} from './address';
import type {ContrastLesson} from './ai';
import {pairKey} from './contrast';

const ms = z.number().int().nonnegative().safe();
export const choice = z.object({
    runId: z.string().uuid(), exerciseId: z.string().regex(/^[a-f0-9]{24}$/),
    words: z.tuple([z.string().min(1).max(40),z.string().min(1).max(40)]),
    index: z.number().int().min(0).max(19), step: z.number().int().min(0).max(4),
    picked: z.number().int().min(0).max(1).nullable(),
    rule: z.enum(['initial','hidden','opened','after-error']),
    shownAt: z.string().datetime(), answeredAt: z.string().datetime(),
    timeTakenMs: ms, wallTimeMs: ms, pausedMs: ms, pauseCount: ms,
}).refine(p => Date.parse(p.answeredAt) - Date.parse(p.shownAt) === p.wallTimeMs &&
    p.timeTakenMs + p.pausedMs === p.wallTimeMs);

export async function saveChoice(db: Db, userId: ObjectId, body: unknown) {
    const p = choice.parse(body);
    const exerciseId = new ObjectId(p.exerciseId);
    const doc = await db.collection('ai_exercises').findOne({_id: exerciseId, kind:'contrast', pair:pairKey(...p.words), userId:null});
    const exercise = doc?.exercise as ContrastLesson | undefined;
    const item = exercise?.items[p.index];
    const expected = p.words.find(w => w.toLowerCase() === item?.answer.toLowerCase());
    if (!doc || !exercise || !item || !expected || p.words[0] === p.words[1])
        throw Object.assign(new Error('Unknown contrast item'), {statusCode:400});
    const answer = p.picked === null ? null : p.words[p.picked];
    const at = new Date();
    const answeredAt = new Date(p.answeredAt);
    const key = {userId, runId:p.runId, index:p.index};
    // Przy ponowieniu po utracie sieci zawsze obowiązuje pierwszy wybór.
    await db.collection('contrast_answers').updateOne(key, {$setOnInsert:{
        ...p, exerciseId, lang:doc.lang, nativeLang:doc.nativeLang, pair:doc.pair, round:doc.round ?? 0,
        total:exercise.items.length, ruleText:exercise.rule, prompt:item.gapped,
        translation:withAddress(doc.lang,doc.nativeLang,{...item,sentence:item.gapped}),
        answer, expected, correct:answer === null ? null : answer === expected,
        shownAt:new Date(p.shownAt), answeredAt, at,
    }}, {upsert:true});
    return {ok:true};
}
