import type { ArtistResponse } from "./artist";

export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  run(): Promise<unknown>;
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike;
}

export interface Env {
  DISCOVER_DB?: D1DatabaseLike;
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
