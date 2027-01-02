// Analiza piosenek z YouTube: oEmbed → LRCLIB → AI (autodetekcja języka, pełne tłumaczenie wersów bez cenzury,
// deterministyczne wyciągnięcie WSZYSTKICH unikalnych słów z tekstu + lematyzacja w AI) → automatyczna
// synchronizacja timestampów przez Whisper (word-level DP alignment w tle, zero ręcznej kalibracji).
import {fullRanks} from './fullList';
import {ObjectId, type Db} from 'mongodb';
import {config} from '../config';
import type {QueueLang} from './readest';
import {QUEUE_LANGS} from './readest';

export interface SongLine {
    index: number;
    timeSec: number | null;
    endSec?: number | null;
    text: string;
    translation: string;
    note?: string;
}

export interface SongVocabItem {
    word: string;       // forma słownikowa (lemat), dopasowana do `words` jeśli istnieje
    surface: string;    // forma z tekstu piosenki
    translation: string;
    lineIndex: number;
    rank: number | null;
    note?: string;
}

export interface WhisperWord {
    word: string;
    start: number;
    end: number;
}

export interface SongDoc {
    _id?: ObjectId;
    youtubeId: string;
    nativeLang: QueueLang;
    lang: QueueLang;
    title: string;
    artist: string;
    thumbnailUrl: string;
    lyricsSource: 'lrclib' | 'manual';
    lrcDurationSec?: number | null;
    syncStatus: 'pending' | 'aligned' | 'failed';
    alignClaimedAt?: Date | null;
    alignedAt?: Date | null;
    lines: SongLine[];
    vocab: SongVocabItem[];
    createdAt: Date;
    updatedAt: Date;
}

export interface UserSongDoc {
    _id?: ObjectId;
    userId: ObjectId;
    songId: ObjectId;
    youtubeId: string;
    lang: QueueLang;
    title: string;
    artist: string;
    knownWords: string[];
    addedAt: Date;
    updatedAt: Date;
}

const LANG_NAMES: Record<QueueLang, string> = {
    en: 'English', de: 'German', es: 'Spanish', pl: 'Polish', ru: 'Russian',
};

let songIndexesReady = false;

export async function ensureSongIndexes(db: Db) {
    if (songIndexesReady) return;
    await db.collection<SongDoc>('songs').createIndex({youtubeId: 1, nativeLang: 1}, {unique: true});
    await db.collection<SongDoc>('songs').createIndex({syncStatus: 1, createdAt: 1});
    await db.collection<UserSongDoc>('user_songs').createIndex({userId: 1, youtubeId: 1}, {unique: true});
    await db.collection<UserSongDoc>('user_songs').createIndex({userId: 1, addedAt: -1});
    songIndexesReady = true;
}

// Wyciąga 11-znakowe ID filmu z dowolnego linku YouTube / YouTube Music / youtu.be / shorts
export function extractYoutubeId(input: string): string | null {
    const raw = input.trim();
    if (/^[a-zA-Z0-9_-]{11}$/.test(raw)) return raw;
    try {
        const u = new URL(raw.startsWith('http') ? raw : `https://${raw}`);
        const host = u.hostname.replace(/^www\./, '').toLowerCase();
        if (host === 'youtu.be') {
            const id = u.pathname.split('/').filter(Boolean)[0];
            return id && /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
        }
        if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com' || host === 'youtube-nocookie.com') {
            const v = u.searchParams.get('v');
            if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;
            const parts = u.pathname.split('/').filter(Boolean);
            if (parts.length >= 2 && ['shorts', 'embed', 'live', 'v'].includes(parts[0]) && /^[a-zA-Z0-9_-]{11}$/.test(parts[1])) {
                return parts[1];
            }
        }
    } catch {
        return null;
    }
    return null;
}

