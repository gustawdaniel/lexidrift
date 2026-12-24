// Niemiecka lista frekwencyjna (z napisów) liczy "Es" z początku zdania osobno od "es". Dla ucznia to jedno słowo,
// więc nie dajemy drugiej karty. Osobno zostają prawdziwe pary: rzeczownik obok innej części mowy (Essen/essen) i sie/Sie.

export interface CaseWord {
    word: string;
    examples: {part_of_speech?: string}[]; // jeden przykład na znaczenie, od najczęstszego
}

const KEEP_APART = new Set(['sie']);
// Prawdziwe rzeczowniki, których mała forma bywa w definicji z gpt-4o opisana jako zaimek/spójnik (die Ehe, das Paar,
// das All, das Nichts) — wyjątek dla zaimków nie może łączyć tych par.
const KEEP_NOUNS = new Set(['ehe', 'paar', 'all', 'nichts']);

// Najpierw usuwamy nawiasy: "pronoun (third person singular, neuter)" to jedna część mowy, a nie dwie po przecinku.
// \b, bo "pronoun" zawiera "noun"; "nominalized verb" (rzeczownik odczasownikowy) też jest rzeczownikiem.
// Sam rodzaj albo liczba ("noun, neuter") to nie druga część mowy.
const QUALIFIER = /^(?:(?:masculine|feminine|neuter|singular|plural)\s*)+$/i;
const splitPos = (pos: string | undefined) => (pos ?? '').replace(/\([^)]*\)/g, ' ')
    .split(/[/,;&]|\bor\b|\band\b/i).map((p) => p.trim()).filter((p) => p && !QUALIFIER.test(p));
const isNounPart = (part: string) => /\b(noun|nominali[sz]ed)\b/i.test(part);
const isGrammarPart = (part: string) => /\b(pronoun|article|conjunction)\b/i.test(part);

const isLowerForm = (w: CaseWord) => w.word[0] === w.word[0]?.toLowerCase();

// Mała forma musi być w całości rzeczownikiem ("verb/noun" to czasownik z rzeczownikowym znaczeniem, nie rzeczownik);
// wielka forma wystarczy, że ma choć jedno rzeczownikowe znaczenie.
const isNoun = (w: CaseWord) => {
    const parts = splitPos(w.examples?.[0]?.part_of_speech);
    if (!parts.length) return false;
    return isLowerForm(w) ? parts.every(isNounPart) : parts.some(isNounPart);
};

const isCapitalisedNoun = (w: CaseWord) => !isLowerForm(w) && isNoun(w);

// "definite article / pronoun" → każda część musi pasować; "possessive pronoun, determiner" już nie
const isGrammarPos = (pos: string | undefined) => {
    const parts = splitPos(pos);
    return parts.length > 0 && parts.every(isGrammarPart);
};

// Zaimek, rodzajnik albo spójnik we wszystkich znaczeniach. gpt-4o potrafi opisać "Ich" i "Es" jako rzeczownik,
// a uczyć się tego osobno nie warto. Bez przyimków, określników i czasowników: Dank/dank, Paar/paar, Sein/sein to różne słowa.
const isGrammarWord = (w: CaseWord) => Boolean(w.examples?.length) && w.examples.every((e) => isGrammarPos(e.part_of_speech));

export function isCaseDuplicate(lang: string, a: CaseWord, b: CaseWord): boolean {
    if (lang !== 'de' || a.word === b.word) return false;
    const lower = a.word.toLowerCase();
    if (lower !== b.word.toLowerCase() || KEEP_APART.has(lower)) return false;
    // wyjątek dla zaimków/spójników nie dotyczy par z KEEP_NOUNS
    const grammarWord = (w: CaseWord) => isGrammarWord(w) && !KEEP_NOUNS.has(lower);
    const apart = (noun: CaseWord, other: CaseWord) =>
        isCapitalisedNoun(noun) && !isNoun(other) && !grammarWord(other);
    return !apart(a, b) && !apart(b, a);
}
