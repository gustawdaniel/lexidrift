import { beforeEach, expect, it, vi } from 'vitest';
import { api, type Me } from './api';
import { session } from './session.svelte';

const token = (sub: string) => `h.${btoa(JSON.stringify({ sub }))}.s`;

beforeEach(() => session.logout());

function rejectLater() {
	let release = () => {};
	const gate = new Promise<void>((r) => (release = r));
	vi.stubGlobal('fetch', async () => {
		await gate;
		return new Response('{"error":"expired"}', { status: 401 });
	});
	return () => release();
}

it('an expired token logs out', async () => {
	rejectLater()();
	session.login(token('A'));
	await expect(api('/v2/me')).rejects.toMatchObject({ status: 401 });
	expect(session.loggedIn).toBe(false);
});

it('a late 401 for the previous account does not log out the current one', async () => {
	const release = rejectLater();
	session.login(token('A'));
	const late = api('/v2/me');
	session.logout();
	session.login(token('B'));
	release();
	await expect(late).rejects.toMatchObject({ status: 401 });
	expect(session.userId).toBe('B');
});

it('a late profile of the previous account does not replace the current one', () => {
	session.login(token('B'));
	session.me = { id: 'B' } as Me;
	session.me = { id: 'A' } as Me;
	expect(session.me?.id).toBe('B');
	session.logout();
	session.me = { id: 'B' } as Me;
	expect(session.me).toBeNull();
});