// Oczyszcza tytuł z YouTube ("Ikkimel - BIKINI GRELL (prod. by Robbensohn | Offizielles Musikvideo)") → {artist, title}
export function cleanYoutubeMeta(rawTitle: string, rawAuthor: string): {artist: string; title: string} {
    const stripParens = (s: string) =>
        s
            .replace(/\s*[\(\[【][^)\]】]*(?:official|offiziell|video|musikvideo|audio|lyric|prod\.|visualizer|hd|4k|explicit|clip|mv)[^)\]】]*[\)\]】]/gi, '')
            .replace(/\s+/g, ' ')
            .trim();

    const cleanedAuthor = rawAuthor.replace(/\s*-\s*Topic$/i, '').replace(/VEVO$/i, '').trim();
    const cleanedTitle = stripParens(rawTitle);

    const sep = cleanedTitle.match(/^(.+?)\s+[-–—|]\s+(.+)$/);
    if (sep) {
        return {
            artist: sep[1].trim() || cleanedAuthor,
            title: stripParens(sep[2]),
        };
    }
    return {artist: cleanedAuthor, title: cleanedTitle};
}

// Parsuje format LRC ("[00:03.18] Ich sag: ...") na listę wersów z czasem w sekundach
export function parseLrc(lrc: string): {timeSec: number | null; text: string}[] {
    const out: {timeSec: number | null; text: string}[] = [];
    for (const rawLine of lrc.split(/\r?\n/)) {
        const stamps = [...rawLine.matchAll(/\[(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?\]/g)];
        if (!stamps.length) continue;
        const text = rawLine.replace(/\[\d{1,3}:\d{2}(?:\.\d{1,3})?\]/g, '').trim();
        if (!text) continue;
        for (const m of stamps) {
            const min = Number(m[1]);
            const sec = Number(m[2]);
            const frac = m[3] ? Number(m[3].padEnd(3, '0')) / 1000 : 0;
            out.push({timeSec: +(min * 60 + sec + frac).toFixed(2), text});
        }
    }
    return out.sort((a, b) => (a.timeSec ?? 0) - (b.timeSec ?? 0));
}

// Parsuje zwykły wklejony tekst (bez znaczników czasu)
export function parsePlainLyrics(text: string): {timeSec: number | null; text: string}[] {
    return text
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !/^\[[^\]]+\]$/.test(l))
        .slice(0, 200)
        .map((line) => ({timeSec: null, text: line}));
}

// Deterministycznie wyciąga WSZYSTKIE unikalne słowa z tekstu piosenki (z numerem pierwszego wersu).
// Dzięki temu AI nie może arbitralnie pominąć 80% słownictwa z piosenki.
export function extractUniqueTokens(lines: {text: string}[]): {token: string; lineIndex: number}[] {
    const seen = new Set<string>();
    const out: {token: string; lineIndex: number}[] = [];
    for (let i = 0; i < lines.length; i++) {
        // usuń zająknięcia wokalne z prefiksem literowym: "E-E-Eckstein" → "Eckstein", "A-a-a-ay" → "ay"
        const cleaned = lines[i].text.replace(/\b(\p{L})(?:-\1)+-(\p{L}+)/giu, '$2');
        const matches = cleaned.match(/['’]?\p{L}[\p{L}'’-]*/gu) ?? [];
        for (const raw of matches) {
            const tok = raw.replace(/^['’-]+|['’-]+$/g, '');
            if (!tok || [...tok].length < 2) continue;
            const key = tok.toLowerCase();
            if (seen.has(key)) continue;
            seen.add(key);
            out.push({token: tok, lineIndex: i});
        }
    }
    return out;
}

export async function fetchYoutubeMeta(youtubeId: string, fetchImpl: typeof fetch = fetch): Promise<{artist: string; title: string; thumbnailUrl: string}> {
    const url = `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${youtubeId}`)}&format=json`;
    const res = await fetchImpl(url, {signal: AbortSignal.timeout(8_000)});
    if (!res.ok) throw Object.assign(new Error(`Could not fetch YouTube video info (${res.status})`), {statusCode: 422});
    const data = (await res.json()) as {title?: string; author_name?: string; thumbnail_url?: string};
    const {artist, title} = cleanYoutubeMeta(data.title ?? youtubeId, data.author_name ?? '');
    return {
        artist,
        title,
        thumbnailUrl: data.thumbnail_url ?? `https://i.ytimg.com/vi/${youtubeId}/hqdefault.jpg`,
    };
}

