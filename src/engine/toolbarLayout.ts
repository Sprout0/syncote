/**
 * Customisable editor toolbar.
 *
 * Every item has a home menu (＋ insert, 보기 view, ⋯ more). An item is either shown directly on
 * the bar or kept inside its menu; when the bar runs out of room, items move into their menu
 * automatically (lowest priority first), so nothing ever falls off-screen.
 */

import type { ToolbarItemId, ToolbarLayoutEntry } from '../types/schema.ts';

export type { ToolbarItemId, ToolbarLayoutEntry };

export type ToolbarMenuGroup = 'insert' | 'view' | 'more';

export interface ToolbarItemDef {
  id: ToolbarItemId;
  label: string;
  /** Menu the item lives in when it is not on the bar; null = always on the bar */
  group: ToolbarMenuGroup | null;
  defaultOnBar: boolean;
  /** Lower moves into its menu first when space runs out; null = never */
  overflowRank: number | null;
}

export const TOOLBAR_MENU_LABELS: Record<ToolbarMenuGroup, string> = {
  insert: '＋ 삽입',
  view: '보기',
  more: '⋯ 더보기',
};

/** Default bar order */
export const TOOLBAR_ITEM_DEFS: ToolbarItemDef[] = [
  { id: 'undoRedo', label: '실행 취소 / 다시 실행', group: 'more', defaultOnBar: true, overflowRank: 20 },
  { id: 'pens', label: '펜 (만년필·볼펜·브러시·형광펜)', group: null, defaultOnBar: true, overflowRank: null },
  { id: 'eraser', label: '지우개', group: null, defaultOnBar: true, overflowRank: null },
  { id: 'lasso', label: '올가미', group: 'more', defaultOnBar: true, overflowRank: 19 },
  { id: 'hand', label: '손 도구', group: 'more', defaultOnBar: true, overflowRank: 18 },
  { id: 'text', label: '텍스트', group: 'insert', defaultOnBar: false, overflowRank: 16 },
  { id: 'image', label: '사진', group: 'insert', defaultOnBar: false, overflowRank: 15 },
  { id: 'sticker', label: '스티커', group: 'insert', defaultOnBar: false, overflowRank: 13 },
  { id: 'tape', label: '마스킹 테이프', group: 'insert', defaultOnBar: false, overflowRank: 14 },
  { id: 'tracker', label: '습관·기분 트래커', group: 'insert', defaultOnBar: false, overflowRank: 13.5 },
  { id: 'paste', label: '붙여넣기 (복사한 항목이 있을 때)', group: 'insert', defaultOnBar: true, overflowRank: 21 },
  { id: 'favorites', label: '즐겨찾기 펜', group: 'more', defaultOnBar: true, overflowRank: 17 },
  { id: 'viewMode', label: '보기 방식 (세로·1쪽·양면)', group: 'view', defaultOnBar: false, overflowRank: 6 },
  { id: 'readOnly', label: '읽기 모드', group: 'view', defaultOnBar: false, overflowRank: 5 },
  { id: 'zoomWindow', label: '확대 필기창', group: 'view', defaultOnBar: false, overflowRank: 4 },
  { id: 'nightPdf', label: 'PDF 야간 반전', group: 'view', defaultOnBar: false, overflowRank: 2 },
  { id: 'theme', label: '라이트 / 다크 테마', group: 'view', defaultOnBar: false, overflowRank: 1 },
  { id: 'dock', label: '툴바 위치', group: 'view', defaultOnBar: false, overflowRank: 3 },
  { id: 'pageDrawer', label: '페이지 관리', group: 'more', defaultOnBar: true, overflowRank: 12 },
  { id: 'calendar', label: '캘린더', group: 'more', defaultOnBar: true, overflowRank: 11 },
  { id: 'sync', label: 'Google Drive 동기화', group: 'more', defaultOnBar: true, overflowRank: 10 },
  { id: 'export', label: 'PDF 내보내기', group: 'more', defaultOnBar: false, overflowRank: 8 },
  { id: 'palmRejection', label: '펜 전용 모드', group: 'more', defaultOnBar: false, overflowRank: 7 },
  { id: 'settings', label: '환경설정', group: 'more', defaultOnBar: false, overflowRank: 9 },
];

