import * as Sentry from '@sentry/browser';
import { api, ApiError, type ReviewResult } from './api';
import { session } from './session.svelte';
import { load, save } from './storage';

// Odpowiedzi, których nie udało się wysłać przez brak sieci. Czekają w localStorage i idą do API po kolei (FIFO).
// Każda ma clientEventId, więc ponowienie po timeoucie nie zapisze jej drugi raz (API to sprawdza).

export type ReviewBody = Record<string, unknown> & { definitionId: string };
interface Pending {
	owner: string; // konto, z którego padła odpowiedź — cudzych nie wysyłamy
	body: (ReviewBody | { contrast: Record<string, unknown> }) & { clientEventId: string };
}

const KEY = 'ld.reviewOutbox';
const TIMEOUT_MS = 15_000;

// brak sieci albo serwer chwilowo niedostępny (np. w trakcie wdrożenia): warto ponowić
export function isTransient(e: unknown): boolean {
	return e instanceof ApiError && [0, 429, 502, 503, 504].includes(e.status);
}

class Outbox {
	private pending = $state<Pending[]>(load<Pending[]>(KEY, []));
	private durable = true;
	private flushing: { owner: string; done: Promise<boolean> } | null = null;

	count(owner: string | null): number {
		return this.pending.filter((p) => p.owner === owner).length;
	}

	definitionIds(owner: string | null): string[] {
		return this.pending.flatMap(p => p.owner === owner && 'definitionId' in p.body ? [p.body.definitionId] : []);
	}

	// Wysyła odpowiedź; null = zapisana lokalnie do wysłania później. Inne błędy (4xx, 500) lecą do wywołującego.
	async send(owner: string | null, body: ReviewBody): Promise<ReviewResult | null> {
		const event = { ...body, clientEventId: crypto.randomUUID() };
		// starsze odpowiedzi najpierw — FSRS musi je dostać w kolejności
		if (owner && !(await this.flush(owner))) return this.add(owner, event);
		// czekaliśmy na starsze, a w tym czasie zalogowało się inne konto: api() wysłałoby odpowiedź z jego tokenem
		if (owner && session.userId !== owner) return this.add(owner, event);
		try {
			return await post(event);
		} catch (e) {
			if (!owner || !isTransient(e)) throw e;
			return this.add(owner, event);
		}
	}

	// Kliknięcie zapisujemy przed żądaniem, także gdy użytkownik od razu zamknie kartę.
	recordChoice(owner: string, contrast: Record<string, unknown>) {
		this.add(owner, { contrast, clientEventId: crypto.randomUUID() });
		void this.flush(owner);
	}

	private add(owner: string, body: Pending['body']): null {
		this.set([...this.read(), { owner, body }]);
		return null;
	}

	// lista z localStorage, bo druga zakładka mogła coś dopisać; gdy zapis się nie udaje, zostaje pamięć
	private read(): Pending[] {
		return this.durable ? load<Pending[]>(KEY, []) : ($state.snapshot(this.pending) as Pending[]);
	}

	private set(list: Pending[]) {
		this.pending = list;
		save(KEY, list.length ? list : null);
		this.durable = JSON.stringify(load<Pending[]>(KEY, [])) === JSON.stringify(list);
	}

	// true = nic już nie czeka
	async flush(owner: string | null): Promise<boolean> {
		if (!owner) return true;
		// trwa wysyłanie odpowiedzi innego konta: jego wynik nic nie mówi o naszych
		while (this.flushing && this.flushing.owner !== owner) await this.flushing.done;
		if (this.flushing) return this.flushing.done;
		if (!this.first(owner)) return true;
		const done = this.drain(owner).finally(() => (this.flushing = null));
		this.flushing = { owner, done };
		return done;
	}

	private async drain(owner: string): Promise<boolean> {
		for (let next = this.first(owner); next; next = this.first(owner)) {
			// po zmianie konta api() wysłałoby resztę z cudzym tokenem: czeka na właściciela
			if (session.userId !== owner) return false;
			const { body } = next;
			try {
				if ('contrast' in body) await api('/v2/exercise/contrast/answer', { method: 'POST', body: body.contrast, timeoutMs: TIMEOUT_MS });
				else await post({ ...body, delayed: true });
			} catch (e) {
				// 401: token wygasł — odpowiedzi czekają na ponowne zalogowanie
				if (isTransient(e) || (e instanceof ApiError && e.status === 401)) return false;
				// 404 = definicji już nie ma; reszta to błąd kontraktu/serwera: zgłaszamy i nie ponawiamy w nieskończoność
				if (!(e instanceof ApiError && e.status === 404)) Sentry.captureException(e, { tags: { action: 'flush_review' } });
			}
			this.set(this.read().filter((p) => p.body.clientEventId !== body.clientEventId));
		}
		return true;
	}

	private first(owner: string): Pending | undefined {
		const stored = this.read();
		if (JSON.stringify(stored) !== JSON.stringify(this.pending)) this.pending = stored;
		return this.pending.find((p) => p.owner === owner);
	}
}

function post(body: Record<string, unknown>): Promise<ReviewResult> {
	return api<ReviewResult>('/v2/review', { method: 'POST', body, timeoutMs: TIMEOUT_MS });
}

export const outbox = new Outbox();
