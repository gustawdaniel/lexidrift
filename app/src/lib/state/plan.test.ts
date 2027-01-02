import { flushSync } from 'svelte';
import { expect, it, vi } from 'vitest';

const me = vi.hoisted(() => ({ userId: 'a' as string | null, me: { studyPlan: { minutes: 50 } } }));
vi.mock('./session.svelte', () => ({ session: me }));
vi.mock('./api', () => ({ api: async () => ({ plan: { words: 30 } }) }));
const { dayPlan } = await import('./plan.svelte');

it('tells the page when the plan arrives, and never shows it to another account', async () => {
	expect(dayPlan.today).toBeNull();
	await dayPlan.load();
	flushSync();
	expect(dayPlan.today).toEqual({ words: 30 });
	me.userId = 'b';
	expect(dayPlan.today).toBeNull();
});
