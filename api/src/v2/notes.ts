// Pamięć słowa na karcie: własna notatka użytkownika (word_notes) i jego wcześniejsze złe odpowiedzi (srs_reviews).
// Notatka to zwykły tekst — aplikacja nigdy nie wstawia jej jako HTML.
import {dualVersion, productive, replayStep, type Observation, type Pair} from './dual';
import {type Db, MongoServerError, ObjectId} from 'mongodb';
import {z} from 'zod';

export const NOTE_MAX = 500;
const MISTAKES_SHOWN = 5;

export interface NoteDoc {
    userId: ObjectId;
    definitionId: ObjectId;
    text: string;
    rev: string; // identyfikator wersji nadany przez aplikację: po nim poznajemy ponowienie i zmianę z innego urządzenia
    createdAt: Date;
    updatedAt: Date;
}

export interface PublicNote {
    text: string;
    rev: string;
}

const notes = (db: Db) => db.collection<NoteDoc>('word_notes');
const publicNote = (n: Pick<NoteDoc, 'text' | 'rev'>): PublicNote => ({text: n.text, rev: n.rev});

// base = wersja, którą użytkownik widział, gdy pisał (null = notatki nie było); brak = nadpisz bez pytania
const revision = z.string().min(8).max(64);
export const noteBody = z.object({
    text: z.string().trim().min(1).max(NOTE_MAX),
    rev: revision,
    base: revision.nullable().optional(),
});
export const noteDeleteQuery = z.object({base: revision.optional()});
export const mistakesQuery = z.object({limit: z.coerce.number().int().min(1).max(20).default(MISTAKES_SHOWN)});

export async function ensureNoteIndexes(db: Db): Promise<void> {
    await notes(db).createIndex({userId: 1, definitionId: 1}, {unique: true});
}

export async function getNote(db: Db, userId: ObjectId, definitionId: ObjectId): Promise<PublicNote | null> {
    const found = await notes(db).findOne({userId, definitionId});
    return found && publicNote(found);
}

// notatki do kart sesji: jedno zapytanie na całą kolejkę
export async function notesFor(db: Db, userId: ObjectId, ids: string[]): Promise<Record<string, PublicNote>> {
    const definitionIds = ids.filter((id) => ObjectId.isValid(id)).map((id) => new ObjectId(id));
    if (!definitionIds.length) return {};
    const rows = await notes(db).find({userId, definitionId: {$in: definitionIds}}).toArray();
    return Object.fromEntries(rows.map((n) => [n.definitionId.toHexString(), publicNote(n)]));
}

export async function withNotes<T extends {definition: {id: string}}>(db: Db, userId: ObjectId, items: T[]): Promise<(T & {note: PublicNote | null})[]> {
    const found = await notesFor(db, userId, items.map((i) => i.definition.id));
    return items.map((i) => ({...i, note: found[i.definition.id] ?? null}));
}

type Saved = {ok: true; note: PublicNote | null} | {ok: false; note: PublicNote};

// Notatka napisana offline może trafić na nowszą z innego urządzenia: wtedy nic nie nadpisujemy i oddajemy tamtą.
export async function putNote(db: Db, userId: ObjectId, definitionId: ObjectId, body: z.infer<typeof noteBody>): Promise<Saved> {
    const {text, rev, base} = body;
    const now = new Date();
    const key = {userId, definitionId};
    const saved = {ok: true as const, note: {text, rev}};
    if (base !== null) {
        const updated = await notes(db).updateOne(base === undefined ? key : {...key, rev: base}, {$set: {text, rev, updatedAt: now}});
        if (updated.matchedCount) return saved;
    }
    try {
        await notes(db).insertOne({...key, text, rev, createdAt: now, updatedAt: now});
        return saved;
    } catch (e) {
        if (!(e instanceof MongoServerError && e.code === 11000)) throw e;
    }
    const current = await getNote(db, userId, definitionId);
    if (!current) return putNote(db, userId, definitionId, {text, rev, base: null}); // usunięta w tej samej chwili
    if (current.rev === rev || current.text === text) return {ok: true, note: current};
    return base === undefined ? putNote(db, userId, definitionId, body) : {ok: false, note: current};
}

