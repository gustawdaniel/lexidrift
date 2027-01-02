import {ObjectId, type Db} from 'mongodb';
import type {FastifyInstance} from 'fastify';
import {getFastifyInstance} from '../src/fastify';
import {getDb} from '../src/db';
import {tokenizeUser} from '../src/helpers/tokenize';

export const LANG = 'es';
// słowa wg częstotliwości (rank) z definicjami w formacie lexify (style wordup)
export const WORDS = [
    {word: 'que', rank: 1, en: 'that', pos: 'conjunction', es: 'Espero que me entiendas.', ex: 'I hope you understand me.'},
    {word: 'casa', rank: 2, en: 'house', pos: 'noun', es: 'Mi casa es pequeña.', ex: 'My house is small.'},
    {word: 'perro', rank: 3, en: 'dog', pos: 'noun', es: 'El perro duerme.', ex: 'The dog sleeps.'},
    {word: 'agua', rank: 4, en: 'water', pos: 'noun', es: 'Bebo agua fría.', ex: 'I drink cold water.'},
    {word: 'libro', rank: 5, en: 'book', pos: 'noun', es: 'Leo un libro.', ex: 'I read a book.'},
];

let app: FastifyInstance | null = null;

export async function testApp(): Promise<FastifyInstance> {
    app ??= getFastifyInstance();
    await app.ready();
    return app;
}

export async function resetDb(): Promise<Db> {
    const db = await getDb();
    for (const c of ['users', 'words', 'definitions', 'srs_cards', 'srs_cards_archive', 'srs_reviews', 'ai_exercises', 'exercise_reports', 'generated_videos', 'user_queue', 'songs', 'user_songs', 'listen_tracks', 'episodes', 'episode_usage', 'api_tokens', 'contrast_lessons', 'contrast_answers', 'writings', 'word_notes', 'definition_revisions', 'study_time']) {
        await db.collection(c).deleteMany({});
    }
    return db;
}

export async function seedWordsAndDefinitions(db: Db): Promise<Map<string, ObjectId>> {
    await db.collection('words').insertMany(WORDS.map((w) => ({word: w.word, lang: LANG, rank: w.rank})));
    const ids = new Map<string, ObjectId>();
    for (const w of WORDS) {
        const {insertedId} = await db.collection('definitions').insertOne({
            word: w.word, lang: LANG, style: 'wordup', rank: w.rank,
            translation: {en: w.en}, definition: {en: `meaning of ${w.word}`, es: `significado de ${w.word}`},
            examples: [{part_of_speech: w.pos, image_prompt: '', es: w.es, en: w.ex}],
        });
        ids.set(w.word, insertedId);
    }
    return ids;
}

export async function seedUser(db: Db, extra: Record<string, unknown> = {}): Promise<{id: ObjectId; auth: {authorization: string}}> {
    const {insertedId} = await db.collection('users').insertOne({
        email: 'learner@example.com', fullName: 'Test Learner', avatar: '', roles: [], language: 'en',
        defaultLanguageToLearn: LANG, learningLanguages: [LANG], newPerDay: 3, createdAt: new Date(), ...extra,
    });
    const token = tokenizeUser({id: insertedId.toHexString(), email: 'learner@example.com', roles: []});
    return {id: insertedId, auth: {authorization: `Bearer ${token}`}};
}

// przesunięcie strefy (jak Date.getTimezoneOffset) takie, że lokalnie jest teraz południe — testy nie zależą od pory dnia
export function noonOffset(now = new Date()): number {
    const utcMinutes = now.getUTCHours() * 60 + now.getUTCMinutes();
    let offset = utcMinutes - 12 * 60;
    if (offset > 720) offset -= 1440;
    if (offset < -720) offset += 1440;
    return offset;
}
