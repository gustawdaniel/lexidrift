// Listen (techno ze słówkami): renderowanie w tle po stronie serwera → MP3 na S3 + trwała biblioteka w MongoDB.
// Automatycznie wybiera najtrudniejsze i najbardziej czasochłonne słowa ze WSZYSTKICH uczonych języków użytkownika,
// dopasowuje definicje/tłumaczenia do per-językowego `explainVia[lang]` i buduje dzienny miks w tle,
// żeby po otwarciu /listen od razu klikać Play (bez czekania i z działaniem na wygaszonym ekranie).
import {spawn} from 'node:child_process';
import {ObjectId, type Db} from 'mongodb';
import {config} from '../config';
import {S3Adapter} from '../helpers/storage/s3';
import {type CardDoc, retrievability} from './srs';
import type {QueueLang} from './readest';

export interface ListenTrackItem {
    word: string;
    wordLang: QueueLang;
    translation: string;        // tłumaczenie lub krótka definicja (w języku explainVia[lang])
    translationLang: QueueLang;
    definition?: string;        // zwięzła definicja w języku objaśnień
    sentence?: string;
    sentenceTranslation?: string;
    mono: boolean;
    lapses: number;
    wrongCount: number;
    timeSpentSec: number;
}

export interface ListenTimelineEntry {
    index: number;
    start: number;
    end: number;
    recallFrom: number;
    revealAt: number;
    item: ListenTrackItem;
}

export interface ListenTrackDoc {
    _id?: ObjectId;
    userId: ObjectId;
    title: string;
    dayKey: string | null;
    kind: 'daily' | 'custom';
    status: 'pending' | 'rendering' | 'ready' | 'failed';
    error?: string | null;
    bpm: number;
    targetCount: number;
    langs: QueueLang[];
    wordCount: number;
    durationSec: number;
    audioUrl: string | null;
    s3Key: string | null;
    timeline: ListenTimelineEntry[];
    createdAt: Date;
    updatedAt: Date;
}

interface ListenUserDoc {
    _id: ObjectId;
    language?: QueueLang;
    defaultLanguageToLearn?: QueueLang;
    learningLanguages?: QueueLang[];
    explainVia?: Partial<Record<QueueLang, QueueLang>>;
    reminder?: {tz?: number};
}

interface ListenDefDoc {
    _id: ObjectId;
    word: string;
    lang: QueueLang;
    translation: Partial<Record<QueueLang, string>>;
    definition: Partial<Record<QueueLang, string>>;
    examples?: ({part_of_speech?: string} & Partial<Record<QueueLang, string>>)[];
}

let listenIndexesReady = false;

export async function ensureListenIndexes(db: Db) {
    if (listenIndexesReady) return;
    const col = db.collection<ListenTrackDoc>('listen_tracks');
    await col.createIndex({userId: 1, createdAt: -1});
    await col.createIndex({status: 1, createdAt: 1});
    await col.createIndex(
        {userId: 1, kind: 1, dayKey: 1},
        {unique: true, partialFilterExpression: {dayKey: {$type: 'string'}}},
    );
    listenIndexesReady = true;
}

// Skraca definicję słownikową do jednego naturalnego zdania do przeczytania na głos
export function shortDefinition(raw: string | undefined, maxWords = 14): string {
    if (!raw) return '';
    const cleaned = raw.replace(/\([^)]*\)/g, '').replace(/\s+/g, ' ').trim();
    if (!cleaned) return '';
    const firstSentence = cleaned.split(/[.!?]/)[0]?.trim() ?? '';
    const words = firstSentence.split(/\s+/).filter(Boolean);
    if (words.length <= maxWords) return words.join(' ');
    const cut = words.slice(0, maxWords);
    while (cut.length > 4 && /^(of|the|a|an|to|and|or|that|which|with|for|in|on|by|as|is|are|w|z|do|na|i|oraz|lub|że|który|która|które)$/i.test(cut[cut.length - 1])) {
        cut.pop();
    }
    return cut.join(' ');
}

