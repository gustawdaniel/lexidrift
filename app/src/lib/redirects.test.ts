import { expect, it } from 'vitest';
import { movedTo } from './redirects';

it('old addresses keep working, with their parameters', () => {
	const to = (path: string) => movedTo(new URL(path, 'https://app.lexidrift.com'));
	expect(to('/stats/word?lang=es&w=por')).toBe('/words/word?lang=es&w=por');
	expect(to('/grammar/?topic=su-sus')).toBe('/settings/ai');
	expect(to('/songs/')).toBe('/listen/songs');
	for (const path of ['/', '/stats', '/stats/time', '/words', '/settings']) expect(to(path)).toBeNull();
	// żaden cel nie jest starym adresem (pętla przekierowań)
	for (const path of ['/songs', '/stats/tutor', '/stats/map', '/stats/words', '/stats/word', '/stats/vocabulary', '/stats/science', '/stats/calibration']) expect(to(to(path)!)).toBeNull();
});
