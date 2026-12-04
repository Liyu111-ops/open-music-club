import { toLocalSearchItems, toNeteaseSearchItems } from '../../services/music/search.ts';
import { safeCoverUrl, type MusicItem, type TrackReference } from '../../shared/music.ts';
import type { RoomPlayback, RoomPlaybackInput } from './protocol.ts';

const QUEUE_KEY = 'omc.listening-room.queue';

export async function loadRoomTrack(reference: TrackReference, signal: AbortSignal) {
  if (reference.source === 'local') {
    const response = await fetch(`/api/local/music/${encodeURIComponent(reference.sourceId)}`, {
      credentials: 'same-origin',
      cache: 'no-store',
      signal,
    });
    if (!response.ok) throw new Error('本地歌曲暂时不可用');
    const data = await response.json();
    return toLocalSearchItems([data?.track]).find(
      (item) => item.kind === 'song' && item.sourceId === reference.sourceId,
    );
  }
  const query = new URLSearchParams({ ids: reference.sourceId });
  const response = await fetch(`/api/netease/song/detail?${query}`, {
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
  });
  if (!response.ok) throw new Error('网易云歌曲暂时不可用');
  const data = await response.json();
  return toNeteaseSearchItems({ result: { songs: data?.songs } }, 'song').find(
    (item) => item.sourceId === reference.sourceId,
  );
}

export function isRoomTrack(track: TrackReference | null | undefined, ref: TrackReference) {
  return track?.source === ref.source && track.sourceId === ref.sourceId;
}

export function toRoomPlayback(state: {
  track: MusicItem | null;
  paused: boolean;
  currentTime: number;
}): RoomPlaybackInput {
  const track = state.track?.kind === 'song' ? state.track : null;
  return {
    track: track ? { source: track.source, sourceId: track.sourceId } : null,
    playing: Boolean(track && !state.paused),
    positionMs:
      track && Number.isFinite(state.currentTime)
        ? Math.max(0, Math.round(state.currentTime * 1000))
        : 0,
  };
}

export function roomPosition(playback: RoomPlayback, serverNow: number) {
  const elapsed = playback.playing ? Math.max(0, serverNow - playback.anchorTimeMs) : 0;
  return (playback.positionMs + elapsed) / 1000;
}

export function restoreRoomQueue(roomId: string): MusicItem[] {
  try {
    const saved = JSON.parse(sessionStorage.getItem(QUEUE_KEY) || 'null');
    if (saved?.roomId !== roomId || !Array.isArray(saved.tracks)) return [];
    return saved.tracks.slice(0, 500).flatMap((track: MusicItem | null) => {
      if (
        !track ||
        track.kind !== 'song' ||
        !['local', 'netease'].includes(track.source) ||
        typeof track.sourceId !== 'string' ||
        !/^[1-9]\d{0,15}$/.test(track.sourceId) ||
        !['key', 'title', 'artist', 'album', 'duration', 'year', 'description'].every(
          (field) => typeof track[field as keyof MusicItem] === 'string',
        )
      )
        return [];
      return [{ ...track, coverUrl: safeCoverUrl(track.coverUrl) }];
    });
  } catch {
    return [];
  }
}

export function saveRoomQueue(roomId: string, tracks: readonly MusicItem[]) {
  try {
    sessionStorage.setItem(QUEUE_KEY, JSON.stringify({ roomId, tracks }));
  } catch {
    // 浏览器拒绝临时存储时，当前页面的独立队列仍可使用。
  }
}

export function clearRoomQueue(roomId?: string) {
  try {
    const saved = JSON.parse(sessionStorage.getItem(QUEUE_KEY) || 'null');
    if (!roomId || saved?.roomId === roomId) sessionStorage.removeItem(QUEUE_KEY);
  } catch {
    // 无法访问临时存储时无需清理当前页面之外的数据。
  }
}
