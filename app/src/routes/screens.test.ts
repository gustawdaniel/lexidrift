import { render } from 'svelte/server';
import type { Component } from 'svelte';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeLog } from '#lib/stats/fixture.js';

// Każdy ekran renderuje się na danych pełnych, skąpych i odfiltrowanych do zera — bez wyjątku i bez „NaN” w tekście.
const where = vi.hoisted(() => ({ url: new URL('https://app.lexidrift.com/') }));
vi.mock('$app/state', () => ({ page: where, updated: { current: false, check: async () => false } }));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('#lib/ui/stats/More.svelte', async () => await import('#lib/ui/stats/OpenMore.fixture.svelte'));
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });

const { stats } = await import('#lib/stats/state.svelte.js');
const { vocabulary } = await import('#lib/stats/vocabulary.svelte.js');
const { learn } = await import('#lib/state/learn.svelte.js');
const pages = import.meta.glob<{ default: Component }>('./**/+page.svelte', { eager: true });
const more = import.meta.glob<{ default: Component }>('../lib/ui/stats/sections/*.svelte', { eager: true });

const text = (html: string) => html.replace(/<!--.*?-->/gs, '').replace(/<[^>]+>/g, ' ');
const problems = (html: string) => text(html).match(/.{0,40}(NaN|undefined|Infinity|\[object).{0,20}/g) ?? [];

describe.each([
	['full history', 900, []],
	['first day', 6, []],
	['no answers yet', 0, []],
	['every language hidden', 300, ['en', 'es', 'ru', 'de']]
] as const)('%s', (_name, n, hidden) => {
	beforeEach(() => {
		stats.log = fakeLog(n);
		stats.hidden = [...hidden];
		vocabulary.data = {
			goals: { es: 1000 },
			words: stats.log.cards.map((c, i) => ({ id: String(i), word: c.word, lang: c.lang, rank: i * 90 + 1, passive: i % 7 ? 0.8 : null, active: i % 3 ? null : 0.4, level: (['met', 'understand', 'asked', 'newSentence', 'own'] as const)[i % 5] })),
			history: n ? Array.from({ length: 42 }, (_, i) => ({ t: Date.now() - (41 - i) * 86_400_000, lang: 'es' as const, passive: i, active: i / 2 })) : [],
			texts: Array.from({ length: n > 100 ? 4 : 0 }, (_, i) => ({ t: Date.now() - i * 1000, lang: 'es' as const, words: i * 20, ms: i * 60_000, errors: i, used: [['casa', 400] as [string, number]] })),
			novelty: n > 100 ? [{ lang: 'es', fresh: { n: 30, ok: 12 }, seen: { n: 40, ok: 36 } }] : [],
			sources: n > 100 ? [{ lang: 'es', source: 'everyday', now: { n: 40, ok: 30 }, later: { n: 30, ok: 20 } }, { lang: 'es', source: 'interest', now: { n: 5, ok: 3 }, later: { n: 2, ok: 1 } }] : [],
			toUse: Array.from({ length: n > 100 ? 12 : 0 }, (_, i) => ({ lang: 'es' as const, days: i, done: i % 2 === 0 }))
		};
	});

	it.each(Object.entries({ ...pages, ...more }))('%s', (path, module) => {
		where.url = new URL(`https://app.lexidrift.com${path.replace(/^\.|\/\+page\.svelte$/g, '') || '/'}?lang=es&w=w1`);
		const { body } = render(module.default);
		expect(problems(body)).toEqual([]);
		const details = /data-count="(\d+)"([\s\S]*)/.exec(body);
		if (details) expect((details[2].match(/<h2/g) ?? []).length).toBe(Number(details[1]));
		expect((body.match(/<h1/g) ?? []).length).toBeLessThanOrEqual(1);
	});
});

it('mix-ups: the plan, the trend and an open lesson', () => {
	const rate = (wrong: number, answers: number) => ({ wrong, answers });
	learn.pairsLoaded = true;
	learn.wrongTyped = 40;
	learn.typed = { recent: 200, previous: 100 };
	learn.mixedUp = [
		{ lang: 'es', words: ['para', 'por'], mistakes: 9, sinceLast: 2, recent: rate(2, 20), previous: rate(0, 0), step: 0, lessons: 0, lastAt: null, nextAt: null, status: 'due' },
		{ lang: 'ru', words: ['меня', 'мне'], mistakes: 5, sinceLast: 0, recent: rate(1, 20), previous: rate(4, 20), step: 2, lessons: 2, lastAt: null, nextAt: new Date(Date.now() + 2.5 * 86_400_000).toISOString(), status: 'training' }
	];
	const page = pages['./words/mix-ups/+page.svelte'].default;
	const list = text(render(page).body);
	expect(list).toContain('para');
	expect(list).not.toContain('меня'); // domyślnie tylko gotowe do ćwiczenia
	expect(problems(render(page).body)).toEqual([]);
	learn.lesson = { lang: 'es', words: ['para', 'por'], step: 1, rule: 'por = because of', items: [{ gapped: 'Es ___ ti.', answer: 'para', translation: 'It is for you.' }] };
	const test = text(render(page).body);
	expect(test).toContain('Test 2 of 4');
	expect(test).not.toContain('por = because of'); // drugi test: najpierw przypomnij sobie sam
	learn.lesson = null;
});

it('active words: every state of loading says what is going on', () => {
	const page = pages['./stats/active/+page.svelte'].default;
	stats.hidden = [];
	stats.log = fakeLog(50);
	vocabulary.data = null;
	expect(render(page).body).toContain('Measuring your vocabulary');
	vocabulary.error = '500: down';
	expect(text(render(page).body)).toContain('Could not measure your vocabulary: 500: down');
	vocabulary.error = null;
});

it('a checked text shows the mistake, the correction, and the words to learn', async () => {
	const { default: Result } = await import('#lib/write/WritingResult.svelte');
	const writing = {
		id: '1', lang: 'es' as const, topic: 'T', text: 'Yo fue al [most].', createdAt: '', activeMs: 1, words: 4,
		assessment: { corrected: 'Yo fui al puente.', errors: [{ quote: 'fue', fix: 'fui', kind: 'form' as const, why: 'yo → fui' }], targets: [{ word: 'ir', used: 'fue', problem: 'form' as const }, { word: 'casa', used: null, problem: null }], missing: [{ said: 'most', word: 'puente' }] }
	};
	const body = render(Result, { props: { writing } }).body;
	expect(body).toMatch(/<mark[^>]*>fue<\/mark>/);
	for (const part of ['Yo fui al puente.', 'Wrong form', 'Not used:', 'casa', 'Learn this word']) expect(text(body)).toContain(part);
	expect(problems(body)).toEqual([]);
});

it('opens su/sus directly without unrelated drills or tables', () => {
	const previous = where.url;
	try {
		where.url = new URL('https://app.lexidrift.com/grammar?topic=su-sus');
		const html = render(pages['./grammar/+page.svelte'].default).body;
		expect(html).toContain('María lee ___ libros.');
		expect(html).toContain('sus casas');
		expect(html).not.toContain('German possessives');
		expect(html).not.toContain('Pronouns by role');
	} finally {
		where.url = previous;
	}
});

it('separates the sus/nos lesson from number agreement and other topics', () => {
	const previous = where.url;
	try {
		const grammar = pages['./grammar/+page.svelte'].default;
		where.url = new URL('https://app.lexidrift.com/grammar');
		const home = render(grammar).body;
		expect(home).toContain('topic=sus-nos');
		expect(home).not.toContain('<table');
		where.url.search = '?topic=sus-nos';
		const html = text(render(grammar).body);
		for (const part of ['nos ven', 'sus libros', 'nuestros libros', 'Ana y Luis buscan ___ libros.']) expect(html).toContain(part);
		expect(html).not.toContain('María lee');
		expect(html).not.toContain('Bruder');
	} finally {
		where.url = previous;
	}
});
