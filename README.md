# discover

Minimal, zero-dependency album search test API compatible with both **Bun** and **Cloudflare Workers**.

## Endpoints

- `GET /` — health & runtime info
- `GET /search-albums?q=<query>` — searches YouTube Music albums via InnerTube (`music.youtube.com/youtubei/v1/search`)
- `GET /search?q=<query>&f=album` — alias for `/search-albums`
- Append `&raw=1` to include the raw InnerTube response payload.

## Run locally with Bun

```bash
bun run dev
# Test:
curl "http://localhost:3000/search-albums?q=daft+punk"
```

## Run / deploy with Cloudflare Workers

```bash
bun run cf:dev
bun run cf:deploy
```
