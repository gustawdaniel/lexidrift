import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import WordMemory, {
	MISTAKES_SHOWN,
	NOTE_COUNT_FROM,
	NOTE_MAX,
	failedText,
	mistakeMeta,
	mistakesTotalCount,
	modeLabel,
	noteValue,
	pendingChange,
	sameNote,
	showsCount,
	showsExpected,
	shortDate,
	sortMistakes,
	type Mistake,
	type NoteView
} from './WordMemory.svelte';

const noop = () => {};
type Props = {
	note?: NoteView | null;
	mistakes?: Mistake[] | null;
	mistakesTotal?: number;
	mistakesLoading?: boolean;
	mistakesError?: string | null;
	lang?: 'en' | 'de' | 'es' | 'pl' | 'ru';
};
const base: Props = {
	note: null,
	mistakes: null,
	lang: 'es'
};
const renderMemory = (props: Props = {}) =>
	render(WordMemory, {
		props: {
			note: props.note ?? null,
			mistakes: props.mistakes ?? null,
			mistakesTotal: props.mistakesTotal,
			mistakesLoading: props.mistakesLoading,
			mistakesError: props.mistakesError,
			lang: props.lang ?? 'es',
			onsave: noop,
			onresolve: noop,
			onshowmistakes: noop
		}
	}).body;
const html = (props: Props = {}) =>
	renderMemory(props)
		.replace(/<!--[\s\S]*?-->/g, '')
		.replace(/<\/?[a-z][^>]*>/gi, ' ')
		.replace(/\s+/g, ' ');

const mistake = (over: Partial<Mistake> = {}): Mistake => ({
	answer: 'pero',
	expected: 'perro',
	mode: 'produce',
	at: '2026-12-20T10:00:00.000Z',
	...over
});

describe('pure note helpers', () => {
	it('trims, clamps and turns empty into null', () => {
		expect(NOTE_MAX).toBe(500);
		expect(noteValue('  hola  ')).toBe('hola');
		expect(noteValue('   ')).toBeNull();
		expect(noteValue('')).toBeNull();
		expect(noteValue(null)).toBeNull();
		expect(noteValue('a\nb')).toBe('a\nb');
		expect(noteValue('x'.repeat(NOTE_MAX + 20))?.length).toBe(NOTE_MAX);
	});

	it('compares notes ignoring surrounding whitespace', () => {
		expect(sameNote(' hi ', 'hi')).toBe(true);
		expect(sameNote(null, '   ')).toBe(true);
		expect(sameNote('hi', 'hello')).toBe(false);
	});

	it('detects an unsaved change and what to save', () => {
		expect(pendingChange(' hi ', 'hi')).toEqual({ changed: false, value: 'hi' });
		expect(pendingChange('new', 'hi')).toEqual({ changed: true, value: 'new' });
		// wyczyszczenie istniejącej notatki to usunięcie
		expect(pendingChange('   ', 'hi')).toEqual({ changed: true, value: null });
		// pusty szkic bez notatki nie woła zapisu
		expect(pendingChange('', null)).toEqual({ changed: false, value: null });
		expect(pendingChange('  ', null)).toEqual({ changed: false, value: null });
	});

	it('shows the counter only near the limit', () => {
		expect(NOTE_COUNT_FROM).toBe(400);
		expect(showsCount(0)).toBe(false);
		expect(showsCount(NOTE_COUNT_FROM - 1)).toBe(false);
		expect(showsCount(NOTE_COUNT_FROM)).toBe(true);
		expect(showsCount(NOTE_MAX)).toBe(true);
	});

	it('formats the failure line', () => {
		expect(failedText('quota')).toBe('Could not be saved: quota');
		expect(failedText(undefined)).toBe('Could not be saved');
		expect(failedText('')).toBe('Could not be saved');
	});
});

