import {describe, it, expect} from 'vitest';
import {cleanYoutubeMeta, extractYoutubeId, parseLrc, parsePlainLyrics} from './songs';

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
