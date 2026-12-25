import * as Sentry from '@sentry/browser';
import { api, ApiError, type WordNote } from './api';
import { isTransient } from './outbox.svelte';
import { session } from './session.svelte';
import { load, save } from './storage';
import type { NoteView } from '../ui/WordMemory.svelte';

// Własne notatki do słów. Każda zmiana najpierw trafia do localStorage, dopiero potem do API, więc bez sieci nic nie ginie.
// Na słowo czeka najwyżej jedna zmiana (ostatnia). Gdy na innym urządzeniu powstała nowsza wersja, nie nadpisujemy jej:
// obie zostają, a wybiera użytkownik na karcie.

interface Pending {
	owner: string;
	id: string; // definitionId
	text: string | null; // null = usunięcie
	rev: string;
	base: string | null; // wersja z serwera, którą użytkownik widział
	tried: string[]; // nasze wcześniejsze wersje: mogły dojść do serwera, choć odpowiedź nie wróciła
	waiting?: boolean; // próba wysłania się nie udała, czekamy na sieć
	other?: WordNote; // konflikt: wersja z innego urządzenia
	error?: string; // serwer odrzucił: nie ponawiamy sami, tekst zostaje
}

const KEY = 'ld.noteOutbox';
const TIMEOUT_MS = 15_000;

class Notes {
	private pending = $state<Pending[]>(load<Pending[]>(KEY, []));
	private durable = true;
	private flushing: Promise<void> | null = null;
	private settled = new Map<string, { at: number; note: WordNote | null }>();
	private clock = 0;
	// zapisane na serwerze: kolejka sesji podmienia swoją kopię
	onsettled: (owner: string, id: string, note: WordNote | null) => void = () => undefined;

	private of(owner: string | null): Pending[] {
		return this.pending.filter((p) => p.owner === owner);
	}

	// do decyzji zawsze stan z localStorage: druga zakładka mogła zmienić tę samą notatkę
	private find(owner: string | null, id: string): Pending | undefined {
		return this.read().find((p) => p.owner === owner && p.id === id);
	}

	// co pokazać: niewysłana zmiana ma pierwszeństwo przed kopią z serwera
	view(owner: string | null, id: string, server: WordNote | null): NoteView | null {
		const p = this.pending.find((x) => x.owner === owner && x.id === id);
		if (!p) return server && { text: server.text, status: 'saved' };
		if (p.other) return { text: p.text, status: 'conflict', other: p.other.text };
		if (p.error) return { text: p.text, status: 'failed', error: p.error };
		if (p.waiting) return { text: p.text, status: 'waiting' };
		return p.text === null ? null : { text: p.text, status: 'saved' };
	}

	waiting(owner: string | null): number {
		return this.of(owner).filter((p) => p.waiting && !p.other && !p.error).length;
	}

	failed(owner: string | null): { id: string; text: string | null; error: string }[] {
		return this.of(owner).flatMap((p) => (p.error ? [{ id: p.id, text: p.text, error: p.error }] : []));
	}

	save(owner: string, id: string, text: string | null, server: WordNote | null): Promise<void> {
		const before = this.find(owner, id);
		if ((before ? before.text : (server?.text ?? null)) === text && !before?.error) return Promise.resolve();
		this.put({
			owner, id, text,
			rev: crypto.randomUUID(),
			base: before ? before.base : (server?.rev ?? null),
			tried: before ? [...before.tried, before.rev] : [],
			waiting: before?.waiting,
			other: before?.other
		});
		return this.flush(owner);
	}

	resolve(owner: string, id: string, keep: 'mine' | 'other'): Promise<void> {
		const p = this.find(owner, id);
		if (!p?.other) return Promise.resolve();
		if (keep === 'other') {
			this.settle(p, p.other);
			return Promise.resolve();
		}
		this.put({ ...p, base: p.other.rev, other: undefined });
		return this.flush(owner);
	}

	discard(owner: string | null, id: string, rev?: string) {
		this.set(this.read().filter((p) => p.owner !== owner || p.id !== id || (rev !== undefined && p.rev !== rev)));
	}

	// odrzucone próbujemy ponownie tylko przy starcie aplikacji albo na życzenie
	retry(owner: string | null): Promise<void> {
		if (this.failed(owner).length) this.set(this.read().map((p) => (p.owner === owner ? { ...p, error: undefined } : p)));
		return this.flush(owner);
	}

	async flush(owner: string | null): Promise<void> {
		// zmiana dopisana w trakcie wysyłania też musi pójść, więc po zakończeniu sprawdzamy jeszcze raz
		while (this.flushing) await this.flushing;
		if (!owner || !this.next(owner)) return;
		this.flushing = this.drain(owner).finally(() => (this.flushing = null));
		return this.flushing;
	}

