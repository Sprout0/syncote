import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { CalendarEventItem } from '../../types/schema.ts';
import {
  WEEKDAY_LABELS_KO,
  buildMonthGrid,
  formatMonthHeading,
  type MonthKey,
} from '../../utils/calendarGrid.ts';

export interface CalendarMood {
  emoji: string;
  color: string;
  label: string;
}

interface MonthCalendarGridProps {
  monthKey: MonthKey;
  selectedDate: string;
  todayKey: string;
  eventsByDate: Record<string, CalendarEventItem[]>;
  /** Dates that have a diary page linked (small page marker) */
  pageDates?: ReadonlySet<string>;
  /** Mood recorded in the habit & mood tracker, per date */
  moodByDate?: Readonly<Record<string, CalendarMood>>;
  /** compact: dots only (side drawer); full: event titles in each cell */
  variant?: 'compact' | 'full';
  loading?: boolean;
  onSelectDate: (dateKey: string) => void;
  onChangeMonth: (monthKey: MonthKey, delta: number) => void;
  onToday: () => void;
}

const MAX_TITLES = 3;
const MAX_DOTS = 3;

export function MonthCalendarGrid({
  monthKey,
  selectedDate,
  todayKey,
  eventsByDate,
  pageDates,
  moodByDate,
  variant = 'compact',
  loading = false,
  onSelectDate,
  onChangeMonth,
  onToday,
}: MonthCalendarGridProps) {
  const cells = buildMonthGrid(monthKey);

  return (
    <div className={`month-cal is-${variant}`} data-month={monthKey}>
      <div className="month-cal-head">
        <button
          type="button"
          className="icon-btn"
          style={{ width: 28, height: 28 }}
          onClick={() => onChangeMonth(monthKey, -1)}
          aria-label="이전 달"
          title="이전 달"
        >
          <ChevronLeft size={15} />
        </button>
        <span className="month-cal-title" aria-live="polite">
          {formatMonthHeading(monthKey)}
          {loading && <span className="month-cal-loading" aria-hidden="true" />}
        </span>
        <button
          type="button"
          className="icon-btn"
          style={{ width: 28, height: 28 }}
          onClick={() => onChangeMonth(monthKey, 1)}
          aria-label="다음 달"
          title="다음 달"
        >
          <ChevronRight size={15} />
        </button>
        <button
          type="button"
          className="btn month-cal-today-btn"
          onClick={onToday}
        >
          오늘
        </button>
      </div>

      <div className="month-cal-grid" role="grid" aria-label={formatMonthHeading(monthKey)}>
        {WEEKDAY_LABELS_KO.map((label, i) => (
          <div
            key={label}
            role="columnheader"
            className={`month-cal-weekday ${i === 0 ? 'is-sun' : i === 6 ? 'is-sat' : ''}`}
          >
            {label}
          </div>
        ))}
        {cells.map((cell) => {
          const events = eventsByDate[cell.dateKey] ?? [];
          const hasPage = pageDates?.has(cell.dateKey) ?? false;
          const mood = moodByDate?.[cell.dateKey];
          const classes = [
            'month-cal-cell',
            cell.inMonth ? '' : 'is-outside',
            cell.weekday === 0 ? 'is-sun' : cell.weekday === 6 ? 'is-sat' : '',
            cell.dateKey === todayKey ? 'is-today' : '',
            cell.dateKey === selectedDate ? 'is-selected' : '',
          ]
            .filter(Boolean)
            .join(' ');
          const label = `${cell.dateKey}${events.length ? `, 일정 ${events.length}개` : ''}${
            hasPage ? ', 다이어리 페이지 있음' : ''
          }${mood ? `, 기분 ${mood.label}` : ''}`;
          return (
            <button
              key={cell.dateKey}
              type="button"
              role="gridcell"
              data-date={cell.dateKey}
              className={classes}
              aria-label={label}
              aria-selected={cell.dateKey === selectedDate}
              onClick={() => onSelectDate(cell.dateKey)}
            >
              <span className="month-cal-day-row">
                <span className="month-cal-day">{cell.day}</span>
                {hasPage && <span className="month-cal-page-mark" title="다이어리 페이지" />}
                {mood && (
                  <span
                    className="month-cal-mood"
                    style={{ background: mood.color }}
                    title={`기분 ${mood.label}`}
                    aria-hidden="true"
                  >
                    {mood.emoji}
                  </span>
                )}
              </span>
              {variant === 'full' ? (
                <span className="month-cal-titles">
                  {events.slice(0, MAX_TITLES).map((ev) => (
                    <span
                      key={ev.id}
                      className={`month-cal-chip ${ev.allDay ? 'is-allday' : ''}`}
                    >
                      {ev.summary}
                    </span>
                  ))}
                  {events.length > MAX_TITLES && (
                    <span className="month-cal-more">+{events.length - MAX_TITLES}</span>
                  )}
                </span>
              ) : (
                events.length > 0 && (
                  <span className="month-cal-dots" aria-hidden="true">
                    {events.slice(0, MAX_DOTS).map((ev) => (
                      <span key={ev.id} className="month-cal-dot" />
                    ))}
                    {events.length > MAX_DOTS && <span className="month-cal-dot-more">+</span>}
                  </span>
                )
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
