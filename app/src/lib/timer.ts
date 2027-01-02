// Aktywny stoper na karcie odpowiedzi: pauzuje przy zmianie zakładki, utracie fokusu okna,
// uśpieniu systemu (skok > 3 s między tyknięciami) oraz bezczynności (domyślnie 30 s).
// Zawsze zachowuje spójność: timeTakenMs + pausedMs === wallTimeMs.

export type PauseReason = 'hidden' | 'blur' | 'idle';

export interface TimingSnapshot {
	shownAt: string;
	answeredAt: string;
	timeTakenMs: number;
	wallTimeMs: number;
	pausedMs: number;
	pauseCount: number;
}

export interface TimerOptions {
	idleMs?: number;
	sleepGapMs?: number;
	now?: () => number;
	initiallyPaused?: PauseReason | null;
	onStateChange?: (paused: boolean, reason: PauseReason | null) => void;
}

export const DEFAULT_IDLE_MS = 30_000;
export const DEFAULT_SLEEP_GAP_MS = 3_000;

export class ActiveTimer {
	private readonly idleMs: number;
	private readonly sleepGapMs: number;
	private readonly clock: () => number;
	private readonly onStateChange?: (paused: boolean, reason: PauseReason | null) => void;

	private shownAtMs: number;
	private answeredAtMs: number | null = null;
	private activeMs = 0;
	private pausedMs = 0;
	private pauseCount = 0;
	private paused = false;
	private pauseReason: PauseReason | null = null;
	private resumedAt: number | null = null;
	private pausedAt: number | null = null;
	private lastActivityAt: number;
	private lastTickAt: number;
	private recording = false;
	private frozen = false;
	private snapshot: TimingSnapshot | null = null;

	constructor(options: TimerOptions = {}) {
		this.idleMs = options.idleMs ?? DEFAULT_IDLE_MS;
		this.sleepGapMs = options.sleepGapMs ?? DEFAULT_SLEEP_GAP_MS;
		this.clock = options.now ?? (() => Date.now());
		this.onStateChange = options.onStateChange;

		const t = this.clock();
		this.shownAtMs = t;
		this.lastActivityAt = t;
		this.lastTickAt = t;

		if (options.initiallyPaused) {
			this.paused = true;
			this.pauseReason = options.initiallyPaused;
			this.pausedAt = t;
			this.pauseCount = 1;
		} else {
			this.resumedAt = t;
		}
	}

	get isPaused(): boolean {
		return this.paused;
	}

	get reason(): PauseReason | null {
		return this.pauseReason;
	}

	// Reset przy załadowaniu asynchronicznego ćwiczenia (cloze / chunk), żeby czas sieci nie liczył się jako myślenie
	reset(initiallyPaused: PauseReason | null = null) {
		const t = this.clock();
		this.shownAtMs = t;
		this.answeredAtMs = null;
		this.activeMs = 0;
		this.pausedMs = 0;
		this.pauseCount = initiallyPaused ? 1 : 0;
		this.paused = Boolean(initiallyPaused);
		this.pauseReason = initiallyPaused;
		this.resumedAt = initiallyPaused ? null : t;
		this.pausedAt = initiallyPaused ? t : null;
		this.lastActivityAt = t;
		this.lastTickAt = t;
		this.frozen = false;
		this.snapshot = null;
		this.onStateChange?.(this.paused, this.pauseReason);
	}

	pause(reason: PauseReason) {
		if (this.frozen) return;
		if (this.paused) {
			// jeśli karta była w pauzie idle, a potem użytkownik przełączył zakładkę, podnosimy powód do hidden/blur
			if (this.pauseReason === 'idle' && reason !== 'idle') {
				this.pauseReason = reason;
				this.onStateChange?.(true, this.pauseReason);
			}
			return;
		}
		const t = this.clock();
		if (this.resumedAt !== null) {
			this.activeMs += Math.max(0, t - this.resumedAt);
		}
		this.paused = true;
		this.pauseReason = reason;
		this.resumedAt = null;
		this.pausedAt = t;
		this.pauseCount += 1;
		this.lastTickAt = t;
		this.onStateChange?.(true, this.pauseReason);
	}

	resume() {
		if (this.frozen || !this.paused) return;
		const t = this.clock();
		if (this.pausedAt !== null) {
			this.pausedMs += Math.max(0, t - this.pausedAt);
		}
		this.paused = false;
		this.pauseReason = null;
		this.pausedAt = null;
		this.resumedAt = t;
		this.lastActivityAt = t;
		this.lastTickAt = t;
		this.onStateChange?.(false, null);
	}

