// Dobieramy ćwiczenie do pomylonej funkcji. Sama obecność „sus” nie świadczy o błędzie liczby.
export function possessiveLesson(lang: string, word: string, answerLang: string, answer: string, expected: string) {
	if (lang !== 'es') return;
	const given = answer.trim().toLowerCase();
	const target = (answerLang === 'es' ? expected : word).trim().toLowerCase();
	if (target !== 'su' && target !== 'sus') return;
	if (/^(they|he|she|ellos|ellas|él|ella|oni|one|on|ona)$/.test(given))
		return { topic: 'subject-owner', label: 'They or their? · ellos / ellas vs. su / sus' };
	if (/^(us|our|ours|we|nos|nas|nam)$/.test(given))
		return { topic: 'sus-nos', label: 'Their or us? · sus vs. nos' };
	if (answerLang === 'es' && (given === 'su' || given === 'sus') && given !== target)
		return { topic: 'su-sus', label: 'Practice su vs. sus' };
}
