import { useEffect, useState, useSyncExternalStore, type RefObject } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist/types/src/display/api';
import {
  getCachedThumbnail,
  requestThumbnail,
  subscribeThumbnails,
  thumbnailKey,
} from '../../engine/pageThumbnail.ts';
import type { TrackerNotebook } from '../../engine/trackerRender.ts';
import type { PageData, PageRef } from '../../types/schema.ts';

/** The page's preview picture, drawn only once `ref` is (nearly) on screen */
export function usePageThumbnail(
  ref: RefObject<HTMLElement | null>,
  page: PageRef,
  data: PageData | undefined,
  pdfDoc: PDFDocumentProxy | null,
  nb: TrackerNotebook,
): string | null {
  const [visible, setVisible] = useState(false);
  const key = thumbnailKey(page, data, Boolean(pdfDoc), nb);
  const url = useSyncExternalStore(subscribeThumbnails, () => getCachedThumbnail(page.pageId, key).url);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true); // oxlint-disable-line react/set-state-in-effect
      return;
    }
    const io = new IntersectionObserver(
      (entries) => setVisible(entries.some((en) => en.isIntersecting)),
      { rootMargin: '200px 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [ref]);

  useEffect(() => {
    if (visible) requestThumbnail(page, data, pdfDoc, undefined, nb);
  }, [visible, page, data, pdfDoc, nb, key]);

  return url;
}
