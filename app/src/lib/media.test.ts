import { expect, it, vi } from 'vitest';

const played: string[] = [];
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
	const { lang, text } = JSON.parse(init.body) as { lang: string; text: string };
	return new Response(JSON.stringify({ location: `${lang}:${text}` }));
});
vi.stubGlobal(
	'Audio',
	class {
		onended?: () => void;
		constructor(private url: string) {}
		pause() {}
		async play() {
			played.push(this.url);
			queueMicrotask(() => this.onended?.());
		}
	}
);
const { autoSpeak } = await import('./media');

it('never reads the same text twice on one card, but keeps the same spelling in another language', async () => {
	await autoSpeak([
		{ lang: 'en', text: 'run' },
		{ lang: 'en', text: 'I run every day.' },
		{ lang: 'en', text: 'I run every day' },
		{ lang: 'de', text: 'run' },
		{ lang: 'en', text: undefined }
	]);
	expect(played).toEqual(['en:run', 'en:I run every day.', 'de:run']);
});
