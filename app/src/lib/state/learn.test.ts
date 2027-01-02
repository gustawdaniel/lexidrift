import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnswerPayload, SessionItem } from './api';

const api = vi.hoisted(() => vi.fn());
vi.mock('./api', async (original) => ({ ...(await original<typeof import('./api')>()), api }));

// localStorage w pamięci (testy działają w Node); token = JWT z polem sub, bo kolejka jest zapisywana per konto
const store = new Map<string, string>();
vi.stubGlobal('localStorage', {
	getItem: (k: string) => store.get(k) ?? null,
	setItem: (k: string, v: string) => void store.set(k, v),
	removeItem: (k: string) => void store.delete(k)
});
const token = (sub: string) => `h.${btoa(JSON.stringify({ sub }))}.s`;

type Learn = (typeof import('./learn.svelte'))['learn'];
type Server = { items: SessionItem[]; practice: SessionItem[]; staleIds: string[]; dueTotal: number; newLeft: number; finished: number };
let server: Server;

function item(word: string, kind: SessionItem['kind'] = 'review'): SessionItem {
	const text = { en: word, de: word, es: word, pl: word, ru: word };
	return {
		kind, lang: 'es', mode: kind === 'new' ? 'learn' : 'produce',
		definition: { id: `id-${word}`, word, lang: 'es', rank: 1, translation: text, definition: text, examples: [], functionWord: false }
	};
}

const today = () => ({ answers: 0, correct: 0, newWords: 0, finished: server.finished, minutes: 0 });
const words = (l: Learn) => l.queue.map((e) => e.item.definition.word);
const calls = (path: string) => api.mock.calls.filter(([p]) => String(p).startsWith(path));
const saved = () => JSON.parse(store.get('ld.deck') ?? 'null');
const reply = (correct: boolean): AnswerPayload => ({ correct, hintLevel: 0, answer: 'x', expected: 'x', timeTakenMs: 1000 });

// dobieranie kart w tle skończone (kolejne akcje pomijają się, gdy trwa)
const idle = (l: Learn) => vi.waitFor(() => expect(l.loading).toBe(false));

// świeży moduł = nowe uruchomienie aplikacji (localStorage zostaje)
async function openApp(sub = 'me'): Promise<Learn> {
	vi.resetModules();
	const { session } = await import('./session.svelte');
	session.login(token(sub));
	return (await import('./learn.svelte')).learn;
}

async function started(sub?: string): Promise<Learn> {
	const l = await openApp(sub);
	l.start();
	await idle(l);
	return l;
}

beforeEach(() => {
	store.clear();
	vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 23, 20, 0) });
	server = { items: [], practice: [], staleIds: [], dueTotal: 0, newLeft: 0, finished: 0 };
	api.mockReset();
	api.mockImplementation(async (path: string, init?: { body?: { correct?: boolean; commit?: boolean } }) => {
		if (path === '/v2/session/sync') return { staleIds: server.staleIds, stats: { dueTotal: server.dueTotal }, today: today() };
		if (path.startsWith('/v2/session')) {
			const items = server.items;
			server.items = [];
			return { items, staleIds: server.staleIds, stats: { dueTotal: server.dueTotal, newLeft: { es: server.newLeft } }, today: today(), latency: {} };
		}
		if (path.startsWith('/v2/practice')) return { items: server.practice };
		if (path === '/v2/review' && init?.body?.commit) {
			server.finished++;
			server.dueTotal = Math.max(0, server.dueTotal - 1);
		}
		if (path === '/v2/review') return { score: init?.body?.correct ? 0.8 : 0, rating: 3, committed: true, card: null };
		throw new Error(`unexpected call ${path}`);
	});
});
afterEach(() => vi.useRealTimers());

