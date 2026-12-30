export interface AlbumResult {
  id: string;
  name: string;
  author: string;
  year: string;
  playlistId: string;
  img: string;
  type: "album";
}

const YTM_SEARCH_URL =
  "https://music.youtube.com/youtubei/v1/search?prettyPrint=false";

// YouTube Music InnerTube search filter params for "Albums"
const ALBUM_SEARCH_PARAMS = "EgWKAQIYAWoKEAMQBBAJEAoQBQ==";

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      ...CORS_HEADERS,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function getRunsText(node: any): string {
  if (!node) return "";
  if (typeof node.simpleText === "string") return node.simpleText;
  if (Array.isArray(node.runs)) {
    return node.runs.map((r: any) => r?.text ?? "").join("");
  }
  return "";
}

function parseAlbums(payload: any): AlbumResult[] {
  const sections: any[] =
    payload?.contents?.tabbedSearchResultsRenderer?.tabs?.[0]?.tabRenderer
      ?.content?.sectionListRenderer?.contents ?? [];

  const albums: AlbumResult[] = [];

  for (const section of sections) {
    const items: any[] = section?.musicShelfRenderer?.contents ?? [];
    for (const entry of items) {
      const item = entry?.musicResponsiveListItemRenderer;
      if (!item) continue;

      const browseId: string =
        item?.navigationEndpoint?.browseEndpoint?.browseId ?? "";
      if (!browseId) continue;

      const title = getRunsText(
        item?.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text,
      );
      const subtitleRuns: any[] =
        item?.flexColumns?.[1]?.musicResponsiveListItemFlexColumnRenderer?.text
          ?.runs ?? [];

      const authorRun = subtitleRuns.find((r) =>
        r?.navigationEndpoint?.browseEndpoint?.browseId?.startsWith("UC"),
      );
      const yearRun = subtitleRuns.find(
        (r) => typeof r?.text === "string" && /^\d{4}$/.test(r.text.trim()),
      );

      const menuItems: any[] =
        item?.menu?.menuRenderer?.items ?? [];
      const playlistId: string =
        item?.overlay?.musicItemThumbnailOverlayRenderer?.content
          ?.musicPlayButtonRenderer?.playNavigationEndpoint?.watchPlaylistEndpoint
          ?.playlistId ??
        menuItems.find((m) =>
          m?.menuNavigationItemRenderer?.navigationEndpoint?.watchPlaylistEndpoint?.playlistId?.startsWith(
            "OLAK",
          ),
        )?.menuNavigationItemRenderer?.navigationEndpoint?.watchPlaylistEndpoint
          ?.playlistId ??
        "";

      const thumbnails: any[] =
        item?.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails ?? [];
      const bestThumb = thumbnails.reduce(
        (best, cur) => ((cur?.width ?? 0) > (best?.width ?? 0) ? cur : best),
        thumbnails[0],
      );

      albums.push({
        id: browseId,
        name: title || "Unknown",
        author: authorRun?.text || "Unknown Artist",
        year: yearRun?.text?.trim() || "",
        playlistId,
        img: bestThumb?.url || "",
        type: "album",
      });
    }
  }

  return albums;
}

async function searchAlbums(query: string, includeRaw: boolean) {
  const startedAt = Date.now();
  const res = await fetch(YTM_SEARCH_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      Origin: "https://music.youtube.com",
      Referer: "https://music.youtube.com/",
    },
    body: JSON.stringify({
      context: {
        client: {
          clientName: "WEB_REMIX",
          clientVersion: "1.20250101.01.00",
          hl: "en",
          gl: "US",
        },
      },
      query,
      params: ALBUM_SEARCH_PARAMS,
    }),
  });

  const elapsedMs = Date.now() - startedAt;
  const text = await res.text();

  if (!res.ok) {
    return json(
      {
        ok: false,
        query,
        youtubeStatus: res.status,
        elapsedMs,
        error: text.slice(0, 500),
      },
      res.status >= 400 && res.status < 600 ? res.status : 502,
    );
  }

  let payload: any;
  try {
    payload = JSON.parse(text);
  } catch {
    return json(
      {
        ok: false,
        query,
        youtubeStatus: res.status,
        elapsedMs,
        error: "Invalid JSON from YouTube Music",
      },
      502,
    );
  }

  const albums = parseAlbums(payload);
  return json({
    ok: true,
    query,
    youtubeStatus: res.status,
    elapsedMs,
    count: albums.length,
    albums,
    ...(includeRaw ? { raw: payload } : {}),
  });
}

export default {
  async fetch(request: Request): Promise<Response> {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/api\//, "/").replace(/\/+$/, "") || "/";

    if (path === "/") {
      return json({
        service: "discover",
        runtime:
          typeof (globalThis as any).Bun !== "undefined"
            ? `bun ${(globalThis as any).Bun.version}`
            : "cloudflare-workers",
        endpoints: [
          "GET /search-albums?q=<query>",
          "GET /search?q=<query>&f=album",
        ],
      });
    }

    if (path === "/search-albums" || path === "/search") {
      const q = url.searchParams.get("q")?.trim();
      const f = url.searchParams.get("f");

      if (path === "/search" && f && f !== "album") {
        return json({ error: "Only f=album is supported" }, 400);
      }

      if (!q) {
        return json({ error: "Missing q parameter" }, 400);
      }

      const includeRaw = url.searchParams.get("raw") === "1";
      try {
        return await searchAlbums(q, includeRaw);
      } catch (err: any) {
        return json(
          { ok: false, query: q, error: err?.message || "Internal error" },
          500,
        );
      }
    }

    return json({ error: "Not Found" }, 404);
  },
};
