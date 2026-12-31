import {describe, expect, it} from 'vitest';
import {isPublicAddress, parseFeed, plainText} from './articles';
import {alignWords, levelFrom, storyFit, storyLength} from './episodes';

const heard = (s: string) => s.split(' ').map((word, i) => ({word, start: i, end: i + 0.8}));

describe('alignWords', () => {
    it('gives every word of the text its own time, in order', () => {
        const {words, matched} = alignWords(['Heute geht es um Linux.', 'Er ist alt.'], heard('Heute geht es um Linux Er ist alt'), 9);
        expect(matched).toBe(1);
        expect(words.map((w) => [w.text, w.start, w.sentence])).toEqual([['Heute', 0, 0], ['geht', 1, 0], ['es', 2, 0], ['um', 3, 0], ['Linux.', 4, 0], ['Er', 5, 1], ['ist', 6, 1], ['alt.', 7, 1]]);
    });
    it('fills numbers and misheard names from their neighbours and never goes back', () => {
        const {words} = alignWords(['Der Kernel ist zwölf Jahre alt, sagt Xyz.'], heard('Der Körnel ist 12 Jahre alt sagt'), 9);
        expect(words[1]).toMatchObject({text: 'Kernel', start: 1});
        expect(words[3]).toMatchObject({text: 'zwölf', start: 2.8, end: 4});
        expect(words[7]).toMatchObject({text: 'Xyz.', end: 9});
        for (let i = 1; i < words.length; i++) expect(words[i].start).toBeGreaterThanOrEqual(words[i - 1].start);
    });
    it('reports a recording of a different text and an empty one', () => {
        expect(alignWords(['Это совсем другой текст'], heard('nothing like that here'), 5).matched).toBe(0);
        expect(alignWords(['Ещё раз'], heard('Еще раз'), 5).matched).toBe(1);
        expect(alignWords(['Hola a todos'], [], 3).words[2].end).toBe(3);
    });
});

it('level is the last place on the frequency list where half of the words are known', () => {
    expect(levelFrom([{rank: 300, mean: 0.9}, {rank: 1000, mean: 0.6}, {rank: 3000, mean: 0.2}])).toBe(1000);
    expect(levelFrom([{rank: 300, mean: 0.1}])).toBe(0);
});

it('links from feeds cannot point into the server network', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.17.0.2', '192.168.1.1', '100.100.1.1', '169.254.169.254', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '2002:7f00:1::']) expect(isPublicAddress(ip), ip).toBe(false);
    for (const ip of ['1.1.1.1', '188.245.164.95', '2606:4700::1111']) expect(isPublicAddress(ip), ip).toBe(true);
});

it('reads RSS, Atom and Hacker News', () => {
    expect(parseFeed('a', '<rss><item><title><![CDATA[A & B]]></title><link>https://a.example/1?x=1&amp;y=2</link><description>&lt;p&gt;Hi&lt;/p&gt;</description></item></rss>')[0])
        .toMatchObject({title: 'A & B', url: 'https://a.example/1?x=1&y=2', summary: 'Hi'});
    expect(parseFeed('b', '<feed><entry><title type="html">T</title><link rel="self" href="https://no.example"/><link rel="alternate" href="https://b.example/2"/><updated>2026-12-30T10:00:00Z</updated></entry></feed>')[0])
        .toMatchObject({url: 'https://b.example/2', published: new Date('2026-12-30T10:00:00Z')});
    expect(parseFeed('c', '{"hits":[{"title":"X","url":"https://c.example"},{"title":"Ask HN"}]}')).toHaveLength(1);
});

it('keeps the article and drops the page around it', () => {
    const page = `<body><nav>menu</nav><article><p>${'Word '.repeat(200)}</p><script>x()</script></article><footer>end</footer></body>`;
    expect(plainText(page)).toMatch(/^Word/);
    expect(plainText(page)).not.toMatch(/menu|x\(\)|end|</);
});

it('a beginner story is measured against the words the learner knows', () => {
    const forms = {geht: {lemma: 'gehen'}, hunde: {lemma: 'Hund'}, hotel: {easy: true}, langsam: {lemma: 'langsam'}};
    const fit = storyFit(['Er geht ins Hotel.', 'Hunde! Hund geht langsam.'], forms, new Set(['er', 'gehen']), ['Hund', 'Haus']);
    expect(fit.strange).toEqual(['ins', 'langsam']);
    expect(fit.rare).toEqual(['Haus']);
    expect(fit.coverage).toBeCloseTo(6 / 8);
    expect([85, 300, 5000].map(storyLength)).toEqual([97, 140, 170]);
});
