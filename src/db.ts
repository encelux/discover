import type { ArtistResponse } from "./artist";

export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<unknown>;
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike;
  batch?(statements: D1PreparedStatementLike[]): Promise<unknown>;
}

export interface Env {
  DISCOVER_DB?: D1DatabaseLike;
  ADMIN_SECRET?: string;
  INGEST_SECRET?: string;
}

export interface TrackMetaInput {
  id: string;
  title?: string;
  author?: string;
  authorId?: string;
  lengthSeconds?: number;
  genre?: string;
  viewCount?: number;
  likeCount?: number;
  published?: number;
  authorVerified?: boolean;
  aiMade?: boolean;
}

export interface RelatedEdgeRow {
  id: string;
  weight: number;
  score: number;
  title: string | null;
  author: string | null;
  author_id: string | null;
  length_s: number | null;
  genre: string | null;
  views: number | null;
  likes: number | null;
  published: number | null;
  verified: number | null;
  ai_made: number | null;
}

export const ARTIST_TTL_SEC = 7 * 24 * 60 * 60; // 7 days

export interface StoredArtist {
  data: ArtistResponse;
  updatedAt: number;
  isFresh: boolean;
}

export async function getStoredArtist(
  db: D1DatabaseLike | undefined,
  id: string,
): Promise<StoredArtist | null> {
  if (!db) return null;
  try {
    const row = await db
      .prepare("SELECT data_json, updated_at FROM artists WHERE id = ?1")
      .bind(id)
      .first<{ data_json: string; updated_at: number }>();

    if (!row?.data_json) return null;
    const data = JSON.parse(row.data_json) as ArtistResponse;
    const nowSec = Math.floor(Date.now() / 1000);
    return {
      data,
      updatedAt: row.updated_at,
      isFresh: nowSec - row.updated_at < ARTIST_TTL_SEC,
    };
  } catch (err) {
    console.warn("[d1] getStoredArtist failed:", err);
    return null;
  }
}

export async function getStoredArtistsBatch(
  db: D1DatabaseLike | undefined,
  ids: string[],
): Promise<Map<string, StoredArtist>> {
  const map = new Map<string, StoredArtist>();
  if (!db || !ids.length) return map;
  const placeholders = ids.map((_, i) => `?${i + 1}`).join(",");
  try {
    const res = await db
      .prepare(
        `SELECT id, data_json, updated_at FROM artists WHERE id IN (${placeholders})`,
      )
      .bind(...ids)
      .all<{ id: string; data_json: string; updated_at: number }>();
    const nowSec = Math.floor(Date.now() / 1000);
    for (const row of res.results || []) {
      if (!row?.id || !row?.data_json) continue;
      map.set(row.id, {
        data: JSON.parse(row.data_json) as ArtistResponse,
        updatedAt: row.updated_at,
        isFresh: nowSec - row.updated_at < ARTIST_TTL_SEC,
      });
    }
  } catch (err) {
    console.warn("[d1] getStoredArtistsBatch failed:", err);
  }
  return map;
}

export async function upsertArtist(
  db: D1DatabaseLike | undefined,
  artist: ArtistResponse,
): Promise<void> {
  if (!db || !artist.id) return;
  try {
    const nowSec = Math.floor(Date.now() / 1000);
    await db
      .prepare(
        `INSERT INTO artists (id, name, img, data_json, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           img = excluded.img,
           data_json = excluded.data_json,
           updated_at = excluded.updated_at`,
      )
      .bind(artist.id, artist.name, artist.img, JSON.stringify(artist), nowSec)
      .run();
  } catch (err) {
    console.warn("[d1] upsertArtist failed:", err);
  }
}

