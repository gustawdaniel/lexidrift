// Wspólny stan zakładek statystyk: log ładowany raz, filtry języków i okresu.
import { api, errorMessage } from '#lib/state/api.js';
import type { Lang } from '#lib/langs.js';
import { decodeLog, type Answer, type CardRow, type Log, type LogResponse } from './log.js';

// Kolejność serii = kolejność slotów palety (sprawdzona walidatorem: sąsiednie pary rozróżnialne też przy daltonizmie).
export const VIZ_ORDER: Lang[] = ['en', 'es', 'ru', 'de', 'pl'];
export const vizColor = (lang: string) => `var(--viz-${lang})`;
export const byVizOrder = (a: string, b: string) => VIZ_ORDER.indexOf(a as Lang) - VIZ_ORDER.indexOf(b as Lang);

export type Period = '7' | '30' | '90' | 'all';
export const PERIODS: { value: Period; label: string }[] = [
	{ value: '7', label: '7 days' },
	{ value: '30', label: '30 days' },
	{ value: '90', label: '90 days' },
	{ value: 'all', label: 'All time' }
];

class StatsState {
	log = $state<Log | null>(null);
	error = $state<string | null>(null);
	loading = $state(false);
	period = $state<Period>('all');
	hidden = $state<Lang[]>([]); // języki odznaczone w filtrze

	async load(force = false) {
		if (this.loading || (this.log && !force)) return;
		this.loading = true;
		this.error = null;
		try {
			this.log = decodeLog(await api<LogResponse>('/v2/stats/log'));
		} catch (e) {
			this.error = errorMessage(e);
		} finally {
			this.loading = false;
		}
	}

	get langs(): Lang[] {
		if (!this.log) return [];
		return [...new Set([...this.log.answers.map((a) => a.lang), ...this.log.cards.map((c) => c.lang), ...(this.log.choices ?? []).map(c => c.lang)])].sort(byVizOrder);
	}

	get activeLangs(): Lang[] {
		return this.langs.filter((l) => !this.hidden.includes(l));
	}

	toggle(lang: Lang) {
		this.hidden = this.hidden.includes(lang) ? this.hidden.filter((l) => l !== lang) : [...this.hidden, lang];
	}

	get since(): number {
		return this.period === 'all' ? 0 : Date.now() - Number(this.period) * 86_400_000;
	}

	// karty po filtrze języka (stan na teraz, więc okres ich nie dotyczy)
	get cards(): CardRow[] {
		const active = new Set(this.activeLangs);
		return (this.log?.cards ?? []).filter((c) => active.has(c.lang));
	}

	// odpowiedzi po filtrach
	get answers(): Answer[] {
		if (!this.log) return [];
		const since = this.since;
		const active = new Set(this.activeLangs);
		return this.log.answers.filter((a) => a.t >= since && active.has(a.lang));
	}
}

export const stats = new StatsState();
