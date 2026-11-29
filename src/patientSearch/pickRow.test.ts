import { describe, expect, it } from 'vitest';
import { exactRow, normDob } from './pickRow';

const want = { last: 'Vajjhala', first: 'Venkat', dob: '1969-05-26' };
describe('exactRow', () => {
  it('normalises both date styles', () => {
    expect(normDob('5/26/1969')).toBe('1969-05-26');
    expect(normDob('1969-05-26')).toBe('1969-05-26');
    expect(normDob('')).toBe('');
  });
  it('accepts a single identical row', () => {
    expect(exactRow([{ last: 'VAJJHALA', first: 'VENKAT', dob: '5/26/1969' }], want)).toBe(0);
  });
  it('refuses several rows, another name or date, or no date', () => {
    const row = { last: 'VAJJHALA', first: 'VENKAT', dob: '5/26/1969' };
    expect(exactRow([row, row], want)).toBe(-1);
    expect(exactRow([{ ...row, first: 'VENKATA' }], want)).toBe(-1);
    expect(exactRow([{ ...row, dob: '5/27/1969' }], want)).toBe(-1);
    expect(exactRow([row], { ...want, dob: '' })).toBe(-1);
    expect(exactRow([], want)).toBe(-1);
  });
});
