import { describe, expect, it } from 'vitest';
import { columnTitle, highlightStart, providerProblem, weekdayOf } from './openSlot';

describe('openSlot helpers', () => {
  it('finds the weekday, Sunday first', () => {
    expect(weekdayOf('2026-11-29')).toBe(0);
    expect(weekdayOf('2026-12-05')).toBe(6);
  });

  it('titles the column the way the calendar does', () => {
    expect(columnTitle('2026-11-29')).toBe('Sun, November 29');
    expect(columnTitle('2026-12-01')).toBe('Tue, December 1');
  });

  it('reads the start of the hover highlight in 24-hour time', () => {
    expect(highlightStart('01:05 AM - 01:25 AM')).toBe('01:05');
    expect(highlightStart('12:00 PM - 12:30 PM')).toBe('12:00');
    expect(highlightStart('12:30 AM - 1:00 AM')).toBe('00:30');
    expect(highlightStart('4:15 PM - 4:45 PM')).toBe('16:15');
    expect(highlightStart('Closed')).toBe('');
  });

  it('accepts only the card provider as the single choice in the Resource box', () => {
    expect(providerProblem(['Bhuta, Priya'], 'Bhuta, Priya')).toBe('');
    expect(providerProblem(['Bhuta, Priya', 'Bhuta,  Priya'], 'Bhuta, Priya')).toBe('');
    expect(providerProblem([], 'Bhuta, Priya')).toMatch(/Could not read/);
    expect(providerProblem(['Campos, Ruby'], 'Bhuta, Priya')).toMatch(/Choose only Bhuta, Priya/);
    expect(providerProblem(['Bhuta, Priya', 'Campos, Ruby'], 'Bhuta, Priya')).toMatch(/Bhuta, Priya and Campos, Ruby/);
  });
});

import { dialogSlotProblem } from './openSlot';
describe('dialogSlotProblem', () => {
  const card = { provider: 'Bhuta, Priya', date: '2026-11-29', startTime: '06:46' };
  it('accepts the same slot', () => {
    expect(dialogSlotProblem({ resource: 'Bhuta, Priya', date: '11/29/2026', time: '6:45 AM' }, card)).toBe('');
    expect(dialogSlotProblem({ resource: 'Bhuta, Priya', date: '', time: '6:45 AM' }, card)).toBe('');
  });
  it('refuses another time, day or provider', () => {
    expect(dialogSlotProblem({ resource: 'Bhuta, Priya', date: '11/29/2026', time: '2:30 PM' }, card)).toMatch(/not this visit/);
    expect(dialogSlotProblem({ resource: 'Bhuta, Priya', date: '12/2/2026', time: '6:46 AM' }, card)).toMatch(/not this visit/);
    expect(dialogSlotProblem({ resource: 'Campos, Ruby', date: '', time: '6:46 AM' }, card)).toMatch(/not this visit/);
  });
});

import { slotStart } from './openSlot';
it('rounds a start down to the 5-minute slot', () => {
  expect(slotStart('06:46')).toBe('06:45');
  expect(slotStart('14:30')).toBe('14:30');
  expect(slotStart('09:04')).toBe('09:00');
});
