// Diagnostyka nauki i generator wsadu (promptu) dla zewnętrznego LLM (ChatGPT / Claude / MCP).
// Zamiast budować ciężki kurs gramatyki w LexiDrift, wyciągamy twarde dowody z historii użytkownika:
// pary mylonych słów (co było oczekiwane vs co wpisał użytkownik), najtrudniejsze słowa/zjadacze czasu,
// słabe tryby ćwiczeń i szacowany zasób słownictwa — gotowe do 1-klik wklejenia albo pobrania przez MCP.
import {ObjectId, type Db} from 'mongodb';
import {type CardDoc, retrievability} from './srs';
import type {QueueLang} from './readest';
import {QUEUE_LANGS} from './readest';
import {posterior, summarize} from './vocab';
import {vocabEvidence, wordList} from './routes';

export type TutorFocus = 'grammar' | 'vocab' | 'full';

export interface ConfusionPair {
    lang: QueueLang;
    expected: string;
    typed: string;
    count: number;
    modes: string[];
}

export interface ProblemWordSummary {
    lang: QueueLang;
    word: string;
    translation: string;
    functionWord: boolean;
    lapses: number;
    wrong: number;
    attempts: number;
    accuracyPct: number;
    minutesSpent: number;
    stabilityDays: number;
    retrievabilityPct: number;
    topWrongAnswers: {typed: string; count: number}[];
}

export interface RecentMistake {
    reviewId: string; // do submit_card_feedback
    prompt: string | null;
    shownTranslation: string | null;
    lang: QueueLang;
    word: string;
    mode: string;
    expected: string;
    answer: string;
    reviewedAt: string;
}

export interface LangSnapshot {
    lang: QueueLang;
    explainVia: QueueLang;
    cards: number;
    mature: number;
    leeches: number;
    dueNow: number;
    avgRetentionPct: number;
    estimatedVocab: number | null;
    answers: number;
    accuracyPct: number | null;
    studyMinutes: number;
}

export interface LearningDiagnostic {
    generatedAt: string;
    nativeLanguage: QueueLang;
    selectedLangs: QueueLang[];
    learningLanguages: QueueLang[];
    days: number;
    totals: {
        cards: number;
        answers: number;
        accuracyPct: number | null;
        studyMinutes: number;
        activeDays: number;
        chunkTimePct: number;
    };
    perLang: LangSnapshot[];
    confusionPairs: ConfusionPair[];
    problemWords: ProblemWordSummary[];
    recentMistakes: RecentMistake[];
}

interface TutorUserDoc {
    _id: ObjectId;
    language?: QueueLang;
    defaultLanguageToLearn?: QueueLang;
    learningLanguages?: QueueLang[];
    explainVia?: Partial<Record<QueueLang, QueueLang>>;
}

interface ReviewRow {
    _id: ObjectId;
    prompt?: string | null;
    shownTranslation?: string | null;
    definitionId?: ObjectId;
    lang: QueueLang;
    word: string;
    mode: string;
    correct: boolean;
    answer?: string;
    expected?: string;
    hintLevel?: number;
    timeTakenMs?: number;
    reviewedAt: Date;
}

const LANG_LABELS_EN: Record<QueueLang, string> = {
    en: 'English', de: 'German', es: 'Spanish', pl: 'Polish', ru: 'Russian',
};
const LANG_LABELS_PL: Record<QueueLang, string> = {
    en: 'angielski', de: 'niemiecki', es: 'hiszpański', pl: 'polski', ru: 'rosyjski',
};

