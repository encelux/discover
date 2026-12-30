# discover

Zero-dependency Discovery API for ytify, compatible with both **Bun** and **Cloudflare Workers**.

## Endpoints

- `GET /` — health & runtime info
- `GET /artist?id=<browseId>` — fetches artist metadata, songs, albums, and EPs from YouTube Music InnerTube (`music.youtube.com/youtubei/v1/browse`).

## Run locally with Bun

```bash
bun run dev
# Test:
curl "http://localhost:3000/artist?id=UC_x5XG1OV2P6uZZ5FSM9Ttw"
```

## Run / deploy with Cloudflare Workers

```bash
bun run cf:dev
bun run cf:deploy
```
