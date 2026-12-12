// Anatomia błędów: do jakiej klasy należy zła odpowiedź (bez AI, deterministycznie).
import {normalize} from './ai';

export const ERROR_CLASSES = ['blank', 'typo', 'form', 'confusion', 'other', 'meaning'] as const;
export type ErrorClass = (typeof ERROR_CLASSES)[number];

export function levenshtein(a: string, b: string): number {
    if (a === b) return 0;
    if (!a.length) return b.length;
    if (!b.length) return a.length;
    let prev = Array.from({length: b.length + 1}, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
        const cur = [i];
        for (let j = 1; j <= b.length; j++) {
            cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        }
        prev = cur;
    }
    return prev[b.length];
}

function commonPrefix(a: string, b: string): number {
    let i = 0;
    while (i < a.length && i < b.length && a[i] === b[i]) i++;
    return i;
}

// blank      — brak odpowiedzi
// typo       — prawie dobrze: różnią się tylko akcenty/wielkość liter albo 1–2 znaki w dłuższym słowie
// form       — dobre słowo, zła forma (der/den, estoy/estás, книга/книге)
// confusion  — wpisane inne słowo, którego też się uczysz (por ↔ para) — `confusedWith` wskazuje które
// other      — coś innego
// meaning    — rozpoznawanie (odpowiedź w języku objaśnień) — bez dalszego podziału
export function classifyError(params: {
    answer: string | null | undefined;
    expected: string | null | undefined;
    word: string;
    mode: string;
    known: Map<string, number>; // znormalizowane słowa tego języka → indeks słowa
    self: number;               // indeks bieżącego słowa
}): {cls: ErrorClass; confusedWith: number | null} {
    const raw = (params.answer ?? '').trim();
    if (!raw) return {cls: 'blank', confusedWith: null};
    if (params.mode === 'recognize') return {cls: 'meaning', confusedWith: null};
    const a = normalize(raw);
    const targets = [params.expected, params.word].filter((t): t is string => Boolean(t)).map(normalize).filter(Boolean);
    if (!a || !targets.length) return {cls: 'other', confusedWith: null};
    if (targets.includes(a)) return {cls: 'typo', confusedWith: null};
    const other = params.known.get(a);
    if (other !== undefined && other !== params.self) return {cls: 'confusion', confusedWith: other};
    for (const t of targets) {
        const shorter = Math.min(a.length, t.length);
        const p = commonPrefix(a, t);
        // inna końcówka przy tym samym rdzeniu = zła forma (der/den, lo/la, Москва/Москве, estoy/estás)
        if (p >= 1 && p >= Math.min(2, shorter - 1) && p >= shorter - 2 && Math.abs(a.length - t.length) <= 3) {
            return {cls: 'form', confusedWith: null};
        }
        const d = levenshtein(a, t);
        if (t.length >= 5 && d <= (t.length >= 8 ? 2 : 1)) return {cls: 'typo', confusedWith: null};
        if (p >= 3 && p >= Math.ceil(shorter * 0.5)) return {cls: 'form', confusedWith: null};
    }
    return {cls: 'other', confusedWith: null};
}