// Wyciąga pary mylonych słów (oczekiwane → co użytkownik wpisał), odfiltrowując puste i za długie odpowiedzi opisowe
export function extractConfusionPairs(
    mistakes: {lang: QueueLang; word: string; mode: string; expected?: string; answer?: string}[],
    limit = 20,
): ConfusionPair[] {
    const map = new Map<string, ConfusionPair>();
    for (const m of mistakes) {
        const exp = (m.expected ?? m.word ?? '').trim();
        const ans = (m.answer ?? '').trim();
        if (!exp || !ans) continue;
        // pomijamy pełne definicje słownikowe (interesują nas konkretne pomyłki słów/form, max 35 znaków)
        if (exp.length > 35 || ans.length > 35) continue;
        if (exp.toLowerCase() === ans.toLowerCase()) continue;
        const key = `${m.lang}|${exp.toLowerCase()}|${ans.toLowerCase()}`;
        const cur = map.get(key);
        if (cur) {
            cur.count++;
            if (!cur.modes.includes(m.mode)) cur.modes.push(m.mode);
        } else {
            map.set(key, {lang: m.lang, expected: exp, typed: ans, count: 1, modes: [m.mode]});
        }
    }
    return [...map.values()]
        .sort((a, b) => b.count - a.count || a.expected.localeCompare(b.expected))
        .slice(0, limit);
}

export function normalizeLangFilter(rawLangs: string[] | undefined, userLearning: QueueLang[]): QueueLang[] {
    if (!rawLangs?.length) return userLearning;
    const valid = rawLangs
        .map((l) => l.trim().toLowerCase() as QueueLang)
        .filter((l): l is QueueLang => QUEUE_LANGS.has(l));
    return valid.length ? [...new Set(valid)] : userLearning;
}

