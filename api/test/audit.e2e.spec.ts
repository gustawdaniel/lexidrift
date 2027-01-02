import {afterAll, afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {ObjectId, type Db} from 'mongodb';
import {config} from '../src/config';
import {closeDb} from '../src/db';
import {AUDIT_VERSION, auditNext, contradictions, type Content, type Entry, hasOnlyTwin, nextToAudit, personMismatch} from '../src/v2/audit';
import {resetDb, testApp} from './helpers';

const five = (es: string, en: string) => ({en, de: `${en} (de)`, es, pl: `${en} (pl)`, ru: 'слово'});
const content = (es: string, en: string, sentence: string, meaning: string): Content => ({
    translation: five(es, en), definition: five(`d ${en}`, `d ${en}`),
    examples: [{...five(sentence, meaning), part_of_speech: 'x', image_prompt: ''}],
});
const WRONG = content('está', 'is', 'El gato está en casa.', 'The cat is at home.');
const RIGHT = content('esta', 'this', 'Compré esta mesa.', 'I bought this table.');
const DAY = 86_400_000;

let db: Db;
beforeEach(async () => { db = await resetDb(); config.OPENAI_API_KEY = 'test'; });
afterEach(() => { config.OPENAI_API_KEY = ''; vi.unstubAllGlobals(); });
afterAll(async () => { await (await testApp()).close(); await closeDb(); });

async function add(word: string, c: Content, extra: object = {}, daysOld = 0) {
    const _id = new ObjectId(Math.floor((Date.now() - daysOld * DAY) / 1000));
    await db.collection('definitions').insertOne({_id, word, lang: 'es', style: 'wordup', rank: 10, ...c, ...extra});
    return _id;
}
const known = () => true;

// newErrors: błędy, które drugi kontroler widzi w poprawionej wersji
function model({problems, after = RIGHT, newErrors = [], oldErrors = ['wrong word'], common = []}: {common?: string[]; problems: string[]; after?: object; newErrors?: string[]; oldErrors?: string[]}) {
    const prompts: string[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: {body: string}) => {
        const prompt = JSON.parse(init.body).messages[1].content as string;
        prompts.push(prompt);
        const newIsA = prompt.indexOf('Compré esta mesa') < prompt.indexOf('El gato está');
        const [a, b] = newIsA ? [newErrors, oldErrors] : [oldErrors, newErrors];
        const reply = prompt.includes('Two versions') ? {A: {errors: a}, B: {errors: b}}
            : prompt.includes('Which of these glosses') ? {common}
            : prompt.includes('Return the whole entry') ? after
                : prompt.includes('Look for real errors') ? {problems: problems.map((what) => ({severity: 'error', what}))}
                    : {senses: [{sense: 'this', example: 'esta casa'}]};
        return new Response(JSON.stringify({choices: [{message: {content: JSON.stringify(reply)}}]}), {status: 200});
    });
    return prompts;
}
const entry = (_id: ObjectId) => db.collection('definitions').findOne({_id});

