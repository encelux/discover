import { getArtist, type ArtistPlaylist, type RelatedArtist } from "./artist";
import {
  getStoredArtist,
  getStoredArtistsBatch,
  queryRelated,
  upsertArtist,
  upsertRelatedData,
  type Env,
  type TrackMetaInput,
} from "./db";
import {
  ALLOWED_ORIGIN,
  ARTIST_ID_RE,
  CORS_HEADERS,
  YOUTUBE_ID_RE,
  json,
} from "./utils";

interface ExecutionContextLike {
  waitUntil(promise: Promise<unknown>): void;
}

const MAX_RELATED_BODY_BYTES = 8 * 1024;
const MAX_RELATED_ITEMS = 12;
const MAX_SEED_IDS = 30;

function getEdgeCache(): Cache | null {
  try {
    return typeof caches !== "undefined" && (caches as any).default
      ? (caches as any).default
      : null;
  } catch {
    return null;
  }
}

function sanitizeOptionalNumber(raw: unknown): number | undefined {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return undefined;
  return Math.floor(n);
}

function sanitizeString(raw: unknown, maxLen: number): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, maxLen);
}

function parseTrackMeta(raw: Record<string, unknown>, id: string): TrackMetaInput {
  return {
    id,
    title: sanitizeString(raw.title, 200),
    author: sanitizeString(raw.author, 120),
    authorId: sanitizeString(raw.authorId, 64),
    lengthSeconds: sanitizeOptionalNumber(raw.lengthSeconds),
    genre: sanitizeString(raw.genre, 40),
    viewCount: sanitizeOptionalNumber(raw.viewCount),
    likeCount: sanitizeOptionalNumber(raw.likeCount),
    published: sanitizeOptionalNumber(raw.published),
    authorVerified:
      typeof raw.authorVerified === "boolean" ? raw.authorVerified : undefined,
    aiMade: typeof raw.aiMade === "boolean" ? raw.aiMade : undefined,
  };
}