export async function buildLearningDiagnostic(
    db: Db,
    uid: ObjectId,
    opts: {langs?: string[]; days?: number; limit?: number} = {},
): Promise<LearningDiagnostic> {
    const user = await db.collection<TutorUserDoc>('users').findOne({_id: uid});
    if (!user) throw Object.assign(new Error('User not found'), {statusCode: 404});

    const nativeLanguage: QueueLang = user.language ?? 'en';
    const learningLanguages: QueueLang[] = user.learningLanguages?.length
        ? user.learningLanguages
        : [user.defaultLanguageToLearn ?? 'es'];
    const selectedLangs = normalizeLangFilter(opts.langs, learningLanguages);
    const days = Math.max(1, Math.min(365, opts.days ?? 30));
    const limit = Math.max(5, Math.min(40, opts.limit ?? 18));
    const since = new Date(Date.now() - days * 86_400_000);
    const now = new Date();

    const [cards, reviews] = await Promise.all([
        db.collection<CardDoc>('srs_cards')
            .find({userId: uid, lang: {$in: selectedLangs}})
            .toArray(),
        db.collection<ReviewRow>('srs_reviews')
            .find({userId: uid, lang: {$in: selectedLangs}, reviewedAt: {$gte: since}, correct: {$in: [true, false]}})
            .sort({reviewedAt: -1})
            .limit(20_000)
            .toArray(),
    ]);

    const defIds = [...new Set(cards.map((c) => c.definitionId))];
    const defs = new Map(
        (await db.collection<{_id: ObjectId; word: string; lang: QueueLang; translation?: Partial<Record<QueueLang, string>>; examples?: {part_of_speech?: string}[]}>('definitions')
            .find({_id: {$in: defIds}}, {projection: {word: 1, lang: 1, translation: 1, examples: 1}})
            .toArray())
            .map((d) => [d._id.toHexString(), d]),
    );

    // agregacja per język + łączne statystyki
    const activeDaySet = new Set<string>();
    let totalMs = 0;
    let chunkMs = 0;
    let totalOk = 0;
    const revByLang = new Map<QueueLang, {n: number; ok: number; ms: number}>();
    const revByWord = new Map<string, {n: number; wrong: number; ms: number; wrongs: Map<string, number>}>();

    for (const r of reviews) {
        const ms = Math.min(r.timeTakenMs ?? 0, 120_000);
        totalMs += ms;
        if (r.mode === 'chunk') chunkMs += ms;
        if (r.correct) totalOk++;
        activeDaySet.add(new Date(r.reviewedAt).toISOString().slice(0, 10));

        const lstat = revByLang.get(r.lang) ?? {n: 0, ok: 0, ms: 0};
        lstat.n++;
        if (r.correct) lstat.ok++;
        lstat.ms += ms;
        revByLang.set(r.lang, lstat);

        const wk = `${r.lang}:${r.word.toLowerCase()}`;
        const wstat = revByWord.get(wk) ?? {n: 0, wrong: 0, ms: 0, wrongs: new Map<string, number>()};
        wstat.n++;
        wstat.ms += ms;
        if (!r.correct) {
            wstat.wrong++;
            const ans = (r.answer ?? '').trim();
            if (ans && ans.length <= 45) {
                wstat.wrongs.set(ans, (wstat.wrongs.get(ans) ?? 0) + 1);
            }
        }
        revByWord.set(wk, wstat);
    }

    // per-językowy snapshot (łącznie z estymowanym rozmiarem słownictwa θ z vocab.ts, jeśli są dowody)
    const perLang: LangSnapshot[] = await Promise.all(
        selectedLangs.map(async (lang) => {
            const lc = cards.filter((c) => c.lang === lang);
            const rstat = revByLang.get(lang) ?? {n: 0, ok: 0, ms: 0};
            const dueNow = lc.filter((c) => new Date(c.due) <= now).length;
            const mature = lc.filter((c) => c.state === 2 && c.stability >= 21).length;
            const leeches = lc.filter((c) => (c.lapses ?? 0) >= 2 && (c.stability ?? 0) < 21).length;
            const avgRetentionPct = lc.length
                ? Math.round((lc.reduce((s, c) => s + retrievability(c, now), 0) / lc.length) * 100)
                : 0;
            let estimatedVocab: number | null = null;
            try {
                const ev = await vocabEvidence(db, uid, lang);
                if (ev.length >= 3) {
                    const wl = await wordList(db, lang);
                    const rankOf = new Map(wl.map((w) => [w.word, w.rank]));
                    const started = new Set(lc.map((c) => rankOf.get(c.word)).filter((x): x is number => Boolean(x)));
                    const sum = summarize(posterior(ev), [100, 1000, 5000], started);
                    estimatedVocab = Math.round(sum.theta.median);
                }
            } catch {
                // brak danych do modelu — zostawiamy null
            }
            return {
                lang,
                explainVia: user.explainVia?.[lang] ?? nativeLanguage,
                cards: lc.length,
                mature,
                leeches,
                dueNow,
                avgRetentionPct,
                estimatedVocab,
                answers: rstat.n,
                accuracyPct: rstat.n ? Math.round((rstat.ok / rstat.n) * 100) : null,
                studyMinutes: +(rstat.ms / 60_000).toFixed(1),
            };
        }),
    );

    const FUNCTION_POS = new Set(['pronoun', 'preposition', 'conjunction', 'article', 'determiner', 'particle', 'auxiliary verb', 'interjection']);
    const problemWords: ProblemWordSummary[] = cards
        .map((c) => {
            const wk = `${c.lang}:${c.word.toLowerCase()}`;
            const st = revByWord.get(wk);
            const def = defs.get(c.definitionId.toHexString());
            const pos = def?.examples?.[0]?.part_of_speech?.toLowerCase() ?? '';
            const functionWord = FUNCTION_POS.has(pos);
            const attempts = st?.n ?? 0;
            const wrong = st?.wrong ?? 0;
            const minutesSpent = +((st?.ms ?? 0) / 60_000).toFixed(1);
            const r = retrievability(c, now);
            const pain =
                (c.lapses ?? 0) * 3.0 +
                wrong * 1.5 +
                Math.log1p((st?.ms ?? 0) / 1000) * 1.5 +
                (1 - r) * 3.0 +
                (attempts >= 3 && wrong / attempts >= 0.25 ? 3 : 0);
            const via = user.explainVia?.[c.lang as QueueLang] ?? nativeLanguage;
            const translation = def?.translation?.[via] ?? def?.translation?.[nativeLanguage] ?? def?.translation?.en ?? '';
            const topWrongAnswers = [...(st?.wrongs.entries() ?? [])]
                .sort((a, b) => b[1] - a[1])
                .slice(0, 4)
                .map(([typed, count]) => ({typed, count}));
            return {
                pain,
                summary: {
                    lang: c.lang as QueueLang,
                    word: c.word,
                    translation,
                    functionWord,
                    lapses: c.lapses ?? 0,
                    wrong,
                    attempts,
                    accuracyPct: attempts ? Math.round(((attempts - wrong) / attempts) * 100) : 100,
                    minutesSpent,
                    stabilityDays: +(c.stability ?? 0).toFixed(1),
                    retrievabilityPct: Math.round(r * 100),
                    topWrongAnswers,
                },
            };
        })
        .filter((x) => x.summary.wrong > 0 || x.summary.lapses > 0 || x.summary.minutesSpent >= 1.5)
        .sort((a, b) => b.pain - a.pain)
        .slice(0, limit)
        .map((x) => x.summary);

    const wrongReviews = reviews.filter((r) => !r.correct);
    const confusionPairs = extractConfusionPairs(wrongReviews, 20);
    const recentMistakes: RecentMistake[] = wrongReviews.slice(0, 20).map((r) => ({
        reviewId: r._id.toHexString(),
        prompt: r.prompt ?? null,
        shownTranslation: r.shownTranslation ?? null,
        lang: r.lang,
        word: r.word,
        mode: r.mode,
        expected: (r.expected ?? r.word).trim(),
        answer: (r.answer ?? '').trim(),
        reviewedAt: new Date(r.reviewedAt).toISOString(),
    }));

    return {
        generatedAt: now.toISOString(),
        nativeLanguage,
        selectedLangs,
        learningLanguages,
        days,
        totals: {
            cards: cards.length,
            answers: reviews.length,
            accuracyPct: reviews.length ? Math.round((totalOk / reviews.length) * 100) : null,
            studyMinutes: +(totalMs / 60_000).toFixed(1),
            activeDays: activeDaySet.size,
            chunkTimePct: totalMs > 0 ? Math.round((chunkMs / totalMs) * 100) : 0,
        },
        perLang,
        confusionPairs,
        problemWords,
        recentMistakes,
    };
}

