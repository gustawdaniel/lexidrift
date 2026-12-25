import { render } from 'svelte/server';
import { describe, expect, it, vi } from 'vitest';
import type { AnswerMode, SessionItem, WordNote } from '../state/api';
import type { Entry } from '../state/learn.svelte';

vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
const { default: AnswerCard } = await import('./AnswerCard.svelte');

const text = { en: 'house', de: 'Haus', es: 'casa', pl: 'dom', ru: 'дом' };
const definition: SessionItem['definition'] = { id: 'd1', word: 'casa', lang: 'es', rank: 1, translation: text, definition: text, examples: [], functionWord: false };

function card(mode: AnswerMode, note: WordNote | null) {
	const entry: Entry = {
		key: 'k', item: { kind: 'review', lang: 'es', mode, definition, note }, mode, isNew: false, isPractice: false,
		committed: false, streak: 0, attempts: 0, errors: 0, gap: 2, shownAtIndex: null, shownAt: null
	};
	return render(AnswerCard, { props: { definition, via: 'en', mono: false, mode, streak: 0, needed: 1, entry, onanswer: async () => undefined, onvoid: () => undefined } }).body;
}

describe('note on the card before the answer', () => {
	it.each(['recognize', 'produce'] as const)('%s: only a button that says it is a hint, never the text', (mode) => {
		const html = card(mode, { text: 'CASTLE-MNEMONIC', rev: 'r1' });
		expect(html).not.toContain('CASTLE-MNEMONIC');
		expect(html).toContain('Show my note (counts as a hint)');
		expect(html).not.toContain('Past mistakes');
	});

	it('no note, no button', () => {
		expect(card('produce', null)).not.toContain('Show my note');
	});
});
