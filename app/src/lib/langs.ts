export type Lang = 'en' | 'de' | 'es' | 'pl' | 'ru';
export const LANGS: Lang[] = ['es', 'en', 'ru', 'de', 'pl'];

export const LANG_NAME: Record<Lang, string> = {
	en: 'English',
	de: 'Deutsch',
	es: 'Español',
	pl: 'Polski',
	ru: 'Русский'
};

export const LANG_FLAG: Record<Lang, string> = { en: '🇬🇧', de: '🇩🇪', es: '🇪🇸', pl: '🇵🇱', ru: '🇷🇺' };

// Link do wyrenderowanej podstrony definicji słowa na landingu (lexidrift.com)
export const wordUrl = (lang: Lang | string, word: string) =>
	`https://lexidrift.com/${lang}/word/${encodeURIComponent(word.toLocaleLowerCase())}/`;

// Widok jednego słowa w statystykach (historia nauki, krzywa pamięci, pomyłki)
export const statsWordUrl = (lang: Lang | string, word: string) => `/words/word?lang=${encodeURIComponent(lang)}&w=${encodeURIComponent(word)}`;
