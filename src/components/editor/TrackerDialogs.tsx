import { useState } from 'react';
import { ArrowDown, ArrowUp, CalendarDays, CheckSquare, ListChecks, Smile, Trash2, X } from 'lucide-react';
import { HABIT_COLORS, MAX_HABITS, activeHabits, getTracker, toDateKey } from '../../engine/tracker.ts';
import { useAppStore } from '../../store/useAppStore.ts';
import type { NotebookMeta, TrackerElement, TrackerHabit } from '../../types/schema.ts';
import { createId } from '../../utils/pageOps.ts';

const BLOCKS: {
  type: TrackerElement['trackerType'];
  title: string;
  desc: string;
  icon: React.ReactNode;
  size: { w: number; h: number };
}[] = [
  {
    type: 'today',
    title: '오늘 기록',
    desc: '그날 기분과 습관 체크 (페이지에 연결된 날짜)',
    icon: <CheckSquare size={18} />,
    size: { w: 0.42, h: 0.22 },
  },
  {
    type: 'habit-week',
    title: '주간 습관·기분',
    desc: '한 주 7일의 기분과 습관을 한 칸에',
    icon: <ListChecks size={18} />,
    size: { w: 0.42, h: 0.24 },
  },
  {
    type: 'habit-month',
    title: '월간 습관표',
    desc: '한 달 동안 날짜 × 습관 칸',
    icon: <CalendarDays size={18} />,
    size: { w: 0.9, h: 0.15 },
  },
  {
    type: 'mood-month',
    title: '월간 기분 달력',
    desc: '날짜마다 기분 색으로 한눈에',
    icon: <Smile size={18} />,
    size: { w: 0.6, h: 0.32 },
  },
];

/** Choose a tracker block to put on the current page */
/** For a page mapped to several dates, pin the block to today (or the first date) */
function pinnedDate(notebook: NotebookMeta, pageId: string): { dateKey?: string } {
  const dates = Object.keys(notebook.dateMap)
    .filter((d) => notebook.dateMap[d] === pageId)
    .sort();
  if (dates.length < 2) return {};
  const today = toDateKey(new Date());
  return { dateKey: dates.includes(today) ? today : dates[0] };
}

export function TrackerInsertDialog({
  notebook,
  pageId,
  onClose,
}: {
  notebook: NotebookMeta;
  pageId: string;
  onClose: () => void;
}) {
  const addPageElement = useAppStore((s) => s.addPageElement);
  const setTrackerDialog = useAppStore((s) => s.setTrackerDialog);
  const setSelectedElementId = useAppStore((s) => s.setSelectedElementId);
  const habits = activeHabits(getTracker(notebook));

  const insert = (b: (typeof BLOCKS)[number]) => {
    const id = createId('el');
    // Stack below the tracker blocks already on this page instead of covering them
    const existing = (useAppStore.getState().pagesData[pageId]?.elements ?? []).filter(
      (e) => e.kind === 'tracker',
    );
    const below = existing.reduce((m, e) => Math.max(m, e.y + e.h + 0.02), 0.08);
    addPageElement(pageId, {
      id,
      kind: 'tracker',
      trackerType: b.type,
      x: (1 - b.size.w) / 2,
      y: below + b.size.h <= 0.98 ? below : Math.max(0.02, 0.98 - b.size.h),
      // A page that covers several days (weekly spread): record today if it's one of them
      ...(b.type === 'today' || b.type === 'habit-week' ? pinnedDate(notebook, pageId) : {}),
      w: b.size.w,
      h: b.size.h,
      rotation: 0,
      updatedAt: Date.now(),
    });
    setSelectedElementId(id);
    // No habits yet: go straight to adding some (not needed for the mood calendar)
    if (habits.length === 0 && b.type !== 'mood-month') setTrackerDialog('habits');
    else onClose();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        id="tracker-insert-dialog"
        className="modal-card tracker-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="tracker-insert-title"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.key === 'Escape' && onClose()}
      >
        <div className="modal-header">
          <h2 id="tracker-insert-title" className="modal-title">
            습관·기분 트래커 넣기
          </h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="닫기">
            <X size={18} />
          </button>
        </div>
        <div className="tracker-insert-list">
          {BLOCKS.map((b) => (
            <button
              key={b.type}
              type="button"
              className="tracker-insert-item"
              data-tracker-type={b.type}
              onClick={() => insert(b)}
            >
              <span className="tracker-insert-icon">{b.icon}</span>
              <span>
                <strong>{b.title}</strong>
                <small>{b.desc}</small>
              </span>
            </button>
          ))}
        </div>
        <button type="button" className="btn" onClick={() => setTrackerDialog('habits')}>
          습관 목록 편집 ({habits.length}개)
        </button>
        <p className="tracker-dialog-note">
          기록은 노트(다이어리)에 저장돼서, 어느 블록에서 체크해도 모든 블록에 함께 반영되고 동기화돼요.
        </p>
      </div>
    </div>
  );
}

