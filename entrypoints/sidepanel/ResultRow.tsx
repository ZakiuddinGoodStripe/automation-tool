import type { FillStatus } from '@/src/capture/applyWrites';
import type { FillReport } from '@/src/messages';
import { Chip, type ChipKind, type IconName } from './ui';

type Shown = FillStatus | 'noData' | 'notBound';

export const CHIP: Record<Shown, { text: string; kind: ChipKind; icon: IconName }> = {
  filled: { text: 'Filled', kind: 'good', icon: 'check-circle' },
  unchanged: { text: 'Already set', kind: 'grey', icon: 'check' },
  kept: { text: 'Kept existing', kind: 'grey', icon: 'check' },
  notFound: { text: 'Not found', kind: 'warn', icon: 'alert' },
  invalid: { text: 'Invalid value', kind: 'warn', icon: 'alert' },
  unsupported: { text: 'Fill by hand', kind: 'warn', icon: 'alert' },
  notReady: { text: 'Not ready', kind: 'warn', icon: 'clock' },
  notBound: { text: 'Not on the form', kind: 'warn', icon: 'alert' },
  noData: { text: 'No data', kind: 'grey', icon: 'x-circle' },
};

/** Statuses where a person has to look at the field. */
const NEEDS_YOU: Shown[] = ['notFound', 'invalid', 'unsupported', 'notReady', 'notBound'];

function Row({ label, value, shown }: { label: string; value?: string; shown: Shown }) {
  const chip = CHIP[shown];
  return (
    <li className={NEEDS_YOU.includes(shown) ? 'needs' : undefined}>
      <div>
        <div className="label">{label}</div>
        {value && <div className="value">{value}</div>}
      </div>
      <div className="side">
        <Chip kind={chip.kind} icon={chip.icon}>{chip.text}</Chip>
      </div>
    </li>
  );
}

/**
 * What a fill did, field by field, behind a one-line summary ("7 filled · 1 needs you"). Fields a person must look at
 * come first, and the list opens by itself when there are any.
 */
export function FieldReport({ report }: { report: FillReport }) {
  const rows: { key: string; label: string; value?: string; shown: Shown }[] = [
    ...report.results.map((r) => ({ key: r.key, label: r.label, value: r.value, shown: r.status as Shown })),
    ...report.notBound.map((k) => ({ key: `nb-${k}`, label: report.labels[k] ?? k, shown: 'notBound' as Shown })),
    ...report.noData.map((k) => ({ key: `nd-${k}`, label: report.labels[k] ?? k, shown: 'noData' as Shown })),
  ];
  const needs = rows.filter((r) => NEEDS_YOU.includes(r.shown));
  const filled = rows.filter((r) => r.shown === 'filled').length;
  const ordered = [...needs, ...rows.filter((r) => !NEEDS_YOU.includes(r.shown))];
  return (
    <details className="report" open={needs.length > 0}>
      <summary>
        <Chip kind="good" icon="check-circle">{filled} filled</Chip>
        {needs.length > 0 && <Chip kind="warn" icon="alert">{needs.length} {needs.length === 1 ? 'needs' : 'need'} you</Chip>}
      </summary>
      <ul className="results">
        {ordered.map((r) => (
          <Row key={r.key} label={r.label} value={r.value} shown={r.shown} />
        ))}
      </ul>
    </details>
  );
}
