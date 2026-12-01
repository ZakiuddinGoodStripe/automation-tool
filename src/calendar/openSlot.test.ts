import { describe, expect, it } from 'vitest';
import { dayShading, highlightStart, providerProblem } from './openSlot';

describe('openSlot helpers', () => {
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

describe('dayShading', () => {
  it('splits the day into open, exception and closed time; blue wins over peach and grey over both', () => {
    expect(
      dayShading([
        { css: 'dhx_marked_timespan officeClosed_section', start: 0, end: 420 },
        { css: 'dhx_marked_timespan unavailable_section', start: 420, end: 480 },
        { css: 'dhx_marked_timespan available_section', start: 480, end: 1020 },
        { css: 'dhx_marked_timespan unavailable_exception', start: 720, end: 780 },
        { css: 'dhx_marked_timespan officeClosed_section', start: 960, end: 1080 },
      ]),
    ).toEqual([
      { kind: 'closed', startTime: '00:00', endTime: '07:00' },
      { kind: 'exception', startTime: '07:00', endTime: '08:00' },
      { kind: 'open', startTime: '08:00', endTime: '12:00' },
      { kind: 'exception', startTime: '12:00', endTime: '13:00' },
      { kind: 'open', startTime: '13:00', endTime: '16:00' },
      { kind: 'closed', startTime: '16:00', endTime: '18:00' },
    ]);
  });
  it('leaves unshaded time out', () => {
    expect(dayShading([{ css: 'dhx_marked_timespan available_section', start: 540, end: 600 }])).toEqual([{ kind: 'open', startTime: '09:00', endTime: '10:00' }]);
  });
});
