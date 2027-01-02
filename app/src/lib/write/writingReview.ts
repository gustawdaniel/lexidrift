import { LANG_NAME, type Lang } from '../langs';
import type { Writing } from '../state/api';

export const KIND = { word: 'Wrong word', form: 'Wrong form', order: 'Word order', missing: 'Missing or extra word', spelling: 'Spelling' };

export function writingReview(w: Writing, reply: Lang, meanings: string[] = []) {
	const a = w.assessment;
	return [
		reply === 'pl'
			? 'Oceń po polsku polecenie i cały mój tekst. Niezależnie sprawdź też poprawkę i uzasadnienie LexiDrift. Wskaż przeoczone błędy. Jeśli sens jest niejasny, zapytaj, co chciałem powiedzieć. Wyjaśnij różnice między formami na prostych przykładach. Potem przećwicz ze mną tę trudność po jednym pytaniu i poczekaj na moją odpowiedź.'
			: `In ${LANG_NAME[reply]}, review the task and my entire text. Independently check the LexiDrift correction and explanation for errors and omissions. Ask what I meant if unclear. Contrast the forms with simple examples. Then give me one practice question at a time and wait for my answer.`,
		'',
		`LexiDrift · Writing · ${LANG_NAME[w.lang]}`,
		w.topic,
		...meanings.map(m => `Meaning — ${m}`),
		'',
		`My text — ${w.text}`,
		`LexiDrift correction — ${a.corrected}`,
		...a.errors.map(e => `${e.quote || '(insert)'} → ${e.fix || '(omit)'} · ${KIND[e.kind]}. ${e.why}`),
		...a.targets.map(t => `Target — ${t.word} · ${t.used ? 'used ' + t.used : 'not used'}${t.problem ? ' · wrong ' + t.problem : ''}`),
		...a.missing.map(m => `Missing word — ${m.said} → ${m.word}`)
	].join('\n');
}
