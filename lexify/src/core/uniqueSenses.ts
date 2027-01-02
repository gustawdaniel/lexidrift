// "have, have" → "have": dwa sensy (niem. hab = habe i tryb rozkazujący) mają czasem to samo tłumaczenie. Ten sam kod: api/src/v2/compare.ts.
// Porównanie dokładne, bo "ihr" i "Ihr" albo "como" i "cómo" to różne słowa.
export function uniqueSenses(translation: string): string {
    return [...new Set(translation.split(',').map((s) => s.trim()).filter(Boolean))].join(', ');
}
