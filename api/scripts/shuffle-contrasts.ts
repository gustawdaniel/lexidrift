// Jednorazowo: gotowe lekcje mylonych par miały odpowiedzi zawsze na przemian (1212). Losuje im kolejność.
// PROD_MONGO_URI=... tsx scripts/shuffle-contrasts.ts [--apply]
import {mkdirSync, writeFileSync} from 'node:fs';
import {MongoClient} from 'mongodb';
import type {ContrastLesson} from '../src/v2/ai';
import {mixItems} from '../src/v2/contrastOrder';

async function main() {
    const client = new MongoClient(process.env.PROD_MONGO_URI!, {serverSelectionTimeoutMS: 10_000});
    try {
        const cache = client.db('lexi_drift').collection('ai_exercises');
        const docs = await cache.find({kind: 'contrast'}).toArray();
        const pattern = (l: ContrastLesson) => l.items.map((i) => (i.answer.toLowerCase() === l.items[0].answer.toLowerCase() ? 1 : 2)).join('');
        if (process.argv.includes('--apply')) {
            mkdirSync('../backup', {recursive: true});
            const file = `../backup/shuffle-contrasts-${Date.now()}.json`;
            writeFileSync(file, JSON.stringify(docs), {mode: 0o600});
            console.log('backup', file);
        }
        const after: Record<string, number> = {};
        for (const d of docs) {
            const lesson = d.exercise as ContrastLesson;
            const words = [...new Map(lesson.items.map((i) => [i.answer.toLowerCase(), i.answer])).values()];
            if (words.length !== 2) { console.log('skipped', String(d._id)); continue; }
            const items = mixItems(lesson.items, words as [string, string]);
            if (items.length !== lesson.items.length) { console.log('skipped', String(d._id)); continue; }
            const key = pattern({...lesson, items});
            after[key] = (after[key] ?? 0) + 1;
            if (process.argv.includes('--apply')) await cache.updateOne({_id: d._id}, {$set: {'exercise.items': items}});
        }
        console.log(docs.length, after);
    } finally {
        await client.close();
    }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
