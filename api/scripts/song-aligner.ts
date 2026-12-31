// Worker automatycznej synchronizacji tekstów piosenek z audio YouTube:
// Pobiera oczekujące piosenki z GET /v2/songs/to-align, pobiera ścieżkę audio przez yt-dlp,
// uruchamia OpenAI Whisper (word-level timestamps) i odsyła wynik do POST /v2/songs/:youtubeId/aligned.
// Uruchomienie ciągłe (LaunchAgent): npx tsx scripts/song-aligner.ts
// Jednorazowo: npx tsx scripts/song-aligner.ts --once
import {execFile} from 'node:child_process';
import {mkdtemp, readdir, readFile, rm, stat} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';

const execFileAsync = promisify(execFile);

const API_URL = (process.env.API_URL || 'https://api.lexidrift.com').replace(/\/+$/, '');
const SERVICE_TOKEN = process.env.SERVICE_TOKEN || '';
const OPENAI_API_KEY = process.env.OPENAI_API_KEY || '';
const YTDLP_BIN = process.env.YTDLP_BIN || '/opt/homebrew/bin/yt-dlp';
const FFMPEG_BIN = process.env.FFMPEG_BIN || '/opt/homebrew/bin/ffmpeg';
const POLL_MS = Number(process.env.POLL_MS || 5_000);
const MAX_WHISPER_BYTES = 24 * 1024 * 1024;
const ONCE = process.argv.includes('--once');

interface AlignJob {
    youtubeId: string;
    lang: string;
    lines: {index: number; timeSec: number | null; text: string}[];
}

interface WhisperWord {
    word: string;
    start: number;
    end: number;
}

if (!SERVICE_TOKEN) {
    console.error('[song-aligner] Missing SERVICE_TOKEN');
    process.exit(1);
}
if (!OPENAI_API_KEY) {
    console.error('[song-aligner] Missing OPENAI_API_KEY');
    process.exit(1);
}

const log = (msg: string) => console.log(`[${new Date().toISOString()}] ${msg}`);

