import type { ReactNode } from 'react';
import SquishSwitch from '../../shared/react/react-bits/SquishSwitch';

export function SettingsRow({
  name,
  description,
  children,
}: {
  name: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <div className="settings-row">
      <div>
        <b>{name}</b>
        <p>{description}</p>
      </div>
      <div className="settings-control">{children}</div>
    </div>
  );
}

export function PreviewToggle({ label }: { label: string }) {
  return (
    <button
      type="button"
      className="settings-switch"
      role="switch"
      aria-label={label}
      aria-checked={false}
      disabled
    >
      <span />
    </button>
  );
}

export function SettingsSwitch({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange?: (enabled: boolean) => void;
}) {
  return (
    <SquishSwitch
      ariaLabel={label}
      checked={checked}
      onChange={onChange}
      width={64}
      height={32}
      radius={16}
      trackColor="var(--hairline)"
      trackOnColor="var(--amber)"
      thumbColor="var(--paper)"
      thumbOnColor="var(--paper)"
    />
  );
}
