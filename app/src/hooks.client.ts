// Zgłaszanie błędów przeglądarki do Bugsink (zgodny z Sentry). Tylko build produkcyjny.
// DSN jest publiczny z założenia (i tak trafia do kodu w przeglądarce) — pozwala wyłącznie wysyłać zdarzenia.
import * as Sentry from '@sentry/browser';
import type { HandleClientError } from '@sveltejs/kit/hooks';

const DSN = 'https://46474e1e28b54bf3bb868fe6960c1920@lexidrift.bugsink.com/1';

// lokalny `vite preview` to też build produkcyjny — jego błędy nie mogą trafiać do produkcyjnego Bugsinka
const REPORTING_HOSTS = ['app.lexidrift.com'];

export function init() {
	if (!import.meta.env.PROD || !REPORTING_HOSTS.includes(location.hostname)) return;
	Sentry.init({
		dsn: DSN,
		environment: 'production',
		tracesSampleRate: 0,
		// bez danych osobowych: użytkownika ustawiamy sami (tylko id), bez nagłówków, cookies i parametrów URL
		dataCollection: { userInfo: false, cookies: false, httpHeaders: false, urlQueryParams: false },
		initialScope: { tags: { service: 'app' } },
		// szum z rozszerzeń przeglądarki i przerwanych pobrań nie jest błędem aplikacji
		ignoreErrors: ['ResizeObserver loop', 'AbortError', 'The play() request was interrupted', 'NotAllowedError'],
		denyUrls: [/^chrome-extension:\/\//, /^moz-extension:\/\//, /^safari-extension:\/\//]
	});
}

// tylko nieznane błędy (wyjątki w kodzie); 404 i błędy rzucone świadomie przez error() pomijamy
export const handleError: HandleClientError = (caught) => {
	if (caught.kind === 'unknown') Sentry.captureException(caught.error);
};
