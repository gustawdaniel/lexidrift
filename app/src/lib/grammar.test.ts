import { expect, it } from 'vitest';
import { possessiveLesson } from './grammar';

it('distinguishes subject, object and number mistakes on the same word', () => {
	const lesson = (answer: string) => possessiveLesson('es', 'sus', 'en', answer, 'his/her/its, your, their')?.topic;
	expect(lesson(' They ')).toBe('subject-owner');
	expect(lesson('us')).toBe('sus-nos');
	expect(lesson('their')).toBeUndefined();
	expect(lesson('unknown')).toBeUndefined();
	expect(possessiveLesson('es', 'su', 'es', 'su', 'sus')?.topic).toBe('su-sus');
	expect(possessiveLesson('de', 'sus', 'en', 'they', 'their')).toBeUndefined();
});
