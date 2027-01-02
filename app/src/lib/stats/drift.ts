import type { Lang } from '#lib/langs.js';
import { groupBy, type Answer } from './log';

// Suma (dobrze bez podpowiedzi − prognoza po kalibracji) per język. Kalibracja przewiduje dobrą odpowiedź bez podpowiedzi,
// więc odpowiedź z podpowiedzią liczy się tu jako nieudana. Dobra kalibracja błądzi wokół zera.
export function calibratedDrift(rows: Answer[]): { lang: Lang; points: { x: number; y: number; note: string }[] }[] {
	const known = rows.filter((a) => a.committed && a.Rc !== null);
	return [...groupBy(known, (a) => a.lang)].map(([lang, list]) => {
		let recalled = 0;
		let expected = 0;
		const all = list.map((a, i) => {
			recalled += Number(a.ok && !a.hint);
			expected += a.Rc!;
			return { x: a.t, y: recalled - expected, note: `after ${i + 1} reviews: ${recalled} recalled vs ${expected.toFixed(1)} expected` };
		});
		const step = Math.max(1, Math.floor(all.length / 300));
		return { lang, points: all.filter((_, i) => i % step === 0 || i === all.length - 1) };
	});
}