// Wynik "bólu" słowa: im więcej zjadło czasu, im więcej błędów/lapses i im niższa retencja — tym wyżej w kolejce do osłuchania
export function computePainScore(p: {
    lapses: number;
    difficulty: number;
    stability: number;
    retrievability: number;
    totalTimeSec: number;
    wrong: number;
    recentWrong: number;
    hinted: number;
    attempts: number;
    inLastTrack: boolean;
}): number {
    const acc = p.attempts > 0 ? (p.attempts - p.wrong) / p.attempts : 0.5;
    const timePain = Math.log1p(Math.max(0, p.totalTimeSec)) * 1.4;
    const errorPain = p.lapses * 2.5 + p.wrong * 1.2 + p.recentWrong * 2.5 + p.hinted * 0.6 + (1 - acc) * 4.0;
    const memoryPain = (1 - p.retrievability) * 3.5 + (p.difficulty / 10) * 2.0 + (p.stability < 7 ? 1.5 : 0);
    return +(timePain + errorPain + memoryPain - (p.inLastTrack ? 2.5 : 0)).toFixed(3);
}

// Równomiernie przeplata najtrudniejsze słowa ze wszystkich uczonych języków
export function interleaveByLang<T extends {wordLang: string}>(items: T[], limit: number): T[] {
    const byLang = new Map<string, T[]>();
    for (const it of items) {
        const list = byLang.get(it.wordLang);
        if (list) list.push(it);
        else byLang.set(it.wordLang, [it]);
    }
    const queues = [...byLang.values()];
    const out: T[] = [];
    while (out.length < limit && queues.some((q) => q.length > 0)) {
        for (const q of queues) {
            const next = q.shift();
            if (next) out.push(next);
            if (out.length >= limit) break;
        }
    }
    return out;
}

export function localDayKey(now = new Date(), tzOffsetMin = 0): string {
    const local = new Date(now.getTime() - tzOffsetMin * 60_000);
    return local.toISOString().slice(0, 10);
}

export function formatTrackTitle(kind: 'daily' | 'custom', dayKey: string | null, bpm: number): string {
    if (kind === 'daily' && dayKey) {
        const d = new Date(`${dayKey}T12:00:00Z`);
        const label = d.toLocaleDateString('en-US', {month: 'short', day: 'numeric', timeZone: 'UTC'});
        return `Daily drill · ${label}`;
    }
    return `Hard words mix · ${bpm} BPM`;
}

// Wybiera najtrudniejsze / najbardziej czasochłonne słowa ze wszystkich uczonych języków użytkownika
export async function pickPainWords(db: Db, user: ListenUserDoc, count: number): Promise<ListenTrackItem[]> {
    const nativeLanguage: QueueLang = user.language ?? 'en';
    const learningLanguages: QueueLang[] = user.learningLanguages?.length
        ? user.learningLanguages
        : [user.defaultLanguageToLearn ?? 'es'];
    const explainVia = Object.fromEntries(
        learningLanguages.map((l) => [l, user.explainVia?.[l] ?? nativeLanguage]),
    ) as Record<QueueLang, QueueLang>;

    const cards = await db.collection<CardDoc>('srs_cards')
        .find({userId: user._id, lang: {$in: learningLanguages}})
        .toArray();
    if (!cards.length) return [];

    const sevenDaysAgo = new Date(Date.now() - 7 * 86_400_000);
    const reviewStats = await db.collection('srs_reviews').aggregate<{
        _id: ObjectId;
        totalMs: number;
        wrong: number;
        recentWrong: number;
        hinted: number;
        attempts: number;
    }>([
        {$match: {userId: user._id, lang: {$in: learningLanguages}, correct: {$in: [true, false]}}},
        {$group: {
            _id: '$definitionId',
            totalMs: {$sum: {$min: [{$ifNull: ['$timeTakenMs', 0]}, 120_000]}},
            wrong: {$sum: {$cond: ['$correct', 0, 1]}},
            recentWrong: {$sum: {$cond: [{$and: [{$eq: ['$correct', false]}, {$gte: ['$reviewedAt', sevenDaysAgo]}]}, 1, 0]}},
            hinted: {$sum: {$cond: [{$gt: [{$ifNull: ['$hintLevel', 0]}, 0]}, 1, 0]}},
            attempts: {$sum: 1},
        }},
    ]).toArray();
    const statsByDef = new Map(reviewStats.map((r) => [r._id.toHexString(), r]));

    // lekka kara dla słów z poprzedniego gotowego miksu, żeby kolejne dni nie były identyczne 1:1
    const lastReady = await db.collection<ListenTrackDoc>('listen_tracks')
        .findOne({userId: user._id, status: 'ready'}, {sort: {createdAt: -1}, projection: {timeline: 1}});
    const lastWords = new Set((lastReady?.timeline ?? []).map((t) => `${t.item.wordLang}:${t.item.word.toLowerCase()}`));

    const now = new Date();
    const scored = cards.map((card) => {
        const st = statsByDef.get(card.definitionId.toHexString());
        const totalTimeSec = Math.round((st?.totalMs ?? 0) / 1000);
        const r = retrievability(card, now);
        const pain = computePainScore({
            lapses: card.lapses ?? 0,
            difficulty: card.difficulty ?? 5,
            stability: card.stability ?? 1,
            retrievability: r,
            totalTimeSec,
            wrong: st?.wrong ?? 0,
            recentWrong: st?.recentWrong ?? 0,
            hinted: st?.hinted ?? 0,
            attempts: st?.attempts ?? 0,
            inLastTrack: lastWords.has(`${card.lang}:${card.word.toLowerCase()}`),
        });
        return {card, pain, wrong: st?.wrong ?? 0, totalTimeSec};
    }).sort((a, b) => b.pain - a.pain);

    // Pobierz definicje dla kandydatów (z zapasem na wypadek brakujących definicji)
    const topCandidates = scored.slice(0, Math.max(count * 3, 36));
    const defIds = topCandidates.map((c) => c.card.definitionId);
    const defs = new Map(
        (await db.collection<ListenDefDoc>('definitions').find({_id: {$in: defIds}}).toArray())
            .map((d) => [d._id.toHexString(), d]),
    );

    const built: ListenTrackItem[] = [];
    for (const {card, wrong, totalTimeSec} of topCandidates) {
        const def = defs.get(card.definitionId.toHexString());
        if (!def) continue;
        const lang = def.lang;
        const via: QueueLang = explainVia[lang] ?? nativeLanguage;
        const mono = via === lang;
        const defText = shortDefinition(def.definition?.[via] ?? def.definition?.en ?? '');
        const trText = mono ? defText : (def.translation?.[via] ?? def.translation?.en ?? defText);
        const ex = def.examples?.[0];
        built.push({
            word: def.word,
            wordLang: lang,
            translation: trText,
            translationLang: via,
            ...(defText ? {definition: defText} : {}),
            ...(ex?.[lang] ? {sentence: ex[lang]} : {}),
            ...(!mono && ex?.[via] ? {sentenceTranslation: ex[via]} : {}),
            mono,
            lapses: card.lapses ?? 0,
            wrongCount: wrong,
            timeSpentSec: totalTimeSec,
        });
    }

    return interleaveByLang(built, count);
}

