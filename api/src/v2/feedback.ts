// Uwagi zewnętrznego tutora (MCP submit_card_feedback) do karty albo oceny. Samo zgłoszenie niczego nie zmienia:
// czeka w exercise_reports (status "open") na decyzję właściciela (scripts/card-feedback.ts).
// Zatwierdzenie unieważnia błędną ocenę, ale nigdy nie zalicza słowa, którego uczeń nie użył.
import {z} from 'zod';
import {ObjectId, type Db, type Document, type WithId} from 'mongodb';
import {withAddress} from './address';
import type {AnswerVerdict, Chunk} from './ai';
import {normalize, quickMatch} from './compare';
import {productive, replayStep, type Observation, type Pair} from './dual';
import {dueFor, planFor, type Targets} from './targets';
import {DEFAULT_ACTIVE_GOAL, goalOf, Rating, review, State, type CardDoc, type Goal} from './srs';
import type {Card, Grade} from 'ts-fsrs';

export const COMMENT_MAX = 10_000; // ten sam limit w app/src/lib/ui/ReportDialog.svelte

// v2: najpierw tani model z eskalacją, inne znaczenia słowa liczą się w rozpoznawaniu (can = be able to)
// v3: ocena zapamiętana osobno dla każdego zdania (wcześniej wyjaśnienie z "mit ___" trafiało do "zu ___ Park")
// v4: trzecia ocena "też pasuje, ale ćwiczymy inne słowo" (den/einen, вас/тебя); sędzia widzi to samo tłumaczenie co uczeń
// v5: osobne sygnały poprawności gramatycznej, znaczenia i użycia celu
// v6: najpierw analiza zdania, potem oceny ("ist dich kalt?" przechodziło jako "też pasuje"); dobre zadanie uznane za zepsute oceniane jeszcze raz
const JUDGE_VERSION = 6;

// Klucz zapamiętanej oceny: ta sama odpowiedź na to samo pytanie = ta sama ocena
export function verdictKey(p: {
    definitionId: ObjectId; nativeLang: string; direction: 'form' | 'meaning';
    expected: string; answer: string; prompt: string; translation?: string | null;
}) {
    return {
        definitionId: p.definitionId, nativeLang: p.nativeLang, kind: 'verdict', direction: p.direction,
        expected: normalize(p.expected), answer: normalize(p.answer),
        // wersja promptu sędziego: po zmianie zasad oceny stare werdykty z cache przestają obowiązywać
        judge: JUDGE_VERSION,
        // to samo słowo i odpowiedź w innym zdaniu to inne pytanie
        prompt: p.prompt.replace(/\s+/g, ' ').trim(),
        ...(p.direction === 'form' ? {translation: p.translation ?? null} : {}),
    };
}

const feedback = z.strictObject({
    reviewId: z.string().regex(/^[a-f0-9]{24}$/),
    verdict: z.enum(['valid_alternative', 'ambiguous', 'incorrect_card']),
    grammarCorrect: z.boolean(),
    meaningCorrect: z.boolean(),
    targetWordUsed: z.boolean(),
    explanation: z.string().trim().min(1).max(COMMENT_MAX),
    suggestedPrompt: z.string().trim().min(1).max(500).optional(),
    acceptedAlternatives: z.array(z.string().trim().min(1).max(300)).max(10).optional(),
}).refine((f) => f.verdict !== 'valid_alternative' || (f.grammarCorrect && f.meaningCorrect),
    'A valid alternative must have correct grammar and meaning');

export const feedbackTool = {
    name: 'submit_card_feedback',
    description: 'Report a defective or ambiguous card, or an answer LexiDrift graded wrongly. Take reviewId from get_recent_mistakes. Judge the answer against the prompt and translation that were shown: grammarCorrect and meaningCorrect describe the language, targetWordUsed only whether the practised word was used. suggestedPrompt replaces the translation shown with the sentence, so write it in the same language and include any extra instruction. acceptedAlternatives are other answers that fit the gap. The report waits for human review and does not change cards or scheduling. One report per review. Never use it for the learner’s own mistakes; those belong in submit_observations.',
    inputSchema: z.toJSONSchema(feedback),
};

