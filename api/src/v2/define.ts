// Definicje z lexify (gpt-4o, kilka sekund na słowo). Jedno miejsce dla sesji, Readest, piosenek i MCP.
import {Sentry} from '../sentry';
import {config} from '../config';
import {getDb} from '../db';
import {rankDefinition} from './fullList';

// Słowo odrzucone przez lexify ("it is" to nie słowo) nie zmieni się w słowo za 5 minut: pętla Readest pytała o nie
// 1253 razy w 4 dni (logi 2026-12-19…24). Inny błąd (AI, sieć) próbujemy ponownie po krótkiej przerwie.
const REJECTED_MS = 24 * 3_600_000;
const FAILED_MS = 10 * 60_000;
const retryAt = new Map<string, number>();
const running = new Map<string, Promise<boolean>>();

async function request(word: string, lang: string, key: string): Promise<boolean> {
    try {
        const res = await fetch(`${config.LEXIFY_URL}/define`, {
            method: 'POST',
            headers: {'Content-Type': 'application/json', 'X-Service-Token': config.SERVICE_TOKEN},
            body: JSON.stringify({word, lang, style: 'wordup'}),
            signal: AbortSignal.timeout(40_000),
        });
        if (res.ok) {
            retryAt.delete(key);
            await rankDefinition(await getDb(), lang, word).catch((error) => Sentry.captureException(error, {extra: {word, lang}})); // bez rangi karta i tak działa
            return true;
        }
        const message = await res.text();
        const rejected = res.status === 400 && message.includes('is incorrect in');
        retryAt.set(key, Date.now() + (rejected ? REJECTED_MS : FAILED_MS));
        if (!rejected) Sentry.captureMessage(`lexify define failed: ${res.status}`, {level: 'warning', extra: {word, lang, message: message.slice(0, 300)}});
        return false;
    } catch (error) {
        retryAt.set(key, Date.now() + FAILED_MS);
        Sentry.captureException(error, {extra: {word, lang}});
        return false;
    }
}

// true = definicja jest już w bazie. Równoległe prośby o to samo słowo czekają na jedno zapytanie.
export function lexifyDefine(word: string, lang: string): Promise<boolean> {
    const key = `${lang}:${word}`;
    if ((retryAt.get(key) ?? 0) > Date.now()) return Promise.resolve(false);
    const current = running.get(key);
    if (current) return current;
    const promise = request(word, lang, key).finally(() => running.delete(key));
    running.set(key, promise);
    return promise;
}

export function resetDefineForTests() {
    retryAt.clear();
    running.clear();
}
