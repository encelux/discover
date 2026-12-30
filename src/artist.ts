import {
  formatDuration,
  formatThumbnailId,
  getThumbnail,
  rawText,
  walkRaw,
} from "./utils";

export interface ArtistSong {
  id: string;
  title: string;
  author: string;
  authorId: string;
  duration: string;
  albumId: string;
  type: "song";
  subtext: string;
}

export interface ArtistAlbum {
  id: string;
  name: string;
  img: string;
  year: string;
  type: "album";
  author: string;
}

export interface ArtistPlaylist {
  id: string;
  name: string;
  img: string;
  author: string;
  type: "playlist";
}

export interface RelatedArtist {
  id: string;
  name: string;
  img: string;
  subscribers: string;
  type: "artist";
}

export interface ArtistResponse {
  id: string;
  name: string;
  img: string;
  items: ArtistSong[];
  albums: ArtistAlbum[];
  eps: ArtistAlbum[];
  featuredOn: ArtistPlaylist[];
  relatedArtists: RelatedArtist[];
  type: "artist";
}

const YTM_BROWSE_URL =
  "https://music.youtube.com/youtubei/v1/browse?prettyPrint=false";
const DISCOGRAPHY_PAGE = "MUSIC_PAGE_TYPE_ARTIST_DISCOGRAPHY";

