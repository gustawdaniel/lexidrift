import { dayKey, groupBy, median, pc, type Answer, type Log, type MemoryChange } from './log';
import { choiceText } from './choices';
import { minutesOf } from './summary';

export type View = 'schedule' | 'active' | 'passive';
export const labels = { blank: 'Blank', typo: 'Spelling', form: 'Form', confusion: 'Mix-up', meaning: 'Meaning', other: 'Other', unknown: 'Unclassified' };
const kinds = Object.keys(labels) as (keyof typeof labels)[];
const mistakes = (rows: Answer[]) => rows.filter(a => !a.ok).map(a => a.err ?? 'unknown');
const mean = (xs: number[]) => xs.length ? xs.reduce((sum, n) => sum + n, 0) / xs.length : null;
const accuracy = (rows: Answer[]) => mean(rows.map(a => Number(a.ok)));
const diff = (from: number | null, to: number | null) => from === null || to === null ? null : to - from;
export const number = (v: number | null) => v === null ? '—' : v !== 0 && Math.abs(v) < 0.001 ? v.toExponential(1) : String(+v.toFixed(3));
export const delta = (v: number | null) => (v !== null && v > 0 ? '+' : '') + number(v);

export function distribution(changes: (number | null)[]) {
	const known = changes.filter((n): n is number => n !== null);
	return [-1, 0, 1].map(sign => {
		const values = known.filter(n => Math.sign(n) === sign);
		return { sign, count: values.length, share: known.length ? values.length / known.length : null, median: median(values) };
	});
}

export interface Step { t: number | null; s: number; d: number; ok: boolean | null } // t = null: stan sprzed tego dnia

// Kolejne położenia słowa na planszy stabilność–trudność w ciągu dnia
function pathOf(updates: Answer[], skill: 'active' | 'passive' | null, [s, , d]: MemoryChange): Step[] {
	const path: Step[] = s !== null && d !== null ? [{ t: null, s, d, ok: null }] : [];
	for (const a of updates) {
		const [sa, da] = skill ? [a.skillChanges?.[skill][1], a.skillChanges?.[skill][3]] : [a.Sa, a.Da];
		if (sa == null || da == null) continue;
		const last = path.at(-1);
		if (last && last.s === sa && last.d === da) continue;
		path.push({ t: a.t, s: sa, d: da, ok: a.ok });
	}
	return path;
}

