import { expect, it } from 'vitest';
import { studied } from './studyTime';

it('counts reading and thinking, not a tab left open or a sleeping computer', () => {
	const at = { now: 100_000, last: 95_000, input: 90_000, visible: true, playing: false };
	expect(studied(at)).toBe(5_000);
	expect(studied({ ...at, input: 30_000 })).toBe(0); // minuta bez ruchu
	expect(studied({ ...at, visible: false })).toBe(0);
	expect(studied({ ...at, visible: false, playing: true, input: 0 })).toBe(5_000); // słuchanie przy wygaszonym ekranie
	expect(studied({ ...at, last: -9_000_000 })).toBe(65_000); // po uśpieniu najwyżej minuta
});
