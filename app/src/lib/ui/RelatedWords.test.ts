import { render } from 'svelte/server';
import { expect, it } from 'vitest';
import RelatedWords from './RelatedWords.svelte';

const body = (initial: unknown) => render(RelatedWords, { props: { id: 'x', lang: 'de', initial } as never }).body;

it('shows the difference, an example and the opposite', () => {
	const html = body({ similar: [{ word: 'vermögend', meaning: 'wealthy', difference: 'More formal than reich.', example: 'Sie ist vermögend.', translation: 'She is wealthy.', learning: true, source: { id: '77', author: 'ludoviko' } }], opposite: [{ word: 'arm', meaning: 'poor', learning: false }] });
	for (const part of ['vermögend', 'More formal than reich.', 'Sie ist vermögend.', 'in your cards', 'ludoviko / Tatoeba', 'sentences/show/77', 'Opposite:', 'poor']) expect(html).toContain(part);
});

it('takes no space when the word has none', () => {
	expect(body({ similar: [], opposite: [] })).not.toContain('Similar');
	expect(body(null)).toContain('aria-busy');
});
