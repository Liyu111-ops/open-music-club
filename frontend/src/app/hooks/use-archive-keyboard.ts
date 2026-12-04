import { useEffect, useRef } from 'react';
import {
  controlsIn,
  directions,
  focusControl,
  isAvailable,
  isDirection,
  nextControl,
} from '../keyboard-focus.ts';
import type { WorkspacePage, WorkspaceRoute } from '../routes.ts';
import type { WorkspaceRefs, WorkspaceScene } from '../types.ts';

const details = [
  { entry: 'data-open-selected', back: 'data-back-to-archive', fallback: '[data-wave-field]' },
  { entry: 'data-user-list', back: 'data-user-back', fallback: '[data-user-tab="playlists"]' },
  { entry: 'data-fp-open-post', back: 'data-fp-back', fallback: '[data-fp-tab="square"]' },
] as const;
const entryControls =
  'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="slider"], [role="spinbutton"]';

export function useArchiveKeyboard({
  page,
  route,
  scene,
  playerView,
  library,
  settings,
  user,
  footprint,
  archive,
  inputRef,
  show,
}: Omit<WorkspaceRefs, 'sceneContainer'> & {
  page: WorkspacePage;
  route: WorkspaceRoute;
  scene: WorkspaceScene | null;
  show: (route: WorkspaceRoute) => void;
}) {
  const origins = useRef(new Map<string, string>());
  useEffect(() => {
    const root = archive.current;
    if (!root) return;
    const find = (selector: string) => root.querySelector<HTMLElement>(selector);
    const topNav = '[data-archive-navigation]';
    const navFocus = (id: string) => find(`${topNav} [data-nav="${id}"]`);
    const currentNav = () => navFocus(page === 'archive' ? 'library' : page);
    const wall = find('[data-wave-field]');
    let cancelFocus = () => {};

    const focusAfterChange = (
      resolve: () => HTMLElement | null,
      fallback?: () => HTMLElement | null,
    ) => {
      cancelFocus();
      const previous = document.activeElement;
      const canRestore = () =>
        document.activeElement === previous || document.activeElement === document.body;
      const apply = () => {
        if (!canRestore() || focusControl(resolve())) cancelFocus();
      };
      const observer = new MutationObserver(apply);
      observer.observe(root, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ['hidden', 'inert', 'aria-hidden', 'disabled', 'aria-disabled'],
      });
      const frame = window.requestAnimationFrame(apply);
      const timeout = window.setTimeout(() => {
        cancelFocus();
        if (fallback && canRestore()) focusControl(fallback());
      }, 3000);
      cancelFocus = () => {
        observer.disconnect();
        window.cancelAnimationFrame(frame);
        window.clearTimeout(timeout);
        cancelFocus = () => {};
      };
    };

    const restoreDetailFocus = ({ entry, fallback }: (typeof details)[number]) => {
      const origin = origins.current.get(entry);
      const fallbackControl = () => find(fallback);
      focusAfterChange(() => {
        if (origin === undefined) return fallbackControl();
        return (
          Array.from(root.querySelectorAll<HTMLElement>(`[${entry}]`)).find(
            (item) => item.getAttribute(entry) === origin && isAvailable(item),
          ) ?? null
        );
      }, fallbackControl);
    };

    const rememberEntry = (event: MouseEvent) => {
      if (!(event.target instanceof Element)) return;
      for (const detail of details) {
        const opener = event.target.closest(`[${detail.entry}]`);
        if (opener) {
          origins.current.set(detail.entry, opener.getAttribute(detail.entry) ?? '');
          if (event.detail === 0) focusAfterChange(() => find(`[${detail.back}]`));
          return;
        }
        if (event.detail === 0 && event.target.closest(`[${detail.back}]`)) {
          restoreDetailFocus(detail);
          return;
        }
      }
    };

    const keyboard = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey
      )
        return;
      const { key } = event;
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const target = event.target instanceof HTMLElement ? event.target : active;
      const editing = Boolean(target?.closest(entryControls));
      const modal =
        active?.closest<HTMLDialogElement>('dialog[open]') ??
        Array.from(document.querySelectorAll<HTMLDialogElement>('dialog[open]')).at(-1);
      if (key === 'Escape' && event.repeat) {
        event.preventDefault();
        return;
      }
      if (modal && (key === 'Escape' || modal.inert)) return;

      const archivePage = page === 'archive';
      const archiveLoading =
        archivePage && scene && scene.entryPhase !== 'ready' && scene.entryPhase !== 'failed';
      if (!modal && (archiveLoading || settings.current?.open)) return;
      const expanded = playerView.current?.expanded;
      const panel = find(
        '[data-song-search-panel]:not([hidden]), [data-player-queue-panel]:not([hidden])',
      );
      const more = expanded ? find('[data-expanded-more-menu]:not([hidden])')?.parentElement : null;
      const albumDetail = archivePage && library.current?.mode === 'detail';

      if (key === 'Escape') {
        if (panel) {
          event.preventDefault();
          panel
            .querySelector<HTMLButtonElement>('[data-search-close], [data-queue-close]')
            ?.click();
        } else if (editing) return;
        else if (more) {
          event.preventDefault();
          more.querySelector<HTMLButtonElement>('[data-expanded-more]')?.click();
        } else if (expanded) {
          event.preventDefault();
          playerView.current?.setExpanded(false, true);
        } else if (albumDetail) {
          event.preventDefault();
          library.current?.closeDetail();
          restoreDetailFocus(details[0]);
        } else if (archivePage && active === wall) {
          event.preventDefault();
          focusControl(currentNav());
        } else if (
          page === 'user'
            ? !user.current?.hasOpenDialog
            : page === 'footprint' && !footprint.current?.hasOpenDialog
        ) {
          event.preventDefault();
          const back = find(page === 'user' ? '[data-user-back]' : '[data-fp-back]');
          if (route === 'userUpload') show('userUploads');
          else if (isAvailable(back)) back.click();
          else if (!back) {
            show('archive');
            focusControl(navFocus('library'));
          }
        }
        return;
      }

      if (editing) return;
      const overlay = modal ?? panel ?? more ?? (expanded ? find('[data-player-expanded]') : null);
      if (expanded && !overlay) return;
      if (!overlay && archivePage && !albumDetail && key === '/') {
        event.preventDefault();
        if (!focusControl(inputRef.current)) navFocus('search')?.click();
        return;
      }
      if (!overlay && archivePage && !albumDetail && active && active === wall) {
        if (isDirection(key)) {
          event.preventDefault();
          const [axis, sign] = directions[key];
          library.current?.navigate(axis === 'x' ? 'lane' : 'row', sign);
        } else if (key === 'Enter' && !event.repeat) {
          event.preventDefault();
          origins.current.delete(details[0].entry);
          library.current?.openDetail();
          focusAfterChange(() => find('[data-back-to-archive]'));
        }
        return;
      }
      if (!isDirection(key)) return;
      const scope = overlay ?? (albumDetail ? find('[data-album-detail]') : null) ?? root;
      const candidates = controlsIn(scope).filter((control) => control !== wall);
      if (!isAvailable(active) || !scope.contains(active)) {
        if (focusControl(overlay || albumDetail ? (candidates[0] ?? null) : currentNav()))
          event.preventDefault();
        return;
      }
      if (!overlay && !albumDetail && active === currentNav() && key === 'ArrowDown') {
        const sidebar = () =>
          find(
            page === 'user'
              ? '[data-user-tab][aria-current="page"]'
              : '[data-fp-tab][aria-current="page"]',
          );
        const next = archivePage ? wall : sidebar();
        if (focusControl(next)) {
          event.preventDefault();
          return;
        }
        if (!archivePage && !next) {
          event.preventDefault();
          focusAfterChange(sidebar);
          return;
        }
      }
      const bounds = active.getBoundingClientRect();
      const positioned = candidates.map((item) => ({ item, rect: item.getBoundingClientRect() }));
      const content = active.matches(
        '[data-user-tab][aria-current="page"], [data-fp-tab][aria-current="page"]',
      )
        ? find(page === 'user' ? '[data-user-content]' : '[data-fp-content]')
        : null;
      if (content) {
        const layout = content.getBoundingClientRect();
        const entersContent =
          layout.left >= bounds.right - 1 ? key === 'ArrowRight' : key === 'ArrowDown';
        if (entersContent) {
          const nextInContent = nextControl(
            bounds,
            positioned.filter(({ item }) => content.contains(item)),
            key,
          );
          if (focusControl(nextInContent ?? null)) {
            event.preventDefault();
            return;
          }
        }
      }
      const tracks = active.closest('[data-user-track-list]');
      const next =
        tracks && key === 'ArrowDown'
          ? (nextControl(
              bounds,
              positioned.filter(({ item }) => tracks.contains(item)),
              key,
            ) ??
            candidates.find((item) => item.matches('[data-user-page-step="1"]')) ??
            candidates.find((item) => item.matches('[data-user-page-step="-1"]')) ??
            nextControl(bounds, positioned, key))
          : nextControl(bounds, positioned, key);
      if (focusControl(next ?? null) || overlay) event.preventDefault();
    };

    root.addEventListener('click', rememberEntry, true);
    window.addEventListener('keydown', keyboard);
    return () => {
      cancelFocus();
      root.removeEventListener('click', rememberEntry, true);
      window.removeEventListener('keydown', keyboard);
    };
  }, [page, route, show, scene, playerView, library, settings, user, footprint, archive, inputRef]);
}
