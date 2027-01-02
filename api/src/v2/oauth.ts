import {createHash, randomBytes} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import {ObjectId, type Db} from 'mongodb';
import {z} from 'zod';
import {getDb} from '../db';

const issuer = 'https://api.lexidrift.com';
export const resource = issuer + '/mcp';
const stable = 'https://chatgpt.com/connector_platform_oauth_redirect';
export const scope = 'lexidrift';
const methods = ['none'];
const grants = ['authorization_code', 'refresh_token'];
const metadata = issuer + '/.well-known/oauth-protected-resource/mcp';
export const challenge = `Bearer resource_metadata="${metadata}", scope="${scope}"`;
const random = () => randomBytes(32).toString('base64url');
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const callback = z.union([z.literal(stable), z.string().regex(/^https:\/\/chatgpt\.com\/connector\/oauth\/[A-Za-z0-9_-]{1,128}$/)]);
const auth = z.object({
    response_type: z.literal('code'), client_id: z.string().min(1).max(128), redirect_uri: callback,
    code_challenge_method: z.literal('S256'), code_challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    state: z.string().min(1).max(2048), resource: z.literal(resource), scope: z.literal(scope).default(scope),
});
type Request = z.infer<typeof auth> & {_id: string; expiresAt: Date; userId?: ObjectId};
const client = (redirect: string) => 'chatgpt-' + digest(redirect);
const lifetime = 3600;

let ready: Promise<unknown> | undefined;
async function requests(db: Db) {
    const col = db.collection<Request>('oauth_requests');
    ready ??= Promise.all([
        col.createIndex({expiresAt: 1}, {expireAfterSeconds: 0}),
        db.collection('api_tokens').createIndex({refreshHash: 1}, {unique: true, sparse: true}),
        db.collection('api_tokens').createIndex({refreshUntil: 1}, {expireAfterSeconds: 0}),
    ]).catch(e => { ready = undefined; throw e; });
    await ready;
    return col;
}

