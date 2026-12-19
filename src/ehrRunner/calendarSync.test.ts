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
    dialogOpen: async () => false,
    clearStrayDialog: async () => false,
    readAppointments,
    send,
    now: () => NOW,
    waitTabLoaded: async () => undefined,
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

  it('passes the service types of the read on to send', async () => {
    const services = [{ id: '197378', name: '92310.3 -RGP Contact Lens Fit' }];
    const { deps, send } = make({ readAppointments: async () => ({ ok: true, appointments: [appt], incompleteWeeks: [], services }) });
    await runCalendarSync(deps, false);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ services }));
  });

  it('never sends a read with incomplete weeks', async () => {
    const { deps, send } = make({ readAppointments: async () => ({ ok: true, appointments: [appt], incompleteWeeks: ['2026-12-06'] }) });
    expect((await runCalendarSync(deps, false)).kind).toBe('failed');
    expect(send).not.toHaveBeenCalled();
  });

  it('skips without reading while a booking dialog is open in Eyefinity', async () => {
    const dialogOpen = vi.fn(async () => true);
    const { deps, send, readAppointments } = make({ dialogOpen });
    expect(await runCalendarSync(deps, false)).toEqual({ kind: 'skipped', reason: 'A booking dialog is open in Eyefinity.' });
    expect(dialogOpen).toHaveBeenCalledWith(7);
    expect(readAppointments).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('closes a stray dialog the runner can account for, then reads', async () => {
    const clearStrayDialog = vi.fn(async () => true);
    const { deps, send, readAppointments } = make({ dialogOpen: async () => true, clearStrayDialog });
    expect(await runCalendarSync(deps, false)).toEqual({ kind: 'sent' });
    expect(clearStrayDialog).toHaveBeenCalledWith(7);
    expect(readAppointments).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('still skips when the open dialog is not cleared', async () => {
    const clearStrayDialog = vi.fn(async () => false);
    const { deps, send, readAppointments } = make({ dialogOpen: async () => true, clearStrayDialog });
    expect(await runCalendarSync(deps, false)).toEqual({ kind: 'skipped', reason: 'A booking dialog is open in Eyefinity.' });
    expect(clearStrayDialog).toHaveBeenCalledWith(7);
    expect(readAppointments).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('does not ask to clear anything when no dialog is open', async () => {
    const clearStrayDialog = vi.fn(async () => true);
    const { deps } = make({ clearStrayDialog });
    await runCalendarSync(deps, false);
    expect(clearStrayDialog).not.toHaveBeenCalled();
  });

  it('syncs when no dialog is open, whatever half-done bookings were left behind', async () => {
    const { deps } = make();
    expect((await runCalendarSync(deps, false)).kind).toBe('sent');
  });

  it('skips without reading while the runner watches a new-patient form', async () => {
    const { deps, readAppointments } = make();
    expect((await runCalendarSync(deps, true)).kind).toBe('skipped');
    expect(readAppointments).not.toHaveBeenCalled();
  });

  it('skips without reading when there is no server, no sign-in or no Eyefinity tab', async () => {
    for (const over of [
      { loadSettings: async () => ({ ...DEFAULT_SETTINGS, appointmentsUrl: '' }) },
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

describe('runCalendarSync provider', () => {
  it('sends the provider the read reported, even for an empty week', async () => {
    const { deps, send } = make({ readAppointments: async () => ({ ok: true as const, appointments: [], incompleteWeeks: [], provider: 'Bhuta, Priya' }) });
    await runCalendarSync(deps, false);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ provider: 'Bhuta, Priya' }));
  });
  it('sends no provider when the read reported none', async () => {
    const { deps, send } = make();
    await runCalendarSync(deps, false);
    expect((send.mock.calls[0] as unknown[])[0]).not.toHaveProperty('provider');
  });
});

describe('runCalendarSync when the Eyefinity page is reloading', () => {
  const gone = () => new Error('Could not establish connection. Receiving end does not exist.');

  it('waits for the page and reads again', async () => {
    const ok = { ok: true as const, appointments: [appt], incompleteWeeks: [] as string[] };
    const readAppointments = vi.fn().mockRejectedValueOnce(gone()).mockResolvedValueOnce(ok);
    const waitTabLoaded = vi.fn(async () => undefined);
    const { deps, send } = make({ readAppointments, waitTabLoaded });
    expect(await runCalendarSync(deps, false)).toEqual({ kind: 'sent' });
    expect(waitTabLoaded).toHaveBeenCalledWith(7);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('says so in plain words when the page still does not answer', async () => {
    const readAppointments = vi.fn().mockRejectedValue(new Error('A listener indicated an asynchronous response by returning true, but the message channel closed before a response was received'));
    const { deps, send } = make({ readAppointments });
    const out = await runCalendarSync(deps, false);
    expect(out).toEqual({ kind: 'failed', transient: true, text: expect.stringMatching(/not answering\. Reload it \(F5\)/) });
    expect(readAppointments).toHaveBeenCalledTimes(2);
    expect(send).not.toHaveBeenCalled();
  });

  it('does not retry other errors', async () => {
    const readAppointments = vi.fn().mockRejectedValue(new Error('boom'));
    const { deps } = make({ readAppointments });
    await expect(runCalendarSync(deps, false)).rejects.toThrow('boom');
    expect(readAppointments).toHaveBeenCalledTimes(1);
  });
});

describe('runCalendarSync, wide (today..+60)', () => {
  it('reads and sends today..today+60 with the provider and services', async () => {
    const services = [{ id: '1', name: 'Exam' }];
    const readAppointments = vi.fn(async () => ({ ok: true as const, appointments: [appt], incompleteWeeks: [] as string[], provider: 'Dr P', services }));
    const { deps, send } = make({ readAppointments });
    expect(await runCalendarSync(deps, false, 60)).toEqual({ kind: 'sent' });
    expect(readAppointments).toHaveBeenCalledWith(7, '2026-11-30', '2027-01-29');
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ from: '2026-11-30', to: '2027-01-29', provider: 'Dr P', services, appointments: [appt] }));
  });

  it('only ever reads data: no message other than FETCH_APPOINTMENTS and the dialog check goes to the page', async () => {
    const messages: string[] = [];
    vi.stubGlobal('browser', { tabs: { sendMessage: async (_id: number, m: { type: string }) => (messages.push(m.type), { ok: true, appointments: [], incompleteWeeks: [] }) } });
    const { deps } = make({
      dialogOpen: async (id) => ((await browser.tabs.sendMessage(id, { type: 'READ_APPT_SLOT' })), false),
      readAppointments: async (id, from, to) => (await browser.tabs.sendMessage(id, { type: 'FETCH_APPOINTMENTS', from, to })) as never,
    });
    await runCalendarSync(deps, false, 60);
    vi.unstubAllGlobals();
    expect(messages).toEqual(['READ_APPT_SLOT', 'FETCH_APPOINTMENTS']);
  });

  it('does not send when any week failed to load', async () => {
    const { deps, send } = make({ readAppointments: async () => ({ ok: true, appointments: [appt], incompleteWeeks: ['2026-12-20'] }) });
    expect((await runCalendarSync(deps, false, 60)).kind).toBe('failed');
    expect(send).not.toHaveBeenCalled();
  });

  it('skips like the 5-minute sync: new-patient form, no server, signed out, no tab, dialog open', async () => {
    for (const [over, watching, reason] of [
      [{}, true, 'A new patient form is open.'],
      [{ loadSettings: async () => ({ ...DEFAULT_SETTINGS, appointmentsUrl: '' }) }, false, 'No server set.'],
      [{ isSignedIn: async () => false }, false, 'Not signed in.'],
      [{ findEyefinityTab: async () => null }, false, 'Eyefinity is not open.'],
      [{ dialogOpen: async () => true }, false, 'A booking dialog is open in Eyefinity.'],
    ] as const) {
      const { deps, send, readAppointments } = make(over);
      expect(await runCalendarSync(deps, watching, 60)).toEqual({ kind: 'skipped', reason });
      expect(readAppointments).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
    }
  });
});

