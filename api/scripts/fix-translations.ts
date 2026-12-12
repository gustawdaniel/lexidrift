// Przegląd i poprawa tłumaczeń przykładów (definitions.examples) oraz ćwiczeń AI (ai_exercises) przez gpt-4o.
// Domyślnie na sucho: zapisuje propozycje do pliku. --apply wprowadza zmiany (wcześniej kopia oryginałów do backup/).
// Użycie: npx tsx scripts/fix-translations.ts <out.json> [--limit N]
//         npx tsx scripts/fix-translations.ts --apply <plan.json>
import 'dotenv/config';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {MongoClient, ObjectId} from 'mongodb';
import {findLeaks} from '../src/v2/leak';

const LANGS = ['en', 'de', 'es', 'pl', 'ru'];
const NAMES: Record<string, string> = {en: 'English', de: 'German', es: 'Spanish', pl: 'Polish', ru: 'Russian'};
const MODEL = 'gpt-4o';

interface Item {key: string; sourceLang: string; source: string; target: string; translation: string}
interface Fix {key: string; target: string; fixed: string; problem: string}
interface SourceProblem {key: string; problem: string; fixed?: string}
interface Doc {col: string; id: string; word: string; lang: string; items: Item[]; fixes?: Fix[]; sourceProblems?: SourceProblem[]}

const usage = {in: 0, out: 0};