export function daily(log: Log, date: string, languages: string[], view: View = 'schedule') {
	const selected = new Set(languages);
	const choices = (log.choices ?? []).filter(c => selected.has(c.lang) && dayKey(Date.parse(c.answeredAt)) === date);
	const days = groupBy(log.answers.filter(a => selected.has(a.lang)), a => dayKey(a.t));
	const rows = days.get(date) ?? [];
	const partial = log.truncated ? dayKey(log.answers[0]?.t) : '';
	const previous = [...days].filter(([key]) => key < date && key !== partial).map(([key, answers]) => ({
		date: key, accuracy: accuracy(answers)!, count: answers.length, errors: mistakes(answers)
	}));
	const errors = mistakes(rows);
	const breakdown = kinds.map(k => ({
		label: labels[k], count: errors.filter(e => e === k).length,
		avg: mean(previous.map(d => d.errors.filter(e => e === k).length / d.count))
	}));
	const cards = new Map(log.cards.map(c => [c.wi, c]));
	// Zanim zapisywaliśmy Da, najbliższy kolejny pomiar przed odpowiedzią stanowił stan po poprzedniej.
	const next = new Map<number, Answer>();
	for (const [key, answers] of days) if (key > date)
		for (const a of answers) if (!next.has(a.wi)) next.set(a.wi, a);
	const words = [...groupBy(rows, a => a.wi)].map(([wi, attempts]) => {
		const {word, lang} = attempts[0];
		const updates = attempts.filter(a => a.committed);
		const first = updates[0], last = updates.at(-1);
		let change: MemoryChange = [null, null, null, null];
		let inferred = false;
		let status = 'Practice';
		let skill: 'active' | 'passive' | null = null;
		let path: Step[] = [];
		if (first && last) {
			// Domyślnie ta pamięć, o którą było pytanie. Termin karty przeskakuje między dwiema pamięciami: dobra odpowiedź wyglądała wtedy jak spadek.
			skill = view !== 'schedule' ? view : updates.every(a => a.skillChanges) ? (last.mode === 'recognize' ? 'passive' : 'active') : null;
			if (skill === null) {
				const following = next.get(wi);
				const snapshot = following ?? cards.get(wi);
				const fallback = snapshot && last.Sa !== null && snapshot.S === last.Sa ? snapshot.D : null;
				inferred = last.Da == null && fallback !== null;
				change = [first.S, last.Sa, first.D, last.Da ?? fallback];
				status = first.stateBefore === 0 || first.S === null ? 'New' : 'Review';
			} else if (first.skillChanges && last.skillChanges) {
				const before = first.skillChanges[skill], after = last.skillChanges[skill];
				change = [before[0], after[1], before[2], after[3]];
				status = after[1] === null ? 'No state' : before[0] === null ? first.stateBefore === 0 ? 'New' : 'First state' : 'Review';
			} else status = 'No snapshot';
			path = pathOf(updates, skill, change);
		}
		const [s, sa, d, da] = change;
		const comparable = status === 'Review';
		return { wi, word, lang, status, skill, path, recall: first?.R ?? null, firstOk: first?.ok ?? null, inferred, s, sa, d, da, ds: comparable ? diff(s,sa) : null, dd: comparable ? diff(d,da) : null,
			attempts: attempts.length, errors: mistakes(attempts).map(k => labels[k]),
			modes: [...new Set(attempts.map(a => a.mode))] };
	});
	return { date, languages, view, words, choices, count: rows.length, correct: rows.length - errors.length, accuracy: accuracy(rows),
		minutes: minutesOf(rows), prior: previous.length, average: mean(previous.map(d => d.accuracy)),
		avgCount: mean(previous.map(d => d.count)), trend: previous.slice(-7), breakdown,
		newWords: words.filter(w => w.status === 'New').length, practice: words.filter(w => w.status === 'Practice').length,
		updates: rows.filter(a => a.committed).length, hasSkills: rows.some(a => a.skillChanges),
		replayed: !!log.skillsSavedFrom && rows.some(a => a.committed && a.t < log.skillsSavedFrom!), mixed: words.some(w => w.skill === null && w.status === 'Review'),
		partial: !!partial && date <= partial, inferred: words.filter(w => w.inferred).length,
		stability: distribution(words.map(w => w.ds)), difficulty: distribution(words.map(w => w.dd)) };
}
export type Day = ReturnType<typeof daily>;

export function dayText(day: Day) {
	return [
		'Omów po polsku mój dzień nauki. Porównaj wyniki z moją średnią. Oddziel obserwacje od hipotez. Które słowa i rodzaje błędów warto przećwiczyć? Zaproponuj jedno pytanie na początek.',
		`LexiDrift · ${day.date} · ${day.languages.join(', ')} · FSRS: ${day.view}`,
		...(day.partial ? ['Incomplete history'] : []),
		`${day.correct}/${day.count} correct (${pc(day.accuracy,1)}), ${day.words.length} words, ${day.updates} scheduled updates, ${day.minutes.toFixed(1)} min.`,
		`Mean of ${day.prior} earlier study days: ${pc(day.average,1)} correct, ${number(day.avgCount)} answers per day.`,
		...day.trend.map(t => `${t.date}: ${pc(t.accuracy,1)} of ${t.count}`),
		'Errors: count and average rate per answer on earlier study days',
		...day.breakdown.map(b => `${b.label}: ${b.count}, prior ${pc(b.avg,1)}`),
		'Net change per comparable word. S in days, D in points. Lower D = easier. * = inferred D. — = unavailable.',
		...(day.mixed ? ['Scheduled card values may switch between active and passive memory.'] : ['Each word is compared within one memory: active (use) or passive (understand).']),
		...(day.replayed ? ['Memory values for this date are recalculated from the answer history.'] : []),
		...(['stability','difficulty'] as const).map(key => key + ': ' + day[key].map(b =>
			`${['down','flat','up'][b.sign+1]} ${b.count} (${pc(b.share,1)}), median Δ ${delta(b.median)}`).join(' | ')),
		...day.words.map(w => `${w.lang} ${w.word} · ${w.status}${w.skill ? ' · ' + w.skill : ''} · S ${number(w.s)} → ${number(w.sa)} (${delta(w.ds)}) · D ${number(w.d)} → ${number(w.da)}${w.inferred ? '*' : ''} (${delta(w.dd)}) · ${w.attempts} attempts · ${w.modes.join(', ')} · ${w.errors.join(', ') || 'OK'}`),
		...(day.choices.length ? [choiceText(day.choices)] : [])
	].join('\n');
}
