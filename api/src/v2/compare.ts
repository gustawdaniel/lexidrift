// Porównanie bez AI: wielkość liter, akcenty i interpunkcja nie mają znaczenia
export function normalize(text: string): string {
    return text.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\p{L}\p{N} ]/gu, '').replace(/\s+/g, ' ').trim();
}

export function quickMatch(answer: string, expected: string): boolean {
    const a = normalize(answer);
    if (!a) return false;
    return expected.split(/[,/;]/).map(normalize).filter(Boolean).includes(a);
}

// "have, have" → "have": dwa sensy (habe i tryb rozkazujący) mają czasem to samo tłumaczenie. Ten sam kod: lexify/src/core/uniqueSenses.ts.
// Porównanie dokładne, bo "ihr" i "Ihr" albo "como" i "cómo" to różne słowa.
export function uniqueSenses(translation: string): string {
    return [...new Set(translation.split(',').map((s) => s.trim()).filter(Boolean))].join(', ');
}