describe('progress', () => {
	it('counts due, new-in-queue and finished words once', async () => {
		server = { ...server, items: [item('casa'), item('perro'), item('nuevo', 'new')], dueTotal: 2, newLeft: 4, finished: 3 };
		const l = await started();
		// 3 zrobione + 2 zaległe + 4 nowe do wzięcia + 1 nowe w kolejce
		expect(l.progress).toMatchObject({ done: 3, total: 10 });
	});

	it('does not double-count a committed card that is still in the queue (15/66 regression)', async () => {
		server = { ...server, items: [item('casa'), item('perro')], dueTotal: 2 };
		const l = await started();
		const before = l.progress.total;
		await l.answer(l.queue[0], reply(false)); // zapisana do FSRS, ale wraca w tej sesji
		expect(l.queue.find((e) => e.item.definition.word === 'casa')).toMatchObject({ committed: true, errors: 1 });
		expect(l.progress).toMatchObject({ done: 0, total: before });
	});

	it('moves forward when a review is answered correctly', async () => {
		server = { ...server, items: [item('casa'), item('perro')], dueTotal: 2 };
		const l = await started();
		await l.answer(l.queue[0], reply(true));
		expect(words(l)).toEqual(['perro']);
		expect(l.progress).toMatchObject({ done: 1, total: 2 });
	});
});

describe('re-queue after a mistake', () => {
	it('puts the card back two cards later and asks an easier question', async () => {
		server = { ...server, items: ['uno', 'casa', 'perro', 'libro'].map((w) => item(w)), dueTotal: 4 };
		const l = await started();
		await l.answer(l.queue[0], reply(false));
		expect(words(l)).toEqual(['casa', 'perro', 'uno', 'libro']);
		expect(l.queue[2].mode).toBe('recognize');
	});

	it('does not show an easily confused word right after the previous one', async () => {
		server = { ...server, items: ['pero', 'perro', 'libro'].map((w) => item(w)), dueTotal: 3 };
		const l = await started();
		await l.answer(l.queue[0], reply(true));
		expect(words(l)[0]).toBe('perro');
		expect(l.current?.item.definition.word).toBe('libro');
	});
});

describe('persistence and day change', () => {
	it('restores the queue after a reload on the same day, only for the same account', async () => {
		server.items = [item('casa'), item('perro')];
		await started();
		expect(words(await started())).toEqual(['casa', 'perro']);
		expect(words(await started('someone-else'))).toEqual([]);
	});

	it('drops yesterday\'s saved queue on start', async () => {
		server.items = [item('casa')];
		await started();
		vi.setSystemTime(new Date(2026, 11, 24, 8, 0));
		server.items = [item('libro')];
		const l = await started();
		expect(words(l)).toEqual(['libro']);
		expect(saved().day).toBe('2026-12-24');
	});

	it('rolls over a tab left open past midnight: new session, no gap carried over', async () => {
		server.items = [item('casa'), item('perro')];
		const l = await started();
		await l.answer(l.queue[0], reply(false));
		await idle(l);
		const oldSession = saved().sessionId;
		expect(l.rolloverIfNeeded()).toBe(false);

		vi.setSystemTime(new Date(2026, 11, 24, 8, 0));
		server.items = [item('casa')];
		expect(l.rolloverIfNeeded()).toBe(true);
		await idle(l);
		expect(words(l)).toEqual(['casa']);
		expect(saved().sessionId).not.toBe(oldSession);
		await l.answer(l.queue[0], reply(true));
		expect(calls('/v2/review').at(-1)![1].body.gapMs).toBeUndefined();
	});
});

describe('drill', () => {
	it('goes first, does not touch FSRS or the day counter, and returns to the normal queue', async () => {
		server = { ...server, items: [item('casa')], practice: [item('lo', 'practice'), item('que', 'practice')], dueTotal: 1 };
		const l = await started();
		const day = l.progress;
		await l.practice('leeches');
		expect(words(l)).toEqual(['lo', 'que', 'casa']);
		expect(l.progress).toEqual(day);

		// 2 dobre odpowiedzi z rzędu kończą kartę dogrywki
		const lo = () => l.queue.find((e) => e.item.definition.word === 'lo')!;
		await l.answer(lo(), reply(true));
		await l.answer(lo(), reply(true));
		expect(calls('/v2/review').every(([, init]) => init.body.commit === false && init.body.practice === true)).toBe(true);
		expect(l.practiceProgress).toMatchObject({ done: 1, total: 2, left: 1 });
		expect(l.progress).toEqual(day);

		// stan dogrywki przeżywa odświeżenie strony
		const again = await started();
		expect(again.practiceMode).toBe(true);
		expect(again.practiceProgress).toMatchObject({ done: 1, total: 2 });

		again.exitPractice();
		expect(again.practiceMode).toBe(false);
		expect(words(again)).toEqual(['casa']);
	});
});

