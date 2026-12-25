// Jednorazowa migracja: niemieckie karty tego samego słowa w dwóch pisowniach (es + Es) → jedna karta na użytkownika.
// Zostaje karta z większym postępem, nietknięta (własne słowo, definicja i stan FSRS). Odpowiedzi z drugiej karty
// przechodzą na nią (skąd — w polu mergedFrom), a sama druga karta trafia do srs_cards_archive.
// Notatka z drugiej karty też przechodzi; dwie notatki łączymy w jedną. Gdyby razem przekroczyły limit długości, niczego
// nie ucinamy: obie karty i obie notatki zostają, a skrypt wypisuje parę (po skróceniu notatki scali ją następne uruchomienie).
// Różne słowa (Sie/sie, Essen/essen) zostają — rozstrzyga src/v2/case-duplicates.ts.
// Przerwanie w dowolnym miejscu niczego nie gubi: karta znika na końcu, ponowne uruchomienie kończy pracę.
// Użycie: npx tsx scripts/merge-case-duplicate-cards.ts            (na sucho: tylko lista, nic nie zapisuje)
//         npx tsx scripts/merge-case-duplicate-cards.ts --apply    (kopia w backup/, potem zmiany)
import {mkdirSync, writeFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {BSON, MongoClient, MongoServerError, type Db, type ObjectId, type WithId} from 'mongodb';
import {State} from 'ts-fsrs';
import {type CaseWord, isCaseDuplicate} from '../src/v2/case-duplicates';
import {NOTE_MAX, type NoteDoc} from '../src/v2/notes';
import type {CardDoc} from '../src/v2/srs';

const LANG = 'de';

type Card = WithId<CardDoc>;
// mergedNotes: które notatki (i w jakiej wersji) są już w tym tekście — po przerwaniu nie dopisujemy ich drugi raz
type Note = WithId<NoteDoc & {mergedNotes?: {noteId: ObjectId; rev: string}[]}>;
export interface MergeBackup {cards: Card[]; reviews: Record<string, unknown>[]; notes: Note[]}
export interface MergeSummary {
    users: number; // użytkownicy z niemieckimi kartami
    cards: number;
    merges: {userId: string; keep: string; keepId: string; merge: string; mergeId: string}[];
    missingDefinitions: {userId: string; word: string; cardId: string}[];
    archived: number;
    movedReviews: number;
    deleted: number;
    movedNotes: number; // przeniesione albo dołączone do notatki karty, która zostaje
    notesTooLong: {userId: string; keep: string; merge: string; mergeDefinitionId: string; length: number}[]; // razem ponad limit: nieruszone
    changedMeanwhile: string[]; // karty, na które przyszła odpowiedź w trakcie — dokończy ponowne uruchomienie
}

// najlepsza karta pierwsza; na końcu _id, żeby kolejność była zawsze ta sama
function byProgress(a: Card, b: Card): number {
    return Number(b.state === State.Review) - Number(a.state === State.Review)
        || (b.stability ?? 0) - (a.stability ?? 0)
        || (b.reps ?? 0) - (a.reps ?? 0)
        || (a.rank ?? Infinity) - (b.rank ?? Infinity) || 0
        || a._id.toHexString().localeCompare(b._id.toHexString());
}

const contains = (note: Note, other: Note) => note.mergedNotes?.some((m) => m.noteId.equals(other._id) && m.rev === other.rev) ?? false;

// wspólny tekst dwóch notatek; ten sam tekst albo tekst dołączony wcześniej nie powtarza się
function combinedText(kept: Note, other: Note): string {
    if (contains(kept, other) || kept.text === other.text) return kept.text;
    if (contains(other, kept)) return other.text;
    return `${kept.text}\n${other.text}`;
}

export async function mergeCaseDuplicateCards(db: Db, {apply, backup}: {
    apply: boolean;
    backup: (data: MergeBackup) => void | Promise<void>;
}): Promise<MergeSummary> {
    const cards = db.collection<CardDoc>('srs_cards');
    const reviews = db.collection('srs_reviews');
    const archive = db.collection('srs_cards_archive');
    const notes = db.collection<Omit<Note, '_id'>>('word_notes');
    const noteOf = (userId: ObjectId, definitionId: ObjectId): Promise<Note | null> => notes.findOne({userId, definitionId});

    const all = await cards.find({lang: LANG}).sort({_id: 1}).toArray();
    const definitions = new Map((await db.collection<{_id: ObjectId; examples?: CaseWord['examples']}>('definitions')
        .find({_id: {$in: all.map((c) => c.definitionId)}}, {projection: {'examples.part_of_speech': 1}}).toArray())
        .map((d) => [String(d._id), d.examples ?? []]));

    const summary: MergeSummary = {
        users: new Set(all.map((c) => String(c.userId))).size, cards: all.length,
        merges: [], missingDefinitions: [], archived: 0, movedReviews: 0, deleted: 0, movedNotes: 0, notesTooLong: [], changedMeanwhile: [],
    };
    const groups = new Map<string, Card[]>();
    for (const card of all) {
        if (!definitions.has(String(card.definitionId))) {
            summary.missingDefinitions.push({userId: String(card.userId), word: card.word, cardId: String(card._id)});
            continue;
        }
        const key = `${card.userId}:${card.word.toLowerCase()}`;
        groups.set(key, [...(groups.get(key) ?? []), card]);
    }

    const tooLong = (userId: ObjectId, keep: string, merge: string, mergeDefinitionId: ObjectId, length: number) => {
        const entry = {userId: String(userId), keep, merge, mergeDefinitionId: String(mergeDefinitionId), length};
        if (!summary.notesTooLong.some((n) => n.userId === entry.userId && n.mergeDefinitionId === entry.mergeDefinitionId)) summary.notesTooLong.push(entry);
    };

    const plan: {keep: Card; duplicate: Card}[] = [];
    const caseWord = (c: Card): CaseWord => ({word: c.word, examples: definitions.get(String(c.definitionId))!});
    for (const group of groups.values()) {
        const kept: {card: Card; note?: Note | null}[] = []; // note = notatka po zaplanowanych scaleniach
        for (const card of group.sort(byProgress)) {
            const into = kept.find((k) => isCaseDuplicate(LANG, caseWord(k.card), caseWord(card)));
            if (!into) {
                kept.push({card});
                continue;
            }
            const note = await noteOf(card.userId, card.definitionId);
            if (note) {
                if (into.note === undefined) into.note = await noteOf(card.userId, into.card.definitionId);
                const text = into.note ? combinedText(into.note, note) : note.text;
                if (into.note && text !== into.note.text && text.length > NOTE_MAX) {
                    tooLong(card.userId, into.card.word, card.word, card.definitionId, text.length);
                    continue;
                }
                into.note = {...(into.note ?? note), text};
            }
            plan.push({keep: into.card, duplicate: card});
        }
    }
    summary.merges = plan.map(({keep, duplicate}) => ({
        userId: String(keep.userId), keep: keep.word, keepId: String(keep._id), merge: duplicate.word, mergeId: String(duplicate._id),
    }));
    if (!apply) return summary;

    // Odpowiedzi na stare definicje kart już zarchiwizowanych, których oryginalnej karty już nie ma (przerwanie między
    // usunięciem karty a powtórzeniem przenoszenia odpowiedzi). Karta znów żywa → archiwum nieaktualne, pomijamy.
    const leftoverEntries = async () => {
        const archived = await archive.find({}).toArray();
        // dokąd przeniesiono definicję w kolejnych scaleniach (łańcuch es → Es → ES)
        const byDef = new Map<string, ObjectId>();
        for (const e of archived) {
            const key = `${e.userId}:${e.definitionId}`;
            if (!byDef.has(key) && e.mergedIntoDefinitionId) byDef.set(key, e.mergedIntoDefinitionId as ObjectId);
        }
        const out: {archive: Card; keep: Card}[] = [];
        for (const entry of archived) {
            const userId = entry.userId as ObjectId;
            const originalId = entry._id as ObjectId;
            const fromDefinitionId = entry.definitionId as ObjectId;
            // karta z tą samą definicją (także nowa, utworzona przez saveReview po scaleniu) → odpowiedzi należą do żywej karty
            if (await cards.countDocuments({userId, definitionId: fromDefinitionId})) continue;
            if (await cards.countDocuments({_id: originalId})) continue; // na wypadek karty o tej samej _id z inną definicją
            // cel musi istnieć jako żywa karta; jeśli i on został później scalony, idziemy za łańcuchem archiwum
            let targetDef = entry.mergedIntoDefinitionId as ObjectId | undefined;
            if (!targetDef) continue;
            const seen = new Set<string>([String(fromDefinitionId)]);
            let keep = await cards.findOne({userId, definitionId: targetDef, lang: LANG});
            while (!keep) {
                const chainKey: string = String(userId) + ':' + String(targetDef);
                if (seen.has(chainKey) || !byDef.has(chainKey)) break;
                seen.add(chainKey);
                targetDef = byDef.get(chainKey)!;
                keep = await cards.findOne({userId, definitionId: targetDef, lang: LANG});
            }
            if (!keep || String(fromDefinitionId) === String(keep.definitionId)) continue;
            // wpis w archiwum bez pozostawionych odpowiedzi i notatki nie wymaga już niczego
            const note = await noteOf(userId, fromDefinitionId);
            const target = note && await noteOf(userId, keep.definitionId);
            const text = note && target ? combinedText(target, note) : '';
            const blocked = Boolean(target && text !== target.text && text.length > NOTE_MAX);
            if (blocked) tooLong(userId, keep.word, entry.word as string, fromDefinitionId, text.length);
            if ((!note || blocked) && !await reviews.countDocuments({userId, definitionId: fromDefinitionId})) continue;
            out.push({archive: entry as unknown as Card, keep});
        }
        return out;
    };
    const preSweep = await leftoverEntries();
    if (!plan.length && !preSweep.length) return summary;

    // (a) kopia przed pierwszym zapisem: oryginalne karty (także z archiwum) i wszystkie odpowiedzi do przeniesienia
    const backupCards = new Map<string, Card>();
    for (const card of [...plan.flatMap(({keep, duplicate}) => [keep, duplicate]), ...preSweep.map((e) => e.archive)]) {
        backupCards.set(String(card._id), card);
    }
    const backupFilters = [
        ...plan.map(({duplicate: d}) => ({userId: d.userId, definitionId: d.definitionId})),
        ...preSweep.map(({archive: a}) => ({userId: a.userId, definitionId: a.definitionId})),
    ];
    await backup({
        cards: [...backupCards.values()],
        reviews: backupFilters.length ? await reviews.find({$or: backupFilters}).toArray() : [],
        notes: await notes.find({$or: [...backupFilters, ...[...plan, ...preSweep].map(({keep: k}) => ({userId: k.userId, definitionId: k.definitionId}))]}).toArray(),
    });

    // Notatka na kartę, która zostaje. false = razem za długie, obie zostają na miejscu. Każdy zapis tylko na wersji, którą
    // przeczytaliśmy (rev): gdy uczeń właśnie zmienił notatkę, czytamy ją od nowa.
    const moveNote = async (userId: ObjectId, fromDefinitionId: ObjectId, fromWord: string, keep: Card): Promise<boolean> => {
        for (let attempt = 0; attempt < 10; attempt++) {
            const note = await noteOf(userId, fromDefinitionId);
            if (!note) return true;
            const kept = await noteOf(userId, keep.definitionId);
            if (!kept) {
                try {
                    const {modifiedCount} = await notes.updateOne({_id: note._id, rev: note.rev}, {$set: {definitionId: keep.definitionId}});
                    if (!modifiedCount) continue;
                } catch (e) {
                    if (e instanceof MongoServerError && e.code === 11000) continue; // notatka karty, która zostaje, powstała w tej chwili
                    throw e;
                }
                summary.movedNotes++;
                return true;
            }
            const text = combinedText(kept, note);
            if (text !== kept.text) {
                if (text.length > NOTE_MAX) {
                    tooLong(userId, keep.word, fromWord, fromDefinitionId, text.length);
                    return false;
                }
                // tekst i ślad po dołączonej notatce w jednym zapisie: przerwanie przed usunięciem jej nie podwoi
                const {modifiedCount} = await notes.updateOne({_id: kept._id, rev: kept.rev}, {
                    $set: {text, rev: randomUUID(), updatedAt: new Date()},
                    $push: {mergedNotes: {noteId: note._id, rev: note.rev}},
                });
                if (!modifiedCount) continue;
            }
            const {deletedCount} = await notes.deleteOne({_id: note._id, rev: note.rev});
            if (!deletedCount) continue;
            summary.movedNotes++;
            return true;
        }
        throw new Error(`note of ${fromWord} (user ${userId}) keeps changing, run again`);
    };

    // (c) odpowiedzi na kartę, która zostaje; pierwsze pochodzenie zostaje zapisane
    const moveReviews = (userId: ObjectId, fromDefinitionId: ObjectId, toDefinitionId: ObjectId, toWord: string) =>
        reviews.updateMany({userId, definitionId: fromDefinitionId}, [{$set: {
            mergedFrom: {$ifNull: ['$mergedFrom', {definitionId: '$definitionId', word: '$word'}]},
            definitionId: toDefinitionId,
            word: {$literal: toWord},
        }}]);

    for (const {keep, duplicate} of plan) {
        // notatka najpierw: gdy się nie mieści (urosła od planowania), cała para zostaje
        if (!await moveNote(duplicate.userId, duplicate.definitionId, duplicate.word, keep)) continue;
        // (b) pełna karta do archiwum
        const {_id, ...original} = duplicate;
        await archive.replaceOne({_id}, {...original, mergedInto: keep._id, mergedIntoDefinitionId: keep.definitionId, archivedAt: new Date()}, {upsert: true});
        summary.archived++;
        const moved = await moveReviews(duplicate.userId, duplicate.definitionId, keep.definitionId, keep.word);
        summary.movedReviews += moved.modifiedCount;
        // (d) karta na końcu i tylko w stanie, który jest w archiwum (uczeń mógł w tym czasie odpowiedzieć)
        const {deletedCount} = await cards.deleteOne({_id, reps: duplicate.reps, stability: duplicate.stability});
        if (deletedCount) {
            summary.deleted++;
            // odpowiedź, która nie zmieniła karty (commit:false), mogła dojść między (c) a (d) — przenosimy jeszcze raz
            const late = await moveReviews(duplicate.userId, duplicate.definitionId, keep.definitionId, keep.word);
            summary.movedReviews += late.modifiedCount;
            await moveNote(duplicate.userId, duplicate.definitionId, duplicate.word, keep);
        } else {
            summary.changedMeanwhile.push(String(_id));
        }
    }

    // Dokończenie przenoszenia odpowiedzi dla archiwalnych kart, których już nie ma (także po tej turze)
    for (const {archive: entry, keep} of await leftoverEntries()) {
        // przenosimy tylko, jeśli nadal nie ma żywej karty ze starą definicją (mógł ją odtworzyć saveReview)
        if (await cards.countDocuments({userId: entry.userId, definitionId: entry.definitionId})) continue;
        await moveNote(entry.userId, entry.definitionId, entry.word, keep);
        const moved = await moveReviews(entry.userId, entry.definitionId, keep.definitionId, keep.word);
        summary.movedReviews += moved.modifiedCount;
    }
    return summary;
}

async function main() {
    // dotenv tylko w CLI: import modułu w teście nie może nic robić ani ładować .env
    try { require('dotenv/config'); } catch { /* brak pakietu — zmienne z otoczenia */ }
    const apply = process.argv.includes('--apply');
    const client = await MongoClient.connect(process.env.PROD_MONGO_URI!);
    try {
        const summary = await mergeCaseDuplicateCards(client.db('lexi_drift'), {
            apply,
            backup: (data) => {
                mkdirSync('../backup', {recursive: true});
                const file = `../backup/case-duplicate-cards-${new Date().toISOString().replace(/[:.]/g, '')}.json`;
                // EJSON zachowuje ObjectId i daty; wx = nigdy nie nadpisuj
                writeFileSync(file, BSON.EJSON.stringify(data, {relaxed: false}), {flag: 'wx'});
                console.log(`backup ${file}: ${data.cards.length} cards, ${data.reviews.length} reviews, ${data.notes.length} notes`);
            },
        });
        for (const m of summary.merges) console.log(`${m.userId}: ${m.merge} (${m.mergeId}) → ${m.keep} (${m.keepId}) stays`);
        for (const m of summary.missingDefinitions) console.log(`${m.userId}: ${m.word} (${m.cardId}) has no definition, left alone`);
        for (const n of summary.notesTooLong) console.log(`${n.userId}: notes of ${n.merge} (${n.mergeDefinitionId}) and ${n.keep} have ${n.length} characters together (limit ${NOTE_MAX}), left alone`);
        console.log(`${summary.users} users, ${summary.cards} ${LANG} cards, ${summary.merges.length} duplicates, ${summary.missingDefinitions.length} without definition`);
        if (apply) console.log(`archived ${summary.archived}, reviews moved ${summary.movedReviews}, notes moved ${summary.movedNotes}, cards deleted ${summary.deleted}`);
        else console.log('dry run, nothing written; use --apply to merge');
        if (summary.changedMeanwhile.length) console.log(`answered during the run, run again: ${summary.changedMeanwhile.join(', ')}`);
    } finally {
        await client.close();
    }
}

// tylko przy bezpośrednim uruchomieniu; import w teście niczego nie łączy
if (require.main === module) {
    main().catch((e) => {
        console.error(e);
        process.exit(1);
    });
}
