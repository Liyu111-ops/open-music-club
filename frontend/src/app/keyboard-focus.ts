const focusableSelector = 'button, a[href], input, select, textarea, summary, [tabindex]';
const unavailable = '[hidden], [inert], [aria-hidden="true"], [aria-disabled="true"], :disabled';

export const directions = {
  ArrowUp: ['y', -1],
  ArrowDown: ['y', 1],
  ArrowLeft: ['x', -1],
  ArrowRight: ['x', 1],
} as const;
type Direction = keyof typeof directions;

export function isDirection(key: string): key is Direction {
  return Object.hasOwn(directions, key);
}

export function isAvailable(element: HTMLElement | null): element is HTMLElement {
  return Boolean(
    element &&
    !element.closest(unavailable) &&
    element.getClientRects().length &&
    getComputedStyle(element).visibility === 'visible',
  );
}

export function controlsIn(root: HTMLElement) {
  return Array.from(root.querySelectorAll<HTMLElement>(focusableSelector)).filter(
    (element) => element.tabIndex >= 0 && isAvailable(element),
  );
}

export function focusControl(element: HTMLElement | null) {
  if (!isAvailable(element)) return false;
  element.focus({ preventScroll: true });
  if (document.activeElement !== element) return false;
  // 底栏由已有焦点监听显示，避免滚动文档去追逐尚未滑出的控件。
  if (!element.closest('[data-global-player]'))
    element.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
  return true;
}

export function nextControl<T>(
  origin: DOMRectReadOnly,
  candidates: readonly { item: T; rect: DOMRectReadOnly }[],
  direction: Direction,
) {
  const [axis, sign] = directions[direction];
  const vertical = axis === 'y';
  const start = vertical ? 'top' : 'left';
  const end = vertical ? 'bottom' : 'right';
  const crossStart = vertical ? 'left' : 'top';
  const crossEnd = vertical ? 'right' : 'bottom';
  let best: T | undefined;
  let bestScore = Infinity;
  for (const { item, rect } of candidates) {
    const forward = ((rect[start] + rect[end] - origin[start] - origin[end]) * sign) / 2;
    if (forward < 1) continue;
    const cross =
      Math.abs(rect[crossStart] + rect[crossEnd] - origin[crossStart] - origin[crossEnd]) / 2;
    const overlaps = rect[crossStart] < origin[crossEnd] && rect[crossEnd] > origin[crossStart];
    // 同行同列优先，同时避免相隔很远的候选压过附近控件。
    const score = forward + cross * (overlaps ? 1 : 2) + (overlaps ? 0 : 48);
    if (score >= bestScore) continue;
    best = item;
    bestScore = score;
  }
  return best;
}
