import {describe, it, expect} from 'vitest';
import {alignLinesToWhisperWords, cleanYoutubeMeta, detectLyricsLang, extractUniqueTokens, extractYoutubeId, parseLrc, parsePlainLyrics} from './songs';

describe('extractYoutubeId', () => {
    it('extracts IDs from standard, short, music, shorts, embed, and bare inputs', () => {
        expect(extractYoutubeId('https://www.youtube.com/watch?v=iax855jAlak')).toBe('iax855jAlak');
        expect(extractYoutubeId('https://youtu.be/iax855jAlak?t=12')).toBe('iax855jAlak');
        expect(extractYoutubeId('https://music.youtube.com/watch?v=iax855jAlak&feature=share')).toBe('iax855jAlak');
        expect(extractYoutubeId('https://www.youtube.com/shorts/iax855jAlak')).toBe('iax855jAlak');
        expect(extractYoutubeId('iax855jAlak')).toBe('iax855jAlak');
        expect(extractYoutubeId('https://example.com/watch?v=iax855jAlak')).toBeNull();
        expect(extractYoutubeId('not-a-url')).toBeNull();
    });
});

describe('cleanYoutubeMeta', () => {
    it('strips production credits and official video tags and splits artist - title', () => {
        expect(cleanYoutubeMeta('Ikkimel - BIKINI GRELL (prod. by Robbensohn | Offizielles Musikvideo)', 'Ikkimel')).toEqual({
            artist: 'Ikkimel',
            title: 'BIKINI GRELL',
        });
        expect(cleanYoutubeMeta('BIKINI GRELL (Official Audio)', 'Ikkimel - Topic')).toEqual({
            artist: 'Ikkimel',
            title: 'BIKINI GRELL',
        });
    });
});

describe('parseLrc & parsePlainLyrics', () => {
    it('parses synced timestamps including repeated tags and skips empty lines', () => {
        const lrc = `[00:00.04] Sie sagen: "Mel, du bist mir ein bisschen zu krass"
[00:03.18]
[00:05.95][01:05.95] Bikini grell, und er ist ein bisschen zu knapp`;
        expect(parseLrc(lrc)).toEqual([
            {timeSec: 0.04, text: 'Sie sagen: "Mel, du bist mir ein bisschen zu krass"'},
            {timeSec: 5.95, text: 'Bikini grell, und er ist ein bisschen zu knapp'},
            {timeSec: 65.95, text: 'Bikini grell, und er ist ein bisschen zu knapp'},
        ]);
    });

    it('strips section headers from plain lyrics', () => {
        expect(parsePlainLyrics('[Verse 1]\nLine one\n\n[Chorus]\nLine two')).toEqual([
            {timeSec: null, text: 'Line one'},
            {timeSec: null, text: 'Line two'},
        ]);
    });
});

describe('detectLyricsLang', () => {
    it('detects German, English, Spanish, Polish, and Russian lyrics', () => {
        expect(detectLyricsLang([{text: 'Sie sagen: Mel, du bist mir ein bisschen zu krass, ich schieße mich ab'}])).toBe('de');
        expect(detectLyricsLang([{text: 'You know that this is not what you have from the start'}])).toBe('en');
        expect(detectLyricsLang([{text: 'Cuando quiero todo con los ojos para esta noche'}])).toBe('es');
        expect(detectLyricsLang([{text: 'Nie wiem jak się dzisiaj wszystko może skończyć tutaj'}])).toBe('pl');
        expect(detectLyricsLang([{text: 'Она не знает что это всё для меня значит'}])).toBe('ru');
    });
});

