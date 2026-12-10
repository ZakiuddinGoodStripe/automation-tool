// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { pickableRow } from './pickRow';

const want = { last: 'Vajjhala', first: 'Venkat', dob: '1969-05-26' };
const table = (...rows: [string, string, string][]) => {
  document.body.innerHTML = `<table id="DataTables_Table_0"><thead><tr><th>Last Name</th><th>First Name</th><th>D.O.B</th></tr></thead><tbody>${rows
    .map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`)
    .join('')}</tbody></table>`;
  return document.querySelector('table');
};

describe('pickableRow', () => {
  it('returns the row when the one row shown is the person on the card', () => {
    const t = table(['VAJJHALA', 'VENKAT', '5/26/1969']);
    expect(pickableRow(t, want)).toBe(t!.querySelector('tbody tr'));
  });
  it('refuses a table that changed to a different single patient since the search was read', () => {
    expect(pickableRow(table(['SMITH', 'JOHN', '1/2/1970']), want)).toBeNull();
    expect(pickableRow(table(['VAJJHALA', 'VENKAT', '5/27/1969']), want)).toBeNull();
  });
  it('refuses several rows, an empty table or no table', () => {
    expect(pickableRow(table(['VAJJHALA', 'VENKAT', '5/26/1969'], ['VAJJHALA', 'VENKAT', '5/26/1969']), want)).toBeNull();
    expect(pickableRow(table(), want)).toBeNull();
    expect(pickableRow(null, want)).toBeNull();
  });
});
