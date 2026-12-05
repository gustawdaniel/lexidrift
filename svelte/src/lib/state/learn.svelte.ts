import { api, type ReviewResult, type SessionItem, type SessionResponse, type Stats } from './api';

interface Queued extends SessionItem {
	readyAt: number; // ms; słowa w kroku nauki wracają dopiero po chwili
	key: string;
}

// Jedna sesja: nowe słowa i powtórki z kilku języków przemieszane przez API.
// Słowo w kroku nauki (np. "za 1 min") wraca do kolejki jeszcze w tej sesji.
class LearnState {
	queue = $state<Queued[]>([]);
	loading = $state(false);
	error = $state<string | null>(null);
	done = $state(false);
	reviewedThisSession = $state(0);
	correctThisSession = $state(0);
	dueTotal = $state(0);
	now = $state(Date.now());
	private seq = 0;
	private timer: ReturnType<typeof setInterval> | null = null;

	get current(): Queued | null {
		if (!this.queue.length) return null;
		const ready = this.queue.find((q) => q.readyAt <= this.now);
		// nic gotowego: pokaż najbliższe zamiast kazać czekać (jak "learn ahead" w Anki)
		return ready ?? [...this.queue].sort((a, b) => a.readyAt - b.readyAt)[0];
	}

	get waiting(): number {
		return this.queue.filter((q) => q.readyAt > this.now).length;
	}

	start() {
		this.timer ??= setInterval(() => (this.now = Date.now()), 5000);
		if (!this.queue.length) void this.fetchMore();
	}

	stop() {
		if (this.timer) clearInterval(this.timer);
		this.timer = null;
	}

	async fetchMore() {
		if (this.loading) return;
		this.loading = true;
		this.error = null;
		try {
			const res = await api<SessionResponse>('/v2/session?limit=20');
			this.dueTotal = res.stats.dueTotal;
			const have = new Set(this.queue.map((q) => q.definition.id));
			const fresh = res.items.filter((i) => !have.has(i.definition.id)).map((i) => this.wrap(i, 0));
			this.now = Date.now();
			this.queue = [...this.queue, ...fresh];
			this.done = this.queue.length === 0;
		} catch (e) {
			this.error = e instanceof Error ? e.message : String(e);
		} finally {
			this.loading = false;
		}
	}

	private wrap(item: SessionItem, readyAt: number): Queued {
		return { ...item, readyAt, key: `${item.definition.id}:${this.seq++}` };
	}

	async answer(
		item: Queued,
		payload: { rating?: number; correct?: boolean; hinted?: boolean; answer?: string; timeTakenMs: number }
	): Promise<ReviewResult> {
		const res = await api<ReviewResult>('/v2/review', {
			method: 'POST',
			body: { definitionId: item.definition.id, mode: item.mode, ...payload }
		});
		this.reviewedThisSession++;
		if (res.rating >= 2) this.correctThisSession++;
		this.queue = this.queue.filter((q) => q.key !== item.key);
		if (res.againInSessionMs !== null) {
			// wraca jako test rozpoznania po kroku nauki
			this.queue = [...this.queue, this.wrap({ ...item, kind: 'review', mode: 'recognize' }, Date.now() + res.againInSessionMs)];
			this.now = Date.now();
		}
		if (this.queue.length < 4) void this.fetchMore();
		return res;
	}

	skip(item: Queued) {
		this.queue = [...this.queue.filter((q) => q.key !== item.key), { ...item, readyAt: Date.now() + 60_000 }];
	}

	reset() {
		this.queue = [];
		this.done = false;
		this.reviewedThisSession = 0;
		this.correctThisSession = 0;
	}
}

export const learn = new LearnState();

export async function loadStats(): Promise<Stats> {
	return api<Stats>('/v2/stats');
}
