// Szczegółowe statystyki nauki (/v2/stats/detail): wszystko liczone z surowych logów srs_reviews i kart srs_cards.
import type {Db, ObjectId} from 'mongodb';
import {type CardDoc, retrievability, State} from './srs';
import {normalize} from './ai';
import {classifyError, ERROR_CLASSES} from './errors';
import {dualVersion, productive, replaySaved, type Observation, type Pair, type SkillChanges} from './dual';

interface ReviewRow {
    definitionId: ObjectId; lang: string; word: string; mode: string; event?: string;
    correct: boolean | null; score?: number | null; rating?: number | null; committed?: boolean;
    hintLevel?: number; timeTakenMs?: number; attempt?: number | null; gapCards?: number | null; gapMs?: number | null;
    variant?: string | null; calibrated?: Partial<Record<'active' | 'passive', number | null>>; retrievabilityBefore?: number | null; elapsedDaysBefore?: number | null; reviewedAt: Date;
}

const DAY = 86_400_000;

function dayKey(d: Date, tzOffsetMin: number): string {
    return new Date(d.getTime() - tzOffsetMin * 60_000).toISOString().slice(0, 10);
}

function quantile(sorted: number[], q: number): number | null {
    if (!sorted.length) return null;
    const pos = (sorted.length - 1) * q;
    const lo = Math.floor(pos);
    const hi = Math.ceil(pos);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function bucketize<T>(rows: T[], edges: number[], value: (r: T) => number | null | undefined, labels?: string[]) {
    const out = edges.slice(0, -1).map((lo, i) => ({label: labels?.[i] ?? `${lo}–${edges[i + 1]}`, lo, hi: edges[i + 1], rows: [] as T[]}));
    for (const r of rows) {
        const v = value(r);
        if (v === null || v === undefined || Number.isNaN(v)) continue;
        const b = out.find((x) => v >= x.lo && v < x.hi);
        if (b) b.rows.push(r);
    }
    return out;
}

function acc(rows: ReviewRow[]) {
    const n = rows.length;
    const ok = rows.filter((r) => r.correct).length;
    return {n, correct: ok, accuracy: n ? ok / n : null};
}

export async function detailedStats(database: Db, uid: ObjectId, langs: string[], tzOffsetMin: number) {
    const now = new Date();
    // koniec dzisiejszego dnia użytkownika: karty z dzisiejszą datą są już do powtórki
    const dayEnd = new Date((Math.floor((now.getTime() - tzOffsetMin * 60_000) / DAY) + 1) * DAY + tzOffsetMin * 60_000);
    const reviewsAll = await database.collection<ReviewRow>('srs_reviews')
        .find({userId: uid}, {projection: {userId: 0, answer: 0}}).sort({reviewedAt: 1}).toArray();
    const cards = await database.collection<CardDoc>('srs_cards').find({userId: uid}).toArray();
    const answers = reviewsAll.filter((r) => r.correct === true || r.correct === false);
    const firstOfDay = answers.filter((r) => r.committed); // to, co poszło do FSRS (pierwsza próba dnia / koniec nauki)

    // ---- przegląd ----
    const days = new Set(answers.map((r) => dayKey(r.reviewedAt, tzOffsetMin)));
    let streak = 0;
    for (let d = new Date(now); ; d = new Date(d.getTime() - DAY)) {
        if (days.has(dayKey(d, tzOffsetMin))) streak++;
        else if (streak > 0 || dayKey(d, tzOffsetMin) !== dayKey(now, tzOffsetMin)) break;
    }
    const studyMs = answers.reduce((s, r) => s + Math.min(r.timeTakenMs ?? 0, 120_000), 0);
    const reviewCards = cards.filter((c) => c.state !== State.New);
    const expectedKnown = reviewCards.reduce((s, c) => s + retrievability(c, now), 0);
    const overview = {
        cards: cards.length,
        answers: answers.length,
        events: reviewsAll.length,
        accuracy: acc(answers).accuracy,
        firstTryAccuracy: acc(firstOfDay).accuracy,
        activeDays: days.size,
        streak,
        studyMinutes: Math.round(studyMs / 60_000),
        expectedKnown: Math.round(expectedKnown * 10) / 10,
        dueNow: cards.filter((c) => c.due < dayEnd).length,
        lapses: cards.reduce((s, c) => s + c.lapses, 0),
        mature: cards.filter((c) => c.stability >= 21).length,
        hintRate: answers.length ? answers.filter((r) => (r.hintLevel ?? 0) > 0).length / answers.length : null,
    };

    // ---- aktywność dzienna (60 dni) ----
    const daily: { day: string; answers: number; correct: number; newWords: number; minutes: number }[] = [];
    for (let i = 59; i >= 0; i--) {
        daily.push({day: dayKey(new Date(now.getTime() - i * DAY), tzOffsetMin), answers: 0, correct: 0, newWords: 0, minutes: 0});
    }
    const byDay = new Map(daily.map((d) => [d.day, d]));
    for (const r of answers) {
        const d = byDay.get(dayKey(r.reviewedAt, tzOffsetMin));
        if (!d) continue;
        d.answers++;
        if (r.correct) d.correct++;
        d.minutes += Math.min(r.timeTakenMs ?? 0, 120_000) / 60_000;
    }
    for (const c of cards) {
        const d = byDay.get(dayKey(c.createdAt, tzOffsetMin));
        if (d) d.newWords++;
    }
    daily.forEach((d) => (d.minutes = Math.round(d.minutes * 10) / 10));

    // ---- prognoza powtórek (30 dni) ----
    const forecast = Array.from({length: 30}, (_, i) => ({day: dayKey(new Date(now.getTime() + i * DAY), tzOffsetMin), due: 0}));
    // dni kalendarzowe użytkownika (jak "due today"), nie okna 24 h od teraz — inaczej "now" łapało też jutrzejszy ranek
    for (const c of cards) {
        const i = Math.max(0, Math.ceil((c.due.getTime() - dayEnd.getTime() + 1) / DAY));
        if (i < 30) forecast[i].due++;
    }

    // ---- stan pamięci ----
    const stability = bucketize(cards, [0, 1, 3, 7, 21, 60, 180, 100_000], (c) => c.stability, ['<1d', '1–3d', '3–7d', '1–3w', '3w–2m', '2–6m', '6m+'])
        .map((b) => ({label: b.label, n: b.rows.length}));
    const difficulty = bucketize(cards, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10.01], (c) => c.difficulty, ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10'])
        .map((b) => ({label: b.label, n: b.rows.length}));
    const retrievabilityNow = bucketize(reviewCards, [0, 0.5, 0.7, 0.8, 0.9, 0.95, 1.0001], (c) => retrievability(c, now), ['<50%', '50–70', '70–80', '80–90', '90–95', '95–100'])
        .map((b) => ({label: b.label, n: b.rows.length}));
    const states = ([['New', State.New], ['Learning', State.Learning], ['Review', State.Review], ['Relearning', State.Relearning]] as const)
        .map(([label, s]) => ({label, n: cards.filter((c) => c.state === s).length}));

    // ---- kalibracja FSRS: przewidziane R vs faktyczna trafność pierwszej próby ----
    const calRows = firstOfDay.filter((r) => typeof r.retrievabilityBefore === 'number');
    const calibration = bucketize(calRows, [0, 0.5, 0.7, 0.8, 0.85, 0.9, 0.95, 1.0001], (r) => r.retrievabilityBefore)
        .map((b) => ({
            label: b.label,
            n: b.rows.length,
            predicted: b.rows.length ? b.rows.reduce((s, r) => s + r.retrievabilityBefore!, 0) / b.rows.length : null,
            actual: acc(b.rows).accuracy,
        }));
    const logLoss = calRows.length
        ? -calRows.reduce((s, r) => {
            const p = Math.min(0.999, Math.max(0.001, r.retrievabilityBefore!));
            return s + (r.correct ? Math.log(p) : Math.log(1 - p));
        }, 0) / calRows.length
        : null;
    const rmseBins = calibration.filter((b) => b.n && b.predicted !== null && b.actual !== null);
    const rmse = rmseBins.length
        ? Math.sqrt(rmseBins.reduce((s, b) => s + b.n * (b.predicted! - b.actual!) ** 2, 0) / rmseBins.reduce((s, b) => s + b.n, 0))
        : null;

    // ---- krzywa zapominania (obserwowana): trafność pierwszej próby vs dni od ostatniej powtórki ----
    const forgetting = bucketize(firstOfDay, [0, 1, 2, 4, 8, 16, 32, 64, 100_000], (r) => r.elapsedDaysBefore, ['<1d', '1d', '2–3d', '4–7d', '8–15d', '16–31d', '32–63d', '64d+'])
        .map((b) => ({label: b.label, ...acc(b.rows)}));

    // ---- w sesji: trafność vs ile kart minęło od poprzedniego pokazania ----
    const inSession = bucketize(answers.filter((r) => typeof r.gapCards === 'number'), [0, 2, 3, 5, 9, 17, 100_000], (r) => r.gapCards, ['0–1', '2', '3–4', '5–8', '9–16', '17+'])
        .map((b) => ({label: b.label, ...acc(b.rows)}));
    const byAttempt = bucketize(answers.filter((r) => typeof r.attempt === 'number'), [1, 2, 3, 4, 5, 6, 1000], (r) => r.attempt, ['1', '2', '3', '4', '5', '6+'])
        .map((b) => ({label: b.label, ...acc(b.rows)}));

    // ---- rodzaje pytań ----
    const modes = [...new Set(answers.map((r) => r.mode))].map((mode) => {
        const rows = answers.filter((r) => r.mode === mode);
        const lat = rows.filter((r) => r.correct).map((r) => (r.timeTakenMs ?? 0) / 1000).sort((a, b) => a - b);
        const scores = rows.map((r) => r.score).filter((x): x is number => typeof x === 'number');
        return {
            mode, ...acc(rows),
            latencyP25: quantile(lat, 0.25), latencyMedian: quantile(lat, 0.5), latencyP75: quantile(lat, 0.75),
            avgScore: scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null,
            hintRate: rows.length ? rows.filter((r) => (r.hintLevel ?? 0) > 0).length / rows.length : null,
        };
    }).sort((a, b) => b.n - a.n);

    const ratings = [1, 2, 3, 4].map((r) => ({label: ['Again', 'Hard', 'Good', 'Easy'][r - 1], n: firstOfDay.filter((x) => x.rating === r).length}));
    const scoreHist = bucketize(answers.filter((r) => typeof r.score === 'number'), [0, 0.0001, 0.25, 0.5, 0.75, 0.95, 1.0001], (r) => r.score, ['0 (wrong)', '0–.25', '.25–.5', '.5–.75', '.75–.95', '.95–1'])
        .map((b) => ({label: b.label, n: b.rows.length}));
    const latencyHist = bucketize(answers.filter((r) => r.correct), [0, 2, 4, 6, 8, 12, 20, 40, 1e9], (r) => (r.timeTakenMs ?? 0) / 1000, ['<2s', '2–4', '4–6', '6–8', '8–12', '12–20', '20–40', '40s+'])
        .map((b) => ({label: b.label, n: b.rows.length}));

    const hours = Array.from({length: 24}, (_, h) => {
        const rows = answers.filter((r) => new Date(r.reviewedAt.getTime() - tzOffsetMin * 60_000).getUTCHours() === h);
        return {label: String(h), ...acc(rows)};
    });

    const variants = [...new Set(answers.map((r) => r.variant).filter(Boolean))].map((v) => ({variant: v as string, ...acc(answers.filter((r) => r.variant === v))}));

    // ---- słowa ----
    const perWord = new Map<string, { word: string; lang: string; n: number; wrong: number; hints: number }>();
    for (const r of answers) {
        const key = r.definitionId.toHexString();
        const w = perWord.get(key) ?? {word: r.word, lang: r.lang, n: 0, wrong: 0, hints: 0};
        w.n++;
        if (!r.correct) w.wrong++;
        if ((r.hintLevel ?? 0) > 0) w.hints++;
        perWord.set(key, w);
    }
    const cardById = new Map(cards.map((c) => [c.definitionId.toHexString(), c]));
    const hardest = [...perWord.entries()]
        .filter(([, w]) => w.wrong > 0)
        .sort((a, b) => b[1].wrong - a[1].wrong || a[1].n - b[1].n)
        .slice(0, 25)
        .map(([id, w]) => {
            const c = cardById.get(id);
            return {
                ...w, accuracy: (w.n - w.wrong) / w.n, rank: c?.rank ?? null, stability: c?.stability ?? null,
                difficulty: c?.difficulty ?? null, lapses: c?.lapses ?? null, due: c?.due?.toISOString() ?? null,
                retrievability: c && c.state !== State.New ? retrievability(c, now) : null,
            };
        });

    // ---- pokrycie listy frekwencyjnej ----
    const coverage = langs.map((lang) => {
        const ranks = cards.filter((c) => c.lang === lang).map((c) => ({rank: c.rank, mature: c.stability >= 21}));
        return {
            lang,
            total: ranks.length,
            tiers: [100, 500, 1000, 2000, 5000].map((top) => ({
                top,
                seen: ranks.filter((r) => r.rank <= top).length,
                mature: ranks.filter((r) => r.rank <= top && r.mature).length,
            })),
        };
    });

    const perLang = langs.map((lang) => {
        const rows = answers.filter((r) => r.lang === lang);
        const lc = cards.filter((c) => c.lang === lang);
        return {
            lang, cards: lc.length, ...acc(rows),
            dueNow: lc.filter((c) => c.due < dayEnd).length,
            expectedKnown: Math.round(lc.filter((c) => c.state !== State.New).reduce((s, c) => s + retrievability(c, now), 0) * 10) / 10,
            medianStability: quantile(lc.map((c) => c.stability).sort((a, b) => a - b), 0.5),
        };
    });

    return {
        generatedAt: now.toISOString(),
        overview, perLang, daily, forecast,
        memory: {states, stability, difficulty, retrievabilityNow},
        calibration: {bins: calibration, logLoss, rmse, n: calRows.length},
        forgetting, inSession, byAttempt, modes, ratings, scoreHist, latencyHist, hours, variants,
        hardest, coverage,
    };
}

// Surowy log do analiz w przeglądarce (/v2/stats/log): kolumnowo, żeby było lekko.
// Każdy wiersz = jedna odpowiedź (correct true/false); słowa i tryby jako indeksy.
export const LOG_COLUMNS = [
    't', // chwila odpowiedzi (ms epoch)
    'w', // indeks słowa w `words`
    'm', // indeks trybu w `modes`
    'ok', // 1 = dobrze, 0 = źle
    'ms', // czas odpowiedzi
    'med', // Twoja mediana czasu dla tego trybu w chwili odpowiedzi (ms)
    'h', // poziom podpowiedzi (0, 0.5, 1…)
    'R', // przewidziana przez FSRS szansa przypomnienia (null = nowe słowo)
    'c', // 1 = poszło do FSRS (pierwsza próba dnia / koniec nauki nowego słowa)
    'sc', // wynik 0–1
    'el', // dni od poprzedniej powtórki
    'S', // stabilność przed (dni)
    'D', // trudność przed
    'att', // która próba w sesji
    'gap', // ile kart minęło od poprzedniego pokazania
    'len', // długość oczekiwanej odpowiedzi (znaki)
    'shown', // chwila pokazania gotowej karty (ms epoch)
    'ans', // chwila kliknięcia Check (ms epoch)
    'wall', // surowy czas zegarowy answeredAt - shownAt (ms)
    'pms', // łączny czas pauz na karcie (ms)
    'pcnt', // liczba pauz na karcie
    'Sa', // stabilność po (dni)
    'st', // stan karty przed (0=New, 1=Learning, 2=Review, 3=Relearning)
    'rat', // ocena FSRS (1=Again, 2=Hard, 3=Good, 4=Easy)
    'src', // źródło: 0=new, 1=review, 2=relearn, 3=drill (dogrywka)
    'err', // klasa błędu (indeks w `errorClasses`: blank/typo/form/confusion/other/meaning), null = dobrze
    'cw', // przy pomyłce z innym słowem: indeks tamtego słowa w `words`
    'Da', // trudność po odpowiedzi
    'Rc', // R po kalibracji na odpowiedziach ucznia, zapisane przed odpowiedzią (null = sprzed 2027-01-02)
] as const;

const LOG_LIMIT = 100_000;

// Zmiany obu pamięci przy każdej zapisanej powtórce. Zapisujemy je dopiero od włączenia modelu podwójnego, więc wcześniejsze
// odtwarzamy z historii tym samym modelem. Bez tego dzień sprzed tej daty mieszałby rozumienie z użyciem.
async function skillHistory(database: Db, uid: ObjectId): Promise<{changes: Map<string, SkillChanges>; savedFrom: number | null}> {
    const changes = new Map<string, SkillChanges>();
    let savedFrom: number | null = null;
    const user = await database.collection('users').findOne({_id: uid}, {projection: {memoryModel: 1}});
    if (user?.memoryModel !== dualVersion) return {changes, savedFrom};
    const rows = database.collection<Observation & {definitionId: ObjectId; skillChanges?: SkillChanges}>('srs_reviews')
        .find({userId: uid, committed: true, event: {$in: ['answer', null]}} as object, {projection: {definitionId: 1, mode: 1, rating: 1, committed: 1, reviewedAt: 1, skillChanges: 1}})
        .sort({reviewedAt: 1, _id: 1});
    const pairs = new Map<string, Pair>();
    for await (const r of rows) {
        const id = r.definitionId.toHexString();
        const before = pairs.get(id) ?? {};
        const after = replaySaved(before, r);
        pairs.set(id, after);
        if (r.skillChanges) savedFrom ??= r.reviewedAt.getTime();
        changes.set(r._id.toHexString(), r.skillChanges ?? Object.fromEntries((['active', 'passive'] as const).map((k) =>
            [k, [before[k]?.stability ?? null, after[k]?.stability ?? null, before[k]?.difficulty ?? null, after[k]?.difficulty ?? null]])));
    }
    return {changes, savedFrom};
}

export async function statsLog(database: Db, uid: ObjectId) {
    const rows = await database.collection<ReviewRow & {
        medianLatency?: number | null; answerLength?: number | null; stabilityBefore?: number | null; difficultyBefore?: number | null;
        difficultyAfter?: number | null; skillChanges?: Record<'active' | 'passive', (number | null)[]>;
        stabilityAfter?: number | null; stateBefore?: number | null; practice?: boolean | null; sessionId?: string | null;
        shownAt?: Date | null; answeredAt?: Date | null; wallTimeMs?: number | null; pausedMs?: number | null; pauseCount?: number | null;
        answer?: string | null; expected?: string | null;
    }>('srs_reviews')
        .find({userId: uid, correct: {$in: [true, false]}}, {projection: {userId: 0}})
        .sort({reviewedAt: -1, _id: -1}).limit(LOG_LIMIT).toArray();
    rows.reverse();
    const choices = await database.collection('contrast_answers').find({userId:uid},
        {projection:{_id:0,userId:0,exerciseId:0}}).sort({answeredAt:-1}).limit(LOG_LIMIT).toArray();
    const cards = await database.collection<CardDoc>('srs_cards').find({userId: uid}).toArray();

    const words: [string, string, number | null][] = []; // [słowo, język, ranga]
    const wordIdx = new Map<string, number>();
    const cardById = new Map(cards.map((c) => [c.definitionId.toHexString(), c]));
    const idxOf = (id: string, word: string, lang: string) => {
        let i = wordIdx.get(id);
        if (i === undefined) {
            i = words.length;
            words.push([word, lang, cardById.get(id)?.rank ?? null]);
            wordIdx.set(id, i);
        }
        return i;
    };
    const modes: string[] = [];
    const modeOf = (m: string) => {
        let i = modes.indexOf(m);
        if (i < 0) i = modes.push(m) - 1;
        return i;
    };
    const r3 = (v: number | null | undefined) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 1000) / 1000 : null);

    // Klasyfikacja źródła odpowiedzi (0=new, 1=review, 2=relearn, 3=drill).
    // Nowsze wpisy mają jawne `practice`; dla historycznych wnioskujemy z faktu, czy karta była wcześniej
    // w tej sesji / w ostatnich 6 h zacommitowana (relearn) czy pojawiła się bez commita mimo stanu Review (drill).
    const lastNormal = new Map<string, { t: number; sid: string | null }>();
    const SIX_H = 6 * 3_600_000;
    const classify = (r: (typeof rows)[number], defHex: string): number => {
        const t = r.reviewedAt.getTime();
        const sid = r.sessionId ?? null;
        if (r.practice === true) return 3;
        const isNew = r.stateBefore === State.New || (r.retrievabilityBefore == null && r.stabilityBefore == null);
        if (isNew) {
            lastNormal.set(defHex, {t, sid});
            return 0;
        }
        if (r.committed) {
            lastNormal.set(defHex, {t, sid});
            return 1;
        }
        const prev = lastNormal.get(defHex);
        if (prev && ((sid && prev.sid === sid) || t - prev.t <= SIX_H)) {
            return 2;
        }
        return 3;
    };

    // słowa, których się uczysz (per język) — do wykrywania pomyłek z innym słowem
    const known = new Map<string, Map<string, number>>();
    for (const r of rows) {
        const wi = idxOf(r.definitionId.toHexString(), r.word, r.lang);
        if (!known.has(r.lang)) known.set(r.lang, new Map());
        const key = normalize(r.word);
        if (key && !known.get(r.lang)!.has(key)) known.get(r.lang)!.set(key, wi);
    }

    const skills = await skillHistory(database, uid);
    const skillChanges: Record<number, SkillChanges> = {};
    const data = rows.map((r, index) => {
        const change = r.committed ? skills.changes.get(r._id.toHexString()) ?? r.skillChanges : undefined;
        if (change) skillChanges[index] = Object.fromEntries(Object.entries(change).map(([k, v]) => [k, r.skillChanges ? v : v.map(r3)]));
        const defHex = r.definitionId.toHexString();
        const src = classify(r, defHex);
        const wi = idxOf(defHex, r.word, r.lang);
        const err = r.correct ? null : classifyError({
            answer: r.answer, expected: r.expected, word: r.word, mode: r.mode, known: known.get(r.lang) ?? new Map(), self: wi,
        });
        return [
            r.reviewedAt.getTime(),
            idxOf(defHex, r.word, r.lang),
            modeOf(r.mode),
            r.correct ? 1 : 0,
            r.timeTakenMs ?? null,
            r.medianLatency ?? null,
            r.hintLevel ?? 0,
            r3(r.retrievabilityBefore),
            r.committed ? 1 : 0,
            r3(r.score),
            r3(r.elapsedDaysBefore),
            r3(r.stabilityBefore),
            r3(r.difficultyBefore),
            r.attempt ?? null,
            r.gapCards ?? null,
            r.answerLength ?? null,
            r.shownAt ? r.shownAt.getTime() : null,
            r.answeredAt ? r.answeredAt.getTime() : null,
            r.wallTimeMs ?? null,
            r.pausedMs ?? null,
            r.pauseCount ?? null,
            r3(r.stabilityAfter),
            r.stateBefore ?? null,
            r.rating ?? null,
            src,
            err ? ERROR_CLASSES.indexOf(err.cls) : null,
            err?.confusedWith ?? null,
            r3(r.difficultyAfter),
            r3(r.calibrated?.[productive(r.mode) ? 'active' : 'passive']),
        ];
    });

    const now = new Date();
    const cardRows = cards.map((c) => [
        idxOf(c.definitionId.toHexString(), c.word, c.lang),
        r3(c.stability), r3(c.difficulty), c.state, c.due.getTime(), c.reps, c.lapses,
        c.state === State.New ? null : r3(retrievability(c, now)), c.createdAt.getTime(),
    ]);

    return {
        generatedAt: now.toISOString(),
        columns: LOG_COLUMNS, modes, words, rows: data, choices, skillChanges, skillsSavedFrom: skills.savedFrom, errorClasses: ERROR_CLASSES, truncated: rows.length >= LOG_LIMIT,
        cardColumns: ['w', 'S', 'D', 'state', 'due', 'reps', 'lapses', 'R', 'created'],
        cards: cardRows,
    };
}