// ---------------- Planowanie taktów ----------------

const INTRO_BARS = 4;
const OUTRO_BARS = 4;
const MAX_ANSWER_SEC = 7.5;
const BASS_ROOTS = [45, 45, 41, 43]; // A-moll: A A F G

type BarKind = 'intro' | 'full' | 'break' | 'drop' | 'outro';

export interface PlannedClip {
    lang: QueueLang;
    text: string;
    bar: number;
    echo: boolean;
}

export interface TrackPlan {
    bars: BarKind[];
    clips: PlannedClip[];
    timeline: {index: number; startBar: number; endBar: number; recallBar: number; revealBar: number}[];
}

// Tekst odpowiedzi czytany na dropie: w trybie jednojęzycznym zwięzła definicja, w dwujęzycznym tłumaczenie + krótka definicja
export function spokenAnswerFor(it: ListenTrackItem): string {
    if (it.mono) return it.translation;
    const def = it.definition?.trim();
    if (!def) return it.translation;
    // nie powtarzaj definicji jeśli jest niemal identyczna z tłumaczeniem lub za długa
    if (def.toLowerCase() === it.translation.toLowerCase() || def.split(/\s+/).length > 11) {
        return it.translation;
    }
    return `${it.translation}. ${def}`;
}

export function planTrack(items: ListenTrackItem[], durations: Map<string, number>, barSec: number): TrackPlan {
    const bars: BarKind[] = Array(INTRO_BARS).fill('intro');
    const clips: PlannedClip[] = [];
    const timeline: TrackPlan['timeline'] = [];
    const barsFor = (lang: string, text: string | undefined) =>
        text ? Math.max(1, Math.ceil(((durations.get(`${lang}:${text}`) ?? barSec) + 0.3) / barSec)) : 0;

    items.forEach((it, index) => {
        const start = bars.length;
        const wordBars = barsFor(it.wordLang, it.word);
        clips.push({lang: it.wordLang, text: it.word, bar: start, echo: true});
        for (let i = 0; i < wordBars; i++) bars.push('full');

        // 2 takty breaku z riserem na przypomnienie
        bars.push('break', 'break');
        const reveal = bars.length;

        const answer = spokenAnswerFor(it);
        const answerSec = durations.get(`${it.translationLang}:${answer}`) ?? 0;
        let dropped = false;
        if (answer && answerSec > 0 && answerSec <= MAX_ANSWER_SEC) {
            const n = barsFor(it.translationLang, answer);
            clips.push({lang: it.translationLang, text: answer, bar: bars.length, echo: false});
            bars.push('drop');
            for (let i = 1; i < n; i++) bars.push('full');
            dropped = true;
        }

        // powtórzenie słowa + przykładowe zdanie (i tłumaczenie zdania w trybie dwujęzycznym)
        clips.push({lang: it.wordLang, text: it.word, bar: bars.length, echo: false});
        bars.push(dropped ? 'full' : 'drop');
        for (let i = 1; i < wordBars; i++) bars.push('full');

        for (const [lang, text] of [
            [it.wordLang, it.sentence],
            [it.translationLang, it.sentenceTranslation],
        ] as const) {
            if (!text || !durations.has(`${lang}:${text}`)) continue;
            const n = barsFor(lang, text);
            clips.push({lang, text, bar: bars.length, echo: false});
            for (let i = 0; i < n; i++) bars.push('full');
        }

        if ((bars.length - start) % 2) bars.push('full');
        timeline.push({index, startBar: start, endBar: bars.length, recallBar: start + wordBars, revealBar: reveal});
    });

    for (let i = 0; i < OUTRO_BARS; i++) bars.push('outro');
    return {bars, clips, timeline};
}

