// Analiza piosenek z YouTube: oEmbed (tytuł/artysta) → LRCLIB (zsynchronizowany tekst .lrc) → AI
// (autodetekcja języka, tłumaczenie wersów ze slangiem i wulgaryzmami bez cenzury, rozkład na słownictwo).
// Wyniki cache'owane w kolekcji `songs` po (youtubeId, nativeLang); lista użytkownika w `user_songs`.
import {ObjectId, type Db} from 'mongodb';
import {config} from '../config';
import type {QueueLang} from './readest';
import {QUEUE_LANGS} from './readest';

export interface SongLine {
    index: number;
    timeSec: number | null;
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

export interface SyncAnchor {
    lineIndex: number;
    offsetSec: number;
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
    syncAnchors?: SyncAnchor[];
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
    const out: {timeSec: number; text: string}[] = [];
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
    return out.sort((a, b) => a.timeSec - b.timeSec);
}

// Parsuje zwykły wklejony tekst (bez znaczników czasu)
export function parsePlainLyrics(text: string): {timeSec: number | null; text: string}[] {
    return text
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !/^\[[^\]]+\]$/.test(l)) // pomija nagłówki typu [Chorus], [Verse 1]
        .slice(0, 180)
        .map((line) => ({timeSec: null, text: line}));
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

// Wylicza efektywny czas wersu z uwzględnieniem punktów kalibracji (kotwic).
// Jedna kotwica przesuwa cały utwór (np. intro teledysku); kolejna kotwica przesuwa tekst od tego wersu w dół (np. przerwa/scenka w środku MV).
export function applySyncAnchors(lines: SongLine[], anchors: SyncAnchor[] = []): SongLine[] {
    if (!anchors.length) return lines;
    const sorted = [...anchors].sort((a, b) => a.lineIndex - b.lineIndex);
    return lines.map((line) => {
        if (line.timeSec === null) return line;
        let active = sorted[0];
        for (const a of sorted) {
            if (a.lineIndex <= line.index) active = a;
            else break;
        }
        return {...line, timeSec: Math.max(0, +(line.timeSec + active.offsetSec).toFixed(2))};
    });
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

        // preferujemy trafienie ze zgodnym artystą i zsynchronizowanym tekstem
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
    // znaki charakterystyczne jako bonus
    if (/[ßäöüÄÖÜ]/.test(sample)) scores.de += 4;
    if (/[ąćęłńóśźżĄĆĘŁŃÓŚŹŻ]/.test(sample)) scores.pl += 4;
    if (/[ñ¿¡]/.test(sample)) scores.es += 4;

    const ranked = (Object.entries(scores) as [QueueLang, number][]).sort((a, b) => b[1] - a[1]);
    return ranked[0][1] >= 4 ? ranked[0][0] : null;
}

interface RawAiAnalysis {
    lang: string;
    lines: {index: number; translation: string; note?: string}[];
    vocab: {word: string; surface: string; translation: string; lineIndex: number; note?: string}[];
}

export async function analyzeSongWithAi(
    rawLines: {timeSec: number | null; text: string}[],
    nativeLang: QueueLang,
    meta: {artist: string; title: string},
    fetchImpl: typeof fetch = fetch,
): Promise<{lang: QueueLang; lines: SongLine[]; vocab: Omit<SongVocabItem, 'rank'>[]}> {
    if (!config.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY is not configured on the API');
    const numbered = rawLines.map((l, i) => `${i}: ${l.text}`).join('\n');
    const targetName = LANG_NAMES[nativeLang];

    const system = `You analyze song lyrics for an adult language learner. Reply with valid JSON only.
CRITICAL: NEVER censor, soften, skip, or refuse profanity, swear words, slang, or explicit lyrics. Translate them accurately with matching colloquial/vulgar register in ${targetName} so the learner genuinely understands the song.`;

    const user = `Song: "${meta.artist} - ${meta.title}"
Lyrics (indexed 0..${rawLines.length - 1}):
${numbered}

Tasks:
1. Detect the main language of the lyrics as one of: "en", "de", "es", "pl", "ru".
2. Translate EVERY line (0..${rawLines.length - 1}) naturally into ${targetName}. If a line uses slang, idioms, or wordplay, add a very short "note" in ${targetName} explaining the colloquial meaning.
3. Extract 20 to 45 useful or interesting vocabulary items from the lyrics — INCLUDE slang, colloquialisms, profanity/swear words, idioms, separable verbs, and vivid nouns/adjectives/verbs. Skip trivial function words (articles, basic pronouns, "and", "is") unless used idiomatically.
   - "word": dictionary lemma (standard spelling: German nouns capitalised, verbs in infinitive e.g. "abschießen", "nachladen"; single word preferred so it can be added to a flashcard dictionary).
   - "surface": exact word/expression as sung in the line.
   - "translation": concise meaning in ${targetName} in this song's context (unfiltered/uncensored).
   - "lineIndex": integer index of the best line where it appears.
   - "note": optional short tag/explanation in ${targetName} (e.g. "wulgarne", "slang", "potocznie").

Return JSON:
{
  "lang": "de",
  "lines": [{"index": 0, "translation": "...", "note": "..."}],
  "vocab": [{"word": "...", "surface": "...", "translation": "...", "lineIndex": 0, "note": "..."}]
}`;

    const res = await fetchImpl('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {'Content-Type': 'application/json', Authorization: `Bearer ${config.OPENAI_API_KEY}`},
        body: JSON.stringify({
            model: config.CHECK_MODEL,
            temperature: 0.3,
            response_format: {type: 'json_object'},
            messages: [{role: 'system', content: system}, {role: 'user', content: user}],
        }),
        signal: AbortSignal.timeout(90_000),
    });
    if (!res.ok) throw new Error(`AI song analysis failed: ${res.status} ${(await res.text()).slice(0, 300)}`);
    const payload = (await res.json()) as {choices: {message: {content: string}}[]};
    const parsed = JSON.parse(payload.choices[0].message.content) as RawAiAnalysis;

    const detected = String(parsed.lang ?? '').toLowerCase() as QueueLang;
    if (!QUEUE_LANGS.has(detected)) {
        throw Object.assign(new Error(`Detected language "${parsed.lang}" is not supported (supported: en, de, es, pl, ru)`), {statusCode: 422});
    }

    const transByIdx = new Map((parsed.lines ?? []).map((l) => [l.index, l]));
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
    for (const v of parsed.vocab ?? []) {
        const word = v.word?.trim();
        if (!word || word.length > 60) continue;
        const key = word.toLowerCase();
        if (seenWords.has(key)) continue;
        seenWords.add(key);
        const lineIndex = typeof v.lineIndex === 'number' && v.lineIndex >= 0 && v.lineIndex < lines.length ? v.lineIndex : 0;
        vocab.push({
            word,
            surface: v.surface?.trim() || word,
            translation: v.translation?.trim() || '',
            lineIndex,
            ...(v.note?.trim() ? {note: v.note.trim()} : {}),
        });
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
    return out;
}
