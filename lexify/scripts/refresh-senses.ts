// Definicje, w których brakuje najczęstszego znaczenia słowa (np. "can" tylko jako puszka, "era" bez "it was").
//   npx tsx scripts/refresh-senses.ts plan [--all] > plan.json   — tylko odczyt: AI wskazuje takie słowa i proponuje nowe definicje
//   npx tsx scripts/refresh-senses.ts apply plan.json es:si,en:can  — kopia starych do ../backup/, potem zapis WYBRANYCH słów
// Plan trzeba przejrzeć: w próbie 2026-12-24 około połowa wskazań była zbędna, a jedna propozycja błędna (esta → "is").
// Domyślnie tylko słowa, których ktoś się uczy (srs_cards); --all = wszystkie definicje.
// _id zostaje to samo, więc karty i historia nauki się nie zmieniają. Wymaga MONGO_URI i OPENAI_API_KEY.
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {MongoClient, ObjectId, type Db} from 'mongodb';
import {definitionValidator, renderPrompt} from '../src/core/lexify';
import {normalizeLLMToJson} from '../src/core/helpers/llm/normalizeLLMToJson';

const BATCH = 20;
const PARALLEL = 6;

interface Doc {_id: ObjectId; word: string; lang: string; rank: number; translation: Record<string, string>; definition: Record<string, string>; examples: Record<string, string>[]}
interface Change {id: string; word: string; lang: string; missing: string; before: Pick<Doc, 'translation' | 'definition' | 'examples'>; after: Pick<Doc, 'translation' | 'definition' | 'examples'>}

async function chat(prompt: string): Promise<string> {
    const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {'Content-Type': 'application/json', Authorization: `Bearer ${process.env.OPENAI_API_KEY}`},
        body: JSON.stringify({model: 'gpt-4o', temperature: 0, messages: [{role: 'user', content: prompt}]}),
    });
    if (!res.ok) throw new Error(`AI ${res.status}: ${(await res.text()).slice(0, 200)}`);
    return (await res.json() as {choices: {message: {content: string}}[]}).choices[0].message.content;
}

async function pool<T>(items: T[], run: (item: T) => Promise<void>) {
    const queue = [...items];
    await Promise.all(Array.from({length: PARALLEL}, async () => {
        for (let item = queue.shift(); item !== undefined; item = queue.shift()) await run(item);
    }));
}

async function missingSense(docs: Doc[]): Promise<Map<number, string>> {
    const list = docs.map((d, i) => `${i}. [${d.lang}] "${d.word}" — ${d.lang === 'en' ? `German: ${d.translation.de}; Polish: ${d.translation.pl}` : `English: ${d.translation.en}`}; definition: ${d.definition.en}`).join('\n');
    const answer = await chat(`You check a dictionary for language learners. For each word decide whether the entry (translation or definition) covers the ONE sense a native speaker meets most often in everyday speech. Inflected forms count: Spanish "era" is most often "was", English "can" is most often "be able to".
Report a word only if that most frequent sense is absent. Do not report missing secondary senses, style, or incomplete wording.
${list}
Reply with JSON only: {"missing": [{"i": <index>, "sense": "<the absent most frequent sense, in English>"}]}`);
    return new Map((JSON.parse(normalizeLLMToJson(answer)).missing as {i: number; sense: string}[]).map((m) => [m.i, m.sense]));
}

async function plan(db: Db, all: boolean) {
    const ids = all ? undefined : await db.collection('srs_cards').distinct('definitionId');
    const docs = await db.collection<Doc>('definitions').find({style: 'wordup', ...(ids ? {_id: {$in: ids}} : {})}).sort({lang: 1, rank: 1}).toArray();
    const batches = Array.from({length: Math.ceil(docs.length / BATCH)}, (_, i) => docs.slice(i * BATCH, (i + 1) * BATCH));
    const flagged: {doc: Doc; missing: string}[] = [];
    await pool(batches, async (batch) => {
        for (const [i, missing] of await missingSense(batch)) if (batch[i]) flagged.push({doc: batch[i], missing});
    });
    console.error(`checked ${docs.length}, without the most frequent sense: ${flagged.length}`);
    const changes: Change[] = [];
    await pool(flagged, async ({doc, missing}) => {
        const {translation, definition, examples} = definitionValidator.parse({
            ...JSON.parse(normalizeLLMToJson(await chat(renderPrompt({word: doc.word, lang: doc.lang, style: 'wordup'} as Parameters<typeof renderPrompt>[0])))),
            rank: doc.rank,
        });
        changes.push({id: String(doc._id), word: doc.word, lang: doc.lang, missing, before: {translation: doc.translation, definition: doc.definition, examples: doc.examples}, after: {translation, definition, examples}});
    });
    await new Promise<void>((resolve) => process.stdout.write(JSON.stringify(changes, null, 1), () => resolve()));
}

async function apply(db: Db, file: string, chosen: string[]) {
    const planned = JSON.parse(readFileSync(file, 'utf8')) as Change[];
    const changes = chosen.map((key) => {
        const change = planned.find((c) => `${c.lang}:${c.word}` === key);
        if (!change) throw new Error(`${key} is not in the plan`);
        return change;
    });
    const col = db.collection<Doc>('definitions');
    const originals = await col.find({_id: {$in: changes.map((c) => new ObjectId(c.id))}}).toArray();
    mkdirSync('../backup', {recursive: true});
    const backup = `../backup/definitions-senses-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    writeFileSync(backup, JSON.stringify(originals), {flag: 'wx'});
    let changed = 0;
    for (const c of changes) {
        // tylko gdy definicja nie zmieniła się od czasu planu
        const res = await col.updateOne({_id: new ObjectId(c.id), translation: c.before.translation}, {$set: c.after});
        if (!res.modifiedCount) console.error(`skipped ${c.lang}:${c.word} (changed since the plan)`);
        changed += res.modifiedCount;
    }
    console.error(`changed ${changed} of ${changes.length}, originals in ${backup}`);
}

async function main() {
    const [mode, ...args] = process.argv.slice(2);
    if (mode !== 'plan' && !(mode === 'apply' && args[0] && args[1])) throw new Error('usage: plan [--all] | apply <plan.json> <lang:word,lang:word…>');
    const client = await MongoClient.connect(process.env.MONGO_URI!);
    try {
        const db = client.db(new URL(process.env.MONGO_URI!).pathname.slice(1));
        if (mode === 'plan') await plan(db, args.includes('--all'));
        else await apply(db, args[0], args[1].split(','));
    } finally {
        await client.close();
    }
}

main().catch((error) => {
    console.error(String((error as Error).message).replace(/\/\/[^@]*@/g, '//***@'));
    process.exit(1);
});
