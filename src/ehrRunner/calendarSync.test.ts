import { describe, expect, it, vi } from 'vitest';
import { runCalendarSync, type CalendarSyncDeps } from './calendarSync';
import { DEFAULT_SETTINGS } from '../settings/settings';
import type { Appointment } from '../appointments/appointments';

const NOW = new Date('2026-11-30T14:00:00Z'); // Mon 30 Nov 2026, 09:00 Eastern, whatever the PC's zone
const appt = { appointmentId: '1' } as Appointment;

function make(over: Partial<CalendarSyncDeps> = {}) {
  const send = vi.fn(async () => undefined);
  const readAppointments = vi.fn(async () => ({ ok: true as const, appointments: [appt], incompleteWeeks: [] as string[] }));
  const deps: CalendarSyncDeps = {
    loadSettings: async () => ({ ...DEFAULT_SETTINGS, appointmentsUrl: 'https://svc.example' }),
    isSignedIn: async () => true,
    findEyefinityTab: async () => ({ id: 7 }),
    readStages: async () => ({}),
    readAppointments,
    send,
    now: () => NOW,
    ...over,
  };
  return { deps, send, readAppointments };
}

describe('runCalendarSync', () => {
  it('reads today..today+6 and sends that range', async () => {
    const { deps, send, readAppointments } = make();
    expect(await runCalendarSync(deps, false)).toEqual({ kind: 'sent' });
    expect(readAppointments).toHaveBeenCalledWith(7, '2026-11-30', '2026-12-06');
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ from: '2026-11-30', to: '2026-12-06', count: 1, appointments: [appt] }));
  });

  it('never sends a read with incomplete weeks', async () => {
    const { deps, send } = make({ readAppointments: async () => ({ ok: true, appointments: [appt], incompleteWeeks: ['2026-12-06'] }) });
    expect((await runCalendarSync(deps, false)).kind).toBe('failed');
    expect(send).not.toHaveBeenCalled();
  });

  it('skips without reading while a stage was touched in the last 30 minutes', async () => {
    const { deps, send, readAppointments } = make({ readStages: async () => ({ a: { at: NOW.getTime() - 10 * 60_000 } }) });
    expect((await runCalendarSync(deps, false)).kind).toBe('skipped');
    expect(readAppointments).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('syncs when the only stage is older than 30 minutes', async () => {
    const { deps } = make({ readStages: async () => ({ a: { at: NOW.getTime() - 31 * 60_000 } }) });
    expect((await runCalendarSync(deps, false)).kind).toBe('sent');
  });

  it('skips without reading while the runner watches a new-patient form', async () => {
    const { deps, readAppointments } = make();
    expect((await runCalendarSync(deps, true)).kind).toBe('skipped');
    expect(readAppointments).not.toHaveBeenCalled();
  });

  it('skips without reading when there is no server, no sign-in or no Eyefinity tab', async () => {
    for (const over of [
      { loadSettings: async () => DEFAULT_SETTINGS },
      { isSignedIn: async () => false },
      { findEyefinityTab: async () => null },
    ]) {
      const { deps, readAppointments, send } = make(over);
      expect((await runCalendarSync(deps, false)).kind).toBe('skipped');
      expect(readAppointments).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
    }
  });

  it('skips when the read says the page is not the calendar, and fails on any other read error', async () => {
    const notCal = make({ readAppointments: async () => ({ ok: false, error: 'The appointment calendar is not loaded. Open Appointments > Calendar and reload the page.' }) });
    expect((await runCalendarSync(notCal.deps, false)).kind).toBe('skipped');
    const other = make({ readAppointments: async () => ({ ok: false, error: 'Boom' }) });
    expect(await runCalendarSync(other.deps, false)).toEqual({ kind: 'failed', text: 'Boom' });
    expect(notCal.send).not.toHaveBeenCalled();
    expect(other.send).not.toHaveBeenCalled();
  });
});
