import { useId } from 'react';
import { createPortal } from 'react-dom';
import {
  playbackQualities,
  qualityLabel,
  type PlaybackQuality,
} from '../../shared/playback-quality.ts';
import { Modal } from '../../shared/react/ui.tsx';
import type { PlaybackQualityState } from './playback-quality.ts';

const levels = Object.keys(playbackQualities) as PlaybackQuality[];

export function PlaybackQualityDialog({
  open,
  quality,
  onSelect,
  onClose,
  onAfterClose,
}: {
  open: boolean;
  quality: PlaybackQualityState;
  onSelect(level: PlaybackQuality): void;
  onClose(): void;
  onAfterClose(): void;
}) {
  const titleId = useId();
  // 弹窗使用站点主题，避开展开播放器由专辑封面生成的颜色。
  return createPortal(
    <Modal
      className="player-quality-dialog"
      data-player-quality-dialog
      aria-labelledby={titleId}
      open={open}
      onClose={onClose}
      onAfterClose={onAfterClose}
    >
      <h2 id={titleId}>网易云音质</h2>
      <div className="player-quality-options" role="group" aria-label="默认音质">
        {levels.map((level) => (
          <button
            key={level}
            type="button"
            data-quality-level={level}
            aria-pressed={quality.preferred === level}
            disabled={quality.switching}
            onClick={() => onSelect(level)}
          >
            {playbackQualities[level]}
          </button>
        ))}
      </div>
      {quality.actual && (
        <p data-player-current-quality>当前播放　{qualityLabel(quality.actual)}</p>
      )}
      {quality.notice && <p role="status">{quality.notice}</p>}
    </Modal>,
    document.body,
  );
}
