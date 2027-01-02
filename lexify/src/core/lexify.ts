import {Language, LanguageVocative, Style} from "./types";
import {Definition, DefinitionAdapter, DefinitionRecord, DefinitionSelector} from "../ports/definition.port";
import {LLMAdapter} from "../ports/llm.port";
import z from "zod";
import {normalizeLLMToJson} from "./helpers/llm/normalizeLLMToJson";
import {LoggerAdapter} from "../ports/logger.port";
import {WordAdapter} from "../ports/word.port";
import {checkCorrectness} from "./checkCorrectness";
import { getLanguageVocative } from "./helpers/llm/getLanguageVocative";
import {repairTranslations} from "./repairTranslations";
import {uniqueSenses} from "./uniqueSenses";

export function renderPrompt(selector: DefinitionSelector): string {
    // todo: specify that image prompt should emphasise word in the example
    // The photo will be used to determine the meaning of the word by someone who is not familiar with it.
    return `using ${selector.style} style define ${getLanguageVocative(selector.lang).toLocaleLowerCase()} word "${selector.word}", next to definition and example add prompt that ilustrate example in flux model, you can give one ore more examples, respond in json, print only json, nothing more, structure:

{
  "word": "",
  "translation": {
    "en": "",
    "de": "",
    "es": "",
    "pl": "",
    "ru": "",
  },
  "definition": {
    "en": "",
    "de": "",
    "es": "",
    "pl": "",
    "ru": "",
  },
  "examples": [{
    "part_of_speech": "",
    "en": "",
    "de": "",
    "es": "",
    "pl": "",
    "ru": "",
    "image_prompt": ""
  }]
}

Rules:
- Define exactly the spelling "${selector.word}", accents included: Spanish "tu" is "your" (not "tú", you), "esta" is "this" (not "está", is), "si" is "if" (not "sí", yes).
- Order senses by how often a native speaker meets them in everyday speech and writing. "${selector.word}" may be an inflected form (Spanish "era" is far more often "it was" than "an era"; English "can" is "be able to" before "a metal container"): the most frequent use comes first, whatever its part of speech.
- "translation": the 1 to 3 most frequent senses, separated by ", ", most frequent first. One sense is enough when the word really has one; never add rare, archaic, technical or offensive senses, never list near-synonyms of the same sense. In the entry for the word's own language give the word itself.
- "definition": cover the same senses in the same order, one short sentence each, plain words, max 40 words in total. Do not use the defined word inside its definition in its own language.
- "examples": one per sense, in the same order, so the first example shows the most frequent use; "part_of_speech" is the part of speech in that example. The example in the word's own language must contain exactly "${selector.word}", not another form of it.`;
}

export const definitionValidator = z.object({
    word: z.string(),
    translation: z.object({
        en: z.string().transform(uniqueSenses),
        de: z.string().transform(uniqueSenses),
        es: z.string().transform(uniqueSenses),
        pl: z.string().transform(uniqueSenses),
        ru: z.string().transform(uniqueSenses),
    }),
    definition: z.object({
        en: z.string(),
        de: z.string(),
        es: z.string(),
        pl: z.string(),
        ru: z.string(),
    }),
    examples: z.array(z.object({
        part_of_speech: z.string(),
        en: z.string(),
        de: z.string(),
        es: z.string(),
        pl: z.string(),
        ru: z.string(),
        image_prompt: z.string(),
    })),
    rank: z.number(),
});

export async function lexify(word: string, lang: Language, style: Style, options: {
    wordStorage: WordAdapter,
    definitionStorage: DefinitionAdapter,
    llmClient: LLMAdapter,
    logger: LoggerAdapter
}): Promise<DefinitionRecord> {
    const startTime = Date.now();
    const selector: DefinitionSelector = {word, lang, style};

    const checkedWord = await checkCorrectness(word, lang, {wordStorage: options.wordStorage, llmClient: options.llmClient, logger: options.logger});

    if(!checkedWord.correctness) {
        throw new Error(`Word ${word} is incorrect in ${lang}.`);
    }

    const existingDefinitionRecord = await options.definitionStorage.find(selector);
    console.log('definitionRecord',existingDefinitionRecord);

    if (existingDefinitionRecord) {
        options.logger.logCacheHit(JSON.stringify(selector), 'define.mongo', 'dev', Date.now() - startTime);
        return existingDefinitionRecord;
    }

    const llmResponse = await options.llmClient.generateText(
        renderPrompt(selector), 'define'
    );
    const cleanedLlmResponse = normalizeLLMToJson(llmResponse);
    const uncheckedDefinition = {...JSON.parse(cleanedLlmResponse), rank: checkedWord.rank};

    const parsed: Definition = definitionValidator.parse(uncheckedDefinition);
    // tłumaczenia przykładów z nieprzetłumaczonymi słowami ("Vamos to the park!") poprawiamy przed zapisem
    const definition: Definition = await repairTranslations(parsed, lang, {wordStorage: options.wordStorage, llmClient: options.llmClient})
        .catch((e) => {
            options.logger.logAction(`repairTranslations failed: ${(e as Error).message}`, 'define', 'dev', 0);
            return parsed;
        });
    const newDefinitionRecord: DefinitionRecord = {...definition, ...selector};

    await options.definitionStorage.save(newDefinitionRecord);

    return newDefinitionRecord;
}