// ---------------- Syntezator DSP (czysty TypeScript Float32 PCM) ----------------

function midiHz(n: number): number {
    return 440 * 2 ** ((n - 69) / 12);
}

// Deterministyczny PRNG do szumu (hi-hat, clap, riser)
function mulberry32(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a |= 0;
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296 * 2 - 1;
    };
}

function addKick(L: Float32Array, R: Float32Array, sr: number, tSec: number) {
    const start = Math.floor(tSec * sr);
    const len = Math.floor(0.36 * sr);
    let phase = 0;
    for (let i = 0; i < len && start + i < L.length; i++) {
        const t = i / sr;
        const freq = t < 0.12 ? 150 * (45 / 150) ** (t / 0.12) : 45;
        phase += (2 * Math.PI * freq) / sr;
        const attack = Math.min(1, t / 0.002);
        const env = attack * Math.exp(-t * 15);
        const s = Math.sin(phase) * env * 0.78;
        L[start + i] += s;
        R[start + i] += s;
    }
}

function addHat(L: Float32Array, R: Float32Array, sr: number, tSec: number, open: boolean, level: number, rnd: () => number) {
    const start = Math.floor(tSec * sr);
    const dur = open ? 0.18 : 0.045;
    const len = Math.floor(dur * sr);
    const decay = open ? 24 : 95;
    // 1-polowy filtr górnoprzepustowy ~7.5 kHz
    const rc = 1 / (2 * Math.PI * 7500);
    const alpha = rc / (rc + 1 / sr);
    let prevX = 0;
    let prevY = 0;
    for (let i = 0; i < len && start + i < L.length; i++) {
        const x = rnd();
        const y = alpha * (prevY + x - prevX);
        prevX = x;
        prevY = y;
        const s = y * Math.exp(-(i / sr) * decay) * level * 0.55;
        L[start + i] += s;
        R[start + i] += s;
    }
}

function addClap(L: Float32Array, R: Float32Array, sr: number, tSec: number, rnd: () => number) {
    const start = Math.floor(tSec * sr);
    const len = Math.floor(0.22 * sr);
    const f0 = 1500;
    const w0 = (2 * Math.PI * f0) / sr;
    const damp = 0.85;
    let low = 0;
    let band = 0;
    for (let i = 0; i < len && start + i < L.length; i++) {
        const t = i / sr;
        const burst =
            (t < 0.012 ? 0.55 : t < 0.024 ? 0.45 : 0.65) *
            Math.exp(-Math.max(0, t - 0.024) * 26);
        const x = rnd();
        const f = Math.min(0.8, 2 * Math.sin(w0 / 2));
        low += f * band;
        const high = x - low - damp * band;
        band += f * high;
        const s = band * burst * 0.38;
        L[start + i] += s;
        R[start + i] += s;
    }
}

