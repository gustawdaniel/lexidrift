import { api } from './state/api';
import type { Lang } from './langs';

// Odpowiedź głosem: wbudowane rozpoznawanie mowy przeglądarki (Chrome, Safari, Edge),
// a gdy go nie ma — nagranie i transkrypcja w API (OpenAI).

const LOCALE: Record<Lang, string> = { en: 'en-US', de: 'de-DE', es: 'es-ES', pl: 'pl-PL', ru: 'ru-RU' };

interface RecognitionLike {
	lang: string;
	interimResults: boolean;
	maxAlternatives: number;
	continuous: boolean;
	start(): void;
	stop(): void;
	abort(): void;
	onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
	onerror: ((e: { error: string }) => void) | null;
	onend: (() => void) | null;
}

function recognitionCtor(): (new () => RecognitionLike) | null {
	const w = window as unknown as { SpeechRecognition?: new () => RecognitionLike; webkitSpeechRecognition?: new () => RecognitionLike };
	return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function speechSupported(): boolean {
	return typeof window !== 'undefined' && (Boolean(recognitionCtor()) || typeof MediaRecorder !== 'undefined');
}

export interface Listening {
	// kończy nasłuch i zwraca tekst (dla przeglądarki: kończy się też sam po ciszy)
	stop(): void;
	result: Promise<string>;
}

export function listen(lang: Lang): Listening {
	const Ctor = recognitionCtor();
	if (Ctor) return listenBrowser(Ctor, lang);
	return listenRecorder(lang);
}

function listenBrowser(Ctor: new () => RecognitionLike, lang: Lang): Listening {
	const rec = new Ctor();
	rec.lang = LOCALE[lang];
	rec.interimResults = false;
	rec.maxAlternatives = 1;
	rec.continuous = false;
	let text = '';
	const result = new Promise<string>((resolve, reject) => {
		rec.onresult = (e) => {
			text = Array.from(e.results)
				.map((r) => r[0]?.transcript ?? '')
				.join(' ')
				.trim();
		};
		rec.onerror = (e) => (e.error === 'no-speech' || e.error === 'aborted' ? resolve('') : reject(new Error(`Speech recognition: ${e.error}`)));
		rec.onend = () => resolve(text);
	});
	rec.start();
	return { stop: () => rec.stop(), result };
}

function listenRecorder(lang: Lang): Listening {
	let recorder: MediaRecorder | null = null;
	let stopRequested = false;
	const result = (async () => {
		const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
		recorder = new MediaRecorder(stream);
		const chunks: Blob[] = [];
		recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
		const stopped = new Promise<void>((r) => recorder!.addEventListener('stop', () => r()));
		recorder.start();
		// bez ręcznego zatrzymania kończymy po 6 s
		const auto = setTimeout(() => recorder?.state === 'recording' && recorder.stop(), 6000);
		if (stopRequested) recorder.stop();
		await stopped;
		clearTimeout(auto);
		stream.getTracks().forEach((t) => t.stop());
		const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
		const audio = await blobToBase64(blob);
		const { text } = await api<{ text: string }>('/v2/transcribe', { method: 'POST', body: { audio, mime: blob.type, lang } });
		return text;
	})();
	return {
		stop: () => {
			stopRequested = true;
			if (recorder?.state === 'recording') recorder.stop();
		},
		result
	};
}

function blobToBase64(blob: Blob): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
		reader.onerror = () => reject(reader.error);
		reader.readAsDataURL(blob);
	});
}
