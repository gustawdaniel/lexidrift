import {describe, it, expect} from 'vitest';
import {applySyncAnchors, cleanYoutubeMeta, detectLyricsLang, extractYoutubeId, parseLrc, parsePlainLyrics} from './songs';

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

describe('applySyncAnchors', () => {
    const lines = [
        {index: 0, timeSec: 0.04, text: 'line 0', translation: ''},
        {index: 1, timeSec: 10.0, text: 'line 1', translation: ''},
        {index: 2, timeSec: 72.39, text: 'Charakter ist perfekt', translation: ''},
        {index: 3, timeSec: 75.24, text: 'line 3', translation: ''},
    ];

    it('shifts all lines by a single anchor (e.g. music video intro)', () => {
        const res = applySyncAnchors(lines, [{lineIndex: 0, offsetSec: 10}]);
        expect(res.map((l) => l.timeSec)).toEqual([10.04, 20, 82.39, 85.24]);
    });

    it('supports multiple anchors for mid-video breaks/skits', () => {
        const res = applySyncAnchors(lines, [
            {lineIndex: 0, offsetSec: 10},
            {lineIndex: 2, offsetSec: 23},
        ]);
        expect(res.map((l) => l.timeSec)).toEqual([10.04, 20, 95.39, 98.24]);
    });
});