async function ytmBrowse(body: Record<string, unknown>): Promise<any> {
  const res = await fetch(YTM_BROWSE_URL, {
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
      ...body,
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    const err: any = new Error(
      `YTM browse failed with status ${res.status}: ${errText.slice(0, 300)}`,
    );
    err.status = res.status;
    throw err;
  }

  return res.json();
}

function getHeaderInfo(payload: any): { name: string; thumbnails: any[] } {
  const h = payload?.header;
  const header =
    h?.musicImmersiveHeaderRenderer ||
    h?.musicVisualHeaderRenderer ||
    h?.musicHeaderRenderer;

  if (!header) return { name: "", thumbnails: [] };

  const name = rawText(header.title);
  const thumbnails =
    header.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails ||
    header.foregroundThumbnail?.musicThumbnailRenderer?.thumbnail
      ?.thumbnails ||
    header.thumbnail?.thumbnails ||
    [];

  return { name, thumbnails };
}

function getSections(payload: any): any[] {
  return (
    payload?.contents?.singleColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer
      ?.content?.sectionListRenderer?.contents || []
  );
}

function findCarouselContents(
  sections: any[],
  titleMatch: (t: string) => boolean,
): any[] {
  const section = sections.find((s) => {
    const headerTitle = rawText(
      s?.musicCarouselShelfRenderer?.header
        ?.musicCarouselShelfBasicHeaderRenderer?.title,
    );
    return headerTitle && titleMatch(headerTitle);
  });
  return section?.musicCarouselShelfRenderer?.contents || [];
}

function parseSongItem(
  item: any,
  artistName: string,
  artistId: string,
): ArtistSong | null {
  const videoId =
    item?.playlistItemData?.videoId ||
    item?.overlay?.musicItemThumbnailOverlayRenderer?.content
      ?.musicPlayButtonRenderer?.playNavigationEndpoint?.watchEndpoint
      ?.videoId ||
    "";
  if (!videoId) return null;

  const title = rawText(
    item?.flexColumns?.[0]?.musicResponsiveListItemFlexColumnRenderer?.text,
  );
  const col1Runs: any[] =
    item?.flexColumns?.[1]?.musicResponsiveListItemFlexColumnRenderer?.text
      ?.runs || [];
  const col2Runs: any[] =
    item?.flexColumns?.[2]?.musicResponsiveListItemFlexColumnRenderer?.text
      ?.runs || [];

  const artistRun = col1Runs.find((r) =>
    r?.navigationEndpoint?.browseEndpoint?.browseId?.startsWith("UC"),
  );
  const albumRun = [...col1Runs, ...col2Runs].find((r) =>
    r?.navigationEndpoint?.browseEndpoint?.browseId?.startsWith("MPRE"),
  );
  const viewsText = [...col1Runs, ...col2Runs]
    .map((r) => r?.text?.trim() || "")
    .find((t) => /\bviews?\b|\bplays?\b/i.test(t));

  let duration = "";
  for (const col of item?.fixedColumns || []) {
    const t = rawText(col?.musicResponsiveListItemFixedColumnRenderer?.text);
    if (/^(\d+:)?\d+:\d+$/.test(t.trim())) {
      duration = t.trim();
      break;
    }
  }
  if (!duration) {
    duration =
      [...col1Runs, ...col2Runs]
        .map((r) => r?.text?.trim() || "")
        .find((t) => /^(\d+:)?\d+:\d+$/.test(t)) || "";
  }

  const albumName = albumRun?.text || "";
  const subtext =
    albumName + (viewsText ? (albumName ? " • " : "") + viewsText : "");

  return {
    id: videoId,
    title: title || "Unknown",
    author: artistRun?.text || artistName,
    authorId: artistRun?.navigationEndpoint?.browseEndpoint?.browseId || artistId,
    duration: formatDuration(duration),
    albumId: albumRun?.navigationEndpoint?.browseEndpoint?.browseId || "",
    type: "song",
    subtext,
  };
}

function findAllSongsEndpoint(
  sections: any[],
): { browseId: string; params?: string } | null {
  for (const s of sections) {
    const shelf = s?.musicShelfRenderer;
    if (!shelf) continue;
    const title = rawText(shelf.title).toLowerCase();
    if (!title.includes("songs")) continue;
    const endpoint =
      shelf.bottomEndpoint?.browseEndpoint ||
      shelf.title?.runs?.[0]?.navigationEndpoint?.browseEndpoint;
    if (endpoint?.browseId) {
      return {
        browseId: endpoint.browseId,
        params: endpoint.params ? decodeURIComponent(endpoint.params) : undefined,
      };
    }
  }
  return null;
}

function findDiscographyEndpoint(
  payload: unknown,
): { browseId: string; params: string } | null {
  let found: { browseId: string; params: string } | null = null;
  walkRaw(payload, (node) => {
    const endpoint = node.browseEndpoint;
    if (found || !endpoint?.browseId || !endpoint?.params) return;
    const pageType =
      endpoint.browseEndpointContextSupportedConfigs
        ?.browseEndpointContextMusicConfig?.pageType;
    if (pageType === DISCOGRAPHY_PAGE) {
      found = { browseId: endpoint.browseId, params: endpoint.params };
    }
  });
  return found;
}

function findChipContinuation(payload: unknown, label: RegExp): string | null {
  let found: string | null = null;
  walkRaw(payload, (node) => {
    if (found || !node.chipCloudChipRenderer) return;
    const chip = node.chipCloudChipRenderer;
    if (!label.test(rawText(chip.text))) return;
    found =
      chip.navigationEndpoint?.browseSectionListReloadEndpoint?.continuation
        ?.reloadContinuationData?.continuation || null;
  });
  return found;
}

function mapDiscographyRow(row: any, author: string) {
  const subtitle = rawText(row.subtitle);
  return {
    kind: /^(Album|EP|Single)\b/.exec(subtitle)?.[1] || "Album",
    album: {
      id: row.navigationEndpoint?.browseEndpoint?.browseId || "",
      name: rawText(row.title),
      img: formatThumbnailId(
        getThumbnail(
          row.thumbnailRenderer?.musicThumbnailRenderer?.thumbnail
            ?.thumbnails || [],
        ),
      ),
      year: row.year || /\b(?:19|20)\d{2}\b/.exec(subtitle)?.[0] || "",
      type: "album" as const,
      author,
    },
  };
}

function parseFeaturedOn(sections: any[], fallbackName: string): ArtistPlaylist[] {
  const contents = findCarouselContents(sections, (t) => {
    const lower = t.toLowerCase();
    return lower === "featured on" || lower.includes("featured");
  });

  return contents
    .map((entry): ArtistPlaylist | null => {
      const row = entry?.musicTwoRowItemRenderer;
      if (!row) return null;
      const rawId: string = row.navigationEndpoint?.browseEndpoint?.browseId || "";
      const id = rawId.startsWith("VL") ? rawId.slice(2) : rawId;
      if (!id) return null;

      let author = rawText(row.subtitle) || fallbackName || "YouTube Music";
      if (author.trim().toLowerCase() === "playlist • youtube music") {
        author = "";
      }

      const thumbs =
        row.thumbnailRenderer?.musicThumbnailRenderer?.thumbnail?.thumbnails || [];

      return {
        id,
        name: rawText(row.title),
        img: formatThumbnailId(getThumbnail(thumbs)),
        author,
        type: "playlist",
      };
    })
    .filter((p): p is ArtistPlaylist => p !== null);
}

function parseRelatedArtists(sections: any[]): RelatedArtist[] {
  const contents = findCarouselContents(sections, (t) => {
    const lower = t.toLowerCase();
    return (
      lower.includes("fans might also like") || lower.includes("similar")
    );
  });

  return contents
    .map((entry): RelatedArtist | null => {
      const row = entry?.musicTwoRowItemRenderer;
      if (!row) return null;
      const id: string = row.navigationEndpoint?.browseEndpoint?.browseId || "";
      if (!id) return null;

      const thumbs =
        row.thumbnailRenderer?.musicThumbnailRenderer?.thumbnail?.thumbnails || [];

      return {
        id,
        name: rawText(row.title),
        img: formatThumbnailId(getThumbnail(thumbs)),
        subscribers: rawText(row.subtitle),
        type: "artist",
      };
    })
    .filter((a): a is RelatedArtist => a !== null);
}

async function getDiscography(
  artistPayload: any,
  author: string,
): Promise<{ albums: ArtistAlbum[]; eps: ArtistAlbum[] } | null> {
  const endpoint = findDiscographyEndpoint(artistPayload);
  if (!endpoint) return null;

  const discography = {
    browseId: endpoint.browseId,
    params: decodeURIComponent(endpoint.params),
  };
  const page = await ytmBrowse(discography);

  const albumsToken = findChipContinuation(page, /^Albums$/);
  if (!albumsToken) return null;
  const singlesToken = findChipContinuation(page, /^Singles/);

  const collectRows = (payload: unknown) => {
    const mapped: ReturnType<typeof mapDiscographyRow>[] = [];
    walkRaw(payload, (node) => {
      if (node.musicTwoRowItemRenderer) {
        mapped.push(mapDiscographyRow(node.musicTwoRowItemRenderer, author));
      }
    });
    return mapped;
  };

  const [albumsPage, singlesPage] = await Promise.all([
    ytmBrowse({ ...discography, continuation: albumsToken }),
    singlesToken
      ? ytmBrowse({ ...discography, continuation: singlesToken })
      : null,
  ]);

  return {
    albums: collectRows(albumsPage).map((r) => r.album),
    eps: singlesPage
      ? collectRows(singlesPage)
          .filter((r) => r.kind === "EP")
          .map((r) => r.album)
      : [],
  };
}

export async function getArtist(id: string): Promise<ArtistResponse> {
  const artistPayload = await ytmBrowse({ browseId: id });
  const { name, thumbnails } = getHeaderInfo(artistPayload);
  const sections = getSections(artistPayload);

  // 1. Songs (try full "All songs" playlist/browse page, fall back to top songs shelf)
  let rawSongs: any[] = [];
  const allSongsEndpoint = findAllSongsEndpoint(sections);
  if (allSongsEndpoint) {
    try {
      const songsPayload = await ytmBrowse(allSongsEndpoint);
      walkRaw(songsPayload, (node) => {
        if (node.musicResponsiveListItemRenderer) {
          rawSongs.push(node.musicResponsiveListItemRenderer);
        }
      });
    } catch (e) {
      console.error(`Failed to fetch all songs for ${id}:`, e);
    }
  }
  if (!rawSongs.length) {
    const songsShelf = sections.find((s) =>
      rawText(s?.musicShelfRenderer?.title).toLowerCase().includes("songs"),
    )?.musicShelfRenderer;
    rawSongs = (songsShelf?.contents || [])
      .map((c: any) => c?.musicResponsiveListItemRenderer)
      .filter(Boolean);
  }

  const items: ArtistSong[] = rawSongs
    .map((node) => parseSongItem(node, name, id))
    .filter((i): i is ArtistSong => i !== null);

  // 2. Discography (full Albums & EPs lists, fall back to top-level carousels)
  let albums: ArtistAlbum[] = [];
  let eps: ArtistAlbum[] = [];
  try {
    const discography = await getDiscography(artistPayload, name);
    if (discography) {
      albums = discography.albums;
      eps = discography.eps;
    }
  } catch (e) {
    console.error(`Failed to load discography for ${id}:`, e);
  }

  if (!albums.length) {
    albums = findCarouselContents(sections, (t) => t === "Albums")
      .map((e) => e?.musicTwoRowItemRenderer)
      .filter(Boolean)
      .map((row) => mapDiscographyRow(row, name).album);

    eps = findCarouselContents(
      sections,
      (t) => t === "Singles" || t.includes("Singles"),
    )
      .map((e) => e?.musicTwoRowItemRenderer)
      .filter(Boolean)
      .map((row) => mapDiscographyRow(row, name))
      .filter((r) => r.kind === "EP")
      .map((r) => r.album);
  }

  // 3. Featured on playlists & Related artists
  const featuredOn = parseFeaturedOn(sections, name);
  const relatedArtists = parseRelatedArtists(sections);

  return {
    id,
    name,
    img: formatThumbnailId(getThumbnail(thumbnails)),
    items,
    albums,
    eps,
    featuredOn,
    relatedArtists,
    type: "artist",
  };
}
