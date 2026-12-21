import { useState } from 'react';
import { Check, Flame, Plus, X } from 'lucide-react';
import {
  MOOD_EMOJI,
  MOOD_LABELS,
  MOOD_LEVELS,
  TRACKER_WEEKDAYS,
  TRACKER_WEEKDAYS_MON_FIRST,
  activeHabits,
  daysOfMonth,
  formatTrackerDate,
  formatTrackerMonth,
  formatTrackerWeek,
  todayBlockFontSize,
  weekBlockFontSize,
  getMood,
  getTracker,
  habitKey,
  habitStreak,
  isHabitDone,
  moodColor,
  moodKey,
  monthCompletion,
  resolveTrackerDate,
  resolveTrackerMonth,
  resolveTrackerWeek,
} from '../../engine/tracker.ts';
import { useAppStore } from '../../store/useAppStore.ts';
import type { MoodLevel, NotebookMeta, TrackerElement } from '../../types/schema.ts';

interface TrackerBlockProps {
  el: TrackerElement;
  pageId: string;
  notebook: NotebookMeta;
  /** Rendered width of the block in CSS px (text scales with it) */
  widthPx: number;
  /** Rendered height in CSS px (the weekly block shrinks its text to fit its rows) */
  heightPx?: number;
  readOnly: boolean;
  onSetDate: (dateKey: string) => void;
}

/** Buttons inside a block take the tap (pen or finger) instead of starting a stroke */
const stop = (e: React.PointerEvent) => e.stopPropagation();

