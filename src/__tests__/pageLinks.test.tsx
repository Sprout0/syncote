import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PageCanvas } from '../components/editor/PageCanvas.tsx';
import { PageLinkPicker } from '../components/editor/PageLinkPicker.tsx';
import { DEFAULT_SETTINGS } from '../db/defaults.ts';
import {
  SYNCOTE_SCHEMA_VERSION,
  type ImageElement,
  type LinkAreaElement,
  type NotebookMeta,
  type PageRef,
  type PdfLinkAnnotation,
} from '../types/schema.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PAGE_REF: PageRef = {
  pageId: 'pg_links',
  sourceType: 'template',
  template: 'blank',
  widthPt: 595.28,
  heightPt: 841.89,
  rotation: 0,
};

const linkedImage: ImageElement = {
  id: 'img_linked',
  kind: 'image',
  x: 0.1,
  y: 0.1,
  w: 0.3,
  h: 0.2,
  rotation: 0,
  dataUrl: '',
  linkPageId: 'pg_target',
} as ImageElement;

const linkArea: LinkAreaElement = {
  id: 'area_1',
  kind: 'link',
  x: 0.5,
  y: 0.6,
  w: 0.3,
  h: 0.1,
  rotation: 0,
  linkPageId: 'pg_other',
};

function renderPageCanvas(
  root: Root,
  overrides: Partial<React.ComponentProps<typeof PageCanvas>> = {},
) {
  root.render(
    <PageCanvas
      pageRef={PAGE_REF}
      pdfDoc={null}
      cssWidth={400}
      cssHeight={600}
      zoom={1}
      readOnlyMode={false}
      activeTool="fountain"
      penConfigs={DEFAULT_SETTINGS.penConfigs}
      eraserMode="stroke"
      eraserSize={24}
      highlighterOnlyEraser={false}
      straightLineHighlighter={true}
      shapeSnapEnabled={false}
      sPenButtonAction="off"
      tapeColor={DEFAULT_SETTINGS.tapeColor}
      tapePattern={DEFAULT_SETTINGS.tapePattern}
      textDefaults={DEFAULT_SETTINGS.textDefaults}
      palmRejection={true}
      isNightInverted={false}
      strokes={[]}
      elements={[]}
      lazyLoad={false}
      isCurrentPage={true}
      zoomWindowOpen={false}
      zoomBox={{ x: 0.08, y: 0.16, w: 0.34, h: 0.14 }}
      lassoSelection={null}
      editingTextId={null}
      selectedElementId={null}
      onCommitStroke={() => undefined}
      onEraseStrokes={() => undefined}
      onToggleSPenEraser={() => undefined}
      onApplyPageSnapshot={() => undefined}
      onAddElement={() => undefined}
      onUpdateElement={() => undefined}
      onDeleteElement={() => undefined}
      onToggleTapeReveal={() => undefined}
      onSelectElement={() => undefined}
      onStartEditText={() => undefined}
      onStopEditText={() => undefined}
      onRecropImage={() => undefined}
      onRequestImagePicker={() => undefined}
      onSetLassoSelection={() => undefined}
      onSetClipboard={() => undefined}
      onSaveVectorSticker={() => undefined}
      onMoveZoomBox={() => undefined}
      onShowToast={() => undefined}
      onNavigateLink={() => undefined}
      onLinkHoldStateChange={() => undefined}
      {...overrides}
    />,
  );
}

