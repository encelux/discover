# discover

Zero-dependency Discovery API for ytify, compatible with both **Bun** and **Cloudflare Workers** (+ optional **Cloudflare D1**).

## Endpoints

- `GET /` — health, runtime, and D1 binding status
- `GET /artist?id=<browseId>` — returns `{ id, name, img, items, albums, eps, featuredOn, relatedArtists, type: "artist" }`
  - Cache order: Edge cache (`caches.default`) → D1 `artists` (7-day TTL, stale-if-error fallback) → YouTube Music InnerTube.
  - Append `&refresh=1` to bypass cache.

## Run locally with Bun

```bash
bun run dev
curl "http://localhost:3000/artist?id=UC_kRDKYrUlrbtrSiyu5Tflg"
```

## Cloudflare D1 setup

```bash
wrangler d1 create ytify-discover
# Paste database_id into wrangler.toml and uncomment [[d1_databases]]
wrangler d1 migrations apply ytify-discover --remote
bun run cf:deploy
```

The schema ([migrations/0001_init.sql](migrations/0001_init.sql)) creates:
- `artists` — full serialized artist responses (`items`, `albums`, `eps`, `featuredOn`, `relatedArtists`)
- `track_meta` — metadata index for `plan-discovery.md`
- `related_edges` — persistent `src -> dst` related-streams graph with reverse index on `dst`
