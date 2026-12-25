import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionItem, WordNote } from './api';

const api = vi.hoisted(() => vi.fn());
vi.mock('./api', async (original) => ({ ...(await original<typeof import('./api')>()), api }));

const store = new Map<string, string>();
let blocked = false;
vi.stubGlobal('localStorage', {
	getItem: (k: string) => store.get(k) ?? null,
	setItem: (k: string, v: string) => {
		if (blocked) throw new Error('quota');
		store.set(k, v);
	},
	removeItem: (k: string) => void store.delete(k)
});
const token = (sub: string) => `h.${btoa(JSON.stringify({ sub }))}.s`;

// serwer z tymi samymi regułami wersji co API (api/src/v2/notes.ts)
let remote: Map<string, WordNote>;
let failWith: number | null; // status zamiast odpowiedzi
let loseReply: boolean; // serwer zapisał, ale odpowiedź nie wróciła
let queue: SessionItem[];
let ApiErrorNow: typeof import('./api').ApiError;

type Init = { method?: string; body?: { text: string; rev: string; base: string | null } };
async function server(path: string, init: Init = {}) {
	if (path.startsWith('/v2/words/')) {
		if (failWith !== null) throw new ApiErrorNow('failed', failWith);
		const id = path.split('/')[3];
		const current = remote.get(id);
		const base = init.method === 'DELETE' ? path.split('base=')[1] : init.body!.base;
		if (current && current.rev !== base && current.rev !== init.body?.rev && current.text !== init.body?.text) throw new ApiErrorNow('changed', 409, { note: current });
		if (init.method === 'DELETE') remote.delete(id);
		else remote.set(id, { text: init.body!.text, rev: init.body!.rev });
		if (loseReply) {
			loseReply = false;
			throw new ApiErrorNow('timeout', 0);
		}
		return { note: remote.get(id) ?? null };
	}
	const today = { answers: 0, correct: 0, newWords: 0, finished: 0, minutes: 0 };
	if (path === '/v2/session/sync') return { staleIds: [], stats: { dueTotal: 0 }, today, notes: Object.fromEntries(remote) };
	if (path.startsWith('/v2/session')) {
		const items = queue.map((i) => ({ ...i, note: remote.get(i.definition.id) ?? null }));
		queue = [];
		return { items, staleIds: [], stats: { dueTotal: 0, newLeft: {} }, today, latency: {} };
	}
	if (path === '/v2/review') return { score: 0.8, rating: 3, committed: true, card: null };
	throw new Error(`unexpected call ${path}`);
}

function item(word: string): SessionItem {
	const text = { en: word, de: word, es: word, pl: word, ru: word };
	return { kind: 'review', lang: 'es', mode: 'produce', definition: { id: word, word, lang: 'es', rank: 1, translation: text, definition: text, examples: [], functionWord: false } };
}

async function openApp(sub = 'me') {
	vi.resetModules();
	const { session } = await import('./session.svelte');
	session.login(token(sub));
	ApiErrorNow = (await import('./api')).ApiError;
	const { learn } = await import('./learn.svelte');
	learn.start();
	await vi.waitFor(() => expect(learn.loading).toBe(false));
	return learn;
}
const settled = () => new Promise((r) => setTimeout(r, 5));
const text = () => remote.get('casa')?.text;

