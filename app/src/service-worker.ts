/// <reference no-default-lib="true"/>
/// <reference lib="esnext" />
/// <reference lib="webworker" />
// Service worker: szybki start i działanie jako aplikacja (PWA) + powiadomienia push (wieczorne przypomnienie).
// API, nagrania i obrazki idą zawsze przez sieć — tu cache'ujemy tylko powłokę aplikacji.
import { assets, immutable } from '$app/manifest';
import { version } from '$app/env';

const sw = self as unknown as ServiceWorkerGlobalScope;
const CACHE = `ld-${version}`;
const SHELL = '/200.html';
const abs = (p: string) => `/${p.replace(/^\//, '')}`;
const PRECACHE = [...immutable.map((f) => abs(f.path)), ...assets.map((f) => abs(f.path)), SHELL];

// najpierw bieżąca wersja, dopiero potem poprzednia (caches.match szuka od najstarszej)
async function fromCache(req: Request | string): Promise<Response | undefined> {
	return (await (await caches.open(CACHE)).match(req)) ?? caches.match(req);
}

sw.addEventListener('install', (event) => {
	event.waitUntil(
		caches
			.open(CACHE)
			.then((cache) => cache.addAll(PRECACHE))
			.then(() => sw.skipWaiting())
	);
});

sw.addEventListener('activate', (event) => {
	event.waitUntil(
		caches
			.keys()
			// poprzednia wersja zostaje: otwarta karta ze starą aplikacją wciąż dociąga swoje pliki (na serwerze już ich nie ma)
			.then((keys) => Promise.all(keys.filter((k) => k !== CACHE).slice(0, -1).map((k) => caches.delete(k))))
			.then(() => sw.clients.claim())
	);
});

sw.addEventListener('fetch', (event) => {
	const req = event.request;
	const url = new URL(req.url);
	if (req.method !== 'GET' || url.origin !== sw.location.origin) return;

	// pliki z hashem w nazwie nie zmieniają się: najpierw cache
	if (url.pathname.startsWith('/_app/immutable/')) {
		event.respondWith(fromCache(req).then((hit) => hit ?? fetch(req)));
		return;
	}
	// nawigacja: zawsze świeża wersja, a bez sieci — zapisana powłoka (SPA)
	if (req.mode === 'navigate') {
		event.respondWith(fetch(req).catch(async () => (await fromCache(SHELL)) ?? Response.error()));
		return;
	}
	event.respondWith(fetch(req).catch(async () => (await fromCache(req)) ?? Response.error()));
});

interface PushPayload {
	title?: string;
	body?: string;
	url?: string;
	tag?: string;
}

sw.addEventListener('push', (event) => {
	let data: PushPayload = {};
	try {
		data = event.data?.json() ?? {};
	} catch {
		data = { body: event.data?.text() };
	}
	event.waitUntil(
		sw.registration.showNotification(data.title ?? 'lexidrift', {
			body: data.body ?? 'Time for a few words.',
			icon: '/icon-192.png',
			badge: '/icon-192.png',
			tag: data.tag ?? 'ld-reminder',
			data: { url: data.url ?? '/' }
		})
	);
});

sw.addEventListener('notificationclick', (event) => {
	event.notification.close();
	const target = (event.notification.data as { url?: string } | undefined)?.url ?? '/';
	event.waitUntil(
		sw.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
			const open = list.find((c) => new URL(c.url).origin === sw.location.origin);
			if (open) return open.focus().then((c) => c.navigate(target));
			return sw.clients.openWindow(target);
		})
	);
});
