// Import list frekwencyjnych OpenSubtitles 2018 (hermitdave/FrequencyWords, *_50k.txt, CC BY-SA 4.0) do kolekcji `words`.
// Język mówiony — aplikacja uczy słów do rozmowy. Listy są pisane małymi literami, więc:
// - niemiecki: pisownię (rzeczowniki wielką literą) bierzemy z dotychczasowej listy w bazie, resztę ustala gpt-4o
//   (cache w <dir>/de_casing.json); przy parach czasownik/rzeczownik (essen/Essen) zostaje forma czasownika —
//   uczący się, który zna jedną, rozumie drugą; wyjątek: sie/Sie zostają osobno (Sie dostaje udział z dawnej listy),
// - angielski: "i" → "I", kawałki skrótów sklejone ("don" → "don't"), tokeny zaczynające się od apostrofu odrzucone.
// Po imporcie: rangi w definitions i srs_cards zgodne z nową listą; definicje-duplikaty po wielkości liter scalone.
// Użycie: npx tsx scripts/import-frequency-lists.ts <dir z en_50k.txt …> [--dry]
import 'dotenv/config';
import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import {MongoClient, type Db} from 'mongodb';

const LANGS = ['en', 'de', 'es', 'ru', 'pl'];
const SINGLE_LETTERS: Record<string, Set<string>> = {
    en: new Set(['a', 'I']), de: new Set(), es: new Set(['a', 'y', 'o', 'e', 'u']),
    ru: new Set(['я', 'в', 'с', 'и', 'к', 'у', 'о', 'а']), pl: new Set(['w', 'z', 'i', 'a', 'o', 'u']),
};
const EN_CONTRACTIONS: Record<string, string> = {
    don: "don't", didn: "didn't", doesn: "doesn't", isn: "isn't", wasn: "wasn't", aren: "aren't", weren: "weren't",
    couldn: "couldn't", wouldn: "wouldn't", shouldn: "shouldn't", haven: "haven't", hasn: "hasn't", hadn: "hadn't",
    ain: "ain't", mustn: "mustn't", needn: "needn't",
};

function parse(file: string): [string, number][] {
    return readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => {
        const i = line.lastIndexOf(' ');
        return [line.slice(0, i), Number(line.slice(i + 1))] as [string, number];
    }).filter(([w, n]) => w && Number.isFinite(n));
}

