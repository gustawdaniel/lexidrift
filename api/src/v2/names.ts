// Nazwy własne z listy frekwencyjnej (lista z napisów jest pisana małymi literami: "emerson", "york").
// Rozpoznajemy je po definicji: rzeczownik, w przykładach zawsze wielką literą, a tłumaczenia brzmią tak samo.
// Ostatni warunek zostawia słowa, których warto się uczyć: december → diciembre, dios → God, inglaterra → England.

export interface NameCheck {
    word: string;
    lang: string;
    translation: Record<string, string>;
    examples: ({part_of_speech: string} & Record<string, string>)[];
}

const LATIN_LANGS = ['en', 'de', 'es', 'pl'];

export function isProperName(d: NameCheck): boolean {
    const word = d.word.toLowerCase();
    // po niemiecku każdy rzeczownik jest wielką literą, więc ta metoda nic nie mówi
    if (d.lang === 'de' || !d.examples.some((e) => /noun/i.test(e.part_of_speech ?? ''))) return false;
    let capitalised = 0;
    for (const e of d.examples) {
        const sentence = e[d.lang] ?? '';
        for (const m of sentence.matchAll(/[\p{L}\p{M}]+/gu)) {
            if (m[0].toLowerCase() !== word) continue;
            if (m[0][0] === m[0][0].toLowerCase()) return false;
            if (m.index > 0) capitalised++;
        }
    }
    const others = LATIN_LANGS.filter((l) => l !== d.lang);
    const same = others.filter((l) => (d.translation[l] ?? '').toLowerCase().trim() === word).length;
    return capitalised > 0 && same >= 2;
}
