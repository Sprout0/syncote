import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import {
  AlertCircle,
  ArrowLeft,
  BookOpenCheck,
  Brush,
  CalendarDays,
  Check,
  ClipboardPaste,
  Cloud,
  CloudOff,
  Contrast,
  Download,
  Ellipsis,
  Eraser,
  EyeOff,
  Hand,
  Highlighter,
  ImagePlus,
  Lasso,
  LayoutGrid,
  Moon,
  PanelLeft,
  PanelRight,
  PanelTop,
  Pencil,
  PenTool,
  Pipette,
  Plus,
  Redo2,
  RefreshCw,
  ScanSearch,
  Settings,
  Settings2,
  ShieldCheck,
  SidebarOpen,
  Smile,
  Sticker,
  Sun,
  Type,
  Undo2,
  X,
} from 'lucide-react';
import {
  HIGHLIGHTER_SWATCHES,
  PEN_SWATCHES,
  TAPE_SWATCHES,
} from '../../db/defaults.ts';
import { useAppStore } from '../../store/useAppStore.ts';
import {
  TOOLBAR_MENU_LABELS,
  getToolbarItemDef,
  nextOverflowCandidate,
  normalizeToolbarLayout,
  type ToolbarItemId,
  type ToolbarMenuGroup,
} from '../../engine/toolbarLayout.ts';
import type {
  ActiveTool,
  NotebookMeta,
  PenKind,
  TapePattern,
  ToolbarDock,
  ViewMode,
} from '../../types/schema.ts';

interface EditorToolbarProps {
  notebook: NotebookMeta;
  exporting: boolean;
  onExportPdf: () => void;
  onRequestImagePicker: () => void;
}

/** A toolbar item with a single action: shown as an icon on the bar or a row in its menu */
interface SimpleToolbarItem {
  domId: string;
  icon: ReactNode;
  label: string;
  title: string;
  active?: boolean;
  disabled?: boolean;
  className?: string;
  barStyle?: CSSProperties;
  badge?: ReactNode;
  onActivate: (anchor: HTMLElement) => void;
}

interface SizeNumberInputProps {
  id: string;
  value: number;
  min: number;
  max: number;
  step: number;
  ariaLabel: string;
  onChange: (nextVal: number) => void;
}

function SizeNumberInput({
  id,
  value,
  min,
  max,
  step,
  ariaLabel,
  onChange,
}: SizeNumberInputProps) {
  const [focused, setFocused] = useState(false);
  const [draft, setDraft] = useState(value.toFixed(1));

  const formatVal = (v: number) => {
    const rounded = Math.round(v * 10) / 10;
    return Number.isInteger(rounded) && step >= 1 ? String(rounded) : rounded.toFixed(1);
  };

  const commitValue = (raw: string) => {
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) {
      setDraft(formatVal(value));
      return;
    }
    const clamped = Math.round(Math.max(min, Math.min(max, parsed)) * 10) / 10;
    onChange(clamped);
    setDraft(formatVal(clamped));
  };

  return (
    <input
      id={id}
      type="number"
      className="tool-size-input"
      min={min}
      max={max}
      step={step}
      value={focused ? draft : formatVal(value)}
      aria-label={ariaLabel}
      onFocus={(e) => {
        setFocused(true);
        setDraft(formatVal(value));
        e.currentTarget.select();
      }}
      onChange={(e) => {
        const nextRaw = e.target.value;
        setDraft(nextRaw);
        const parsed = Number(nextRaw);
        if (nextRaw.trim() !== '' && Number.isFinite(parsed) && parsed >= min && parsed <= max) {
          onChange(Math.round(parsed * 10) / 10);
        }
      }}
      onBlur={() => {
        setFocused(false);
        commitValue(draft);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          commitValue(draft);
          e.currentTarget.blur();
        } else if (e.key === 'Escape') {
          setDraft(formatVal(value));
          setFocused(false);
          e.currentTarget.blur();
        }
      }}
    />
  );
}

const EMPTY_OVERFLOW: ReadonlySet<ToolbarItemId> = new Set();

const PEN_TOOLS: { kind: PenKind; label: string; Icon: typeof PenTool }[] = [
  { kind: 'fountain', label: '만년필', Icon: PenTool },
  { kind: 'ballpoint', label: '볼펜', Icon: Pencil },
  { kind: 'brush', label: '브러시', Icon: Brush },
  { kind: 'highlighter', label: '형광펜', Icon: Highlighter },
];

