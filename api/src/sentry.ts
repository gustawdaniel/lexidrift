// Zgłaszanie błędów do Bugsink (zgodny z Sentry). Włączone tylko, gdy jest SENTRY_DSN (w .env na serwerze, poza gitem).
// Importowany jako pierwszy w index.ts. Bez śledzenia wydajności; tylko wyjątki i błędy 5xx.
import * as Sentry from '@sentry/node';
import type {FastifyInstance, FastifyRequest} from 'fastify';

const dsn = process.env.SENTRY_DSN;

if (dsn) {
    Sentry.init({
        dsn,
        environment: process.env.SENTRY_ENVIRONMENT ?? process.env.NODE_ENV ?? 'production',
        tracesSampleRate: 0,
        // bez danych osobowych i treści zapytań: w nagłówkach jest JWT, w body odpowiedzi użytkownika
        dataCollection: {userInfo: false, cookies: false, httpHeaders: false, httpBodies: [], urlQueryParams: false, genAI: {inputs: false, outputs: false}, databaseQueryData: false},
        // błędy Fastify zgłaszamy sami (hook niżej) — automatyczna integracja dublowałaby zdarzenia
        integrations: (defaults) => defaults.filter((i) => i.name !== 'Fastify'),
        initialScope: {tags: {service: 'api'}},
    });
}

// Raportowanie błędów 5xx do Bugsink (używane przez hook onError oraz wrap() w trasach /v2/*).
// 4xx (walidacja, autoryzacja, limity) to nie bugi.
export function reportApiError(request: FastifyRequest, error: unknown, extras?: Record<string, unknown>): void {
    if (!dsn) return;
    const status = (error as {statusCode?: number})?.statusCode ?? 500;
    if (status < 500) return;
    Sentry.withScope((scope) => {
        scope.setTag('route', request.routeOptions?.url ?? request.url.split('?')[0]);
        scope.setTag('method', request.method);
        scope.setTag('status', String(status));
        if (extras) scope.setExtras(extras);
        Sentry.captureException(error);
    });
}

// Własny hook zamiast integracji SDK (jej API zmienia się między wersjami). 4xx (walidacja, autoryzacja, limity) to nie bugi.
export function reportFastifyErrors(app: FastifyInstance): void {
    if (!dsn) return;
    app.addHook('onError', async (request, _reply, error) => {
        reportApiError(request, error);
    });
}

export {Sentry};
