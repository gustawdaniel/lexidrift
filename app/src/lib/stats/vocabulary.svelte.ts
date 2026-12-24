import { api, errorMessage } from '#lib/state/api.js';
import type { Vocabulary } from './vocabulary.js';

class VocabularyState {
	data = $state<Vocabulary | null>(null);
	error = $state<string | null>(null);
	private loading = false;

	async load(force = false) {
		if (this.loading || (this.data && !force)) return;
		this.loading = true;
		this.error = null;
		try {
			this.data = await api<Vocabulary>('/v2/vocabulary');
		} catch (e) {
			this.error = errorMessage(e);
		} finally {
			this.loading = false;
		}
	}
}

export const vocabulary = new VocabularyState();
