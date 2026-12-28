import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const listPending = vi.fn();
vi.mock('../api/pendingRequests', () => ({
  listPendingRequests: (...a: unknown[]) => listPending(...a),
  markEhrConfirmation: vi.fn(),
  markRequestCancelled: vi.fn(),
  markRequestScheduled: vi.fn(),
  markVisitNote: vi.fn(),
}));
vi.mock('../api/ehrNote', () => ({ sendEhrNote: vi.fn() }));
vi.mock('../api/claimRequest', () => ({ claimRequest: vi.fn(), clientId: async () => 'c1' }));

import { markEhrConfirmation, markRequestScheduled, markVisitNote } from '../api/pendingRequests';
import { createRunner, nextLabel } from './runner';
import { RUN_STATE_KEY, STAGES_KEY, type RunState } from './runState';
import type { SendDeps } from '../api/sendAppointments';
import { toAppointment } from '../appointments/appointments';
import type { PendingRequest } from '../appointments/pendingRequests';

const appointment = { type: 'Exam', provider: 'Dr P', date: '2026-12-10', startTime: '09:00', endTime: '09:30' };
const scheduled: PendingRequest = {
  id: 'r1',
  status: 'scheduled',
  externalAppointmentId: 'v9',
  confirmation: 'confirmed',
  ehrConfirmation: 'confirmed',
  verificationNote: 'Call first\nBring glasses',
  patient: { firstName: 'Ann', lastName: 'Lee', email: '', phone: '' },
  appointment,
};

