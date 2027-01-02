// Pełne listy frekwencyjne (OpenSubtitles 2018, ok. 1,5 mln form na język) do odczytu rangi słów spoza `words`.
// Świadomie osobno: `words` (top 50k) to skala mapy słów, modelu i wyboru nowych słów, a dalej są głównie odmiany, nazwiska i literówki.
// Lista leży w `frequency_lists` w spakowanych paczkach wybieranych skrótem słowa, więc odczyt to jeden mały dokument.
// Rangę mają tylko pojedyncze słowa: co jest zwrotem, byłoby arbitralną decyzją.
import {createHash} from 'node:crypto';
import {promisify} from 'node:util';
import {gunzip, gzipSync} from 'node:zlib';
import {Binary, type Db} from 'mongodb';

const unzip = promisify(gunzip);
export const UNRANKED = 100_000; // zastępcza ranga, którą lexify daje słowom spoza `words`
const BUCKETS = 512;
const MIN_COUNT = 3; // słowa widziane raz lub dwa w całych napisach to głównie literówki, a ich ranga jest przypadkowa
const SINGLE_WORD = /^\p{L}[\p{L}'’-]*$/u;
const SINGLE_LETTERS: Record<string, Set<string>> = {
    en: new Set(['a', 'I']), de: new Set(), es: new Set(['a', 'y', 'o', 'e', 'u']),
    ru: new Set(['я', 'в', 'с', 'и', 'к', 'у', 'о', 'а']), pl: new Set(['w', 'z', 'i', 'a', 'o', 'u']),
};
// Map zamiast zwykłego obiektu — chroni przed kolizją z Object.prototype (np. "constructor" w *_full.txt)
const EN_CONTRACTIONS = new Map<string, string>([
    ['don', "don't"], ['didn', "didn't"], ['doesn', "doesn't"], ['isn', "isn't"], ['wasn', "wasn't"], ['aren', "aren't"], ['weren', "weren't"],
    ['couldn', "couldn't"], ['wouldn', "wouldn't"], ['shouldn', "shouldn't"], ['haven', "haven't"], ['hasn', "hasn't"], ['hadn', "hadn't"],
    ['ain', "ain't"], ['mustn', "mustn't"], ['needn', "needn't"],
]);

export function parseList(text: string): [string, number][] {
    return text.split('\n').filter(Boolean).map((line) => {
        const i = line.lastIndexOf(' ');
        return [line.slice(0, i), Number(line.slice(i + 1))] as [string, number];
    }).filter(([w, n]) => w && Number.isFinite(n));
}

// To samo czyszczenie dla top 50k i pełnej listy, żeby rangi były na jednej skali
export function cleanList(lang: string, rows: [string, number][]): [string, number][] {
    const out = new Map<string, number>();
    for (let [w, n] of rows) {
        if (w.startsWith("'") || !SINGLE_WORD.test(w)) continue;
        if (lang === 'en') {
            if (w === 'i') w = 'I';
            w = EN_CONTRACTIONS.get(w) ?? w;
        }
        if ([...w].length === 1 && !SINGLE_LETTERS[lang].has(w)) continue;
        out.set(w, (out.get(w) ?? 0) + n);
    }
    return [...out];
}

interface ListPart {_id: string; data: Binary}
const keyOf = (word: string) => word.toLowerCase().replace(/’/g, "'");
const partOf = (lang: string, key: string) => `${lang}:${createHash('sha1').update(key).digest().readUInt16BE(0) % BUCKETS}`;

export async function saveFullList(db: Db, lang: string, rows: [string, number][]): Promise<{words: number; bytes: number}> {
    const parts = new Map<string, string[]>();
    const seen = new Set<string>();
    for (const [i, [word, count]] of cleanList(lang, rows).sort((a, b) => b[1] - a[1]).entries()) {
        if (count < MIN_COUNT) break;
        const key = keyOf(word);
        if (seen.has(key)) continue;
        seen.add(key);
        const id = partOf(lang, key);
        const part = parts.get(id);
        if (part) part.push(`${key} ${i + 1}`); else parts.set(id, [`${key} ${i + 1}`]);
    }
    const docs = [...parts].map(([_id, lines]) => ({_id, data: new Binary(gzipSync(lines.join('\n'), {level: 9}))}));
    for (let i = 0; i < docs.length; i += 64) {
        await db.collection<ListPart>('frequency_lists').bulkWrite(docs.slice(i, i + 64).map(({_id, data}) => ({updateOne: {filter: {_id}, update: {$set: {data}}, upsert: true}})));
    }
    return {words: seen.size, bytes: docs.reduce((s, d) => s + d.data.length(), 0)};
}

// Rangi podanych słów w pełnej liście; brak w wyniku = słowa tam nie ma albo to zwrot z kilku słów
export async function fullRanks(db: Db, lang: string, words: string[]): Promise<Map<string, number>> {
    const single = [...new Set(words)].filter((w) => SINGLE_WORD.test(w));
    const out = new Map<string, number>();
    if (!single.length) return out;
    const docs = await db.collection<ListPart>('frequency_lists').find({_id: {$in: [...new Set(single.map((w) => partOf(lang, keyOf(w))))]}}).toArray();
    const ranks = new Map<string, number>();
    const wanted = new Set(single.map(keyOf));
    for (const doc of docs) {
        for (const line of (await unzip(doc.data.buffer)).toString('utf8').split('\n')) {
            const at = line.lastIndexOf(' ');
            const key = line.slice(0, at);
            if (wanted.has(key)) ranks.set(key, Number(line.slice(at + 1)));
        }
    }
    for (const w of single) {
        const rank = ranks.get(keyOf(w));
        if (rank) out.set(w, rank);
    }
    return out;
}

// Nowa karta słowa spoza `words` dostaje z lexify zastępczą rangę; od rangi zależy kolejność powtórek, więc wpisujemy prawdziwą
export async function rankDefinition(db: Db, lang: string, word: string): Promise<void> {
    const col = db.collection('definitions');
    if (!(await col.findOne({lang, word, rank: UNRANKED}, {projection: {_id: 1}}))) return;
    const rank = (await fullRanks(db, lang, [word])).get(word);
    if (rank) await col.updateMany({lang, word, rank: UNRANKED}, {$set: {rank}});
}
