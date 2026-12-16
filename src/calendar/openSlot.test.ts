import { describe, expect, it } from 'vitest';
import { dayShading, highlightStart, providerProblem, serverClash } from './openSlot';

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

describe('serverClash', () => {
  const at = (h: number, m: number) => new Date(2026, 11, 15, h, m);
  const ev = (sh: number, sm: number, eh: number, em: number) => ({ start_date: at(sh, sm), end_date: at(eh, em) });

  it('is a clash when a visit overlaps the slot', () => {
    expect(serverClash([ev(9, 10, 9, 30)], at(9, 0), at(9, 20))).toBe(true);
    expect(serverClash([ev(8, 50, 9, 5)], at(9, 0), at(9, 20))).toBe(true);
    expect(serverClash([ev(8, 0, 10, 0)], at(9, 0), at(9, 20))).toBe(true);
  });
  it('is not a clash for a visit ending exactly at the start or starting exactly at the end', () => {
    expect(serverClash([ev(8, 40, 9, 0)], at(9, 0), at(9, 20))).toBe(false);
    expect(serverClash([ev(9, 20, 9, 40)], at(9, 0), at(9, 20))).toBe(false);
  });
  it('is not a clash with nothing there', () => {
    expect(serverClash([], at(9, 0), at(9, 20))).toBe(false);
  });
});

import { readOpenedTime } from './openSlot';
describe('readOpenedTime', () => {
  const untilReal = async (test: () => boolean, ms: number) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (test()) return true;
      await new Promise((r) => setTimeout(r, 5));
    }
    return test();
  };
  const opens = async () => true;
  it('reads the new time, not the leftover one from the last dialog', async () => {
    const box = { value: '1:40 PM' };
    const open = async () => {
      setTimeout(() => (box.value = '3:00 PM'), 50);
      return true;
    };
    expect(await readOpenedTime(() => box, open, untilReal)).toBe('3:00 PM');
  });
  it('waits for the dialog before it waits for the time', async () => {
    const box = { value: '1:40 PM' };
    const waits: number[] = [];
    const open = async () => {
      await new Promise((r) => setTimeout(r, 40)); // a slow dialog
      box.value = '3:00 PM';
      return true;
    };
    expect(await readOpenedTime(() => box, open, (test, ms) => (waits.push(ms), untilReal(test, ms)))).toBe('3:00 PM');
    expect(waits).toEqual([3000]);
  });
  it('is null when the dialog does not open', async () => {
    const box = { value: '1:40 PM' };
    expect(await readOpenedTime(() => box, async () => false, untilReal)).toBeNull();
    expect(box.value).toBe('');
  });
  it('is empty when the dialog never fills the box', async () => {
    const box = { value: '1:40 PM' };
    expect(await readOpenedTime(() => box, opens, (test) => untilReal(test, 30))).toBe('');
  });
  it('is empty when there is no box', async () => {
    expect(await readOpenedTime(() => null, opens, (test) => untilReal(test, 30))).toBe('');
  });
});
