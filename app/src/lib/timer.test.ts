import { describe, expect, it } from 'vitest';
import { ActiveTimer } from './timer';

describe('ActiveTimer', () => {
	it('measures continuous active time and preserves shownAt/answeredAt', () => {
		let now = 1_700_000_000_000;
		const timer = new ActiveTimer({ now: () => now });
		now += 6_500;
		const snap = timer.freeze();
		expect(snap.timeTakenMs).toBe(6_500);
		expect(snap.wallTimeMs).toBe(6_500);
		expect(snap.pausedMs).toBe(0);
		expect(snap.pauseCount).toBe(0);
		expect(snap.shownAt).toBe(new Date(1_700_000_000_000).toISOString());
		expect(snap.answeredAt).toBe(new Date(1_700_000_006_500).toISOString());
		// późniejsze czytanie feedbacku nie zmienia zamrożonego pomiaru
		now += 15_000;
		expect(timer.freeze()).toEqual(snap);
	});

	it('pauses on hidden/blur and excludes away duration from timeTakenMs', () => {
		let now = 1_000_000;
		const timer = new ActiveTimer({ now: () => now });
		now += 4_000;
		timer.pause('hidden');
		now += 120_000; // 2 minuty na innej zakładce
		timer.resume();
		now += 3_000;
		const snap = timer.freeze();
		expect(snap.timeTakenMs).toBe(7_000);
		expect(snap.pausedMs).toBe(120_000);
		expect(snap.wallTimeMs).toBe(127_000);
		expect(snap.pauseCount).toBe(1);
	});

	it('detects OS sleep / frozen tab jumps via tick() without losing time conservation', () => {
		let now = 1_000_000;
		const timer = new ActiveTimer({ now: () => now });
		now += 1_000;
		timer.tick();
		now += 1_000;
		timer.tick();
		// laptop uśpiony na 10 minut
		now += 600_000;
		timer.tick();
		now += 2_000;
		const snap = timer.freeze();
		expect(snap.timeTakenMs).toBe(4_000);
		expect(snap.pausedMs).toBe(600_000);
		expect(snap.wallTimeMs).toBe(604_000);
		expect(snap.pauseCount).toBe(1);
	});

	it('pauses after idle timeout and resumes on user activity, unless mic is recording', () => {
		let now = 1_000_000;
		const timer = new ActiveTimer({ now: () => now, idleMs: 30_000 });
		// nagrywanie głosu blokuje pauzę idle
		timer.setRecording(true);
		for (let i = 0; i < 35; i++) {
			now += 1_000;
			timer.tick();
		}
		expect(timer.isPaused).toBe(false);
		timer.setRecording(false);

		// 30 s bezczynności po zakończeniu nagrywania → pauza idle
		for (let i = 0; i < 30; i++) {
			now += 1_000;
			timer.tick();
		}
		expect(timer.isPaused).toBe(true);
		expect(timer.reason).toBe('idle');

		// 50 s przerwy, potem użytkownik pisze i odpowiada po 5 s
		now += 50_000;
		timer.activity();
		expect(timer.isPaused).toBe(false);
		now += 5_000;

		const snap = timer.freeze();
		expect(snap.timeTakenMs).toBe(70_000);
		expect(snap.pausedMs).toBe(50_000);
		expect(snap.wallTimeMs).toBe(120_000);
		expect(snap.pauseCount).toBe(1);
	});

	it('starts paused when opened in a hidden tab and resets cleanly after async exercise load', () => {
		let now = 2_000_000;
		const timer = new ActiveTimer({ now: () => now, initiallyPaused: 'hidden' });
		now += 10_000;
		timer.reset(null);
		now += 3_500;
		const snap = timer.freeze();
		expect(snap.timeTakenMs).toBe(3_500);
		expect(snap.wallTimeMs).toBe(3_500);
		expect(snap.pausedMs).toBe(0);
		expect(snap.pauseCount).toBe(0);
	});
});
