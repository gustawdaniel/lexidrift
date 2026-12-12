// Audyt tłumaczeń w bazie: przykłady definicji (definitions.examples) i ćwiczenia AI (ai_exercises).
// Użycie: npx tsx scripts/audit-translations.ts > audit.json   (PROD_MONGO_URI w api/.env)
import 'dotenv/config';
import {MongoClient} from 'mongodb';
import {findLeaks} from '../src/v2/leak';

const EN_RANK = 30_000; // angielska lista ma 333k pozycji, ogon to śmieci (zawiera też obce słowa)
(async () => {
    const c = await MongoClient.connect(process.env.PROD_MONGO_URI!);
    const db = c.db('lexi_drift');
    const lists = new Map<string, Set<string>>();
    for (const doc of await db.collection('words').find({$or: [{lang: {$ne: 'en'}}, {rank: {$lte: EN_RANK}}]}, {projection: {word: 1, lang: 1}}).toArray()) {
        if (!lists.has(doc.lang)) lists.set(doc.lang, new Set());
        lists.get(doc.lang)!.add(String(doc.word).toLowerCase());
    }
    const known = (lang: string, w: string) => lists.get(lang)?.has(w) ?? false;
    const found: unknown[] = [];
    for (const d of await db.collection('definitions').find({}).toArray()) {
        for (const [i, ex] of ((d.examples ?? []) as Record<string, string>[]).entries()) {
            for (const target of ['en', 'de', 'es', 'pl', 'ru']) {
                const leaks = await findLeaks({source: ex[d.lang], sourceLang: d.lang, translation: ex[target], targetLang: target, word: d.word, known});
                if (leaks.length) found.push({where: 'example', id: String(d._id), i, word: d.word, lang: d.lang, target, source: ex[d.lang], translation: ex[target], leaks});
            }
        }
    }
    for (const x of await db.collection('ai_exercises').find({kind: {$in: ['chunks', 'cloze']}}).toArray()) {
        const def = await db.collection('definitions').findOne({_id: x.definitionId}, {projection: {lang: 1, word: 1}});
        if (!def) continue;
        const items = x.kind === 'chunks' ? x.exercise.chunks.map((ch: {text: string; translation: string}) => ({src: ch.text, tr: ch.translation}))
            : [{src: String(x.exercise.sentence).replace('___', x.exercise.answer), tr: x.exercise.translation}];
        for (const [i, it] of (items as {src: string; tr: string}[]).entries()) {
            const leaks = await findLeaks({source: it.src, sourceLang: def.lang, translation: it.tr, targetLang: x.nativeLang, word: def.word, known});
            if (leaks.length) found.push({where: x.kind, id: String(x._id), i, word: def.word, lang: def.lang, target: x.nativeLang, source: it.src, translation: it.tr, leaks});
        }
    }
    console.log(JSON.stringify(found, null, 1));
    console.error(`candidates: ${found.length}`);
    await c.close();
})();