describe('extractUniqueTokens', () => {
    it('extracts every unique word deterministically and strips vocal stutters', () => {
        const tokens = extractUniqueTokens([
            {text: 'E-E-Eckstein, Eckstein, alles muss versteckt sein'},
            {text: 'Beuteschema vorbestraft, Schlagring im Gepäck, Fotze'},
            {text: "Ich hab' kein'n Führerschein, A-a-a-ay"},
        ]);
        const words = tokens.map((t) => t.token.toLowerCase());
        expect(words).toContain('eckstein');
        expect(words).not.toContain('e-e-eckstein');
        expect(words).toContain('versteckt');
        expect(words).toContain('beuteschema');
        expect(words).toContain('vorbestraft');
        expect(words).toContain('schlagring');
        expect(words).toContain('gepäck');
        expect(words).toContain('fotze');
        expect(words).toContain("kein'n");
        expect(words).toContain('führerschein');
        // brak duplikatów
        expect(new Set(words).size).toBe(words.length);
    });
});

describe('alignLinesToWhisperWords', () => {
    it('jumps over a 23.6s mid-video skit with spoken dialogue and handles Whisper typos & repeated choruses', () => {
        const lines = [
            {index: 0, timeSec: 5.0, text: 'Bikini grell und er ist zu knapp'},
            {index: 1, timeSec: 8.5, text: 'Mein Specht klein aber Charakter ist perfekt'},
            // w wersji albumowej refren wraca po 4s, w teledysku jest 23.6s przerwy/scenki
            {index: 2, timeSec: 12.5, text: 'Bikini grell und er ist zu knapp'},
            {index: 3, timeSec: 16.0, text: 'Mein Specht klein aber Charakter ist perfekt'},
        ];
        const whisperWords = [
            // 0:05.1 — pierwszy refren (z literówką Whispera "Bikini Gray" i sklejonym "Spechtkleid")
            {word: 'Bikini', start: 5.1, end: 5.5},
            {word: 'Gray', start: 5.5, end: 5.9},
            {word: 'und', start: 5.9, end: 6.1},
            {word: 'er', start: 6.1, end: 6.3},
            {word: 'ist', start: 6.3, end: 6.6},
            {word: 'zu', start: 6.6, end: 6.8},
            {word: 'knapp', start: 6.8, end: 7.3},
            {word: 'Mein', start: 8.6, end: 8.9},
            {word: 'Spechtkleid', start: 8.9, end: 9.5},
            {word: 'aber', start: 9.5, end: 9.8},
            {word: 'Charakter', start: 9.8, end: 10.3},
            {word: 'ist', start: 10.3, end: 10.5},
            {word: 'perfekt', start: 10.5, end: 11.1},
            // 23.6s scenki w środku teledysku z gadaniem
            {word: 'Hallo', start: 18.0, end: 18.5},
            {word: 'was', start: 19.0, end: 19.4},
            {word: 'geht', start: 19.4, end: 19.8},
            {word: 'hier', start: 20.0, end: 20.4},
            {word: 'ab', start: 20.4, end: 20.8},
            // 0:36.1 — drugi refren po scence (+23.6s względem LRCLIB)
            {word: 'Bikini', start: 36.1, end: 36.5},
            {word: 'grell', start: 36.5, end: 36.9},
            {word: 'und', start: 36.9, end: 37.1},
            {word: 'er', start: 37.1, end: 37.3},
            {word: 'ist', start: 37.3, end: 37.6},
            {word: 'zu', start: 37.6, end: 37.8},
            {word: 'knapp', start: 37.8, end: 38.3},
            {word: 'Mein', start: 39.6, end: 39.9},
            {word: 'Specht', start: 39.9, end: 40.3},
            {word: 'klein', start: 40.3, end: 40.6},
            {word: 'aber', start: 40.6, end: 40.9},
            {word: 'Charakter', start: 40.9, end: 41.4},
            {word: 'ist', start: 41.4, end: 41.6},
            {word: 'perfekt', start: 41.6, end: 42.2},
        ];

        const aligned = alignLinesToWhisperWords(lines, whisperWords);
        expect(aligned).toEqual([5.1, 8.6, 36.1, 39.6]);
    });
});