async function review(word: string, items: Item[]): Promise<{fixes: Fix[]; sourceProblems: SourceProblem[]}> {
    const list = items.map((it) => `- key=${it.key} | ${NAMES[it.sourceLang]} source: "${it.source}" | ${NAMES[it.target]} (${it.target}): "${it.translation}"`).join('\n');
    const prompt = `These are example sentences from a vocabulary app (target word: "${word}") with their translations.
Find translations that are WRONG:
- words left untranslated from the source language (e.g. English "Vamos to the park!" for Spanish "¡Vamos al parque!" — must be "Let's go to the park!"; "The muchachos played…"),
- a translation written in the wrong language or just copied from the source,
- mixed languages, wrong meaning, or clearly ungrammatical/unnatural text.
Do NOT flag: correct translations, common loanwords that are normal in the target language (German "Website", "Festival"), proper names, numbers.
If the source sentence quotes a foreign word as speech, keep it quoted only if that is natural; otherwise translate.
For each wrong translation give a natural, faithful corrected translation. Also report if a SOURCE sentence itself is ungrammatical or unnatural (with a corrected version).
${list}
Return JSON: {"fixes": [{"key": "...", "target": "<lang code>", "fixed": "<corrected translation>", "problem": "<short reason>"}], "sourceProblems": [{"key": "...", "problem": "...", "fixed": "<corrected source>"}]}. Use empty arrays if everything is fine.`;
    const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {'Content-Type': 'application/json', Authorization: `Bearer ${process.env.OPENAI_API_KEY}`},
        body: JSON.stringify({
            model: MODEL, temperature: 0, response_format: {type: 'json_object'},
            messages: [
                {role: 'system', content: 'You are a meticulous professional translator and proofreader. Reply with JSON only.'},
                {role: 'user', content: prompt},
            ],
        }),
    });
    if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 200)}`);
    const data = await res.json() as {choices: {message: {content: string}}[]; usage: {prompt_tokens: number; completion_tokens: number}};
    usage.in += data.usage.prompt_tokens;
    usage.out += data.usage.completion_tokens;
    const parsed = JSON.parse(data.choices[0].message.content);
    return {fixes: parsed.fixes ?? [], sourceProblems: parsed.sourceProblems ?? []};
}

async function pool<T>(items: T[], n: number, fn: (x: T) => Promise<void>) {
    let next = 0;
    await Promise.all(Array.from({length: n}, async () => {
        while (next < items.length) {
            const x = items[next++];
            for (let attempt = 0; ; attempt++) {
                try {
                    await fn(x);
                    break;
                } catch (e) {
                    if (attempt >= 3) {
                        console.error('failed', (e as Error).message);
                        break;
                    }
                    await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
                }
            }
        }
    }));
}

async function apply(db: ReturnType<MongoClient['db']>, planFile: string) {
    const plan = JSON.parse(readFileSync(planFile, 'utf8')) as {docs: Doc[]};
    mkdirSync('../backup', {recursive: true});
    const backup: unknown[] = [];
    let changed = 0;
    let rejected = 0;
    const known = async (lang: string, w: string) => Boolean(await db.collection('words').findOne(
        {lang, word: w, ...(lang === 'en' ? {rank: {$lte: 30_000}} : {})}, {projection: {_id: 1}},
    ));
    for (const d of plan.docs) {
        const _id = new ObjectId(d.id);
        const doc = await db.collection(d.col).findOne({_id});
        if (!doc) continue;
        const set: Record<string, string> = {};
        for (const f of d.fixes ?? []) {
            // klucz: "ex<i>" (przykład definicji), "ch<i>" (zwrot), "cz" (zdanie z luką)
            const m = f.key.match(/^(ex|ch)(\d+)$/);
            f.target = f.target?.match(/\b(en|de|es|pl|ru)\b/)?.[1] ?? f.target; // "Polish (pl)" → "pl"
            if (!f.fixed?.trim() || !LANGS.includes(f.target)) continue;
            // poprawka nie może sama wprowadzać przecieku ("Miss García ist…" w niemieckim)
            const item = d.items.find((it) => it.key === f.key && (it.target === f.target || d.col === 'ai_exercises'));
            if (item && (await findLeaks({source: item.source, sourceLang: item.sourceLang, translation: f.fixed, targetLang: f.target, word: d.word, known})).length) {
                rejected++;
                console.error(`rejected (leak) ${d.word} ${f.key}:${f.target}: ${f.fixed}`);
                continue;
            }
            const current = d.col === 'definitions' ? doc.examples?.[Number(m?.[2])]?.[f.target]
                : f.key === 'cz' ? doc.exercise?.translation : doc.exercise?.chunks?.[Number(m?.[2])]?.translation;
            if (current?.trim() === f.fixed.trim()) continue; // "poprawka" identyczna z oryginałem
            if (d.col === 'definitions' && m?.[1] === 'ex' && doc.examples?.[Number(m[2])]) set[`examples.${m[2]}.${f.target}`] = f.fixed.trim();
            else if (d.col === 'ai_exercises' && m?.[1] === 'ch' && doc.exercise?.chunks?.[Number(m[2])]) set[`exercise.chunks.${m[2]}.translation`] = f.fixed.trim();
            else if (d.col === 'ai_exercises' && f.key === 'cz') set['exercise.translation'] = f.fixed.trim();
        }
        if (!Object.keys(set).length) continue;
        backup.push({col: d.col, doc});
        await db.collection(d.col).updateOne({_id}, {$set: {...set, translationsReviewedAt: new Date()}});
        changed += Object.keys(set).length;
    }
    const file = `../backup/translations-before-fix-${new Date().toISOString().slice(0, 19).replace(/:/g, '')}.json`;
    writeFileSync(file, JSON.stringify(backup));
    console.error(`applied ${changed} field fixes in ${backup.length} docs, rejected ${rejected}; originals saved to ${file}`);
}

(async () => {
    const args = process.argv.slice(2);
    const c = await MongoClient.connect(process.env.PROD_MONGO_URI!);
    const db = c.db('lexi_drift');
    if (args[0] === '--apply') {
        await apply(db, args[1]);
        await c.close();
        return;
    }
    const out = args[0];
    const limit = args.includes('--limit') ? Number(args[args.indexOf('--limit') + 1]) : Infinity;

    const docs: Doc[] = [];
    for (const d of await db.collection('definitions').find({}).toArray()) {
        const items: Item[] = [];
        (d.examples ?? []).forEach((ex: Record<string, string>, i: number) => {
            for (const t of LANGS) if (t !== d.lang && ex[t] && ex[d.lang]) items.push({key: `ex${i}`, sourceLang: d.lang, source: ex[d.lang], target: t, translation: ex[t]});
        });
        if (items.length) docs.push({col: 'definitions', id: String(d._id), word: d.word, lang: d.lang, items});
    }
    for (const x of await db.collection('ai_exercises').find({kind: {$in: ['chunks', 'cloze']}}).toArray()) {
        const def = await db.collection('definitions').findOne({_id: x.definitionId}, {projection: {lang: 1, word: 1}});
        if (!def || def.lang === x.nativeLang) continue;
        const items: Item[] = x.kind === 'chunks'
            ? x.exercise.chunks.map((ch: {text: string; translation: string}, i: number) => ({key: `ch${i}`, sourceLang: def.lang, source: ch.text, target: x.nativeLang, translation: ch.translation}))
            : [{key: 'cz', sourceLang: def.lang, source: String(x.exercise.sentence).replace('___', x.exercise.answer), target: x.nativeLang, translation: x.exercise.translation}];
        docs.push({col: 'ai_exercises', id: String(x._id), word: def.word, lang: def.lang, items});
    }
    const todo = docs.slice(0, limit);
    let done = 0;
    await pool(todo, 8, async (d) => {
        const r = await review(d.word, d.items);
        d.fixes = r.fixes;
        d.sourceProblems = r.sourceProblems;
        if (++done % 100 === 0) console.error(`${done}/${todo.length} · tokens in ${usage.in} out ${usage.out}`);
    });
    const flagged = todo.filter((d) => d.fixes?.length || d.sourceProblems?.length);
    writeFileSync(out, JSON.stringify({usage, reviewed: todo.length, docs: flagged}, null, 1));
    const cost = (usage.in * 2.5 + usage.out * 10) / 1e6;
    console.error(`reviewed ${todo.length} docs, flagged ${flagged.length}, fixes ${flagged.reduce((s, d) => s + (d.fixes?.length ?? 0), 0)}, source problems ${flagged.reduce((s, d) => s + (d.sourceProblems?.length ?? 0), 0)} · ~$${cost.toFixed(2)}`);
    await c.close();
})();
