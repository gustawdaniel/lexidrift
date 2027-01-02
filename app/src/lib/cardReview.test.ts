import { expect, it } from 'vitest';
import { cardReview } from './cardReview';

const card: Parameters<typeof cardReview>[0] = {
	language: 'de', answerLanguage: 'de', replyLanguage: 'pl', task: 'say it in',
	prompt: 'will, becomes — Used to indicate future actions or states. Used to show transformation or change. (as in: She will go to the store tomorrow.)',
	answer: 'werden', expected: 'wird', word: 'wird', alternatives: [], hints: [],
	verdict: { correct: false, grammatical: false, sameMeaning: false, targetHit: false, feedback: "'she' needs 'wird'.", correctForm: 'wird', by: 'ai' },
	details: ['Sie wird morgen zum Laden gehen.', undefined]
};

it('separates the actual question and learner answer from the app judgement', () => {
	const text = cardReview(card);
	expect(text).toContain('po polsku');
	expect(text).toContain(card.prompt);
	expect(text.slice(0, text.indexOf('My answer'))).not.toContain('wird');
	expect(text).toContain('My answer — werden');
	expect(text).toContain('Expected — wird');
	expect(text).toContain('Grammar ✗ · Meaning ✗ · Target word ✗');
	expect(text).toContain(card.verdict.feedback);
	expect(text).toContain(card.details[0]);
	expect(text).not.toContain('undefined');
});

it('includes the gap, translation and alternate answers in order, without inventing grades', () => {
	const text = cardReview({ ...card, task: 'complete the phrase', prompt: 'Ruf mich ___ an.', translation: 'Call me.',
		alternatives: [{ answer: 'bitte', feedback: 'More polite' }], answer: 'mal', word: 'mal', expected: 'mal',
		verdict: { correct: true, by: 'exact', correctForm: 'mal', feedback: '' }, details: [] });
	expect(text).toContain('Ruf mich ___ an.\nCall me.');
	expect(text).toMatch(/bitte.*More polite\nMy answer — mal/);
	expect(text).not.toContain('Grammar ✗');
});
