import type { Lang } from './langs';

const VOCALIZE_URL = 'https://vocalize.lexidrift.com';
const IMAGIFY_URL = 'https://imagify.lexidrift.com';

const audioCache = new Map<string, string>();

export async function speak(lang: Lang, text: string): Promise<void> {
	if (!text) return;
	const key = `${lang}:${text}`;
	let url = audioCache.get(key);
	if (!url) {
		const res = await fetch(`${VOCALIZE_URL}/speak`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ lang, text, style: 'gtts' })
		});
		if (!res.ok) throw new Error(`Audio unavailable (${res.status})`);
		url = ((await res.json()) as { location: string }).location;
		audioCache.set(key, url);
	}
	await new Audio(url).play();
}

const imageCache = new Map<string, Promise<string>>();

// obrazek to dodatek: błąd nie blokuje nauki
export function imagine(prompt: string): Promise<string> {
	let p = imageCache.get(prompt);
	if (!p) {
		p = fetch(`${IMAGIFY_URL}/imagine`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ prompt, style: 'cyberpunk magenta' })
		})
			.then((r) => r.json())
			.then((j: { success: boolean; image?: string; error?: string }) => {
				if (!j.success || !j.image) throw new Error(j.error ?? 'No image');
				return j.image;
			});
		p.catch(() => imageCache.delete(prompt));
		imageCache.set(prompt, p);
	}
	return p;
}
