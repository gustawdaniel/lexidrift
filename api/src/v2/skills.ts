// Dwie umiejętności tego samego słowa: rozumiem je (bierna) i sam go użyję (czynna).
// Harmonogram ma jedną kartę na słowo; tu z historii odpowiedzi odtwarzamy dwie osobne pamięci, żeby zmierzyć lukę między nimi.
import type {Db, ObjectId} from 'mongodb';
import {createEmptyCard, Rating, type Card, type Grade} from 'ts-fsrs';
import {type CardDoc, recallAfter, scheduler} from './srs';
import {ladder, type LadderRow, PROMPTS_SINCE} from './ladder';

const DAY = 86_400_000;
const HISTORY_DAYS = 42;
const PRODUCTIVE = new Set(['produce', 'cloze', 'chunk', 'write']);

export interface SkillRow {
    definitionId: ObjectId | string; mode: string; correct: boolean | null; hintLevel?: number | null;
    committed?: boolean; event?: string; reviewedAt: Date;
}
type Memory = {at: number; stability: number; card: Card}[]; // kolejne stany pamięci
export interface Skills {
    passive: Memory;
    active: Memory;
    // pierwsze użycie z pamięci w innym dniu niż poznanie słowa; wcześniejsze sprawdza tylko pamięć sprzed kilku minut
    testedAt: number | null;
}

const grade = (r: SkillRow): Grade => (!r.correct ? Rating.Again : (r.hintLevel ?? 0) > 0 ? Rating.Hard : Rating.Good);

// Co odpowiedź mówi o każdej umiejętności. Kto podał słowo z pamięci, ten je też rozumie; kto nie podał, może je nadal rozumieć.
export function evidence(r: SkillRow): {passive?: Grade; active?: Grade} {
    if (r.mode === 'learn') return r.committed ? {passive: Rating.Easy} : {}; // "Already know it"
    if (r.correct !== true && r.correct !== false) return {};
    const g = grade(r);
    if (r.mode === 'recognize') return {passive: g};
    if (!PRODUCTIVE.has(r.mode)) return {};
    return r.correct ? {active: g, passive: Rating.Good} : {active: g};
}

// Liczy się pierwsza odpowiedź dnia: następne w tej samej sesji sprawdzają pamięć sprzed kilku minut.
export function replay(rows: SkillRow[], tz = 0): Map<string, Skills> {
    const out = new Map<string, Skills>();
    const lastDay = new Map<string, number>();
    const firstDay = new Map<string, number>();
    for (const r of [...rows].sort((a, b) => a.reviewedAt.getTime() - b.reviewedAt.getTime())) {
        const id = String(r.definitionId);
        const e = evidence(r);
        const day = Math.floor((r.reviewedAt.getTime() - tz * 60_000) / DAY);
        if ((e.passive || e.active) && !firstDay.has(id)) firstDay.set(id, day);
        for (const skill of ['passive', 'active'] as const) {
            const g = e[skill];
            if (!g || lastDay.get(`${id}:${skill}`) === day) continue;
            lastDay.set(`${id}:${skill}`, day);
            let s = out.get(id);
            if (!s) out.set(id, s = {passive: [], active: [], testedAt: null});
            if (skill === 'active' && day > firstDay.get(id)!) s.testedAt ??= r.reviewedAt.getTime();
            const before = s[skill][s[skill].length - 1]?.card ?? createEmptyCard(r.reviewedAt);
            const card = scheduler.next(before, r.reviewedAt, g).card;
            s[skill].push({at: r.reviewedAt.getTime(), stability: card.stability, card});
        }
    }
    return out;
}

// Szansa przypomnienia w danej chwili; null = ta umiejętność nie była jeszcze sprawdzana
export function recallAt(memory: Memory, t: number): number | null {
    const state = [...memory].reverse().find((m) => m.at <= t);
    return state ? recallAfter(state.stability, (t - state.at) / DAY) : null;
}

export const useAt = (s: Skills, t: number) => (s.testedAt !== null && s.testedAt <= t ? recallAt(s.active, t) : null);

const r3 = (v: number | null) => (v === null ? null : Math.round(v * 1000) / 1000);

export async function skillsOf(database: Db, uid: ObjectId, tz = 0): Promise<{rows: LadderRow[]; cards: CardDoc[]; skills: Map<string, Skills>}> {
    const [rows, cards] = await Promise.all([
        database.collection<LadderRow>('srs_reviews')
            .find({userId: uid, event: {$in: ['answer', null]}} as object, {projection: {_id: 0, definitionId: 1, mode: 1, correct: 1, hintLevel: 1, committed: 1, reviewedAt: 1, lang: 1, prompt: 1, sentenceSource: 1}}).toArray(),
        database.collection<CardDoc>('srs_cards').find({userId: uid}).toArray(),
    ]);
    return {rows, cards, skills: replay(rows, tz)};
}

export async function vocabularyReport(database: Db, uid: ObjectId, tz: number, known: Awaited<ReturnType<typeof skillsOf>>, inTexts: (c: CardDoc) => boolean, now = Date.now()) {
    const {rows, cards, skills} = known;
    const added = await database.collection('ai_exercises').find(
        {definitionId: {$in: cards.map((c) => c.definitionId)}, kind: {$in: ['cloze', 'chunks']}, createdAt: {$gte: new Date(PROMPTS_SINCE)}, userId: {$in: [null, uid]}},
        {projection: {definitionId: 1, 'exercise.sentence': 1, 'exercise.chunks.gapped': 1}},
    ).toArray();
    const later = new Set(added.flatMap((e) => [e.exercise?.sentence, ...(e.exercise?.chunks ?? []).map((c: {gapped: string}) => c.gapped)].filter(Boolean).map((p) => `${e.definitionId.toHexString()}|${p}`)));
    const {levels, novelty, sources, toUse} = ladder(rows, later, new Set(cards.filter(inTexts).map((c) => c.definitionId.toHexString())), now, tz);
    const empty: Skills = {passive: [], active: [], testedAt: null};
    const words = cards.map((c) => {
        const s = skills.get(c.definitionId.toHexString()) ?? empty;
        return {id: c.definitionId.toHexString(), word: c.word, lang: c.lang, rank: c.rank, passive: r3(recallAt(s.passive, now)), active: r3(useAt(s, now)), level: levels.get(c.definitionId.toHexString()) ?? 'met'};
    });
    const history = Array.from({length: HISTORY_DAYS}, (_, i) => now - (HISTORY_DAYS - 1 - i) * DAY).flatMap((t) => {
        const sums = new Map<string, {passive: number; active: number}>();
        for (const c of cards) {
            const s = skills.get(c.definitionId.toHexString());
            if (!s) continue;
            const sum = sums.get(c.lang) ?? {passive: 0, active: 0};
            sum.passive += recallAt(s.passive, t) ?? 0;
            sum.active += useAt(s, t) ?? 0;
            sums.set(c.lang, sum);
        }
        return [...sums].map(([lang, s]) => ({t, lang, passive: Math.round(s.passive * 10) / 10, active: Math.round(s.active * 10) / 10}));
    });
    return {words, history, novelty, sources, toUse: toUse.map((x) => ({...x, days: Math.round(x.days * 10) / 10}))};
}
