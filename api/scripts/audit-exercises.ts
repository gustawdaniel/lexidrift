// Przegląd jakości ćwiczeń (tylko odczyt): powtarzające się problemy i otwarte zgłoszenia w jednym miejscu.
// Użycie: PROD_MONGO_URI=… npx tsx scripts/audit-exercises.ts
import 'dotenv/config';
import {MongoClient} from 'mongodb';
import {isProperName, type NameCheck} from '../src/v2/names';

interface Chunk {text: string; gapped: string; answer: string; translation: string}
const section = (title: string, rows: string[]) => console.log(`\n## ${title}: ${rows.length}\n${rows.map((r) => `- ${r}`).join('\n')}`);

(async () => {
    const c = await MongoClient.connect(process.env.PROD_MONGO_URI!);
    const db = c.db('lexi_drift');
    const defs = await db.collection('definitions').find({style: 'wordup'}, {projection: {word: 1, lang: 1, translation: 1, examples: 1}}).toArray();
    const wordOf = new Map(defs.map((d) => [d._id.toHexString(), d]));
    const chunkDocs = await db.collection('ai_exercises').find({kind: 'chunks'}).toArray();
    const reports = await db.collection('exercise_reports').find({}, {projection: {userId: 0}}).sort({createdAt: 1}).toArray();

    section('Nazwy własne pomijane przy doborze słów', defs.filter((d) => isProperName(d as unknown as NameCheck)).map((d) => `${d.lang} ${d.word}`));

    // ta sama luka u różnych słów i ten sam sens → nie da się zgadnąć, o które słowo chodzi
    const byGap = new Map<string, Set<string>>();
    for (const doc of chunkDocs) {
        const lang = wordOf.get(String(doc.definitionId))?.lang ?? '?';
        for (const ch of doc.exercise.chunks as Chunk[]) {
            const key = [lang, ch.gapped, ch.translation].map((x) => x.toLowerCase().replace(/[.!?]+$/, '').trim()).join(' | ');
            byGap.set(key, (byGap.get(key) ?? new Set()).add(ch.answer.toLowerCase()));
        }
    }
    section('Luki z kilkoma poprawnymi odpowiedziami', [...byGap].filter(([, a]) => a.size > 1).map(([k, a]) => `${k} → ${[...a].join(' / ')}`));

    section('Ćwiczenia usunięte przez AI', reports.filter((r) => r.by === 'ai').map((r) => `${r.lang} ${r.word}: "${r.text}" (odpowiedź: ${r.answer})`));
    section('Otwarte zgłoszenia', reports.filter((r) => r.status === 'open').map((r) => `${r.lang} ${r.word} [${r.mode}; ${(r.categories ?? []).join(', ') || 'bez kategorii'}] ${String(r.comment ?? '').replace(/\s+/g, ' ').slice(0, 160)}`));
    await c.close();
})();
