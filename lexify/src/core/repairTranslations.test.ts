import {describe, expect, it} from 'vitest';
import {repairTranslations} from './repairTranslations';
import type {Definition} from '../ports/definition.port';
import type {WordAdapter} from '../ports/word.port';

const EN = new Set(['to', 'the', 'park', 'it', 's', 'a', 'beautiful', 'day']);
const wordStorage = {
    find: async ({word, lang}: {word: string; lang: string}) => (lang === 'en' && EN.has(word) ? {word, lang, rank: 100} : null),
    update: async () => undefined,
} as unknown as WordAdapter;

const def = (en: string): Definition => ({
    word: 'vamos', rank: 42,
    translation: {en: "let's go", de: 'lass uns gehen', es: 'vamos', pl: 'chodźmy', ru: 'давай пойдём'},
    definition: {en: '', de: '', es: '', pl: '', ru: ''},
    examples: [{part_of_speech: 'exclamation', es: '¡Vamos al parque! Es un día hermoso.', en, de: 'Lass uns in den Park gehen!', pl: 'Chodźmy do parku!', ru: 'Давайте пойдём в парк!', image_prompt: ''}],
});

describe('repairTranslations', () => {
    it('asks the LLM only for leaking translations and applies the fix', async () => {
        const prompts: string[] = [];
        const llmClient = {generateText: async (p: string) => {
            prompts.push(p);
            return JSON.stringify({fixes: [{id: '0:en', translation: "Let's go to the park! It's a beautiful day."}]});
        }};
        const fixed = await repairTranslations(def("Vamos to the park! It's a beautiful day."), 'es', {wordStorage, llmClient});
        expect(fixed.examples[0].en).toBe("Let's go to the park! It's a beautiful day.");
        expect(prompts).toHaveLength(1);
        expect(prompts[0]).toContain('id=0:en');
        expect(prompts[0]).not.toContain('id=0:de');
    });

    it('does not call the LLM when translations are clean', async () => {
        const llmClient = {generateText: async () => { throw new Error('should not be called'); }};
        const d = def("Let's go to the park! It's a beautiful day.");
        expect(await repairTranslations(d, 'es', {wordStorage, llmClient})).toBe(d);
    });
});