describe('queue sync between devices', () => {
	it('removes a card finished elsewhere and saves the shorter queue', async () => {
		server = { ...server, items: ['a1', 'casa', 'perro'].map((w) => item(w)), dueTotal: 3 };
		const l = await started();
		server = { ...server, staleIds: ['id-casa'], dueTotal: 2, finished: 1 };
		await l.syncQueue();
		expect(words(l)).toEqual(['a1', 'perro']);
		expect(saved().queue).toHaveLength(2);
		expect(l.progress).toMatchObject({ done: 1, total: 3 });
	});

	it('takes over corrected dictionary entries, but not for the card on screen', async () => {
		server.items = [item('casa'), item('perro')];
		const l = await started();
		const fixed = l.queue.map((e) => ({ ...e.item.definition, translation: { ...e.item.definition.translation, en: 'fixed' } }));
		api.mockResolvedValueOnce({ staleIds: [], stats: { dueTotal: 2 }, today: { total: 0, finished: 0, correct: 0 }, definitions: fixed });
		await l.syncQueue();
		const shown = l.current!.item.definition.id;
		for (const e of l.queue) expect(e.item.definition.translation.en === 'fixed').toBe(e.item.definition.id !== shown);
		expect(JSON.stringify(saved().queue)).toContain('fixed');
	});

	it('also cleans a restored queue when the app is opened', async () => {
		server.items = [item('casa'), item('perro')];
		await started();
		server.staleIds = ['id-casa'];
		expect(words(await started())).toEqual(['perro']);
	});

	it('keeps drill cards and cards already saved here but still being repeated', async () => {
		server = { ...server, items: [item('casa'), item('perro')], practice: [item('lo', 'practice')], dueTotal: 2 };
		const l = await started();
		await l.answer(l.queue[0], reply(false)); // casa: zapisana tutaj, wraca w tej sesji
		await idle(l);
		await l.practice('today');
		server.staleIds = ['id-casa', 'id-lo'];
		await l.syncQueue();
		expect(words(l).sort()).toEqual(['casa', 'lo', 'perro']);
	});

	it('a network error leaves the queue alone and shows no error', async () => {
		server.items = [item('casa')];
		const l = await started();
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
		api.mockRejectedValueOnce(new Error('offline'));
		await l.syncQueue();
		expect(words(l)).toEqual(['casa']);
		expect(l.error).toBeNull();
		expect(warn).toHaveBeenCalledOnce();
	});
});

