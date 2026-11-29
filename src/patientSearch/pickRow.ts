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
