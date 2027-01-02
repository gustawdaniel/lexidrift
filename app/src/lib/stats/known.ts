import type { Lang } from '#lib/langs.js';

// Odpowiedź /v2/stats/known (api/src/v2/knowledge.ts): liczby słów to suma szans, że słowo znasz
export interface Count {
	mean: number;
	lo: number;
	hi: number;
}
export type KnownWord = [rank: number, understand: number, use: number, tested: number]; // tested: 0 nic, 1 znaczenie, 2 także użycie
export interface KnownBand {
	from: number;
	to: number;
	total: number;
	passive: Count;
	active: Count;
	sure: { passive: number; active: number }; // tyle z sumy pochodzi ze sprawdzonych słów
	tested: { meaning: number; use: number };
}
export interface KnownLang {
	lang: Lang;
	total: number;
	passive: Count;
	active: Count;
	checks: { meaning: number; use: number };
	bands: KnownBand[];
	words: KnownWord[];
}

// Kawałki paska: umiesz użyć, potem tylko rozumiesz, każdy podzielony na sprawdzone i oszacowane. Razem dają liczbę rozumianych słów.
export function partsOf(b: KnownBand): { skill: 'use' | 'understand'; sure: boolean; words: number }[] {
	const only = Math.max(0, b.passive.mean - b.active.mean);
	const use = Math.min(b.sure.active, b.active.mean);
	const understand = Math.min(only, Math.max(0, b.sure.passive - b.sure.active));
	return [
		{ skill: 'use', sure: true, words: use },
		{ skill: 'use', sure: false, words: b.active.mean - use },
		{ skill: 'understand', sure: true, words: understand },
		{ skill: 'understand', sure: false, words: only - understand }
	];
}

const pale = (color: string) => `color-mix(in srgb, ${color} 40%, var(--viz-mid))`;

// Kolor i opis kwadracika: co najpewniej umiesz z tym słowem. Blady = nikt tego słowa nie sprawdził.
export function knowledgeOf([, understand, use, tested]: KnownWord): { color: string; text: string } {
	const chance = `understand ${Math.round(understand * 100)}%, use ${Math.round(use * 100)}%${tested ? '' : ' (estimated)'}`;
	const base = use >= 0.5 ? 'var(--stage-mature)' : understand >= 0.5 ? 'var(--stage-young)' : null;
	if (!base) return { color: 'var(--viz-mid)', text: chance };
	return { color: tested ? base : pale(base), text: chance };
}
