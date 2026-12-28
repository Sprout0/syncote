import type { AppSettings, SPenButtonAction, ThemeMode, ToolbarDock } from '../../../types/schema.ts';

export const THEME_OPTIONS: readonly { value: ThemeMode; label: string }[] = [
  { value: 'light', label: '라이트' },
  { value: 'dark', label: '다크' },
  { value: 'system', label: '기기 설정' },
];

export const DOCK_OPTIONS: readonly { value: ToolbarDock; label: string }[] = [
  { value: 'top', label: '위쪽' },
  { value: 'left', label: '왼쪽' },
  { value: 'right', label: '오른쪽' },
];

export const SPEN_ACTIONS: readonly { value: SPenButtonAction; label: string; hint: string }[] = [
  { value: 'off', label: '끄기', hint: '버튼을 눌러도 아무 일도 하지 않습니다' },
  { value: 'toggle', label: '지우개 전환', hint: '누를 때마다 지우개와 쓰던 펜을 오갑니다' },
  {
    value: 'one-shot',
    label: '1회 지우기',
    hint: '펜을 띄운 채 한 번 누르고 문지르면 지운 뒤 펜으로 돌아옵니다 (크롬에서 추천)',
  },
  {
    value: 'contact-erase',
    label: '누른 채 지우기',
    hint: '버튼을 누른 채 문지르는 동안만 지웁니다 (크롬에서 막힐 수 있어 삼성 인터넷 권장)',
  },
];

const labelOf = <T extends string>(options: readonly { value: T; label: string }[], value: T) =>
  options.find((o) => o.value === value)?.label ?? '';

export const displaySummary = (s: AppSettings) =>
  `${labelOf(THEME_OPTIONS, s.themeMode)} · 도구줄 ${labelOf(DOCK_OPTIONS, s.toolbarDock)}`;

export function penSummary(s: AppSettings): string {
  const on = [
    s.palmRejection && '펜으로만 쓰기',
    s.shapeSnapEnabled && '도형 보정',
    s.scribbleEraseEnabled && '문질러 지우기',
  ].filter(Boolean);
  return on.length > 0 ? `${on.join(', ')} 켜짐` : '모두 꺼짐';
}

export const spenActionLabel = (value: SPenButtonAction) => labelOf(SPEN_ACTIONS, value);
