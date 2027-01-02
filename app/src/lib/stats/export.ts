import type { Log } from './log';

const COLS = ['time', 'lang', 'word', 'rank', 'mode', 'source', 'correct', 'ms', 'median_ms', 'hint', 'R_before', 'committed', 'score', 'rating', 'elapsed_days', 'S_before', 'S_after', 'D_before', 'D_after', 'attempt', 'gap_cards', 'answer_len'];

// Każda odpowiedź jako wiersz — do pandas, R albo arkusza
export function toCsv(log: Log): string {
	const esc = (v: unknown) => (v === null || v === undefined ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
	const lines = log.answers.map((a) =>
		[new Date(a.t).toISOString(), a.lang, a.word, a.rank, a.mode, a.source, a.ok ? 1 : 0, a.ms, a.med, a.hint, a.R, a.committed ? 1 : 0, a.score, a.rating, a.elapsed, a.S, a.Sa, a.D, a.Da, a.attempt, a.gap, a.len].map(esc).join(',')
	);
	return [COLS.join(','), ...lines].join('\n');
}

export function exportLog(log: Log, format: 'json' | 'csv') {
	const blob = format === 'json' ? new Blob([JSON.stringify(log)], { type: 'application/json' }) : new Blob([toCsv(log)], { type: 'text/csv' });
	const a = document.createElement('a');
	a.href = URL.createObjectURL(blob);
	a.download = `lexidrift-answers-${log.generatedAt.slice(0, 10)}.${format}`;
	a.click();
	setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