interface LrclibHit {
    trackName?: string;
    artistName?: string;
    duration?: number;
    syncedLyrics?: string | null;
    plainLyrics?: string | null;
}

export async function searchLrclib(
    artist: string,
    title: string,
    fetchImpl: typeof fetch = fetch,
): Promise<{lines: {timeSec: number | null; text: string}[]; synced: boolean; durationSec: number | null} | null> {
    const queries = [
        `${artist} ${title}`.trim(),
        title.trim(),
    ].filter((q, i, arr) => q && arr.indexOf(q) === i);

    const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    const wantArtist = norm(artist);
    const wantTitle = norm(title);

    for (const q of queries) {
        const res = await fetchImpl(`https://lrclib.net/api/search?q=${encodeURIComponent(q)}`, {
            headers: {'User-Agent': 'LexiDrift/1.0 (https://lexidrift.com)'},
            signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) continue;
        const hits = (await res.json()) as LrclibHit[];
        if (!Array.isArray(hits) || !hits.length) continue;

        const scored = hits
            .filter((h) => h.syncedLyrics || h.plainLyrics)
            .map((h) => {
                let score = 0;
                if (h.syncedLyrics) score += 10;
                const ha = norm(h.artistName ?? '');
                const ht = norm(h.trackName ?? '');
                if (wantArtist && (ha.includes(wantArtist) || wantArtist.includes(ha))) score += 5;
                if (wantTitle && (ht.includes(wantTitle) || wantTitle.includes(ht))) score += 5;
                return {h, score};
            })
            .sort((a, b) => b.score - a.score);

        const best = scored[0]?.h;
        if (!best) continue;
        const durationSec = typeof best.duration === 'number' && Number.isFinite(best.duration) ? Math.round(best.duration) : null;
        if (best.syncedLyrics) {
            const parsed = parseLrc(best.syncedLyrics);
            if (parsed.length) return {lines: parsed, synced: true, durationSec};
        }
        if (best.plainLyrics) {
            const parsed = parsePlainLyrics(best.plainLyrics);
            if (parsed.length) return {lines: parsed, synced: false, durationSec};
        }
    }
    return null;
}

const STOPWORDS: Record<QueueLang, Set<string>> = {
    en: new Set(['the', 'and', 'you', 'that', 'with', 'this', 'from', 'have', 'not', 'but', 'what', 'your', 'just', 'like', 'know']),
    de: new Set(['ich', 'und', 'nicht', 'das', 'die', 'der', 'ein', 'ist', 'mir', 'mich', 'dich', 'sind', 'denn', 'aber', 'auch', 'mein', 'bist', 'alles', 'muss']),
    es: new Set(['que', 'los', 'las', 'por', 'para', 'con', 'una', 'pero', 'como', 'todo', 'esta', 'eres', 'cuando', 'quiero', 'tengo', 'donde']),
    pl: new Set(['nie', 'się', 'jest', 'tak', 'jak', 'dla', 'ale', 'czy', 'już', 'tylko', 'mnie', 'tego', 'tutaj', 'może', 'wszystko', 'gdzie']),
    ru: new Set(['что', 'это', 'как', 'меня', 'тебя', 'все', 'всё', 'она', 'они', 'нет', 'так', 'для', 'мой', 'твои', 'если']),
};

// Szybkie wykrywanie języka tekstu piosenki (zanim wywołamy AI, żeby od razu wybrać właściwy `explainVia[lang]`)
export function detectLyricsLang(lines: {text: string}[]): QueueLang | null {
    const sample = lines.slice(0, 40).map((l) => l.text).join(' ');
    const cyr = (sample.match(/[а-яёА-ЯЁ]/g) ?? []).length;
    if (cyr >= 15) return 'ru';

    const scores: Record<QueueLang, number> = {en: 0, de: 0, es: 0, pl: 0, ru: 0};
    const words = sample.toLowerCase().match(/\p{L}+/gu) ?? [];
    for (const w of words) {
        for (const l of ['en', 'de', 'es', 'pl', 'ru'] as const) {
            if (STOPWORDS[l].has(w)) scores[l] += 2;
        }
    }
    if (/[ßäöüÄÖÜ]/.test(sample)) scores.de += 4;
    if (/[ąćęłńóśźżĄĆĘŁŃÓŚŹŻ]/.test(sample)) scores.pl += 4;
    if (/[ñ¿¡]/.test(sample)) scores.es += 4;

    const ranked = (Object.entries(scores) as [QueueLang, number][]).sort((a, b) => b[1] - a[1]);
    return ranked[0][1] >= 4 ? ranked[0][0] : null;
}

async function openAiJson<T>(system: string, user: string, fetchImpl: typeof fetch, maxTokens = 8192): Promise<T> {
    if (!config.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY is not configured on the API');
    const res = await fetchImpl('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {'Content-Type': 'application/json', Authorization: `Bearer ${config.OPENAI_API_KEY}`},
        body: JSON.stringify({
            model: config.CHECK_MODEL,
            temperature: 0.2,
            max_tokens: maxTokens,
            response_format: {type: 'json_object'},
            messages: [{role: 'system', content: system}, {role: 'user', content: user}],
        }),
        signal: AbortSignal.timeout(90_000),
    });
    if (!res.ok) throw new Error(`AI song analysis failed: ${res.status} ${(await res.text()).slice(0, 300)}`);
    const payload = (await res.json()) as {choices: {message: {content: string}}[]};
    return JSON.parse(payload.choices[0].message.content) as T;
}

// Dwa równoległe wywołania AI:
// 1) Tłumaczenie WSZYSTKICH wersów + wykrycie języka,
// 2) Lematyzacja i tłumaczenie WSZYSTKICH unikalnych słów wyciętych deterministycznie z tekstu (w paczkach po max 80 słów, żeby model niczego nie uciął!).
export async function analyzeSongWithAi(
    rawLines: {timeSec: number | null; text: string}[],
    nativeLang: QueueLang,
    meta: {artist: string; title: string},
    fetchImpl: typeof fetch = fetch,
): Promise<{lang: QueueLang; lines: SongLine[]; vocab: Omit<SongVocabItem, 'rank'>[]}> {
    const numbered = rawLines.map((l, i) => `${i}: ${l.text}`).join('\n');
    const targetName = LANG_NAMES[nativeLang];
    const allTokens = extractUniqueTokens(rawLines);

    const system = `You analyze song lyrics for an adult language learner. Reply with valid JSON only.
CRITICAL: NEVER censor, soften, skip, or refuse profanity, swear words, slang, or explicit lyrics. Translate them accurately with matching colloquial/vulgar register in ${targetName}.`;

    // 1. Tłumaczenie wersów + detekcja języka
    const linesPromise = openAiJson<{lang: string; lines: {index: number; translation: string; note?: string}[]}>(
        system,
        `Song: "${meta.artist} - ${meta.title}"
Lyrics (indexed 0..${rawLines.length - 1}):
${numbered}

Tasks:
1. Detect the main language of the lyrics as one of: "en", "de", "es", "pl", "ru".
2. Translate EVERY line (0..${rawLines.length - 1}) naturally into ${targetName}, keeping slang and profanity uncensored. If a line uses slang, idioms, or wordplay, add a short "note" in ${targetName}.

Return JSON: {"lang": "de", "lines": [{"index": 0, "translation": "...", "note": "..."}]}`,
        fetchImpl,
    );

    // 2. Pełny rozkład słownictwa — paczki po 50 tokenów równolegle, żeby model ZAWSZE przerobił 100% słów z piosenki bez pomijania!
    const BATCH = 50;
    const tokenBatches: {token: string; lineIndex: number}[][] = [];
    for (let i = 0; i < allTokens.length; i += BATCH) tokenBatches.push(allTokens.slice(i, i + BATCH));

    const vocabPromises = tokenBatches.map((batch) => {
        const listStr = batch.map((t) => `${t.token} (line ${t.lineIndex})`).join(', ');
        return openAiJson<{
            items: {token: string; word: string; surface?: string; translation: string; lineIndex: number; note?: string; skip?: boolean}[];
        }>(
            system,
            `Song: "${meta.artist} - ${meta.title}"
Lyrics:
${numbered}

For EVERY SINGLE token in the list below, map it to its dictionary lemma and translate it into ${targetName} in the context of the song (uncensored, including slang and profanity).
Tokens (${batch.length} items — DO NOT OMIT ANY):
${listStr}

Rules:
- "token": exact input token from the list.
- "word": standard dictionary form (lemma). Capitalise German nouns ("Bühne", "Fotze", "Schlagring", "Führerschein", "Beuteschema"); verbs in infinitive (reconstruct separable verbs from the line: e.g. "lade" + "nach" → "nachladen", "schieße" + "ab" → "abschießen", "hacken's" → "hacken", "geh'n" → "gehen", "wär'n" → "sein").
- "surface": exact form as sung in the song.
- "translation": concise natural meaning in ${targetName} (uncensored).
- "lineIndex": line number where it appears.
- "note": optional short tag in ${targetName} (e.g. "wulgarne", "slang", "potocznie", "idiom").
- Set "skip": true ONLY for meaningless vocal fillers/proper artist names ("Mel", "Ikki", "Pintendari", "ey", "ay", "mhh") or detached verb prefixes already merged into a separable verb ("ab", "nach"). Keep ALL real words (nouns, verbs, adjectives, adverbs, pronouns, prepositions, slang, profanity).

Return JSON: {"items": [{"token": "...", "word": "...", "surface": "...", "translation": "...", "lineIndex": 0, "note": "..."}]}`,
            fetchImpl,
        );
    });

    const [linesRes, ...vocabBatches] = await Promise.all([linesPromise, ...vocabPromises]);

    const detected = String(linesRes.lang ?? '').toLowerCase() as QueueLang;
    if (!QUEUE_LANGS.has(detected)) {
        throw Object.assign(new Error(`Detected language "${linesRes.lang}" is not supported (supported: en, de, es, pl, ru)`), {statusCode: 422});
    }

    const transByIdx = new Map((linesRes.lines ?? []).map((l) => [l.index, l]));
    const lines: SongLine[] = rawLines.map((raw, index) => {
        const aiLine = transByIdx.get(index);
        return {
            index,
            timeSec: raw.timeSec,
            text: raw.text,
            translation: aiLine?.translation?.trim() || '',
            ...(aiLine?.note?.trim() ? {note: aiLine.note.trim()} : {}),
        };
    });

    const seenWords = new Set<string>();
    const vocab: Omit<SongVocabItem, 'rank'>[] = [];
    for (const batch of vocabBatches) {
        for (const v of batch.items ?? []) {
            if (v.skip) continue;
            const word = v.word?.trim();
            if (!word || word.length > 60) continue;
            const key = word.toLowerCase();
            if (seenWords.has(key)) continue;
            seenWords.add(key);
            const lineIndex = typeof v.lineIndex === 'number' && v.lineIndex >= 0 && v.lineIndex < lines.length ? v.lineIndex : 0;
            vocab.push({
                word,
                surface: v.surface?.trim() || v.token?.trim() || word,
                translation: v.translation?.trim() || '',
                lineIndex,
                ...(v.note?.trim() ? {note: v.note.trim()} : {}),
            });
        }
    }

    return {lang: detected, lines, vocab};
}

// Dopasowuje rangi i kanoniczną pisownię słownictwa z kolekcji `words`
export async function attachWordRanks(db: Db, lang: QueueLang, items: Omit<SongVocabItem, 'rank'>[]): Promise<SongVocabItem[]> {
    if (!items.length) return [];
    const lookupForms = new Set<string>();
    for (const it of items) {
        lookupForms.add(it.word);
        lookupForms.add(it.word.toLowerCase());
        if (lang === 'de' && it.word.length > 0) {
            lookupForms.add(it.word[0].toUpperCase() + it.word.slice(1).toLowerCase());
        }
    }
    const found = await db.collection<{word: string; rank: number}>('words')
        .find({lang, word: {$in: [...lookupForms]}}, {projection: {_id: 0, word: 1, rank: 1}})
        .toArray();
    const byExact = new Map(found.map((d) => [d.word, d]));
    const byLower = new Map<string, {word: string; rank: number}>();
    for (const d of found) {
        const k = d.word.toLowerCase();
        if (!byLower.has(k) || d.rank < byLower.get(k)!.rank) byLower.set(k, d);
    }

    const seen = new Set<string>();
    const out: SongVocabItem[] = [];
    for (const it of items) {
        const hit = byExact.get(it.word) ?? byLower.get(it.word.toLowerCase());
        const word = hit?.word ?? it.word;
        const key = word.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({...it, word, rank: hit?.rank ?? null});
    }
    const rare = await fullRanks(db, lang, out.filter((v) => v.rank === null).map((v) => v.word));
    return out.map((v) => ({...v, rank: v.rank ?? rare.get(v.word) ?? null}));
}

// ---- Automatyczne dopasowanie wersów tekstu do word-level timestampów z Whispera (DP) ----
// Odporne na intro teledysku, przerwy/scenki w środku, refreny powtarzające się wiele razy
// i drobne literówki Whispera ("Bikini Gray" vs "Bikini grell", "Spechtkleid" vs "Specht klein").
function normWord(s: string): string {
    return s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ß/g, 'ss').replace(/[^a-z0-9а-яё]/g, '');
}

