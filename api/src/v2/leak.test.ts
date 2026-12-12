import {describe, expect, it} from 'vitest';
import {findLeaks} from './leak';

const EN = new Set(['to', 'the', 'park', 'it', 's', 'a', 'beautiful', 'day', 'festival', 'hotel', 'he', 'mr', 'was', 'kind']);
const DE = new Set(['festival', 'die', 'leute']);
const known = (lang: string, w: string) => (lang === 'en' ? EN : lang === 'de' ? DE : new Set<string>()).has(w);
const kinds = async (source: string, sl: string, translation: string, tl: string, word?: string) =>
    (await findLeaks({source, sourceLang: sl, translation, targetLang: tl, word, known})).map((l) => `${l.kind}:${l.detail}`);

describe('findLeaks', () => {
    it('catches an untranslated source word', async () => {
        expect(await kinds('¡Vamos al parque! Es un día hermoso.', 'es', "Vamos to the park! It's a beautiful day.", 'en', 'vamos')).toEqual(['word:Vamos']);
        expect(await kinds('Los muchachos jugaron.', 'es', 'The muchachos played.', 'en')).toEqual(['word:muchachos']);
    });
    it('catches a copied translation and foreign letters', async () => {
        expect(await kinds('Das Auto ist schnell.', 'de', 'Das Auto ist schnell.', 'en')).toEqual(['identical:Das Auto ist schnell.']);
        expect(await kinds('La señora nos saludó.', 'es', 'The señora greeted us.', 'en')).toEqual(['chars:señora', 'word:señora']);
    });
    it('catches latin words in russian and cyrillic elsewhere', async () => {
        expect(await kinds('The ballerina spun gracefully.', 'en', 'Балерина gracefully кружилась.', 'ru')).toEqual(['script:gracefully', 'word:gracefully']);
        expect(await kinds('Ну, посмотрим.', 'ru', "Ну, let's see.", 'en')).toEqual(['chars:Ну']);
    });
    it('ignores loanwords, proper names and correct translations', async () => {
        expect(await kinds('La gente celebraba el festival.', 'es', 'Die Leute feierten das Festival.', 'de')).toEqual([]);
        expect(await kinds('El Sr. García fue amable.', 'es', 'Mr. García was kind.', 'en')).toEqual([]);
        expect(await kinds('Mi casa es grande.', 'es', 'My house is big.', 'en')).toEqual([]);
    });
});