describe('answers without a connection', () => {
	// ApiError z tego samego (świeżego) modułu, którego używa aplikacja — instanceof musi działać
	const failure = async (status: number) => new (await import('./api')).ApiError('failed', status);
	const reviews = () => calls('/v2/review').map(([, init]) => init.body);
	const waiting = () => JSON.parse(store.get('ld.reviewOutbox') ?? '[]') as { body: { definitionId: string } }[];

	async function offlineWith(names: string[], status = 0): Promise<{ l: Learn; online: () => void }> {
		server = { ...server, items: names.map((w) => item(w)), dueTotal: names.length };
		const l = await started();
		const working = api.getMockImplementation()!;
		const error = await failure(status);
		vi.spyOn(console, 'warn').mockImplementation(() => undefined);
		api.mockImplementation(async () => {
			throw error;
		});
		return { l, online: () => void api.mockImplementation(working) };
	}

	it('keeps the session going, then sends answers once, in order', async () => {
		const { l, online } = await offlineWith(['casa', 'perro', 'libro']);
		await l.answer(l.queue[0], reply(true));
		await l.answer(l.queue[0], reply(true));
		expect(words(l)).toEqual(['libro']);
		expect(l.error).toBeNull();
		expect(l.waitingToSync).toBe(2);

		online();
		await idle(l);
		api.mockClear();
		await l.reconnect();
		expect(l.waitingToSync).toBe(0);
		expect(reviews().map((b) => [b.definitionId, b.delayed])).toEqual([['id-casa', true], ['id-perro', true]]);
		expect(new Set(reviews().map((b) => b.clientEventId)).size).toBe(2);
	});

	it('survives a reload and does not serve the unsent card again', async () => {
		const { l } = await offlineWith(['casa', 'perro']);
		await l.answer(l.queue[0], reply(true));
		await idle(l);
		const again = await started();
		expect(again.waitingToSync).toBe(1);
		expect(words(again)).toEqual(['perro']);
	});

	it('sends waiting answers before a new one', async () => {
		const { l, online } = await offlineWith(['casa', 'perro']);
		await l.answer(l.queue[0], reply(true));
		await idle(l);
		online();
		api.mockClear();
		await l.answer(l.queue[0], reply(true));
		expect(reviews().map((b) => b.definitionId)).toEqual(['id-casa', 'id-perro']);
	});

	it('does not take back an unsent card when only saving fails', async () => {
		server = { ...server, items: [item('casa'), item('perro')], dueTotal: 2 };
		const l = await started();
		const working = api.getMockImplementation()!;
		const error = await failure(503);
		vi.spyOn(console, 'warn').mockImplementation(() => undefined);
		api.mockImplementation(async (path: string, init?: object) => {
			if (path === '/v2/review') throw error;
			return working(path, init);
		});
		await l.answer(l.queue[0], reply(true));
		await idle(l);
		server.items = [item('casa'), item('libro')]; // serwer nie wie jeszcze, że casa jest zrobiona
		await l.fetchMore();
		expect(words(l)).toEqual(['perro', 'libro']);
		expect(calls('/v2/session').at(-1)![0]).toContain('id-casa');
	});

	it('sends waiting answers before asking for more cards', async () => {
		const { l, online } = await offlineWith(['casa', 'perro']);
		await l.answer(l.queue[0], reply(true));
		await idle(l);
		online();
		api.mockClear();
		await l.fetchMore();
		expect(api.mock.calls.map(([p]) => String(p).split('?')[0])).toEqual(['/v2/review', '/v2/session']);
		expect(l.waitingToSync).toBe(0);
	});

	it('does not retry a rejected answer forever, and still shows a real error for a new one', async () => {
		const { l } = await offlineWith(['casa', 'perro']);
		await l.answer(l.queue[0], reply(true));
		await idle(l);
		const rejected = await failure(400);
		api.mockImplementation(async () => {
			throw rejected;
		});
		await expect(l.answer(l.queue[0], reply(true))).rejects.toThrow('failed');
		expect(waiting()).toEqual([]);
		expect(words(l)).toEqual(['perro']);
	});

	it('never sends answers of another account', async () => {
		const { l, online } = await offlineWith(['casa']);
		await l.answer(l.queue[0], reply(true));
		await idle(l);
		online();
		api.mockClear();
		const other = await started('someone-else');
		await other.reconnect();
		expect(reviews()).toEqual([]);
		expect(waiting()).toHaveLength(1);
	});
});

