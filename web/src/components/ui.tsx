import type { CSSProperties, ReactNode } from 'react';
import { LoaderCircle, Sparkles } from 'lucide-react';
import type { Community } from '../types';
import { cx, initials } from '../utils';

/* ------------------------------------------------------------------ */
/* Avatar                                                              */
/* ------------------------------------------------------------------ */

interface AvatarProps {
  community: Pick<Community, 'name' | 'avatarUrl' | 'color' | 'isDemo'>;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  className?: string;
}

export function Avatar({ community, size = 'md', className }: AvatarProps) {
  const style = {
    '--avatar-color': community.color || '#5B7CFA',
  } as CSSProperties;
  return (
    <span className={cx('avatar', `avatar--${size}`, className)} style={style} aria-hidden="true">
      {community.avatarUrl ? (
        <img src={community.avatarUrl} alt="" loading="lazy" referrerPolicy="no-referrer" />
      ) : community.isDemo ? (
        <Sparkles size={size === 'sm' ? 16 : size === 'md' ? 20 : 26} strokeWidth={2.2} />
      ) : (
        <span>{initials(community.name)}</span>
      )}
    </span>
  );
}

/* ------------------------------------------------------------------ */
/* Spinner                                                             */
/* ------------------------------------------------------------------ */

export function Spinner({ size = 16, className }: { size?: number; className?: string }) {
  return <LoaderCircle size={size} className={cx('spin', className)} aria-hidden="true" />;
}

/* ------------------------------------------------------------------ */
/* Badge                                                               */
/* ------------------------------------------------------------------ */

type BadgeTone = 'neutral' | 'violet' | 'amber' | 'green' | 'blue' | 'red' | 'outline';

export function Badge({
  children,
  tone = 'neutral',
  dot = false,
  className,
}: {
  children: ReactNode;
  tone?: BadgeTone;
  dot?: boolean;
  className?: string;
}) {
  return (
    <span className={cx('badge', `badge--${tone}`, className)}>
      {dot ? <span className="badge__dot" /> : null}
      {children}
    </span>
  );
}

/* ------------------------------------------------------------------ */
/* Toggle                                                              */
/* ------------------------------------------------------------------ */

export function Toggle({
  checked,
  onChange,
  disabled = false,
  label,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className={cx('toggle', checked && 'toggle--on')}
      onClick={() => onChange(!checked)}
    >
      <span className="toggle__thumb" />
    </button>
  );
}

/* ------------------------------------------------------------------ */
/* Segmented control                                                   */
/* ------------------------------------------------------------------ */

export function Segmented<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
}: {
  options: Array<{ value: T; label: string; hint?: string }>;
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
}) {
  return (
    <div className="segmented" role="radiogroup" aria-label={ariaLabel}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={value === option.value}
          className={cx('segmented__item', value === option.value && 'is-active')}
          onClick={() => onChange(option.value)}
        >
          <span className="segmented__label">{option.label}</span>
          {option.hint ? <span className="segmented__hint">{option.hint}</span> : null}
        </button>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Callout                                                             */
/* ------------------------------------------------------------------ */

export function Callout({
  tone = 'info',
  icon,
  children,
  className,
}: {
  tone?: 'info' | 'warning' | 'error' | 'success';
  icon?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cx('callout', `callout--${tone}`, className)}>
      {icon ? <span className="callout__icon">{icon}</span> : null}
      <div className="callout__body">{children}</div>
    </div>
  );
}
