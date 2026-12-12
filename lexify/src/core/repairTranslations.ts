import {Definition} from "../ports/definition.port";
import {LLMAdapter} from "../ports/llm.port";
import {WordAdapter} from "../ports/word.port";
import {Language} from "./types";
import {findLeaks, Leak} from "./helpers/leak";
import {normalizeLLMToJson} from "./helpers/llm/normalizeLLMToJson";

const LANGS: Language[] = ['en', 'de', 'es', 'pl', 'ru'];
const NAMES: Record<string, string> = {en: 'English', de: 'German', es: 'Spanish', pl: 'Polish', ru: 'Russian'};

type ExampleLeak = {i: number; target: string; leaks: Leak[]};

// Słowo z listy frekwencyjnej języka docelowego to nie przeciek (zapożyczenia: hotel, festival).
// Angielska lista ma 333k pozycji, a jej ogon zawiera obce słowa ("vamos") — bierzemy 30k najczęstszych.
export function knownWordFrom(wordStorage: WordAdapter) {
    return async (lang: string, w: string) => {
        const doc = await wordStorage.find({word: w, lang: lang as Language});
        return Boolean(doc) && (lang !== 'en' || (doc?.rank ?? Infinity) <= 30_000);
    };
}

export async function exampleLeaks(definition: Definition, lang: Language, known: (lang: string, w: string) => Promise<boolean>): Promise<ExampleLeak[]> {
    const out: ExampleLeak[] = [];
    for (const [i, ex] of definition.examples.entries()) {
        for (const target of LANGS) {
            const leaks = await findLeaks({source: ex[lang], sourceLang: lang, translation: ex[target], targetLang: target, word: definition.word, known});
            if (leaks.length) out.push({i, target, leaks});
        }
    }
    return out;
}

// Model czasem zostawia w tłumaczeniu słowa ze źródła ("Vamos to the park!"). Odpowiedź pierwszego zapytania jest
// w cache LLM (po prompcie), więc ponowienie dałoby to samo — zamiast tego osobne zapytanie poprawia tylko wadliwe tłumaczenia.
export async function repairTranslations(definition: Definition, lang: Language, options: {
    wordStorage: WordAdapter,
    llmClient: LLMAdapter,
}): Promise<Definition> {
    const known = knownWordFrom(options.wordStorage);
    const leaks = await exampleLeaks(definition, lang, known);
    if (!leaks.length) return definition;

    const list = leaks.map(({i, target, leaks}) =>
        `- id=${i}:${target} | ${NAMES[lang]} source: "${definition.examples[i][lang]}" | current ${NAMES[target]} translation: "${definition.examples[i][target as Language]}" | problem: ${leaks.map((l) => `${l.kind} ${l.detail}`).join(', ')}`,
    ).join('\n');
    const prompt = `Fix these translations of example sentences. Each one leaves words untranslated from the source language, copies the source, or mixes alphabets/languages.
Write a natural, faithful translation fully in the target language (keep proper names; loanwords only if they are normal in the target language).
${list}
Respond in json, print only json: {"fixes": [{"id": "<id as given>", "translation": "<corrected translation>"}]}`;
    const res = JSON.parse(normalizeLLMToJson(await options.llmClient.generateText(prompt, 'define'))) as {fixes?: {id: string; translation: string}[]};

    const examples = definition.examples.map((ex) => ({...ex}));
    for (const fix of res.fixes ?? []) {
        const [i, target] = String(fix.id).split(':');
        const ex = examples[Number(i)];
        if (!ex || !LANGS.includes(target as Language) || !fix.translation?.trim()) continue;
        ex[target as Language] = fix.translation.trim();
    }
    return {...definition, examples};
}