const DEF_BY_ID = new Map(TOOLBAR_ITEM_DEFS.map((d) => [d.id, d]));

export function getToolbarItemDef(id: ToolbarItemId): ToolbarItemDef {
  const def = DEF_BY_ID.get(id);
  if (!def) throw new Error(`Unknown toolbar item ${id}`);
  return def;
}

export const DEFAULT_TOOLBAR_LAYOUT: ToolbarLayoutEntry[] = TOOLBAR_ITEM_DEFS.map((d) => ({
  id: d.id,
  onBar: d.defaultOnBar,
}));

/**
 * Accepts whatever was saved (older versions, other devices) and returns a complete layout:
 * unknown ids dropped, duplicates removed, new items inserted after their default neighbour,
 * always-on-bar items forced on.
 */
export function normalizeToolbarLayout(raw: unknown): ToolbarLayoutEntry[] {
  const out: ToolbarLayoutEntry[] = [];
  const seen = new Set<ToolbarItemId>();
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const id = (item as { id?: unknown } | null)?.id;
      if (typeof id !== 'string' || !DEF_BY_ID.has(id as ToolbarItemId)) continue;
      const typedId = id as ToolbarItemId;
      if (seen.has(typedId)) continue;
      seen.add(typedId);
      const def = getToolbarItemDef(typedId);
      const onBar = (item as { onBar?: unknown }).onBar;
      out.push({
        id: typedId,
        onBar: def.group === null ? true : typeof onBar === 'boolean' ? onBar : def.defaultOnBar,
      });
    }
  }
  // Items this saved layout does not know about yet
  TOOLBAR_ITEM_DEFS.forEach((def, defaultIdx) => {
    if (seen.has(def.id)) return;
    // Insert right after the closest preceding item (in default order) that is present
    let insertAt = 0;
    for (let i = defaultIdx - 1; i >= 0; i--) {
      const prevIdx = out.findIndex((e) => e.id === TOOLBAR_ITEM_DEFS[i].id);
      if (prevIdx >= 0) {
        insertAt = prevIdx + 1;
        break;
      }
    }
    out.splice(insertAt, 0, { id: def.id, onBar: def.defaultOnBar });
    seen.add(def.id);
  });
  return out;
}

export function setToolbarItemOnBar(
  layout: ToolbarLayoutEntry[],
  id: ToolbarItemId,
  onBar: boolean,
): ToolbarLayoutEntry[] {
  if (getToolbarItemDef(id).group === null) return layout;
  return layout.map((e) => (e.id === id ? { ...e, onBar } : e));
}

export function moveToolbarItem(
  layout: ToolbarLayoutEntry[],
  id: ToolbarItemId,
  delta: -1 | 1,
): ToolbarLayoutEntry[] {
  const idx = layout.findIndex((e) => e.id === id);
  const target = idx + delta;
  if (idx < 0 || target < 0 || target >= layout.length) return layout;
  const next = layout.slice();
  [next[idx], next[target]] = [next[target], next[idx]];
  return next;
}

/** Next bar item to move into its menu when the bar overflows, or null when none is left */
export function nextOverflowCandidate(
  barIds: ToolbarItemId[],
  alreadyOverflowed: ReadonlySet<ToolbarItemId>,
): ToolbarItemId | null {
  let best: ToolbarItemDef | null = null;
  for (const id of barIds) {
    if (alreadyOverflowed.has(id)) continue;
    const def = getToolbarItemDef(id);
    if (def.overflowRank === null) continue;
    if (!best || (best.overflowRank ?? 0) > def.overflowRank) best = def;
  }
  return best?.id ?? null;
}
