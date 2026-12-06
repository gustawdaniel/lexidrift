// Zgłaszanie błędów do Bugsink (zgodny z Sentry). Włączone tylko, gdy jest SENTRY_DSN (w .env na serwerze, poza gitem).
// Importowany jako pierwszy w index.ts. Bez śledzenia wydajności; tylko wyjątki i błędy 5xx.
import * as Sentry from '@sentry/node';
import type {FastifyInstance} from 'fastify';

const dsn = process.env.SENTRY_DSN;

if (dsn) {
    Sentry.init({
        dsn,
        environment: process.env.SENTRY_ENVIRONMENT ?? process.env.NODE_ENV ?? 'production',
        tracesSampleRate: 0,
        sendDefaultPii: false,
        initialScope: {tags: {service: 'vocalize'}},
    });
}

// błędy 4xx (zła walidacja, brak autoryzacji, limit) to nie bugi — zgłaszamy tylko 5xx
export function reportFastifyErrors(app: FastifyInstance): void {
    if (!dsn) return;
    Sentry.setupFastifyErrorHandler(app, {
        shouldHandleError: (_error, _request, reply) => reply.statusCode >= 500,
    });
}

export {Sentry};
