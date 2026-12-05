// Small shared pieces of the phone screens, on even-toolkit tokens (bg, surface, text, text-dim,
// accent). Accessibility: every screen has one h1 that takes focus on navigation (ScreenTitle),
// status text is announced (Status, aria-live), and switches carry their visible label.
import { Badge, Toggle } from 'even-toolkit/web';
import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import type { Place, PlaceKind } from '../../shared/types';
import { formatDistance } from '../i18n/format';
import { usePhone } from './context';

/** Screen title (h1). Takes focus when the screen opens, so screen readers announce it. */
/**
 * ARIA radio-group keyboard pattern (WAI-ARIA APG "Radio Group") for button-based radios:
 * roving tabindex (only the checked radio — or the first when none is — is a tab stop) and
 * Arrow keys / Home / End move both the selection and the focus, wrapping around.
 */
export function radioTabIndex(index: number, checkedIndex: number): 0 | -1 {
  return index === (checkedIndex < 0 ? 0 : checkedIndex) ? 0 : -1;
}

export function onRadioGroupKeyDown<T>(event: KeyboardEvent<HTMLElement>, values: readonly T[], checkedIndex: number, select: (value: T) => void): void {
  const n = values.length;
  if (!n) return;
  const from = checkedIndex < 0 ? 0 : checkedIndex;
  let next: number;
  switch (event.key) {
    case 'ArrowRight':
    case 'ArrowDown':
      next = (from + 1) % n;
      break;
    case 'ArrowLeft':
    case 'ArrowUp':
      next = (from - 1 + n) % n;
      break;
    case 'Home':
      next = 0;
      break;
    case 'End':
      next = n - 1;
      break;
    default:
      return;
  }
  event.preventDefault();
  select(values[next]);
  const radios = event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]');
  radios[next]?.focus();
}

export function ScreenTitle({ title, subtitle }: { title: string; subtitle?: string }) {
  const ref = useRef<HTMLHeadingElement>(null);
  const { lang } = usePhone();
  const shownLang = useRef(lang);
  useEffect(() => {
    // A new screen (or a new state, e.g. READY) moves focus to its title for screen readers; a
    // language switch only re-translates it and must leave focus where the user is (the radios).
    if (shownLang.current !== lang) {
      shownLang.current = lang;
      return;
    }
    ref.current?.focus({ preventScroll: true });
  }, [title, lang]);
  return (
    <div className="mt-4 mb-3">
      <h1 ref={ref} tabIndex={-1} className="text-[24px] tracking-[-0.72px] font-normal outline-none">
        {title}
      </h1>
      {subtitle && <p className="text-[13px] tracking-[-0.13px] text-text-dim mt-0.5">{subtitle}</p>}
    </div>
  );
}

export function SectionTitle({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex items-center justify-between mt-6 mb-2 gap-3">
      <h2 className="text-[17px] tracking-[-0.17px] font-normal text-text">{children}</h2>
      {action}
    </div>
  );
}

/** Polite live region for loading / result counts / errors. */
export function Status({ children, tone = 'dim', className = '' }: { children: ReactNode; tone?: 'dim' | 'error' | 'ok'; className?: string }) {
  const color = tone === 'error' ? 'text-negative' : tone === 'ok' ? 'text-text' : 'text-text-dim';
  return (
    <p role="status" aria-live="polite" className={`text-[13px] tracking-[-0.13px] ${color} ${className}`}>
      {children}
    </p>
  );
}

/**
 * A labelled switch: the even-toolkit Toggle is a <button role="switch" aria-checked>; wrapping it
 * in a <label> gives it the visible label as its accessible name, and a tap on the label text
 * toggles it too. The hint stays outside the label (not part of the name).
 */
export function SwitchRow({ label, hint, checked, onChange, disabled }: { label: string; hint?: string; checked: boolean; onChange: (on: boolean) => void; disabled?: boolean }) {
  return (
    <div className="bg-surface px-4 py-3">
      <label className="flex items-center gap-3 cursor-pointer min-h-9">
        <span className="flex-1 min-w-0 text-[15px] tracking-[-0.15px] text-text">{label}</span>
        <Toggle checked={checked} onChange={onChange} {...(disabled !== undefined ? { disabled } : {})} />
      </label>
      {hint && <p className="text-[13px] tracking-[-0.13px] text-text-dim mt-1">{hint}</p>}
    </div>
  );
}

const KIND_KEY: Record<PlaceKind, 'kind.address' | 'kind.poi' | 'kind.station' | 'kind.toponym' | 'kind.saved' | 'kind.current'> = {
  address: 'kind.address',
  poi: 'kind.poi',
  station: 'kind.station',
  toponym: 'kind.toponym',
  saved: 'kind.saved',
  current: 'kind.current',
};

export function KindBadge({ kind }: { kind: PlaceKind }) {
  const { t } = usePhone();
  return <Badge variant={kind === 'station' ? 'accent' : 'neutral'}>{t(KIND_KEY[kind])}</Badge>;
}

/** Second line of a place row: municipality / label and the distance from the search bias. */
export function placeSubtitle(place: Place, lang: 'es' | 'en', away: (d: string) => string): string {
  // The label usually repeats the name ("Name, Barcelona"): show only what it adds.
  const label = place.label ?? '';
  const rest = label.startsWith(`${place.name}, `) ? label.slice(place.name.length + 2) : label !== place.name ? label : '';
  const where = rest || place.municipality || '';
  const dist = place.distanceM !== undefined ? away(formatDistance(place.distanceM, lang)) : '';
  return [where, dist].filter(Boolean).join(' · ');
}

/** A metro line as a badge (`L5`); walk-only shows the walking label. */
export function LineBadge({ line }: { line: string }) {
  return (
    <span className="inline-flex items-center justify-center min-w-[2.25rem] h-6 px-1.5 rounded-[4px] bg-accent text-text-highlight text-[13px] tracking-[-0.13px] font-normal">
      {line}
    </span>
  );
}
