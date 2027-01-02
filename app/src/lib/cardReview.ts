import { LANG_NAME, type Lang } from './langs';
import type { Verdict } from './state/api';

interface CardReview {
	language: Lang;
	answerLanguage: Lang;
	replyLanguage: Lang;
	task: string;
	prompt: string;
	translation?: string;
	hints: string[];
	alternatives: { answer: string; feedback: string }[];
	answer: string;
	verdict: Verdict;
	expected: string;
	word: string;
	details: (string | undefined)[];
}

// Rozdzielamy pytanie od rozwiązania. Do schowka nie trafiają identyfikatory ani prywatna notatka.
export function cardReview(c: CardReview): string {
	const v = c.verdict;
	const instructions = c.replyLanguage === 'pl'
		? 'Oceń tę kartę LexiDrift po polsku. Najpierw rozwiąż zadanie na podstawie samego pytania. Czy polecenie i kontekst były jednoznaczne? Czy moja odpowiedź i ocena aplikacji są poprawne? Uwzględnij inne dopuszczalne odpowiedzi. Jeśli popełniłem błąd, wyjaśnij, na czym polegał i jak go uniknąć. Pokaż kontrast na prostych przykładach, a potem przećwicz ze mną tę trudność po jednym pytaniu, bez podawania rozwiązania z góry.'
		: `Review this LexiDrift card in ${LANG_NAME[c.replyLanguage]}. Solve it from the question alone first. Was it clear and unambiguous? Evaluate my answer and the app’s judgement independently. Include valid alternatives. Explain any mistake and how to avoid it with simple contrasting examples. Then give me one practice question at a time and wait for my answer.`;
	const checks = [
		['Grammar', v.grammatical], ['Meaning', v.sameMeaning], ['Target word', v.targetHit]
	].flatMap(([name, ok]) => typeof ok === 'boolean' ? [`${name} ${ok ? '✓' : '✗'}`] : []);
	return [
		instructions,
		'',
		`LexiDrift · ${LANG_NAME[c.language]} · ${c.task} · Answer in ${LANG_NAME[c.answerLanguage]}`,
		c.prompt,
		c.translation,
		...c.hints,
		'',
		...c.alternatives.map(a => `My earlier answer (also accepted, unscored) — ${a.answer}${a.feedback ? ' · ' + a.feedback : ''}`),
		`My answer — ${c.answer.trim() ? c.answer : '(blank)'}`,
		'',
		`LexiDrift — ${v.exerciseBroken ? 'Broken exercise, unscored' : v.correct ? 'Correct' : 'Not quite'}`,
		`Expected — ${c.expected}`,
		v.correctForm && v.correctForm !== c.expected ? `Suggested correction — ${v.correctForm}` : undefined,
		checks.length ? checks.join(' · ') : undefined,
		v.feedback || undefined,
		v.by === 'fallback' ? 'Checked without AI' : undefined,
		'',
		`Card after answering — ${c.word}`,
		...new Set(c.details.filter(Boolean))
	].filter(line => line !== undefined).join('\n');
}