export async function deleteNote(db: Db, userId: ObjectId, definitionId: ObjectId, base?: string): Promise<Saved> {
    const removed = await notes(db).deleteOne({userId, definitionId, ...(base ? {rev: base} : {})});
    const current = removed.deletedCount ? null : await getNote(db, userId, definitionId);
    return current ? {ok: false, note: current} : {ok: true, note: null};
}

export async function wrongAnswers(db: Db, userId: ObjectId, definitionId: ObjectId, limit: number) {
    // puste odpowiedzi ("nie wiem") nic nie mówią o pomyłce, więc ich nie pokazujemy
    const where = {userId, definitionId, event: 'answer', correct: false, answer: {$type: 'string' as const, $regex: /\S/}};
    const reviews = db.collection<{answer: string; expected: string | null; mode: string; reviewedAt: Date}>('srs_reviews');
    const [rows, total] = await Promise.all([
        reviews.find(where, {projection: {answer: 1, expected: 1, mode: 1, reviewedAt: 1}}).sort({reviewedAt: -1, _id: -1}).limit(limit).toArray(),
        reviews.countDocuments(where),
    ]);
    return {mistakes: rows.map((r) => ({answer: r.answer, expected: r.expected ?? null, mode: r.mode, at: r.reviewedAt.toISOString()})), total};
}

type Level = [number, number | null]; // [stabilność w dniach, trudność 1-10]
interface MemoryRow extends Observation {
    correct: boolean | null; stabilityAfter: number | null; difficultyAfter?: number | null;
    skillChanges?: Partial<Record<'passive' | 'active', (number | null)[]>>; // [S przed, S po, D przed, D po]
}

// Jak słowo trzymało się w pamięci po każdej zapisanej powtórce, od najstarszej. Stabilność: po ilu dniach szansa przypomnienia
// spada do 90%. W modelu podwójnym rozumienie i użycie to osobne pamięci: jedna linia mieszałaby je zależnie od rodzaju pytania.
export async function memoryHistory(db: Db, userId: ObjectId, definitionId: ObjectId, limit = 300) {
    const answered = {userId, definitionId, event: 'answer', correct: {$in: [true, false]}};
    const reviews = db.collection<MemoryRow>('srs_reviews');
    const [user, rows, answers, correct] = await Promise.all([
        db.collection('users').findOne({_id: userId}, {projection: {memoryModel: 1}}),
        reviews.find({userId, definitionId, event: {$in: ['answer', null]}, committed: true} as object, {projection: {correct: 1, stabilityAfter: 1, difficultyAfter: 1, skillChanges: 1, reviewedAt: 1, mode: 1, rating: 1, committed: 1}})
            .sort({reviewedAt: 1, _id: 1}).toArray(),
        reviews.countDocuments(answered as object),
        reviews.countDocuments({...answered, correct: true} as object),
    ]);
    const dual = user?.memoryModel === dualVersion;
    let pair: Pair = {};
    const points = rows.flatMap((r) => {
        pair = replayStep(pair, r);
        // zapisany wynik ma pierwszeństwo przed odtworzonym (historia mogła być poprawiana)
        for (const k of ['passive', 'active'] as const) {
            const [, stability, , difficulty] = r.skillChanges?.[k] ?? [];
            if (pair[k] && stability && difficulty) pair = {...pair, [k]: {...pair[k], stability, difficulty}};
        }
        if (typeof r.correct !== 'boolean' || !r.stabilityAfter) return [];
        const memory: Partial<Record<'passive' | 'active' | 'shared', Level>> = dual
            ? Object.fromEntries((['passive', 'active'] as const).flatMap((k) => pair[k] ? [[k, [pair[k]!.stability, pair[k]!.difficulty]]] : []))
            : {shared: [r.stabilityAfter, r.difficultyAfter ?? null]};
        return [{at: r.reviewedAt.toISOString(), ok: r.correct, days: r.stabilityAfter, skill: productive(r.mode) ? 'active' : 'passive', memory}];
    });
    return {points: points.slice(-limit), answers, correct};
}