export interface FeedbackDoc extends Document {
    _id: ObjectId;
    userId: ObjectId;
    reviewId: ObjectId;
    definitionId: ObjectId;
    lang: string;
    word: string;
    mode: string;
    status: 'open' | 'approved' | 'rejected';
    shown: {prompt: string | null; translation: string | null; expected: string; answer: string; correct: boolean};
    feedback: Omit<z.infer<typeof feedback>, 'reviewId'>;
}

const reportsOf = (db: Db) => db.collection<FeedbackDoc>('exercise_reports');

export async function ensureFeedbackIndexes(db: Db) {
    await db.collection('exercise_reports').createIndex({userId: 1, reviewId: 1}, {unique: true, partialFilterExpression: {reviewId: {$type: 'objectId'}}});
}

export async function submitFeedback(db: Db, userId: ObjectId, client: string, args: unknown) {
    const {reviewId: id, ...given} = feedback.parse(args);
    const reviewId = new ObjectId(id);
    await ensureFeedbackIndexes(db);
    let report = await reportsOf(db).findOne({userId, reviewId});
    const duplicate = report !== null;
    if (!report) {
        const r = await db.collection('srs_reviews').findOne({_id: reviewId, userId, event: 'answer', correct: {$in: [true, false]}});
        if (!r) throw new Error('Review not found');
        const now = new Date();
        // ponowienie z tym samym reviewId nie nadpisuje pierwszego zgłoszenia
        report = await reportsOf(db).findOneAndUpdate({userId, reviewId}, {$setOnInsert: {
            definitionId: r.definitionId, lang: r.lang, word: r.word, mode: r.mode,
            action: 'report', categories: ['grading'], comment: given.explanation,
            shown: {prompt: r.prompt ?? null, translation: r.shownTranslation ?? null, expected: r.expected ?? r.word, answer: r.answer ?? '', correct: r.correct},
            feedback: given, status: 'open', by: 'tutor', source: 'mcp', client, createdAt: now,
        }}, {upsert: true, returnDocument: 'after'});
    }
    if (!report) throw new Error('Feedback could not be saved');
    return {
        feedbackId: String(report._id), reviewId: id, definitionId: String(report.definitionId), word: report.word,
        status: report.status, duplicate, recorded: report.feedback,
        schedulingChanged: false, cardChanged: false,
    };
}

// ---- decyzja właściciela ----

type Row = Observation & {_id: ObjectId};
interface Replayed {card?: Card; dual?: Pair; lapses: number}

function replayCard(rows: Row[], dual: boolean, goal: Goal): Replayed {
    let pair: Pair = {};
    let card: Card | undefined;
    for (const r of rows) {
        if (dual) {
            pair = replayStep(pair, r, goal);
            card = pair[productive(r.mode) ? 'active' : 'passive'];
        } else card = review((card ?? null) as CardDoc | null, r.rating as Grade, r.reviewedAt, goal);
    }
    return {card, ...(dual ? {dual: pair} : {}), lapses: dual ? rows.slice(1).filter((r) => r.rating === Rating.Again).length : card?.lapses ?? 0};
}

const close = (a = 0, b = 0) => Math.abs(a - b) <= 1e-3 * Math.max(1, Math.abs(a), Math.abs(b));
const sameMemory = (doc: CardDoc, r: Replayed) => close(doc.stability, r.card?.stability) && close(doc.difficulty, r.card?.difficulty)
    && (!r.dual || (close(doc.dual?.active?.stability, r.dual.active?.stability) && close(doc.dual?.passive?.stability, r.dual.passive?.stability)));

export type CardResult = 'not-needed' | 'recalculated' | 'diverged';

