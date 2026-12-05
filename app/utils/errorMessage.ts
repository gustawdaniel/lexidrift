// Wyciąga czytelny komunikat z błędu $fetch (FetchError z body {error|message}) albo zwykłego Error.
export function errorMessage(error: unknown): string {
    if (error && typeof error === 'object') {
        const e = error as { data?: unknown; message?: unknown; statusCode?: number };
        const data = e.data as { error?: unknown; message?: unknown } | string | undefined;
        const fromBody = typeof data === 'string'
            ? data
            : (data?.error ?? data?.message);
        if (typeof fromBody === 'string' && fromBody) {
            return e.statusCode ? `${e.statusCode}: ${fromBody}` : fromBody;
        }
        if (typeof e.message === 'string' && e.message) return e.message;
    }
    if (typeof error === 'string') return error;
    return 'Unknown error';
}