describe('pure mistake helpers', () => {
	const now = new Date(2026, 11, 24, 18, 0, 0).getTime();
	const iso = (y: number, m: number, d: number, h = 12) => new Date(y, m, d, h, 0, 0).toISOString();

	it('sorts newest first and keeps bad dates at the end', () => {
		const sorted = sortMistakes([
			mistake({ answer: 'old', at: iso(2026, 10, 1) }),
			mistake({ answer: 'new', at: iso(2026, 11, 24) }),
			mistake({ answer: 'bad', at: 'not-a-date' }),
			mistake({ answer: 'mid', at: iso(2026, 11, 10) })
		]);
		expect(sorted.map((m) => m.answer)).toEqual(['new', 'mid', 'old', 'bad']);
	});

	it('shows the expected form only when it differs from the answer', () => {
		expect(showsExpected(mistake({ answer: 'pero', expected: 'perro' }))).toBe(true);
		expect(showsExpected(mistake({ answer: 'perro', expected: 'perro' }))).toBe(false);
		expect(showsExpected(mistake({ answer: ' Perro ', expected: 'perro' }))).toBe(false);
		expect(showsExpected(mistake({ answer: 'perro', expected: null }))).toBe(false);
		expect(showsExpected(mistake({ answer: 'perro', expected: '  ' }))).toBe(false);
	});

	it('labels modes and joins the metadata', () => {
		expect(modeLabel('recognize')).toBe('meaning');
		expect(modeLabel('produce')).toBe('the word');
		expect(modeLabel('cloze')).toBe('gap');
		expect(modeLabel('chunk')).toBe('phrase');
		expect(modeLabel('other')).toBe('other');
		expect(mistakeMeta(mistake({ mode: 'produce', at: iso(2026, 11, 24) }), now)).toBe('the word · today');
		expect(mistakeMeta(mistake({ mode: 'cloze', at: iso(2026, 11, 24, 1) }), now)).toBe('gap · today');
	});

	it('formats short relative and absolute dates', () => {
		expect(shortDate(iso(2026, 11, 24), now)).toBe('today');
		expect(shortDate(iso(2026, 11, 23), now)).toBe('yesterday');
		expect(shortDate(iso(2026, 11, 21), now)).toBe('3 days ago');
		expect(shortDate(iso(2026, 11, 17), now)).toBe('17 Dec');
		expect(shortDate(iso(2025, 11, 17), now)).toBe('17 Dec 2025');
		expect(shortDate('nonsense', now)).toBe('');
		// godzina w przyszłości w tej samej dobie liczy się jako dziś
		expect(shortDate(iso(2026, 11, 24, 23), now)).toBe('today');
	});

	it('counts all mistakes, never fewer than loaded', () => {
		expect(mistakesTotalCount([mistake(), mistake()], undefined)).toBe(2);
		expect(mistakesTotalCount([mistake()], 12)).toBe(12);
		expect(mistakesTotalCount([mistake(), mistake()], 1)).toBe(2);
	});
});

