import { load, save } from './storage';
import type { Me } from './api';

// token JWT z api.lexidrift.com (Google Sign-In → /google-verify)
class SessionState {
	token = $state<string | null>(load<string | null>('ld.token', null));
	me = $state<Me | null>(null);

	get loggedIn() {
		return Boolean(this.token);
	}

	login(token: string) {
		this.token = token;
		save('ld.token', token);
	}

	logout() {
		this.token = null;
		this.me = null;
		save('ld.token', null);
	}
}

export const session = new SessionState();