function diceSimilarity(a: string, b: string): number {
    if (!a || !b) return 0;
    if (a === b) return 1;
    if (a.length < 2 || b.length < 2) return a[0] === b[0] ? 0.6 : 0;
    const bigrams = (s: string) => {
        const m = new Map<string, number>();
        for (let i = 0; i < s.length - 1; i++) {
            const g = s.slice(i, i + 2);
            m.set(g, (m.get(g) ?? 0) + 1);
        }
        return m;
    };
    const ma = bigrams(a);
    const mb = bigrams(b);
    let hits = 0;
    for (const [g, c] of ma) hits += Math.min(c, mb.get(g) ?? 0);
    return (2 * hits) / (a.length - 1 + b.length - 1);
}

// Podobieństwo wersu piosenki do okna słów Whispera zaczynającego się na pozycji `pos`
function lineWindowScore(lineWords: string[], wNorm: string[], pos: number): number {
    const n = lineWords.length;
    if (!n || pos >= wNorm.length) return 0;
    const span = Math.min(wNorm.length - pos, Math.max(n + 3, Math.ceil(n * 1.4)));
    // 1. dopasowanie całych sklejonych ciągów (łapie sklejone/rozbite wyrazy typu "Specht klein" vs "Spechtkleid")
    const lineJoined = lineWords.join('');
    const winExact = wNorm.slice(pos, pos + n).join('');
    const joinedSim = diceSimilarity(lineJoined, winExact);

    // 2. średnie najlepsze dopasowanie pierwszych 6 słów wersu (z wagą na początek wersu!)
    let sum = 0;
    const checkN = Math.min(n, 6);
    for (let k = 0; k < checkN; k++) {
        const lw = lineWords[k];
        let best = 0;
        const lo = Math.max(0, k - 2);
        const hi = Math.min(span - 1, k + 3);
        for (let j = lo; j <= hi; j++) {
            const s = diceSimilarity(lw, wNorm[pos + j]);
            if (s > best) best = s;
        }
        // pierwsze 2 słowa wersu decydują o dokładności startu
        sum += best * (k < 2 ? 1.5 : 1);
    }
    const wordSim = sum / (checkN + Math.min(2, checkN) * 0.5);
    return 0.55 * wordSim + 0.45 * joinedSim;
}

