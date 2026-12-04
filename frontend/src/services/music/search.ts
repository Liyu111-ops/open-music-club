import { safeCoverUrl, FALLBACK_COVER } from '../../shared/music.ts';
import { formatDurationMs } from '../../shared/format.ts';
import type { SearchItem, SearchKind } from '../../shared/music.ts';
import {
  isPlaybackQuality,
  type PlaybackQuality,
  type PlaybackSource,
} from '../../shared/playback-quality.ts';
export { safeCoverUrl } from '../../shared/music.ts';
export type { SearchItem, SearchKind, SearchSource } from '../../shared/music.ts';

type SearchResponse = { ok: boolean; status: number; json(): Promise<unknown> };
export type SearchFetcher = (
  url: string,
  options: { credentials: 'same-origin'; signal?: AbortSignal },
) => Promise<SearchResponse>;

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nonempty(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function positiveId(value: unknown): string | null {
  const id = String(value ?? '');
  return /^[1-9]\d*$/.test(id) ? id : null;
}

function artistNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((artist) => nonempty(record(artist)?.name))
    .filter((name): name is string => Boolean(name));
}

function durationText(value: unknown): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return '—';
  return formatDurationMs(value);
}

function releaseYear(value: unknown): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return '—';
  const year = new Date(value).getUTCFullYear();
  return year >= 1900 && year <= 2100 ? String(year) : '—';
}

export function toLocalSearchItems(tracks: unknown): SearchItem[] {
  if (!Array.isArray(tracks)) return [];
  const songs: SearchItem[] = [];
  const albums = new Map<string, SearchItem & { count: number }>();
  const artists = new Map<string, SearchItem & { count: number }>();

  for (const value of tracks) {
    const track = record(value);
    if (!track) continue;
    const sourceId = positiveId(track.sourceId);
    const title = nonempty(track.title);
    if (!sourceId || !title) continue;
    const artist = artistNames(track.artists).join('、') || '未知艺术家';
    const album = nonempty(record(track.album)?.name);
    const coverUrl = safeCoverUrl(track.coverUrl);
    const uploader = nonempty(record(track.uploadedBy)?.nickname);
    songs.push({
      key: `local:${sourceId}`,
      kind: 'song',
      source: 'local',
      sourceId,
      title,
      artist,
      album: album || '未归档',
      coverUrl,
      duration: durationText(track.durationMs),
      year: '—',
      description: uploader ? `由 ${uploader} 上传的本地音乐。` : '社区成员上传的本地音乐。',
    });

    if (album) {
      const groupKey = `${artist.toLocaleLowerCase()}\u0000${album.toLocaleLowerCase()}`;
      const existing = albums.get(groupKey);
      if (existing) {
        existing.count += 1;
        if (existing.coverUrl === FALLBACK_COVER && coverUrl !== FALLBACK_COVER)
          existing.coverUrl = coverUrl;
      } else
        albums.set(groupKey, {
          key: `local:album:${encodeURIComponent(groupKey)}`,
          kind: 'album',
          source: 'local',
          sourceId,
          title: album,
          artist,
          album,
          coverUrl,
          duration: '—',
          year: '—',
          description: '',
          count: 1,
        });
    }

    for (const name of artistNames(track.artists)) {
      const groupKey = name.toLocaleLowerCase();
      const existing = artists.get(groupKey);
      if (existing) {
        existing.count += 1;
        if (existing.coverUrl === FALLBACK_COVER && coverUrl !== FALLBACK_COVER)
          existing.coverUrl = coverUrl;
      } else
        artists.set(groupKey, {
          key: `local:artist:${encodeURIComponent(groupKey)}`,
          kind: 'artist',
          source: 'local',
          sourceId,
          title: name,
          artist: name,
          album: '—',
          coverUrl,
          duration: '—',
          year: '—',
          description: '',
          count: 1,
        });
    }
  }

  return [
    ...songs,
    ...Array.from(albums.values(), ({ count, ...item }) => ({
      ...item,
      description: `${count} 首本地曲目。`,
    })),
    ...Array.from(artists.values(), ({ count, ...item }) => ({
      ...item,
      description: `${count} 首本地曲目。`,
    })),
  ];
}

export function toNeteaseSearchItems(body: unknown, kind: SearchKind): SearchItem[] {
  const result = record(record(body)?.result);
  const key = kind === 'song' ? 'songs' : kind === 'album' ? 'albums' : 'artists';
  const entries = result?.[key];
  if (!Array.isArray(entries)) return [];

  return entries.flatMap((value): SearchItem[] => {
    const item = record(value);
    const sourceId = positiveId(item?.id);
    const title = nonempty(item?.name);
    if (!item || !sourceId || !title) return [];
    const album = record(item.al) || record(item.album);
    const names = artistNames(item.ar || item.artists);
    const artist =
      nonempty(record(item.artist)?.name) ||
      names.join('、') ||
      (kind === 'artist' ? title : '未知艺术家');
    const albumName = kind === 'album' ? title : nonempty(album?.name) || '—';
    const albumId =
      kind === 'song' ? (positiveId(album?.id) ?? positiveId(record(item.album)?.id)) : null;
    const picture = kind === 'song' ? album?.picUrl || item.picUrl : item.picUrl || item.img1v1Url;
    return [
      {
        key: `netease:${kind}:${sourceId}`,
        kind,
        source: 'netease',
        sourceId,
        title,
        artist,
        album: albumName,
        ...(albumId ? { albumId } : {}),
        coverUrl: safeCoverUrl(picture),
        duration: kind === 'song' ? durationText(item.dt ?? item.duration) : '—',
        year: releaseYear(item.publishTime ?? album?.publishTime),
        description:
          kind === 'song'
            ? '来自网易云音乐的歌曲检索结果。'
            : kind === 'album'
              ? '来自网易云音乐的专辑检索结果。'
              : '来自网易云音乐的歌手检索结果。',
      },
    ];
  });
}

