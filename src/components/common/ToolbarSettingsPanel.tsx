import { useMemo } from 'react';
import { ChevronDown, ChevronUp, RotateCcw } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore.ts';
import {
  DEFAULT_TOOLBAR_LAYOUT,
  getToolbarItemDef,
  moveToolbarItem,
  normalizeToolbarLayout,
  setToolbarItemOnBar,
  type ToolbarMenuGroup,
} from '../../engine/toolbarLayout.ts';

const MENU_HINT: Record<ToolbarMenuGroup, string> = {
  insert: '끄면 ＋ 메뉴로',
  view: '끄면 보기 메뉴로',
  more: '끄면 ⋯ 메뉴로',
};

/** Settings tab: choose which toolbar items sit on the bar, and their order */
export function ToolbarSettingsPanel() {
  const toolbarLayout = useAppStore((s) => s.settings.toolbarLayout);
  const setToolbarLayout = useAppStore((s) => s.setToolbarLayout);
  const layout = useMemo(() => normalizeToolbarLayout(toolbarLayout), [toolbarLayout]);

  return (
    <div id="toolbar-settings-panel" className="toolbar-settings">
      <p className="toolbar-settings-intro">
        켜 둔 항목은 도구줄에 바로 보이고, 끈 항목은 ＋ / 보기 / ⋯ 메뉴 안에 들어갑니다. 화면이
        좁으면 자리가 모자란 항목은 자동으로 메뉴로 옮겨집니다.
      </p>

      <ol className="toolbar-settings-list">
        {layout.map((entry, idx) => {
          const def = getToolbarItemDef(entry.id);
          const required = def.group === null;
          return (
            <li
              key={entry.id}
              className={`toolbar-settings-row ${entry.onBar ? '' : 'is-off'}`}
              data-item={entry.id}
            >
              <label className="toolbar-settings-toggle">
                <input
                  type="checkbox"
                  checked={entry.onBar}
                  disabled={required}
                  onChange={(e) =>
                    setToolbarLayout(setToolbarItemOnBar(layout, entry.id, e.target.checked))
                  }
                  aria-label={`${def.label} 툴바에 표시`}
                />
                <span className="toolbar-settings-label">{def.label}</span>
              </label>
              <span className="toolbar-settings-hint">
                {required ? '항상 표시' : MENU_HINT[def.group as ToolbarMenuGroup]}
              </span>
              <span className="toolbar-settings-move">
                <button
                  type="button"
                  className="icon-btn"
                  disabled={idx === 0}
                  onClick={() => setToolbarLayout(moveToolbarItem(layout, entry.id, -1))}
                  aria-label={`${def.label} 앞으로`}
                  title="앞으로"
                >
                  <ChevronUp size={15} />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  disabled={idx === layout.length - 1}
                  onClick={() => setToolbarLayout(moveToolbarItem(layout, entry.id, 1))}
                  aria-label={`${def.label} 뒤로`}
                  title="뒤로"
                >
                  <ChevronDown size={15} />
                </button>
              </span>
            </li>
          );
        })}
      </ol>

      <button
        type="button"
        id="btn-toolbar-reset"
        className="btn"
        onClick={() => setToolbarLayout(DEFAULT_TOOLBAR_LAYOUT)}
      >
        <RotateCcw size={14} /> 기본 배치로 되돌리기
      </button>
    </div>
  );
}