// Składa gotowy do wklejenia w ChatGPT / Claude prompt z konkretnym wsadem z nauki użytkownika
export function renderTutorPrompt(
    diag: LearningDiagnostic,
    opts: {focus?: TutorFocus; promptLang?: 'pl' | 'en'} = {},
): string {
    const focus: TutorFocus = opts.focus ?? 'grammar';
    const isPl = (opts.promptLang ?? (diag.nativeLanguage === 'pl' ? 'pl' : 'en')) === 'pl';
    const langNames = isPl ? LANG_LABELS_PL : LANG_LABELS_EN;
    const langsList = diag.selectedLangs.map((l) => `${langNames[l]} (${l.toUpperCase()})`).join(', ');

    const lines: string[] = [];

    if (isPl) {
        lines.push(`Jesteś moim prywatnym tutorem językowym. Poniżej masz prawdziwe dane z mojej aplikacji SRS (LexiDrift) z ostatnich ${diag.days} dni.`);
        lines.push(`Mój język ojczysty: ${langNames[diag.nativeLanguage]}. Języki objęte tą sesją: ${langsList}.`);
        lines.push('');
        if (focus === 'grammar') {
            lines.push('CEL SESJI (gramatyka i mylone słowa):');
            lines.push('1. Przeanalizuj moje najczęstsze pomyłki (szczególnie pary mylonych słów i słowa funkcyjne — rodzajniki, zaimki, przyimki, przypadki, czasy).');
            lines.push('2. Wypisz 2–3 główne luki gramatyczne, z których wynikają te błędy — krótko, konkretnie, z analogiami do języka polskiego gdzie to pomaga.');
            lines.push('3. Wyjaśnij w pigułce różnice między 4–5 parami słów, które najczęściej mylę, na krótkich kontrastowych zdaniach.');
            lines.push('4. Potem poprowadź ze mną interaktywną mini-sesję ćwiczeniową: zadawaj po JEDNYM krótkim zdaniu z luką lub pytaniu naraz, poczekaj na moją odpowiedź, popraw i w 1 zdaniu wyjaśnij DLACZEGO.');
        } else if (focus === 'vocab') {
            lines.push('CEL SESJI (trudne słownictwo i niuanse):');
            lines.push('1. Przeanalizuj poniższe słowa, które zjadają mi najwięcej czasu i gdzie robię najwięcej błędów.');
            lines.push('2. Zgrupuj słowa, które mi się zlewają lub mylą, i daj konkretne skojarzenia / kontrastowe przykłady w naturalnych zdaniach.');
            lines.push('3. Potem odpytaj mnie interaktywnie po jednym zdaniu naraz, sprawdzając czy czuję różnicę w użyciu.');
        } else {
            lines.push('CEL SESJI (pełny przegląd nauki + coaching):');
            lines.push('1. Oceń mój aktualny profil nauki, tempo i główne wąskie gardła.');
            lines.push('2. Wskaż kluczowe braki gramatyczne i pary mylonych słów z moich realnych błędów.');
            lines.push('3. Zaproponuj krótki 15-minutowy plan na dziś i zacznij ze mną interaktywny trening od najtrudniejszego wzorca (po 1 pytaniu naraz).');
        }
    } else {
        lines.push(`You are my personal language tutor. Below is real study data exported from my SRS app (LexiDrift) covering the last ${diag.days} days.`);
        lines.push(`Native language: ${langNames[diag.nativeLanguage]}. Languages for this session: ${langsList}.`);
        lines.push('');
        if (focus === 'grammar') {
            lines.push('SESSION GOAL (grammar gaps & confused words):');
            lines.push('1. Analyze my most frequent mistakes — especially confusion pairs and function words (articles, pronouns, prepositions, cases, tenses).');
            lines.push(`2. Pinpoint the top 2–3 underlying grammar gaps causing these mistakes, using clear analogies to ${langNames[diag.nativeLanguage]} where helpful.`);
            lines.push('3. Briefly contrast the top 4–5 confused word pairs with crisp, memorable example sentences (no textbook walls of text).');
            lines.push('4. Then run an interactive coaching drill: ask ONE short fill-in-the-blank or contrast question at a time, wait for my answer, and explain WHY in 1–2 sentences.');
        } else if (focus === 'vocab') {
            lines.push('SESSION GOAL (hardest words & nuances):');
            lines.push('1. Review my hardest, most time-consuming words and what I actually typed wrong.');
            lines.push('2. Group easily confused meanings and give crisp contrast examples and memory hooks.');
            lines.push('3. Then quiz me interactively one sentence at a time.');
        } else {
            lines.push('SESSION GOAL (full learning review + coaching):');
            lines.push('1. Diagnose my study profile, bottlenecks, and error patterns.');
            lines.push('2. Highlight the top grammar/usage gaps from my actual mistakes.');
            lines.push('3. Propose a focused 15-minute drill and start coaching me interactively one question at a time.');
        }
    }

    lines.push('');
    lines.push('---');
    lines.push(isPl ? '### 1. Podsumowanie umiejętności' : '### 1. Learning summary');
    lines.push(
        isPl
            ? `- Ostatnie ${diag.days} dni: ${diag.totals.activeDays} aktywnych dni, ${diag.totals.answers} odpowiedzi (${diag.totals.accuracyPct ?? '—'}% celności), ${diag.totals.studyMinutes} min nauki (${diag.totals.chunkTimePct}% czasu w trybie luk/zwrotów na słowach funkcyjnych).`
            : `- Last ${diag.days} days: ${diag.totals.activeDays} active days, ${diag.totals.answers} answers (${diag.totals.accuracyPct ?? '—'}% accuracy), ${diag.totals.studyMinutes} min studied (${diag.totals.chunkTimePct}% spent on function-word chunks).`,
    );
    for (const p of diag.perLang) {
        const vocabEst = p.estimatedVocab ? (isPl ? `, szac. słownictwo ~${p.estimatedVocab}` : `, est. vocab ~${p.estimatedVocab}`) : '';
        lines.push(
            `- **${p.lang.toUpperCase()}** (via ${p.explainVia.toUpperCase()}): ${p.cards} ${isPl ? 'kart' : 'cards'} (${p.mature} mature, ${p.leeches} leeches), ${isPl ? 'celność' : 'accuracy'} ${p.accuracyPct ?? '—'}%, R=${p.avgRetentionPct}%, ${p.studyMinutes} min${vocabEst}`,
        );
    }

    if (diag.confusionPairs.length) {
        lines.push('');
        lines.push(isPl ? '### 2. Najczęstsze pary mylonych słów (oczekiwane → co wpisałem)' : '### 2. Most frequent confusion pairs (expected → what I typed)');
        for (const cp of diag.confusionPairs.slice(0, 15)) {
            lines.push(`- [${cp.lang.toUpperCase()}] **${cp.expected}** → \`${cp.typed}\` (${cp.count}×, ${cp.modes.join('/')})`);
        }
    }

    const filteredProblems = focus === 'grammar'
        ? [...diag.problemWords].sort((a, b) => Number(b.functionWord) - Number(a.functionWord) || b.wrong - a.wrong)
        : diag.problemWords;

    if (filteredProblems.length) {
        lines.push('');
        lines.push(isPl ? '### 3. Najbardziej problematyczne słowa' : '### 3. Most problematic words');
        for (const w of filteredProblems.slice(0, 18)) {
            const wrongs = w.topWrongAnswers.length
                ? ` | ${isPl ? 'pomyłki' : 'typed'}: ${w.topWrongAnswers.map((x) => `\`${x.typed}\` (${x.count}×)`).join(', ')}`
                : '';
            const tag = w.functionWord ? (isPl ? ' [funkcyjne]' : ' [function]') : '';
            lines.push(
                `- [${w.lang.toUpperCase()}] **${w.word}**${w.translation ? ` (${w.translation})` : ''}${tag}: ${w.wrong}/${w.attempts} ${isPl ? 'błędów' : 'wrong'} (${w.accuracyPct}%), ${w.lapses} lapses, ${w.minutesSpent} min${wrongs}`,
            );
        }
    }

    if (diag.recentMistakes.length) {
        lines.push('');
        lines.push(isPl ? '### 4. Próbka ostatnich błędów' : '### 4. Sample recent mistakes');
        for (const m of diag.recentMistakes.slice(0, 10)) {
            if (!m.answer) continue;
            lines.push(`- [${m.lang.toUpperCase()} · ${m.mode}] "${m.word}" — ${isPl ? 'oczekiwane' : 'expected'}: \`${m.expected}\`, ${isPl ? 'wpisałem' : 'typed'}: \`${m.answer}\``);
        }
    }

    lines.push('---');
    lines.push(isPl ? 'Zacznij od diagnozy i pierwszych 2–3 kluczowych reguł, a potem zadaj mi pierwsze pytanie ćwiczebne.' : 'Start with a sharp diagnosis of the top 2–3 rules I am missing, then give me my first practice question.');

    return lines.join('\n');
}
