import { useLayoutEffect, useRef, type MouseEvent } from 'react';
import { Icon } from '../../shared/react/ui.tsx';
import {
  PERSONAL_TRACKS_PER_PAGE,
  type PersonalTrack,
} from '../../services/music/personal-library.ts';
import type { UserSection } from './types.ts';
import { PlaylistHeader, type PlaylistHeaderProps } from './PlaylistHeader.tsx';
import { UserTrackRow, type UserTrackRowProps } from './UserTrackRow.tsx';

function Pagination({
  index,
  more,
  disabled,
  onStep,
}: {
  index: number;
  more: boolean;
  disabled: boolean;
  onStep(step: number, event: MouseEvent<HTMLButtonElement>): void;
}) {
  return (
    <nav className="user-pagination" aria-label="个人音乐翻页">
      <button
        type="button"
        data-user-page-step="-1"
        aria-label="上一页"
        disabled={disabled || index === 0}
        onClick={(event) => onStep(-1, event)}
      >
        <Icon name="left" />
      </button>
      <span>第 {index + 1} 页</span>
      <button
        type="button"
        data-user-page-step="1"
        aria-label="下一页"
        disabled={disabled || !more}
        onClick={(event) => onStep(1, event)}
      >
        <Icon name="right" />
      </button>
    </nav>
  );
}

export function PlaylistDetail({
  section,
  selectedId,
  tracks,
  pageIndex,
  disabled: contentDisabled,
  header,
  onStep,
  onTrackAction,
}: {
  section: UserSection;
  selectedId: number | null;
  tracks: PersonalTrack[];
  pageIndex: number;
  disabled: boolean;
  header?: PlaylistHeaderProps;
  onStep: (step: number) => void;
  onTrackAction: UserTrackRowProps['onAction'];
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const keyboardPageTrigger = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    if (listRef.current) listRef.current.scrollTop = 0;
  }, [pageIndex, section, selectedId]);
  useLayoutEffect(() => {
    const trigger = keyboardPageTrigger.current;
    if (!trigger || contentDisabled) return;
    keyboardPageTrigger.current = null;
    const active = document.activeElement;
    // 喜爱分页异步加载，等新曲目可操作再归焦；用户已移动焦点时以用户为准。
    if (active === trigger || active === document.body) {
      listRef.current
        ?.querySelector<HTMLButtonElement>('button:enabled')
        ?.focus({ preventScroll: true });
    }
  }, [contentDisabled, pageIndex]);

  const start = section === 'favorites' ? 0 : pageIndex * PERSONAL_TRACKS_PER_PAGE;
  const end = start + PERSONAL_TRACKS_PER_PAGE;
  const visibleTracks = tracks.slice(start, end);
  const more = end < tracks.length;
  const removable = selectedId !== null;
  return (
    <>
      {header && <PlaylistHeader {...header} />}
      <div className="user-track-list" ref={listRef} data-user-track-list>
        {visibleTracks.length === 0 ? (
          <p className="user-data-empty">
            {section === 'uploads'
              ? '还没有上传的歌曲。'
              : '暂无歌曲。可从播放队列添加歌曲到歌单，或点击歌曲旁的心形收藏。'}
          </p>
        ) : (
          visibleTracks.map((track) => (
            <UserTrackRow
              key={track.trackKey}
              track={track}
              liked={section === 'favorites' || Boolean(track.liked)}
              removable={removable}
              disabled={contentDisabled}
              onAction={onTrackAction}
            />
          ))
        )}
      </div>
      <Pagination
        index={pageIndex}
        more={more}
        disabled={contentDisabled}
        onStep={(step, event) => {
          if (event.detail === 0 && document.activeElement === event.currentTarget)
            keyboardPageTrigger.current = event.currentTarget;
          onStep(step);
        }}
      />
    </>
  );
}
