// Niemiecka lista frekwencyjna (z napisów) liczy "Es" z początku zdania osobno od "es". Dla ucznia to jedno słowo,
// więc nie dajemy drugiej karty. Osobno zostają prawdziwe pary: rzeczownik obok innej części mowy (Essen/essen) i sie/Sie.

export interface CaseWord {
    word: string;
    examples: {part_of_speech?: string}[]; // jeden przykład na znaczenie, od najczęstszego
}

const KEEP_APART = new Set(['sie']);

// \b, bo "pronoun" zawiera "noun"
const isNoun = (pos: string | undefined) => /\bnoun\b/i.test(pos ?? '');

const isCapitalisedNoun = (w: CaseWord) => w.word[0] !== w.word[0]?.toLowerCase() && isNoun(w.examples?.[0]?.part_of_speech);

// "definite article / pronoun" → każda część musi pasować; "possessive pronoun, determiner" już nie
const isGrammarPos = (pos: string | undefined) => (pos ?? '').split(/[/,;&]|\bor\b|\band\b/i)
    .every((part) => /\b(pronoun|article|conjunction)\b/i.test(part));

// Zaimek, rodzajnik albo spójnik we wszystkich znaczeniach. gpt-4o potrafi opisać "Ich" i "Es" jako rzeczownik,
// a uczyć się tego osobno nie warto. Bez przyimków, określników i czasowników: Dank/dank, Paar/paar, Sein/sein to różne słowa.
const isGrammarWord = (w: CaseWord) => Boolean(w.examples?.length) && w.examples.every((e) => isGrammarPos(e.part_of_speech));

export function isCaseDuplicate(lang: string, a: CaseWord, b: CaseWord): boolean {
    if (lang !== 'de' || a.word === b.word) return false;
    const lower = a.word.toLowerCase();
    if (lower !== b.word.toLowerCase() || KEEP_APART.has(lower)) return false;
    const apart = (noun: CaseWord, other: CaseWord) =>
        isCapitalisedNoun(noun) && !isNoun(other.examples?.[0]?.part_of_speech) && !isGrammarWord(other);
    return !apart(a, b) && !apart(b, a);
}