	activity() {
		if (this.frozen) return;
		const t = this.clock();
		this.lastActivityAt = t;
		if (this.paused && this.pauseReason === 'idle') {
			this.resume();
		}
	}

	setRecording(active: boolean) {
		this.recording = active;
		// zarówno start, jak i zakończenie nagrywania to aktywność (nie pauzuj od razu po puszczeniu mikrofonu)
		this.activity();
	}

	// Wywoływane co ~1 s: wykrywa uśpienie systemu (nagły skok czasu) i bezczynność użytkownika
	tick() {
		if (this.frozen) return;
		const t = this.clock();
		if (!this.paused) {
			const gap = t - this.lastTickAt;
			if (gap > this.sleepGapMs) {
				// system był uśpiony albo przeglądarka zamroziła kartę — dziury nie wliczamy do czasu aktywnego
				if (this.resumedAt !== null) {
					this.activeMs += Math.max(0, this.lastTickAt - this.resumedAt);
				}
				this.pausedMs += Math.max(0, t - this.lastTickAt);
				this.pauseCount += 1;
				this.resumedAt = t;
				this.lastActivityAt = t;
				this.lastTickAt = t;
				return;
			}
			this.lastTickAt = t;
			if (!this.recording && t - this.lastActivityAt >= this.idleMs) {
				this.pause('idle');
			}
		} else {
			this.lastTickAt = t;
		}
	}

	// Zamraża pomiar w chwili kliknięcia Check (późniejsze czytanie feedbacku przed Next nie zmienia timeTakenMs)
	freeze(): TimingSnapshot {
		if (this.snapshot) return this.snapshot;
		const t = this.clock();
		if (this.paused) {
			if (this.pausedAt !== null) this.pausedMs += Math.max(0, t - this.pausedAt);
		} else if (this.resumedAt !== null) {
			this.activeMs += Math.max(0, t - this.resumedAt);
		}
		this.answeredAtMs = t;
		this.frozen = true;
		this.paused = false;
		this.pauseReason = null;
		this.resumedAt = null;
		this.pausedAt = null;
		this.onStateChange?.(false, null);

		const wallTimeMs = Math.max(0, Math.round(t - this.shownAtMs));
		const timeTakenMs = Math.max(0, Math.round(this.activeMs));
		const pausedMs = Math.max(0, Math.round(this.pausedMs));
		this.snapshot = {
			shownAt: new Date(this.shownAtMs).toISOString(),
			answeredAt: new Date(this.answeredAtMs).toISOString(),
			timeTakenMs,
			wallTimeMs,
			pausedMs,
			pauseCount: this.pauseCount
		};
		return this.snapshot;
	}
}

export const initialPause = () => {
	if (typeof document === 'undefined') return null;
	if (document.hidden) return 'hidden' as const;
	if (!document.hasFocus()) return 'blur' as const;
	return null;
};

// stoper aktywnego czasu: pauza przy zmianie zakładki/okna, uśpieniu i po 30 s bezczynności
export function watchTimer(timer: ActiveTimer) {
	let lastMouseMove = 0;
	const onVis = () => (document.hidden ? timer.pause('hidden') : document.hasFocus() && timer.resume());
	const onBlur = () => timer.pause('blur');
	const onFocus = () => {
		if (!document.hidden) timer.resume();
	};
	const onActivity = () => timer.activity();
	const onMouseMove = () => {
		const now = Date.now();
		if (now - lastMouseMove < 1000) return;
		lastMouseMove = now;
		timer.activity();
	};
	const id = setInterval(() => timer.tick(), 1000);
	document.addEventListener('visibilitychange', onVis);
	window.addEventListener('blur', onBlur);
	window.addEventListener('focus', onFocus);
	window.addEventListener('keydown', onActivity, { passive: true });
	window.addEventListener('pointerdown', onActivity, { passive: true });
	window.addEventListener('touchstart', onActivity, { passive: true });
	window.addEventListener('mousemove', onMouseMove, { passive: true });
	return () => {
		clearInterval(id);
		document.removeEventListener('visibilitychange', onVis);
		window.removeEventListener('blur', onBlur);
		window.removeEventListener('focus', onFocus);
		window.removeEventListener('keydown', onActivity);
		window.removeEventListener('pointerdown', onActivity);
		window.removeEventListener('touchstart', onActivity);
		window.removeEventListener('mousemove', onMouseMove);
	};
}
