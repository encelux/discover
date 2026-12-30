-- Artist response cache (includes items, albums, eps, featuredOn, relatedArtists)
CREATE TABLE IF NOT EXISTS artists (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  img TEXT NOT NULL DEFAULT '',
  data_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Lightweight metadata index for related-streams discovery (plan-discovery.md)
CREATE TABLE IF NOT EXISTS track_meta (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  author TEXT NOT NULL,
  author_id TEXT NOT NULL DEFAULT '',
  length_s INTEGER NOT NULL DEFAULT 0,
  genre TEXT,
  views INTEGER,
  likes INTEGER,
  published INTEGER,
  verified INTEGER,
  ai_made INTEGER,
  updated_at INTEGER NOT NULL
);

-- Persistent source -> related video edges (plan-discovery.md)
CREATE TABLE IF NOT EXISTS related_edges (
  src TEXT NOT NULL,
  dst TEXT NOT NULL,
  weight INTEGER NOT NULL DEFAULT 1,
  last_seen INTEGER NOT NULL,
  PRIMARY KEY (src, dst)
);

CREATE INDEX IF NOT EXISTS idx_related_edges_dst ON related_edges (dst);