function addBass(L: Float32Array, R: Float32Array, sr: number, tSec: number, midi: number, dur: number) {
    const start = Math.floor(tSec * sr);
    const len = Math.floor((dur + 0.02) * sr);
    const freq = midiHz(midi);
    let phase = 0;
    let low = 0;
    let band = 0;
    const q = 0.35; // umiarkowany rezonans techno
    for (let i = 0; i < len && start + i < L.length; i++) {
        const t = i / sr;
        phase = (phase + freq / sr) % 1;
        const saw = phase * 2 - 1;
        const cut = 900 * (180 / 900) ** Math.min(1, t / dur);
        const f = Math.min(0.85, 2 * Math.sin((Math.PI * cut) / sr));
        low += f * band;
        const high = saw - low - q * band;
        band += f * high;
        const attack = Math.min(1, t / 0.005);
        const env = attack * Math.exp(-t * (4.5 / dur));
        const s = low * env * 0.24;
        L[start + i] += s;
        R[start + i] += s;
    }
}

function addRiser(L: Float32Array, R: Float32Array, sr: number, tSec: number, dur: number, rnd: () => number) {
    const start = Math.floor(tSec * sr);
    const len = Math.floor(dur * sr);
    let low = 0;
    let band = 0;
    for (let i = 0; i < len && start + i < L.length; i++) {
        const p = i / len;
        // delikatny, nienachalny szum w tle przerwy na przypomnienie (bez ostrego syczenia 4–6 kHz)
        const cut = 350 * (2400 / 350) ** p;
        const f = Math.min(0.85, 2 * Math.sin((Math.PI * cut) / sr));
        const x = rnd();
        low += f * band;
        const high = x - low - 0.9 * band;
        band += f * high;
        const env = p < 0.95 ? (p / 0.95) ** 2 : (1 - p) / 0.05;
        const s = band * env * 0.032;
        L[start + i] += s;
        R[start + i] += s;
    }
}

export function synthesizePcm(
    plan: TrackPlan,
    clipsPcm: Map<string, Float32Array>,
    bpm: number,
    sampleRate = 32_000,
): {left: Float32Array; right: Float32Array; durationSec: number} {
    const beat = 60 / bpm;
    const barSec = beat * 4;
    const durationSec = +(plan.bars.length * barSec + 1.5).toFixed(2);
    const totalSamples = Math.ceil(durationSec * sampleRate);

    const musicL = new Float32Array(totalSamples);
    const musicR = new Float32Array(totalSamples);
    const voiceL = new Float32Array(totalSamples);
    const voiceR = new Float32Array(totalSamples);
    const rnd = mulberry32(0x1e31d41f);

    // 1) Bębny, bas i risery takt po takcie
    plan.bars.forEach((kind, b) => {
        const t0 = b * barSec;
        const root = BASS_ROOTS[b % BASS_ROOTS.length];
        for (let q = 0; q < 4; q++) {
            const t = t0 + q * beat;
            const fullKick = kind === 'full' || kind === 'drop' || (kind === 'intro' && b >= 2) || (kind === 'outro' && b < plan.bars.length - 2);
            if (fullKick) addKick(musicL, musicR, sampleRate, t);
            if (kind !== 'intro' || b >= 1) addHat(musicL, musicR, sampleRate, t + beat / 2, q % 2 === 1, kind === 'break' ? 0.09 : 0.24, rnd);
            if (kind !== 'break') addHat(musicL, musicR, sampleRate, t, false, 0.08, rnd);
            if ((kind === 'drop' || kind === 'full') && (q === 1 || q === 3) && b % 2 === 1) addClap(musicL, musicR, sampleRate, t, rnd);
            if (kind === 'full' || kind === 'drop' || (kind === 'outro' && b < plan.bars.length - 2)) {
                addBass(musicL, musicR, sampleRate, t + beat / 2, root, beat * 0.45);
                if (kind === 'drop') addBass(musicL, musicR, sampleRate, t + beat * 0.75, root + 12, beat * 0.2);
            }
        }
        if (kind === 'break' && plan.bars[b - 1] !== 'break') addRiser(musicL, musicR, sampleRate, t0, barSec * 2, rnd);
    });

    // 2) Klipy głosowe + maska ściszania muzyki (sidechain ducking) + ping-pong echo na słowie
    const voiceActive = new Uint8Array(totalSamples);
    const echoDelay = Math.floor(beat * 0.75 * sampleRate);

    for (const c of plan.clips) {
        const pcm = clipsPcm.get(`${c.lang}:${c.text}`);
        if (!pcm || !pcm.length) continue;
        const start = Math.floor((c.bar * barSec + 0.02) * sampleRate);
        const padBefore = Math.floor(0.03 * sampleRate);
        const padAfter = Math.floor(0.08 * sampleRate);
        const aFrom = Math.max(0, start - padBefore);
        const aTo = Math.min(totalSamples, start + pcm.length + padAfter);
        for (let i = aFrom; i < aTo; i++) voiceActive[i] = 1;

        for (let i = 0; i < pcm.length && start + i < totalSamples; i++) {
            const s = pcm[i] * 0.95;
            voiceL[start + i] += s;
            voiceR[start + i] += s;
        }
        if (c.echo) {
            // 3 powtórzenia echa ósemką z kropką (lekki ping-pong stereo)
            for (let rep = 1; rep <= 3; rep++) {
                const gain = 0.42 * 0.42 ** (rep - 1);
                const off = start + echoDelay * rep;
                const panL = rep % 2 === 1 ? 0.75 : 0.35;
                const panR = rep % 2 === 1 ? 0.35 : 0.75;
                for (let i = 0; i < pcm.length && off + i < totalSamples; i++) {
                    voiceL[off + i] += pcm[i] * gain * panL;
                    voiceR[off + i] += pcm[i] * gain * panR;
                }
            }
        }
    }

    // 3) Płynny sidechain ducking + miękki limiter mastera (zero przesteru)
    const left = new Float32Array(totalSamples);
    const right = new Float32Array(totalSamples);
    const attackCoef = 1 - Math.exp(-1 / (0.02 * sampleRate));
    const releaseCoef = 1 - Math.exp(-1 / (0.16 * sampleRate));
    let duck = 1.0;

    for (let i = 0; i < totalSamples; i++) {
        const target = voiceActive[i] ? 0.30 : 1.0;
        duck += (target - duck) * (target < duck ? attackCoef : releaseCoef);
        const l = musicL[i] * duck * 0.85 + voiceL[i] * 1.1;
        const r = musicR[i] * duck * 0.85 + voiceR[i] * 1.1;
        left[i] = Math.tanh(l * 1.15) * 0.92;
        right[i] = Math.tanh(r * 1.15) * 0.92;
    }

    return {left, right, durationSec};
}