describe('another account logs in while answers are being sent', () => {
	type Sent = { id: string; by: string | null; delayed?: boolean };
	let sent: Sent[];
	const outboxOf = (sub: string) =>
		(JSON.parse(store.get('ld.reviewOutbox') ?? '[]') as { owner: string; body: { definitionId: string } }[]).filter((p) => p.owner === sub).map((p) => p.body.definitionId);
	const later = () => new Promise((r) => setTimeout(r, 5));
	async function loginAs(sub: string) {
		const { session } = await import('./session.svelte');
		session.logout();
		session.login(token(sub));
	}

	// konto A z odpowiedziami w kolejce; zapisujemy, czyj token miało każde żądanie; pierwsze czeka na release()
	async function waitingFor(names: string[], left: string[] = []) {
		sent = [];
		server = { ...server, items: [...names, ...left].map((w) => item(w)) };
		const l = await started('A');
		const { session } = await import('./session.svelte');
		const { ApiError } = await import('./api');
		const working = api.getMockImplementation()!;
		vi.spyOn(console, 'warn').mockImplementation(() => undefined);
		api.mockImplementation(async () => {
			throw new ApiError('offline', 0);
		});
		for (const _ of names) await l.answer(l.queue[0], reply(true));
		await idle(l);
		let release = (_error?: number) => {};
		const gate = new Promise<number | undefined>((r) => (release = r));
		api.mockImplementation(async (path: string, init?: { body?: { definitionId: string; delayed?: boolean } }) => {
			if (path !== '/v2/review') return working(path, init);
			sent.push({ id: init!.body!.definitionId, by: session.userId, delayed: init!.body!.delayed });
			if (sent.length === 1) {
				const status = await gate;
				if (status !== undefined) throw new ApiError('failed', status);
			}
			return working(path, init);
		});
		return { l, release };
	}

	it('the rest of the queue is not sent with the new token and waits for its owner', async () => {
		const { l, release } = await waitingFor(['casa', 'perro', 'libro']);
		void l.reconnect();
		await later();
		await loginAs('B');
		l.start();
		release();
		await later();
		await idle(l);
		expect(sent.map((s) => [s.id, s.by])).toEqual([['id-casa', 'A']]);
		expect(outboxOf('A')).toEqual(['id-perro', 'id-libro']);

		await loginAs('A');
		l.start();
		await later();
		await idle(l);
		expect(sent.map((s) => [s.id, s.by])).toEqual([['id-casa', 'A'], ['id-perro', 'A'], ['id-libro', 'A']]);
		expect(outboxOf('A')).toEqual([]);
	});

	it('a new answer that waited behind the queue is kept for its owner', async () => {
		const { l, release } = await waitingFor(['casa'], ['perro']);
		const answering = l.answer(l.queue[0], reply(true));
		await later();
		await loginAs('B');
		server.items = [item('libro')];
		l.start();
		release();
		await answering;
		await later();
		await idle(l);
		expect(sent.map((s) => [s.id, s.by])).toEqual([['id-casa', 'A']]);
		expect(outboxOf('A')).toEqual(['id-perro']);
		// karta A nie wraca do kolejki B, a jej wynik nie liczy się B
		expect(words(l)).toEqual(['libro']);
		expect(l.today.answers).toBe(0);
		expect(store.get('ld.deck')).not.toContain('perro');
	});

	it('its own waiting answers go out although the previous account was still sending', async () => {
		const { l, release } = await waitingFor(['casa']);
		void l.reconnect();
		await later();
		store.set('ld.reviewOutbox', JSON.stringify([...JSON.parse(store.get('ld.reviewOutbox')!), { owner: 'B', body: { definitionId: 'id-b', clientEventId: 'b-1' } }]));
		await loginAs('B');
		l.start();
		release(0); // sieć padła A w pół drogi
		await later();
		await idle(l);
		expect(sent.map((s) => [s.id, s.by])).toEqual([['id-casa', 'A'], ['id-b', 'B']]);
		expect(outboxOf('A')).toEqual(['id-casa']);
	});

	it('a mix-up lesson being prepared for the previous account does not open for the new one', async () => {
		const l = await started('A');
		const working = api.getMockImplementation()!;
		let release = () => {};
		const gate = new Promise<void>((r) => (release = r));
		api.mockImplementation(async (path: string, init?: object) => {
			if (path !== '/v2/exercise/contrast') return working(path, init);
			await gate;
			return { lang: 'es', words: ['pero', 'perro'] };
		});
		const pair = { lang: 'es', words: ['pero', 'perro'] } as unknown as Parameters<Learn['runLessons']>[0][number];
		const running = l.runLessons([pair, pair]);
		await loginAs('B');
		l.start();
		release();
		await running;
		expect(l.lesson).toBeNull();
		expect(l.lessonRun).toBeNull();
	});

	it('cards, stats and mix-ups of the previous account disappear on login, before the Learn page opens', async () => {
		server = { ...server, items: [item('casa'), item('perro')], finished: 4 };
		const working = api.getMockImplementation()!;
		api.mockImplementation(async (path: string, init?: object) => {
			if (path === '/v2/contrasts') return { pairs: [{ lang: 'es', words: ['pero', 'perro'], mistakes: 2, status: 'due' }], wrong: 5, typed: { recent: 10, previous: 5 }, autoLeft: 2 };
			const res = await working(path, init);
			return path.startsWith('/v2/session') ? { ...res, stats: { dueTotal: 7, postponed: 12, newPaused: true, newLeft: { es: 3 } } } : res;
		});
		const l = await started('A');
		await l.loadMixedUp();
		l.setFocusLang('es');
		const card = l.queue[0];
		await loginAs('B');
		// zanim jeszcze otworzy się strona Learn (bez start())
		expect(l.queue).toEqual([]);
		expect([l.postponed, l.dueTotal, l.newLeft, l.newPaused, l.today.finished]).toEqual([0, 0, 0, false, 0]);
		expect([l.mixedUp, l.focusLang, l.error]).toEqual([[], null, null]);
		l.skip(card);
		expect(l.queue).toEqual([]);
		expect(saved()?.owner).not.toBe('B');
	});

	it('a failed fetch or practice for the previous account does not show an error or block the new one', async () => {
		const l = await started('A');
		const working = api.getMockImplementation()!;
		let fail = () => {};
		const gate = new Promise<void>((_, reject) => (fail = () => reject(new Error('old error'))));
		api.mockImplementation(async (path: string, init?: object) => {
			if (path.startsWith('/v2/practice')) return gate;
			return working(path, init);
		});
		const drilling = l.practice('today');
		await later();
		await loginAs('B');
		server.items = [item('libro')];
		l.start(); // w trakcie loading A — pobranie B rusza po zakończeniu A
		fail();
		await drilling;
		await vi.waitFor(() => expect(words(l)).toEqual(['libro']));
		expect(l.error).toBeNull();
	});

	it('a failed mix-up request for the previous account does not leave an error for the new one', async () => {
		const l = await started('A');
		let fail = () => {};
		const gate = new Promise<void>((_, reject) => (fail = () => reject(new Error('old mix-up error'))));
		api.mockImplementation(async (path: string) => {
			if (path === '/v2/contrasts') return gate;
			throw new Error(`unexpected ${path}`);
		});
		const loading = l.loadMixedUp();
		await loginAs('B');
		fail();
		await loading;
		expect(l.lessonError).toBeNull();
	});

	it('the daily limit and counters of the previous account do not stay when the new one is offline', async () => {
		server = { ...server, items: [item('casa')], finished: 4 };
		const working = api.getMockImplementation()!;
		api.mockImplementation(async (path: string, init?: object) => {
			const res = await working(path, init);
			return path.startsWith('/v2/session') ? { ...res, stats: { dueTotal: 7, postponed: 12, newPaused: true, newLeft: { es: 3 } } } : res;
		});
		const l = await started('A');
		expect([l.postponed, l.dueTotal, l.newLeft, l.newPaused, l.today.finished]).toEqual([12, 7, 3, true, 4]);
		await loginAs('B');
		const { ApiError } = await import('./api');
		api.mockImplementation(async () => {
			throw new ApiError('offline', 0);
		});
		l.start();
		await idle(l);
		expect([l.postponed, l.dueTotal, l.newLeft, l.newPaused, l.today.finished]).toEqual([0, 0, 0, false, 0]);
	});
});

