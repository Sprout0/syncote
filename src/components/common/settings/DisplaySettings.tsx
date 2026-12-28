import { useAppStore } from '../../../store/useAppStore.ts';
import { DOCK_OPTIONS, THEME_OPTIONS } from './labels.ts';
import { Choice, SettingsRow, SwitchRow } from './SettingsRow.tsx';

export function DisplaySettings() {
  const { settings, setThemeMode, setToolbarDock, setPdfNightMode } = useAppStore();
  return (
    <div className="settings-group">
      <SettingsRow title="화면 테마" hint="기기 설정을 고르면 기기를 따라 바뀝니다">
        <Choice
          id="theme-selector"
          idPrefix="theme"
          label="화면 테마"
          options={THEME_OPTIONS}
          value={settings.themeMode}
          onChange={setThemeMode}
        />
      </SettingsRow>
      <SettingsRow title="도구줄 위치" hint="필기 화면의 도구줄이 놓이는 자리">
        <Choice
          id="dock-selector"
          idPrefix="dock"
          label="도구줄 위치"
          options={DOCK_OPTIONS}
          value={settings.toolbarDock}
          onChange={setToolbarDock}
        />
      </SettingsRow>
      <SwitchRow
        id="toggle-pdf-night"
        title="PDF 야간 반전"
        hint="화면에서만 어둡게 뒤집고, 내보낸 PDF는 그대로입니다"
        checked={settings.pdfNightMode}
        onChange={setPdfNightMode}
      />
    </div>
  );
}
