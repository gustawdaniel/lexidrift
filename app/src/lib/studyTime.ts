import { api } from './state/api';
import { session } from './state/session.svelte';
import type { Lang } from './langs';
import { dayKey } from './stats/log';

const TICK_MS = 5_000;
const SEND_MS = 30_000;
const IDLE_MS = 60_000; // dłużej bez ruchu i bez dźwięku to już przerwa

export type StudyKind = 'write' | 'listen' | 'songs';
export interface Tick {
	now: number;
	last: number;
	input: number; // ostatni ruch ucznia
	visible: boolean;
	playing: boolean;
}
// Ile czasu od poprzedniego tyknięcia było nauką. Dźwięk liczy się także przy wygaszonym ekranie; uśpiony komputer nie dolicza godzin.
export function studied({ now, last, input, visible, playing }: Tick): number {
	if (!playing && (!visible || now - input > IDLE_MS)) return 0;
	return Math.min(Math.max(0, now - last), IDLE_MS + TICK_MS);
}

// Licznik czasu jednej strony: rośnie i co pół minuty idzie na serwer. Wywołaj w onMount i zwróć wynik.
export function trackTime(kind: StudyKind, lang: () => Lang | null | undefined, playing: () => boolean = () => false): () => void {
	const owner = session.userId; // api() dokłada token konta zalogowanego teraz, więc po zmianie konta nie wysyłamy
	const id = crypto.randomUUID();
	const total = new Map<string, { day: string; lang: Lang; ms: number; sent: number }>();
	let last = Date.now();
	let input = last;
	let flushed = last;

	const send = () => {
		flushed = Date.now();
		if (!owner || session.userId !== owner) return;
		for (const t of total.values()) {
			const ms = Math.round(t.ms);
			if (ms <= t.sent) continue;
			void api('/v2/study-time', { method: 'POST', body: { session: id, day: t.day, kind, lang: t.lang, ms } }).then(() => (t.sent = Math.max(t.sent, ms))).catch(() => undefined);
		}
	};
	const tick = () => {
		const now = Date.now();
		const l = lang();
		const ms = studied({ now, last, input, visible: document.visibilityState !== 'hidden', playing: playing() });
		last = now;
		if (l && ms) {
			const day = dayKey(now);
			const key = `${day}|${l}`;
			const t = total.get(key) ?? { day, lang: l, ms: 0, sent: 0 };
			t.ms += ms;
			total.set(key, t);
		}
		if (now - flushed >= SEND_MS) send();
	};
	const touch = () => (input = Date.now());
	const hide = () => {
		if (document.visibilityState !== 'hidden') return touch();
		tick();
		send();
	};
	const inputs = ['keydown', 'pointerdown', 'pointermove', 'wheel'] as const;
	for (const e of inputs) window.addEventListener(e, touch, { passive: true });
	document.addEventListener('visibilitychange', hide);
	const timer = setInterval(tick, TICK_MS);
	return () => {
		clearInterval(timer);
		for (const e of inputs) window.removeEventListener(e, touch);
		document.removeEventListener('visibilitychange', hide);
		tick();
		send();
	};
}
