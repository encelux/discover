import { getArtist } from "./artist";
import { CORS_HEADERS, json } from "./utils";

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
    _env?: unknown,
    ctx?: ExecutionContextLike,
  ): Promise<Response> {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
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

      const edgeCache = getEdgeCache();
      if (edgeCache) {
        try {
          const cached = await edgeCache.match(request);
          if (cached) {
            const headers = new Headers(cached.headers);
            headers.set("Access-Control-Allow-Origin", "*");
            headers.set("CF-Cache-Status", "HIT");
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

      try {
        const data = await getArtist(id);
        const response = json(data, 200, {
          "Cache-Control":
            "public, max-age=86400, s-maxage=86400, stale-while-revalidate=86400",
        });

        if (edgeCache && ctx?.waitUntil) {
          ctx.waitUntil(edgeCache.put(request, response.clone()));
        }

        return response;
      } catch (err: any) {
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
