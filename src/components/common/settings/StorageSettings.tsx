import { IMAGE_QUALITY_PRESETS } from '../../../engine/imageOptimize.ts';
import { useAppStore } from '../../../store/useAppStore.ts';
import type { ImageQualityPreset } from '../../../types/schema.ts';
import { StorageStatusCard } from '../StorageStatusCard.tsx';
import { Choice, SettingsRow } from './SettingsRow.tsx';

const QUALITY_OPTIONS = (['saving', 'standard', 'high'] as ImageQualityPreset[]).map((value) => ({
  value,
  label: IMAGE_QUALITY_PRESETS[value].shortLabel,
}));

export function StorageSettings() {
  const preset = useAppStore((s) => s.settings.imageQualityPreset);
  const setImageQualityPreset = useAppStore((s) => s.setImageQualityPreset);
  return (
    <>
      <div className="settings-group">
        <SettingsRow title="넣는 사진의 화질" hint={IMAGE_QUALITY_PRESETS[preset].description}>
          <Choice
            id="image-quality-selector"
            idPrefix="btn-img-quality"
            label="넣는 사진의 화질"
            options={QUALITY_OPTIONS}
            value={preset}
            onChange={setImageQualityPreset}
          />
        </SettingsRow>
      </div>
      <StorageStatusCard />
    </>
  );
}