async function claimNextJob(): Promise<AlignJob | null> {
    const res = await fetch(`${API_URL}/v2/songs/to-align`, {
        headers: {'X-Service-Token': SERVICE_TOKEN},
        signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`GET /v2/songs/to-align failed: ${res.status} ${(await res.text()).slice(0, 200)}`);
    return (await res.json()) as AlignJob;
}

async function downloadAudio(youtubeId: string, dir: string): Promise<{filePath: string; mime: string; filename: string}> {
    const outTemplate = path.join(dir, 'audio.%(ext)s');
    await execFileAsync(
        YTDLP_BIN,
        [
            '-f', 'bestaudio[ext=m4a]/bestaudio',
            '--no-playlist',
            '--no-warnings',
            '--match-filter', 'duration < 900',
            '--max-filesize', '30m',
            '-o', outTemplate,
            `https://www.youtube.com/watch?v=${youtubeId}`,
        ],
        {timeout: 120_000, maxBuffer: 10 * 1024 * 1024},
    );
    const files = (await readdir(dir)).filter((f) => f.startsWith('audio.'));
    if (!files.length) throw new Error('yt-dlp produced no audio file');
    let filePath = path.join(dir, files[0]);
    const info = await stat(filePath);
    if (info.size > MAX_WHISPER_BYTES) {
        // plik > 24 MB (limit Whispera to 25 MB) → kompresujemy do mono 16 kHz mp3
        const mp3Path = path.join(dir, 'audio-small.mp3');
        await execFileAsync(
            FFMPEG_BIN,
            ['-y', '-i', filePath, '-vn', '-ac', '1', '-ar', '16000', '-b:a', '48k', mp3Path],
            {timeout: 120_000},
        );
        filePath = mp3Path;
    }
    const ext = path.extname(filePath).toLowerCase();
    const mimeMap: Record<string, string> = {
        '.m4a': 'audio/mp4',
        '.mp4': 'audio/mp4',
        '.mp3': 'audio/mpeg',
        '.webm': 'audio/webm',
        '.opus': 'audio/ogg',
        '.ogg': 'audio/ogg',
        '.wav': 'audio/wav',
    };
    return {filePath, mime: mimeMap[ext] ?? 'application/octet-stream', filename: path.basename(filePath)};
}

async function transcribeWithWhisper(audio: {filePath: string; mime: string; filename: string}, lang: string, promptHint: string): Promise<WhisperWord[]> {
    const bytes = await readFile(audio.filePath);
    const form = new FormData();
    form.append('file', new Blob([bytes], {type: audio.mime}), audio.filename);
    form.append('model', 'whisper-1');
    form.append('response_format', 'verbose_json');
    form.append('timestamp_granularities[]', 'word');
    if (lang) form.append('language', lang);
    if (promptHint) form.append('prompt', promptHint.slice(0, 220));

    const res = await fetch('https://api.openai.com/v1/audio/transcriptions', {
        method: 'POST',
        headers: {Authorization: `Bearer ${OPENAI_API_KEY}`},
        body: form,
        signal: AbortSignal.timeout(180_000),
    });
    if (!res.ok) throw new Error(`Whisper failed: ${res.status} ${(await res.text()).slice(0, 300)}`);
    const data = (await res.json()) as {words?: WhisperWord[]};
    return (data.words ?? [])
        .filter((w) => typeof w.word === 'string' && typeof w.start === 'number' && typeof w.end === 'number')
        .map((w) => ({word: w.word, start: w.start, end: w.end}));
}

async function submitAligned(youtubeId: string, payload: {whisperWords?: WhisperWord[]; failed?: boolean}) {
    const res = await fetch(`${API_URL}/v2/songs/${youtubeId}/aligned`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json', 'X-Service-Token': SERVICE_TOKEN},
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`POST /v2/songs/${youtubeId}/aligned failed: ${res.status} ${(await res.text()).slice(0, 200)}`);
    return (await res.json()) as {ok: boolean; syncStatus: string; updated: number; times?: (number | null)[]};
}

async function processJob(job: AlignJob): Promise<void> {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'ld-align-'));
    try {
        log(`Processing ${job.youtubeId} (${job.lang}, ${job.lines.length} lines)…`);
        const audio = await downloadAudio(job.youtubeId, dir);
        const promptHint = job.lines.slice(0, 8).map((l) => l.text).join(' ');
        const whisperWords = await transcribeWithWhisper(audio, job.lang, promptHint);
        if (!whisperWords.length) throw new Error('Whisper returned 0 words');
        const res = await submitAligned(job.youtubeId, {whisperWords});
        log(`Aligned ${job.youtubeId}: ${whisperWords.length} whisper words → updated ${res.updated} doc(s), first=${res.times?.[0]}s, last=${res.times?.[res.times.length - 1]}s`);
    } finally {
        await rm(dir, {recursive: true, force: true}).catch(() => {});
    }
}

async function runOnce(): Promise<boolean> {
    const job = await claimNextJob();
    if (!job) return false;
    try {
        await processJob(job);
    } catch (err) {
        log(`First attempt failed for ${job.youtubeId}: ${(err as Error).message}`);
        await new Promise((r) => setTimeout(r, 5_000));
        try {
            await processJob(job);
        } catch (err2) {
            log(`Giving up on ${job.youtubeId}: ${(err2 as Error).message}`);
            await submitAligned(job.youtubeId, {failed: true}).catch((e) => log(`Failed to report failure: ${(e as Error).message}`));
        }
    }
    return true;
}

async function main() {
    log(`Started song-aligner against ${API_URL} (mode=${ONCE ? 'once' : `poll/${POLL_MS}ms`})`);
    if (ONCE) {
        const worked = await runOnce();
        if (!worked) log('No pending songs.');
        return;
    }
    for (;;) {
        try {
            const worked = await runOnce();
            if (!worked) await new Promise((r) => setTimeout(r, POLL_MS));
        } catch (err) {
            log(`Poll error: ${(err as Error).message}`);
            await new Promise((r) => setTimeout(r, POLL_MS * 2));
        }
    }
}

void main();
