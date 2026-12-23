import * as Sentry from '@sentry/browser';
import { api, ApiError, type ReviewResult } from './api';
import { load, save } from './storage';

// Odpowiedzi, których nie udało się wysłać przez brak sieci. Czekają w localStorage i idą do API po kolei (FIFO).
// Każda ma clientEventId, więc ponowienie po timeoucie nie zapisze jej drugi raz (API to sprawdza).

export type ReviewBody = Record<string, unknown> & { definitionId: string };
interface Pending {
	owner: string; // konto, z którego padła odpowiedź — cudzych nie wysyłamy
	body: ReviewBody & { clientEventId: string };
}

const KEY = 'ld.reviewOutbox';
const TIMEOUT_MS = 15_000;

// brak sieci albo serwer chwilowo niedostępny (np. w trakcie wdrożenia): warto ponowić
export function isTransient(e: unknown): boolean {
	return e instanceof ApiError && [0, 429, 502, 503, 504].includes(e.status);
}

class Outbox {
	private pending = $state<Pending[]>(load<Pending[]>(KEY, []));
	private flushing: Promise<boolean> | null = null;

	count(owner: string | null): number {
		return this.pending.filter((p) => p.owner === owner).length;
	}

	definitionIds(owner: string | null): string[] {
		return this.pending.filter((p) => p.owner === owner).map((p) => p.body.definitionId);
	}

	// Wysyła odpowiedź; null = zapisana lokalnie do wysłania później. Inne błędy (4xx, 500) lecą do wywołującego.
	async send(owner: string | null, body: ReviewBody): Promise<ReviewResult | null> {
		const event = { ...body, clientEventId: crypto.randomUUID() };
		// starsze odpowiedzi najpierw — FSRS musi je dostać w kolejności
		if (owner && !(await this.flush(owner))) return this.add(owner, event);
		try {
			return await post(event);
		} catch (e) {
			if (!owner || !isTransient(e)) throw e;
			return this.add(owner, event);
		}
	}

	private add(owner: string, body: Pending['body']): null {
		this.set([...load<Pending[]>(KEY, []), { owner, body }]);
		return null;
	}

	private set(list: Pending[]) {
		this.pending = list;
		save(KEY, list.length ? list : null);
	}

	// true = nic już nie czeka
	flush(owner: string | null): Promise<boolean> {
		if (!this.count(owner)) return Promise.resolve(true);
		this.flushing ??= this.drain(owner).finally(() => (this.flushing = null));
		return this.flushing;
	}

	private async drain(owner: string | null): Promise<boolean> {
		for (let next = this.first(owner); next; next = this.first(owner)) {
			const { body } = next;
			try {
				await post({ ...body, delayed: true });
			} catch (e) {
				// 401: token wygasł — odpowiedzi czekają na ponowne zalogowanie
				if (isTransient(e) || (e instanceof ApiError && e.status === 401)) return false;
				// 404 = definicji już nie ma; reszta to błąd kontraktu/serwera: zgłaszamy i nie ponawiamy w nieskończoność
				if (!(e instanceof ApiError && e.status === 404)) Sentry.captureException(e, { tags: { action: 'flush_review' } });
			}
			// lista z localStorage, bo druga zakładka mogła coś dopisać
			this.set(load<Pending[]>(KEY, []).filter((p) => p.body.clientEventId !== body.clientEventId));
		}
		return true;
	}

	private first(owner: string | null): Pending | undefined {
		return this.pending.find((p) => p.owner === owner);
	}
}

function post(body: Record<string, unknown>): Promise<ReviewResult> {
	return api<ReviewResult>('/v2/review', { method: 'POST', body, timeoutMs: TIMEOUT_MS });
}

export const outbox = new Outbox();
