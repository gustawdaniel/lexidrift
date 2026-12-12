// KOPIA api/src/v2/leak.ts — zmieniaj oba pliki razem.
// Wykrywanie "przecieków" w tłumaczeniach: słowa ze zdania źródłowego zostawione bez tłumaczenia
// ("Vamos to the park!", "The muchachos played…"), tłumaczenie skopiowane ze źródła ("Das Auto ist schnell." jako angielski),
// obcy alfabet albo znaki obcego języka. Bez AI — szybki filtr przed zapisem; ten sam moduł jest w api/ i lexify/.

// litery, których język docelowy nie używa (ó jest i w polskim, i w hiszpańskim — dlatego osobno per język)
const FOREIGN_CHARS: Record<string, RegExp> = {
    en: /[ñ¿¡áéíóúüäößąćęłńśźżа-яё]/i,
    de: /[ñ¿¡áéíóúąćęłńśźżа-яё]/i,
    es: /[äößąćęłńśźżа-яё]/i,
    pl: /[ñ¿¡áéíúüäößа-яё]/i,
    ru: /[ñ¿¡áéíóúüäößąćęłńśźż]/i,
};

const tokens = (text: string) => text.match(/\p{L}[\p{L}'’-]*\p{L}|\p{L}/gu) ?? [];
const squash = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export interface Leak {
    kind: 'identical' | 'word' | 'chars' | 'script';
    detail: string;
}

// known(lang, w) = czy w (małe litery) to normalne słowo języka docelowego (cognate: hotel, radio, festival…) —
// wtedy to nie przeciek. Nazwy własne (wielka litera w środku zdania źródłowego) pomijamy.
export async function findLeaks(params: {
    source: string; sourceLang: string; translation: string; targetLang: string; word?: string;
    known: (lang: string, w: string) => boolean | Promise<boolean>;
}): Promise<Leak[]> {
    const {source, sourceLang, translation, targetLang} = params;
    if (!source || !translation || sourceLang === targetLang) return [];
    if (squash(source) === squash(translation) && squash(source).length > 3) return [{kind: 'identical', detail: translation}];
    const out: Leak[] = [];
    const srcTokens = tokens(source);
    const proper = new Set(srcTokens.filter((t, i) => i > 0 && /^\p{Lu}/u.test(t)).map((t) => t.toLowerCase()));
    const trTokens = tokens(translation);
    const foreign = FOREIGN_CHARS[targetLang];
    const foreignTokens = foreign ? trTokens.filter((t) => foreign.test(t) && !proper.has(t.toLowerCase())) : [];
    if (foreignTokens.length) out.push({kind: 'chars', detail: foreignTokens.join(' ')});
    if (targetLang === 'ru') {
        const latin = trTokens.filter((t) => /^[a-z]/i.test(t) && t.length > 2 && !proper.has(t.toLowerCase()));
        if (latin.length) out.push({kind: 'script', detail: latin.join(' ')});
    }
    const srcSet = new Set(srcTokens.map((t) => t.toLowerCase()));
    const head = params.word?.toLowerCase();
    const seen = new Set<string>();
    for (const t of trTokens) {
        const w = t.toLowerCase();
        if (seen.has(w) || (w.length < 3 && w !== head) || !srcSet.has(w) || proper.has(w)) continue;
        seen.add(w);
        if (await params.known(targetLang, w)) continue;
        out.push({kind: 'word', detail: t});
    }
    return out;
}