export async function upsertRelatedData(
  db: D1DatabaseLike | undefined,
  src: TrackMetaInput,
  relatedIds: string[],
  relatedMeta: TrackMetaInput[] = [],
): Promise<number> {
  if (!db || !src.id) return 0;
  const nowSec = Math.floor(Date.now() / 1000);
  const stmts: D1PreparedStatementLike[] = [];

  if (src.title) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO track_meta
            (id, title, author, author_id, length_s, genre, views, likes, published, verified, ai_made, updated_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
           ON CONFLICT(id) DO UPDATE SET
             title = excluded.title,
             author = excluded.author,
             author_id = CASE WHEN excluded.author_id != '' THEN excluded.author_id ELSE track_meta.author_id END,
             length_s = CASE WHEN excluded.length_s > 0 THEN excluded.length_s ELSE track_meta.length_s END,
             genre = COALESCE(excluded.genre, track_meta.genre),
             views = COALESCE(excluded.views, track_meta.views),
             likes = COALESCE(excluded.likes, track_meta.likes),
             published = COALESCE(excluded.published, track_meta.published),
             verified = COALESCE(excluded.verified, track_meta.verified),
             ai_made = COALESCE(excluded.ai_made, track_meta.ai_made),
             updated_at = excluded.updated_at`,
        )
        .bind(
          src.id,
          src.title,
          src.author || "",
          src.authorId || "",
          src.lengthSeconds || 0,
          src.genre ?? null,
          src.viewCount ?? null,
          src.likeCount ?? null,
          src.published ?? null,
          typeof src.authorVerified === "boolean"
            ? src.authorVerified
              ? 1
              : 0
            : null,
          typeof src.aiMade === "boolean" ? (src.aiMade ? 1 : 0) : null,
          nowSec,
        ),
    );
  }

  for (const r of relatedMeta) {
    if (!r.id || !r.title) continue;
    stmts.push(
      db
        .prepare(
          `INSERT INTO track_meta
            (id, title, author, author_id, length_s, updated_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6)
           ON CONFLICT(id) DO NOTHING`,
        )
        .bind(
          r.id,
          r.title,
          r.author || "",
          r.authorId || "",
          r.lengthSeconds || 0,
          nowSec,
        ),
    );
  }

  for (const dst of relatedIds) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO related_edges (src, dst, weight, last_seen)
           VALUES (?1, ?2, 1, ?3)
           ON CONFLICT(src, dst) DO UPDATE SET
             weight = related_edges.weight + 1,
             last_seen = excluded.last_seen`,
        )
        .bind(src.id, dst, nowSec),
    );
  }

  if (!stmts.length) return 0;
  try {
    if (typeof db.batch === "function") {
      await db.batch(stmts);
    } else {
      for (const s of stmts) await s.run();
    }
    return relatedIds.length;
  } catch (err) {
    console.warn("[d1] upsertRelatedData failed:", err);
    return 0;
  }
}

export async function queryRelated(
  db: D1DatabaseLike | undefined,
  seedIds: string[],
  limit = 20,
  minWeight = 1,
) {
  if (!db || !seedIds.length) return [];
  const safeLimit = Math.max(1, Math.min(50, limit));
  const safeMinWeight = Math.max(1, minWeight);
  const placeholders = seedIds.map((_, i) => `?${i + 1}`).join(",");
  const excludeStart = seedIds.length + 1;
  const excludePlaceholders = seedIds
    .map((_, i) => `?${excludeStart + i}`)
    .join(",");
  const minWeightIdx = seedIds.length * 2 + 1;
  const limitIdx = minWeightIdx + 1;

  try {
    const res = await db
      .prepare(
        `SELECT
           e.dst AS id,
           SUM(e.weight) AS weight,
           COUNT(DISTINCT e.src) AS score,
           m.title,
           m.author,
           m.author_id,
           m.length_s,
           m.genre,
           m.views,
           m.likes,
           m.published,
           m.verified,
           m.ai_made
         FROM related_edges e
         LEFT JOIN track_meta m ON m.id = e.dst
         WHERE e.src IN (${placeholders})
           AND e.dst NOT IN (${excludePlaceholders})
         GROUP BY e.dst
         HAVING SUM(e.weight) >= ?${minWeightIdx}
         ORDER BY score DESC, weight DESC, MAX(e.last_seen) DESC
         LIMIT ?${limitIdx}`,
      )
      .bind(...seedIds, ...seedIds, safeMinWeight, safeLimit)
      .all<RelatedEdgeRow>();

    return (res.results || []).map((r) => ({
      id: r.id,
      weight: Number(r.weight) || 1,
      score: Number(r.score) || 1,
      ...(r.title ? { title: r.title } : {}),
      ...(r.author ? { author: r.author } : {}),
      ...(r.author_id ? { authorId: r.author_id } : {}),
      ...(typeof r.length_s === "number" ? { lengthSeconds: r.length_s } : {}),
      ...(r.genre ? { genre: r.genre } : {}),
      ...(typeof r.views === "number" ? { viewCount: r.views } : {}),
      ...(typeof r.likes === "number" ? { likeCount: r.likes } : {}),
      ...(typeof r.published === "number" ? { published: r.published } : {}),
      ...(typeof r.verified === "number"
        ? { authorVerified: r.verified === 1 }
        : {}),
      ...(typeof r.ai_made === "number" ? { aiMade: r.ai_made === 1 } : {}),
    }));
  } catch (err) {
    console.warn("[d1] queryRelated failed:", err);
    return [];
  }
}