describe('user page links on a page', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('shows a 🔗 badge on linked items that follows the link', () => {
    const follow = vi.fn();
    act(() =>
      renderPageCanvas(root, { elements: [linkedImage, linkArea], onFollowPageLink: follow }),
    );
    const badges = container.querySelectorAll<HTMLButtonElement>('.page-link-badge');
    expect(badges).toHaveLength(2);
    // Badge sits on the top-right corner of the element
    expect(badges[0].style.left).toBe('40%');
    expect(badges[0].style.top).toBe('10%');
    act(() => badges[1].click());
    expect(follow).toHaveBeenCalledWith('pg_other', 'pg_links');
  });

  it('makes link areas tappable hotspots, and linked items too in read-only mode', () => {
    const nav = vi.fn<(link: PdfLinkAnnotation, from: string) => void>();
    act(() =>
      renderPageCanvas(root, { elements: [linkedImage, linkArea], onNavigateLink: nav }),
    );
    expect(container.querySelectorAll('.page-links-overlay .pdf-link-hotspot')).toHaveLength(1);

    act(() =>
      renderPageCanvas(root, {
        elements: [linkedImage, linkArea],
        onNavigateLink: nav,
        readOnlyMode: true,
      }),
    );
    const hotspots = container.querySelectorAll<HTMLButtonElement>('.pdf-link-hotspot');
    expect(hotspots).toHaveLength(2);
    act(() => hotspots[0].click());
    expect(nav.mock.calls[0][0].targetPageId).toBe('pg_target');
    expect(nav.mock.calls[0][1]).toBe('pg_links');
  });

  it('a selected link area offers follow / change / delete', () => {
    const follow = vi.fn();
    const request = vi.fn();
    const del = vi.fn();
    act(() =>
      renderPageCanvas(root, {
        elements: [linkArea],
        selectedElementId: 'area_1',
        onFollowPageLink: follow,
        onRequestElementLink: request,
        onDeleteElement: del,
      }),
    );
    const area = container.querySelector('[data-element-id="area_1"]')!;
    expect(area.classList.contains('page-el-linkarea')).toBe(true);
    act(() => container.querySelector<HTMLButtonElement>('#btn-linkarea-follow')!.click());
    expect(follow).toHaveBeenCalledWith('pg_other', 'pg_links');
    const change = [...container.querySelectorAll<HTMLButtonElement>('.el-bar-btn')].find(
      (b) => b.textContent === '바꾸기',
    )!;
    act(() => change.click());
    expect(request).toHaveBeenCalledWith('pg_links', 'area_1');
    act(() => container.querySelector<HTMLButtonElement>('.el-bar-btn.is-danger')!.click());
    expect(del).toHaveBeenCalledWith('pg_links', 'area_1');
  });

  it('a selected element bar has a link button', () => {
    const request = vi.fn();
    act(() =>
      renderPageCanvas(root, {
        elements: [{ ...linkedImage, linkPageId: undefined }],
        selectedElementId: 'img_linked',
        onRequestElementLink: request,
      }),
    );
    const btn = container.querySelector<HTMLButtonElement>('.el-link-btn')!;
    expect(btn.getAttribute('aria-label')).toBe('링크 연결');
    act(() => btn.click());
    expect(request).toHaveBeenCalledWith('pg_links', 'img_linked');
  });

  it('lasso selection offers 링크 that passes the selection box', () => {
    const create = vi.fn();
    act(() =>
      renderPageCanvas(root, {
        lassoSelection: {
          pageId: 'pg_links',
          strokeIds: [],
          elementIds: [],
          bbox: [0.2, 0.3, 0.5, 0.4],
        },
        onCreateLinkArea: create,
      }),
    );
    act(() => container.querySelector<HTMLButtonElement>('#btn-lasso-link')!.click());
    expect(create).toHaveBeenCalledWith('pg_links', [0.2, 0.3, 0.5, 0.4]);
  });
});

