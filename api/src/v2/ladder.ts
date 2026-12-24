// Jak daleko doszło każde słowo: rozumiem → podam zapytany → podam w nowym zdaniu → użyłem we własnym tekście.
// Stopnie za Laufer i Goldstein 2004 (siła znajomości) i Laufer 1998 (użycie z wyboru rośnie najwolniej, więc liczymy je osobno).
import type {SkillRow} from './skills';

const DAY = 86_400_000;
export const LEVELS = ['met', 'understand', 'asked', 'newSentence', 'own'] as const;
export type Level = (typeof LEVELS)[number];
// Od tej chwili zapisujemy treść pytań; o wcześniejszych nie wiadomo, które zdanie uczeń widział
export const PROMPTS_SINCE = new Date('2026-12-24T09:03:00Z').getTime();

export interface LadderRow extends SkillRow {lang: string; prompt?: string | null; sentenceSource?: string | null}
type Rate = {n: number; ok: number};
export interface SourceRate {lang: string; source: string; now: Rate; later: Rate}
export interface Ladder {
    levels: Map<string, Level>;
    novelty: {lang: string; fresh: Rate; seen: Rate}[];
    sources: SourceRate[];
    // dni od pierwszego zrozumienia do pierwszego samodzielnego podania w późniejszym dniu; done=false = jeszcze nie
    toUse: {lang: string; days: number; done: boolean}[];
}

const SENTENCE = new Set(['cloze', 'chunk']);
const ASKED = new Set(['produce', 'cloze', 'chunk']);
const clean = (r: LadderRow) => r.correct === true && !((r.hintLevel ?? 0) > 0);
const rate = (): Rate => ({n: 0, ok: 0});
const add = (r: Rate, ok: boolean) => { r.n++; if (ok) r.ok++; };

/**
 * @param addedLater zdania (id słowa + "|" + pytanie) dopisane do zapasu po PROMPTS_SINCE — na pewno nowe, gdy pojawiają się pierwszy raz
 * @param inTexts słowa (id) użyte we własnych tekstach poza zadanymi
 */
export function ladder(rows: LadderRow[], addedLater: Set<string>, inTexts: Set<string>, now: number, tz = 0): Ladder {
    const dayOf = (r: LadderRow) => Math.floor((r.reviewedAt.getTime() - tz * 60_000) / DAY);
    const byWord = new Map<string, LadderRow[]>();
    for (const r of [...rows].sort((a, b) => a.reviewedAt.getTime() - b.reviewedAt.getTime())) {
        if (r.correct !== true && r.correct !== false && !(r.mode === 'learn' && r.committed)) continue;
        const id = String(r.definitionId);
        byWord.set(id, [...(byWord.get(id) ?? []), r]);
    }
    const out: Ladder = {levels: new Map(), novelty: [], sources: [], toUse: []};
    const novelty = new Map<string, {lang: string; fresh: Rate; seen: Rate}>();
    const sources = new Map<string, SourceRate>();
    for (const [id, list] of byWord) {
        const {lang} = list[0];
        const met = dayOf(list[0]);
        const old = list[0].reviewedAt.getTime() < PROMPTS_SINCE;
        const shown = new Set<string>();
        const firstToday = new Set<number>();
        const held: Partial<Record<Level, boolean>> = {};
        let understoodAt: number | null = null;
        let usedAt: number | null = null;
        const daily: {ok: boolean; source: string | null}[] = []; // pierwsza odpowiedź każdego dnia po poznaniu słowa
        for (const r of list) {
            const day = dayOf(r);
            const ok = r.mode === 'learn' ? true : clean(r);
            const first = !firstToday.has(day);
            firstToday.add(day);
            const t = r.reviewedAt.getTime();
            if (ok) understoodAt ??= t;
            if (r.mode === 'recognize' && first) held.understand = ok;
            if (r.mode === 'learn' || (ok && ASKED.has(r.mode))) held.understand = true;
            if (r.mode === 'write' && r.correct && (r.hintLevel ?? 0) < 1) held.own = true; // 1 = słowo podejrzane
            const repeated = r.prompt ? shown.has(r.prompt) : null;
            const isNew = r.prompt && !repeated && (!old || addedLater.has(`${id}|${r.prompt}`));
            if (r.prompt) shown.add(r.prompt);
            // w dniu poznania słowa sprawdzamy tylko pamięć sprzed kilku minut
            if (day === met || !first) continue;
            daily.push({ok, source: SENTENCE.has(r.mode) ? r.sentenceSource ?? null : null});
            if (!ASKED.has(r.mode)) continue;
            held.asked = ok;
            if (ok) usedAt ??= t;
            if (!SENTENCE.has(r.mode) || !(isNew || repeated)) continue;
            if (isNew) held.newSentence = ok;
            const row = novelty.get(lang) ?? {lang, fresh: rate(), seen: rate()};
            novelty.set(lang, row);
            add(isNew ? row.fresh : row.seen, ok);
        }
        if (inTexts.has(id)) held.own = true;
        // ostatnia próba w zwykłym pytaniu nieudana = słowo nie jest już pewne w zdaniu, nawet jeśli kiedyś się udało
        if (held.asked === false) held.newSentence = false;
        out.levels.set(id, [...LEVELS].reverse().find((l) => l === 'met' || held[l])!);
        if (understoodAt !== null) out.toUse.push({lang, days: Math.max(0, ((usedAt ?? now) - understoodAt) / DAY), done: usedAt !== null});
        for (const [i, d] of daily.entries()) {
            if (!d.source || d.source === 'examples') continue;
            const row = sources.get(`${lang}:${d.source}`) ?? {lang, source: d.source, now: rate(), later: rate()};
            sources.set(`${lang}:${d.source}`, row);
            add(row.now, d.ok);
            if (daily[i + 1]) add(row.later, daily[i + 1].ok);
        }
    }
    out.novelty = [...novelty.values()];
    out.sources = [...sources.values()];
    return out;
}