export default {
  async fetch(
    request: Request,
    env: Env = {},
    ctx?: ExecutionContextLike,
  ): Promise<Response> {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const origin = request.headers.get("Origin");
    const referer = request.headers.get("Referer");
    const isAllowed =
      origin === ALLOWED_ORIGIN ||
      Boolean(referer && referer.startsWith(`${ALLOWED_ORIGIN}/`));

    if (!isAllowed) {
      return json({ error: "Forbidden" }, 403, { "Cache-Control": "no-store" });
    }

    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/api\//, "/").replace(/\/+$/, "") || "/";

    if (path === "/") {
      return json(
        {
          service: "discover",
          runtime:
            typeof (globalThis as any).Bun !== "undefined"
              ? `bun ${(globalThis as any).Bun.version}`
              : "cloudflare-workers",
          d1: Boolean(env.DISCOVER_DB),
          endpoints: [
            "GET /artist?id=<UC...>",
            "GET /featured?artistIds=<UC1,UC2>&limit=20",
            "GET /related?ids=<id1,id2>&limit=20&minWeight=1",
            "POST /related",
          ],
        },
        200,
        { "Cache-Control": "no-store" },
      );
    }

    // --- /artist (Edge cache -> D1 7d -> YTM InnerTube) ---
    if (path === "/artist") {
      if (request.method !== "GET") {
        return json({ error: "Method Not Allowed" }, 405);
      }

      const id = url.searchParams.get("id")?.trim() || "";
      if (!ARTIST_ID_RE.test(id)) {
        return json({ error: "Invalid artist id" }, 400, {
          "Cache-Control": "no-store",
        });
      }

      const secret = request.headers.get("x-discover-secret") || "";
      const refresh =
        url.searchParams.get("refresh") === "1" &&
        Boolean(env.ADMIN_SECRET) &&
        secret === env.ADMIN_SECRET;

      const cacheControl =
        "public, max-age=86400, s-maxage=86400, stale-while-revalidate=86400";
      const canonicalReq = new Request(`${url.origin}/artist?id=${id}`);
      const edgeCache = getEdgeCache();

      // 1. Cloudflare edge cache (canonical key ignores extra query params)
      if (!refresh && edgeCache) {
        try {
          const cached = await edgeCache.match(canonicalReq);
          if (cached) {
            const headers = new Headers(cached.headers);
            headers.set("Access-Control-Allow-Origin", ALLOWED_ORIGIN);
            headers.set("Vary", "Origin");
            headers.set("X-Cache", "EDGE-HIT");
            return new Response(cached.body, {
              status: cached.status,
              statusText: cached.statusText,
              headers,
            });
          }
        } catch (err) {
          console.warn("[edge-cache] match failed:", err);
        }
      }

      // 2. D1 persistent store
      const stored = await getStoredArtist(env.DISCOVER_DB, id);
      if (!refresh && stored?.isFresh) {
        const response = json(stored.data, 200, {
          "Cache-Control": cacheControl,
          "X-Cache": "D1-HIT",
        });
        if (edgeCache && ctx?.waitUntil) {
          ctx.waitUntil(edgeCache.put(canonicalReq, response.clone()));
        }
        return response;
      }

      // 3. Upstream YouTube Music InnerTube
      try {
        const data = await getArtist(id);
        const response = json(data, 200, {
          "Cache-Control": cacheControl,
          "X-Cache": "MISS",
        });

        const tasks: Promise<unknown>[] = [];
        if (env.DISCOVER_DB) tasks.push(upsertArtist(env.DISCOVER_DB, data));
        if (edgeCache) {
          tasks.push(edgeCache.put(canonicalReq, response.clone()));
        }
        if (tasks.length && ctx?.waitUntil) {
          ctx.waitUntil(Promise.all(tasks));
        } else if (tasks.length) {
          await Promise.all(tasks);
        }

        return response;
      } catch (err: any) {
        if (stored) {
          return json(stored.data, 200, {
            "Cache-Control": "public, max-age=300",
            "X-Cache": "D1-STALE",
          });
        }

        const status =
          typeof err?.status === "number" && err.status >= 400 && err.status < 600
            ? err.status
            : 500;
        return json(
          { error: err?.message || "Failed to fetch artist" },
          status,
          { "Cache-Control": "no-store" },
        );
      }
    }

    // --- /featured (D1 batch read -> lazy YTM fill -> smarter playlists + relatedArtists) ---
    if (path === "/featured") {
      if (request.method !== "GET") {
        return json({ error: "Method Not Allowed" }, 405);
      }

      const artistIds = Array.from(
        new Set(
          (url.searchParams.get("artistIds") || "")
            .split(",")
            .map((s) => s.trim())
            .filter((s) => ARTIST_ID_RE.test(s)),
        ),
      ).slice(0, 20);

      const limit = Math.max(
        1,
        Math.min(30, Number(url.searchParams.get("limit")) || 20),
      );

      if (!artistIds.length) {
        return json(
          { featuredPlaylists: [], artists: [], relatedArtists: [] },
          200,
          { "Cache-Control": "no-store" },
        );
      }

      const canonicalKey = [...artistIds].sort().join(",");
      const canonicalReq = new Request(
        `${url.origin}/featured?artistIds=${canonicalKey}&limit=${limit}`,
      );
      const edgeCache = getEdgeCache();
      if (edgeCache) {
        try {
          const cached = await edgeCache.match(canonicalReq);
          if (cached) {
            const headers = new Headers(cached.headers);
            headers.set("Access-Control-Allow-Origin", ALLOWED_ORIGIN);
            headers.set("Vary", "Origin");
            headers.set("X-Cache", "EDGE-HIT");
            return new Response(cached.body, {
              status: cached.status,
              statusText: cached.statusText,
              headers,
            });
          }
        } catch {}
      }

      const storedMap = await getStoredArtistsBatch(env.DISCOVER_DB, artistIds);
      const resolved = new Map<string, Awaited<ReturnType<typeof getArtist>>>();
      const missing: string[] = [];

      for (const id of artistIds) {
        const hit = storedMap.get(id);
        if (hit?.isFresh) {
          resolved.set(id, hit.data);
        } else {
          if (hit) resolved.set(id, hit.data); // stale fallback
          missing.push(id);
        }
      }

      // Fetch up to 5 missing/stale artists per request to stay fast & avoid bursts.
      const toFetch = missing.slice(0, 5);
      const writeTasks: Promise<unknown>[] = [];
      if (toFetch.length) {
        await Promise.allSettled(
          toFetch.map(async (id) => {
            try {
              const fresh = await getArtist(id);
              resolved.set(id, fresh);
              if (env.DISCOVER_DB) {
                writeTasks.push(upsertArtist(env.DISCOVER_DB, fresh));
              }
            } catch {}
          }),
        );
      }

      // 1. Artists array for ArtistCarousel (preserving caller's order)
      const artists = artistIds
        .map((id) => resolved.get(id))
        .filter((a): a is NonNullable<typeof a> => Boolean(a && a.name))
        .map((a) => ({
          id: a.id,
          name: a.name,
          img: a.img,
          type: "artist" as const,
        }))
        .slice(0, limit);

      // 2. Shared "Featured on" playlists ranked by overlap count across favorite artists
      const playlistMap = new Map<
        string,
        { playlist: ArtistPlaylist; count: number; order: number }
      >();
      artistIds.forEach((id, idx) => {
        const artist = resolved.get(id);
        if (!artist?.featuredOn?.length) return;
        for (const p of artist.featuredOn) {
          if (!p?.id) continue;
          const existing = playlistMap.get(p.id);
          if (existing) existing.count++;
          else playlistMap.set(p.id, { playlist: p, count: 1, order: idx });
        }
      });

      const featuredPlaylists = [...playlistMap.values()]
        .sort((a, b) => b.count - a.count || a.order - b.order)
        .slice(0, 12)
        .sort((a, b) => a.order - b.order)
        .map((entry) => entry.playlist);

      // 3. Collaborative relatedArtists (exclude artists already in caller's list)
      const seedSet = new Set(artistIds);
      const relatedMap = new Map<
        string,
        { artist: RelatedArtist; count: number; order: number }
      >();
      artistIds.forEach((id, idx) => {
        const artist = resolved.get(id);
        if (!artist?.relatedArtists?.length) return;
        for (const rel of artist.relatedArtists) {
          if (!rel?.id || seedSet.has(rel.id)) continue;
          const existing = relatedMap.get(rel.id);
          if (existing) existing.count++;
          else relatedMap.set(rel.id, { artist: rel, count: 1, order: idx });
        }
      });

      const relatedArtists = [...relatedMap.values()]
        .sort((a, b) => b.count - a.count || a.order - b.order)
        .slice(0, 12)
        .map((entry) => entry.artist);

      const response = json(
        { featuredPlaylists, artists, relatedArtists },
        200,
        {
          "Cache-Control":
            "public, max-age=3600, s-maxage=3600, stale-while-revalidate=1800",
          "X-Cache": toFetch.length ? "D1-PARTIAL" : "D1-HIT",
        },
      );

      if (edgeCache) writeTasks.push(edgeCache.put(canonicalReq, response.clone()));
      if (writeTasks.length && ctx?.waitUntil) {
        ctx.waitUntil(Promise.all(writeTasks));
      } else if (writeTasks.length) {
        await Promise.all(writeTasks);
      }

      return response;
    }

    // --- /related (GET query / POST ingest for Invidious recommendedVideos) ---
    if (path === "/related") {
      if (!env.DISCOVER_DB) {
        return json(
          request.method === "GET"
            ? { items: [] }
            : { ok: false, error: "D1 not configured" },
          request.method === "GET" ? 200 : 503,
          { "Cache-Control": "no-store" },
        );
      }

      if (request.method === "GET") {
        const rawIds = [
          ...(url.searchParams.get("ids") || "").split(","),
          url.searchParams.get("id") || "",
        ]
          .map((s) => s.trim())
          .filter((s) => YOUTUBE_ID_RE.test(s));

        const uniqueIds = Array.from(new Set(rawIds)).sort().slice(0, MAX_SEED_IDS);
        if (!uniqueIds.length) {
          return json({ items: [] }, 200, { "Cache-Control": "no-store" });
        }

        const limit = Math.max(
          1,
          Math.min(50, Number(url.searchParams.get("limit")) || 20),
        );
        const minWeight = Math.max(
          1,
          Math.min(10, Number(url.searchParams.get("minWeight")) || 1),
        );

        const canonicalReq = new Request(
          `${url.origin}/related?ids=${uniqueIds.join(",")}&limit=${limit}&minWeight=${minWeight}`,
        );
        const edgeCache = getEdgeCache();
        if (edgeCache) {
          try {
            const cached = await edgeCache.match(canonicalReq);
            if (cached) {
              const headers = new Headers(cached.headers);
              headers.set("Access-Control-Allow-Origin", ALLOWED_ORIGIN);
              headers.set("Vary", "Origin");
              headers.set("X-Cache", "EDGE-HIT");
              return new Response(cached.body, {
                status: cached.status,
                statusText: cached.statusText,
                headers,
              });
            }
          } catch {}
        }

        const items = await queryRelated(
          env.DISCOVER_DB,
          uniqueIds,
          limit,
          minWeight,
        );
        const response = json({ items }, 200, {
          "Cache-Control": "public, max-age=300, s-maxage=300",
          "X-Cache": "D1-QUERY",
        });
        if (edgeCache && ctx?.waitUntil) {
          ctx.waitUntil(edgeCache.put(canonicalReq, response.clone()));
        }
        return response;
      }

      if (request.method === "POST") {
        if (env.INGEST_SECRET) {
          const secret = request.headers.get("x-discover-secret") || "";
          if (secret !== env.INGEST_SECRET) {
            return json({ error: "Forbidden" }, 403, {
              "Cache-Control": "no-store",
            });
          }
        }

        const contentLength = Number(request.headers.get("Content-Length") || 0);
        if (contentLength > MAX_RELATED_BODY_BYTES) {
          return json({ error: "Payload too large" }, 413, {
            "Cache-Control": "no-store",
          });
        }

        const rawTextBody = await request.text();
        if (rawTextBody.length > MAX_RELATED_BODY_BYTES) {
          return json({ error: "Payload too large" }, 413, {
            "Cache-Control": "no-store",
          });
        }

        let body: Record<string, unknown>;
        try {
          const parsed = JSON.parse(rawTextBody);
          if (!parsed || typeof parsed !== "object") throw new Error("not object");
          body = parsed as Record<string, unknown>;
        } catch {
          return json({ error: "Invalid JSON" }, 400, {
            "Cache-Control": "no-store",
          });
        }

        const srcId = typeof body.id === "string" ? body.id.trim() : "";
        if (!YOUTUBE_ID_RE.test(srcId)) {
          return json({ error: "Invalid video id" }, 400, {
            "Cache-Control": "no-store",
          });
        }

        const rawRelated = Array.isArray(body.related) ? body.related : [];
        const seen = new Set<string>();
        const relatedIds: string[] = [];
        const relatedMeta: TrackMetaInput[] = [];

        for (const item of rawRelated) {
          if (relatedIds.length >= MAX_RELATED_ITEMS) break;
          if (typeof item === "string") {
            const dst = item.trim();
            if (YOUTUBE_ID_RE.test(dst) && dst !== srcId && !seen.has(dst)) {
              seen.add(dst);
              relatedIds.push(dst);
            }
          } else if (item && typeof item === "object") {
            const obj = item as Record<string, unknown>;
            const dst = typeof obj.id === "string" ? obj.id.trim() : "";
            if (YOUTUBE_ID_RE.test(dst) && dst !== srcId && !seen.has(dst)) {
              seen.add(dst);
              relatedIds.push(dst);
              const meta = parseTrackMeta(obj, dst);
              if (meta.title) relatedMeta.push(meta);
            }
          }
        }

        if (!relatedIds.length) {
          return json({ error: "No valid related ids" }, 400, {
            "Cache-Control": "no-store",
          });
        }

        const srcMeta = parseTrackMeta(body, srcId);
        const edgesStored = await upsertRelatedData(
          env.DISCOVER_DB,
          srcMeta,
          relatedIds,
          relatedMeta,
        );

        return json({ ok: true, id: srcId, edgesStored }, 200, {
          "Cache-Control": "no-store",
        });
      }

      return json({ error: "Method Not Allowed" }, 405);
    }

    return json({ error: "Not Found" }, 404);
  },
};
