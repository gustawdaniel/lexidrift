// Ochrona publicznych endpointów: wymagana autoryzacja + limity per użytkownik i per IP.
// Akceptowane:
//  - JWT użytkownika z api.lexidrift.com (Authorization: Bearer <jwt> albo sam <jwt>), podpis HS256 kluczem JWT_SECRET
//  - token usługowy dla wywołań serwer→serwer (X-Service-Token: <SERVICE_TOKEN>), bez limitów
// Limity są w pamięci procesu (jedna instancja na serwerze); po restarcie liczniki zaczynają od zera.
import {createHmac, timingSafeEqual} from 'node:crypto';
import type {FastifyInstance, FastifyReply, FastifyRequest} from 'fastify';

export interface Limit {
    windowMs: number;
    max: number;
}

export interface GuardOptions {
    jwtSecret: string;
    serviceToken?: string;
    issuer?: string;
    perUser: Limit[];
    perIp: Limit[];
    now?: () => number;
}

export type Principal = { kind: 'user'; id: string } | { kind: 'service' };

function b64urlDecode(part: string): Buffer {
    return Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

function safeEqual(a: string, b: string): boolean {
    const x = Buffer.from(a);
    const y = Buffer.from(b);
    return x.length === y.length && timingSafeEqual(x, y);
}

// Weryfikacja JWT HS256 (format tokenów z api.lexidrift.com). Zwraca id użytkownika (sub) albo null.
export function verifyJwt(token: string, secret: string, issuer: string | undefined, nowSec: number): string | null {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [h, p, sig] = parts;
    try {
        const header = JSON.parse(b64urlDecode(h).toString('utf8')) as { alg?: string };
        if (header.alg !== 'HS256') return null;
        const expected = createHmac('sha256', secret).update(`${h}.${p}`).digest('base64url');
        if (!safeEqual(expected, sig)) return null;
        const payload = JSON.parse(b64urlDecode(p).toString('utf8')) as { sub?: string; exp?: number; iss?: string };
        if (!payload.sub) return null;
        if (typeof payload.exp === 'number' && payload.exp < nowSec) return null;
        if (issuer && payload.iss !== issuer) return null;
        return payload.sub;
    } catch {
        return null;
    }
}

export function authenticate(headers: Record<string, string | string[] | undefined>, opts: Pick<GuardOptions, 'jwtSecret' | 'serviceToken' | 'issuer'>, nowSec: number): Principal | null {
    const service = headers['x-service-token'];
    if (opts.serviceToken && typeof service === 'string' && safeEqual(service, opts.serviceToken)) return {kind: 'service'};
    const auth = headers['authorization'];
    if (typeof auth !== 'string' || !auth) return null;
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : auth.trim();
    const sub = verifyJwt(token, opts.jwtSecret, opts.issuer, nowSec);
    return sub ? {kind: 'user', id: sub} : null;
}

// Stałe okna czasowe: klucz → licznik w bieżącym oknie
export class RateLimiter {
    private readonly hits = new Map<string, { windowStart: number; count: number }>();

    constructor(private readonly now: () => number = Date.now) {}

    // zwraca ile ms trzeba poczekać (0 = przepuszczone); liczy próbę tylko gdy wszystkie limity pozwalają
    take(key: string, limits: Limit[]): number {
        const t = this.now();
        let wait = 0;
        for (const l of limits) {
            const k = `${key}|${l.windowMs}`;
            const e = this.hits.get(k);
            const start = e && t - e.windowStart < l.windowMs ? e.windowStart : t;
            const count = e && start === e.windowStart ? e.count : 0;
            if (count >= l.max) wait = Math.max(wait, start + l.windowMs - t);
        }
        if (wait > 0) return wait;
        for (const l of limits) {
            const k = `${key}|${l.windowMs}`;
            const e = this.hits.get(k);
            if (e && t - e.windowStart < l.windowMs) e.count++;
            else this.hits.set(k, {windowStart: t, count: 1});
        }
        if (this.hits.size > 50_000) this.prune(t);
        return 0;
    }

    private prune(t: number) {
        for (const [k, e] of this.hits) if (t - e.windowStart > 86_400_000) this.hits.delete(k);
    }
}

export function limitsFromEnv(name: string, fallback: Limit[]): Limit[] {
    // np. LEXIFY_LIMIT_USER="30/60s,500/1d"
    const raw = process.env[name];
    if (!raw) return fallback;
    const unit: Record<string, number> = {s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000};
    return raw.split(',').map((part) => {
        const m = part.trim().match(/^(\d+)\/(\d+)([smhd])$/);
        if (!m) throw new Error(`Invalid limit "${part}" in ${name}`);
        return {max: Number(m[1]), windowMs: Number(m[2]) * unit[m[3]]};
    });
}

// Hook dla wybranych tras: 401 bez autoryzacji, 429 po przekroczeniu limitu (z Retry-After)
export function installGuard(fastify: FastifyInstance, routes: string[], opts: GuardOptions) {
    if (!opts.jwtSecret) throw new Error('JWT_SECRET is required: endpoints must not run without authorization');
    const limiter = new RateLimiter(opts.now);
    const nowSec = () => Math.floor((opts.now ?? Date.now)() / 1000);
    fastify.addHook('preHandler', async (req: FastifyRequest, reply: FastifyReply) => {
        if (req.method === 'OPTIONS' || !routes.includes(req.routeOptions.url ?? '')) return;
        const principal = authenticate(req.headers, opts, nowSec());
        if (!principal) {
            return reply.status(401).send({success: false, error: 'Unauthorized: sign in to LexiDrift (Authorization: Bearer <token>)'});
        }
        if (principal.kind === 'service') return;
        const waits = [limiter.take(`user:${principal.id}`, opts.perUser), limiter.take(`ip:${req.ip}`, opts.perIp)];
        const wait = Math.max(...waits);
        if (wait > 0) {
            return reply.status(429).header('Retry-After', String(Math.ceil(wait / 1000)))
                .send({success: false, error: `Rate limit exceeded, retry in ${Math.ceil(wait / 1000)} s`});
        }
    });
}