/** Add, rename, recolour, reorder and remove habits of this notebook */
export function HabitManagerDialog({ notebook, onClose }: { notebook: NotebookMeta; onClose: () => void }) {
  const saveTrackerHabits = useAppStore((s) => s.saveTrackerHabits);
  const tracker = getTracker(notebook);
  const habits = activeHabits(tracker);
  const [draft, setDraft] = useState('');

  const save = (next: TrackerHabit[]) => {
    // Keep archived habits (their history stays), renumber the visible order
    const archived = tracker.habits.filter((h) => h.archived);
    const now = Date.now();
    const visible = next.map((h, i) =>
      h.order === i ? h : { ...h, order: i, updatedAt: Math.max(now, h.updatedAt + 1) },
    );
    void saveTrackerHabits(notebook.id, [...visible, ...archived.filter((a) => !next.some((n) => n.id === a.id))]);
  };

  const patch = (id: string, p: Partial<TrackerHabit>) =>
    save(habits.map((h) => (h.id === id ? { ...h, ...p, updatedAt: Date.now() } : h)));

  const add = () => {
    const name = draft.trim();
    if (!name || habits.length >= MAX_HABITS) return;
    const used = new Set(habits.map((h) => h.color));
    const color = HABIT_COLORS.find((c) => !used.has(c)) ?? HABIT_COLORS[habits.length % HABIT_COLORS.length];
    save([
      ...habits,
      { id: createId('hb'), name: name.slice(0, 24), color, order: habits.length, updatedAt: Date.now() },
    ]);
    setDraft('');
  };

  const move = (idx: number, dir: -1 | 1) => {
    const next = habits.slice();
    const j = idx + dir;
    if (j < 0 || j >= next.length) return;
    [next[idx], next[j]] = [next[j], next[idx]];
    save(next);
  };

  const remove = (h: TrackerHabit) => {
    const archivedNow = { ...h, archived: true, updatedAt: Date.now() };
    const archived = tracker.habits.filter((x) => x.archived && x.id !== h.id);
    void saveTrackerHabits(notebook.id, [
      ...habits.filter((x) => x.id !== h.id).map((x, i) => ({ ...x, order: i })),
      ...archived,
      archivedNow,
    ]);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        id="habit-manager-dialog"
        className="modal-card tracker-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="habit-manager-title"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.key === 'Escape' && onClose()}
      >
        <div className="modal-header">
          <h2 id="habit-manager-title" className="modal-title">
            습관 목록 · {notebook.title}
          </h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="닫기">
            <X size={18} />
          </button>
        </div>

        <ul className="habit-edit-list">
          {habits.map((h, i) => (
            <li key={h.id} className="habit-edit-row">
              <button
                type="button"
                className="habit-color-dot"
                style={{ background: h.color }}
                title="색 바꾸기"
                aria-label={`${h.name} 색 바꾸기`}
                onClick={() =>
                  patch(h.id, {
                    color: HABIT_COLORS[(HABIT_COLORS.indexOf(h.color) + 1) % HABIT_COLORS.length],
                  })
                }
              />
              <input
                className="text-input habit-name-input"
                defaultValue={h.name}
                maxLength={24}
                aria-label="습관 이름"
                onBlur={(e) => {
                  const v = e.target.value.trim();
                  if (v && v !== h.name) patch(h.id, { name: v });
                  else e.target.value = h.name; // empty: keep the old name
                }}
                onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
              />
              <button type="button" className="icon-btn" disabled={i === 0} onClick={() => move(i, -1)} aria-label="위로">
                <ArrowUp size={14} />
              </button>
              <button
                type="button"
                className="icon-btn"
                disabled={i === habits.length - 1}
                onClick={() => move(i, 1)}
                aria-label="아래로"
              >
                <ArrowDown size={14} />
              </button>
              <button
                type="button"
                className="icon-btn"
                style={{ color: 'var(--danger)' }}
                onClick={() => remove(h)}
                aria-label={`${h.name} 삭제`}
                title="목록에서 빼기 (지난 기록은 보관)"
              >
                <Trash2 size={14} />
              </button>
            </li>
          ))}
          {habits.length === 0 && <li className="habit-empty">아직 습관이 없어요. 아래에서 추가해 보세요.</li>}
        </ul>

        <form
          className="habit-add-row"
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <input
            id="input-new-habit"
            className="text-input"
            placeholder={habits.length >= MAX_HABITS ? `최대 ${MAX_HABITS}개까지` : '예: 물 2L 마시기'}
            value={draft}
            maxLength={24}
            disabled={habits.length >= MAX_HABITS}
            onChange={(e) => setDraft(e.target.value)}
            autoFocus
          />
          <button type="submit" id="btn-add-habit" className="btn btn-primary" disabled={!draft.trim()}>
            추가
          </button>
        </form>
      </div>
    </div>
  );
}
