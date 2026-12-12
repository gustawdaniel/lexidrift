// Naprawa błędnych zdań źródłowych wskazanych przez fix-translations.ts (sourceProblems):
// - przykład definicji: gpt-4o pisze nowy, poprawny przykład z tym słowem + tłumaczenia na wszystkie języki,
// - zwrot w ai_exercises: usuwamy go z cache (nowy przejdzie kontrolę gramatyki), razem z ocenami odpowiedzi.
// Kopia oryginałów idzie do backup/. Użycie: npx tsx scripts/fix-sources.ts <plan.json z fix-translations>
import 'dotenv/config';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {MongoClient, ObjectId} from 'mongodb';
import {findLeaks} from '../src/v2/leak';

const LANGS = ['en', 'de', 'es', 'pl', 'ru'];
const NAMES: Record<string, string> = {en: 'English', de: 'German', es: 'Spanish', pl: 'Polish', ru: 'Russian'};

async function chat(prompt: string) {
    const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {'Content-Type': 'application/json', Authorization: `Bearer ${process.env.OPENAI_API_KEY}`},
        body: JSON.stringify({
            model: 'gpt-4o', temperature: 0, response_format: {type: 'json_object'},
            messages: [{role: 'system', content: 'You are a meticulous native-level linguist and translator. Reply with JSON only.'}, {role: 'user', content: prompt}],
        }),
    });
    if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 200)}`);
    return JSON.parse(((await res.json()) as {choices: {message: {content: string}}[]}).choices[0].message.content);
}

(async () => {
    const plan = JSON.parse(readFileSync(process.argv[2], 'utf8')) as {docs: {col: string; id: string; word: string; lang: string; sourceProblems?: {key: string; problem: string}[]}[]};
    const c = await MongoClient.connect(process.env.PROD_MONGO_URI!);
    const db = c.db('lexi_drift');
    const known = async (lang: string, w: string) => Boolean(await db.collection('words').findOne({lang, word: w, ...(lang === 'en' ? {rank: {$lte: 30_000}} : {})}, {projection: {_id: 1}}));
    const backup: unknown[] = [];
    for (const d of plan.docs) {
        if (!d.sourceProblems?.length) continue;
        const _id = new ObjectId(d.id);
        const doc = await db.collection(d.col).findOne({_id});
        if (!doc) continue;
        backup.push({col: d.col, doc});
        if (d.col === 'ai_exercises') {
            const bad = new Set(d.sourceProblems.map((p) => Number(p.key.replace('ch', ''))));
            const left = (doc.exercise.chunks as unknown[]).filter((_, i) => !bad.has(i));
            if (left.length < 2) await db.collection('ai_exercises').deleteOne({_id});
            else await db.collection('ai_exercises').updateOne({_id}, {$set: {'exercise.chunks': left}});
            await db.collection('ai_exercises').deleteMany({definitionId: doc.definitionId, kind: 'verdict'});
            console.error(`chunks ${d.word}: removed ${bad.size}, left ${left.length < 2 ? 0 : left.length}`);
            continue;
        }
        for (const p of d.sourceProblems) {
            const i = Number(p.key.replace('ex', ''));
            const ex = doc.examples?.[i];
            if (!ex) continue;
            const r = await chat(`The ${NAMES[d.lang]} vocabulary app teaches the word "${d.word}" (${ex.part_of_speech}, meaning: ${doc.translation?.en ?? ''}).
This example sentence is wrong: "${ex[d.lang]}" (${p.problem}).
Write ONE new short, natural, everyday ${NAMES[d.lang]} sentence that uses exactly the word "${d.word}" (as written, in its typical use) and is perfectly grammatical, plus faithful natural translations.
Return JSON: {"${d.lang}": "<sentence>", ${LANGS.filter((l) => l !== d.lang).map((l) => `"${l}": "<${NAMES[l]} translation>"`).join(', ')}}`);
            const sentence = String(r[d.lang] ?? '');
            if (!new RegExp(`(^|[^\\p{L}])${d.word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=$|[^\\p{L}])`, 'iu').test(sentence)) {
                console.error(`skip ${d.word}: new sentence lacks the word: ${sentence}`);
                continue;
            }
            const set: Record<string, string> = {[`examples.${i}.${d.lang}`]: sentence};
            for (const l of LANGS.filter((l) => l !== d.lang)) {
                const tr = String(r[l] ?? '');
                if (!tr || (await findLeaks({source: sentence, sourceLang: d.lang, translation: tr, targetLang: l, word: d.word, known})).some((x) => x.kind !== 'chars')) {
                    console.error(`warn ${d.word} ${l}: ${tr}`);
                }
                if (tr) set[`examples.${i}.${l}`] = tr;
            }
            await db.collection('definitions').updateOne({_id}, {$set: {...set, translationsReviewedAt: new Date()}});
            console.error(`example ${d.word}#${i}: "${ex[d.lang]}" → "${sentence}"`);
        }
    }
    mkdirSync('../backup', {recursive: true});
    const file = `../backup/sources-before-fix-${new Date().toISOString().slice(0, 19).replace(/:/g, '')}.json`;
    writeFileSync(file, JSON.stringify(backup));
    console.error(`originals saved to ${file}`);
    await c.close();
})();
