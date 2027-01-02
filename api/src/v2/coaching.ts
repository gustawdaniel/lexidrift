import {z} from 'zod';
import {ObjectId, type Db} from 'mongodb';
import {skillsOf, useAt, recallAt} from './skills';
import {DEFAULT_ACTIVE_GOAL, type CardDoc} from './srs';
import {tokens} from './writing';

const lang = z.enum(['en','de','es','pl','ru']);
const context = z.strictObject({lang, offset: z.number().int().nonnegative().optional()});
const batch = z.strictObject({
    lang, eventId: z.string().regex(/^[a-zA-Z0-9_-]{8,32}$/),
    observations: z.array(z.strictObject({
        definitionId: z.string().regex(/^[a-f0-9]{24}$/),
        mode: z.enum(['recognize','produce','chunk','cloze','write']),
        answer: z.string().trim().min(1).max(300),
        outcome: z.enum(['correct','grammar','lexical']),
        assisted: z.boolean(),
    })).min(1).max(30),
});
export const coachingTools = [
    {name:'get_lesson_context', description:'Page through the learner’s cards in frequency order. Use familiar words for the lesson and target gaps between passive and active recall. Null means untested.', inputSchema:z.toJSONSchema(context)},
    {name:'submit_observations', description:'Record demonstrated words only, once per response. Reuse eventId on retries. Supply the actual answer or inflected token, mark hints as assisted. Grammar means correct meaning with a form error. Omit unused, uncertain or merely suggested words.', inputSchema:z.toJSONSchema(batch)},
];

export async function lesson(db: Db, uid: ObjectId, args: unknown) {
    const {lang, offset = 0} = context.parse(args);
    const {cards, skills} = await skillsOf(db, uid);
    const user = await db.collection('users').findOne({_id:uid}, {projection:{language:1, explainVia:1, activeGoalByLang:1}});
    const own = cards.filter(c => c.lang === lang).sort((a,b) => a.rank - b.rank);
    const now = Date.now();
    const words = own.slice(offset, offset + 200).map(c => {
        const s = skills.get(String(c.definitionId));
        return {definitionId:c.definitionId, word:c.word, rank:c.rank, due:c.due, stability:c.stability,
            passive:s ? recallAt(s.passive, now) : null, active:s ? useAt(s, now) : null};
    });
    return {lang, nativeLanguage:user?.language ?? 'en', via:user?.explainVia?.[lang] ?? user?.language ?? 'en', activeGoal:user?.activeGoalByLang?.[lang] ?? DEFAULT_ACTIVE_GOAL,
        total:own.length, nextOffset:offset + words.length < own.length ? offset + words.length : null, words};
}

export async function submit(db: Db, uid: ObjectId, args: unknown) {
    const {lang, eventId, observations} = batch.parse(args);
    const ids = observations.map(o => new ObjectId(o.definitionId));
    const cards = await db.collection<CardDoc>('srs_cards').find({userId:uid, lang, definitionId:{ $in: ids }}).toArray();
    const byId = new Map(cards.map(c => [String(c.definitionId), c]));
    if (byId.size !== ids.length) throw Error('Expected distinct cards belonging to this learner and language');
    const {recordObservation} = await import('./routes');
    const results = [];
    for (const o of observations) {
        const c = byId.get(o.definitionId)!;
        const correct = o.outcome !== 'lexical';
        const clean = o.outcome === 'correct' && !o.assisted;
        const text = o.answer.replace(/\[[^\]]*\]/g,' ');
        const direct = o.mode === 'recognize' || (lang === 'de'
            ? (text.normalize('NFC').match(/\p{L}+/gu) ?? []).some(word => word === c.word)
            : tokens(text).includes(c.word.toLowerCase()));
        const result = await recordObservation(uid, {
            definitionId:o.definitionId, mode:o.mode, answer:o.answer, expected:o.mode === 'recognize' ? undefined : c.word,
            correct, assisted:o.assisted, grammar:o.outcome === 'grammar',
            commit:clean && direct && +c.due <= Date.now(), clientEventId:'mcp:' + eventId + ':' + o.definitionId,
        });
        results.push({definitionId:o.definitionId, committed:result.committed});
    }
    return results;
}
