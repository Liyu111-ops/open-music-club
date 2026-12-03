export function waitForMetadata(audio: HTMLAudioElement, signal: AbortSignal) {
  if (audio.error) return Promise.reject(new Error('音频加载失败'));
  if (audio.readyState >= 1 && Number.isFinite(audio.duration)) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      audio.removeEventListener('loadedmetadata', loaded);
      audio.removeEventListener('error', failed);
      signal.removeEventListener('abort', aborted);
    };
    const loaded = () => {
      cleanup();
      resolve();
    };
    const failed = () => {
      cleanup();
      reject(new Error('音频加载失败'));
    };
    const aborted = () => {
      cleanup();
      reject(signal.reason);
    };
    audio.addEventListener('loadedmetadata', loaded, { once: true });
    audio.addEventListener('error', failed, { once: true });
    signal.addEventListener('abort', aborted, { once: true });
    if (signal.aborted) aborted();
  });
}

export async function changeAudioSource(
  audio: HTMLAudioElement,
  url: string,
  signal: AbortSignal,
  resetAnalysis: () => void,
) {
  signal.throwIfAborted();
  const previousUrl = audio.src;
  const { paused, currentTime, preload } = audio;
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(10000)]);

  const install = (source: string) => {
    audio.pause();
    resetAnalysis();
    audio.preload = 'metadata';
    audio.src = source;
    audio.load();
    // 元数据未就绪时，媒体元素将此值用作开始播放的位置。
    audio.currentTime = currentTime;
  };
  const restore = () => {
    install(previousUrl);
    audio.preload = preload;
    if (!paused) void audio.play().catch(() => undefined);
  };

  deadline.addEventListener('abort', restore, { once: true });
  try {
    install(url);
    await waitForMetadata(audio, deadline);
    deadline.throwIfAborted();
    audio.currentTime = Math.min(currentTime, audio.duration);
    if (!paused) await audio.play();
    deadline.throwIfAborted();
  } catch (error) {
    if (!deadline.aborted) restore();
    throw error;
  } finally {
    deadline.removeEventListener('abort', restore);
    if (!deadline.aborted) audio.preload = preload;
  }
}
