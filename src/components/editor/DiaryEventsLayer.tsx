import { useEffect, useMemo, useRef, useState } from 'react';
import { diaryEventLines } from '../../engine/diaryEvents.ts';
import { diaryEventSlots, diaryFrame } from '../../engine/sampleDiaryLayout.ts';
import { useAppStore } from '../../store/useAppStore.ts';
import type { DiaryTemplate, PageRef } from '../../types/schema.ts';
import { useDiaryMonthEvents } from '../common/useMonthEvents.ts';

interface DiaryEventsLayerProps {
  template: DiaryTemplate;
  page: PageRef;
  cssWidth: number;
  cssHeight: number;
}

/**
 * Google Calendar events on a page of the default diary, painted under the handwriting.
 * Display only: never saved, exported or synced.
 */
export function DiaryEventsLayer(props: DiaryEventsLayerProps) {
  const enabled = useAppStore((s) => s.settings.showDiaryEvents);
  const { template, page } = props;
  // Pages from another notebook have their own PDF: the date boxes are not known there
  const pageNumber = page.sourceType === 'pdf' && !page.pdfAssetId ? page.pdfPageNumber : undefined;
  const slots = useMemo(
    () => (enabled && pageNumber ? diaryEventSlots(template, pageNumber) : []),
    [enabled, template, pageNumber],
  );
  return slots.length > 0 ? <EventLines {...props} slots={slots} /> : null;
}

function EventLines({
  template,
  page,
  cssWidth,
  cssHeight,
  slots,
}: DiaryEventsLayerProps & { slots: ReturnType<typeof diaryEventSlots> }) {
  const ref = useRef<HTMLDivElement>(null);
  // Scrolling down a notebook keeps the pages passed by mounted: they must not read their months
  const [onScreen, setOnScreen] = useState(typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (!ref.current || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => setOnScreen(entries[entries.length - 1].isIntersecting));
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);

  // The middle date: all 7 days of a week are inside the month grid of its Thursday
  const eventsByDate = useDiaryMonthEvents(slots[Math.floor(slots.length / 2)].dateKey.slice(0, 7), onScreen);
  const sideways = page.rotation % 180 !== 0;
  const width = sideways ? cssHeight : cssWidth;
  const height = sideways ? cssWidth : cssHeight;
  const scale = width / diaryFrame(template.orientation).W;

  return (
    <div
      ref={ref}
      className="diary-events-layer"
      aria-hidden="true"
      style={{ width, height, transform: `translate(-50%, -50%) rotate(${page.rotation}deg)` }}
    >
      {slots.map((slot) => {
        const lines = diaryEventLines(eventsByDate[slot.dateKey] ?? [], slot.dateKey, slot.maxLines);
        if (lines.length === 0) return null;
        const lineHeight = (slot.h * height) / slot.maxLines;
        return (
          <div
            key={slot.dateKey}
            className="diary-event-slot"
            data-date={slot.dateKey}
            style={{
              left: slot.x * width,
              top: slot.y * height,
              width: slot.w * width,
              height: slot.h * height,
              fontSize: slot.fontSize * scale,
              lineHeight: `${lineHeight}px`,
            }}
          >
            {lines.map((line, i) => (
              <div key={i} className={`diary-event ${line.more ? 'is-more' : ''}`}>
                {line.text}
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}