describe('daily limit', () => {
	it('"review more" asks for extra words, keeps the choice after a restart and forgets it the next day', async () => {
		const l = await started();
		await l.reviewMore(20);
		expect(calls('/v2/session?').at(-1)![0]).toContain('extra=20');
		const again = await started();
		await again.fetchMore();
		expect(calls('/v2/session?').at(-1)![0]).toContain('extra=20');
		vi.setSystemTime(new Date(2026, 11, 24, 9, 0));
		const nextDay = await started();
		await nextDay.fetchMore();
		expect(calls('/v2/session?').at(-1)![0]).toContain('extra=0');
	});
});

describe('mixed-up pairs', () => {
	const pair = { lang: 'es', words: ['para', 'por'], mistakes: 2 };
	const lesson = { lang: 'es', words: ['para', 'por'], rule: 'r', items: [{ gapped: '___ ti', answer: 'para', translation: 't' }] };
	async function afterMistake(exercise: () => Promise<unknown>) {
		server.items = [item('por'), item('casa')];
		const l = await started();
		const base = api.getMockImplementation()!;
		api.mockImplementation(async (path: string, init?: object) => {
			if (path === '/v2/exercise/contrast') return exercise();
			if (path === '/v2/exercise/contrast/done') return { ok: true };
			const res = await base(path, init);
			return path === '/v2/review' ? { ...res, contrast: pair } : res;
		});
		await l.answer(l.queue[0], reply(false));
		return l;
	}

	it('the lesson never interrupts the card on screen, it comes after the next answer', async () => {
		const l = await afterMistake(async () => lesson);
		await vi.waitFor(() => expect(calls('/v2/exercise/contrast')).toHaveLength(1));
		await idle(l);
		expect(l.lesson).toBeNull();
		await l.answer(l.queue[0], reply(true));
		expect(l.lesson).toEqual(lesson);
		const before = words(l);
		await l.finishLesson(3, 4);
		expect(l.lesson).toBeNull();
		expect(words(l)).toEqual(before);
		expect(api).toHaveBeenCalledWith('/v2/exercise/contrast/done', { method: 'POST', body: { lang: 'es', words: ['para', 'por'], correct: 3, total: 4 } });
	});

	it('a rare word is only recognised, twice; a frequent one goes on to be produced', async () => {
		const run = async (goal: 'use' | 'understand', dualRecall = false) => {
			server = { ...server, items: [{ ...item('nuevo', 'new'), goal, dualRecall }], dueTotal: 0 };
			const l = await started();
			await l.learned(l.queue[0], false);
			const modes: string[] = [];
			while (l.queue.length && modes.length < 5) {
				modes.push(l.queue[0].mode);
				await l.answer(l.queue[0], reply(true));
				server.items = [];
			}
			return modes;
		};
		expect(await run('use', true)).toEqual(['recognize', 'recognize']);
		expect(await run('understand')).toEqual(['recognize', 'recognize']);
		expect(await run('use')).toEqual(['recognize', 'produce', 'cloze']);
	});

	const plan = (words: [string, string], status = 'due') => ({ lang: 'es', words, mistakes: 3, status });
	async function withPlans(plans: object[], autoLeft = 3) {
		server.items = Array.from({ length: 20 }, (_, i) => item(`w${i}`));
		const l = await started();
		const base = api.getMockImplementation()!;
		api.mockImplementation(async (path: string, init?: { body?: { words?: string[] } }) => {
			if (path === '/v2/contrasts') return { pairs: plans, wrong: 10, typed: { recent: 50, previous: 40 }, autoLeft };
			if (path === '/v2/exercise/contrast') return { ...lesson, step: 0, words: init!.body!.words };
			if (path === '/v2/exercise/contrast/done') return { ok: true };
			return base(path, init as never);
		});
		await l.loadMixedUp();
		return l;
	}
	const answerMany = async (l: Learn, n: number) => {
		for (let i = 0; i < n; i++) {
			await l.answer(l.queue[0], reply(true));
			await idle(l);
		}
	};

	it('a due pair enters the session on its own, within the daily allowance', async () => {
		const l = await withPlans([plan(['a', 'b'], 'training'), plan(['c', 'd'])]);
		await answerMany(l, 8);
		expect(l.lesson?.words).toEqual(['c', 'd']);
		const none = await withPlans([plan(['c', 'd'])], 0);
		await answerMany(none, 14);
		expect(none.lesson).toBeNull();
	});

	it('practising several pairs opens them one after another and then refreshes the plan', async () => {
		const l = await withPlans([plan(['a', 'b']), plan(['c', 'd'])]);
		await l.runLessons(l.duePairs);
		expect(l.lesson?.words).toEqual(['a', 'b']);
		expect(l.lessonRun).toEqual({ done: 0, total: 2 });
		await l.finishLesson(4, 4);
		expect(l.lesson?.words).toEqual(['c', 'd']);
		api.mockClear();
		await l.finishLesson(4, 4);
		expect(l.lesson).toBeNull();
		expect(l.lessonRun).toBeNull();
		expect(calls('/v2/contrasts')).toHaveLength(1);
	});

	it('a failed lesson does not stop the session', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
		const l = await afterMistake(async () => {
			throw new Error('AI down');
		});
		await vi.waitFor(() => expect(warn).toHaveBeenCalled());
		await idle(l);
		await l.answer(l.queue[0], reply(true));
		expect(l.lesson).toBeNull();
		expect(l.error).toBeNull();
		warn.mockRestore();
	});
});

