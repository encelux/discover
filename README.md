# discover

Zero-dependency Discovery API for ytify, compatible with both **Bun** and **Cloudflare Workers** + **Cloudflare D1**.

## Endpoints

- `GET /` — health, runtime, and D1 binding status
- `GET /artist?id=<UC...>` — returns `{ id, name, img, items, albums, eps, featuredOn, relatedArtists, type: "artist" }`
  - Cache order: Edge cache (canonical key `/artist?id=<id>`, 24h) → D1 `artists` (7-day TTL, `D1-STALE` fallback) → YouTube Music InnerTube.
  - `?refresh=1` requires `x-discover-secret` matching `ADMIN_SECRET`.
- `POST /related` — zero-credit ingest for Invidious `recommendedVideos[]` edges + optional played-video metadata (`track_meta`).
  - Strict 11-char ID validation, max 12 unique edges per call, rejects self-loops, 8 KB body cap.
  - Optionally gated by `INGEST_SECRET` via `x-discover-secret`.
- `GET /related?ids=<id1,id2>&limit=20&minWeight=1` — returns ranked 1-hop related items joined with `track_meta` (cached 5 min on edge with sorted canonical key).

## Security

- CORS and `Origin`/`Referer` strictly restricted to `https://ytify.pp.ua`.
- D1 schema ([migrations/0001_init.sql](migrations/0001_init.sql)) stores `artists`, `track_meta`, and `related_edges` (no playback URLs, no credits).

## Run / deploy

```bash
bun run dev
bun run cf:deploy
```