// ---------------- ffmpeg + vocalize ----------------

function runFfmpeg(args: string[], input: Buffer): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        const proc = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', ...args], {stdio: ['pipe', 'pipe', 'pipe']});
        const out: Buffer[] = [];
        const err: Buffer[] = [];
        proc.stdout.on('data', (chunk: Buffer) => out.push(chunk));
        proc.stderr.on('data', (chunk: Buffer) => err.push(chunk));
        proc.on('error', reject);
        proc.on('close', (code) => {
            if (code === 0) resolve(Buffer.concat(out));
            else reject(new Error(`ffmpeg exited ${code}: ${Buffer.concat(err).toString('utf8').slice(0, 300)}`));
        });
        proc.stdin.end(input);
    });
}

// Dekoduje nagranie TTS do mono Float32 PCM, przycina ciszę na końcach i wyrównuje głośność
async function decodeVoiceClip(audioBytes: Buffer, sampleRate: number): Promise<Float32Array> {
    const raw = await runFfmpeg(['-i', 'pipe:0', '-f', 'f32le', '-ac', '1', '-ar', String(sampleRate), 'pipe:1'], audioBytes);
    const count = Math.floor(raw.byteLength / 4);
    const samples = new Float32Array(count);
    for (let i = 0; i < count; i++) samples[i] = raw.readFloatLE(i * 4);

    // przytnij wiodącą i końcową ciszę
    let lo = 0;
    while (lo < count && Math.abs(samples[lo]) < 0.006) lo++;
    let hi = count - 1;
    while (hi > lo && Math.abs(samples[hi]) < 0.006) hi--;
    const trimmed = samples.subarray(Math.max(0, lo - 400), Math.min(count, hi + 800));
    if (!trimmed.length) return new Float32Array(0);

    // wyrównanie głośności (peak normalize do ~0.88)
    let peak = 0;
    for (let i = 0; i < trimmed.length; i++) {
        const a = Math.abs(trimmed[i]);
        if (a > peak) peak = a;
    }
    const gain = peak > 0.01 ? Math.min(3.0, 0.88 / peak) : 1;
    const out = new Float32Array(trimmed.length);
    for (let i = 0; i < trimmed.length; i++) out[i] = trimmed[i] * gain;
    return out;
}

