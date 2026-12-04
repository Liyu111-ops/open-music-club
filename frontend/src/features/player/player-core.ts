import { createAudioAnalysis } from './audio-analysis';
import { createState } from '../../shared/state.ts';
import type { MusicItem } from '../../shared/music.ts';
import type { MusicQueue } from '../queue/model.ts';
import type { PlaybackQuality } from '../../shared/playback-quality.ts';
import { waitForMetadata } from './media-source.ts';
import {
  createPlaybackQuality,
  type PlaybackQualityState,
  type PlaybackResolver,
} from './playback-quality.ts';

export type PlayerState = Readonly<{
  track: MusicItem | null;
  restored: boolean;
  paused: boolean;
  currentTime: number;
  duration: number;
  volume: number;
  error: string | null;
  quality: PlaybackQualityState;
}>;
export type PlayerController = ReturnType<typeof createPlayerController>;

type RoomMode =
  | { role: 'member' }
  | {
      role: 'host';
      queue: MusicQueue;
      onPlayback(state: PlayerState): void;
      onQueueChange?(tracks: readonly MusicItem[]): void;
    };

// 认证后的应用会话创建一次；页面只使用动作和状态，不持有音频元素。
export function createPlayerController(options: {
  queue: MusicQueue;
  resolveUrl: PlaybackResolver;
  createAudio?: () => HTMLAudioElement;
  onPlayed?: (track: MusicItem) => void | Promise<void>;
}) {
  const audio = options.createAudio?.() ?? new Audio();
  audio.crossOrigin = 'anonymous';
  const analysis = createAudioAnalysis(audio);
  audio.preload = 'none';
  audio.volume = 0.62;
  let track: MusicItem | null = null,
    request = 0,
    disposed = false;
  let pending: AbortController | null = null;
  let error: string | null = null;
  let restored = false;
  let started = false;
  let room: RoomMode | null = null;
  let personalTrack: MusicItem | null = null;
  let seekTimer: ReturnType<typeof setTimeout> | undefined;
  const quality = createPlaybackQuality(audio, options.resolveUrl, analysis.reset, () => update());
  const snapshot = (): PlayerState => ({
    track,
    restored,
    paused: restored || audio.paused,
    currentTime: restored ? 0 : audio.currentTime,
    duration: restored ? NaN : audio.duration,
    volume: audio.volume,
    error,
    quality: quality.snapshot(),
  });
  const state = createState(snapshot());
  const update = () => {
    if (!disposed) state.set(snapshot());
  };
  const cancel = () => {
    request++;
    pending?.abort();
    pending = null;
    quality.cancel();
  };
  const publish = () => {
    clearTimeout(seekTimer);
    if (room?.role === 'host') room.onPlayback(snapshot());
  };
  const currentQueue = () => (room?.role === 'host' ? room.queue : options.queue);
  const clearTrack = () => {
    cancel();
    audio.pause();
    analysis.reset();
    audio.removeAttribute('src');
    track = null;
    quality.rememberSource(null);
    restored = false;
    started = false;
    error = null;
    update();
  };
  async function startAudio(current: number, selected: MusicItem) {
    await audio.play();
    if (disposed || current !== request || track !== selected || started) return;
    started = true;
    try {
      // 只报告首次成功开播，记录失败不能中断音频。
      void Promise.resolve(options.onPlayed?.(selected)).catch(() => undefined);
    } catch {
      /* 附属记录不替代播放器自身的错误状态。 */
    }
  }
  async function play(next: MusicItem) {
    if (disposed || room?.role === 'member') return;
    const preparation = analysis.prepare();
    // 立即接住恢复失败，避免等待取址时产生未处理的 Promise。
    const prepared = preparation.then(
      () => null,
      () => new Error('音频上下文无法恢复，请再次点击播放。'),
    );
    cancel();
    const current = request,
      controller = new AbortController();
    pending = controller;
    try {
      const source = await quality.resolveSource(next, controller.signal);
      if (disposed || current !== request) return;
      const preparationError = await prepared;
      if (disposed || current !== request) return;
      if (preparationError) throw preparationError;
      audio.pause();
      analysis.reset();
      audio.src = source.url;
      track = next;
      quality.rememberSource(next, source);
      restored = false;
      started = false;
      error = null;
      update();
      await startAudio(current, next);
      if (!disposed && current === request) publish();
    } finally {
      if (pending === controller) pending = null;
    }
  }
  const next = async () => {
    if (room?.role === 'member') return;
    const item = track && currentQueue().next(track.key);
    if (item) return play(item);
    publish();
  };
  const previous = async () => {
    if (room?.role === 'member') return;
    const item = track && currentQueue().previous(track.key);
    if (item) await play(item);
  };
  async function applyRoomPlayback(
    nextTrack: MusicItem | null,
    playing: boolean,
    targetSeconds: () => number,
  ) {
    if (disposed || !room) return;
    if (!nextTrack) return clearTrack();
    const sameTrack =
      !restored &&
      !audio.error &&
      track?.source === nextTrack.source &&
      track.sourceId === nextTrack.sourceId &&
      Boolean(audio.getAttribute('src'));
    if (!sameTrack || !playing) audio.pause();
    cancel();
    const current = request;
    const controller = new AbortController();
    pending = controller;
    try {
      if (!sameTrack) {
        const source = await quality.resolveSource(nextTrack, controller.signal);
        if (disposed || current !== request) return;
        analysis.reset();
        audio.preload = 'metadata';
        audio.src = source.url;
        track = nextTrack;
        quality.rememberSource(nextTrack, source);
        restored = false;
        started = true;
        error = null;
        audio.load();
        update();
      }
      await waitForMetadata(audio, controller.signal);
      if (disposed || current !== request) return;
      const position = Math.min(audio.duration, Math.max(0, targetSeconds()));
      if (
        Number.isFinite(position) &&
        Math.abs(audio.currentTime - position) > (sameTrack && playing ? 0.4 : 0.025)
      ) {
        audio.currentTime = position;
      }
      if (playing && audio.paused) await audio.play();
      if (!disposed && current === request) update();
    } finally {
      if (pending === controller) pending = null;
    }
  }
  const ended = () => {
    update();
    void next().catch(() => undefined);
  };
  const failed = () => {
    if (quality.replacing()) return;
    audio.pause();
    error = '音频加载失败，请重新选择歌曲。';
    update();
  };
  const events = ['timeupdate', 'loadedmetadata', 'play', 'pause', 'volumechange'];
  events.forEach((event) => audio.addEventListener(event, update));
  audio.addEventListener('ended', ended);
  audio.addEventListener('error', failed);
  return {
    get: state.get,
    subscribe: state.subscribe,
    restoreTrack(next: MusicItem) {
      // 迟到的历史曲目不能覆盖已经提交的播放或清空操作。
      if (disposed || request !== 0 || track) return;
      track = next;
      restored = true;
      update();
    },
    roomRole: () => room?.role ?? null,
    roomQueue: () => (room?.role === 'host' ? room.queue : null),
    roomQueueChanged() {
      if (room?.role === 'host') room.onQueueChange?.(room.queue.items);
    },
    enterRoom(mode: RoomMode) {
      if (disposed || room) return;
      personalTrack = track;
      room = mode;
      if (mode.role === 'member') clearTrack();
      else {
        cancel();
        update();
      }
    },
    leaveRoom() {
      if (!room || disposed) return;
      room = null;
      clearTimeout(seekTimer);
      audio.preload = 'none';
      clearTrack();
      track = personalTrack;
      personalTrack = null;
      restored = Boolean(track);
      update();
    },
    prepareRoomAudio: () => analysis.prepare(),
    pauseRoomPlayback() {
      if (!room || disposed) return;
      cancel();
      audio.pause();
      update();
    },
    applyRoomPlayback,
    setQuality(level: PlaybackQuality) {
      if (!disposed) return quality.choose(level, !room && !pending && !restored ? track : null);
    },
    play,
    next,
    previous,
    readAudioBands: analysis.read,
    resetAudioBands: analysis.reset,
    async toggle() {
      if (disposed || !track || room?.role === 'member' || quality.replacing()) return;
      if (restored) return play(track);
      if (audio.paused) {
        const current = request;
        await analysis.prepare();
        if (!disposed && track && current === request) {
          await startAudio(current, track);
          if (!disposed && current === request) publish();
        }
      } else {
        audio.pause();
        publish();
      }
    },
    setVolume(volume: number) {
      if (!disposed) {
        audio.volume = volume;
        update();
      }
    },
    seek(fraction: number) {
      if (
        !disposed &&
        room?.role !== 'member' &&
        !quality.replacing() &&
        track &&
        !restored &&
        Number.isFinite(audio.duration)
      ) {
        audio.currentTime = Math.min(audio.duration, Math.max(0, fraction * audio.duration));
        update();
        if (room?.role === 'host') {
          clearTimeout(seekTimer);
          seekTimer = setTimeout(publish, 120);
        }
      }
    },
    clear() {
      if (disposed || room?.role === 'member') return;
      clearTrack();
      publish();
    },
    destroy() {
      if (disposed) return;
      disposed = true;
      clearTimeout(seekTimer);
      cancel();
      events.forEach((event) => audio.removeEventListener(event, update));
      audio.removeEventListener('ended', ended);
      audio.removeEventListener('error', failed);
      state.destroy();
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
      analysis.destroy();
    },
  };
}