// Karta bez unieważnionej odpowiedzi. Liczymy ją od nowa tylko wtedy, gdy pełna historia odtwarza obecny stan;
// inaczej (karta scalona, przeniesiona) zostaje nietknięta, bo zgadywanie mogłoby zepsuć dobry termin.
async function recalculate(db: Db, original: Row): Promise<CardResult> {
    if (!original.committed) return 'not-needed';
    const {userId, definitionId} = original as Row & {userId: ObjectId; definitionId: ObjectId};
    const cards = db.collection<CardDoc>('srs_cards');
    const doc = await cards.findOne({userId, definitionId});
    if (!doc) return 'not-needed';
    const user = await db.collection('users').findOne({_id: userId}, {projection: {activeGoalByLang: 1, memoryModel: 1, targetByLang: 1, balanceByLang: 1}});
    const goal = goalOf(doc.rank, user?.activeGoalByLang?.[doc.lang] ?? DEFAULT_ACTIVE_GOAL);
    const rest = await db.collection<Row>('srs_reviews').find({userId, definitionId, committed: true, _id: {$ne: original._id}} as object,
        {projection: {mode: 1, reviewedAt: 1, rating: 1, committed: 1}}).toArray() as Row[];
    const order = (a: Row, b: Row) => +a.reviewedAt - +b.reviewedAt || String(a._id).localeCompare(String(b._id));
    const dual = Boolean(doc.dual);
    const before = replayCard([...rest, original].sort(order), dual, goal);
    const after = replayCard(rest.sort(order), dual, goal);
    if (!sameMemory(doc, before)) return sameMemory(doc, after) ? 'recalculated' : 'diverged'; // zgodne z `after`: przerwane wcześniej zatwierdzenie
    const now = new Date();
    const c = after.card;
    const planned = c && user ? dueFor({...doc, ...after, stability: c.stability, last_review: c.last_review}, goal,
        await planFor(db, user as unknown as {_id: ObjectId; memoryModel?: string; targetByLang?: Targets})) : null;
    const {modifiedCount} = await cards.updateOne({userId, definitionId, updatedAt: doc.updatedAt}, c ? {
        $set: {
            due: c.due, stability: c.stability, difficulty: c.difficulty, scheduled_days: c.scheduled_days, learning_steps: c.learning_steps,
            state: c.state, last_review: c.last_review, ...planned, fsrsDue: {due: c.due, scheduled_days: c.scheduled_days}, reps: Math.max(0, doc.reps - 1),
            lapses: Math.max(0, doc.lapses + after.lapses - before.lapses), updatedAt: now, ...(dual ? {dual: after.dual} : {}),
        },
    } : { // to była jedyna odpowiedź: słowo wraca jako niesprawdzone
        $set: {due: now, stability: 0, difficulty: 0, scheduled_days: 0, learning_steps: 0, state: State.New, reps: 0, lapses: 0, updatedAt: now},
        $unset: {last_review: '', dual: ''},
    });
    if (!modifiedCount) throw new Error('The card changed in the meantime, run approve again');
    return 'recalculated';
}

// Zdanie z cache pokazane uczniowi: nowe tłumaczenie zamiast niejednoznacznego
async function changePrompt(db: Db, report: FeedbackDoc, translation: string): Promise<number> {
    const {prompt, translation: shown} = report.shown;
    if (!prompt || !shown || !['cloze', 'chunk'].includes(report.mode)) return 0;
    const cache = db.collection('ai_exercises');
    const kind = report.mode === 'chunk' ? 'chunks' : 'cloze';
    const docs = await cache.find({definitionId: report.definitionId, kind, userId: {$in: [null, report.userId]}}).toArray();
    let changed = 0;
    for (const d of docs) {
        const matches = (gapped: string, item: {answer: string; translation: string}) =>
            gapped === prompt && withAddress(report.lang, d.nativeLang, {...item, sentence: gapped}) === shown;
        if (kind === 'cloze') {
            if (!matches(d.exercise.sentence, d.exercise)) continue;
            await cache.updateOne({_id: d._id}, {$set: {'exercise.translation': translation}});
        } else {
            const chunks = d.exercise.chunks as Chunk[];
            if (!chunks.some((c) => matches(c.gapped, c))) continue;
            await cache.updateOne({_id: d._id}, {$set: {'exercise.chunks': chunks.map((c) => (matches(c.gapped, c) ? {...c, translation} : c))}});
        }
        changed++;
    }
    return changed;
}

