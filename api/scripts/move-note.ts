// Przenoszenie notatki (word_notes) z jednej definicji na drugą, wspólne dla skryptów scalających.
// Dwie notatki łączymy w jedną; gdy razem przekroczyłyby limit, obie zostają nieruszone. Każdy zapis tylko na wersji,
// którą przeczytaliśmy (rev). Przerwanie po dowolnym zapisie i ponowne uruchomienie niczego nie gubi ani nie podwaja.
import {randomUUID} from 'node:crypto';
import {type Db, MongoServerError, type ObjectId, type WithId} from 'mongodb';
import {NOTE_MAX, type NoteDoc} from '../src/v2/notes';

// Ślad po dołączonej notatce: która i w jakiej wersji, wersja tekstu po dołączeniu (into) i stan sprzed niego.
// Póki nikt nie zmienił wspólnego tekstu, dołączenie da się cofnąć, gdy tamta notatka zmieni się przed usunięciem.
interface Joined {noteId: ObjectId; rev: string; into: string; before: {text: string; rev: string}}
export type Note = WithId<NoteDoc & {mergedNotes?: Joined[]}>;

export const notesOf = (db: Db) => db.collection<Omit<Note, '_id'>>('word_notes');

const contains = (note: Note, other: Note) => note.mergedNotes?.some((m) => m.noteId.equals(other._id) && m.rev === other.rev) ?? false;

// notatka bez starej wersji `other`, dołączonej przed przerwaniem, jeśli `other` od tego czasu się zmieniła
function withoutStale(note: Note, other: Note): Note {
    const m = note.mergedNotes?.find((x) => x.noteId.equals(other._id) && x.into === note.rev && x.rev !== other.rev);
    return m ? {...note, ...m.before} : note;
}

// wspólny tekst dwóch notatek; ten sam tekst albo tekst dołączony wcześniej nie powtarza się
export function combinedText(kept: Note, other: Note): string {
    if (contains(kept, other)) return kept.text;
    if (contains(other, kept)) return other.text;
    const [a, b] = [withoutStale(kept, other).text, withoutStale(other, kept).text];
    return a === b ? a : `${a}\n${b}`;
}

// 'none' = nie ma czego przenosić; liczba = razem tyle znaków, za dużo, obie zostają na miejscu
export async function moveNote(db: Db, userId: ObjectId, from: ObjectId, to: ObjectId): Promise<'none' | 'moved' | number> {
    const notes = notesOf(db);
    const undoJoin = async (noteId: ObjectId) => {
        const kept = await notes.findOne({userId, definitionId: to});
        const m = kept?.mergedNotes?.find((x) => x.noteId.equals(noteId) && x.into === kept.rev);
        if (kept && m) await notes.updateOne({_id: kept._id, rev: kept.rev}, {$set: {...m.before, updatedAt: new Date()}, $pull: {mergedNotes: {noteId}}});
    };
    for (let attempt = 0; attempt < 10; attempt++) {
        const note = await notes.findOne({userId, definitionId: from});
        if (!note) return 'none';
        const kept = await notes.findOne({userId, definitionId: to});
        if (!kept) {
            try {
                const {modifiedCount} = await notes.updateOne({_id: note._id, rev: note.rev}, {$set: {definitionId: to}});
                if (modifiedCount) return 'moved';
            } catch (e) {
                if (!(e instanceof MongoServerError && e.code === 11000)) throw e; // 11000: notatka docelowa powstała w tej chwili
            }
            continue;
        }
        const text = combinedText(kept, note);
        if (text !== kept.text) {
            if (text.length > NOTE_MAX) {
                if (withoutStale(kept, note) !== kept) await undoJoin(note._id);
                return text.length;
            }
            // tekst i ślad po dołączonej notatce w jednym zapisie: przerwanie przed usunięciem jej nie podwoi
            const rev = randomUUID();
            const before = withoutStale(kept, note);
            const {modifiedCount} = await notes.updateOne({_id: kept._id, rev: kept.rev}, {$set: {
                text, rev, updatedAt: new Date(),
                mergedNotes: [...(kept.mergedNotes ?? []).filter((m) => !m.noteId.equals(note._id)), {noteId: note._id, rev: note.rev, into: rev, before: {text: before.text, rev: before.rev}}],
            }});
            if (!modifiedCount) continue;
        }
        if ((await notes.deleteOne({_id: note._id, rev: note.rev})).deletedCount) return 'moved';
        await undoJoin(note._id); // uczeń właśnie ją zmienił albo usunął: stary tekst nie może zostać w połączonej
    }
    throw new Error(`note of definition ${from} (user ${userId}) keeps changing, run again`);
}
