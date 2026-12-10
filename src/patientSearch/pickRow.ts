/** A row of the Add Appointment dialog's search results, as shown on the page. */
export interface ResultRow {
  last: string;
  first: string;
  dob: string;
}

const name = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

/** yyyy-mm-dd or m/d/yyyy -> yyyy-mm-dd; blank when unreadable. */
export function normDob(s: string): string {
  const t = s.trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(t);
  if (m) return `${m[1]}-${m[2]!.padStart(2, '0')}-${m[3]!.padStart(2, '0')}`;
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(t);
  return m ? `${m[3]}-${m[1]!.padStart(2, '0')}-${m[2]!.padStart(2, '0')}` : '';
}

/**
 * The one row that may be picked for the person on the card: the search must have returned exactly one row, and its
 * last name, first name and date of birth must all equal the card's. Anything else is -1 and the operator picks.
 */
export function exactRow(rows: ResultRow[], want: ResultRow): number {
  if (rows.length !== 1) return -1;
  const r = rows[0]!;
  const dob = normDob(want.dob);
  return dob && normDob(r.dob) === dob && name(r.last) === name(want.last) && name(r.first) === name(want.first) ? 0 : -1;
}

/** The rows of the Add Appointment dialog's results table, as the page shows them (the header names find the columns). */
export function readResultRows(table: Element | null): { tr: Element; row: ResultRow }[] {
  const heads = [...(table?.querySelectorAll('thead th') ?? [])].map((th) => (th.textContent ?? '').replace(/\s+/g, ' ').trim().toLowerCase());
  const col = (label: string) => heads.findIndex((h) => h.startsWith(label));
  const [cLast, cFirst, cDob] = [col('last name'), col('first name'), col('d.o.b')];
  return [...(table?.querySelectorAll('tbody tr') ?? [])]
    .filter((tr) => tr.querySelectorAll('td').length > 1)
    .map((tr) => {
      const cells = [...tr.querySelectorAll('td')].map((td) => (td.textContent ?? '').replace(/\s+/g, ' ').trim());
      return { tr, row: { last: cells[cLast] ?? '', first: cells[cFirst] ?? '', dob: cells[cDob] ?? '' } };
    });
}

/** The row to click, read from the table as it is now: the one exact match only (the table may have changed since the search was read). */
export function pickableRow(table: Element | null, want: ResultRow): Element | null {
  const rows = readResultRows(table);
  return exactRow(rows.map((x) => x.row), want) === 0 ? rows[0]!.tr : null;
}