	private next(owner: string): Pending | undefined {
		// po zmianie konta api() wysłałoby notatkę z cudzym tokenem: reszta czeka na właściciela
		if (session.userId !== owner) return undefined;
		const stored = this.read();
		if (JSON.stringify(stored) !== JSON.stringify(this.pending)) this.pending = stored;
		return this.of(owner).find((p) => !p.other && !p.error);
	}

	private async drain(owner: string): Promise<void> {
		for (let p = this.next(owner); p; p = this.next(owner)) {
			try {
				this.settle(p, (await send(p)).note);
			} catch (e) {
				const other = e instanceof ApiError && e.status === 409 ? (e.data as { note?: WordNote } | null)?.note : undefined;
				if (other) this.clash(p, other);
				else if (isTransient(e) || (e instanceof ApiError && e.status === 401)) {
					this.set(this.read().map((x) => (x.owner === owner ? { ...x, waiting: true } : x)));
					return;
				} else {
					if (!(e instanceof ApiError && e.status === 404)) Sentry.captureException(e, { tags: { action: 'save_note' } });
					this.change(p, { error: e instanceof Error ? e.message : String(e) });
				}
			}
		}
	}

	private clash(p: Pending, other: WordNote) {
		const now = this.find(p.owner, p.id);
		if (!now) return this.settle(p, other); // druga zakładka już to załatwiła
		// serwer ma już dokładnie to, co czeka: druga zakładka wysłała, a odpowiedź do niej nie wróciła
		if (now.rev === other.rev) return this.settle(now, other);
		// w localStorage jest już nowsza zmiana oparta na tej wersji z serwera: ten spóźniony 409 jej nie dotyczy
		if (now.rev !== p.rev && now.base === other.rev) return;
		// to nasza własna wersja, której potwierdzenie zginęło w sieci
		if (now.tried.includes(other.rev)) this.put({ ...now, base: other.rev });
		// usuwaliśmy starą wersję, a jest nowsza: zostaje nowsza
		else if (now.text === null) this.settle(now, other);
		else this.put({ ...now, other });
	}

	private settle(sent: Pending, note: WordNote | null) {
		const now = this.find(sent.owner, sent.id);
		if (now && now.rev !== sent.rev) this.put({ ...now, base: note?.rev ?? null }); // w międzyczasie nowa zmiana
		else this.discard(sent.owner, sent.id, sent.rev);
		this.settled.set(`${sent.owner}:${sent.id}`, { at: ++this.clock, note });
		this.onsettled(sent.owner, sent.id, note);
	}

	// Odpowiedź serwera mogła powstać przed naszym zapisem: mark() przed pobraniem, fresh() po nim.
	mark(): number {
		return this.clock;
	}

	fresh(owner: string | null, id: string, note: WordNote | null, mark: number): WordNote | null {
		const own = this.settled.get(`${owner}:${id}`);
		return own && own.at > mark ? own.note : note;
	}

	private change(p: Pending, patch: Partial<Pending>) {
		this.set(this.read().map((x) => (x.owner === p.owner && x.id === p.id && x.rev === p.rev ? { ...x, ...patch } : x)));
	}

	private put(next: Pending) {
		const rest = this.read().filter((p) => p.owner !== next.owner || p.id !== next.id);
		this.set([...rest, next]);
	}

	// lista z localStorage, bo druga zakładka mogła coś dopisać; gdy zapis się nie udaje, zostaje pamięć
	private read(): Pending[] {
		return this.durable ? load<Pending[]>(KEY, []) : ($state.snapshot(this.pending) as Pending[]);
	}

	private set(list: Pending[]) {
		this.pending = list;
		save(KEY, list);
		this.durable = JSON.stringify(load<Pending[] | null>(KEY, null)) === JSON.stringify(list);
	}
}

function send(p: Pending): Promise<{ note: WordNote | null }> {
	const url = `/v2/words/${p.id}/note`;
	if (p.text !== null) return api(url, { method: 'PUT', body: { text: p.text, rev: p.rev, base: p.base }, timeoutMs: TIMEOUT_MS });
	// bez znanej wersji podajemy własną: serwer nie skasuje wtedy cudzej, nowszej notatki
	return api(`${url}?base=${encodeURIComponent(p.base ?? p.tried.at(-1) ?? p.rev)}`, { method: 'DELETE', timeoutMs: TIMEOUT_MS });
}

export const notes = new Notes();
