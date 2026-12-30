export const ALLOWED_ORIGIN = "https://ytify.pp.ua";

export const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, x-discover-secret",
  Vary: "Origin",
};

export const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/;
export const ARTIST_ID_RE = /^UC[A-Za-z0-9_-]{22}$/;

export function json(
  data: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...CORS_HEADERS,
      "Content-Type": "application/json; charset=utf-8",
      ...extraHeaders,
    },
  });
}

export function getThumbnail(
  thumbnails: { url?: string; width?: number }[] = [],
): string {
  if (!thumbnails.length) return "";
  let best = thumbnails[0];
  for (const t of thumbnails) {
    if ((t?.width ?? 0) > (best?.width ?? 0)) best = t;
  }
  return best?.url || "";
}

export function getThumbnailId(url?: string): string {
  if (!url) return "";
  const fullUrl = url.startsWith("//") ? `https:${url}` : url;

  if (fullUrl.includes("/vi/")) {
    return fullUrl.split("/vi/")[1]?.split("/")[0] || "";
  }

  try {
    const urlObj = new URL(fullUrl);
    if (!AVATAR_HOST.test(urlObj.hostname)) return "";

    const segments = urlObj.pathname.split("/").filter(Boolean);
    const id = segments.pop()?.split("=")[0] || "";
    if (!id) return "";

    return segments.length ? "/" + [...segments, id].join("/") : id;
  } catch {
    return fullUrl.split("/").pop()?.split("=")[0] || "";
  }
}

export function formatThumbnailId(rawUrl?: string): string {
  if (!rawUrl) return "";
  const id = getThumbnailId(rawUrl);
  if (!id || id.includes("maxresdefault")) return "";
  if (/^[a-zA-Z0-9_-]{11}$/.test(id)) return id;
  return id.startsWith("/") ? id : "/" + id;
}

export function formatDuration(durationText?: string): string {
  if (durationText?.length === 4) durationText = "0" + durationText;
  return durationText || "00:00";
}

export function walkRaw(node: unknown, visit: (node: any) => void): void {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const child of node) walkRaw(child, visit);
    return;
  }
  visit(node);
  for (const child of Object.values(node)) walkRaw(child, visit);
}

export function rawText(node?: {
  simpleText?: string;
  runs?: { text?: string }[];
}): string {
  if (!node) return "";
  if (typeof node.simpleText === "string") return node.simpleText;
  if (Array.isArray(node.runs)) {
    return node.runs.map((run) => run?.text || "").join("");
  }
  return "";
}

const AVATAR_HOST = /(^|\.)(googleusercontent\.com|ggpht\.com)$/;
