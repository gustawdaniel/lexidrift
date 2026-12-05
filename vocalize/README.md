
```bash
echo '{"text":"dog","lang":"en","style":"gtts"}' | http POST localhost:4000/speak
```

or

```bash
echo '{"text":"dog","lang":"en","style":"gtts"}' | http POST vocalize.lexidrift.com/speak
```
## Authorization and rate limits

Every POST endpoint requires one of:

- `Authorization: Bearer <jwt>` — user token issued by api.lexidrift.com (HS256, same `JWT_SECRET`, issuer `api.lexidrift.com`); a raw token without `Bearer` is accepted too,
- `X-Service-Token: <SERVICE_TOKEN>` — server-to-server calls (api.lexidrift.com, batch scripts); not rate limited.

Without it the endpoint answers `401`. Users are limited per user id and per IP (`429` with `Retry-After`).

| env | meaning |
| --- | --- |
| `JWT_SECRET` | required — the service refuses to start without it |
| `SERVICE_TOKEN` | shared secret for internal callers (same value in api.lexidrift.com `.env`) |
| `VOCALIZE_LIMIT_USER` | per-user limits, e.g. `20/60s,300/1d` |
| `VOCALIZE_LIMIT_IP` | per-IP limits, e.g. `40/60s,600/1d` |
