import type { MusicItem } from '../../shared/music.ts';
import {
  isPlaybackQuality,
  qualityLabel,
  type ActualPlaybackQuality,
  type PlaybackQuality,
  type PlaybackSource,
} from '../../shared/playback-quality.ts';
import { changeAudioSource } from './media-source.ts';

const preferenceKey = 'omc:netease-playback-quality';

function readPreference(): PlaybackQuality {
  try {
    const stored = window.localStorage.getItem(preferenceKey);
    if (isPlaybackQuality(stored)) return stored;
  } catch {
    // 当前环境无可用存储时，使用标准音质。
  }
  return 'standard';
}

export type PlaybackResolver = (
  track: MusicItem,
  signal: AbortSignal,
  quality: PlaybackQuality,
) => Promise<PlaybackSource | string>;

export function createPlaybackQuality(
  audio: HTMLAudioElement,
  resolve: PlaybackResolver,
  resetAnalysis: () => void,
  update: () => void,
) {
  let preferred = readPreference();
  let actual: ActualPlaybackQuality | null = null;
  let notice = '';
  let pending: AbortController | null = null;
  let replacing = false;

  async function resolveSource(track: MusicItem, signal: AbortSignal) {
    const result = await resolve(track, signal, preferred);
    return typeof result === 'string' ? { url: result, level: null } : result;
  }

  function rememberSource(track: MusicItem | null, source?: PlaybackSource) {
    actual = track?.source === 'netease' ? (source?.level ?? null) : null;
    notice = actual && actual !== preferred ? `网易云返回了${qualityLabel(actual)}音质` : '';
    if (track?.source === 'netease' && !actual && preferred !== 'standard') {
      notice = '网易云未返回实际音质';
    }
  }

  function cancel() {
    pending?.abort();
    if (pending) notice = '音质偏好将在下一首网易云歌曲生效';
    pending = null;
    replacing = false;
  }

  async function choose(level: PlaybackQuality, track: MusicItem | null) {
    if (pending || !isPlaybackQuality(level)) return;
    preferred = level;
    try {
      window.localStorage.setItem(preferenceKey, level);
    } catch {
      // 存储不可用时，偏好仍用于当前会话。
    }

    if (track?.source !== 'netease' || !audio.src) {
      notice = '音质偏好将在下一首网易云歌曲生效';
      update();
      return;
    }
    if (actual === level) {
      notice = '';
      update();
      return;
    }

    const controller = new AbortController();
    pending = controller;
    notice = '正在切换音质…';
    update();
    try {
      const source = await resolveSource(
        track,
        AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      );
      if (controller.signal.aborted) return;
      if (source.level && source.level !== level) {
        notice = '这首歌未提供该音质，仍使用原音质';
        return;
      }
      replacing = true;
      await changeAudioSource(audio, source.url, controller.signal, resetAnalysis);
      if (controller.signal.aborted) return;
      rememberSource(track, source);
    } catch {
      if (!controller.signal.aborted) notice = '音质切换失败，仍使用原音质';
    } finally {
      if (pending === controller) {
        pending = null;
        replacing = false;
        update();
      }
    }
  }

  return {
    snapshot: () => ({ preferred, actual, notice, switching: pending !== null }),
    replacing: () => replacing,
    resolveSource,
    rememberSource,
    choose,
    cancel,
  };
}

export type PlaybackQualityState = ReturnType<ReturnType<typeof createPlaybackQuality>['snapshot']>;
