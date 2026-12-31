// Słowa bliskie i przeciwne z opisem różnicy (rich / wealthy / well-off). Treść piszemy sami, raz na słowo i język objaśnień,
// a druga kontrola wyrzuca pozycje nieprawdziwe: zła różnica uczy gorzej niż jej brak.
import type {Db, ObjectId} from 'mongodb';
import {config} from '../config';
import {chatJson, hasToken, langName, normalize} from './ai';

const MAX_SIMILAR = 3;
const MAX_OPPOSITE = 2;

export interface SimilarWord {
    word: string;
    meaning: string;
    difference: string; // kiedy to słowo, a kiedy słowo z karty
    example: string;
    translation: string;
    source?: {id: string; author: string}; // zdanie z Tatoeba (CC BY 2.0): licencja wymaga podania autora
}
export interface OppositeWord {word: string; meaning: string}
export interface Related {similar: SimilarWord[]; opposite: OppositeWord[]}
type RawSimilar = Partial<SimilarWord> & {form?: string};
export interface RawRelated {similar?: RawSimilar[]; opposite?: Partial<OppositeWord>[]}
interface RelatedDoc extends Related {definitionId: ObjectId; nativeLang: string; meaning: string; model: string; createdAt: Date}

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

// Zostaje tylko to, co da się pokazać: inne słowo niż na karcie, bez powtórek, z opisem i zdaniem, w którym naprawdę występuje
export function cleanRelated(raw: RawRelated, word: string): Related {
    const seen = new Set([normalize(word)]);
    const fresh = (w: string) => {
        const key = normalize(w);
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
    };
    const similar = (Array.isArray(raw.similar) ? raw.similar : []).flatMap((s): SimilarWord[] => {
        const it = {word: text(s.word, 60), meaning: text(s.meaning, 80), difference: text(s.difference, 300), example: text(s.example, 200), translation: text(s.translation, 200)};
        const form = text(s.form, 60) || it.word;
        // przykład ma uczyć tego słowa, a nie jeszcze raz słowa z karty ("an der Wand" przy "auf")
        const used = hasToken(it.example, form) && normalize(form) !== normalize(word);
        return it.meaning && it.difference && it.translation && used && fresh(it.word) ? [it] : [];
    });
    const opposite = (Array.isArray(raw.opposite) ? raw.opposite : []).flatMap((o): OppositeWord[] => {
        const it = {word: text(o.word, 60), meaning: text(o.meaning, 80)};
        return it.meaning && fresh(it.word) ? [it] : [];
    });
    return {similar, opposite};
}

const STRONG = {model: config.STORY_MODEL, temperature: null, effort: 'low'} as const;

export async function generateRelated(p: {word: string; lang: string; nativeLang: string; meaning: string}): Promise<Related> {
    const lang = langName(p.lang);
    const native = langName(p.nativeLang);
    const meaning = p.lang === p.nativeLang ? `a very short simple ${lang} paraphrase` : `1-3 words in ${native}`;
    const raw = await chatJson<RawRelated>(
        'You are an experienced language teacher who explains the differences between words simply and exactly. Reply with JSON only.',
        `The learner studies the ${lang} word "${p.word}" in this meaning: ${p.meaning}.
"similar": up to ${MAX_SIMILAR + 1} ${lang} words a learner could use instead of it or confuse with it in this meaning: true synonyms first, then near-synonyms that differ in strength, formality, situation or grammar (for a function word: words with a neighbouring job, like Spanish "por" and "para"). Common words in dictionary form (German nouns with their article), no rare or dated ones, no other spelling or inflected form of "${p.word}".
For each: "meaning": ${meaning}. "difference": in ${native}, one or two short sentences (max 30 words) saying when to use this word and when "${p.word}"; concrete and practical, never just "more formal" without saying where, and say so plainly when they are interchangeable. "example": one natural everyday ${lang} sentence (max 10 words) that uses this similar word itself (not "${p.word}") where it is the better choice. "form": the exact form of the word as it stands in the example. "translation": the example in natural ${p.lang === p.nativeLang ? `simpler ${lang}` : native}.
"opposite": up to ${MAX_OPPOSITE} real ${lang} antonyms of this meaning, the same part of speech as "${p.word}", each with "meaning": ${meaning}.
An empty list is a good answer when nothing fits. Never force a weak synonym or antonym: most nouns, pronouns and prepositions have no antonym.
Return JSON: {"similar": [{"word": "", "meaning": "", "difference": "", "example": "", "form": "", "translation": ""}], "opposite": [{"word": "", "meaning": ""}]}`,
        STRONG,
    );
    const found = cleanRelated(raw, p.word);
    if (!found.similar.length && !found.opposite.length) return found;
    const {bad} = await chatJson<{bad?: string[]}>(
        `You are a strict native ${lang} editor checking a dictionary for learners. Reply with JSON only.`,
        `Headword: "${p.word}" (${lang}), meaning: ${p.meaning}.
${JSON.stringify(found)}
List every "word" whose entry must be removed because of a real error: the word does not exist or is not ${lang}; its "meaning" or "translation" is wrong; the "difference" states something untrue about either word; the "example" has a grammar mistake, sounds unnatural or does not contain that word (in any form); an item in "opposite" is not a real antonym of this meaning or is another part of speech. Style and possible better choices are not errors.
Return JSON: {"bad": ["<word exactly as written>"]}`,
        STRONG,
    );
    if (!Array.isArray(bad)) throw new Error(`AI did not check the words related to "${p.word}"`);
    const drop = new Set(bad.map((w) => normalize(String(w))));
    const ok = (it: {word: string}) => !drop.has(normalize(it.word));
    return {similar: found.similar.filter(ok).slice(0, MAX_SIMILAR), opposite: found.opposite.filter(ok).slice(0, MAX_OPPOSITE)};
}

export async function ensureRelatedIndexes(db: Db): Promise<void> {
    await db.collection('word_related').createIndex({definitionId: 1, nativeLang: 1}, {unique: true});
}

const running = new Map<string, Promise<Related>>();

// Znaczenie jest częścią zapisu: po poprawce w słowniku opis powstaje od nowa
export async function relatedWords(db: Db, p: {definitionId: ObjectId; word: string; lang: string; nativeLang: string; meaning: string}): Promise<Related> {
    const col = db.collection<RelatedDoc>('word_related');
    const key = {definitionId: p.definitionId, nativeLang: p.nativeLang};
    const saved = await col.findOne(key);
    if (saved && saved.meaning === p.meaning) return {similar: saved.similar, opposite: saved.opposite};
    const id = `${p.definitionId.toHexString()}:${p.nativeLang}:${p.meaning}`;
    const job = running.get(id) ?? (async () => {
        const made = await generateRelated(p);
        await col.updateOne(key, {$set: {...made, meaning: p.meaning, model: config.STORY_MODEL, createdAt: new Date()}}, {upsert: true});
        return made;
    })().finally(() => running.delete(id));
    running.set(id, job);
    return job;
}