function clean(lang: string, rows: [string, number][]): [string, number][] {
    const out = new Map<string, number>();
    for (let [w, n] of rows) {
        if (w.startsWith("'") || /\d/.test(w) || !/^\p{L}[\p{L}'’-]*$/u.test(w)) continue;
        if (lang === 'en') {
            if (w === 'i') w = 'I';
            w = EN_CONTRACTIONS[w] ?? w;
        }
        if ([...w].length === 1 && !SINGLE_LETTERS[lang].has(w)) continue;
        out.set(w, (out.get(w) ?? 0) + n);
    }
    return [...out];
}

async function llmCasing(words: string[]): Promise<Record<string, string>> {
    const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {'Content-Type': 'application/json', Authorization: `Bearer ${process.env.OPENAI_API_KEY}`},
        body: JSON.stringify({
            model: 'gpt-4o', temperature: 0, response_format: {type: 'json_object'},
            messages: [{role: 'user', content: `These German words from a lowercased frequency list need standard dictionary spelling.
Capitalise nouns and proper names; keep verbs, adjectives, adverbs, pronouns etc. lowercase.
If a form can be both a verb/adjective and a capitalised noun (essen/Essen, leben/Leben, kosten/Kosten, tote/Tote), keep it LOWERCASE.
Words: ${words.join(', ')}
Return JSON {"words": {"<input>": "<spelling>", ...}} for every input word.`}],
        }),
    });
    if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 200)}`);
    return JSON.parse(((await res.json()) as {choices: {message: {content: string}}[]}).choices[0].message.content).words ?? {};
}

async function germanCasing(db: Db, rows: [string, number][], dir: string): Promise<[string, number][]> {
    // dotychczasowa lista (już po scaleniu Das/das): lowercase → forma; przy kilku formach wygrywa pisana małą literą
    const old = new Map<string, string>();
    let sieShare = 0;
    const oldDocs = await db.collection('words').find({lang: 'de'}, {projection: {word: 1, count: 1}}).toArray();
    const sie = oldDocs.find((d) => d.word === 'sie')?.count ?? 0;
    const Sie = oldDocs.find((d) => d.word === 'Sie')?.count ?? 0;
    if (sie + Sie) sieShare = Sie / (sie + Sie);
    for (const d of oldDocs) {
        const k = String(d.word).toLowerCase();
        const prev = old.get(k);
        if (!prev || d.word === k) old.set(k, d.word);
    }
    const cacheFile = `${dir}/de_casing.json`;
    const cache: Record<string, string> = existsSync(cacheFile) ? JSON.parse(readFileSync(cacheFile, 'utf8')) : {};
    const unknown = rows.map(([w]) => w).filter((w) => !old.has(w) && !cache[w]);
    for (let i = 0; i < unknown.length; i += 300) {
        const batch = unknown.slice(i, i + 300);
        const got = await llmCasing(batch);
        for (const w of batch) if (got[w] && got[w].toLowerCase() === w) cache[w] = got[w];
        writeFileSync(cacheFile, JSON.stringify(cache));
        console.error(`de casing ${Math.min(i + 300, unknown.length)}/${unknown.length}`);
    }
    const out: [string, number][] = [];
    for (const [w, n] of rows) {
        if (w === 'sie' && sieShare > 0) {
            out.push(['sie', Math.round(n * (1 - sieShare))], ['Sie', Math.round(n * sieShare)]);
            continue;
        }
        out.push([old.get(w) ?? cache[w] ?? w, n]);
    }
    return out;
}

(async () => {
    const [dir, flag] = process.argv.slice(2);
    const dry = flag === '--dry';
    const c = await MongoClient.connect(process.env.PROD_MONGO_URI!);
    const db = c.db('lexi_drift');
    const wordsCol = db.collection('words');
    for (const lang of LANGS) {
        let rows = clean(lang, parse(`${dir}/${lang}_50k.txt`));
        if (lang === 'de') rows = await germanCasing(db, rows, dir);
        const merged = new Map<string, number>();
        for (const [w, n] of rows) merged.set(w, (merged.get(w) ?? 0) + n);
        const ordered = [...merged].sort((a, b) => b[1] - a[1]);
        const correctness = new Map((await wordsCol.find({lang, correctness: {$exists: true}}, {projection: {word: 1, correctness: 1}}).toArray()).map((d) => [d.word, d.correctness]));
        const docs = ordered.map(([word, count], i) => ({word, count, lang, rank: i + 1, source: 'opensubtitles2018', ...(correctness.has(word) ? {correctness: correctness.get(word)} : {})}));
        const rankOf = new Map(docs.map((d) => [d.word, d.rank]));
        console.error(`${lang}: ${docs.length} words · top: ${docs.slice(0, 12).map((d) => d.word).join(' ')}`);
        if (dry) continue;
        await wordsCol.deleteMany({lang});
        for (let i = 0; i < docs.length; i += 5000) await wordsCol.insertMany(docs.slice(i, i + 5000));
        // rangi definicji i kart zgodne z listą; słowa spoza listy na koniec
        for (const col of ['definitions', 'srs_cards']) {
            const ops = (await db.collection(col).find({lang}, {projection: {word: 1, rank: 1}}).toArray())
                .map((d) => ({updateOne: {filter: {_id: d._id}, update: {$set: {rank: rankOf.get(d.word) ?? 100_000}}}}));
            if (ops.length) await db.collection(col).bulkWrite(ops);
        }
        const outside = await db.collection('definitions').find({lang, rank: 100_000}, {projection: {word: 1}}).toArray();
        if (outside.length) console.error(`  ${lang} definitions not in the new list: ${outside.map((d) => d.word).join(', ')}`);
    }
    await c.close();
})();
