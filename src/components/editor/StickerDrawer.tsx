import { useMemo, useRef, useState } from 'react';
import { Check, ImagePlus, ListChecks, Pencil, Trash2, X } from 'lucide-react';
import { optimizeStickerFile } from '../../engine/imageOptimize.ts';
import { getStrokeSvgPath } from '../../engine/inkRenderer.ts';
import { useAppStore } from '../../store/useAppStore.ts';
import type { StickerItem } from '../../types/schema.ts';
import { createId } from '../../utils/pageOps.ts';
import { askConfirm, askText } from '../../utils/askDialog.ts';

interface StickerDrawerProps {
  currentPageId: string;
}

const ALL = '전체';
const DEFAULT_CATEGORY = '내 스티커';
const NEW_CATEGORY = '__new__';
const isBuiltin = (s: StickerItem) => s.id.startsWith('stk_builtin_');

export function StickerDrawer({ currentPageId }: StickerDrawerProps) {
  const {
    stickers,
    setStickerDrawerOpen,
    placeStickerOnPage,
    addCustomStickers,
    moveStickersToCategory,
    removeCustomStickers,
    showToast,
  } = useAppStore();

  const [openedCategory, setOpenedCategory] = useState<string>(ALL);
  /** Selected sticker ids; null = not selecting */
  const [selected, setSelected] = useState<Set<string> | null>(null);
  const [adding, setAdding] = useState<{ done: number; total: number } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const categories = useMemo(() => [...new Set([ALL, ...stickers.map((s) => s.category)])], [stickers]);
  const builtinCategories = useMemo(
    () => new Set(stickers.filter(isBuiltin).map((s) => s.category)),
    [stickers],
  );
  // A category exists only while it has stickers
  const category = categories.includes(openedCategory) ? openedCategory : ALL;
  const isOwnCategory = category !== ALL && !builtinCategories.has(category);
  const ownCategories = categories.filter((c) => c !== ALL && !builtinCategories.has(c));
  const shown = category === ALL ? stickers : stickers.filter((s) => s.category === category);
  const selectable = shown.filter((s) => !isBuiltin(s));

  const openCategory = (cat: string) => {
    setOpenedCategory(cat);
    if (selected) setSelected(new Set());
  };

  const toggle = (id: string) =>
    setSelected((cur) => {
      const next = new Set(cur);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  /** Asks for a category name; null when cancelled or not allowed */
  const askCategoryName = async (title: string, initial = ''): Promise<string | null> => {
    const name = await askText({ title, initial, confirmLabel: '저장' });
    if (!name) return null;
    if (name === ALL || builtinCategories.has(name)) {
      showToast(`'${name}'은(는) 분류 이름으로 쓸 수 없습니다.`);
      return null;
    }
    return name;
  };

  const handleAddFiles = async (files: File[]) => {
    const target = isOwnCategory ? category : DEFAULT_CATEGORY;
    const startedAt = Date.now();
    let added = 0;
    // One at a time: decoding many pictures at once can run a tablet out of memory
    for (const [i, file] of files.entries()) {
      setAdding({ done: i, total: files.length });
      try {
        const optimized = await optimizeStickerFile(file);
        await addCustomStickers([
          {
            id: createId('sticker'),
            name: file.name.replace(/\.[^.]+$/, '') || '내 스티커',
            category: target,
            kind: 'image',
            dataUrl: optimized.dataUrl,
            aspectRatio: optimized.aspectRatio,
            // Newest first in the book: keeps the order the files were picked in
            createdAt: startedAt - i,
          },
        ]);
        added += 1;
      } catch {
        // Counted below
      }
    }
    setAdding(null);
    const failed = files.length - added;
    if (added === 0) showToast('스티커 이미지를 열 수 없었습니다.');
    else {
      showToast(
        `스티커 ${added}개를 추가했습니다.${failed > 0 ? ` ${failed}개는 열 수 없었습니다.` : ''}`,
      );
    }
  };

  const handleMove = async (target: string) => {
    if (!selected?.size) return;
    const name = target === NEW_CATEGORY ? await askCategoryName('새 분류 이름') : target;
    if (!name) return;
    try {
      await moveStickersToCategory([...selected], name);
      setSelected(null);
      showToast(`스티커 ${selected.size}개를 '${name}'(으)로 옮겼습니다.`);
    } catch {
      showToast('스티커를 옮기지 못했습니다.');
    }
  };

  const handleRenameCategory = async () => {
    const name = await askCategoryName('분류 이름 바꾸기', category);
    if (!name || name === category) return;
    if (
      categories.includes(name) &&
      !(await askConfirm({
        title: '두 분류를 하나로 합칠까요?',
        message: `'${name}' 분류가 이미 있습니다.`,
        confirmLabel: '합치기',
      }))
    ) {
      return;
    }
    try {
      await moveStickersToCategory(selectable.map((s) => s.id), name);
      openCategory(name);
    } catch {
      showToast('분류 이름을 바꾸지 못했습니다.');
    }
  };

  const handleDeleteSelected = async () => {
    if (!selected?.size) return;
    const ok = await askConfirm({
      title: `스티커 ${selected.size}개를 삭제할까요?`,
      message: '이미 페이지에 붙인 스티커는 그대로 남습니다.',
      confirmLabel: '삭제',
      danger: true,
    });
    if (!ok) return;
    try {
      await removeCustomStickers([...selected]);
      setSelected(null);
      showToast(`스티커 ${selected.size}개를 삭제했습니다.`);
    } catch {
      showToast('스티커를 삭제하지 못했습니다.');
    }
  };

  return (
    <aside className="page-drawer" aria-label="커스텀 스티커북">
      <div className="page-drawer-header">
        <strong style={{ fontSize: 14 }}>스티커북 ({stickers.length})</strong>
        <button
          type="button"
          className="icon-btn"
          onClick={() => setStickerDrawerOpen(false)}
          aria-label="스티커북 닫기"
        >
          <X size={16} />
        </button>
      </div>

      <div className="page-drawer-tabs sticker-categories">
        {categories.map((cat) => (
          <button
            key={cat}
            type="button"
            className={`page-drawer-tab ${category === cat ? 'is-active' : ''}`}
            aria-pressed={category === cat}
            onClick={() => openCategory(cat)}
          >
            {cat}
          </button>
        ))}
      </div>

      <div className="page-drawer-body">
        <div className="sticker-actions">
          {selected ? (
            <>
              <strong>{selected.size}개 선택</strong>
              <button
                type="button"
                className="btn"
                disabled={selectable.length === 0}
                onClick={() =>
                  setSelected(
                    selected.size === selectable.length ? new Set() : new Set(selectable.map((s) => s.id)),
                  )
                }
              >
                전체 선택
              </button>
              <button type="button" className="btn" onClick={() => setSelected(null)}>
                취소
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                id="btn-sticker-select"
                className="btn"
                disabled={selectable.length === 0}
                onClick={() => setSelected(new Set())}
              >
                <ListChecks size={14} /> 선택
              </button>
              {isOwnCategory && (
                <button type="button" className="btn" onClick={() => void handleRenameCategory()}>
                  <Pencil size={13} /> 분류 이름 변경
                </button>
              )}
            </>
          )}
        </div>

        <div className="sticker-grid">
          {shown.map((st) => {
            const builtin = isBuiltin(st);
            const isSelected = selected?.has(st.id) ?? false;
            return (
              <div key={st.id} className={`sticker-tile ${isSelected ? 'is-selected' : ''}`}>
                <button
                  type="button"
                  className="sticker-tile-btn"
                  data-sticker-id={st.id}
                  disabled={Boolean(selected) && builtin}
                  aria-pressed={selected ? isSelected : undefined}
                  onClick={() => (selected ? toggle(st.id) : placeStickerOnPage(currentPageId, st))}
                  title={selected ? st.name : `${st.name} 배치`}
                >
                  {st.kind === 'image' && st.dataUrl ? (
                    <img
                      src={st.dataUrl}
                      alt={st.name}
                      className="sticker-tile-preview"
                      loading="lazy"
                      decoding="async"
                    />
                  ) : (
                    <svg viewBox="0 0 1000 1000" className="sticker-tile-preview">
                      {(st.strokes ?? []).map((stroke) => {
                        const d = getStrokeSvgPath(stroke, 1000, 1000);
                        return d ? (
                          <path
                            key={stroke.id}
                            d={d}
                            fill={stroke.color}
                            fillOpacity={stroke.opacity}
                          />
                        ) : null;
                      })}
                    </svg>
                  )}
                  <span className="sticker-tile-name">{st.name}</span>
                </button>
                {isSelected && (
                  <span className="sticker-tile-check" aria-hidden="true">
                    <Check size={12} />
                  </span>
                )}
                {!builtin && !selected && (
                  <button
                    type="button"
                    className="sticker-tile-del"
                    onClick={() => void removeCustomStickers([st.id])}
                    aria-label={`${st.name} 삭제`}
                    title="스티커 삭제"
                  >
                    <Trash2 size={11} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>

      <div className="page-drawer-footer">
        {selected ? (
          <div className="sticker-actions">
            <select
              className="text-input"
              aria-label="선택한 스티커를 옮길 분류"
              value=""
              disabled={selected.size === 0}
              onChange={(e) => void handleMove(e.target.value)}
            >
              <option value="" disabled>
                분류 이동…
              </option>
              {[...new Set([DEFAULT_CATEGORY, ...ownCategories])].map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
              <option value={NEW_CATEGORY}>+ 새 분류…</option>
            </select>
            <button
              type="button"
              className="btn"
              style={{ color: 'var(--danger)' }}
              disabled={selected.size === 0}
              onClick={() => void handleDeleteSelected()}
            >
              <Trash2 size={14} /> 삭제
            </button>
          </div>
        ) : (
          <>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="image/png,image/svg+xml,image/webp,image/jpeg"
              className="sr-only"
              onChange={(e) => {
                // Copied first: clearing the input (so the same file can be picked again) empties it
                const files = Array.from(e.target.files ?? []);
                e.target.value = '';
                if (files.length > 0) void handleAddFiles(files);
              }}
            />
            <button
              type="button"
              id="btn-add-custom-sticker"
              className="btn btn-primary"
              disabled={adding !== null}
              onClick={() => fileInputRef.current?.click()}
            >
              <ImagePlus size={15} />
              {adding ? `${adding.done + 1}/${adding.total} 추가 중…` : '+ 이미지 스티커 추가'}
            </button>
          </>
        )}
      </div>
    </aside>
  );
}
