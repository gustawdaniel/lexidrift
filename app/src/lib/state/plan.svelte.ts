import { api, type DayPlan } from './api';
import { session } from './session.svelte';

// Plan dnia z serwera. Bez planu (albo gdy się nie wczytał) strona nauki wygląda jak dotąd.
class PlanState {
	private owner = $state('');
	private data = $state<DayPlan | null>(null);

	get today(): DayPlan | null {
		return this.owner === session.userId && session.me?.studyPlan ? this.data : null;
	}

	async load() {
		const owner = session.userId;
		if (!owner) return;
		try {
			const { plan } = await api<{ plan: DayPlan | null }>('/v2/plan');
			if (session.userId !== owner) return;
			this.owner = owner;
			this.data = plan;
		} catch {
			// zostaje poprzedni stan; następne wejście spróbuje znowu
		}
	}
}

export const dayPlan = new PlanState();
