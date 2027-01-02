import type {Db, ObjectId} from 'mongodb';
import type {Related} from './related';
import {sentencePool} from './sentences';

type Entry = {lang: string; word: string; rank: number};
type Meaning = Entry & {_id: ObjectId; translation: Record<string, string>};
type Links = Related & {definitionId: ObjectId; nativeLang: string};
const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/ł/g, 'l').trim();
const key = (lang: string, word: string) => lang + ':' + word;
const bare = (lang: string, word: string) => lang === 'de' ? word.replace(/^(der|die|das) /i, '') : word;

export function makeIndex(words: Entry[], definitions: Meaning[], relations: Links[]) {
    const byName = new Map<string, Entry>();
    const meanings = new Map<string, Meaning>();
    const similar = new Map<string, string[]>();
    for (const r of relations) similar.set(String(r.definitionId), r.similar.map(s => s.word));
    for (const w of words) byName.set(key(w.lang, w.word), w);
    for (const d of definitions) {
        const id = key(d.lang, d.word);
        meanings.set(id, d);
        if (!byName.has(id)) byName.set(id, {word: d.word, lang: d.lang, rank: d.rank});
    }
    const entries = [...byName.values()].sort((a,b) => a.rank - b.rank);
    const folded = entries.map(w => fold(w.word));
    const tokens = new Map<string, Meaning[]>();
    for (const d of definitions) {
        const parts = [d.word, ...Object.values(d.translation).flatMap(t => t.split(/[,;/]/))];
        for (const t of new Set(parts.map(fold))) {
            if (!tokens.has(t)) tokens.set(t, []);
            tokens.get(t)!.push(d);
        }
    }
    const resolve = (lang: string, word: string) => {
        const w = bare(lang, word.trim());
        return byName.get(key(lang, w)) ?? byName.get(key(lang, w.toLowerCase())) ??
            byName.get(key(lang, w.charAt(0).toUpperCase() + w.slice(1)));
    };
    return {resolve, search(query: string, langs: string[], offset: number) {
        const q = fold(query);
        if (!q) return {matches: [], more: false};
        const results = new Map<Entry, string>();
        function add(w: Entry | undefined, reason: string) {
            if (w && langs.includes(w.lang) && !results.has(w)) results.set(w, reason);
        }
        // Tłumaczenia i bliskoznaczne są krawędziami, nie przechodzimy przez kolejne znaczenia homonimów.
        const sources = tokens.get(q) ?? [];
        // „iść, wow” nie oznacza, że „wow” jest tłumaczeniem „iść”.
        const direct = sources.filter(d => fold(d.word) === q || Object.values(d.translation).some(t => fold(t) === q));
        for (const lang of langs) add(byName.get(key(lang, query)), 'word');
        for (const d of direct) {
            add(resolve(d.lang, d.word), fold(d.word) === q ? 'word' : 'translation');
            for (const [lang, text] of Object.entries(d.translation))
                for (const t of text.split(/[,;/]/)) add(resolve(lang, t), 'translation');
        }
        for (const d of direct)
            for (const w of similar.get(String(d._id)) ?? []) add(resolve(d.lang, w), 'similar');
        for (const d of sources) add(resolve(d.lang, d.word), 'translation');
        const end = offset + 40;
        for (let i = 0; i < entries.length && results.size <= end; i++)
            if (folded[i].startsWith(q)) add(entries[i], 'prefix');
        const matches = [...results].slice(offset, end).map(([w, reason]) =>
            ({...w, reason, translation: meanings.get(key(w.lang, w.word))?.translation}));
        return {matches, more: results.size > end};
    }};
}

// Jeden odczyt na proces, także gdy kilku uczniów zaczyna pisać równocześnie.
let cache: {db: Db; until: number; index: Promise<ReturnType<typeof makeIndex>>} | undefined;
export function dictionary(db: Db) {
    if (!cache || cache.db !== db || cache.until < Date.now()) {
        const index = Promise.all([
            db.collection<Entry>('words').find({correctness: {$ne: false}}, {projection: {_id: 0, lang: 1, word: 1, rank: 1}}).batchSize(10000).toArray(),
            db.collection<Meaning>('definitions').find({style: 'wordup'}, {projection: {word: 1, lang: 1, rank: 1, translation: 1}}).toArray(),
            db.collection<Links>('word_related').find({}, {projection: {definitionId: 1, 'similar.word': 1}}).toArray(),
        ]).then(([w,d,r]) => makeIndex(w,d,r));
        cache = {db, until: Date.now() + 3600000, index};
        index.catch(() => { if (cache?.index === index) cache = undefined; });
    }
    return cache.index;
}

export async function lookup(db: Db, uid: ObjectId, lang: string, word: string) {
    const {resolve} = await dictionary(db);
    const entry = resolve(lang, word);
    if (!entry) return null;
    const def = await db.collection('definitions').findOne({lang, word: entry.word, style: 'wordup'});
    const nearby = await db.collection('words').find({lang, rank: {$gte: entry.rank - 6, $lte: entry.rank + 6}, word: {$ne: entry.word}, correctness: {$ne: false}},
        {projection: {_id: 0, word: 1, rank: 1}}).sort({rank: 1}).toArray();
    const examples = new Map<string, Record<string,string>>();
    function example(text: string, translations: Record<string,string>) {
        if (!text) return;
        const row = examples.get(text) ?? {};
        for (const l of ['en','pl','ru','es','de']) if (l !== lang && translations[l]) row[l] = translations[l];
        examples.set(text, row);
    }
    const translations = [];
    const related = [];
    if (def) {
        for (const e of def.examples) example(e[lang], e);
        for (const [l, value] of Object.entries<string>(def.translation)) if (l !== lang)
            for (const t of value.split(/[,;/]/).map(s => s.trim()).filter(Boolean))
                translations.push({lang: l, text: t, word: resolve(l,t)?.word});
        for (const r of await db.collection<Links>('word_related').find({definitionId: def._id}).toArray()) {
            const link = <T extends {word:string}>(s:T) => ({...s, link: resolve(lang,s.word)?.word});
            related.push({nativeLang: r.nativeLang, similar: r.similar.map(link), opposite: r.opposite.map(link)});
        }
        const languages = await db.collection('ai_exercises').distinct('nativeLang', {definitionId: def._id, kind: {$in: ['cloze','chunks']}, userId: {$in: [null, uid]}});
        const pools = await Promise.all(languages.flatMap(nativeLang => (['cloze','chunks'] as const).map(async kind =>
            ({nativeLang, rows: await sentencePool(db, {uid, definitionId: def._id, nativeLang, kind})}))));
        for (const {nativeLang, rows} of pools) for (const s of rows) example(s.text, {[nativeLang]: s.translation});
    }
    return {...entry, english: lang === 'en' ? undefined : def?.translation?.en, definition: def?.definition, nearby, translations, related,
        examples: [...examples].map(([text, translations]) => ({text, translations}))};
}