export function alignLinesToWhisperWords(
    lines: {index: number; timeSec: number | null; text: string}[],
    whisperWords: WhisperWord[],
): (number | null)[] {
    if (!lines.length || !whisperWords.length) return lines.map((l) => l.timeSec);

    const wNorm = whisperWords.map((w) => normWord(w.word));
    const lineTokens = lines.map((l) =>
        l.text
            .replace(/\b(\p{L})(?:-\1)+-(\p{L}+)/giu, '$2')
            .split(/\s+/)
            .map(normWord)
            .filter(Boolean),
    );
    const L = lines.length;
    const W = whisperWords.length;

    // Macierz dopasowań score[i][j] dla każdego wersu i pozycji słowa Whispera
    const scores: number[][] = Array.from({length: L}, (_, i) =>
        Array.from({length: W}, (_, j) => lineWindowScore(lineTokens[i], wNorm, j)),
    );

    // Programowanie dynamiczne: znajdujemy globalnie optymalną monotoniczną ścieżkę pos[0] < pos[1] < ... < pos[L-1]
    // Z niewielkim bonusem za zgodność odstępu czasowego z LRCLIB (ale nie kara za przerwy/skity >8s!)
    const NEG = -1e9;
    const dp: number[][] = Array.from({length: L}, () => new Array(W).fill(NEG));
    const back: number[][] = Array.from({length: L}, () => new Array(W).fill(-1));

    for (let j = 0; j < W; j++) dp[0][j] = scores[0][j];

    for (let i = 1; i < L; i++) {
        const minStep = Math.max(1, Math.floor(lineTokens[i - 1].length * 0.25));
        const maxStep = Math.max(250, lineTokens[i - 1].length * 10);
        const lrcDelta = lines[i].timeSec !== null && lines[i - 1].timeSec !== null
            ? Math.max(0.5, lines[i].timeSec! - lines[i - 1].timeSec!)
            : null;

        for (let j = 0; j < W; j++) {
            const pLo = Math.max(0, j - maxStep);
            const pHi = j - minStep;
            if (pHi < pLo) continue;

            let bestPrev = NEG;
            let bestP = -1;
            const tCur = whisperWords[j].start;
            for (let p = pLo; p <= pHi; p++) {
                if (dp[i - 1][p] <= NEG / 2) continue;
                const dt = tCur - whisperWords[p].start;
                if (dt < 0.25) continue;
                // mała premia, gdy odstęp zgadza się z LRCLIB (rozstrzyga powtarzające się refreny!)
                let bonus = 0;
                if (lrcDelta !== null) {
                    const diff = Math.abs(dt - lrcDelta);
                    if (diff < 1.0) bonus = 0.2;
                    else if (diff < 2.5) bonus = 0.1;
                }
                const cand = dp[i - 1][p] + scores[i][j] + bonus;
                if (cand > bestPrev) {
                    bestPrev = cand;
                    bestP = p;
                }
            }
            if (bestP >= 0) {
                dp[i][j] = bestPrev;
                back[i][j] = bestP;
            }
        }
    }

    // Backtracking najlepszej ścieżki
    let bestEnd = 0;
    for (let j = 1; j < W; j++) if (dp[L - 1][j] > dp[L - 1][bestEnd]) bestEnd = j;
    if (dp[L - 1][bestEnd] <= NEG / 2) return lines.map((l) => l.timeSec);

    const pos = new Array<number>(L).fill(-1);
    let cur = bestEnd;
    for (let i = L - 1; i >= 0; i--) {
        pos[i] = cur;
        cur = back[i][cur];
        if (i > 0 && cur < 0) break;
    }

    // Wynikowe czasy (dla wersów o bardzo niskim dopasowaniu <0.35 interpolujemy między sąsiadami)
    const times: (number | null)[] = pos.map((p, i) =>
        p >= 0 && scores[i][p] >= 0.35 ? +whisperWords[p].start.toFixed(2) : null,
    );
    for (let i = 0; i < L; i++) {
        if (times[i] !== null) continue;
        let prev = i - 1;
        while (prev >= 0 && times[prev] === null) prev--;
        let next = i + 1;
        while (next < L && times[next] === null) next++;
        if (prev >= 0 && next < L) {
            const ratio = (i - prev) / (next - prev);
            times[i] = +(times[prev]! + ratio * (times[next]! - times[prev]!)).toFixed(2);
        } else if (prev >= 0) {
            const step = lines[i].timeSec !== null && lines[prev].timeSec !== null ? lines[i].timeSec! - lines[prev].timeSec! : 3;
            times[i] = +(times[prev]! + Math.max(1, step)).toFixed(2);
        } else if (next < L) {
            const step = lines[next].timeSec !== null && lines[i].timeSec !== null ? lines[next].timeSec! - lines[i].timeSec! : 3;
            times[i] = Math.max(0, +(times[next]! - Math.max(1, step)).toFixed(2));
        } else {
            times[i] = lines[i].timeSec;
        }
    }
    return times;
}
