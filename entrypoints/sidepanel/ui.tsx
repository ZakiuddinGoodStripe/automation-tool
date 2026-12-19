// The web app's building blocks (dr-priya-scheduler/src/ui.tsx), copied so both screens share one icon set and one
// way of showing a state: colour, icon and words together, never colour alone. Keep PATHS identical to the web app.

const PATHS: Record<string, string> = {
  calendar: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4',
  form: 'M6 4h12v16H6zM9 9h6M9 13h6M9 17h3',
  list: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
  signout: 'M10 5H5v14h5M14 8l4 4-4 4M18 12H9',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  'check-circle': 'M12 21a9 9 0 100-18 9 9 0 000 18zM7.8 12.4l3 3 5.4-6',
  'x-circle': 'M12 21a9 9 0 100-18 9 9 0 000 18zM9 9l6 6M15 9l-6 6',
  clock: 'M12 21a9 9 0 100-18 9 9 0 000 18zM12 7.5V12l3 2',
  alert: 'M12 21a9 9 0 100-18 9 9 0 000 18zM12 7.5v5.5M12 16.4v.1',
  search: 'M10.5 17a6.5 6.5 0 100-13 6.5 6.5 0 000 13zM15.5 15.5L20 20',
  plus: 'M12 5v14M5 12h14',
  chevron: 'M9 6l6 6-6 6',
  down: 'M6 9l6 6 6-6',
  lock: 'M7 11V8a5 5 0 0110 0v3M6 11h12v9H6z',
  copy: 'M9 9h10v11H9zM5 15V4h10',
  x: 'M6 6l12 12M18 6L6 18',
  left: 'M15 6l-6 6 6 6',
  refresh: 'M19 12a7 7 0 11-2.1-5M19 5v4h-4',
};

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 22 }: { name: IconName; size?: number }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}

/** good = done (green), warn = a person must act (peach), bad = a problem (red), tint = on its way (teal), grey = nothing to do. */
export type ChipKind = 'good' | 'warn' | 'bad' | 'tint' | 'grey';

export function Chip({ kind, icon, children }: { kind: ChipKind; icon: IconName; children: React.ReactNode }) {
  return (
    <span className={`chip ${kind}`}>
      <Icon name={icon} size={16} />
      {children}
    </span>
  );
}

/** A keyboard shortcut as key caps: "Alt+Shift+N". */
export function Keys({ shortcut }: { shortcut: string }) {
  const keys = shortcut.split('+').filter(Boolean);
  return (
    <span className="keys" aria-label={`Shortcut ${keys.join(' ')}`}>
      {keys.map((k, i) => (
        <span key={i} aria-hidden="true">
          {i > 0 && '+'}
          <kbd>{k}</kbd>
        </span>
      ))}
    </span>
  );
}
