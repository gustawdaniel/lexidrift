import type { Lang } from './langs';
import { session } from './state/session.svelte';

const VOCALIZE_URL = 'https://vocalize.lexidrift.com';
const IMAGIFY_URL = 'https://imagify.lexidrift.com';

const audioCache = new Map<string, string>();

// adres nagrania z vocalize (cache w S3 po stronie serwera i w pamięci tutaj)
export async function audioUrl(lang: Lang, text: string): Promise<string> {
	const key = `${lang}:${text}`;
	let url = audioCache.get(key);
	if (!url) {
		const res = await fetch(`${VOCALIZE_URL}/speak`, {
			method: 'POST',
			// vocalize wymaga zalogowanego użytkownika (JWT z api.lexidrift.com)
			headers: { 'Content-Type': 'application/json', ...(session.token ? { Authorization: `Bearer ${session.token}` } : {}) },
			body: JSON.stringify({ lang, text, style: 'gtts' })
		});
		if (!res.ok) throw new Error(`Audio unavailable (${res.status})`);
		url = ((await res.json()) as { location: string }).location;
		audioCache.set(key, url);
	}
	return url;
}

export async function speak(lang: Lang, text: string): Promise<void> {
	if (!text) return;
	const url = await audioUrl(lang, text);
	const audio = new Audio(url);
	current?.pause();
	current = audio;
	await new Promise<void>((resolve, reject) => {
		audio.onended = () => resolve();
		audio.onerror = () => reject(new Error('Audio playback failed'));
		audio.play().catch(reject);
	});
}

let current: HTMLAudioElement | null = null;
let autoToken = 0;

// Automatyczne czytanie po kolei (np. słowo, potem zdanie). Nowe wywołanie przerywa poprzednie.
// Błędy ignorujemy — dźwięk to dodatek, a przeglądarka może zablokować autoodtwarzanie.
export async function autoSpeak(parts: { lang: Lang; text: string | undefined }[]): Promise<void> {
	const token = ++autoToken;
	const said = new Set<string>();
	for (const part of parts) {
		if (token !== autoToken) return;
		if (!part.text) continue;
		// tego samego tekstu nie czytamy dwa razy z rzędu na jednej karcie (np. zwrot równy słowu)
		const key = `${part.lang}:${part.text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()}`;
		if (said.has(key)) continue;
		said.add(key);
		try {
			await speak(part.lang, part.text);
		} catch {
			return;
		}
	}
}

export function stopSpeaking() {
	autoToken++;
	current?.pause();
}

const imageCache = new Map<string, Promise<string>>();

// obrazek to dodatek: błąd nie blokuje nauki
export function imagine(prompt: string): Promise<string> {
	let p = imageCache.get(prompt);
	if (!p) {
		p = fetch(`${IMAGIFY_URL}/imagine`, {
			method: 'POST',
			// imagify wymaga zalogowanego użytkownika (JWT z api.lexidrift.com) — generowanie kosztuje
			headers: { 'Content-Type': 'application/json', ...(session.token ? { Authorization: `Bearer ${session.token}` } : {}) },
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
