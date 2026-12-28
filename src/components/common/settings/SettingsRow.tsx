import type { ReactNode } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';

function RowText({ title, hint }: { title: string; hint?: string }) {
  return (
    <span className="settings-row-text">
      <strong>{title}</strong>
      {hint && <span>{hint}</span>}
    </span>
  );
}

/** A line with something to its right (a value, a choice) */
export function SettingsRow({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <div className="settings-row">
      <RowText title={title} hint={hint} />
      {children}
    </div>
  );
}

export function SwitchRow({
  id,
  title,
  hint,
  checked,
  onChange,
}: {
  id: string;
  title: string;
  hint: string;
  checked: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <label className="settings-row">
      <RowText title={title} hint={hint} />
      <input
        id={id}
        type="checkbox"
        role="switch"
        className="switch"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
    </label>
  );
}

/** A line that opens what belongs to it underneath */
export function OpenRow({
  id,
  title,
  hint,
  value,
  open,
  onToggle,
  children,
}: {
  id: string;
  title: string;
  hint: string;
  value?: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <div className="settings-open-row">
      <button type="button" id={id} className="settings-row" aria-expanded={open} onClick={onToggle}>
        <RowText title={title} hint={hint} />
        {value && <span className="settings-value">{value}</span>}
        {open ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
      </button>
      {open && <div className="settings-open-body">{children}</div>}
    </div>
  );
}

export function Choice<T extends string>({
  id,
  idPrefix,
  label,
  options,
  value,
  onChange,
}: {
  id: string;
  idPrefix: string;
  label: string;
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div className="segmented-control settings-choice" id={id} role="group" aria-label={label}>
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          id={`${idPrefix}-${opt.value}`}
          className={`segmented-btn ${value === opt.value ? 'is-active' : ''}`}
          aria-pressed={value === opt.value}
          onClick={() => onChange(opt.value)}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}
