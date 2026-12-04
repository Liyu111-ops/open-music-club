export const playbackQualities = {
  standard: '标准',
  exhigh: '极高',
  lossless: '无损',
  hires: 'Hi-Res',
  jyeffect: '高清臻音',
  vivid: '臻音全景声',
  jymaster: '超清母带',
  sky: '沉浸环绕声',
} as const;

export type PlaybackQuality = keyof typeof playbackQualities;
export type ActualPlaybackQuality = PlaybackQuality | 'higher' | 'dolby';
export type PlaybackSource = { url: string; level: ActualPlaybackQuality | null };

export function isPlaybackQuality(value: unknown): value is PlaybackQuality {
  return typeof value === 'string' && Object.hasOwn(playbackQualities, value);
}

export function qualityLabel(value: ActualPlaybackQuality) {
  if (value === 'higher') return '较高';
  if (value === 'dolby') return '杜比全景声';
  return playbackQualities[value];
}