describe('dictionary audit', () => {
    it('sees without AI that an entry describes a word with other accents', () => {
        const e = (c: Content) => ({...c, _id: new ObjectId(), word: 'esta', lang: 'es', rank: 1}) as Entry;
        expect(contradictions(e(WRONG))).toHaveLength(2);
        expect(contradictions(e(WRONG))[0]).toContain('"está"');
        expect(contradictions(e(RIGHT))).toEqual([]);
    });

    it('sees that a translation is a verb form of another person', () => {
        const hast = {word: 'hast', lang: 'de', translation: {en: 'has', de: 'hast', es: 'tienes', pl: 'masz', ru: 'имеешь'}};
        const found = personMismatch(hast, {de: ['2sg'], en: ['3sg'], es: ['2sg'], pl: ['2sg'], ru: ['2sg']});
        expect(found).toHaveLength(1);
        expect(found[0]).toContain('English translation "has"');
        // forma pasująca do kilku osób, brak osoby albo śmieci z modelu to nie błąd
        expect(personMismatch(hast, {de: ['2sg'], en: ['1sg', '2sg'], es: [], pl: null, ru: ['x']})).toEqual([]);
        expect(personMismatch(hast, {en: ['3sg']})).toEqual([]);
    });

    it('saves one of two identical translations (reported: hab = "have, have")', async () => {
        const id = await add('esta', WRONG);
        model({problems: ['it describes está'], after: {...RIGHT, translation: {...RIGHT.translation, en: 'this, this', de: 'Ihr, ihr'}}});
        await auditNext(db, known);
        expect((await entry(id))!.translation).toMatchObject({en: 'this', de: 'Ihr, ihr'});
    });

    it('corrects a wrong entry, keeps a copy and removes sentences for the old meaning, but not the learner\'s own', async () => {
        const id = await add('esta', WRONG);
        await add('está', WRONG, {audit: {v: AUDIT_VERSION, at: new Date(), status: 'ok'}});
        await db.collection('ai_exercises').insertMany([{definitionId: id, kind: 'cloze', source: 'everyday'}, {definitionId: id, kind: 'cloze', source: 'own'}, {definitionId: new ObjectId(), kind: 'cloze'}]);
        const prompts = model({problems: ['it describes está']});
        expect(await auditNext(db, known)).toBe(1);
        expect(await entry(id)).toMatchObject({...RIGHT, audit: {status: 'fixed', v: AUDIT_VERSION}});
        expect(prompts.find((p) => p.includes('Look for real errors'))).toContain('"está" = is'); // kontroler widzi sąsiedni wpis
        const [copy] = await db.collection('definition_revisions').find({}).toArray();
        expect(copy).toMatchObject({definitionId: id, status: 'fixed', before: WRONG, after: RIGHT});
        expect(copy.exercises).toHaveLength(1);
        expect((await db.collection('ai_exercises').find({definitionId: id}).toArray()).map((x) => x.source)).toEqual(['own']);
        expect(await db.collection('ai_exercises').countDocuments({})).toBe(2);
        expect(await auditNext(db, known)).toBe(0); // sprawdzone, nie płacimy drugi raz
    });

    it.each([
        ['the second check finds an error in the correction', {newErrors: ['bad example']}],
        ['the second check finds nothing wrong in the old entry', {oldErrors: []}],
        ['the correction describes the other word again', {after: WRONG}],
        ['the correction loses a true meaning', {common: ['is']}],
        ['the correction has a wrong structure', {after: {translation: {en: 'this'}}}],
    ])('leaves the entry alone and writes it down when %s', async (_name, p) => {
        const id = await add('esta', WRONG);
        model({problems: ['x'], ...p});
        await auditNext(db, known);
        expect(await entry(id)).toMatchObject({...WRONG, audit: {status: 'disputed'}});
        expect(await db.collection('definition_revisions').findOne({})).toMatchObject({status: 'disputed', word: 'esta'});
    });

    it.each([
        ['Tú eres mi amigo.', 'tu', 'es', true], ['Tu casa es grande.', 'tu', 'es', false], ['Tú y tu casa.', 'tu', 'es', false],
        ['Kann ich Ihnen helfen?', 'ihnen', 'de', true], ['Ihnen gefällt es.', 'ihnen', 'de', false], ['Er geht.', 'gehen', 'de', false],
    ])('"%s" has only a twin of "%s" (%s): %s', (sentence, word, lang, expected) => expect(hasOnlyTwin(sentence, word, lang)).toBe(expected));

    it('keeps the sentences when no meaning was removed', async () => {
        const id = await add('esta', content('esta', 'this', 'El gato está en casa.', 'The cat is at home.'));
        await db.collection('ai_exercises').insertOne({definitionId: id, kind: 'cloze', source: 'everyday'});
        model({problems: ['the example has another word']});
        await auditNext(db, known);
        expect((await entry(id))!.audit.status).toBe('fixed');
        expect(await db.collection('ai_exercises').countDocuments({definitionId: id})).toBe(1);
    });

    it('does not let a German word take the meaning of its capitalised twin', async () => {
        const de = (en: string, sentence: string, meaning: string): Content => ({...content('ihnen', en, 'x', meaning), translation: {...five('ihnen', en), de: 'ihnen'}, examples: [{...five('x', meaning), de: sentence, part_of_speech: 'x', image_prompt: ''}]});
        const before = de('them', 'Ich gab ihnen das Buch.', 'I gave them the book.');
        const id = await add('ihnen', before, {lang: 'de'});
        model({problems: ['x'], after: de('you (formal)', 'Kann ich Ihnen helfen?', 'Can I help you?')});
        await auditNext(db, known);
        expect(await entry(id)).toMatchObject({...before, audit: {status: 'disputed'}});
        expect((await db.collection('definition_revisions').findOne({}))!.why).toContain('other accents or capitals');
    });

    it('a failed AI call marks nothing as checked', async () => {
        const id = await add('esta', WRONG);
        vi.stubGlobal('fetch', async () => new Response('down', {status: 500}));
        await expect(auditNext(db, known)).rejects.toThrow();
        expect((await entry(id))!.audit).toBeUndefined();
    });

    it('order: new entries, then words somebody learns, then the rest; old ones have a daily limit and come back', async () => {
        const words = async () => (await nextToAudit(db, new Date(), 1, 150)).map((e) => e.word);
        const mark = (word: string, at = new Date()) => db.collection('definitions').updateOne({word}, {$set: {audit: {v: AUDIT_VERSION, at, status: 'ok'}}});
        await add('rest', RIGHT, {rank: 1}, 30);
        const learned = await add('learned', RIGHT, {rank: 500}, 30);
        await db.collection('srs_cards').insertOne({definitionId: learned, userId: new ObjectId()});
        await add('new', RIGHT, {rank: 9000});
        expect(await words()).toEqual(['new']);
        await mark('new');
        expect(await nextToAudit(db)).toEqual([]); // domyślnie w tle tylko nowe: przegląd starych jest płatny
        expect(await words()).toEqual(['learned']);
        await mark('learned');
        expect(await words()).toEqual(['rest']);
        await mark('rest', new Date(Date.now() - 200 * DAY));
        expect(await words()).toEqual(['rest']);
        await db.collection('definitions').insertMany(Array.from({length: 150}, (_, i) => ({word: `w${i}`, lang: 'es', style: 'wordup', audit: {v: AUDIT_VERSION, at: new Date(), status: 'ok'}})));
        expect(await words()).toEqual([]);
        await add('newer', RIGHT);
        expect(await words()).toEqual(['newer']); // nowe mają własny, większy limit
    });
});