async function encodeStereoMp3(left: Float32Array, right: Float32Array, sampleRate: number): Promise<Buffer> {
    const interleaved = Buffer.allocUnsafe(left.length * 8);
    for (let i = 0; i < left.length; i++) {
        interleaved.writeFloatLE(left[i], i * 8);
        interleaved.writeFloatLE(right[i], i * 8 + 4);
    }
    return runFfmpeg(
        ['-f', 'f32le', '-ar', String(sampleRate), '-ac', '2', '-i', 'pipe:0', '-b:a', '128k', '-f', 'mp3', 'pipe:1'],
        interleaved,
    );
}

async function fetchVoiceClip(lang: QueueLang, text: string, sampleRate: number): Promise<Float32Array | null> {
    if (!text.trim()) return null;
    try {
        const res = await fetch(`${config.VOCALIZE_URL}/speak`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...(config.SERVICE_TOKEN ? {'X-Service-Token': config.SERVICE_TOKEN} : {}),
            },
            body: JSON.stringify({lang, text, style: 'gtts'}),
            signal: AbortSignal.timeout(25_000),
        });
        if (!res.ok) return null;
        const {location} = (await res.json()) as {location?: string};
        if (!location) return null;
        const audioRes = await fetch(location, {signal: AbortSignal.timeout(25_000)});
        if (!audioRes.ok) return null;
        return await decodeVoiceClip(Buffer.from(await audioRes.arrayBuffer()), sampleRate);
    } catch {
        return null;
    }
}

// Renderuje pojedynczy rekord z `listen_tracks`, zapisuje MP3 na S3 i aktualizuje status → ready
export async function renderListenTrack(db: Db, track: ListenTrackDoc): Promise<void> {
    const col = db.collection<ListenTrackDoc>('listen_tracks');
    const id = track._id!;
    const sampleRate = 32_000;
    try {
        const user = await db.collection<ListenUserDoc>('users').findOne({_id: track.userId});
        if (!user) throw new Error('User not found');

        const items = await pickPainWords(db, user, track.targetCount);
        if (!items.length) throw new Error('No learned words yet — complete a few cards first');

        // zbierz unikalne klipy głosowe do pobrania równolegle (po 6 naraz, żeby nie dusić vocalize)
        const needed = new Map<string, {lang: QueueLang; text: string}>();
        for (const it of items) {
            const answer = spokenAnswerFor(it);
            for (const [lang, text] of [
                [it.wordLang, it.word],
                [it.translationLang, answer],
                [it.wordLang, it.sentence],
                [it.translationLang, it.sentenceTranslation],
            ] as const) {
                if (text?.trim()) needed.set(`${lang}:${text}`, {lang, text});
            }
        }

        const clipsPcm = new Map<string, Float32Array>();
        const queue = [...needed.entries()];
        const CONCURRENCY = 6;
        await Promise.all(
            Array.from({length: Math.min(CONCURRENCY, queue.length)}, async () => {
                while (queue.length) {
                    const entry = queue.shift();
                    if (!entry) break;
                    const [key, {lang, text}] = entry;
                    const pcm = await fetchVoiceClip(lang, text, sampleRate);
                    if (pcm && pcm.length) clipsPcm.set(key, pcm);
                }
            }),
        );

        if (!clipsPcm.size) throw new Error('Could not fetch any voice clips from vocalize');

        const durations = new Map<string, number>([...clipsPcm].map(([k, buf]) => [k, buf.length / sampleRate]));
        const beat = 60 / track.bpm;
        const barSec = beat * 4;
        const plan = planTrack(items, durations, barSec);
        const {left, right, durationSec} = synthesizePcm(plan, clipsPcm, track.bpm, sampleRate);
        const mp3 = await encodeStereoMp3(left, right, sampleRate);

        const s3Key = `listen/${track.userId.toHexString()}/${id.toHexString()}.mp3`;
        const s3 = new S3Adapter();
        const {location: audioUrl} = await s3.set(s3Key, mp3);

        const timeline: ListenTimelineEntry[] = plan.timeline.map((e) => ({
            index: e.index,
            start: +(e.startBar * barSec).toFixed(2),
            end: +(e.endBar * barSec).toFixed(2),
            recallFrom: +(e.recallBar * barSec).toFixed(2),
            revealAt: +(e.revealBar * barSec).toFixed(2),
            item: items[e.index],
        }));

        const langs = [...new Set(items.map((i) => i.wordLang))];
        await col.updateOne(
            {_id: id},
            {
                $set: {
                    status: 'ready',
                    error: null,
                    langs,
                    wordCount: items.length,
                    durationSec,
                    audioUrl,
                    s3Key,
                    timeline,
                    updatedAt: new Date(),
                },
            },
        );
    } catch (err) {
        await col.updateOne(
            {_id: id},
            {$set: {status: 'failed', error: (err as Error).message, updatedAt: new Date()}},
        );
    }
}

