Cli test:

```bash
NODE_ENV=test npx tsx src/index.ts cli
```

Start api:

```bash
NODE_ENV=test npx tsx src/index.ts api
```

Call request:

```
echo '{"word":"dog","lang":"en"}' | http POST localhost:3000/check
echo '{"word":"dog","lang":"en"}' | http POST https://lexify.lexidrift.com/check
```

```
echo '{"word":"dog","lang":"en","style":"wordup"}' | http POST localhost:3000/define
echo '{"word":"dog","lang":"en","style":"wordup"}' | http POST https://lexify.lexidrift.com/define
```

current deployment flow

locally

```
make build-image
make push-image
```

on server

```
ssh root@188.245.164.95
```

call

```
docker pull registry.preciselab.space/lexi-drift-lexify
```

then

https://dockage.lexidrift.com/ and reload

connect ssh by zerotrust

https://one.dash.cloudflare.com/416275d8b658f8f343bf49806950ad25/networks/tunnels/cfd_tunnel/c9a98c1a-2063-4ff4-bf0f-5706733fb045/edit?tab=publicHostname
## Authorization and rate limits

Every POST endpoint requires one of:

- `Authorization: Bearer <jwt>` — user token issued by api.lexidrift.com (HS256, same `JWT_SECRET`, issuer `api.lexidrift.com`); a raw token without `Bearer` is accepted too,
- `X-Service-Token: <SERVICE_TOKEN>` — server-to-server calls (api.lexidrift.com, batch scripts); not rate limited.

Without it the endpoint answers `401`. Users are limited per user id and per IP (`429` with `Retry-After`).

| env | meaning |
| --- | --- |
| `JWT_SECRET` | required — the service refuses to start without it |
| `SERVICE_TOKEN` | shared secret for internal callers (same value in api.lexidrift.com `.env`) |
| `LEXIFY_LIMIT_USER` | per-user limits, e.g. `20/60s,300/1d` |
| `LEXIFY_LIMIT_IP` | per-IP limits, e.g. `40/60s,600/1d` |
