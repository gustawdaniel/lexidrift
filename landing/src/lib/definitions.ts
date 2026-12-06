// Definicje słów (te same, z których uczy aplikacja) — źródło podstron /{lang}/word/{słowo}/ na landingu.
import {MongoClient} from "mongodb";
import {config} from "./config.ts";
import type {Language} from "./types.ts";

export interface Example extends Partial<Record<Language, string>> {
    part_of_speech?: string;
    image_prompt?: string;
}

export interface Definition {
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
let loaded: Promise<Definition[]> | null = null;

// raz na build; przy duplikatach (np. "Ich" i "ich") zostaje częstsze słowo
export function getDefinitions(): Promise<Definition[]> {
    loaded ??= (async () => {
        await client.connect();
        const rows = await client.db(config.mongo.dbName).collection("definitions")
            .find({style: "wordup"}, {projection: {_id: 0, word: 1, lang: 1, rank: 1, translation: 1, definition: 1, examples: 1}})
            .sort({lang: 1, rank: 1})
            .toArray() as unknown as Definition[];
        const seen = new Set<string>();
        return rows.filter((d) => {
            const key = `${d.lang}:${wordSlug(d.word)}`;
            if (!d.word || seen.has(key)) return false;
            seen.add(key);
            return true;
        });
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
