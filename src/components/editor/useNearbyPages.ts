import { useEffect, useState, type RefObject } from 'react';

/** Distance above and below the screen, in screen heights */
const DRAW_WITHIN = '75% 0px';
const FREE_BEYOND = '150% 0px';

/**
 * Vertical view: which pages are near enough to the screen to be drawn.
 * Pages are drawn a little before they appear and freed only when well out of sight,
 * so scrolling back and forth over one page does not draw it again each time.
 *
 * Watches the elements with `data-page-slot` inside `rootRef`.
 */
export function useNearbyPages(
  rootRef: RefObject<HTMLElement | null>,
  enabled: boolean,
  pages: readonly { pageId: string }[],
): ReadonlySet<string> {
  const [near, setNear] = useState<ReadonlySet<string>>(() => new Set());

  useEffect(() => {
    const root = rootRef.current;
    if (!enabled || !root) return;
    const slots = [...root.querySelectorAll<HTMLElement>('[data-page-slot]')];
    if (typeof IntersectionObserver === 'undefined') {
      setNear(new Set(slots.map((el) => el.dataset.pageSlot ?? '')));
      return;
    }

    const update = (entries: IntersectionObserverEntry[], wanted: boolean) => {
      const changed = entries
        .filter((entry) => entry.isIntersecting === wanted)
        .map((entry) => (entry.target as HTMLElement).dataset.pageSlot ?? '');
      setNear((prev) => {
        const real = changed.filter((id) => prev.has(id) !== wanted);
        if (real.length === 0) return prev;
        const next = new Set(prev);
        for (const id of real) {
          if (wanted) next.add(id);
          else next.delete(id);
        }
        return next;
      });
    };
    const drawer = new IntersectionObserver((entries) => update(entries, true), {
      root,
      rootMargin: DRAW_WITHIN,
    });
    const freer = new IntersectionObserver((entries) => update(entries, false), {
      root,
      rootMargin: FREE_BEYOND,
    });
    for (const slot of slots) {
      drawer.observe(slot);
      freer.observe(slot);
    }
    return () => {
      drawer.disconnect();
      freer.disconnect();
    };
  }, [rootRef, enabled, pages]);

  return near;
}
