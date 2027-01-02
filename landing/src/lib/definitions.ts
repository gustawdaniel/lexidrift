// Definicje słów (te same, z których uczy aplikacja) — źródło podstron /{lang}/word/{słowo}/ na landingu.
import {MongoClient} from "mongodb";
import {config} from "./config.ts";
import type {Language} from "./types.ts";

export interface Example extends Partial<Record<Language, string>> {
    part_of_speech?: string;
    image_prompt?: string;
}

interface RelatedWord {
    word: string;
    meaning: string;
    difference?: string;
    example?: string;
    translation?: string;
    source?: {author: string; id: string};
}

export interface Definition {
    relations?: {nativeLang: Language; similar: RelatedWord[]; opposite: RelatedWord[]}[];
    word: string;
    lang: Language;
    rank: number;
    translation: Partial<Record<Language, string>>;
    definition: Partial<Record<Language, string>>;
    examples: Example[];
}

export const LANG_NAME: Record<Language, string> = {en: "English", de: "German", es: "Spanish", pl: "Polish", ru: "Russian"};
export const LANG_FLAG: Record<Language, string> = {en: "🇬🇧", de: "🇩🇪", es: "🇪🇸", pl: "🇵🇱", ru: "🇷🇺"};
// kolejność języków na stronach (najpierw angielski — UI landingu jest po angielsku)
export const LANG_ORDER: Language[] = ["en", "es", "de", "ru", "pl"];

// adres podstrony: małe litery (macOS przy buildzie nie odróżnia "Ich" od "ich"), znaki spoza ASCII zakodowane
export const wordSlug = (word: string) => word.toLocaleLowerCase();
export const wordPath = (lang: Language, word: string) => `/${lang}/word/${encodeURIComponent(wordSlug(word))}/`;

const client = new MongoClient(config.mongo.uri);
const pages = new Set<string>();
export function linkedWord(lang: Language, text: string) {
    const path = wordPath(lang, text);
    if (pages.has(path)) return path;
    const bare = wordPath(lang, text.replace(/^(der|die|das) /i, ''));
    return lang === 'de' && pages.has(bare) ? bare : undefined;
}

let loaded: Promise<Definition[]> | null = null;

// raz na build; przy duplikatach (np. "Ich" i "ich") zostaje częstsze słowo
export function getDefinitions(): Promise<Definition[]> {
    loaded ??= (async () => {
        await client.connect();
        const db = client.db(config.mongo.dbName);
        const rows = await db.collection("definitions")
            .find({style: "wordup"}, {projection: {word: 1, lang: 1, rank: 1, translation: 1, definition: 1, examples: 1}})
            .sort({lang: 1, rank: 1})
            .toArray() as unknown as (Definition & {_id: unknown})[];
        const byId = new Map(rows.map(d => [String(d._id), d]));
        for await (const r of db.collection('word_related').find({})) {
            const d = byId.get(String(r.definitionId));
            if (d) (d.relations ??= []).push({nativeLang: r.nativeLang, similar: r.similar, opposite: r.opposite});
        }
        // Na stronę publiczną trafiają wyłącznie wspólne ćwiczenia, bez tematów i tekstów uczniów.
        for await (const r of db.collection('ai_exercises').find({
            userId: null, source: {$in: [null, 'everyday']}, kind: {$in: ['cloze', 'chunks']}
        }, {projection: {exercise: 1, definitionId: 1, nativeLang: 1, kind: 1}})) {
            const d = byId.get(String(r.definitionId));
            if (!d || !LANG_ORDER.includes(r.nativeLang)) continue;
            const e = r.exercise;
            const items = r.kind === 'chunks' ? e.chunks : [{text: e.sentence.replace('___', e.answer), translation: e.translation}];
            for (const {text, translation} of items) {
                if (!text || text.includes('___')) continue;
                let example = d.examples.find(x => x[d.lang] === text);
                if (!example) {
                    example = {[d.lang]: text};
                    d.examples.push(example);
                }
                if (translation) example[r.nativeLang as Language] ??= translation;
            }
        }
        const seen = new Set<string>();
        return rows.filter((d) => {
            const key = `${d.lang}:${wordSlug(d.word)}`;
            if (!d.word || seen.has(key)) return false;
            seen.add(key);
            pages.add(wordPath(d.lang, d.word));
            return true;
        }).map(({_id, ...d}) => d);
    })();
    return loaded;
}

export function partOfSpeech(d: Definition): string | null {
    return d.examples.find((e) => e.part_of_speech)?.part_of_speech ?? null;
}

// tekst przycięty na granicy słowa (opisy w wynikach wyszukiwania)
export function shortText(text: string | undefined, max = 155): string {
    if (!text) return "";
    return text.length <= max ? text : `${text.slice(0, max - 1).replace(/\s+\S*$/, "")}…`;
}
