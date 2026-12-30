import { getArtist } from "./artist";
import { getStoredArtist, upsertArtist, type Env } from "./db";
import { ALLOWED_ORIGIN, CORS_HEADERS, json } from "./utils";

interface ExecutionContextLike {
  waitUntil(promise: Promise<unknown>): void;
}

function getEdgeCache(): Cache | null {
  try {
    return typeof caches !== "undefined" && (caches as any).default
      ? (caches as any).default
      : null;
  } catch {
    return null;
  }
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
          endpoints: ["GET /artist?id=<browseId>"],
        },
        200,
        { "Cache-Control": "no-store" },
      );
    }

    if (path === "/artist") {
      if (request.method !== "GET") {
        return json({ error: "Method Not Allowed" }, 405);
      }

      const id = url.searchParams.get("id")?.trim();
      if (!id) {
        return json({ error: "Missing id parameter" }, 400);
      }

      const refresh = url.searchParams.get("refresh") === "1";
      const cacheControl =
        "public, max-age=86400, s-maxage=86400, stale-while-revalidate=86400";
      const edgeCache = getEdgeCache();

      // 1. Cloudflare edge cache
      if (!refresh && edgeCache) {
        try {
          const cached = await edgeCache.match(request);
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
          ctx.waitUntil(edgeCache.put(request, response.clone()));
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
        if (edgeCache && !refresh) {
          tasks.push(edgeCache.put(request, response.clone()));
        }
        if (tasks.length && ctx?.waitUntil) {
          ctx.waitUntil(Promise.all(tasks));
        } else if (tasks.length) {
          await Promise.all(tasks);
        }

        return response;
      } catch (err: any) {
        // Stale-if-error fallback from D1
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

    return json({ error: "Not Found" }, 404);
  },
};
