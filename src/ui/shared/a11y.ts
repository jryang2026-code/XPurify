import type { KeyboardEvent } from 'react';

export type TabListOrientation = 'horizontal' | 'vertical' | 'both';

export interface HandleTabListKeyDownOptions<T extends string> {
  event: KeyboardEvent<HTMLElement>;
  ids: readonly T[];
  activeId: T;
  orientation?: TabListOrientation;
  onSelect: (nextId: T) => void;
  focusTab?: (nextId: T) => void;
}

/**
 * WAI-ARIA APG keyboard navigation handler for tablists.
 * Supports Arrow keys (according to orientation), Home, and End with wrap-around.
 */
export function handleTabListKeyDown<T extends string>({
  event,
  ids,
  activeId,
  orientation = 'horizontal',
  onSelect,
  focusTab,
}: HandleTabListKeyDownOptions<T>): boolean {
  if (ids.length === 0) return false;
  const currentIndex = ids.indexOf(activeId);
  if (currentIndex === -1) return false;

  const allowHorizontal = orientation === 'horizontal' || orientation === 'both';
  const allowVertical = orientation === 'vertical' || orientation === 'both';

  let nextIndex: number | null = null;

  if (
    (allowHorizontal && event.key === 'ArrowRight') ||
    (allowVertical && event.key === 'ArrowDown')
  ) {
    nextIndex = (currentIndex + 1) % ids.length;
  } else if (
    (allowHorizontal && event.key === 'ArrowLeft') ||
    (allowVertical && event.key === 'ArrowUp')
  ) {
    nextIndex = (currentIndex - 1 + ids.length) % ids.length;
  } else if (event.key === 'Home') {
    nextIndex = 0;
  } else if (event.key === 'End') {
    nextIndex = ids.length - 1;
  }

  if (nextIndex === null) return false;

  event.preventDefault();
  const nextId = ids[nextIndex];
  if (nextId === undefined) return false;

  onSelect(nextId);
  focusTab?.(nextId);
  return true;
}
