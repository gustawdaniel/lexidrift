import { load, save } from './storage';
import type { Me } from './api';

// token JWT z api.lexidrift.com (Google Sign-In → /google-verify)
class SessionState {
	token = $state<string | null>(load<string | null>('ld.token', null));
	private profile = $state<Me | null>(null);

	get me(): Me | null {
		return this.profile;
	}

	// spóźniona odpowiedź z profilem poprzedniego konta nie podmienia obecnego (szkice i ustawienia zapisują się pod me.id)
	set me(me: Me | null) {
		if (!me || me.id === this.userId) this.profile = me;
	}

	get loggedIn() {
		return Boolean(this.token);
	}

	// id konta z tokenu: do rozdzielenia danych zapisanych lokalnie przez różne konta
	get userId(): string | null {
		try {
			const payload = this.token?.split('.')[1];
			return payload ? (JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))) as { sub: string }).sub : null;
		} catch {
			return null;
		}
	}

	// stan nauki poprzedniego konta musi zniknąć, zanim narysuje się pierwsza strona nowego
	onlogin: () => void = () => undefined;

	login(token: string) {
		this.token = token;
		save('ld.token', token);
		this.onlogin();
	}

	logout() {
		this.token = null;
		this.me = null;
		save('ld.token', null);
	}
}

export const session = new SessionState();