export function TrackerBlock({
  el,
  pageId,
  notebook,
  widthPx,
  heightPx,
  readOnly,
  onSetDate,
}: TrackerBlockProps) {
  const setTrackerEntry = useAppStore((s) => s.setTrackerEntry);
  const openHabitManager = useAppStore((s) => s.setTrackerDialog);
  const tracker = getTracker(notebook);
  const habits = activeHabits(tracker);
  const [pickingDate, setPickingDate] = useState<string | null>(null);

  const setEntry = (key: string, v: number) => {
    if (!readOnly) void setTrackerEntry(notebook.id, key, v);
  };
  const toggleHabit = (dateKey: string, habitId: string) =>
    setEntry(habitKey(dateKey, habitId), isHabitDone(tracker, dateKey, habitId) ? 0 : 1);
  const chooseMood = (dateKey: string, level: MoodLevel) =>
    setEntry(moodKey(dateKey), getMood(tracker, dateKey) === level ? 0 : level);

  const addHabitButton = !readOnly && (
    <button
      type="button"
      className="tracker-hit tracker-add-habit"
      onPointerDown={stop}
      onClick={() => openHabitManager('habits')}
    >
      <Plus size="1em" /> 습관 추가
    </button>
  );

  const moodPicker = pickingDate && !readOnly && (
    <div className="mm-picker" onPointerDown={stop}>
      <span className="mm-picker-date">{formatTrackerDate(pickingDate)}</span>
      {[...MOOD_LEVELS].reverse().map((lv) => (
        <button
          key={lv}
          type="button"
          className="tracker-hit tracker-mood"
          aria-label={`기분 ${MOOD_LABELS[lv]}`}
          onClick={() => {
            setEntry(moodKey(pickingDate), lv);
            setPickingDate(null);
          }}
        >
          {MOOD_EMOJI[lv]}
        </button>
      ))}
      <button
        type="button"
        className="tracker-hit mm-picker-clear"
        aria-label="기분 지우기"
        onClick={() => {
          setEntry(moodKey(pickingDate), 0);
          setPickingDate(null);
        }}
      >
        지우기
      </button>
      <button
        type="button"
        className="tracker-hit mm-picker-close"
        aria-label="닫기"
        onClick={() => setPickingDate(null)}
      >
        <X size="1em" />
      </button>
    </div>
  );

  if (el.trackerType === 'habit-week') {
    const days = resolveTrackerWeek(el, notebook, pageId);
    const fontPx = Math.max(
      6,
      Math.min(15, weekBlockFontSize(widthPx, heightPx ?? Infinity, habits.length)),
    );
    return (
      <div className="tracker-block tracker-habit-week" style={{ fontSize: fontPx }}>
        <div className="tracker-head">{formatTrackerWeek(days)}</div>
        <div className="hm-grid hw-grid" style={{ gridTemplateColumns: 'minmax(2.5em, 5em) repeat(7, minmax(0, 1fr))' }}>
          <span />
          {days.map((d, i) => (
            <span key={d} className={`hm-day ${i === 6 ? 'is-sun' : i === 5 ? 'is-sat' : ''}`}>
              {TRACKER_WEEKDAYS_MON_FIRST[i]}
            </span>
          ))}
          <span className="hm-name">기분</span>
          {days.map((d) => {
            const mood = getMood(tracker, d);
            return (
              <button
                key={`mood-${d}`}
                type="button"
                className={`tracker-hit hw-mood ${mood ? 'has-mood' : ''}`}
                style={mood ? { background: moodColor(tracker, mood) } : undefined}
                aria-label={`${Number(d.slice(5, 7))}월 ${Number(d.slice(8))}일 기분 ${mood ? MOOD_LABELS[mood] : '없음'}`}
                disabled={readOnly}
                onPointerDown={stop}
                onClick={() => setPickingDate(d)}
              >
                {mood ? MOOD_EMOJI[mood] : ''}
              </button>
            );
          })}
          {habits.map((h) => [
            <span key={`${h.id}-n`} className="hm-name" style={{ color: h.color }}>
              {h.name}
            </span>,
            ...days.map((d) => {
              const done = isHabitDone(tracker, d, h.id);
              return (
                <button
                  key={`${h.id}-${d}`}
                  type="button"
                  className={`tracker-hit hm-cell ${done ? 'is-done' : ''}`}
                  style={done ? { background: h.color } : undefined}
                  aria-label={`${h.name} ${Number(d.slice(5, 7))}월 ${Number(d.slice(8))}일 ${done ? '완료' : '미완료'}`}
                  aria-pressed={done}
                  disabled={readOnly}
                  onPointerDown={stop}
                  onClick={() => toggleHabit(d, h.id)}
                />
              );
            }),
          ])}
        </div>
        {habits.length === 0 && addHabitButton}
        {moodPicker}
      </div>
    );
  }

  if (el.trackerType === 'today') {
    const dateKey = resolveTrackerDate(el, notebook, pageId);
    const fontPx = Math.max(
      7,
      Math.min(20, todayBlockFontSize(widthPx, heightPx ?? Infinity, habits.length)),
    );
    return (
      <div className="tracker-block tracker-today" style={{ fontSize: fontPx }}>
        {!dateKey ? (
          <div className="tracker-nodate">
            <span>이 페이지에 연결된 날짜가 없어요</span>
            {!readOnly && (
              <input
                type="date"
                className="tracker-hit tracker-date-input"
                aria-label="기록할 날짜"
                onPointerDown={stop}
                onChange={(e) => e.target.value && onSetDate(e.target.value)}
              />
            )}
          </div>
        ) : (
          <>
            <div className="tracker-head">{formatTrackerDate(dateKey)}</div>
            <div className="tracker-moods" role="group" aria-label="오늘 기분">
              {[...MOOD_LEVELS].reverse().map((lv) => {
                const on = getMood(tracker, dateKey) === lv;
                return (
                  <button
                    key={lv}
                    type="button"
                    className={`tracker-hit tracker-mood ${on ? 'is-on' : ''}`}
                    style={on ? { background: moodColor(tracker, lv) } : undefined}
                    aria-pressed={on}
                    aria-label={`기분 ${MOOD_LABELS[lv]}`}
                    title={MOOD_LABELS[lv]}
                    disabled={readOnly}
                    onPointerDown={stop}
                    onClick={() => chooseMood(dateKey, lv)}
                  >
                    {MOOD_EMOJI[lv]}
                  </button>
                );
              })}
            </div>
            <ul className="tracker-habit-list">
              {habits.map((h) => {
                const done = isHabitDone(tracker, dateKey, h.id);
                const streak = habitStreak(tracker, h.id, dateKey);
                return (
                  <li key={h.id}>
                    <button
                      type="button"
                      className={`tracker-hit tracker-check ${done ? 'is-done' : ''}`}
                      style={{ ['--habit-color' as string]: h.color }}
                      aria-pressed={done}
                      disabled={readOnly}
                      onPointerDown={stop}
                      onClick={() => toggleHabit(dateKey, h.id)}
                    >
                      <span className="tracker-box">{done && <Check size="0.9em" strokeWidth={3} />}</span>
                      <span className="tracker-habit-name">{h.name}</span>
                      {streak >= 2 && (
                        <span className="tracker-streak" title={`${streak}일 연속`}>
                          <Flame size="0.85em" />
                          {streak}
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
            {habits.length === 0 && addHabitButton}
          </>
        )}
      </div>
    );
  }

  const month = resolveTrackerMonth(el, notebook, pageId);
  const days = daysOfMonth(month);

  if (el.trackerType === 'habit-month') {
    const fontPx = Math.max(7, Math.min(15, widthPx / (days.length + 9)));
    return (
      <div className="tracker-block tracker-habit-month" style={{ fontSize: fontPx }}>
        <div className="tracker-head">{formatTrackerMonth(month)} 습관</div>
        {habits.length === 0 ? (
          addHabitButton
        ) : (
          <div
            className="hm-grid"
            style={{ gridTemplateColumns: `minmax(2.5em, 5.5em) repeat(${days.length}, minmax(0, 1fr)) auto` }}
          >
            <span />
            {days.map((d) => {
              const dow = new Date(`${d}T12:00:00`).getDay();
              return (
                <span key={d} className={`hm-day ${dow === 0 ? 'is-sun' : dow === 6 ? 'is-sat' : ''}`}>
                  {Number(d.slice(8))}
                </span>
              );
            })}
            <span className="hm-day">달성</span>
            {habits.map((h) => {
              const stat = monthCompletion(tracker, h.id, month);
              return [
                <span key={`${h.id}-n`} className="hm-name" style={{ color: h.color }}>
                  {h.name}
                </span>,
                ...days.map((d) => {
                  const done = isHabitDone(tracker, d, h.id);
                  return (
                    <button
                      key={`${h.id}-${d}`}
                      type="button"
                      className={`tracker-hit hm-cell ${done ? 'is-done' : ''}`}
                      style={done ? { background: h.color } : undefined}
                      aria-label={`${h.name} ${Number(d.slice(5, 7))}월 ${Number(d.slice(8))}일 ${done ? '완료' : '미완료'}`}
                      aria-pressed={done}
                      disabled={readOnly}
                      onPointerDown={stop}
                      onClick={() => toggleHabit(d, h.id)}
                    />
                  );
                }),
                <span key={`${h.id}-c`} className="hm-count">
                  {stat.done}/{stat.days}
                </span>,
              ];
            })}
          </div>
        )}
      </div>
    );
  }

  // mood-month
  const fontPx = Math.max(8, Math.min(16, widthPx / 18));
  const firstDow = new Date(`${days[0]}T12:00:00`).getDay();
  return (
    <div className="tracker-block tracker-mood-month" style={{ fontSize: fontPx }}>
      <div className="tracker-head">{formatTrackerMonth(month)} 기분</div>
      <div className="mm-grid">
        {TRACKER_WEEKDAYS.map((w, i) => (
          <span key={w} className={`mm-dow ${i === 0 ? 'is-sun' : i === 6 ? 'is-sat' : ''}`}>
            {w}
          </span>
        ))}
        {Array.from({ length: firstDow }, (_, i) => (
          <span key={`pad-${i}`} />
        ))}
        {days.map((d) => {
          const mood = getMood(tracker, d);
          return (
            <button
              key={d}
              type="button"
              className={`tracker-hit mm-cell ${mood ? 'has-mood' : ''}`}
              style={mood ? { background: moodColor(tracker, mood) } : undefined}
              aria-label={`${Number(d.slice(8))}일 기분 ${mood ? MOOD_LABELS[mood] : '없음'}`}
              disabled={readOnly}
              onPointerDown={stop}
              onClick={() => setPickingDate(d)}
            >
              <span className="mm-num">{Number(d.slice(8))}</span>
              {mood && <span className="mm-emoji">{MOOD_EMOJI[mood]}</span>}
            </button>
          );
        })}
      </div>
      {moodPicker}
    </div>
  );
}
