import { groupBy, median, secs, type Choice } from './log';

export const ruleLabels = {initial:'Shown from start',hidden:'Hidden',opened:'Opened manually','after-error':'Shown after error'};

export function choiceSummary(rows: Choice[]) {
	const attempts = rows.filter(c => c.correct !== null);
	const correct = attempts.filter(c => c.correct).length;
	const assisted = attempts.filter(c => c.rule !== 'hidden').length;
	return { correct, count: attempts.length, assisted, skipped: rows.length - attempts.length,
		ms: attempts.reduce((a,c) => a + c.timeTakenMs,0),
		median: median(attempts.map(c => c.timeTakenMs)) };
}

export function runs(rows: Choice[]) {
	return [...groupBy(rows,c => c.runId).values()].map(group => group.sort((a,b) => a.index-b.index));
}

export function choiceText(rows: Choice[]) {
	const s = choiceSummary(rows);
	return [
		`Mix-ups · two options · ${s.correct}/${s.count} correct · ${s.assisted} with rule visible · ${s.skipped} skipped · median ${secs(s.median)}. Separate from FSRS reviews.`,
		...runs(rows).flatMap(group => [
			`${group[0].lang} · ${group[0].words.join(' / ')} · test ${group[0].step+1} · ${group[0].ruleText}`,
			...group.map(c => `${c.index+1}/${c.total} · ${c.shownAt} → ${c.answeredAt} · ${c.prompt} · ${c.translation} · picked ${c.answer ?? '—'}, expected ${c.expected} · ${c.correct === null ? 'skipped' : c.correct ? 'correct' : 'wrong'} · ${c.timeTakenMs} ms active, ${c.pausedMs} ms paused (${c.pauseCount} pauses) · rule: ${ruleLabels[c.rule]}`)
		])
	].join('\n');
}
