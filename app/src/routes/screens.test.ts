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