beforeEach(() => {
	store.clear();
	blocked = false;
	remote = new Map();
	failWith = null;
	loseReply = false;
	queue = [item('casa'), item('libro')];
	api.mockReset();
	api.mockImplementation(server);
	vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('word notes', () => {
	it('arrives with the session and needs no request of its own', async () => {
		remote.set('casa', { text: 'like a castle', rev: 'r1' });
		const l = await openApp();
		expect(l.noteOf(l.queue[0])).toEqual({ text: 'like a castle', status: 'saved' });
		expect(api.mock.calls.some(([p]) => String(p).startsWith('/v2/words/'))).toBe(false);
	});

	it('is saved, changed and deleted, also after a reload of the saved queue', async () => {
		let l = await openApp();
		l.saveNote(l.queue[0], 'one');
		await settled();
		l = await openApp();
		expect(l.noteOf(l.queue[0])).toEqual({ text: 'one', status: 'saved' });
		l.saveNote(l.queue[0], 'two');
		await settled();
		expect(text()).toBe('two');
		l.saveNote(l.queue[0], null);
		await settled();
		expect(remote.size).toBe(0);
		expect(l.noteOf(l.queue[0])).toBeNull();
	});

	it('written offline: visible at once, survives a restart, goes out when the network is back', async () => {
		let l = await openApp();
		failWith = 0;
		l.saveNote(l.queue[0], 'draft');
		await settled();
		l.saveNote(l.queue[0], 'final');
		await settled();
		expect(l.noteOf(l.queue[0])).toEqual({ text: 'final', status: 'waiting' });
		expect(l.notesWaiting).toBe(1);

		l = await openApp();
		expect(l.noteOf(l.queue[0])?.text).toBe('final');
		failWith = null;
		await l.reconnect();
		await settled();
		expect(text()).toBe('final');
		expect(l.notesWaiting).toBe(0);
	});

	it('does not send a note of another account', async () => {
		const l = await openApp();
		failWith = 0;
		l.saveNote(l.queue[0], 'private');
		await settled();
		failWith = null;
		const other = await openApp('someone-else');
		await other.reconnect();
		await settled();
		expect(remote.size).toBe(0);
		expect((await openApp()).notesWaiting + remote.size).toBeGreaterThan(0);
	});

	it('a newer version from another device: both are kept until the user chooses', async () => {
		for (const keep of ['mine', 'other'] as const) {
			store.clear();
			queue = [item('casa')];
			remote.set('casa', { text: 'old', rev: 'r1' });
			const l = await openApp();
			remote.set('casa', { text: 'theirs', rev: 'r2' });
			l.saveNote(l.queue[0], 'mine');
			await settled();
			expect(l.noteOf(l.queue[0])).toEqual({ text: 'mine', status: 'conflict', other: 'theirs' });
			expect(text()).toBe('theirs');
			l.resolveNote(l.queue[0], keep);
			await settled();
			expect(text()).toBe(keep === 'mine' ? 'mine' : 'theirs');
			expect(l.noteOf(l.queue[0])).toEqual({ text: text(), status: 'saved' });
		}
	});

	it('a lost confirmation of our own save is not a conflict', async () => {
		const l = await openApp();
		loseReply = true;
		l.saveNote(l.queue[0], 'one');
		await settled();
		l.saveNote(l.queue[0], 'two');
		await settled();
		expect(text()).toBe('two');
		expect(l.noteOf(l.queue[0])).toEqual({ text: 'two', status: 'saved' });
	});

	it('an edit made while the previous one is being sent also goes out', async () => {
		const l = await openApp();
		l.saveNote(l.queue[0], 'one');
		l.saveNote(l.queue[0], 'two');
		await settled();
		expect(text()).toBe('two');
	});

	it('deleting an old version leaves a newer one from another device', async () => {
		remote.set('casa', { text: 'old', rev: 'r1' });
		const l = await openApp();
		remote.set('casa', { text: 'newer', rev: 'r2' });
		l.saveNote(l.queue[0], null);
		await settled();
		expect(l.noteOf(l.queue[0])).toEqual({ text: 'newer', status: 'saved' });
	});

	it('a rejected note keeps its text and can be sent again or discarded', async () => {
		const l = await openApp();
		const casa = l.queue[0];
		failWith = 404;
		l.saveNote(casa, 'keep me');
		await settled();
		expect(l.noteOf(casa)).toMatchObject({ text: 'keep me', status: 'failed' });
		expect(l.notesFailed).toEqual([]); // karta w kolejce: bez zdradzania tekstu przed odpowiedzią
		l.queue = l.queue.slice(1);
		expect(l.notesFailed).toMatchObject([{ id: 'casa', text: 'keep me' }]);
		failWith = null;
		l.retryNotes();
		await settled();
		expect(text()).toBe('keep me');
	});

	it('queue sync brings notes from another device, but not under the card on screen', async () => {
		const l = await openApp();
		remote.set('casa', { text: 'a', rev: 'r1' });
		remote.set('libro', { text: 'b', rev: 'r2' });
		await l.syncQueue();
		expect(l.queue.map((e) => l.noteOf(e)?.text ?? null)).toEqual([null, 'b']);
	});

	it('works for this visit when the browser storage is full', async () => {
		const l = await openApp();
		blocked = true;
		failWith = 0;
		l.saveNote(l.queue[0], 'one');
		await settled();
		expect(l.noteOf(l.queue[0])).toEqual({ text: 'one', status: 'waiting' });
		failWith = null;
		await l.reconnect();
		await settled();
		expect(text()).toBe('one');
	});

	describe('another account in the same tab', () => {
		const loginAs = async (sub: string) => {
			const { session } = await import('./session.svelte');
			session.logout();
			session.login(token(sub));
		};
		// zatrzymuje pierwsze żądanie pasujące do ścieżki, aż test je puści
		function hold(match: string) {
			let release = () => {};
			const gate = new Promise<void>((r) => (release = r));
			let held = false;
			api.mockImplementation(async (path: string, init?: Init) => {
				const mine = !held && path.includes(match);
				if (mine) held = true;
				const reply = await server(path, init);
				if (mine) await gate;
				return reply;
			});
			return () => release();
		}

		it('never sees the cards and notes of the previous one', async () => {
			remote.set('casa', { text: 'secret of A', rev: 'r1' });
			const l = await openApp('A');
			await loginAs('B');
			remote.clear();
			queue = [item('casa')];
			l.start();
			await vi.waitFor(() => expect(l.queue).toHaveLength(1));
			expect(l.noteOf(l.queue[0])).toBeNull();
			expect(store.get('ld.deck')).not.toContain('secret of A');
		});

		it('a session answer for the previous account is thrown away', async () => {
			remote.set('casa', { text: 'secret of A', rev: 'r1' });
			const l = await openApp('A');
			l.queue = [];
			queue = [item('casa')];
			const release = hold('/v2/session');
			void l.fetchMore();
			await settled();
			await loginAs('B');
			remote.clear();
			queue = [item('libro')];
			l.start();
			release();
			await vi.waitFor(() => expect(l.queue.map((e) => e.item.definition.word)).toEqual(['libro']));
			expect(l.loading).toBe(false);
		});

		it('notes still waiting are not sent with its token, and a late reply does not reach its cards', async () => {
			const l = await openApp('A');
			const release = hold('/v2/words/casa');
			l.saveNote(l.queue[0], 'A casa');
			l.saveNote(l.queue[1], 'A libro');
			await settled();
			await loginAs('B');
			remote.clear();
			queue = [item('casa')];
			l.start();
			await settled();
			release();
			await settled();
			expect(remote.size).toBe(0);
			expect(l.queue.map((e) => l.noteOf(e))).toEqual([null]);
			expect(store.get('ld.noteOutbox')).toContain('A libro');
		});
	});

	it('two tabs editing one word: the later unsent text survives the other tab being saved', async () => {
		const first = await openApp();
		let release = () => {};
		const gate = new Promise<void>((r) => (release = r));
		api.mockImplementation(async (path: string, init?: Init) => {
			const reply = await server(path, init);
			if (init?.body?.text === 'tab 1') await gate;
			return reply;
		});
		queue = [item('casa')];
		const second = await openApp(); // obie karty otwarte, zanim ktokolwiek coś zapisze
		first.saveNote(first.queue[0], 'tab 1');
		await settled();
		failWith = 0;
		second.saveNote(second.queue[0], 'tab 2');
		await settled();
		release();
		await settled();
		expect(store.get('ld.noteOutbox')).toContain('tab 2');
		expect(second.noteOf(second.queue[0])?.text).toBe('tab 2');
		failWith = null;
		await second.reconnect();
		await settled();
		expect(text()).toBe('tab 2');
	});

	it('two tabs: a late 409 carrying the second tab\'s saved version settles cleanly instead of showing a conflict', async () => {
		remote.set('casa', { text: 'v0', rev: 'rev-0000' });
		const first = await openApp();
		queue = [item('casa')];
		const second = await openApp();
		let releaseTab1 = () => {};
		const tab1Gate = new Promise<void>((r) => (releaseTab1 = r));
		api.mockImplementation(async (path: string, init?: Init) => {
			if (init?.body?.text === 'tab 1') {
				await tab1Gate;
				return server(path, init);
			}
			return server(path, init);
		});
		first.saveNote(first.queue[0], 'tab 1');
		await settled();
		// druga zakładka wysyła nowszą wersję; serwer ją zapisuje, ale odpowiedź ginie po drodze
		loseReply = true;
		second.saveNote(second.queue[0], 'tab 2');
		await settled();
		expect(second.noteOf(second.queue[0])).toEqual({ text: 'tab 2', status: 'waiting' });
		// teraz spóźnione żądanie pierwszej zakładki dostaje 409 z wersją drugiej zakładki
		releaseTab1();
		await settled();
		expect(first.noteOf(first.queue[0])).toEqual({ text: 'tab 2', status: 'saved' });
		expect(store.get('ld.noteOutbox')).toBe('[]');
	});

	it('two tabs: a late 409 carrying the base of a newer offline edit does not mark that edit as a conflict', async () => {
		remote.set('casa', { text: 'v0', rev: 'rev-0000' });
		const first = await openApp();
		queue = [item('casa')];
		const second = await openApp();
		let releaseTab1 = () => {};
		const tab1Gate = new Promise<void>((r) => (releaseTab1 = r));
		api.mockImplementation(async (path: string, init?: Init) => {
			if (init?.body?.text === 'tab 1') {
				await tab1Gate;
				return server(path, init);
			}
			return server(path, init);
		});
		first.saveNote(first.queue[0], 'tab 1');
		await settled();
		// druga zakładka zapisuje v2, a potem offline pisze v3 oparte już na v2
		second.saveNote(second.queue[0], 'tab 2');
		await settled();
		failWith = 0;
		second.saveNote(second.queue[0], 'tab 3');
		await settled();
		expect(second.noteOf(second.queue[0])).toEqual({ text: 'tab 3', status: 'waiting' });
		// spóźnione żądanie pierwszej zakładki dostaje 409 z v2 (czyli base dla v3)
		failWith = null;
		releaseTab1();
		await settled();
		expect(text()).toBe('tab 3');
		expect(first.noteOf(first.queue[0])).toEqual({ text: 'tab 3', status: 'saved' });
	});
});
