import { redirect } from '@sveltejs/kit';
import { movedTo } from '#lib/redirects.js';

// czysta aplikacja w przeglądarce (adapter-static z fallbackiem 200.html)
export const ssr = false;
export const prerender = false;

export function load({ url }: { url: URL }) {
	const target = movedTo(url);
	if (target) redirect(307, target);
}
