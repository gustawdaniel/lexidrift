import {expect, it} from 'vitest';
import {addressOf, choosesAddress, withAddress, withCasual} from './address';

it.each([
    ['es', '___ tiene razón.', 'Usted', 'You are right.', 'formal'],
    ['es', '___ tienes razón.', 'Tú', 'You are right.', 'informal'],
    ['es', '¿Cómo están ___?', 'uds', 'How are you all?', 'plural'],
    ['es', '¿Cómo ___ hoy?', 'estás', 'How are you today?', 'informal'],
    ['es', '¿Dónde está ___ coche?', 'su', 'Where is your car?', 'formal'],
    ['es', 'Ella lleva ___ libro.', 'su', 'She takes her book.', null],
    ['es', '___ hermano te busca.', 'Su', 'Her brother is looking for you.', null],
    ['es', '¿___ quieres?', 'Qué', 'What do you want?', null],
    ['de', 'Kennen ___ diesen Ort?', 'Sie', 'Do you know this place?', 'formal'],
    ['de', '___ sind hier.', 'Sie', 'They are here.', null],
    ['de', '___ liebt dich.', 'Sie', 'She loves you.', null],
    ['de', 'Habt ihr ___ schon getroffen?', 'Sie', 'Have you already met her?', null],
    ['de', 'Hast du ___?', 'sie', 'Do you have them?', null],
    ['de', '___ seid herzlich willkommen.', 'Ihr', 'You are warmly welcome.', 'plural'],
    ['de', 'Ist das ___ Hund?', 'Ihr', 'Is this your dog?', 'formal'],
    ['de', 'Haben Sie ___ Pass dabei?', 'Ihren', 'Do you have your passport?', 'formal'],
    ['de', 'Ich gebe ___ das Buch.', 'ihr', 'I give her the book.', null],
    ['ru', '___ правы!', 'Вы', 'You are right!', 'formalOrPlural'],
    ['ru', 'Это ___ дом.', 'твой', 'This is your house.', 'informal'],
])('%s: "%s" + %s = %s → %s', (lang, sentence, answer, translation, expected) => {
    expect(addressOf(lang, sentence, answer, translation)).toBe(expected);
});

it('adds the note only to English translations of other languages', () => {
    const s = {sentence: '___ tiene razón.', answer: 'Usted', translation: 'You are right.'};
    expect(withAddress('es', 'en', s)).toBe('You are right. (formal)');
    expect(withAddress('es', 'pl', {...s, translation: 'Ma pan rację.'})).toBe('Ma pan rację.');
    expect(withAddress('en', 'en', {sentence: '___ are right.', answer: 'You', translation: 'You are correct.'})).toBe('You are correct.');
});

it('says that a casual short form is wanted, so that "habe" is not the obvious answer (reported: hab)', () => {
    const s = {sentence: 'Ich ___ zwei Äpfel.', answer: 'hab', translation: 'I have two apples.'};
    expect(withAddress('de', 'en', s)).toBe('I have two apples. (casual short form)');
    expect(withAddress('de', 'pl', {...s, translation: 'Mam dwa jabłka.'})).toBe('Mam dwa jabłka. (casual short form)');
    expect(withCasual('de', {...s, translation: withAddress('de', 'en', s)})).toBe('I have two apples. (casual short form)');
    expect(withAddress('de', 'en', {...s, answer: 'habe'})).toBe('I have two apples.');
    expect(withAddress('de', 'en', {sentence: '___ Geduld!', answer: 'Hab', translation: 'Be patient!'})).toBe('Be patient!');
});

it('knows which words need a sentence that shows who is spoken to', () => {
    expect([choosesAddress('es', 'usted'), choosesAddress('de', 'Sie'), choosesAddress('ru', 'вы')]).toEqual([true, true, true]);
    expect([choosesAddress('es', 'casa'), choosesAddress('de', 'sie'), choosesAddress('en', 'you')]).toEqual([false, false, false]);
});
