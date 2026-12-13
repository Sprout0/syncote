import { useMemo, useRef, useState } from 'react';
import { ImagePlus, Trash2, X } from 'lucide-react';
import { computeSavingsPercent, formatBytes, optimizeStickerFile } from '../../engine/imageOptimize.ts';
import { getStrokeSvgPath } from '../../engine/inkRenderer.ts';
import { useAppStore } from '../../store/useAppStore.ts';
import type { StickerItem } from '../../types/schema.ts';
import { createId } from '../../utils/pageOps.ts';

interface StickerDrawerProps {
  currentPageId: string;
}

export function StickerDrawer({ currentPageId }: StickerDrawerProps) {
  const {
    stickers,
    setStickerDrawerOpen,
    placeStickerOnPage,
    addCustomSticker,
    removeCustomSticker,
    showToast,
  } = useAppStore();

  const [category, setCategory] = useState<string>('전체');
  const fileInputRef = useRef<HTMLInputElement>(null);

  const categories = useMemo(() => {
    const set = new Set<string>(['전체']);
    stickers.forEach((s) => set.add(s.category));
    return Array.from(set);
  }, [stickers]);

  const filtered = useMemo(() => {
    if (category === '전체') return stickers;
    return stickers.filter((s) => s.category === category);
  }, [stickers, category]);

  const handleUploadSticker = async (file: File) => {
    try {
      const optimized = await optimizeStickerFile(file);
      const item: StickerItem = {
        id: createId('sticker'),
        name: file.name.replace(/\.[^.]+$/, '') || '내 스티커',
        category: '내 스티커',
        kind: 'image',
        dataUrl: optimized.dataUrl,
        aspectRatio: optimized.aspectRatio,
        createdAt: Date.now(),
      };
      await addCustomSticker(item);
      if (optimized.originalBytes > 0 && optimized.optimizedBytes < optimized.originalBytes) {
        const pct = computeSavingsPercent(optimized.originalBytes, optimized.optimizedBytes);
        showToast(
          `스티커 추가됨 (${formatBytes(optimized.originalBytes)} → ${formatBytes(optimized.optimizedBytes)}, ${pct}% 절감)`,
        );
      } else {
        showToast('스티커가 추가되었습니다.');
      }
    } catch {
      showToast('스티커 이미지를 처리하지 못했습니다.');
    }
  };

  return (
    <aside className="page-drawer" aria-label="커스텀 스티커북">
      <div className="page-drawer-header">
        <strong style={{ fontSize: 14 }}>스티커북 ({stickers.length})</strong>
        <button
          type="button"
          className="icon-btn"
          style={{ width: 28, height: 28 }}
          onClick={() => setStickerDrawerOpen(false)}
          aria-label="스티커북 닫기"
        >
          <X size={16} />
        </button>
      </div>

      <div className="page-drawer-tabs" style={{ flexWrap: 'wrap' }}>
        {categories.map((cat) => (
          <button
            key={cat}
            type="button"
            className={`page-drawer-tab ${category === cat ? 'is-active' : ''}`}
            onClick={() => setCategory(cat)}
          >
            {cat}
          </button>
        ))}
      </div>

      <div className="page-drawer-body">
        <div className="sticker-grid">
          {filtered.map((st) => {
            const isBuiltin = st.id.startsWith('stk_builtin_');
            return (
              <div key={st.id} className="sticker-tile">
                <button
                  type="button"
                  className="sticker-tile-btn"
                  onClick={() => placeStickerOnPage(currentPageId, st)}
                  title={`${st.name} 배치`}
                >
                  {st.kind === 'image' && st.dataUrl ? (
                    <img src={st.dataUrl} alt={st.name} className="sticker-tile-preview" />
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
                {!isBuiltin && (
                  <button
                    type="button"
                    className="sticker-tile-del"
                    onClick={() => void removeCustomSticker(st.id)}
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
        <input
          ref={fileInputRef}
          type="file"
          accept="image/png,image/svg+xml,image/webp,image/jpeg"
          className="sr-only"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) {
              void handleUploadSticker(f);
              e.target.value = '';
            }
          }}
        />
        <button
          type="button"
          id="btn-add-custom-sticker"
          className="btn btn-primary"
          onClick={() => fileInputRef.current?.click()}
        >
          <ImagePlus size={15} /> + 이미지 스티커 추가
        </button>
      </div>
    </aside>
  );
}
