import { DEFAULT_TOOLBAR_LAYOUT } from '../engine/toolbarLayout.ts';
import type {
  AppSettings,
  PaperTemplate,
  StickerItem,
  TextDefaultsConfig,
} from '../types/schema.ts';

/** Clearly different from each other; white text stays readable on all of them */
export const COVER_PALETTE = [
  '#2f6f62', // Pine
  '#8a3f52', // Wine
  '#2c4a7c', // Navy
  '#97552f', // Leather
  '#5d4a86', // Plum
  '#7d6526', // Ochre
  '#4f6b34', // Moss
  '#3d4757', // Ink
];

/** Mid tones that stay visible as a small icon in the light and the dark theme */
export const FOLDER_COLORS = [
  { name: '빨강', hex: '#d9534f' },
  { name: '주황', hex: '#e08a3c' },
  { name: '노랑', hex: '#c9a227' },
  { name: '초록', hex: '#5a9e5f' },
  { name: '청록', hex: '#2f9c95' },
  { name: '파랑', hex: '#4a86d8' },
  { name: '보라', hex: '#8a6bc9' },
  { name: '분홍', hex: '#c9679a' },
];

export const PEN_SWATCHES = [
  '#1e293b', // Deep Slate
  '#0f172a', // Ink Black
  '#1d4ed8', // Cobalt Blue
  '#0f766e', // Pine Teal
  '#9f1239', // Burgundy
  '#b45309', // Warm Amber
  '#6d28d9', // Indigo
  '#dc2626', // Crimson
];

export const HIGHLIGHTER_SWATCHES = [
  '#fde047', // Sunny Yellow
  '#6ee7b7', // Mint Green
  '#93c5fd', // Sky Blue
  '#fda4af', // Soft Rose
  '#fdba74', // Peach
  '#d8b4fe', // Lavender
];

export const TAPE_SWATCHES = [
  '#f59e0b', // Warm Amber Study Tape
  '#60a5fa', // Sky Blue
  '#34d399', // Sage Mint
  '#fb7185', // Coral Rose
  '#64748b', // Slate Grey
  '#1e293b', // Dark Charcoal
];

export const TEXT_BG_SWATCHES = [
  'transparent',
  '#ffffff',
  '#fef9c3',
  '#dcfce7',
  '#dbeafe',
  '#ffe4e6',
];

export const TEMPLATE_LABELS: Record<PaperTemplate, string> = {
  blank: '무지 (Blank)',
  lined: '줄노트 (Lined)',
  grid: '모눈 (Grid)',
  dot: '도트 (Dot)',
  cornell: '코넬 (Cornell)',
};

export const DEFAULT_TEXT_CONFIG: TextDefaultsConfig = {
  fontFamily: 'sans',
  fontSize: 18,
  color: '#1e293b',
  backgroundColor: 'transparent',
};