describe('page link picker', () => {
  let container: HTMLDivElement;
  let root: Root;
  const pages: PageRef[] = Array.from({ length: 12 }, (_, i) => ({
    ...PAGE_REF,
    pageId: `p${i + 1}`,
    bookmarked: i === 4,
  }));
  const notebook = {
    schemaVersion: SYNCOTE_SCHEMA_VERSION,
    id: 'nb',
    title: 'links',
    folderId: null,
    tags: [],
    favorite: false,
    isPrimaryDiary: true,
    coverColor: '#000',
    viewMode: 'single',
    hasSourcePdf: false,
    pages,
    dateMap: { '2026-12-25': 'p10' },
    createdAt: 1,
    updatedAt: 1,
  } as unknown as NotebookMeta;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const setFilter = (value: string) => {
    const input = container.querySelector<HTMLInputElement>('#input-page-link-filter')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => {
      setter.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };

  it('lists pages, disables the current page and filters by number or date', () => {
    const pick = vi.fn();
    act(() =>
      root.render(
        <PageLinkPicker
          notebook={notebook}
          fromPageId="p2"
          onPick={pick}
          onClose={() => undefined}
        />,
      ),
    );
    const rows = () => container.querySelectorAll<HTMLButtonElement>('.page-link-row');
    expect(rows()).toHaveLength(12);
    expect(rows()[1].disabled).toBe(true);
    expect(container.querySelector('#btn-page-link-remove')).toBeNull();

    setFilter('1');
    expect([...rows()].map((r) => r.dataset.pageIndex)).toEqual(['1', '10', '11', '12']);
    setFilter('12-25');
    expect([...rows()].map((r) => r.dataset.pageIndex)).toEqual(['10']);
    act(() => rows()[0].click());
    expect(pick).toHaveBeenCalledWith('p10');
  });

  it('offers removing an existing link', () => {
    const remove = vi.fn();
    act(() =>
      root.render(
        <PageLinkPicker
          notebook={notebook}
          fromPageId="p1"
          currentTargetId="p5"
          onPick={() => undefined}
          onRemove={remove}
          onClose={() => undefined}
        />,
      ),
    );
    expect(container.querySelector('.page-link-row.is-current')?.textContent).toContain('5쪽');
    act(() => container.querySelector<HTMLButtonElement>('#btn-page-link-remove')!.click());
    expect(remove).toHaveBeenCalled();
  });
});

describe('hand tool on a link area', () => {
  it('a tap follows the link', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const follow = vi.fn();
    // Like the app: pressing an element selects it before the pointer is released
    const render = (selectedElementId: string | null) =>
      renderPageCanvas(root, {
        elements: [linkArea],
        activeTool: 'hand',
        onFollowPageLink: follow,
        selectedElementId,
        onSelectElement: (id) => act(() => render(id)),
      });
    act(() => render(null));
    const area = container.querySelector<HTMLElement>('[data-element-id="area_1"]')!;
    act(() => {
      area.dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true, clientX: 10, clientY: 10, pointerId: 3 }),
      );
      area.dispatchEvent(
        new PointerEvent('pointerup', { bubbles: true, clientX: 10, clientY: 10, pointerId: 3 }),
      );
    });
    expect(follow).toHaveBeenCalledWith('pg_other', 'pg_links');
    act(() => root.unmount());
    container.remove();
  });
});

describe('eyedropper next to page links', () => {
  it('a 🔗 badge stays a button while the eyedropper is armed', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const pick = vi.fn();
    const follow = vi.fn();
    act(() =>
      renderPageCanvas(root, {
        elements: [linkArea],
        eyedropperActive: true,
        onPickColor: pick,
        onFollowPageLink: follow,
      }),
    );
    const badge = container.querySelector<HTMLButtonElement>('.page-link-badge')!;
    act(() => {
      badge.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 4 }));
      badge.click();
    });
    expect(pick).not.toHaveBeenCalled();
    expect(follow).toHaveBeenCalledWith('pg_other', 'pg_links');

    // A tap on the page itself is still taken by the eyedropper
    const frame = container.querySelector<HTMLElement>('.page-frame')!;
    act(() => {
      frame
        .querySelector('canvas')!
        .dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 5 }));
    });
    expect(pick).toHaveBeenCalledTimes(1);
    act(() => root.unmount());
    container.remove();
  });

  it('Escape closes the link picker', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const close = vi.fn();
    act(() =>
      root.render(
        <PageLinkPicker
          notebook={{ pages: [PAGE_REF], dateMap: {} } as unknown as NotebookMeta}
          fromPageId="x"
          onPick={() => undefined}
          onClose={close}
        />,
      ),
    );
    act(() => {
      container
        .querySelector('#input-page-link-filter')!
        .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(close).toHaveBeenCalled();
    act(() => root.unmount());
    container.remove();
  });
});