export function registerOAuth(server: FastifyInstance) {
    const open = {config: {isProtected: false}, bodyLimit: 16384};
    const protectedResource = async () => ({resource, authorization_servers: [issuer], scopes_supported: [scope], bearer_methods_supported: ['header']});
    server.get('/.well-known/oauth-protected-resource/mcp', open, protectedResource);
    server.get('/.well-known/oauth-protected-resource', open, protectedResource);
    server.get('/.well-known/oauth-authorization-server', open, async () => ({
        issuer, authorization_endpoint: issuer + '/oauth/authorize', token_endpoint: issuer + '/oauth/token',
        registration_endpoint: issuer + '/oauth/register', authorization_response_iss_parameter_supported: true,
        scopes_supported: [scope], response_types_supported: ['code'], grant_types_supported: grants,
        token_endpoint_auth_methods_supported: methods, code_challenge_methods_supported: ['S256'],
    }));
    // Publiczny klient bez sekretu. Ten sam dokładny adres ChatGPT zawsze dostaje ten sam identyfikator.
    server.post('/oauth/register', open, async (req, reply) => {
        const input = z.object({redirect_uris: z.tuple([callback]), token_endpoint_auth_method: z.literal('none').optional()}).safeParse(req.body);
        if (!input.success) return reply.code(400).send({error: 'invalid_client_metadata'});
        const [redirect] = input.data.redirect_uris;
        return reply.code(201).send({client_id: client(redirect), client_name: 'ChatGPT', redirect_uris: [redirect],
            grant_types: grants, response_types: ['code'], token_endpoint_auth_method: 'none', scope});
    });
    server.get('/oauth/authorize', open, async (req, reply) => {
        const input = auth.safeParse(req.query);
        if (!input.success || input.data.client_id !== client(input.data.redirect_uri))
            return reply.code(400).send({error: 'invalid_request'});
        const request = random();
        const col = await requests(await getDb());
        await col.insertOne({...input.data, _id: digest(request), expiresAt: new Date(Date.now() + 600000)});
        return reply.header('Cache-Control', 'no-store').header('Referrer-Policy', 'no-referrer')
            .redirect('https://app.lexidrift.com/connect?request=' + request);
    });
    server.post('/v2/oauth/consent', {config: {isProtected: true}}, async (req, reply) => {
        const input = z.object({request: z.string().regex(/^[A-Za-z0-9_-]{43}$/), allow: z.boolean()}).safeParse(req.body);
        if (!input.success) return reply.code(400).send({error: 'invalid_request'});
        const db = await getDb();
        const col = await requests(db);
        const userId = new ObjectId(req.user!.id);
        const data = await col.findOneAndDelete({_id: digest(input.data.request), expiresAt: {$gt: new Date()}, userId: {$exists: false}});
        if (!data) return reply.code(400).send({message: 'Connection expired. Restart from ChatGPT.'});
        const url = new URL(data.redirect_uri);
        url.searchParams.set('state', data.state);
        url.searchParams.set('iss', issuer);
        if (input.data.allow) {
            if (await db.collection('api_tokens').countDocuments({userId}) >= 20)
                return reply.code(400).send({message: 'Revoke an old connection in Settings → AI first (20 token limit).'});
            const code = random();
            await col.insertOne({...data, _id: digest(code), userId, expiresAt: new Date(Date.now() + 60000)});
            url.searchParams.set('code', code);
        } else url.searchParams.set('error', 'access_denied');
        return reply.header('Cache-Control', 'no-store').send({redirect: url.href});
    });
    server.addContentTypeParser('application/x-www-form-urlencoded', {parseAs: 'string'}, (_req, body, done) =>
        done(null, Object.fromEntries(new URLSearchParams(String(body)))));
    server.post('/oauth/token', open, async (req, reply) => {
        reply.header('Cache-Control', 'no-store').header('Pragma', 'no-cache');
        const base = z.object({client_id: z.string().min(1).max(128), scope: z.literal(scope).optional()});
        const input = z.discriminatedUnion('grant_type', [
            base.extend({grant_type: z.literal('authorization_code'), code: z.string(), redirect_uri: callback,
                resource: z.literal(resource), code_verifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/)}),
            base.extend({grant_type: z.literal('refresh_token'), refresh_token: z.string(), resource: z.literal(resource).optional()}),
        ]).safeParse(req.body);
        if (!input.success) return reply.code(400).send({error: 'invalid_request'});
        const p = input.data;
        const db = await getDb();
        const col = await requests(db);
        const tokens = db.collection('api_tokens');
        const access = 'ld_' + random(), refresh = random();
        const fields = {tokenHash: digest(access), prefix: access.slice(0,11), refreshHash: digest(refresh), clientId: p.client_id,
            resource, scope, accessUntil: new Date(Date.now() + lifetime * 1000), refreshUntil: new Date(Date.now() + 30 * 86400000)};
        const invalid = () => reply.code(400).send({error: 'invalid_grant'});
        if (p.grant_type === 'authorization_code') {
            const data = await col.findOneAndDelete({_id: digest(p.code), userId: {$exists: true}, expiresAt: {$gt: new Date()},
                redirect_uri: p.redirect_uri, client_id: p.client_id, code_challenge: createHash('sha256').update(p.code_verifier).digest('base64url')});
            if (!data?.userId) return invalid();
            await tokens.insertOne({...fields, userId: data.userId, name: 'ChatGPT (OAuth)', createdAt: new Date()});
        } else {
            const updated = await tokens.updateOne({refreshHash: digest(p.refresh_token), clientId: p.client_id, refreshUntil: {$gt: new Date()}, resource, scope}, {$set: fields});
            if (!updated.matchedCount) return invalid();
        }
        return {token_type: 'Bearer', access_token: access, expires_in: lifetime, refresh_token: refresh, scope};
    });
}
