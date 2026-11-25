import { useLayoutEffect, useRef, useState } from 'react';
import { useReducedMotion } from './hooks.ts';

export function useModalMotion(open: boolean, onAfterClose?: () => void) {
  const ref = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const afterClose = useRef(onAfterClose);
  const [present, setPresent] = useState(open);
  const reduced = useReducedMotion();

  useLayoutEffect(() => {
    afterClose.current = onAfterClose;
  }, [onAfterClose]);

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open) {
      dialog.inert = false;
      if (!dialog.open) {
        const focused = document.activeElement;
        opener.current = focused instanceof HTMLElement ? focused : null;
        if (!reduced) dialog.dataset.modalMotion = 'enter';
        dialog.showModal();
        // 先提交原生顶层里的起始样式，再让弹窗和遮罩开始过渡。
        if (!reduced) getComputedStyle(dialog, '::backdrop').opacity;
      }
      delete dialog.dataset.modalMotion;
      setPresent(true);
      return;
    }
    if (!dialog.open) return;

    const finish = () => {
      dialog.close();
      dialog.inert = false;
      delete dialog.dataset.modalMotion;
      if (document.activeElement === document.body) opener.current?.focus({ preventScroll: true });
      opener.current = null;
      setPresent(false);
      afterClose.current?.();
    };
    if (reduced || typeof dialog.getAnimations !== 'function') {
      finish();
      return;
    }

    // 退场期间保留原生模态层，禁止继续操作即将关闭的内容。
    dialog.inert = true;
    dialog.dataset.modalMotion = 'exit';
    const animations = dialog
      .getAnimations()
      .filter(
        (animation) =>
          'transitionProperty' in animation &&
          (animation.transitionProperty === 'opacity' ||
            animation.transitionProperty === 'transform'),
      );
    if (animations.length === 0) {
      finish();
      return;
    }
    let cancelled = false;
    void Promise.allSettled(animations.map((animation) => animation.finished)).then(() => {
      if (!cancelled) finish();
    });
    return () => {
      cancelled = true;
    };
  }, [open, reduced]);

  useLayoutEffect(() => {
    const dialog = ref.current;
    return () => {
      if (dialog?.open) dialog.close();
      if (dialog) {
        dialog.inert = false;
        delete dialog.dataset.modalMotion;
      }
    };
  }, []);

  return { ref, present };
}
