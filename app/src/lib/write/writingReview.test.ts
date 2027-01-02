import { expect, it } from 'vitest';
import { writingReview } from './writingReview';

it('keeps the original, correction and target judgement separate', () => {
	const text = writingReview({
		id: 'private-id', lang: 'es', topic: 'Write a short phrase', createdAt: '', activeMs: 0, words: 6,
		text: 'Te puede va a la fiesta.',
		assessment: {
			corrected: 'Te puede ir a la fiesta.',
			errors: [{ quote: 'va', fix: 'ir', kind: 'form', why: 'Use an infinitive.' }],
			targets: [{ word: 'puede', used: 'puede', problem: null }], missing: []
		}
	}, 'pl', ['can']);
	for (const part of ['po polsku', 'Write a short phrase', 'Meaning — can', 'Te puede va a la fiesta.',
		'Te puede ir a la fiesta.', 'va → ir · Wrong form. Use an infinitive.', 'Target — puede · used puede'])
		expect(text).toContain(part);
	expect(text).not.toContain('private-id');
});