export async function fetchLocalSearchItems(
  fetcher: SearchFetcher = window.fetch.bind(window) as SearchFetcher,
  signal?: AbortSignal,
): Promise<SearchItem[]> {
  const response = await fetcher('/api/local/music', { credentials: 'same-origin', signal });
  if (!response.ok)
    throw new Error(response.status === 401 ? '登录已失效，请重新登录' : '本地音乐暂时无法加载');
  const body = record(await response.json());
  if (body?.success !== true || !Array.isArray(body.tracks))
    throw new Error('本地音乐暂时无法加载');
  return toLocalSearchItems(body.tracks);
}

// 补齐当前页缺图的网易云歌曲，已有封面和本地来源保持原样。
export async function completeNeteaseSongCovers(
  items: SearchItem[],
  fetcher: SearchFetcher,
  signal?: AbortSignal,
): Promise<SearchItem[]> {
  const assertActive = () => {
    if (signal?.aborted) throw signal.reason ?? new DOMException('搜索已取消', 'AbortError');
  };
  const needsCover = (item: SearchItem) =>
    item.kind === 'song' && item.source === 'netease' && item.coverUrl === FALLBACK_COVER;
  assertActive();
  const missing = new Set(items.filter(needsCover).map((item) => item.sourceId));
  if (!missing.size) return items;
  try {
    const ids = [...missing].join(',');
    const response = await fetcher(`/api/netease/song/detail?ids=${encodeURIComponent(ids)}`, {
      credentials: 'same-origin',
      signal,
    });
    assertActive();
    if (!response.ok) return items;
    const details = record(await response.json());
    assertActive();
    if (details?.code !== 200 || !Array.isArray(details.songs)) return items;
    const supplements = new Map<string, Pick<SearchItem, 'coverUrl' | 'albumId'>>();
    for (const value of details.songs) {
      const detail = record(value);
      const id = positiveId(detail?.id);
      if (id && missing.has(id)) {
        const album = record(detail?.al) ?? record(detail?.album);
        const albumId = positiveId(album?.id) ?? positiveId(record(detail?.album)?.id);
        supplements.set(id, {
          coverUrl: safeCoverUrl(album?.picUrl),
          ...(albumId ? { albumId } : {}),
        });
      }
    }
    return items.map((item) =>
      needsCover(item) ? { ...item, ...supplements.get(item.sourceId) } : item,
    );
  } catch (error) {
    if (signal?.aborted) throw error;
    // 可选封面失败不丢弃已获取的歌曲，继续使用安全占位图。
    return items;
  }
}

export async function resolvePlaybackSource(
  item: Pick<SearchItem, 'kind' | 'source' | 'sourceId'>,
  fetcher: SearchFetcher = globalThis.fetch.bind(globalThis) as SearchFetcher,
  signal?: AbortSignal,
  quality: PlaybackQuality = 'standard',
): Promise<PlaybackSource> {
  const id = positiveId(item.sourceId);
  if (item.kind !== 'song' || !id) throw new Error('当前项目暂不可播放');
  if (item.source === 'local') return { url: `/api/local/music/${id}/stream`, level: null };
  if (item.source !== 'netease') throw new Error('当前项目暂不可播放');

  const response = await fetcher(`/api/netease/song/url/v1?id=${id}&level=${quality}`, {
    credentials: 'same-origin',
    signal,
  });
  if (!response.ok)
    throw new Error(response.status === 401 ? '登录已失效，请重新登录' : '歌曲暂不可播放');
  const body = record(await response.json());
  const data = Array.isArray(body?.data) ? record(body.data[0]) : null;
  const address = nonempty(data?.url);
  if (body?.code !== 200 || !address) throw new Error('歌曲暂不可播放');
  try {
    const url = new URL(address);
    if (
      url.username ||
      url.password ||
      !['http:', 'https:'].includes(url.protocol) ||
      !(url.hostname === 'music.126.net' || url.hostname.endsWith('.music.126.net'))
    ) {
      throw new Error('歌曲暂不可播放');
    }
    url.protocol = 'https:';
    const level = data?.level;
    return {
      url: url.href,
      level: isPlaybackQuality(level) || level === 'higher' || level === 'dolby' ? level : null,
    };
  } catch {
    throw new Error('歌曲暂不可播放');
  }
}