function svgToDataUrl(svg: string): string {
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg.trim())}`;
}

export const DEFAULT_STICKERS: StickerItem[] = [
  {
    id: 'stk_builtin_check',
    name: '완료 체크',
    category: '기본 다이어리',
    kind: 'image',
    aspectRatio: 1,
    createdAt: 1,
    dataUrl: svgToDataUrl(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><circle cx="60" cy="60" r="50" fill="#0f766e"/><path d="M36 62l16 16 34-36" fill="none" stroke="#fff" stroke-width="11" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
    ),
  },
  {
    id: 'stk_builtin_star',
    name: '중요 별표',
    category: '기본 다이어리',
    kind: 'image',
    aspectRatio: 1,
    createdAt: 2,
    dataUrl: svgToDataUrl(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><path d="M60 12l14 31 34 4-25 23 7 34-30-17-30 17 7-34-25-23 34-4z" fill="#f59e0b" stroke="#b45309" stroke-width="4" stroke-linejoin="round"/></svg>`,
    ),
  },
  {
    id: 'stk_builtin_pin',
    name: '메모 핀',
    category: '기본 다이어리',
    kind: 'image',
    aspectRatio: 1,
    createdAt: 3,
    dataUrl: svgToDataUrl(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><rect x="16" y="22" width="88" height="82" rx="10" fill="#fef3c7" stroke="#d97706" stroke-width="4"/><circle cx="60" cy="22" r="11" fill="#dc2626"/><path d="M32 54h56M32 74h42" stroke="#92400e" stroke-width="6" stroke-linecap="round"/></svg>`,
    ),
  },
  {
    id: 'stk_builtin_coffee',
    name: '휴식 커피',
    category: '기본 다이어리',
    kind: 'image',
    aspectRatio: 1,
    createdAt: 4,
    dataUrl: svgToDataUrl(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><path d="M26 48h54v32a24 24 0 0 1-24 24H50a24 24 0 0 1-24-24V48z" fill="#fffbeb" stroke="#78350f" stroke-width="6"/><path d="M80 54h12a12 12 0 0 1 0 24H80" fill="none" stroke="#78350f" stroke-width="6"/><path d="M40 30c0-8 8-8 8-16M58 30c0-8 8-8 8-16" fill="none" stroke="#92400e" stroke-width="5" stroke-linecap="round"/></svg>`,
    ),
  },
  {
    id: 'stk_builtin_heart',
    name: '하트',
    category: '기본 다이어리',
    kind: 'image',
    aspectRatio: 1,
    createdAt: 5,
    dataUrl: svgToDataUrl(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><path d="M60 100S18 72 18 42a22 22 0 0 1 42-9 22 22 0 0 1 42 9c0 30-42 58-42 58z" fill="#e11d48"/></svg>`,
    ),
  },
  {
    id: 'stk_builtin_important',
    name: 'IMPORTANT',
    category: '기본 다이어리',
    kind: 'image',
    aspectRatio: 2.6,
    createdAt: 6,
    dataUrl: svgToDataUrl(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 260 100"><rect x="6" y="10" width="248" height="80" rx="14" fill="#1e293b"/><text x="130" y="61" text-anchor="middle" font-family="sans-serif" font-weight="700" font-size="30" fill="#fde047" letter-spacing="3">IMPORTANT</text></svg>`,
    ),
  },
];

export const DEFAULT_SETTINGS: AppSettings = {
  librarySort: 'recent',
  themeMode: 'light',
  toolbarDock: 'top',
  palmRejection: false,
  pdfNightMode: false,
  eraserMode: 'stroke',
  eraserSize: 18,
  highlighterOnlyEraser: false,
  straightLineHighlighter: true,
  shapeSnapEnabled: true,
  scribbleEraseEnabled: true,
  showDiaryEvents: false,
  sPenButtonAction: 'off',
  zoomWindowScale: 2.2,
  tapeColor: '#f59e0b',
  tapePattern: 'study',
  textDefaults: DEFAULT_TEXT_CONFIG,
  penConfigs: {
    fountain: { color: '#1e293b', size: 3.6, opacity: 1 },
    ballpoint: { color: '#1d4ed8', size: 2.8, opacity: 1 },
    brush: { color: '#0f172a', size: 7.5, opacity: 1 },
    highlighter: { color: '#fde047', size: 22, opacity: 0.38 },
  },
  googleClientId: '',
  autoSyncEnabled: true,
  pageFitMode: 'page',
  toolbarLayout: DEFAULT_TOOLBAR_LAYOUT,
  recentColors: [],
  imageQualityPreset: 'standard',
  penFavorites: [
    { id: 'fav_1', label: '만년필', tool: 'fountain', color: '#1e293b', size: 3.6, opacity: 1 },
    { id: 'fav_2', label: '볼펜', tool: 'ballpoint', color: '#1d4ed8', size: 2.8, opacity: 1 },
    { id: 'fav_3', label: '강조펜', tool: 'fountain', color: '#9f1239', size: 3.4, opacity: 1 },
    { id: 'fav_4', label: '노랑형광', tool: 'highlighter', color: '#fde047', size: 22, opacity: 0.38, straightLine: true },
    { id: 'fav_5', label: '민트형광', tool: 'highlighter', color: '#6ee7b7', size: 22, opacity: 0.38, straightLine: true },
  ],
};
