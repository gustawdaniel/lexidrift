import {createHmac} from 'node:crypto';
import Fastify from 'fastify';
import {describe, expect, it} from 'vitest';
import {authenticate, installGuard, limitsFromEnv, RateLimiter, verifyJwt} from './guard';

const SECRET = 'test-secret';

function jwt(payload: object, secret = SECRET, alg = 'HS256'): string {
    const h = Buffer.from(JSON.stringify({alg, typ: 'JWT'})).toString('base64url');
    const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const s = createHmac('sha256', secret).update(`${h}.${p}`).digest('base64url');
    return `${h}.${p}.${s}`;
}

const NOW = 1_800_000_000;
const valid = jwt({sub: 'user1', iss: 'api.lexidrift.com', exp: NOW + 3600});

describe('verifyJwt', () => {
    it('accepts a valid token', () => expect(verifyJwt(valid, SECRET, 'api.lexidrift.com', NOW)).toBe('user1'));
    it('rejects a wrong signature', () => expect(verifyJwt(jwt({sub: 'u', exp: NOW + 10}, 'other'), SECRET, undefined, NOW)).toBeNull());
    it('rejects an expired token', () => expect(verifyJwt(jwt({sub: 'u', exp: NOW - 1}), SECRET, undefined, NOW)).toBeNull());
    it('rejects another issuer', () => expect(verifyJwt(jwt({sub: 'u', iss: 'evil', exp: NOW + 10}), SECRET, 'api.lexidrift.com', NOW)).toBeNull());
    it('rejects alg none / other algs', () => expect(verifyJwt(jwt({sub: 'u'}, SECRET, 'none'), SECRET, undefined, NOW)).toBeNull());
    it('rejects garbage', () => expect(verifyJwt('abc', SECRET, undefined, NOW)).toBeNull());
});

describe('authenticate', () => {
    const opts = {jwtSecret: SECRET, serviceToken: 'svc', issuer: 'api.lexidrift.com'};
    it('reads Bearer and raw tokens', () => {
        expect(authenticate({authorization: `Bearer ${valid}`}, opts, NOW)).toEqual({kind: 'user', id: 'user1'});
        expect(authenticate({authorization: valid}, opts, NOW)).toEqual({kind: 'user', id: 'user1'});
    });
    it('accepts the service token', () => expect(authenticate({'x-service-token': 'svc'}, opts, NOW)).toEqual({kind: 'service'}));
    it('rejects a wrong service token and no headers', () => {
        expect(authenticate({'x-service-token': 'nope'}, opts, NOW)).toBeNull();
        expect(authenticate({}, opts, NOW)).toBeNull();
    });
});

describe('RateLimiter', () => {
    it('blocks after max hits in a window and resets after it', () => {
        let t = 0;
        const rl = new RateLimiter(() => t);
        const limits = [{max: 2, windowMs: 1000}];
        expect(rl.take('k', limits)).toBe(0);
        expect(rl.take('k', limits)).toBe(0);
        expect(rl.take('k', limits)).toBe(1000);
        t = 1000;
        expect(rl.take('k', limits)).toBe(0);
    });
    it('applies the strictest of several windows (minute + day)', () => {
        let t = 0;
        const rl = new RateLimiter(() => t);
        const limits = [{max: 10, windowMs: 60_000}, {max: 3, windowMs: 86_400_000}];
        for (let i = 0; i < 3; i++) expect(rl.take('k', limits)).toBe(0);
        t = 120_000;
        expect(rl.take('k', limits)).toBeGreaterThan(0);
    });
    it('keeps keys separate', () => {
        const rl = new RateLimiter(() => 0);
        const limits = [{max: 1, windowMs: 1000}];
        expect(rl.take('a', limits)).toBe(0);
        expect(rl.take('b', limits)).toBe(0);
    });
});

describe('limitsFromEnv', () => {
    it('parses and falls back', () => {
        process.env.TEST_LIMIT = '30/60s,500/1d';
        expect(limitsFromEnv('TEST_LIMIT', [])).toEqual([{max: 30, windowMs: 60_000}, {max: 500, windowMs: 86_400_000}]);
        expect(limitsFromEnv('MISSING_LIMIT', [{max: 1, windowMs: 1}])).toEqual([{max: 1, windowMs: 1}]);
    });
});

describe('installGuard (HTTP)', () => {
    async function app() {
        const f = Fastify();
        installGuard(f, ['/define'], {
            jwtSecret: SECRET, serviceToken: 'svc', issuer: 'api.lexidrift.com',
            perUser: [{max: 2, windowMs: 60_000}], perIp: [{max: 100, windowMs: 60_000}], now: () => NOW * 1000,
        });
        f.post('/define', async () => ({success: true}));
        f.get('/', async () => 'ok');
        return f;
    }
    it('401 without auth, 200 with token, 429 over the limit, service token unlimited', async () => {
        const f = await app();
        expect((await f.inject({method: 'POST', url: '/define'})).statusCode).toBe(401);
        const auth = {authorization: `Bearer ${valid}`};
        expect((await f.inject({method: 'POST', url: '/define', headers: auth})).statusCode).toBe(200);
        expect((await f.inject({method: 'POST', url: '/define', headers: auth})).statusCode).toBe(200);
        const limited = await f.inject({method: 'POST', url: '/define', headers: auth});
        expect(limited.statusCode).toBe(429);
        expect(limited.headers['retry-after']).toBeDefined();
        for (let i = 0; i < 5; i++) expect((await f.inject({method: 'POST', url: '/define', headers: {'x-service-token': 'svc'}})).statusCode).toBe(200);
        expect((await f.inject({method: 'GET', url: '/'})).statusCode).toBe(200);
    });
    it('refuses to start without JWT_SECRET', () => {
        expect(() => installGuard(Fastify(), ['/define'], {jwtSecret: '', perUser: [], perIp: []})).toThrow(/JWT_SECRET/);
    });
});