// Tworzy (jeśli jeszcze nie ma) dzisiejszy automatyczny miks dnia dla użytkownika
export async function ensureDailyTrack(db: Db, user: ListenUserDoc, tzOffsetMin?: number): Promise<ListenTrackDoc | null> {
    await ensureListenIndexes(db);
    const tz = tzOffsetMin ?? user.reminder?.tz ?? 0;
    const dayKey = localDayKey(new Date(), tz);
    const col = db.collection<ListenTrackDoc>('listen_tracks');
    const existing = await col.findOne({userId: user._id, kind: 'daily', dayKey});
    if (existing) return existing;

    const learningLanguages: QueueLang[] = user.learningLanguages?.length
        ? user.learningLanguages
        : [user.defaultLanguageToLearn ?? 'es'];
    const cardCount = await db.collection('srs_cards').countDocuments({userId: user._id, lang: {$in: learningLanguages}});
    if (cardCount < 1) return null;

    const now = new Date();
    const doc: ListenTrackDoc = {
        userId: user._id,
        title: formatTrackTitle('daily', dayKey, 128),
        dayKey,
        kind: 'daily',
        status: 'pending',
        error: null,
        bpm: 128,
        targetCount: 12,
        langs: learningLanguages,
        wordCount: 0,
        durationSec: 0,
        audioUrl: null,
        s3Key: null,
        timeline: [],
        createdAt: now,
        updatedAt: now,
    };
    try {
        const res = await col.insertOne(doc);
        return {...doc, _id: res.insertedId};
    } catch {
        // wyścig równoległego żądania: zwróć już utworzony dokument
        return col.findOne({userId: user._id, kind: 'daily', dayKey});
    }
}

// ---- Pętla w tle: codziennie buduje świeże miksy dla aktywnych użytkowników i renderuje kolejkę ----

let drainRunning = false;

export async function drainPendingListenTracks(getDbFn: () => Promise<Db>): Promise<number> {
    if (drainRunning) return 0;
    drainRunning = true;
    let processed = 0;
    try {
        const db = await getDbFn();
        await ensureListenIndexes(db);
        const col = db.collection<ListenTrackDoc>('listen_tracks');
        const staleBefore = new Date(Date.now() - 10 * 60_000);
        for (;;) {
            const job = await col.findOneAndUpdate(
                {
                    $or: [
                        {status: 'pending'},
                        {status: 'rendering', updatedAt: {$lt: staleBefore}},
                    ],
                },
                {$set: {status: 'rendering', updatedAt: new Date()}},
                {sort: {createdAt: 1}, returnDocument: 'after'},
            );
            if (!job) break;
            await renderListenTrack(db, job);
            processed++;
        }
    } finally {
        drainRunning = false;
    }
    return processed;
}

// Buduje codzienny miks dla każdego użytkownika aktywnego w ostatnich 14 dniach
async function scheduleDailyTracksForActiveUsers(getDbFn: () => Promise<Db>): Promise<void> {
    const db = await getDbFn();
    const since = new Date(Date.now() - 14 * 86_400_000);
    const activeIds = await db.collection('srs_reviews').distinct('userId', {reviewedAt: {$gte: since}});
    for (const rawId of activeIds) {
        if (!(rawId instanceof ObjectId)) continue;
        const user = await db.collection<ListenUserDoc>('users').findOne({_id: rawId});
        if (!user) continue;
        await ensureDailyTrack(db, user).catch(() => {});
    }
}

export function triggerListenDrain(getDbFn: () => Promise<Db>) {
    if (config.NODE_ENV === 'test' || config.NODE_ENV === 'e2e') return;
    void drainPendingListenTracks(getDbFn).catch((e) => console.error('[listen] drain error:', e));
}

export function startListenLoop(getDbFn: () => Promise<Db>) {
    const tick = async () => {
        try {
            await scheduleDailyTracksForActiveUsers(getDbFn);
            await drainPendingListenTracks(getDbFn);
        } catch (e) {
            console.error('[listen] background loop error:', e);
        }
    };
    setTimeout(() => void tick(), 15_000);
    setInterval(() => void tick(), 15 * 60_000);
}