describe('WordMemory rendering', () => {
	it('offers to add a note and to open past mistakes when there is nothing yet', () => {
		const body = html();
		expect(body).toContain('Add a note');
		expect(body).toContain('Past mistakes');
		expect(body).not.toContain('No earlier mistakes');
	});

	it('shows the note as plain wrapped text and escapes HTML in it', () => {
		const raw = renderMemory({ note: { text: 'line one\nline two <script>alert(1)</script> <b>bold</b>', status: 'saved' } });
		expect(raw).toContain('&lt;script>alert(1)&lt;/script>');
		expect(raw).not.toContain('<script>alert(1)</script>');
		expect(raw).not.toContain('<b>bold</b>');
		expect(raw).not.toContain('<script');
		expect(raw).toMatch(/whitespace-pre-wrap[^"]*"[^>]*>line one/);
		const body = html({ note: { text: 'line one\nline two', status: 'saved' } });
		expect(body).toContain('line one line two');
		expect(body).toContain('Edit');
		expect(body).toContain('Delete');
		expect(body).not.toContain('Add a note');
	});

	it('says when the note waits for sync', () => {
		const body = html({ note: { text: 'moja uwaga', status: 'waiting' } });
		expect(body).toContain('moja uwaga');
		expect(body).toContain('Saved on this device, waiting to sync');
	});

	it('shows the failure and keeps the text', () => {
		const body = html({ note: { text: 'moja uwaga', status: 'failed', error: 'quota exceeded' } });
		expect(body).toContain('moja uwaga');
		expect(body).toContain('Could not be saved: quota exceeded');
	});

	it('shows a conflict with both versions and a choice', () => {
		const raw = renderMemory({ note: { text: 'mine <i>x</i>', status: 'conflict', other: 'other <u>y</u>' } });
		expect(raw).not.toContain('<i>x</i>');
		expect(raw).not.toContain('<u>y</u>');
		const body = html({ note: { text: 'mine <i>x</i>', status: 'conflict', other: 'other <u>y</u>' } });
		expect(body).toContain('changed on another device');
		expect(body).toContain('This device');
		expect(body).toContain('Other device');
		expect(body).toContain('Keep mine');
		expect(body).toContain('Use the other');
		expect(body).not.toContain('Edit');
	});

	it('says the other device deleted the conflicting note', () => {
		const body = html({ note: { text: 'mine', status: 'conflict', other: null } });
		expect(body).toContain('deleted there');
		expect(body).toContain('Keep mine');
	});

	it('shows a quiet loading state and an error with a retry', () => {
		const loading = html({ mistakes: null, mistakesLoading: true });
		expect(loading).toContain('Loading past mistakes');
		expect(loading).not.toContain('No earlier mistakes');

		const error = html({ mistakes: null, mistakesError: '500: down' });
		expect(error).toContain('500: down');
		expect(error).toContain('Try again');
		expect(error).not.toContain('Past mistakes');
	});

	it('says there were no earlier mistakes', () => {
		const body = html({ mistakes: [] });
		expect(body).toContain('No earlier mistakes');
		expect(body).not.toContain('Past mistakes');
	});

	it('lists mistakes newest first, escapes answers and marks expected', () => {
		const raw = renderMemory({
			mistakes: [
				mistake({ answer: '<img src=x onerror=alert(1)>', expected: 'casa', mode: 'produce', at: new Date(2026, 11, 10).toISOString() }),
				mistake({ answer: 'perro', expected: 'perro', mode: 'recognize', at: new Date(2026, 11, 20).toISOString() })
			]
		});
		expect(raw).not.toContain('<img');
		const body = html({
			mistakes: [
				mistake({ answer: '<img src=x onerror=alert(1)>', expected: 'casa', mode: 'produce', at: new Date(2026, 11, 10).toISOString() }),
				mistake({ answer: 'perro', expected: 'perro', mode: 'recognize', at: new Date(2026, 11, 20).toISOString() })
			]
		});
		expect(body.indexOf('perro')).toBeLessThan(body.indexOf('&lt;img'));
		expect(body).not.toContain('<img src');
		expect(body).toContain('→ casa');
		// expected równy odpowiedzi nie jest powtarzany
		const matches = body.match(/→/g) ?? [];
		expect(matches.length).toBe(1);
		expect(body).toContain('the word');
		expect(body).toContain('meaning');
		expect(body).not.toContain('in total');
	});

	it('caps the visible list and shows the total', () => {
		const list = Array.from({ length: MISTAKES_SHOWN + 2 }, (_, i) =>
			mistake({ answer: `wrong-${i}`, expected: `right-${i}`, at: new Date(2026, 11, 20 - i).toISOString() })
		);
		const body = html({ mistakes: list });
		expect((body.match(/wrong-\d+/g) ?? []).length).toBe(MISTAKES_SHOWN);
		expect(body).not.toContain('wrong-5');
		expect(body).toContain(`${MISTAKES_SHOWN + 2} in total`);

		// serwer przysłał tylko część
		const partial = html({ mistakes: [mistake()], mistakesTotal: 9 });
		expect(partial).toContain('9 in total');
	});

	it('uses the word language for answers that are words, not meanings', () => {
		const produce = renderMemory({ lang: 'ru', mistakes: [mistake({ answer: 'мама', expected: 'мать', mode: 'produce' })] });
		expect(produce).toContain('lang="ru"');
		const recognize = renderMemory({ lang: 'ru', mistakes: [mistake({ answer: 'mother', expected: 'мать', mode: 'recognize' })] });
		expect(recognize).not.toContain('lang="ru"');
	});
});