describe('runner: a scheduled visit that is behind', () => {
  let session: Record<string, unknown>;
  let local: Record<string, unknown>;
  let sent: { type: string; set?: string }[];
  let request: PendingRequest;
  /** What Eyefinity holds. */
  let visit: { confirmed: boolean; note: string };
  /** The open dialog: its note box and radio, not saved yet. */
  let dialog: { note: string; confirmed: boolean } | null;
  let loads: string | null; // what the box shows, when not the visit's note
  let maxLength: number;

  /** The visit's note as the calendar gives it (line breaks as &#10;), read the way the page bridge reads it. */
  const calendarNote = () =>
    toAppointment({ id: 'v9', start_date: new Date(2026, 11, 10, 9), end_date: new Date(2026, 11, 10, 9, 30), Note: visit.note.replace(/&/g, '&amp;').replace(/\n/g, '&#10;') }).note;
  const count = (type: string) => sent.filter((m) => m.type === type).length;
  const stored = () => session[RUN_STATE_KEY] as RunState;
  const note = () => stored().notes.r1?.text;

  async function run() {
    const runner = createRunner({} as SendDeps, async () => ({ kind: 'sent' }));
    await runner.enqueue('r1');
    await vi.advanceTimersByTimeAsync(60_000);
  }

  beforeEach(() => {
    vi.useFakeTimers();
    session = {};
    local = {};
    sent = [];
    request = scheduled;
    visit = { confirmed: true, note: 'Reason: blurry' };
    dialog = null;
    loads = null;
    maxLength = -1;
    vi.mocked(markEhrConfirmation).mockReset();
    vi.mocked(markVisitNote).mockReset();
    vi.mocked(markRequestScheduled).mockReset();
    listPending.mockReset();
    listPending.mockImplementation(async () => [request]);
    vi.stubGlobal('browser', {
      storage: {
        session: {
          get: async (k: string) => ({ [k]: session[k] }),
          set: async (items: Record<string, unknown>) => void Object.assign(session, items),
        },
        local: {
          get: async (k: string) => ({ [k]: local[k] }),
          set: async (items: Record<string, unknown>) => void Object.assign(local, items),
        },
      },
      tabs: {
        query: async () => [{ id: 1, url: 'https://pm.eyefinity.com/x', active: true }],
        sendMessage: async (_id: number, m: { type: string; set?: string }) => {
          sent.push(m);
          switch (m.type) {
            case 'CAPTURE_SCHEMA':
              return { ok: false, error: 'No form.' };
            case 'READ_DAY':
              return { ok: true, areas: null, appointments: [{ appointmentId: 'v9', patientId: null, firstName: 'Ann', lastName: 'Lee', date: '2026-12-10', startTime: '09:00', status: [], confirmed: visit.confirmed }] };
            case 'FIND_VISIT':
              return { ok: true, found: { date: '2026-12-10', startTime: '09:00', ...(calendarNote() ? { note: calendarNote()! } : {}) } };
            case 'OPEN_VISIT':
              dialog = { note: loads ?? visit.note, confirmed: visit.confirmed };
              return { ok: true };
            case 'READ_APPT_SLOT':
              return dialog ? { ok: true, open: true, resource: 'Dr P', date: '12/10/2026', time: '9:00 AM' } : { ok: true, open: false };
            case 'VISIT_NOTE':
              if (m.set !== undefined) dialog!.note = m.set;
              return { ok: true, value: dialog!.note, maxLength };
            case 'SET_CONFIRMATION':
              dialog!.confirmed = true;
              return { ok: true };
            case 'PRESS_SAVE':
              visit = { confirmed: dialog!.confirmed, note: dialog!.note };
              dialog = null;
              return { ok: true };
            case 'CLOSE_APPT_DIALOG':
              dialog = null;
              return { ok: true, wasOpen: true };
          }
          return undefined;
        },
      },
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const WRITTEN = 'Reason: blurry\nFollow up: Call first\nBring glasses';

  it('writes a note only, without touching the Confirmation Status', async () => {
    expect(nextLabel(request, undefined)).toBe('Write the note in Eyefinity');
    await run();
    expect(visit.note).toBe(WRITTEN);
    expect(count('PRESS_SAVE')).toBe(1);
    expect(count('SET_CONFIRMATION')).toBe(0);
    expect(markEhrConfirmation).not.toHaveBeenCalled();
    expect(markVisitNote).toHaveBeenCalledWith('r1', 'Call first\nBring glasses', expect.anything());
    expect(note()).toBeUndefined();
  });

  it('adds the note under a booking note of several lines', async () => {
    const booked = 'Comprehensive Exam - Existing Patient - Insurance\nDoes not wear glasses or contacts\nMedical insurance: Medicare Part B, ID TEST-123';
    visit.note = booked;
    request = { ...scheduled, verificationNote: 'verification done' };
    await run();
    expect(note()).toBeUndefined();
    expect(visit.note).toBe(`${booked}\nFollow up: verification done`);
    expect(count('PRESS_SAVE')).toBe(1);
    expect(markVisitNote).toHaveBeenCalledWith('r1', 'verification done', expect.anything());
  });

  it('never touches the radio of a visit made in Eyefinity, whatever it shows', async () => {
    const { ehrConfirmation: _, ...made } = scheduled;
    request = made;
    visit.confirmed = false;
    await run();
    expect(count('SET_CONFIRMATION')).toBe(0);
    expect(visit).toEqual({ confirmed: false, note: WRITTEN });
  });

  it('does both in one opening and one Save', async () => {
    request = { ...scheduled, ehrConfirmation: 'not_confirmed' };
    visit.confirmed = false;
    await run();
    expect(count('OPEN_VISIT')).toBe(1);
    expect(count('PRESS_SAVE')).toBe(1);
    expect(visit).toEqual({ confirmed: true, note: WRITTEN });
    expect(markEhrConfirmation).toHaveBeenCalledWith('r1', 'confirmed', expect.anything());
    expect(markVisitNote).toHaveBeenCalledTimes(1);
  });

  it('keeps the Confirmation Status alone as before, without looking at the note', async () => {
    request = { ...scheduled, verificationNote: null, ehrConfirmation: 'not_confirmed' };
    visit.confirmed = false;
    await run();
    expect(count('FIND_VISIT')).toBe(0);
    expect(count('VISIT_NOTE')).toBe(0);
    expect(count('PRESS_SAVE')).toBe(1);
    expect(markVisitNote).not.toHaveBeenCalled();
    expect(markEhrConfirmation).toHaveBeenCalledTimes(1);
  });

  it('writes nothing over a note that had not loaded, and closes the visit', async () => {
    loads = '';
    await run();
    expect(sent.some((m) => m.set !== undefined)).toBe(false);
    expect(count('PRESS_SAVE')).toBe(0);
    expect(dialog).toBeNull();
    expect(visit.note).toBe('Reason: blurry');
    expect(markVisitNote).not.toHaveBeenCalled();
    expect(note()).toContain('nothing was written');
  });

  it('stops when the box holds a note the calendar does not have', async () => {
    visit.note = '';
    loads = 'typed in Eyefinity';
    await run();
    expect(count('PRESS_SAVE')).toBe(0);
    expect(note()).toContain('nothing was written');
  });

  it('says how many characters Eyefinity takes', async () => {
    maxLength = 20;
    await run();
    expect(count('PRESS_SAVE')).toBe(0);
    expect(dialog).toBeNull();
    expect(note()).toContain('takes 20 characters');
  });

  it('only reports a note that is there already', async () => {
    visit.note = WRITTEN;
    await run();
    expect(count('OPEN_VISIT')).toBe(0);
    expect(markVisitNote).toHaveBeenCalledTimes(1);
  });

  it('removes our block when the note was cleared', async () => {
    visit.note = 'A\nFollow up: old';
    request = { ...scheduled, verificationNote: null, noteInEhr: 'old' };
    await run();
    expect(visit.note).toBe('A');
    expect(markVisitNote).toHaveBeenCalledWith('r1', '', expect.anything());
  });

  describe('after a booking', () => {
    const booking: PendingRequest = { ...scheduled, status: 'approved', externalAppointmentId: undefined, ehrConfirmation: undefined };

    beforeEach(() => {
      // An earlier run pressed Save: this one finds the visit and reports it.
      local[STAGES_KEY] = { r1: { before: [], step: 'filled', at: Date.now() } };
      let listed = 0;
      listPending.mockImplementation(async () => [listed++ ? request : booking]);
    });

    it('writes the note typed meanwhile, once', async () => {
      await run();
      expect(markRequestScheduled).toHaveBeenCalledTimes(1);
      expect(count('PRESS_SAVE')).toBe(1);
      expect(markVisitNote).toHaveBeenCalledTimes(1);
      expect(visit.note).toBe(WRITTEN);
      expect(stored().queue).toEqual([]);
    });

    it('stops with its note when the note task fails, and does not try again by itself', async () => {
      loads = 'something else';
      await run();
      expect(count('OPEN_VISIT')).toBe(1);
      expect(markVisitNote).not.toHaveBeenCalled();
      expect(note()).toContain('nothing was written');
      expect(stored().queue).toEqual([]);
    });
  });
});