export function EditorToolbar({
  notebook,
  exporting,
  onExportPdf,
  onRequestImagePicker,
}: EditorToolbarProps) {
  const setTrackerDialog = useAppStore((s) => s.setTrackerDialog);
  const {
    currentPageId,
    activeTool,
    readOnlyMode,
    pageDrawerOpen,
    calendarDrawerOpen,
    stickerDrawerOpen,
    zoomWindowOpen,
    clipboard,
    settings,
    googleConnected,
    googleSessionExpired,
    syncStatus,
    pendingSyncCount,
    canUndo,
    canRedo,
    closeEditor,
    renameNotebook,
    setViewMode,
    setReadOnlyMode,
    undo,
    redo,
    setActiveTool,
    updatePenConfig,
    setEraserMode,
    setEraserSize,
    setHighlighterOnlyEraser,
    setStraightLineHighlighter,
    setShapeSnapEnabled,
    setTapeColor,
    setTapePattern,
    setAllTapesRevealed,
    applyPenFavorite,
    addCurrentPenToFavorites,
    removePenFavorite,
    pasteClipboardToPage,
    setPalmRejection,
    setPdfNightMode,
    setThemeMode,
    setToolbarDock,
    setPageDrawerOpen,
    setCalendarDrawerOpen,
    setStickerDrawerOpen,
    setZoomWindowOpen,
    setSettingsOpen,
    openSettingsTab,
    syncNow,
    pushRecentColor,
    eyedropperTarget,
    setEyedropperTarget,
  } = useAppStore();

  const [openPopover, setOpenPopover] = useState<
    'tool' | 'dock' | 'tape' | ToolbarMenuGroup | null
  >(null);
  const [popoverPos, setPopoverPos] = useState<{ top: number; left: number }>({
    top: 64,
    left: 16,
  });
  const toolbarRef = useRef<HTMLElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!openPopover) return;
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        popoverRef.current &&
        !popoverRef.current.contains(target) &&
        toolbarRef.current &&
        !toolbarRef.current.contains(target)
      ) {
        setOpenPopover(null);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, [openPopover]);

  const positionPopoverFromButton = (el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    const dock = settings.toolbarDock;
    const popW = 288; // editor.css .tool-popover
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    if (dock === 'top') {
      const left = Math.max(12, Math.min(vw - popW - 12, rect.left));
      const top = Math.min(vh - 300, rect.bottom + 8);
      setPopoverPos({ top, left });
    } else if (dock === 'left') {
      const left = Math.min(vw - popW - 12, rect.right + 10);
      const top = Math.max(12, Math.min(vh - 320, rect.top));
      setPopoverPos({ top, left });
    } else {
      const left = Math.max(12, rect.left - popW - 10);
      const top = Math.max(12, Math.min(vh - 320, rect.top));
      setPopoverPos({ top, left });
    }
  };

  const handleToolClick = (tool: ActiveTool, el: HTMLElement) => {
    if (tool === 'hand' || tool === 'lasso' || tool === 'text') {
      setActiveTool(tool);
      setOpenPopover(null);
      return;
    }

    if (tool === 'tape') {
      if (activeTool === 'tape' && !readOnlyMode) {
        positionPopoverFromButton(el);
        setOpenPopover((prev) => (prev === 'tape' ? null : 'tape'));
      } else {
        setActiveTool('tape');
        setOpenPopover(null);
      }
      return;
    }

    if (activeTool === tool && !readOnlyMode) {
      positionPopoverFromButton(el);
      setOpenPopover((prev) => (prev === 'tool' ? null : 'tool'));
    } else {
      setActiveTool(tool);
      setOpenPopover(null);
    }
  };

  const handleRenameTitle = () => {
    const next = window.prompt('노트북 제목 변경', notebook.title);
    if (next && next.trim()) {
      void renameNotebook(notebook.id, next.trim());
    }
  };

  const isDark =
    settings.themeMode === 'dark' ||
    (settings.themeMode === 'system' &&
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-color-scheme: dark)').matches);

  const undoEnabled = canUndo(currentPageId ?? undefined);
  const redoEnabled = canRedo(currentPageId ?? undefined);
  const hasClipboard = Boolean(
    clipboard && (clipboard.strokes.length > 0 || clipboard.elements.length > 0),
  );

  const activePenKind: PenKind | null =
    activeTool === 'fountain' ||
    activeTool === 'ballpoint' ||
    activeTool === 'brush' ||
    activeTool === 'highlighter'
      ? activeTool
      : null;

  const layout = useMemo(
    () => normalizeToolbarLayout(settings.toolbarLayout),
    [settings.toolbarLayout],
  );
  const dock = settings.toolbarDock;
  const menuAnchorRef = useRef<HTMLElement | null>(null);
  const [barSize, setBarSize] = useState({ w: 0, h: 0 });

  useEffect(() => {
    const el = toolbarRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      setBarSize((prev) =>
        prev.w === el.clientWidth && prev.h === el.clientHeight
          ? prev
          : { w: el.clientWidth, h: el.clientHeight },
      );
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Anything that changes what fits on the bar; a new key starts packing from scratch
  const packKey = [
    layout.map((e) => `${e.id}:${e.onBar ? 1 : 0}`).join(','),
    hasClipboard,
    dock,
    readOnlyMode,
    settings.penFavorites.length,
    barSize.w,
    barSize.h,
  ].join('|');
  // Items moved into their menu because the bar ran out of room
  const [overflowState, setOverflowState] = useState<{
    key: string;
    ids: ReadonlySet<ToolbarItemId>;
  }>({ key: '', ids: new Set() });
  const overflowIds: ReadonlySet<ToolbarItemId> =
    overflowState.key === packKey ? overflowState.ids : EMPTY_OVERFLOW;

  // While the bar overflows, move the next lowest-priority item into its menu (before paint)
  useLayoutEffect(() => {
    const el = toolbarRef.current;
    if (!el) return;
    const overflowing =
      dock === 'top' ? el.scrollWidth > el.clientWidth + 1 : el.scrollHeight > el.clientHeight + 1;
    if (!overflowing) return;
    const barIds = layout.filter((e) => e.onBar).map((e) => e.id);
    const next = nextOverflowCandidate(barIds, overflowIds);
    if (!next) return;
    // Measuring the DOM and storing the result is what a layout effect is for
    // oxlint-disable-next-line react/set-state-in-effect
    setOverflowState({ key: packKey, ids: new Set(overflowIds).add(next) });
  }, [dock, layout, overflowIds, packKey]);

  const isOnBar = (id: ToolbarItemId) =>
    (layout.find((e) => e.id === id)?.onBar ?? false) && !overflowIds.has(id);

  const openMenu = (menu: ToolbarMenuGroup, el: HTMLElement) => {
    menuAnchorRef.current = el;
    positionPopoverFromButton(el);
    setOpenPopover((prev) => (prev === menu ? null : menu));
  };

  const syncTitle = !googleConnected
    ? 'Google Drive 동기화 설정'
    : googleSessionExpired
      ? 'Google 인증 만료 — 클릭하여 재연결'
      : syncStatus === 'syncing'
        ? 'Google Drive 동기화 중...'
        : syncStatus === 'error'
          ? 'Google Drive 동기화 실패 — 클릭하여 다시 시도'
          : pendingSyncCount > 0
            ? `Google Drive 동기화 (대기 ${pendingSyncCount}건)`
            : 'Google Drive 지금 동기화';

  /** Single-action items, rendered as a bar icon or as a menu row */
  const simpleItem = (id: ToolbarItemId): SimpleToolbarItem | null => {
    const toolActive = (tool: ActiveTool) => activeTool === tool && !readOnlyMode;
    switch (id) {
      case 'lasso':
        return {
          domId: 'btn-tool-lasso',
          icon: <Lasso size={17} />,
          label: '올가미',
          title: '올가미 (선택 · 이동 · 크기 · 회전 · 색상 변경 · 복사 · 스티커 저장)',
          active: toolActive('lasso'),
          onActivate: (el) => handleToolClick('lasso', el),
        };
      case 'hand':
        return {
          domId: 'btn-tool-hand',
          icon: <Hand size={17} />,
          label: '손 도구',
          title: '손 도구 (이동 · 선택 · 스크롤)',
          active: toolActive('hand'),
          onActivate: (el) => handleToolClick('hand', el),
        };
      case 'text':
        return {
          domId: 'btn-tool-text',
          icon: <Type size={17} />,
          label: '텍스트',
          title: '텍스트 & 체크리스트 타이핑',
          active: toolActive('text'),
          onActivate: (el) => handleToolClick('text', el),
        };
      case 'image':
        return {
          domId: 'btn-tool-image',
          icon: <ImagePlus size={17} />,
          label: '사진',
          title: '사진 삽입 및 사각형/자유 자르기',
          active: toolActive('image'),
          onActivate: () => {
            setActiveTool('image');
            setOpenPopover(null);
            onRequestImagePicker();
          },
        };
      case 'sticker':
        return {
          domId: 'btn-tool-sticker',
          icon: <Sticker size={17} />,
          label: '스티커',
          title: '커스텀 스티커북',
          active: stickerDrawerOpen,
          onActivate: () => {
            setStickerDrawerOpen(!stickerDrawerOpen);
            setOpenPopover(null);
          },
        };
      case 'tracker':
        return {
          domId: 'btn-insert-tracker',
          icon: <Smile size={17} />,
          label: '습관·기분 트래커',
          title: '오늘 기록 · 월간 습관표 · 기분 달력 넣기',
          active: false,
          onActivate: () => {
            setTrackerDialog('insert');
            setOpenPopover(null);
          },
        };
      case 'tape':
        return {
          domId: 'btn-tool-tape',
          icon: <EyeOff size={17} />,
          label: '마스킹 테이프',
          title: '마스킹 테이프 / 암기용 가림막 (다시 누르면 색상·패턴 설정)',
          active: toolActive('tape'),
          barStyle:
            dock === 'top' ? { borderBottom: `2.5px solid ${settings.tapeColor}` } : undefined,
          onActivate: (el) => handleToolClick('tape', el),
        };
      case 'paste':
        if (!hasClipboard) return null;
        return {
          domId: 'btn-paste',
          icon: <ClipboardPaste size={17} />,
          label: '붙여넣기',
          title: '복사한 항목 붙여넣기 (Ctrl+V)',
          active: true,
          onActivate: () => pasteClipboardToPage(),
        };
      case 'readOnly':
        return {
          domId: 'btn-read-only',
          icon: <BookOpenCheck size={17} />,
          label: readOnlyMode ? '읽기 전용 끄기' : '읽기 모드',
          title: '읽기 전용 모드 (하이퍼링크 원탭 이동)',
          active: readOnlyMode,
          onActivate: () => {
            setReadOnlyMode(!readOnlyMode);
            setOpenPopover(null);
          },
        };
      case 'zoomWindow':
        return {
          domId: 'btn-zoom-window',
          icon: <ScanSearch size={17} />,
          label: '확대 필기창',
          title: '확대 필기창 (자동 줄 이동)',
          active: zoomWindowOpen,
          onActivate: () => setZoomWindowOpen(!zoomWindowOpen),
        };
      case 'nightPdf':
        return {
          domId: 'btn-night-pdf',
          icon: <Contrast size={17} />,
          label: 'PDF 야간 반전',
          title: 'PDF 야간 반전 모드 (원본 내보내기 유지)',
          active: settings.pdfNightMode,
          onActivate: () => setPdfNightMode(!settings.pdfNightMode),
        };
      case 'theme':
        return {
          domId: 'btn-editor-theme',
          icon: isDark ? <Sun size={17} /> : <Moon size={17} />,
          label: isDark ? '라이트 테마' : '다크 테마',
          title: isDark ? '라이트 테마로 전환' : '다크 테마로 전환',
          onActivate: () => setThemeMode(isDark ? 'light' : 'dark'),
        };
      case 'dock':
        return {
          domId: 'btn-dock-menu',
          icon:
            dock === 'left' ? (
              <PanelLeft size={17} />
            ) : dock === 'right' ? (
              <PanelRight size={17} />
            ) : (
              <PanelTop size={17} />
            ),
          label: '툴바 위치',
          title: '툴바 위치 변경 (상단 / 좌측 / 우측)',
          active: openPopover === 'dock',
          onActivate: (el) => {
            positionPopoverFromButton(el);
            setOpenPopover((prev) => (prev === 'dock' ? null : 'dock'));
          },
        };
      case 'pageDrawer':
        return {
          domId: 'btn-page-drawer',
          icon: <SidebarOpen size={17} />,
          label: '페이지 관리',
          title: '페이지 관리 · 북마크 · 목차 · 날짜 연결',
          active: pageDrawerOpen,
          onActivate: () => setPageDrawerOpen(!pageDrawerOpen),
        };
      case 'calendar':
        return {
          domId: 'btn-calendar-drawer',
          icon: <CalendarDays size={17} />,
          label: '캘린더',
          title: 'Google 캘린더 일정 패널',
          active: calendarDrawerOpen,
          onActivate: () => setCalendarDrawerOpen(!calendarDrawerOpen),
        };
      case 'sync':
        return {
          domId: 'btn-editor-sync',
          icon:
            syncStatus === 'syncing' ? (
              <RefreshCw size={17} className="sync-spin" />
            ) : syncStatus === 'offline' ? (
              <CloudOff size={17} />
            ) : syncStatus === 'error' || googleSessionExpired ? (
              <AlertCircle size={17} color="#dc2626" />
            ) : (
              <Cloud size={17} color={googleConnected ? 'var(--accent)' : undefined} />
            ),
          label: 'Google Drive 동기화',
          title: syncTitle,
          className: 'sync-icon-btn',
          disabled: syncStatus === 'syncing',
          badge:
            (pendingSyncCount > 0 || googleSessionExpired || syncStatus === 'error') &&
            syncStatus !== 'syncing' ? (
              <span
                className={`sync-badge-dot ${googleSessionExpired || syncStatus === 'error' ? 'is-error' : ''}`}
              />
            ) : null,
          onActivate: () => {
            if (googleConnected && !googleSessionExpired) {
              void syncNow();
            } else {
              openSettingsTab('sync');
            }
          },
        };
      case 'export':
        return {
          domId: 'btn-export-pdf',
          icon: <Download size={17} />,
          label: '내보내기·공유',
          title: '필기를 합친 PDF나 이미지로 저장·공유',
          disabled: exporting,
          onActivate: () => onExportPdf(),
        };
      case 'palmRejection':
        return {
          domId: 'btn-palm-rejection',
          icon: <ShieldCheck size={17} />,
          label: '펜 전용 모드',
          title: settings.palmRejection
            ? '펜 전용 모드 켜짐 (손가락은 스크롤만 동작)'
            : '펜 전용 모드 꺼짐 (손가락·마우스 필기 가능)',
          active: settings.palmRejection,
          onActivate: () => setPalmRejection(!settings.palmRejection),
        };
      case 'settings':
        return {
          domId: 'btn-editor-settings',
          icon: <Settings size={17} />,
          label: '환경설정',
          title: '환경설정 & S펜 테스트',
          onActivate: () => setSettingsOpen(true),
        };
      default:
        return null;
    }
  };

  const renderViewModeControl = () => (
    <div className="segmented-control" role="group" aria-label="페이지 보기 방식">
      {(
        [
          { mode: 'vertical', label: '세로' },
          { mode: 'single', label: '1쪽' },
          { mode: 'spread', label: '양면' },
        ] as { mode: ViewMode; label: string }[]
      ).map((opt) => (
        <button
          key={opt.mode}
          type="button"
          id={`btn-view-${opt.mode}`}
          className={`segmented-btn ${notebook.viewMode === opt.mode ? 'is-active' : ''}`}
          onClick={() => void setViewMode(opt.mode)}
          title={`${opt.label} 보기`}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );

  const renderFavorites = () => (
    <div className="fav-pen-list" aria-label="즐겨찾기 펜 바">
      {settings.penFavorites.map((fav) => {
        const cfg = settings.penConfigs[fav.tool];
        const isMatched =
          !readOnlyMode &&
          activeTool === fav.tool &&
          cfg.color.toLowerCase() === fav.color.toLowerCase() &&
          Math.abs(cfg.size - fav.size) < 0.2;
        return (
          <button
            key={fav.id}
            type="button"
            className={`fav-pen-dot ${isMatched ? 'is-active' : ''}`}
            style={{ backgroundColor: fav.color }}
            onClick={() => {
              applyPenFavorite(fav);
              setOpenPopover(null);
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              removePenFavorite(fav.id);
            }}
            title={`${fav.label} 프리셋 적용 (우클릭: 목록에서 빼기)`}
            aria-label={`즐겨찾기 펜 ${fav.label}`}
          >
            <span className="fav-pen-dot-badge">
              {fav.tool === 'highlighter' ? 'H' : fav.tool === 'brush' ? 'B' : 'P'}
            </span>
          </button>
        );
      })}
      <button
        type="button"
        id="btn-add-fav-pen"
        className="icon-btn"
        style={{ width: 26, height: 26 }}
        onClick={() => addCurrentPenToFavorites()}
        title="현재 펜을 즐겨찾기에 추가"
        aria-label="즐겨찾기 펜 추가"
      >
        <Plus size={14} />
      </button>
    </div>
  );

  const renderBarItem = (id: ToolbarItemId) => {
    switch (id) {
      case 'undoRedo':
        return (
          <Fragment key={id}>
            <button
              type="button"
              id="btn-undo"
              className="icon-btn"
              disabled={!undoEnabled}
              onClick={() => undo()}
              title="실행 취소 (Ctrl+Z / 두 손가락 탭)"
              aria-label="실행 취소"
            >
              <Undo2 size={17} />
            </button>
            <button
              type="button"
              id="btn-redo"
              className="icon-btn"
              disabled={!redoEnabled}
              onClick={() => redo()}
              title="다시 실행 (Ctrl+Shift+Z / 세 손가락 탭)"
              aria-label="다시 실행"
            >
              <Redo2 size={17} />
            </button>
          </Fragment>
        );
      case 'pens':
        return (
          <Fragment key={id}>
            {PEN_TOOLS.map(({ kind, label, Icon }) => {
              const isSelected = activeTool === kind && !readOnlyMode;
              const cfg = settings.penConfigs[kind];
              return (
                <button
                  key={kind}
                  type="button"
                  id={`btn-tool-${kind}`}
                  className={`icon-btn ${dock === 'top' ? 'has-ink-line' : ''} ${isSelected ? 'is-active' : ''}`}
                  style={{
                    borderBottom: dock === 'top' ? `2.5px solid ${cfg.color}` : undefined,
                  }}
                  onClick={(e) => handleToolClick(kind, e.currentTarget)}
                  title={`${label} (다시 누르면 굵기·색상·도형 보정 설정)`}
                  aria-label={label}
                >
                  <Icon size={17} />
                </button>
              );
            })}
          </Fragment>
        );
      case 'eraser':
        return (
          <button
            key={id}
            type="button"
            id="btn-tool-eraser"
            className={`icon-btn ${activeTool === 'eraser' && !readOnlyMode ? 'is-active' : ''}`}
            onClick={(e) => handleToolClick('eraser', e.currentTarget)}
            title="지우개 (다시 누르면 획/부분 모드 및 형광펜 전용 옵션)"
            aria-label="지우개"
          >
            <Eraser size={17} />
          </button>
        );
      case 'favorites':
        return <Fragment key={id}>{renderFavorites()}</Fragment>;
      case 'viewMode':
        return <Fragment key={id}>{renderViewModeControl()}</Fragment>;
      case 'readOnly':
        return (
          <button
            key={id}
            type="button"
            id="btn-read-only"
            className={`readonly-pill ${readOnlyMode ? 'is-active' : ''}`}
            onClick={() => {
              setReadOnlyMode(!readOnlyMode);
              setOpenPopover(null);
            }}
            title="읽기 전용 모드 (하이퍼링크 원탭 이동)"
          >
            <BookOpenCheck size={15} />
            <span>{readOnlyMode ? '읽기 전용' : '읽기'}</span>
          </button>
        );
      default: {
        const item = simpleItem(id);
        if (!item) return null;
        return (
          <button
            key={id}
            type="button"
            id={item.domId}
            className={`icon-btn ${item.className ?? ''} ${item.active ? 'is-active' : ''}`}
            style={item.barStyle}
            disabled={item.disabled}
            onClick={(e) => item.onActivate(e.currentTarget)}
            title={item.title}
            aria-label={item.label}
            aria-pressed={item.active === undefined ? undefined : item.active}
          >
            {item.icon}
            {item.badge}
          </button>
        );
      }
    }
  };

  const renderMenuItem = (id: ToolbarItemId) => {
    if (id === 'undoRedo') {
      return (
        <div key={id} className="toolbar-menu-split">
          <button
            type="button"
            id="btn-undo"
            className="toolbar-menu-row"
            disabled={!undoEnabled}
            onClick={() => undo()}
          >
            <Undo2 size={16} />
            <span>실행 취소</span>
          </button>
          <button
            type="button"
            id="btn-redo"
            className="toolbar-menu-row"
            disabled={!redoEnabled}
            onClick={() => redo()}
          >
            <Redo2 size={16} />
            <span>다시 실행</span>
          </button>
        </div>
      );
    }
    if (id === 'viewMode') {
      return (
        <div key={id} className="toolbar-menu-block">
          <span className="toolbar-menu-caption">보기 방식</span>
          {renderViewModeControl()}
        </div>
      );
    }
    if (id === 'favorites') {
      return (
        <div key={id} className="toolbar-menu-block">
          <span className="toolbar-menu-caption">즐겨찾기 펜</span>
          {renderFavorites()}
        </div>
      );
    }
    const item = simpleItem(id);
    if (!item) return null;
    return (
      <button
        key={id}
        type="button"
        id={item.domId}
        className={`toolbar-menu-row ${item.active ? 'is-active' : ''}`}
        disabled={item.disabled}
        title={item.title}
        onClick={() => {
          // Close the menu first; tools that open their own settings popover reopen it
          setOpenPopover(null);
          item.onActivate(menuAnchorRef.current ?? toolbarRef.current!);
        }}
      >
        {item.icon}
        <span>{item.label}</span>
        {item.active && <Check size={14} className="toolbar-menu-check" />}
      </button>
    );
  };

  const menuItems = (menu: ToolbarMenuGroup) =>
    layout
      .filter((e) => getToolbarItemDef(e.id).group === menu && !isOnBar(e.id))
      .map((e) => e.id)
      .filter((id) => id !== 'paste' || hasClipboard);

  const MENU_ICONS: Record<ToolbarMenuGroup, ReactNode> = {
    insert: <Plus size={18} />,
    view: <LayoutGrid size={17} />,
    more: <Ellipsis size={18} />,
  };
  const MENU_TITLES: Record<ToolbarMenuGroup, string> = {
    insert: '삽입 (텍스트 · 사진 · 스티커 · 테이프)',
    view: '보기 (보기 방식 · 읽기 · 확대창 · 야간 · 테마)',
    more: '더보기',
  };
  const menuActive = (menu: ToolbarMenuGroup) =>
    openPopover === menu ||
    menuItems(menu).some((id) => {
      const item = simpleItem(id);
      return Boolean(item?.active) && id !== 'paste';
    });

  const renderMenuButton = (menu: ToolbarMenuGroup) => (
    <button
      key={`menu-${menu}`}
      type="button"
      id={`btn-menu-${menu}`}
      className={`icon-btn toolbar-menu-btn ${menuActive(menu) ? 'is-active' : ''}`}
      onClick={(e) => openMenu(menu, e.currentTarget)}
      title={MENU_TITLES[menu]}
      aria-label={TOOLBAR_MENU_LABELS[menu]}
      aria-haspopup="menu"
      aria-expanded={openPopover === menu}
    >
      {MENU_ICONS[menu]}
    </button>
  );

  const zoneOf = (id: ToolbarItemId): string => {
    const group = getToolbarItemDef(id).group;
    if (id === 'favorites') return 'fav';
    if (group === 'view') return 'view';
    if (id === 'pageDrawer' || id === 'calendar' || id === 'sync' || id === 'export' || id === 'palmRejection' || id === 'settings') {
      return 'util';
    }
    return 'edit';
  };

  // Bar content in layout order; a menu button sits where its first item would be
  const barNodes: ReactNode[] = [];
  const placedMenus = new Set<ToolbarMenuGroup>();
  let lastZone: string | null = null;
  let spacerPlaced = false;
  const pushWithDivider = (zone: string, node: ReactNode, key: string) => {
    if (zone === 'util' && !spacerPlaced) {
      barNodes.push(<div key="spacer" className="toolbar-spacer" />);
      spacerPlaced = true;
    } else if (lastZone !== null && lastZone !== zone) {
      barNodes.push(<div key={`div-${key}`} className="toolbar-divider" />);
    }
    lastZone = zone;
    barNodes.push(node);
  };
  for (const entry of layout) {
    const group = getToolbarItemDef(entry.id).group;
    if (isOnBar(entry.id)) {
      const node = renderBarItem(entry.id);
      if (node) pushWithDivider(zoneOf(entry.id), node, entry.id);
    } else if (
      (group === 'insert' || group === 'view') &&
      !placedMenus.has(group) &&
      menuItems(group).length > 0
    ) {
      placedMenus.add(group);
      pushWithDivider(zoneOf(entry.id), renderMenuButton(group), `menu-${group}`);
    }
  }
  if (!spacerPlaced) barNodes.push(<div key="spacer" className="toolbar-spacer" />);
  barNodes.push(renderMenuButton('more'));

  const renderMenuPopover = (menu: ToolbarMenuGroup) => {
    const ids = menuItems(menu);
    return (
      <div
        ref={popoverRef}
        id={`toolbar-menu-${menu}`}
        className="tool-popover toolbar-menu-popover"
        role="menu"
        style={{ top: popoverPos.top, left: popoverPos.left, width: 248 }}
      >
        {ids.map((id) => renderMenuItem(id))}
        {menu === 'more' && (
          <>
            {ids.length > 0 && <div className="toolbar-menu-sep" />}
            <button
              type="button"
              id="btn-edit-toolbar"
              className="toolbar-menu-row"
              onClick={() => {
                setOpenPopover(null);
                openSettingsTab('toolbar');
              }}
            >
              <Settings2 size={16} />
              <span>툴바 편집…</span>
            </button>
          </>
        )}
        {menu !== 'more' && ids.length === 0 && (
          <div className="toolbar-menu-caption">모든 항목이 툴바에 나와 있습니다</div>
        )}
      </div>
    );
  };

  return (
    <>
      <header className="editor-toolbar" ref={toolbarRef}>
        <div className="toolbar-group">
          <button
            type="button"
            id="btn-back-library"
            className="icon-btn"
            onClick={() => closeEditor()}
            title="라이브러리로 돌아가기"
            aria-label="라이브러리로 돌아가기"
          >
            <ArrowLeft size={18} />
          </button>

          <button
            type="button"
            className="toolbar-title-btn"
            onClick={handleRenameTitle}
            title={`${notebook.title} (클릭하여 이름 변경)`}
          >
            {notebook.title}
          </button>
        </div>

        <div className="toolbar-divider" />

        {barNodes}
      </header>

      {(openPopover === 'insert' || openPopover === 'view' || openPopover === 'more') &&
        renderMenuPopover(openPopover)}


      {/* Pen / Eraser Configuration Popover */}
      {openPopover === 'tool' && (activePenKind || activeTool === 'eraser') && (
        <div
          ref={popoverRef}
          className="tool-popover"
          style={{ top: popoverPos.top, left: popoverPos.left }}
        >
          <div className="tool-popover-row">
            <strong>
              {activePenKind
                ? PEN_TOOLS.find((p) => p.kind === activePenKind)?.label
                : '지우개 설정'}
            </strong>
            <button
              type="button"
              className="icon-btn"
              style={{ width: 26, height: 26 }}
              onClick={() => setOpenPopover(null)}
              aria-label="설정 닫기"
            >
              <X size={14} />
            </button>
          </div>

          {activePenKind ? (
            <>
              <div className="tool-popover-row">
                <span>굵기</span>
                <input
                  type="range"
                  min={activePenKind === 'highlighter' ? 4 : 0.5}
                  max={activePenKind === 'highlighter' ? 60 : 24}
                  step={activePenKind === 'highlighter' ? 0.5 : 0.1}
                  value={settings.penConfigs[activePenKind].size}
                  onChange={(e) =>
                    updatePenConfig(activePenKind, { size: Number(e.target.value) })
                  }
                />
                <SizeNumberInput
                  id="input-pen-size"
                  ariaLabel="펜 굵기"
                  min={activePenKind === 'highlighter' ? 4 : 0.5}
                  max={activePenKind === 'highlighter' ? 60 : 24}
                  step={activePenKind === 'highlighter' ? 0.5 : 0.1}
                  value={settings.penConfigs[activePenKind].size}
                  onChange={(nextVal) => updatePenConfig(activePenKind, { size: nextVal })}
                />
              </div>

              {activePenKind === 'highlighter' ? (
                <>
                  <div className="tool-popover-row">
                    <span>투명도</span>
                    <input
                      type="range"
                      min={0.15}
                      max={0.75}
                      step={0.05}
                      value={settings.penConfigs.highlighter.opacity}
                      onChange={(e) =>
                        updatePenConfig('highlighter', { opacity: Number(e.target.value) })
                      }
                    />
                    <span style={{ minWidth: 32, textAlign: 'right' }}>
                      {Math.round(settings.penConfigs.highlighter.opacity * 100)}%
                    </span>
                  </div>

                  <label className="tool-popover-row" style={{ cursor: 'pointer' }}>
                    <span>직선 자동 스냅</span>
                    <input
                      type="checkbox"
                      checked={settings.straightLineHighlighter}
                      onChange={(e) => setStraightLineHighlighter(e.target.checked)}
                    />
                  </label>
                </>
              ) : (
                <label className="tool-popover-row" style={{ cursor: 'pointer' }}>
                  <span>도형 자동 보정 (끝에서 멈추기)</span>
                  <input
                    type="checkbox"
                    checked={settings.shapeSnapEnabled}
                    onChange={(e) => setShapeSnapEnabled(e.target.checked)}
                  />
                </label>
              )}

              <div className="field-group">
                <span className="field-label">색상</span>
                <div className="swatch-row">
                  {(activePenKind === 'highlighter'
                    ? HIGHLIGHTER_SWATCHES
                    : PEN_SWATCHES
                  ).map((swatch) => (
                    <button
                      key={swatch}
                      type="button"
                      className={`swatch-dot ${
                        settings.penConfigs[activePenKind].color.toLowerCase() ===
                        swatch.toLowerCase()
                          ? 'is-selected'
                          : ''
                      }`}
                      style={{ backgroundColor: swatch }}
                      onClick={() => updatePenConfig(activePenKind, { color: swatch })}
                      aria-label={`색상 ${swatch}`}
                    />
                  ))}
                  <input
                    type="color"
                    id="input-pen-custom-color"
                    value={settings.penConfigs[activePenKind].color}
                    onChange={(e) =>
                      updatePenConfig(activePenKind, { color: e.target.value })
                    }
                    ref={(el) => {
                      // Native 'change' fires once the picker is closed: remember that colour
                      if (!el || el.dataset.recentBound) return;
                      el.dataset.recentBound = '1';
                      el.addEventListener('change', () => pushRecentColor(el.value));
                    }}
                    title="커스텀 색상 선택"
                    style={{
                      width: 28,
                      height: 28,
                      padding: 0,
                      border: 'none',
                      borderRadius: '50%',
                      background: 'transparent',
                      cursor: 'pointer',
                    }}
                  />
                  <button
                    type="button"
                    id="btn-eyedropper"
                    className={`icon-btn eyedropper-btn ${eyedropperTarget ? 'is-active' : ''}`}
                    onClick={() => {
                      setEyedropperTarget(eyedropperTarget ? null : activePenKind);
                      setOpenPopover(null);
                    }}
                    title="스포이드: 페이지에서 색 가져오기"
                    aria-label="스포이드"
                  >
                    <Pipette size={15} />
                  </button>
                </div>
                {settings.recentColors.length > 0 && (
                  <div className="recent-color-row" aria-label="최근 색">
                    <span className="recent-color-label">최근</span>
                    {settings.recentColors.map((c) => (
                      <button
                        key={c}
                        type="button"
                        className={`swatch-dot is-small ${
                          settings.penConfigs[activePenKind].color.toLowerCase() === c
                            ? 'is-selected'
                            : ''
                        }`}
                        style={{ backgroundColor: c }}
                        onClick={() => updatePenConfig(activePenKind, { color: c })}
                        aria-label={`최근 색 ${c}`}
                      />
                    ))}
                  </div>
                )}
              </div>
            </>
          ) : (
            <>
              <div className="segmented-control">
                <button
                  type="button"
                  className={`segmented-btn ${settings.eraserMode === 'stroke' ? 'is-active' : ''}`}
                  style={{ flex: 1 }}
                  onClick={() => setEraserMode('stroke')}
                >
                  획 지우개
                </button>
                <button
                  type="button"
                  className={`segmented-btn ${settings.eraserMode === 'partial' ? 'is-active' : ''}`}
                  style={{ flex: 1 }}
                  onClick={() => setEraserMode('partial')}
                >
                  부분 지우개
                </button>
              </div>

              <div className="tool-popover-row">
                <span>크기</span>
                <input
                  type="range"
                  min={2}
                  max={80}
                  step={0.5}
                  value={settings.eraserSize}
                  onChange={(e) => setEraserSize(Number(e.target.value))}
                />
                <SizeNumberInput
                  id="input-eraser-size"
                  ariaLabel="지우개 크기"
                  min={2}
                  max={80}
                  step={0.5}
                  value={settings.eraserSize}
                  onChange={setEraserSize}
                />
              </div>

              <label className="tool-popover-row" style={{ cursor: 'pointer' }}>
                <span>형광펜만 지우기</span>
                <input
                  type="checkbox"
                  checked={settings.highlighterOnlyEraser}
                  onChange={(e) => setHighlighterOnlyEraser(e.target.checked)}
                />
              </label>
            </>
          )}
        </div>
      )}

      {/* Masking Tape Configuration Popover */}
      {openPopover === 'tape' && (
        <div
          ref={popoverRef}
          className="tool-popover"
          style={{ top: popoverPos.top, left: popoverPos.left }}
        >
          <div className="tool-popover-row">
            <strong>마스킹 테이프 설정</strong>
            <button
              type="button"
              className="icon-btn"
              style={{ width: 26, height: 26 }}
              onClick={() => setOpenPopover(null)}
              aria-label="닫기"
            >
              <X size={14} />
            </button>
          </div>

          <div className="field-group">
            <span className="field-label">테이프 패턴</span>
            <div className="segmented-control">
              {(
                [
                  { p: 'study', label: '암기' },
                  { p: 'solid', label: '단색' },
                  { p: 'stripe', label: '줄무늬' },
                  { p: 'dot', label: '도트' },
                ] as { p: TapePattern; label: string }[]
              ).map((item) => (
                <button
                  key={item.p}
                  type="button"
                  className={`segmented-btn ${settings.tapePattern === item.p ? 'is-active' : ''}`}
                  style={{ flex: 1 }}
                  onClick={() => setTapePattern(item.p)}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          <div className="field-group">
            <span className="field-label">테이프 색상</span>
            <div className="swatch-row">
              {TAPE_SWATCHES.map((c) => (
                <button
                  key={c}
                  type="button"
                  className={`swatch-dot ${settings.tapeColor === c ? 'is-selected' : ''}`}
                  style={{ backgroundColor: c }}
                  onClick={() => setTapeColor(c)}
                  aria-label={`테이프 색상 ${c}`}
                />
              ))}
            </div>
          </div>

          {currentPageId && (
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                type="button"
                className="btn"
                style={{ flex: 1, height: 32, fontSize: 12 }}
                onClick={() => {
                  setAllTapesRevealed(currentPageId, false);
                  setOpenPopover(null);
                }}
              >
                모두 가리기
              </button>
              <button
                type="button"
                className="btn"
                style={{ flex: 1, height: 32, fontSize: 12 }}
                onClick={() => {
                  setAllTapesRevealed(currentPageId, true);
                  setOpenPopover(null);
                }}
              >
                모두 보기
              </button>
            </div>
          )}
        </div>
      )}

      {/* Dock Position Popover */}
      {openPopover === 'dock' && (
        <div
          ref={popoverRef}
          className="tool-popover"
          style={{ top: popoverPos.top, left: popoverPos.left, width: 220 }}
        >
          <div className="tool-popover-row">
            <strong>툴바 도킹 위치</strong>
            <button
              type="button"
              className="icon-btn"
              style={{ width: 26, height: 26 }}
              onClick={() => setOpenPopover(null)}
              aria-label="닫기"
            >
              <X size={14} />
            </button>
          </div>
          <div className="segmented-control">
            {(
              [
                { dock: 'top', label: '상단' },
                { dock: 'left', label: '좌측' },
                { dock: 'right', label: '우측' },
              ] as { dock: ToolbarDock; label: string }[]
            ).map((opt) => (
              <button
                key={opt.dock}
                type="button"
                id={`btn-dock-${opt.dock}`}
                className={`segmented-btn ${settings.toolbarDock === opt.dock ? 'is-active' : ''}`}
                style={{ flex: 1 }}
                onClick={() => {
                  setToolbarDock(opt.dock);
                  setOpenPopover(null);
                }}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