// Od teraz te odpowiedzi na to samo pytanie dostają "też pasuje, spróbuj dalej" zamiast błędu
async function acceptAlternatives(db: Db, report: FeedbackDoc): Promise<string[]> {
    const {shown, feedback: f, mode} = report;
    if (!shown.prompt || !['cloze', 'chunk', 'produce'].includes(mode)) return [];
    const own = f.grammarCorrect && f.meaningCorrect && !f.targetWordUsed ? [shown.answer] : [];
    const answers = [...new Map([...own, ...(f.acceptedAlternatives ?? [])].map((a) => [normalize(a), a])).entries()]
        .filter(([key, a]) => key && !quickMatch(a, shown.expected)).map(([, a]) => a);
    const user = await db.collection('users').findOne({_id: report.userId}, {projection: {language: 1, explainVia: 1}});
    const nativeLang = user?.explainVia?.[report.lang] ?? user?.language ?? 'en';
    const exercise: AnswerVerdict = {
        grammatical: true, sameMeaning: true, targetHit: false, alternative: true, exerciseBroken: false,
        correct: false, feedback: '', correctForm: shown.expected, model: 'human',
    };
    for (const answer of answers) {
        const key = verdictKey({definitionId: report.definitionId, nativeLang, direction: 'form', expected: shown.expected, answer, prompt: shown.prompt, translation: shown.translation});
        await db.collection('ai_exercises').updateMany(key, {$set: {exercise, model: 'human', reportId: report._id}, $setOnInsert: {createdAt: new Date()}}, {upsert: true});
    }
    return answers;
}

// Wszystko, co zatwierdzenie może zmienić: do kopii przed zapisem
export async function feedbackSnapshot(db: Db, id: ObjectId) {
    const report = await reportsOf(db).findOne({_id: id, by: 'tutor'});
    if (!report) throw new Error('Feedback not found');
    const {userId, definitionId} = report;
    const [review, card, exercises] = await Promise.all([
        db.collection('srs_reviews').findOne({_id: report.reviewId, userId}),
        db.collection('srs_cards').findOne({userId, definitionId}),
        db.collection('ai_exercises').find({definitionId, kind: {$in: ['cloze', 'chunks', 'verdict']}}).toArray(),
    ]);
    return {report, review, card, exercises};
}

export async function approveFeedback(db: Db, id: ObjectId) {
    const report = await reportsOf(db).findOne({_id: id, by: 'tutor'});
    if (!report) throw new Error('Feedback not found');
    if (report.status !== 'open') throw new Error(`Feedback is already ${report.status}`);
    const reviews = db.collection('srs_reviews');
    const row = await reviews.findOne({_id: report.reviewId, userId: report.userId}) as WithId<Document> | null;
    if (!row) throw new Error('Review not found');
    const f = report.feedback;

    // Ocena cofnięta tylko, gdy odpowiedź była dobra językowo albo samo zadanie było złe.
    // Zapis jak przy zadaniu błędnym (event "invalid"): statystyki, FSRS i kalibracja pomijają taki wiersz.
    let gradingVoided = Boolean(row.correction);
    let card: CardResult = 'not-needed';
    if (!gradingVoided && row.correct === false && (f.verdict === 'incorrect_card' || (f.grammarCorrect && f.meaningCorrect))) {
        const original = {event: row.event, correct: row.correct, score: row.score, rating: row.rating, committed: row.committed};
        await reviews.updateOne({_id: row._id}, {$set: {
            event: 'invalid', correct: null, score: null, rating: null, committed: false,
            correction: {reportId: id, at: new Date(), original},
        }});
        row.correction = {original};
        gradingVoided = true;
    }
    if (gradingVoided) card = await recalculate(db, {...row, ...row.correction.original} as unknown as Row);
    const alternatives = await acceptAlternatives(db, report);
    const promptsChanged = f.suggestedPrompt ? await changePrompt(db, report, f.suggestedPrompt) : 0;
    const result = {gradingVoided, card, alternatives, promptsChanged};
    await reportsOf(db).updateOne({_id: id, status: 'open'}, {$set: {status: 'approved', result, decidedAt: new Date()}});
    return result;
}

export async function rejectFeedback(db: Db, id: ObjectId) {
    const {modifiedCount} = await reportsOf(db).updateOne({_id: id, by: 'tutor', status: 'open'}, {$set: {status: 'rejected', decidedAt: new Date()}});
    if (!modifiedCount) throw new Error('No open feedback with this id');
}
