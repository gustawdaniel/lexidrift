// Sztuczna historia nauki do testów: powtarzalna, z pustymi polami takimi jak w starszych odpowiedziach.
import type { Lang } from '#lib/langs.js';
import type { Answer, AnswerSource, CardRow, ErrorClass, Log } from './log';

const DAY = 86_400_000;
export function fakeLog(n: number, now = Date.now(), langs: Lang[] = ['en', 'es', 'ru', 'de']): Log {
	let seed = 7;
	const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
	const pick = <T>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)];
	const words = Array.from({ length: Math.min(80, Math.max(4, n)) }, (_, i) => ({ word: `w${i}`, lang: langs[i % langs.length], rank: i + 1 }));
	const answers = Array.from({ length: n }, (_, i): Answer => {
		const wi = Math.floor(rnd() * words.length);
		const ok = rnd() < 0.75;
		const old = i < n / 4;
		const committed = rnd() < 0.5;
		const known = rnd() < 0.8;
		const S = known ? 0.3 + rnd() * 20 : null;
		return {
			t: now - (1 - i / Math.max(1, n)) * 15 * DAY, wi, ...words[wi], mode: pick(['chunk', 'cloze', 'produce', 'recognize']), ok, ms: rnd() < 0.05 ? null : 1500 + rnd() * 20_000, med: 5000,
			hint: rnd() < 0.1 ? 1 : 0, Rc: null, R: known ? 0.4 + rnd() * 0.6 : null, committed, score: ok ? 0.8 : 0, elapsed: known ? rnd() * 10 : null, S, Sa: committed ? (S ?? 1) * (ok ? 2 : 0.4) : null, D: known ? 1 + rnd() * 9 : null,
			stateBefore: known ? 2 : 0, rating: committed ? 1 + Math.floor(rnd() * 4) : null, source: pick<AnswerSource>(['new', 'review', 'relearn', 'drill']), attempt: 1 + Math.floor(rnd() * 6), gap: rnd() < 0.2 ? null : Math.floor(rnd() * 20), len: 5,
			shownAt: null, answeredAt: null, wallMs: old ? null : 9000, pausedMs: old ? null : rnd() < 0.2 ? 4000 : 0, pauseCount: old ? null : 0,
			err: ok || old ? null : pick<ErrorClass>(['typo', 'form', 'confusion', 'other', 'blank']), cw: ok || old ? null : (wi + langs.length) % words.length
		};
	}).map((a) => (a.err === 'confusion' ? a : { ...a, cw: null }));
	const cards = words.map((w, wi): CardRow => ({ wi, ...w, S: 0.2 + rnd() * 40, D: 1 + rnd() * 9, state: 2, due: now + (rnd() * 20 - 5) * DAY, reps: 3, lapses: Math.floor(rnd() * 3), R: wi % 9 ? 0.5 + rnd() * 0.5 : null, created: now - rnd() * 15 * DAY }));
	return { generatedAt: new Date(now).toISOString(), truncated: false, answers, cards, modes: ['chunk', 'cloze', 'produce', 'recognize'], words };
}
