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

// klasy Tailwind z kolorem języka (zdefiniowane w app.css jako --color-l-*)
export const LANG_TEXT: Record<Lang, string> = {
	en: 'text-l-en',
	de: 'text-l-de',
	es: 'text-l-es',
	pl: 'text-l-pl',
	ru: 'text-l-ru'
};
export const LANG_BORDER: Record<Lang, string> = {
	en: 'border-l-en',
	de: 'border-l-de',
	es: 'border-l-es',
	pl: 'border-l-pl',
	ru: 'border-l-ru'
};

// Link do wyrenderowanej podstrony definicji słowa na landingu (lexidrift.com)
export const wordUrl = (lang: Lang | string, word: string) =>
	`https://lexidrift.com/${lang}/word/${encodeURIComponent(word.toLocaleLowerCase())}/`;

// Widok jednego słowa w statystykach (historia nauki, krzywa pamięci, pomyłki)
export const statsWordUrl = (lang: Lang | string, word: string) => `/stats/word?lang=${encodeURIComponent(lang)}&w=${encodeURIComponent(word)}`;