describe('exercises prepared ahead', () => {
	const gap = (word: string): SessionItem => ({ ...item(word), mode: 'cloze' });
	const asked = () => calls('/v2/exercise/cloze').map(([, init]) => (init as { body: { definitionId: string } }).body.definitionId);
	beforeEach(() => {
		const working = api.getMockImplementation()!;
		api.mockImplementation(async (path: string, init?: object) => (path === '/v2/exercise/cloze' ? { sentence: '___', answer: 'x', translation: '', hint: '' } : working(path, init)));
	});

	it('only the next two cards, each once, and the card on screen reuses what was prepared', async () => {
		server.items = ['casa', 'libro', 'ventana', 'zapato', 'mesa', 'cuchara', 'hermano'].map(gap);
		const l = await started();
		void l.exercise(l.current!);
		l.prepareNext();
		l.prepareNext();
		expect(asked()).toEqual(['id-casa', 'id-libro', 'id-ventana']);

		await l.answer(l.current!, reply(true));
		expect(l.current!.item.definition.word).toBe('libro');
		await l.exercise(l.current!);
		l.prepareNext();
		expect(asked()).toEqual(['id-casa', 'id-libro', 'id-ventana', 'id-zapato']);
	});

	it('follows the order in which cards are really shown', async () => {
		server.items = ['pero', 'perro', 'libro', 'ventana', 'zapato'].map(gap);
		const l = await started();
		l.prepareNext();
		expect(asked()).toEqual(['id-libro', 'id-perro']);
		await l.answer(l.current!, reply(true));
		expect(l.current!.item.definition.word).toBe('libro');
	});

	it('a failed request is tried again when the card is shown, and a voided card gets a new sentence', async () => {
		server.items = ['casa', 'libro'].map(gap);
		const l = await started();
		const working = api.getMockImplementation()!;
		api.mockImplementation(async () => { throw new Error('offline'); });
		l.prepareNext();
		await vi.waitFor(() => expect(asked()).toEqual(['id-libro']));
		api.mockImplementation(working);
		const libro = l.queue[1];
		await expect(l.exercise(libro)).resolves.toMatchObject({ answer: 'x' });
		expect(asked()).toEqual(['id-libro', 'id-libro']);

		const casa = l.current!;
		await l.exercise(casa);
		l.voidAnswer(casa);
		await l.exercise(l.queue.find((e) => e.item.definition.word === 'casa')!);
		expect(asked().filter((id) => id === 'id-casa')).toHaveLength(2);
	});
});
