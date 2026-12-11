import type { AppSettings, PaperTemplate } from '../types/schema.ts';

export const COVER_PALETTE = [
  '#2c3e50', // Slate Navy
  '#374151', // Charcoal Ink
  '#3f6251', // Sage Forest
  '#7c4d3a', // Terracotta Leather
  '#5b4b6b', // Plum Muted
  '#486581', // Dusty Cobalt
  '#8c6d46', // Warm Ochre
  '#4a5568', // Steel Grey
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

export const TEMPLATE_LABELS: Record<PaperTemplate, string> = {
  blank: '무지 (Blank)',
  lined: '줄노트 (Lined)',
  grid: '모눈 (Grid)',
  dot: '도트 (Dot)',
  cornell: '코넬 (Cornell)',
};

export const DEFAULT_SETTINGS: AppSettings = {
  themeMode: 'light',
  toolbarDock: 'top',
  palmRejection: false,
  pdfNightMode: false,
  eraserMode: 'stroke',
  eraserSize: 18,
  highlighterOnlyEraser: false,
  straightLineHighlighter: true,
  penConfigs: {
    fountain: { color: '#1e293b', size: 3.6, opacity: 1 },
    ballpoint: { color: '#1d4ed8', size: 2.8, opacity: 1 },
    brush: { color: '#0f172a', size: 7.5, opacity: 1 },
    highlighter: { color: '#fde047', size: 22, opacity: 0.38 },
  },
  penFavorites: [
    { id: 'fav_1', label: '만년필', tool: 'fountain', color: '#1e293b', size: 3.6, opacity: 1 },
    { id: 'fav_2', label: '볼펜', tool: 'ballpoint', color: '#1d4ed8', size: 2.8, opacity: 1 },
    { id: 'fav_3', label: '강조펜', tool: 'fountain', color: '#9f1239', size: 3.4, opacity: 1 },
    { id: 'fav_4', label: '노랑형광', tool: 'highlighter', color: '#fde047', size: 22, opacity: 0.38, straightLine: true },
    { id: 'fav_5', label: '민트형광', tool: 'highlighter', color: '#6ee7b7', size: 22, opacity: 0.38, straightLine: true },
  ],
};
