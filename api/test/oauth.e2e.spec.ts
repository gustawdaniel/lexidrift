import {afterAll, expect, it} from 'vitest';
import {createHash, randomBytes} from 'node:crypto';
import {resetDb, seedUser, testApp} from './helpers';
import {closeDb} from '../src/db';

afterAll(async () => { await (await testApp()).close(); await closeDb(); });

it('ChatGPT discovers MCP, registers, obtains consent, exchanges PKCE once, rotates and revokes', async () => {
    const db = await resetDb(), me = await seedUser(db), app = await testApp();
    const resource = 'https://api.lexidrift.com/mcp';
    const rpc = (token: string) => app.inject({method:'POST', url:'/mcp', headers:{authorization:'Bearer ' + token},
        payload:{jsonrpc:'2.0', method:'tools/list', id:1}});
    expect((await rpc('invalid')).headers['www-authenticate']).toContain('/.well-known/oauth-protected-resource/mcp');
    expect((await app.inject('/.well-known/oauth-protected-resource/mcp')).json().resource).toBe(resource);
    expect((await app.inject('/.well-known/oauth-authorization-server')).json().code_challenge_methods_supported).toEqual(['S256']);
    const register = (uri: string) => app.inject({method:'POST', url:'/oauth/register', payload:{redirect_uris:[uri], token_endpoint_auth_method:'none'}});
    expect((await register('https://chatgpt.com.evil.example/connector/oauth/123')).statusCode).toBe(400);
    const redirect_uri = 'https://chatgpt.com/connector_platform_oauth_redirect';
    const client_id = (await register(redirect_uri)).json().client_id;
    const code_verifier = randomBytes(48).toString('base64url');
    const params = {client_id, redirect_uri, resource, response_type:'code', state:'test-state', scope:'lexidrift',
        code_challenge_method:'S256', code_challenge:createHash('sha256').update(code_verifier).digest('base64url')};
    const authorize = (changes = {}) => app.inject('/oauth/authorize?' + new URLSearchParams({...params,...changes}));
    expect((await authorize({resource:'https://example.com'})).statusCode).toBe(400);
    expect((await authorize({redirect_uri:'https://chatgpt.com/connector/oauth/different'})).statusCode).toBe(400);
    const start = async () => new URL((await authorize()).headers.location!).searchParams.get('request');
    const consent = (request: string|null, allow: boolean) => app.inject({method:'POST', url:'/v2/oauth/consent', headers:me.auth, payload:{request,allow}});
    const denied = new URL((await consent(await start(),false)).json().redirect);
    expect(denied.searchParams.get('error')).toBe('access_denied');
    expect(denied.searchParams.get('iss')).toBe('https://api.lexidrift.com');
    const request = await start();
    const redirect = new URL((await consent(request,true)).json().redirect);
    expect(redirect.searchParams.get('state')).toBe(params.state);
    expect((await consent(request,true)).statusCode).toBe(400);
    const exchange = (form: Record<string,string>) => app.inject({method:'POST', url:'/oauth/token',
        headers:{'content-type':'application/x-www-form-urlencoded'}, payload:new URLSearchParams(form).toString()});
    const body = {client_id, redirect_uri, resource, code_verifier, grant_type:'authorization_code',code:redirect.searchParams.get('code')!};
    expect((await exchange({...body,code_verifier:'x'.repeat(43)})).statusCode).toBe(400);
    const token = (await exchange(body)).json();
    expect((await exchange(body)).statusCode).toBe(400);
    expect((await rpc(token.access_token)).statusCode).toBe(200);
    expect((await app.inject({url:'/v2/me',headers:{authorization:'Bearer ' + token.access_token}})).statusCode).toBe(401);
    const refresh = {client_id,grant_type:'refresh_token',refresh_token:token.refresh_token};
    const next = (await exchange(refresh)).json();
    expect((await exchange(refresh)).statusCode).toBe(400);
    expect((await rpc(token.access_token)).statusCode).toBe(401);
    expect((await rpc(next.access_token)).statusCode).toBe(200);
    const id = (await app.inject({url:'/v2/tokens',headers:me.auth})).json().tokens[0].id;
    await app.inject({method:'DELETE',url:'/v2/tokens/' + id,headers:me.auth});
    expect((await rpc(next.access_token)).statusCode).toBe(401);
    expect((await exchange({...refresh,refresh_token:next.refresh_token})).statusCode).toBe(400);
});
